import { NextRequest, NextResponse } from "next/server";

import { getApiUser } from "@/lib/api-auth";
import { pushLiveChunk } from "@/lib/live-input";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_CHUNK = 4 * 1024 * 1024;

/** The browser's next piece(s) of live audio (everything recorded since the last send). */
export async function POST(req: NextRequest, { params }: { params: Promise<{ stationId: string }> }) {
  const { stationId } = await params;
  const user = await getApiUser();
  if (!user) return NextResponse.json({ error: "Please sign in again" }, { status: 401 });

  const buf = Buffer.from(await req.arrayBuffer());
  if (buf.byteLength > MAX_CHUNK) return NextResponse.json({ error: "Chunk too large" }, { status: 413 });
  if (buf.byteLength === 0) return NextResponse.json({ ok: true });

  // Only the user who started the show can feed it (checked inside).
  const seqHeader = req.headers.get("x-chunk-seq");
  const seq = seqHeader ? Number(seqHeader) : undefined;
  const result = pushLiveChunk(stationId, user.id, buf, seq, req.headers.get("x-live-session") ?? undefined);
  if (result === "other") {
    return NextResponse.json({ error: "You went live from another tab or device", reason: "other" }, { status: 409 });
  }
  if (result === "gone") {
    return NextResponse.json({ error: "The live show is not running", reason: "gone" }, { status: 409 });
  }
  return NextResponse.json({ ok: true });
}
