import { NextRequest, NextResponse } from "next/server";

import { getApiUser } from "@/lib/api-auth";
import { db } from "@/lib/db";
import { isLive, startLive, stopLive } from "@/lib/live-input";
import { writeNowPlaying } from "@/lib/restream-files";
import { recordingState, startRecording, stopRecording } from "@/lib/live-recorder";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Ctx = { params: Promise<{ stationId: string }> };

async function ownedStation(stationId: string) {
  const user = await getApiUser();
  if (!user) return { error: NextResponse.json({ error: "Please sign in again" }, { status: 401 }) };
  const station = await db.station.findFirst({ where: { id: stationId, ownerId: user.id }, select: { id: true } });
  if (!station) return { error: NextResponse.json({ error: "Station not found" }, { status: 404 }) };
  return { user };
}

/** Is this station live from the browser right now? */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { stationId } = await params;
  const owned = await ownedStation(stationId);
  if (owned.error) return owned.error;
  return NextResponse.json({ live: isLive(stationId), recording: recordingState(stationId) });
}

/** { action: "start", mimeType } opens the live line; { action: "stop" } ends the show. */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { stationId } = await params;
  const owned = await ownedStation(stationId);
  if (owned.error) return owned.error;

  const body = (await req.json().catch(() => ({}))) as { action?: string; mimeType?: string; title?: string; on?: boolean };
  if (body.action === "stop") {
    stopLive(stationId);
    await writeNowPlaying(stationId, "Live radio");
    return NextResponse.json({ live: false });
  }
  if (body.action === "nowplaying") {
    // song picked in the browser studio → shown on the TikTok video
    const title = typeof body.title === "string" ? body.title.trim() : "";
    await writeNowPlaying(stationId, title ? `LIVE · ${title}` : "LIVE NOW");
    return NextResponse.json({ ok: true });
  }
  if (body.action === "record") {
    // Record button: only while this presenter is live
    if (body.on) {
      if (!isLive(stationId)) return NextResponse.json({ error: "Go live first, then press Record." }, { status: 409 });
      const rec = await startRecording(stationId);
      return NextResponse.json({ recording: rec });
    }
    stopRecording(stationId);
    return NextResponse.json({ recording: null });
  }
  if (body.action !== "start") {
    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  }

  const mimeType = (body.mimeType || "audio/webm").split(";")[0].trim();
  if (!/^audio\/(webm|ogg|mpeg|mp4|aac)$/.test(mimeType)) {
    return NextResponse.json({ error: "This browser records audio in a format we cannot broadcast. Please use Chrome, Edge or Firefox." }, { status: 415 });
  }

  try {
    const token = await startLive(stationId, owned.user.id, mimeType);
    await writeNowPlaying(stationId, "LIVE NOW");
    return NextResponse.json({ live: true, token });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not go live" },
      { status: 502 },
    );
  }
}
