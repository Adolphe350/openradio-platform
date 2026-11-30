import { NextRequest, NextResponse } from "next/server";

import { getApiUser } from "@/lib/api-auth";
import { pushLiveChunk } from "@/lib/live-input";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_CHUNK = 2 * 1024 * 1024;

/** One ~1 s piece of the browser's live recording. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ stationId: string }> }) {
  const { stationId } = await params;
  const user = await getApiUser();
  if (!user) return NextResponse.json({ error: "Please sign in again" }, { status: 401 });

  const buf = Buffer.from(await req.arrayBuffer());
  if (buf.byteLength > MAX_CHUNK) return NextResponse.json({ error: "Chunk too large" }, { status: 413 });
  if (buf.byteLength === 0) return NextResponse.json({ ok: true });

  // Only the user who started the show can feed it (checked inside).
  if (!pushLiveChunk(stationId, user.id, buf)) {
    return NextResponse.json({ error: "The live show is not running" }, { status: 409 });
  }
  return NextResponse.json({ ok: true });
}
