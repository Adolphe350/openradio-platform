"use server";

import crypto from "crypto";
import { copyFile, mkdir, rm } from "fs/promises";
import path from "path";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { generateStationConfig } from "@/lib/generate-station-config";
import { generateUniqueMountPath } from "@/lib/mount";
import { slugify } from "@/lib/slug";
import { normalizeStationTimeZone } from "@/lib/timezones";
import { UI_MODE_COOKIE } from "@/lib/ui-mode";
import { normalizeSharing } from "@/lib/playlist-access";

function val(fd: FormData, k: string) {
  const v = fd.get(k);
  return typeof v === "string" ? v.trim() : "";
}

async function owned(stationId: string, userId: string) {
  const station = await db.station.findFirst({ where: { id: stationId, ownerId: userId } });
  if (!station) redirect("/dashboard");
  return station;
}

export async function setUiModeAction(fd: FormData) {
  await requireUser();
  const mode = val(fd, "mode") === "advanced" ? "advanced" : "simple";
  const store = await cookies();
  store.set(UI_MODE_COOKIE, mode, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
  const back = val(fd, "back");
  redirect(back.startsWith("/dashboard") ? back : "/dashboard");
}

async function uniqueStationSlug(name: string) {
  const base = slugify(name) || "my-radio";
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    const exists = await db.station.findUnique({ where: { slug: candidate }, select: { id: true } });
    if (!exists) return candidate;
  }
}

/** One field: the radio's name. It goes on air straight away. */
export async function createEasyStationAction(fd: FormData) {
  const user = await requireUser();
  const name = val(fd, "name");
  const description = val(fd, "description") || null;
  const timezone = normalizeStationTimeZone(val(fd, "timezone") || "UTC");
  const back = val(fd, "back") || "/dashboard/easy/new";

  if (name.length < 3) {
    redirect(`${back}?error=${encodeURIComponent("Give your radio a name (at least 3 letters).")}`);
  }

  const slug = await uniqueStationSlug(name);
  const station = await db.station.create({
    data: {
      ownerId: user.id,
      name: name.slice(0, 80),
      slug,
      description,
      genre: "Music",
      timezone,
      status: "ACTIVE",
      mountPath: await generateUniqueMountPath(slug),
      sourceUsername: "source",
      sourcePassword: crypto.randomBytes(12).toString("hex"),
    },
  });
  await db.playlist.create({
    data: { stationId: station.id, createdById: user.id, name: "Main Rotation", description: "Default AutoDJ rotation", isDefault: true },
  });
  await generateStationConfig(station.id).catch(() => {});

  revalidatePath("/dashboard");
  redirect(`/dashboard/easy/music?s=${station.id}&new=1`);
}

/** The one big switch: radio on air or off. */
export async function setEasyStationOnAirAction(fd: FormData) {
  const user = await requireUser();
  const stationId = val(fd, "stationId");
  await owned(stationId, user.id);
  const on = val(fd, "on") === "1";
  await db.station.update({ where: { id: stationId }, data: { status: on ? "ACTIVE" : "PAUSED" } });
  await generateStationConfig(stationId).catch(() => {});
  revalidatePath("/dashboard");
  redirect(`/dashboard?s=${stationId}`);
}

export async function deleteEasyTrackAction(fd: FormData) {
  const user = await requireUser();
  const stationId = val(fd, "stationId");
  const trackId = val(fd, "trackId");
  await owned(stationId, user.id);
  await db.track.deleteMany({ where: { id: trackId, stationId } });
  await generateStationConfig(stationId).catch(() => {});
  revalidatePath("/dashboard/easy/music");
}

/** Programme playlist settings: who can use it, and whether it mixes into the non-stop music. */
export async function savePlaylistSettingsAction(fd: FormData) {
  const user = await requireUser();
  const stationId = val(fd, "stationId");
  await owned(stationId, user.id);
  const playlist = await db.playlist.findFirst({ where: { id: val(fd, "playlistId"), stationId }, select: { id: true, isDefault: true } });
  if (!playlist) throw new Error("Playlist not found");
  await db.playlist.update({
    where: { id: playlist.id },
    data: {
      sharing: normalizeSharing(val(fd, "sharing")),
      // Main Rotation IS the non-stop music, so it can never be switched off
      autoDj: playlist.isDefault ? true : val(fd, "autoDj") === "1",
    },
  });
  await generateStationConfig(stationId).catch(() => {});
  revalidatePath("/dashboard/easy/music");
}

