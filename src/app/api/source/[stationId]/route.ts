import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { openHarborSocket } from "@/lib/live-input";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ stationId: string }> };

function parseBasicAuth(req: NextRequest): { username: string; password: string } | null {
  const auth = req.headers.get("authorization") ?? "";
  if (!auth.toLowerCase().startsWith("basic ")) return null;
  try {
    const decoded = Buffer.from(auth.slice(6), "base64").toString("utf-8");
    const colon = decoded.indexOf(":");
    if (colon === -1) return null;
    return { username: decoded.slice(0, colon), password: decoded.slice(colon + 1) };
  } catch {
    return null;
  }
}

/**
 * Source proxy — allows encoders (BUTT, RadioBoss, Icecast-compatible) to connect
 * via the app's HTTPS port (443) instead of directly to Icecast port 8000.
 *
 * Encoder settings:
 *   Server:   <your-app-domain>
 *   Port:     443
 *   Mount:    /api/source/<stationId>
 *   Username: source
 *   Password: <station sourcePassword>
 *   Protocol: Icecast/HTTP (PUT mode)
 */
export async function PUT(req: NextRequest, { params }: Ctx) {
  const { stationId } = await params;

  const station = await db.station.findUnique({
    where: { id: stationId },
    select: { id: true, name: true, mountPath: true, harborPort: true, sourceUsername: true, sourcePassword: true },
  });

  if (!station) {
    return new NextResponse("Station not found", { status: 404 });
  }

  const creds = parseBasicAuth(req);
  if (!creds || creds.username !== station.sourceUsername || creds.password !== station.sourcePassword) {
    return new NextResponse("Unauthorized", {
      status: 401,
      headers: { "WWW-Authenticate": 'Basic realm="OpenRadio Source"' },
    });
  }

  // Live audio goes to the station's Liquidsoap live input (its own port),
  // NOT straight to the Icecast mount: AutoDJ holds that mount, so Icecast
  // would answer "Mountpoint in use". Liquidsoap puts the live show on air
  // over the music and returns to the music when the encoder disconnects.
  const contentType = req.headers.get("content-type") || "audio/mpeg";
  if (!req.body) {
    return new NextResponse("No audio received", { status: 400 });
  }

  let socket: Awaited<ReturnType<typeof openHarborSocket>>;
  try {
    socket = await openHarborSocket(
      { id: station.id, name: station.name, harborPort: station.harborPort, sourceUsername: station.sourceUsername, sourcePassword: station.sourcePassword },
      contentType,
    );
  } catch (err) {
    return new NextResponse(
      JSON.stringify({ error: "Could not reach the radio engine", detail: err instanceof Error ? err.message : "Unknown" }),
      { status: 502, headers: { "Content-Type": "application/json" } }
    );
  }

  // Pump the encoder's audio into Liquidsoap until either side hangs up.
  const reader = req.body.getReader();
  let closed = false;
  socket.on("close", () => {
    closed = true;
    reader.cancel().catch(() => {});
  });
  try {
    while (!closed) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && !socket.write(Buffer.from(value))) {
        await new Promise<void>((resolve) => socket.once("drain", () => resolve()));
      }
    }
  } catch {
    // encoder went away
  } finally {
    socket.end();
  }

  return new NextResponse(null, { status: 200, headers: { "Access-Control-Allow-Origin": "*" } });
}

// Also handle SOURCE method by routing through PUT logic (some encoders use SOURCE)
export async function POST(req: NextRequest, ctx: Ctx) {
  // BUTT/Darkice may POST instead of PUT in some modes
  return PUT(req, ctx);
}

// Return encoder info for GET requests
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { stationId } = await params;
  const station = await db.station.findUnique({
    where: { id: stationId },
    select: { id: true, name: true, mountPath: true, sourceUsername: true },
  });
  if (!station) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({
    station: station.name,
    mount: station.mountPath,
    protocol: "Icecast/HTTP PUT",
    note: "Connect your encoder via HTTPS on port 443 using this proxy endpoint.",
  });
}
