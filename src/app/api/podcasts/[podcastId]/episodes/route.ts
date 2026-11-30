import { NextRequest, NextResponse } from "next/server";
import { mkdir, writeFile } from "fs/promises";
import path from "path";

import { getApiUser } from "@/lib/api-auth";
import { db } from "@/lib/db";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const EXT_BY_MIME: Record<string, string> = {
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/aac": "aac",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/ogg": "ogg",
  "audio/webm": "webm",
  "audio/flac": "flac",
};

/** Upload (or record in the browser) a podcast episode: multipart { file, title, description? }. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ podcastId: string }> }) {
  const user = await getApiUser();
  if (!user) return NextResponse.json({ error: "Please sign in again" }, { status: 401 });

  const { podcastId } = await params;
  const podcast = await db.podcast.findFirst({ where: { id: podcastId, ownerId: user.id }, select: { id: true } });
  if (!podcast) return NextResponse.json({ error: "Podcast not found" }, { status: 404 });

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!file || typeof file === "string") return NextResponse.json({ error: "Choose an audio file first" }, { status: 400 });

  const maxBytes = Math.max(env.MAX_UPLOAD_BYTES, 200 * 1024 * 1024);
  if (file.size > maxBytes) {
    return NextResponse.json({ error: `File too large (max ${Math.round(maxBytes / 1024 / 1024)} MB)` }, { status: 413 });
  }
  const mime = (file.type || "").split(";")[0];
  const ext = EXT_BY_MIME[mime];
  if (!ext) return NextResponse.json({ error: "Please upload an audio file (MP3, M4A, WAV, OGG)" }, { status: 415 });

  const title = String(form?.get("title") ?? "").trim() || file.name.replace(/\.[^.]+$/, "") || "New episode";
  const description = String(form?.get("description") ?? "").trim() || null;

  const safeName = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${ext}`;
  const dir = path.join(env.UPLOAD_DIR, "podcasts", podcastId);
  await mkdir(dir, { recursive: true });
  const filePath = path.join(dir, safeName);
  await writeFile(filePath, Buffer.from(await file.arrayBuffer()));

  const durationRaw = Number(form?.get("durationSec"));
  const episode = await db.episode.create({
    data: {
      podcastId,
      title: title.slice(0, 200),
      description,
      filePath,
      fileUrl: `/api/podcasts/${podcastId}/files/${safeName}`,
      mimeType: mime,
      sizeBytes: file.size,
      durationSec: Number.isFinite(durationRaw) && durationRaw > 0 ? Math.round(durationRaw) : null,
    },
  });

  return NextResponse.json({ episode }, { status: 201 });
}
