import net from "net";

import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { ensureHarborPort, generateStationConfig } from "@/lib/generate-station-config";

/**
 * Live input → Liquidsoap harbor (liquidsoap:<Station.harborPort>/live/<id>).
 *
 * Live audio must NOT go straight to the Icecast mount: AutoDJ already holds
 * that mount, so Icecast answers "Mountpoint in use". Liquidsoap's harbor input
 * takes priority over AutoDJ instead and hands back to the music when the
 * show ends.
 *
 * We speak the plain Icecast SOURCE protocol over a raw socket: Liquidsoap's
 * harbor cannot parse a chunked HTTP body (what fetch() sends for a stream).
 */

type LiveStation = { id: string; harborPort: number | null; sourceUsername: string; sourcePassword: string; name: string };

export async function openHarborSocket(station: LiveStation, contentType: string): Promise<net.Socket> {
  let port = station.harborPort;
  if (!port) {
    port = await ensureHarborPort(station.id);
    await generateStationConfig(station.id);
  }

  return new Promise((resolve, reject) => {
    const socket = net.connect(port!, env.LIQUIDSOAP_HOST);
    const auth = Buffer.from(`${station.sourceUsername}:${station.sourcePassword}`).toString("base64");
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("The radio engine did not answer. Try again in a few seconds."));
    }, 8000);

    socket.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    socket.once("connect", () => {
      socket.write(
        `SOURCE /live/${station.id} HTTP/1.0\r\n` +
          `Authorization: Basic ${auth}\r\n` +
          `Content-Type: ${contentType.replace(/[\r\n]/g, "")}\r\n` +
          `ice-name: ${station.name.replace(/[\r\n]/g, " ")}\r\n\r\n`,
      );
    });
    socket.once("data", (buf) => {
      clearTimeout(timer);
      const status = buf.toString("latin1").split("\r\n")[0] ?? "";
      if (/\s200\b/.test(status)) {
        socket.removeAllListeners("error");
        socket.on("error", () => socket.destroy());
        resolve(socket);
      } else {
        socket.destroy();
        reject(new Error(/\s401\b/.test(status) ? "Live login was refused" : `Live input refused (${status || "no answer"})`));
      }
    });
  });
}

// ── Browser "Go live" sessions ───────────────────────────────────────────────
// The browser records the mic/music mix with MediaRecorder (WebM/Opus) and
// POSTs a small chunk every second; we keep one harbor socket per station
// open and write the chunks into it. The app runs as a single Node process,
// so an in-memory map is enough.

type Session = { socket: net.Socket; userId: string; lastChunkAt: number; watchdog: NodeJS.Timeout };

const globalForLive = globalThis as unknown as { __openradioLive?: Map<string, Session> };
const sessions = (globalForLive.__openradioLive ??= new Map<string, Session>());

const IDLE_MS = 15_000; // browser closed / network gone → end the show

export function isLive(stationId: string) {
  const s = sessions.get(stationId);
  return Boolean(s && !s.socket.destroyed);
}

export function stopLive(stationId: string) {
  const s = sessions.get(stationId);
  if (!s) return;
  clearInterval(s.watchdog);
  s.socket.end();
  setTimeout(() => s.socket.destroy(), 1000);
  sessions.delete(stationId);
}

export async function startLive(stationId: string, userId: string, contentType: string) {
  stopLive(stationId);
  const station = await db.station.findUnique({
    where: { id: stationId },
    select: { id: true, name: true, harborPort: true, sourceUsername: true, sourcePassword: true, status: true },
  });
  if (!station) throw new Error("Station not found");
  if (station.status !== "ACTIVE") {
    await db.station.update({ where: { id: stationId }, data: { status: "ACTIVE" } });
    await generateStationConfig(stationId);
    // give the radio engine a moment to start this station
    await new Promise((r) => setTimeout(r, 6000));
  }

  let socket: net.Socket | null = null;
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 4 && !socket; attempt++) {
    try {
      const fresh = await db.station.findUnique({
        where: { id: stationId },
        select: { id: true, name: true, harborPort: true, sourceUsername: true, sourcePassword: true },
      });
      socket = await openHarborSocket(fresh!, contentType);
    } catch (err) {
      lastError = err;
      await new Promise((r) => setTimeout(r, 2500));
    }
  }
  if (!socket) throw lastError instanceof Error ? lastError : new Error("Could not go live");

  const session: Session = {
    socket,
    userId,
    lastChunkAt: Date.now(),
    watchdog: setInterval(() => {
      if (Date.now() - session.lastChunkAt > IDLE_MS) stopLive(stationId);
    }, 5000),
  };
  socket.on("close", () => {
    if (sessions.get(stationId) === session) {
      clearInterval(session.watchdog);
      sessions.delete(stationId);
    }
  });
  sessions.set(stationId, session);
}

export function pushLiveChunk(stationId: string, userId: string, chunk: Buffer): boolean {
  const s = sessions.get(stationId);
  if (!s || s.userId !== userId || s.socket.destroyed) return false;
  s.lastChunkAt = Date.now();
  s.socket.write(chunk);
  return true;
}