/** "Also stream to TikTok / YouTube / Facebook" */
export async function saveRestreamAction(fd: FormData) {
  const user = await requireUser();
  const stationId = val(fd, "stationId");
  await owned(stationId, user.id);

  const enabled = val(fd, "enabled") === "1";
  const url = val(fd, "url");
  const key = val(fd, "key");
  const back = `/dashboard/easy/live?s=${stationId}`;

  if (enabled && !/^rtmps?:\/\/\S+$/i.test(url)) {
    redirect(`${back}&rs_error=${encodeURIComponent("Paste the Server URL from TikTok. It starts with rtmp://")}`);
  }

  await db.station.update({
    where: { id: stationId },
    data: {
      restreamEnabled: enabled,
      restreamUrl: url || null,
      // keep the saved key when the field is left empty (we never show it back)
      ...(key ? { restreamKey: key } : {}),
    },
  });
  await generateStationConfig(stationId).catch(() => {});
  revalidatePath("/dashboard/easy/live");
  redirect(`${back}&rs_saved=1`);
}

export async function createEasyPodcastAction(fd: FormData) {
  const user = await requireUser();
  const title = val(fd, "title");
  if (title.length < 2) {
    redirect(`/dashboard/easy/podcasts?error=${encodeURIComponent("Give your podcast a name.")}`);
  }
  const base = slugify(title) || "podcast";
  let slug = base;
  for (let n = 2; await db.podcast.findUnique({ where: { slug }, select: { id: true } }); n++) slug = `${base}-${n}`;

  const podcast = await db.podcast.create({
    data: { ownerId: user.id, title: title.slice(0, 120), slug, author: user.name, description: val(fd, "description") || null },
  });
  revalidatePath("/dashboard/easy/podcasts");
  redirect(`/dashboard/easy/podcasts/${podcast.id}`);
}

export async function deleteEasyEpisodeAction(fd: FormData) {
  const user = await requireUser();
  const podcastId = val(fd, "podcastId");
  const episodeId = val(fd, "episodeId");
  const podcast = await db.podcast.findFirst({ where: { id: podcastId, ownerId: user.id }, select: { id: true } });
  if (!podcast) redirect("/dashboard/easy/podcasts");
  await db.episode.deleteMany({ where: { id: episodeId, podcastId } });
  revalidatePath(`/dashboard/easy/podcasts/${podcastId}`);
}

// ── Recorded live shows ──────────────────────────────────────────────────────

async function ownedRecording(fd: FormData, userId: string) {
  const stationId = val(fd, "stationId");
  const recordingId = val(fd, "recordingId");
  await owned(stationId, userId);
  const rec = await db.recording.findFirst({ where: { id: recordingId, stationId } });
  if (!rec?.filePath || rec.status !== "done") redirect(`/dashboard/easy/live?s=${stationId}&rec_error=${encodeURIComponent("That recording is not ready yet.")}#recordings`);
  return { stationId, rec: rec as typeof rec & { filePath: string } };
}

function recExt(rec: { filePath: string }) {
  return rec.filePath.endsWith(".mp3") ? "mp3" : "webm";
}

export async function renameRecordingAction(fd: FormData) {
  const user = await requireUser();
  const stationId = val(fd, "stationId");
  await owned(stationId, user.id);
  const title = val(fd, "title").slice(0, 150);
  if (title) await db.recording.updateMany({ where: { id: val(fd, "recordingId"), stationId }, data: { title } });
  revalidatePath("/dashboard/easy/live");
}

