/**
 * GET /api/internal/due-ad/[stationId]
 *
 * Polled by Liquidsoap (~every 20 s). Returns the path of ONE scheduled ad
 * whose time has come (see lib/ad-schedule), and marks that slot as served,
 * or an empty 200 when nothing is due. The ad then plays at the next song
 * break of the non-stop music.
 */
import { NextRequest, NextResponse } from "next/server";

import { dueSlotKey, zonedNow } from "@/lib/ad-schedule";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { normalizeStationTimeZone } from "@/lib/timezones";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Ctx = { params: Promise<{ stationId: string }> };

export async function GET(req: NextRequest, { params }: Ctx) {
  const secret = req.headers.get("x-poll-secret") ?? req.nextUrl.searchParams.get("secret") ?? "";
  if (secret !== env.METRICS_POLL_SECRET) return new NextResponse("", { status: 401 });
  const { stationId } = await params;

  const station = await db.station.findUnique({ where: { id: stationId }, select: { timezone: true } });
  if (!station) return new NextResponse("", { status: 200 });

  const ads = await db.stationAd.findMany({
    where: { stationId, kind: "ad", OR: [{ perDay: { gt: 0 } }, { NOT: { times: "" } }] },
    select: { id: true, filePath: true, times: true, perDay: true, lastSlotKey: true },
    orderBy: { createdAt: "asc" },
  });
  const now = zonedNow(normalizeStationTimeZone(station.timezone));

  for (const ad of ads) {
    const key = dueSlotKey(ad.times, ad.perDay, ad.lastSlotKey, now);
    if (!key) continue;
    // claim the slot (only one poll can win it)
    const claimed = await db.stationAd.updateMany({
      where: { id: ad.id, OR: [{ lastSlotKey: null }, { lastSlotKey: { not: key } }] },
      data: { lastSlotKey: key },
    });
    if (claimed.count === 0) continue;
    const uri = ad.filePath.startsWith(`${env.UPLOAD_DIR}/`) ? ad.filePath.replace(env.UPLOAD_DIR, "/uploads") : ad.filePath;
    return new NextResponse(uri, { status: 200, headers: { "content-type": "text/plain" } });
  }
  return new NextResponse("", { status: 200 });
}
