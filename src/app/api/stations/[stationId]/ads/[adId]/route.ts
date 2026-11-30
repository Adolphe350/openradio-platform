import { NextRequest, NextResponse } from "next/server";
import { rm } from "fs/promises";

import { cleanTimes, PER_DAY_CHOICES } from "@/lib/ad-schedule";
import { getApiUser } from "@/lib/api-auth";
import { db } from "@/lib/db";
import { generateStationConfig } from "@/lib/generate-station-config";
import { serveFile } from "@/lib/serve-file";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Ctx = { params: Promise<{ stationId: string; adId: string }> };

async function ownedAd(stationId: string, adId: string) {
  const user = await getApiUser();
  if (!user) return null;
  return db.stationAd.findFirst({ where: { id: adId, stationId, station: { ownerId: user.id } } });
}

/** The ad's audio (played in the presenter's live studio). */
export async function GET(req: NextRequest, { params }: Ctx) {
  const { stationId, adId } = await params;
  const ad = await ownedAd(stationId, adId);
  if (!ad) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return serveFile(ad.filePath, { mimeType: ad.mimeType, rangeHeader: req.headers.get("range") });
}

/** Save an ad's schedule: { times: "08:00,12:30", perDay: 4 } */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { stationId, adId } = await params;
  const ad = await ownedAd(stationId, adId);
  if (!ad) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const body = (await req.json().catch(() => ({}))) as { times?: string; perDay?: number };
  const times = cleanTimes(body.times).join(",");
  const n = Math.round(Number(body.perDay) || 0);
  const perDay = PER_DAY_CHOICES.includes(n) ? n : 0;
  const saved = await db.stationAd.update({
    where: { id: ad.id },
    data: { times, perDay, lastSlotKey: null },
    select: { id: true, title: true, durationSec: true, kind: true, times: true, perDay: true },
  });
  await generateStationConfig(stationId).catch(() => {});
  return NextResponse.json({ ad: saved });
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { stationId, adId } = await params;
  const ad = await ownedAd(stationId, adId);
  if (!ad) return NextResponse.json({ error: "Not found" }, { status: 404 });
  await db.stationAd.delete({ where: { id: ad.id } });
  await rm(ad.filePath, { force: true });
  await generateStationConfig(stationId).catch(() => {});
  return NextResponse.json({ ok: true });
}
