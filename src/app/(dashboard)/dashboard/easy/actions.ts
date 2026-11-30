"use server";

import crypto from "crypto";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { generateStationConfig } from "@/lib/generate-station-config";
import { generateUniqueMountPath } from "@/lib/mount";
import { slugify } from "@/lib/slug";
import { normalizeStationTimeZone } from "@/lib/timezones";
import { UI_MODE_COOKIE } from "@/lib/ui-mode";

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
