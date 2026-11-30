import { NextRequest, NextResponse } from "next/server";

import { getApiUser } from "@/lib/api-auth";
import { db } from "@/lib/db";
import { serveFile } from "@/lib/serve-file";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Ctx = { params: Promise<{ stationId: string; recordingId: string }> };

/** Play (or with ?download=1, download) a recorded live show. Owner only. */
export async function GET(req: NextRequest, { params }: Ctx) {
  const { stationId, recordingId } = await params;
  const user = await getApiUser();
  if (!user) return NextResponse.json({ error: "Please sign in" }, { status: 401 });
  const rec = await db.recording.findFirst({
    where: { id: recordingId, stationId, station: { ownerId: user.id } },
    select: { filePath: true, mimeType: true, title: true },
  });
  if (!rec?.filePath) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const mimeType = rec.mimeType || (rec.filePath.endsWith(".mp3") ? "audio/mpeg" : "audio/webm");
  const ext = mimeType === "audio/mpeg" ? "mp3" : "webm";
  const download = req.nextUrl.searchParams.get("download") === "1";
  return serveFile(rec.filePath, {
    mimeType,
    rangeHeader: req.headers.get("range"),
    downloadName: download ? `${(rec.title || "live-show").slice(0, 80)}.${ext}` : undefined,
  });
}
