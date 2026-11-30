import { NextRequest, NextResponse } from "next/server";
import { mkdir, writeFile } from "fs/promises";
import path from "path";

import { getApiUser } from "@/lib/api-auth";
import { db } from "@/lib/db";
import { generateStationConfig } from "@/lib/generate-station-config";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Ctx = { params: Promise<{ stationId: string }> };

const MIME_BY_EXT: Record<string, string> = { mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", wav: "audio/wav", ogg: "audio/ogg", flac: "audio/flac", webm: "audio/webm" };
const ALLOWED = new Set([...Object.values(MIME_BY_EXT), "audio/mp3", "audio/x-wav", "audio/x-m4a", "audio/x-flac"]);
const MAX = 30 * 1024 * 1024;

async function ownedStation(stationId: string) {
  const user = await getApiUser();
  if (!user) return null;
  return db.station.findFirst({ where: { id: stationId, ownerId: user.id }, select: { id: true } });
}

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { stationId } = await params;
  if (!(await ownedStation(stationId))) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const ads = await db.stationAd.findMany({
    where: { stationId },
    orderBy: { createdAt: "desc" },
    select: { id: true, title: true, durationSec: true, kind: true },
  });
  return NextResponse.json({ ads });
}

/** Upload an ad / jingle (multipart "file", optional "title"). It stays until deleted. */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { stationId } = await params;
  if (!(await ownedStation(stationId))) return NextResponse.json({ error: "Please sign in again" }, { status: 401 });

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!file || typeof file === "string") return NextResponse.json({ error: "Choose an audio file" }, { status: 400 });
  if (file.size > MAX) return NextResponse.json({ error: "Too big (max 30 MB)" }, { status: 413 });

  const ext = (file.name.split(".").pop() ?? "").toLowerCase();
  const mimeType = ALLOWED.has(file.type) ? file.type : MIME_BY_EXT[ext];
  if (!mimeType || !MIME_BY_EXT[ext]) return NextResponse.json({ error: "Use an MP3, M4A, WAV, OGG or AAC file" }, { status: 415 });

  const dir = path.join(env.UPLOAD_DIR, stationId, "ads");
  await mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`);
  await writeFile(filePath, Buffer.from(await file.arrayBuffer()));

  const rawTitle = String(form?.get("title") ?? "").trim() || file.name.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ");
  const duration = Number(form?.get("durationSec"));
  const kind = form?.get("kind") === "jingle" ? "jingle" : "ad";
  const ad = await db.stationAd.create({
    data: {
      stationId,
      title: rawTitle.slice(0, 120),
      filePath,
      mimeType,
      sizeBytes: file.size,
      kind,
      durationSec: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : null,
    },
    select: { id: true, title: true, durationSec: true, kind: true, times: true, perDay: true },
  });
  await generateStationConfig(stationId).catch(() => {});
  return NextResponse.json({ ad });
}