export async function deleteRecordingAction(fd: FormData) {
  const user = await requireUser();
  const stationId = val(fd, "stationId");
  await owned(stationId, user.id);
  const rec = await db.recording.findFirst({ where: { id: val(fd, "recordingId"), stationId } });
  if (rec) {
    await db.recording.delete({ where: { id: rec.id } });
    if (rec.filePath) await rm(rec.filePath, { force: true }).catch(() => {});
  }
  revalidatePath("/dashboard/easy/live");
}

/** Put a recorded show in the radio's music, so the non-stop radio replays it. */
export async function recordingToRadioAction(fd: FormData) {
  const user = await requireUser();
  const { stationId, rec } = await ownedRecording(fd, user.id);
  const ext = recExt(rec);
  const safeName = `${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
  const dir = path.join(env.UPLOAD_DIR, stationId);
  await mkdir(dir, { recursive: true });
  const filePath = path.join(dir, safeName);
  await copyFile(rec.filePath, filePath);

  await db.$transaction(async (tx) => {
    const track = await tx.track.create({
      data: {
        stationId,
        createdByUserId: user.id,
        title: rec.title || "Live show",
        artist: "Live show",
        durationSec: rec.durationSec,
        filePath,
        fileSizeBytes: rec.sizeBytes,
        mimeType: rec.mimeType || (ext === "mp3" ? "audio/mpeg" : "audio/webm"),
        fileUrl: `/api/stations/${stationId}/files/${safeName}`,
      },
    });
    const playlist = await tx.playlist.upsert({
      where: { stationId_name: { stationId, name: "Main Rotation" } },
      update: {},
      create: { stationId, createdById: user.id, name: "Main Rotation", isDefault: true },
    });
    const top = await tx.playlistTrack.aggregate({ where: { playlistId: playlist.id }, _max: { position: true } });
    await tx.playlistTrack.create({ data: { playlistId: playlist.id, trackId: track.id, position: (top._max.position ?? 0) + 1 } });
  });
  await generateStationConfig(stationId).catch(() => {});
  redirect(`/dashboard/easy/live?s=${stationId}&rec_done=radio#recordings`);
}

/** Publish a recorded show as a podcast episode. */
export async function recordingToPodcastAction(fd: FormData) {
  const user = await requireUser();
  const { stationId, rec } = await ownedRecording(fd, user.id);
  const podcast = await db.podcast.findFirst({ where: { id: val(fd, "podcastId"), ownerId: user.id }, select: { id: true } });
  if (!podcast) redirect(`/dashboard/easy/live?s=${stationId}&rec_error=${encodeURIComponent("Choose one of your podcasts first.")}#recordings`);

  const ext = recExt(rec);
  const safeName = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${ext}`;
  const dir = path.join(env.UPLOAD_DIR, "podcasts", podcast.id);
  await mkdir(dir, { recursive: true });
  const filePath = path.join(dir, safeName);
  await copyFile(rec.filePath, filePath);
  await db.episode.create({
    data: {
      podcastId: podcast.id,
      title: rec.title || "Live show",
      filePath,
      fileUrl: `/api/podcasts/${podcast.id}/files/${safeName}`,
      durationSec: rec.durationSec,
      sizeBytes: rec.sizeBytes,
      mimeType: rec.mimeType || (ext === "mp3" ? "audio/mpeg" : "audio/webm"),
    },
  });
  revalidatePath(`/dashboard/easy/podcasts/${podcast.id}`);
  redirect(`/dashboard/easy/live?s=${stationId}&rec_done=podcast#recordings`);
}

/** Ads page: "play an ad after every N songs" in the non-stop music. */
export async function saveAutoAdsAction(fd: FormData) {
  const user = await requireUser();
  const stationId = val(fd, "stationId");
  await owned(stationId, user.id);
  const clamp = (k: string) => {
    const n = Number(val(fd, k));
    return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 0;
  };
  await db.station.update({ where: { id: stationId }, data: { adsEvery: clamp("adsEvery"), jinglesEvery: clamp("jinglesEvery") } });
  await generateStationConfig(stationId).catch(() => {});
  redirect(`/dashboard/easy/sounds?s=${stationId}&saved=1`);
}
