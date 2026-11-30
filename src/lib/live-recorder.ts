import { spawn } from "child_process";
import { createWriteStream, type WriteStream } from "fs";
import { mkdir, rm, stat } from "fs/promises";
import path from "path";

import { db } from "@/lib/db";
import { env } from "@/lib/env";

/**
 * Records a browser live show: the same WebM/Opus pieces that go on air are
 * appended to a file. When the show ends the file is converted to MP3 (plays
 * everywhere: browsers, podcast apps, the radio's AutoDJ) and kept in the
 * station's "Recorded shows" until the presenter deletes it.
 */

export type ActiveRecording = { id: string; file: string; stream: WriteStream; startedAt: number };

export function recordingsDir(stationId: string) {
  return path.join(env.UPLOAD_DIR, stationId, "recordings");
}

export async function startRecording(stationId: string, stationName: string): Promise<ActiveRecording> {
  const dir = recordingsDir(stationId);
  await mkdir(dir, { recursive: true });
  const now = new Date();
  const base = `${now.toISOString().replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 7)}`;
  const file = path.join(dir, `${base}.webm`);
  const title = `${stationName} live – ${now.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })} UTC`;
  const rec = await db.recording.create({
    data: { stationId, status: "recording", title, filePath: file, mimeType: "audio/webm", startedAt: now },
  });
  const stream = createWriteStream(file, { flags: "a" });
  stream.on("error", (err) => console.error("[recorder] write error", err));
  return { id: rec.id, file, stream, startedAt: now.getTime() };
}

export function writeRecording(rec: ActiveRecording | null, chunk: Buffer) {
  if (rec && !rec.stream.destroyed) rec.stream.write(chunk);
}

/** Close the file, then convert it to MP3 in the background. */
export function finishRecording(rec: ActiveRecording | null) {
  if (!rec) return;
  const durationSec = Math.round((Date.now() - rec.startedAt) / 1000);
  rec.stream.end(() => {
    void processRecording(rec.id, rec.file, durationSec);
  });
}

async function processRecording(id: string, webm: string, durationSec: number) {
  const size = await stat(webm).then((s) => s.size).catch(() => 0);
  if (size < 2000 || durationSec < 3) {
    // nothing useful was recorded
    await rm(webm, { force: true });
    await db.recording.delete({ where: { id } }).catch(() => {});
    return;
  }
  await db.recording.update({ where: { id }, data: { status: "processing", endedAt: new Date(), durationSec, sizeBytes: size } }).catch(() => {});

  const mp3 = webm.replace(/\.webm$/, ".mp3");
  const ok = await new Promise<boolean>((resolve) => {
    const p = spawn("nice", ["-n", "10", "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", webm, "-vn", "-c:a", "libmp3lame", "-b:a", "128k", "-ar", "44100", mp3], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    let err = "";
    p.stderr.on("data", (d) => (err = (err + String(d)).slice(-2000)));
    p.on("error", () => resolve(false));
    p.on("close", (code) => {
      if (code !== 0) console.error("[recorder] ffmpeg failed", code, err.slice(-500));
      resolve(code === 0);
    });
  });

  if (ok) {
    const mp3Size = await stat(mp3).then((s) => s.size).catch(() => 0);
    await db.recording.update({ where: { id }, data: { status: "done", filePath: mp3, mimeType: "audio/mpeg", sizeBytes: mp3Size } }).catch(() => {});
    await rm(webm, { force: true });
  } else {
    // keep the original; browsers can still play WebM
    await db.recording.update({ where: { id }, data: { status: "done" } }).catch(() => {});
  }
}

/** After an app restart: finish recordings that were cut off mid-show. */
export async function recoverRecordings() {
  const stuck = await db.recording.findMany({
    where: { status: { in: ["recording", "processing"] }, filePath: { endsWith: ".webm" } },
    select: { id: true, filePath: true, startedAt: true, durationSec: true },
  });
  for (const r of stuck) {
    const st = await stat(r.filePath!).catch(() => null);
    const guess = r.durationSec ?? (st ? Math.round((st.mtimeMs - r.startedAt.getTime()) / 1000) : 0);
    await processRecording(r.id, r.filePath!, Math.max(guess, 0));
  }
}
