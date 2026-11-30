import { spawn } from "child_process";
import { createWriteStream, type WriteStream } from "fs";
import http from "http";
import { mkdir, rm, stat } from "fs/promises";
import path from "path";

import { db } from "@/lib/db";
import { env } from "@/lib/env";

/**
 * "Record" button in the live studio.
 *
 * Records exactly what listeners hear: the station's own MP3 stream from
 * Icecast (voice + songs + ads, already mixed and encoded), copied straight to
 * a file, so there is nothing to convert afterwards. Only runs when the
 * presenter presses Record; stops when they press it again or end the show.
 */

type Active = {
  id: string;
  stationId: string;
  file: string;
  out: WriteStream;
  req: http.ClientRequest | null;
  startedAt: number;
  stopping: boolean;
};

const g = globalThis as unknown as { __openradioRec?: Map<string, Active> };
const active = (g.__openradioRec ??= new Map<string, Active>());

export function recordingsDir(stationId: string) {
  return path.join(env.UPLOAD_DIR, stationId, "recordings");
}

export function recordingState(stationId: string): { id: string; startedAt: number } | null {
  const r = active.get(stationId);
  return r && !r.stopping ? { id: r.id, startedAt: r.startedAt } : null;
}

function connect(rec: Active, mount: string) {
  if (rec.stopping) return;
  const req = http.get(
    { host: env.STREAM_SOURCE_HOST, port: env.ICECAST_SOURCE_PORT, path: mount, headers: { "User-Agent": "OpenRadio-Recorder" } },
    (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        retry(rec, mount);
        return;
      }
      res.on("data", (d: Buffer) => {
        if (!rec.stopping) rec.out.write(d);
      });
      res.on("end", () => retry(rec, mount));
      res.on("error", () => retry(rec, mount));
    },
  );
  req.on("error", () => retry(rec, mount));
  rec.req = req;
}

function retry(rec: Active, mount: string) {
  if (rec.stopping) return;
  rec.req = null;
  setTimeout(() => connect(rec, mount), 1000); // stream hiccup: carry on in the same file
}

export async function startRecording(stationId: string): Promise<{ id: string; startedAt: number }> {
  const existing = recordingState(stationId);
  if (existing) return existing;

  const station = await db.station.findUnique({ where: { id: stationId }, select: { name: true, mountPath: true } });
  if (!station) throw new Error("Station not found");
  const mount = station.mountPath.startsWith("/") ? station.mountPath : `/${station.mountPath}`;

  const dir = recordingsDir(stationId);
  await mkdir(dir, { recursive: true });
  const now = new Date();
  const file = path.join(dir, `${now.toISOString().replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 7)}.mp3`);
  const title = `${station.name} – ${now.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })} UTC`;
  const row = await db.recording.create({
    data: { stationId, status: "recording", title, filePath: file, mimeType: "audio/mpeg", startedAt: now },
  });

  const out = createWriteStream(file, { flags: "a" });
  out.on("error", (err) => console.error("[recorder] write error", err));
  const rec: Active = { id: row.id, stationId, file, out, req: null, startedAt: now.getTime(), stopping: false };
  active.set(stationId, rec);
  connect(rec, mount);
  return { id: rec.id, startedAt: rec.startedAt };
}

/**
 * Stop after `tailMs`: listeners hear everything a few seconds late, so we
 * keep recording a moment longer to catch the last words.
 */
export function stopRecording(stationId: string, tailMs = 6000) {
  const rec = active.get(stationId);
  if (!rec || rec.stopping) return;
  rec.stopping = true;
  setTimeout(() => {
    if (active.get(stationId) === rec) active.delete(stationId);
    rec.req?.destroy();
    rec.out.end(() => void finalize(rec.id, rec.file, Math.round((Date.now() - rec.startedAt - tailMs) / 1000)));
  }, tailMs);
}

async function finalize(id: string, file: string, durationSec: number) {
  const size = await stat(file).then((s) => s.size).catch(() => 0);
  if (size < 20_000) {
    // under ~1 second of audio: nothing worth keeping
    await rm(file, { force: true });
    await db.recording.delete({ where: { id } }).catch(() => {});
    return;
  }
  // 128 kbps MP3: the file size gives the real length (Icecast also sends a
  // few seconds from just before Record was pressed)
  const fromSize = Math.round((size * 8) / 128_000);
  await db.recording
    .update({ where: { id }, data: { status: "done", endedAt: new Date(), durationSec: Math.max(fromSize || durationSec, 1), sizeBytes: size } })
    .catch(() => {});
}

/** Older recordings saved as WebM (browser pieces): convert to MP3. */
async function convertWebm(id: string, webm: string, durationSec: number) {
  const size = await stat(webm).then((s) => s.size).catch(() => 0);
  if (size < 2000) {
    await rm(webm, { force: true });
    await db.recording.delete({ where: { id } }).catch(() => {});
    return;
  }
  await db.recording.update({ where: { id }, data: { status: "processing" } }).catch(() => {});
  const mp3 = webm.replace(/\.webm$/, ".mp3");
  const ok = await new Promise<boolean>((resolve) => {
    const p = spawn("nice", ["-n", "10", "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", webm, "-vn", "-c:a", "libmp3lame", "-b:a", "128k", mp3], {
      stdio: "ignore",
    });
    p.on("error", () => resolve(false));
    p.on("close", (code) => resolve(code === 0));
  });
  if (ok) {
    const mp3Size = await stat(mp3).then((s) => s.size).catch(() => 0);
    await db.recording
      .update({ where: { id }, data: { status: "done", filePath: mp3, mimeType: "audio/mpeg", sizeBytes: mp3Size, durationSec, endedAt: new Date() } })
      .catch(() => {});
    await rm(webm, { force: true });
  } else {
    await db.recording.update({ where: { id }, data: { status: "done", sizeBytes: size, durationSec } }).catch(() => {});
  }
}

/** After an app restart: close recordings that were cut off. */
export async function recoverRecordings() {
  const stuck = await db.recording.findMany({
    where: { status: { in: ["recording", "processing"] }, filePath: { not: null } },
    select: { id: true, filePath: true, startedAt: true, durationSec: true },
  });
  for (const r of stuck) {
    if ([...active.values()].some((a) => a.id === r.id)) continue;
    const st = await stat(r.filePath!).catch(() => null);
    const guess = r.durationSec ?? (st ? Math.round((st.mtimeMs - r.startedAt.getTime()) / 1000) : 0);
    if (r.filePath!.endsWith(".webm")) await convertWebm(r.id, r.filePath!, Math.max(guess, 0));
    else await finalize(r.id, r.filePath!, guess);
  }
}
