import { NextRequest, NextResponse } from "next/server";
import { readFile } from "fs/promises";

import { getApiUser } from "@/lib/api-auth";
import { db } from "@/lib/db";
import { refreshRestreamConfig } from "@/lib/generate-station-config";
import { findWallpaper, removeWallpaper, writeWallpaper, type WallExt } from "@/lib/restream-files";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Ctx = { params: Promise<{ stationId: string }> };

const EXT: Record<string, WallExt> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const MIME: Record<WallExt, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };
const MAX = 8 * 1024 * 1024;

async function owner(stationId: string) {
  const user = await getApiUser();
  if (!user) return null;
  return db.station.findFirst({ where: { id: stationId, ownerId: user.id }, select: { id: true } });
}

/** The current wallpaper (owner only — it is shown as a preview). */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { stationId } = await params;
  if (!(await owner(stationId))) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const wall = await findWallpaper(stationId);
  if (!wall) return NextResponse.json({ error: "No wallpaper" }, { status: 404 });
  const buf = await readFile(wall.file);
  return new NextResponse(new Uint8Array(buf), { headers: { "Content-Type": MIME[wall.ext], "Cache-Control": "private, no-cache" } });
}

/** Upload a picture for the TikTok video (multipart "file"). */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { stationId } = await params;
  if (!(await owner(stationId))) return NextResponse.json({ error: "Please sign in again" }, { status: 401 });

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!file || typeof file === "string") return NextResponse.json({ error: "Choose a picture first" }, { status: 400 });
  const ext = EXT[file.type];
  if (!ext) return NextResponse.json({ error: "Use a JPG, PNG or WEBP picture" }, { status: 415 });
  if (file.size > MAX) return NextResponse.json({ error: "Picture too big (max 8 MB)" }, { status: 413 });

  await writeWallpaper(stationId, Buffer.from(await file.arrayBuffer()), ext);
  await refreshRestreamConfig(stationId);
  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { stationId } = await params;
  if (!(await owner(stationId))) return NextResponse.json({ error: "Please sign in again" }, { status: 401 });
  await removeWallpaper(stationId);
  await refreshRestreamConfig(stationId);
  return NextResponse.json({ ok: true });
}
