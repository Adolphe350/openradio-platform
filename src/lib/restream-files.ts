import { mkdir, rename, rm, stat, writeFile } from "fs/promises";
import path from "path";

import { env } from "@/lib/env";

/**
 * Files the TikTok/YouTube video reads (shared "restream" volume, read by the
 * hls service's ffmpeg drawtext with reload=1):
 *   <id>.name.txt  station name (top of the video)
 *   <id>.now.txt   what is playing / "LIVE NOW" (bottom of the video)
 *   <id>.wall.jpg|png|webp  the creator's wallpaper (optional)
 */

/** Fit the video width: long names/titles get "…". */
function fit(text: string, max: number) {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function clean(text: string) {
  // one line, no control characters; drawtext shows text files literally
  return text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 90);
}

async function atomicWrite(file: string, data: string | Buffer) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, data);
  await rename(tmp, file); // ffmpeg never reads a half-written file
}

export function overlayPaths(stationId: string) {
  const dir = env.RESTREAM_DIR;
  return {
    name: path.join(dir, `${stationId}.name.txt`),
    now: path.join(dir, `${stationId}.now.txt`),
  };
}

export async function writeOverlayName(stationId: string, name: string) {
  await atomicWrite(overlayPaths(stationId).name, fit(clean(name), 26) || " ");
}

export async function writeNowPlaying(stationId: string, text: string) {
  await atomicWrite(overlayPaths(stationId).now, fit(clean(text), 40) || " ").catch(() => {});
}

const WALL_EXTS = ["jpg", "png", "webp"] as const;
export type WallExt = (typeof WALL_EXTS)[number];

function wallPath(stationId: string, ext: WallExt) {
  return path.join(env.RESTREAM_DIR, `${stationId}.wall.${ext}`);
}

export async function writeWallpaper(stationId: string, data: Buffer, ext: WallExt) {
  for (const e of WALL_EXTS) if (e !== ext) await rm(wallPath(stationId, e), { force: true });
  await atomicWrite(wallPath(stationId, ext), data);
}

export async function removeWallpaper(stationId: string) {
  for (const e of WALL_EXTS) await rm(wallPath(stationId, e), { force: true });
}

/** The current wallpaper file and its change time, if the station has one. */
export async function findWallpaper(stationId: string): Promise<{ file: string; ext: WallExt; version: number } | null> {
  for (const ext of WALL_EXTS) {
    const file = wallPath(stationId, ext);
    try {
      const st = await stat(file);
      return { file, ext, version: Math.round(st.mtimeMs) };
    } catch {
      /* not this one */
    }
  }
  return null;
}
