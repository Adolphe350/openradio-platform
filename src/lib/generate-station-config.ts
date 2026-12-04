/**
 * Called server-side after any station change that affects the AutoDJ
 * (status update, schedule change, playlist change, track add/remove).
 * Writes the .liq file + .m3u playlist files to the shared volume.
 *
 * The Liquidsoap script uses a hard-cut time-based switch for scheduled blocks
 * and the static all_tracks.m3u for AutoDJ. Schedule resolution at runtime is
 * handled by /api/internal/sched-track/[stationId]/[blockId] per block.
 */

import { access, writeFile, mkdir, rm } from "fs/promises";
import path from "path";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { generateLiqScript, maxBlankForGenre, type LiqConfig } from "@/lib/liquidsoap";
import { findWallpaper, overlayPaths, writeNowPlaying, writeOverlayName } from "@/lib/restream-files";
import { normalizeStationTimeZone } from "@/lib/timezones";
import { autoDjTracksWhere } from "@/lib/playlist-access";

const LIQ_CONFIG_DIR = env.LIQ_CONFIG_DIR;
const HARBOR_BASE_PORT = 9000;

/**
 * Give the station a unique live-input port (Station.harborPort), lowest free
 * one from 9000 up. The unique index makes concurrent allocations safe: a
 * clash just retries with the next free port.
 */
export async function ensureHarborPort(stationId: string): Promise<number> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const current = await db.station.findUnique({ where: { id: stationId }, select: { harborPort: true } });
    if (!current) throw new Error("Station not found");
    if (current.harborPort) return current.harborPort;

    const used = await db.station.findMany({
      where: { harborPort: { not: null } },
      select: { harborPort: true },
      orderBy: { harborPort: "asc" },
    });
    let port = HARBOR_BASE_PORT;
    for (const u of used) {
      if (u.harborPort === port) port++;
      else if ((u.harborPort ?? 0) > port) break;
    }
    try {
      await db.station.update({ where: { id: stationId }, data: { harborPort: port } });
      return port;
    } catch {
      // another station took this port at the same moment — try again
    }
  }
  throw new Error("Could not allocate a live input port");
}

/** Stop a station's stream: Liquidsoap's supervisor stops it once the .liq is gone. */
export async function removeStationConfig(stationId: string): Promise<void> {
  await rm(path.join(LIQ_CONFIG_DIR, `${stationId}.liq`), { force: true });
  await rm(path.join(env.RESTREAM_DIR, `${stationId}.conf`), { force: true });
}

/** Build the full RTMP target from the server URL + stream key the creator pasted. */
export function buildRestreamTarget(url: string | null | undefined, key: string | null | undefined): string {
  const server = (url ?? "").trim();
  const streamKey = (key ?? "").trim();
  if (!/^rtmps?:\/\//i.test(server) || /\s/.test(server + streamKey)) return "";
  if (!streamKey) return server;
  return server.endsWith("/") ? `${server}${streamKey}` : `${server}/${streamKey}`;
}

async function writeRestreamConfig(station: {
  id: string;
  name: string;
  mountPath: string;
  restreamEnabled: boolean;
  restreamUrl: string | null;
  restreamKey: string | null;
}) {
  const target = station.restreamEnabled ? buildRestreamTarget(station.restreamUrl, station.restreamKey) : "";
  const file = path.join(env.RESTREAM_DIR, `${station.id}.conf`);
  if (!target) {
    await rm(file, { force: true });
    return;
  }
  const mount = station.mountPath.startsWith("/") ? station.mountPath : `/${station.mountPath}`;
  await mkdir(env.RESTREAM_DIR, { recursive: true });

  // Text on the video: station name on top, what's playing at the bottom.
  const files = overlayPaths(station.id);
  await writeOverlayName(station.id, station.name);
  await access(files.now).catch(() => writeNowPlaying(station.id, "Live radio"));
  const wall = await findWallpaper(station.id);
  const toHls = (p: string) => p.replace(env.RESTREAM_DIR, "/restream"); // path inside the hls container
  const lines = [
    `MOUNT=${mount}`,
    `URL=${target}`,
    `NAME_FILE=${toHls(files.name)}`,
    `NOW_FILE=${toHls(files.now)}`,
    // a new picture changes IMAGE_VERSION, which restarts the video with it
    ...(wall ? [`IMAGE=${toHls(wall.file)}`, `IMAGE_VERSION=${wall.version}`] : []),
  ];
  await writeFile(file, lines.join("\n") + "\n", { encoding: "utf8", mode: 0o600 });
}

/** Re-write just the TikTok target (after a new wallpaper, name change, …). */
export async function refreshRestreamConfig(stationId: string): Promise<void> {
  const station = await db.station.findUnique({
    where: { id: stationId },
    select: { id: true, name: true, status: true, mountPath: true, restreamEnabled: true, restreamUrl: true, restreamKey: true },
  });
  if (!station || station.status !== "ACTIVE") return;
  await writeRestreamConfig(station);
}

function toLiquidsoapPath(trackPath: string | null | undefined): string {
  if (!trackPath) return "";
  if (trackPath.startsWith(`${env.UPLOAD_DIR}/`)) {
    return trackPath.replace(env.UPLOAD_DIR, "/uploads");
  }
  return trackPath;
}

export async function generateStationConfig(stationId: string): Promise<void> {
  const station = await db.station.findUnique({
    where: { id: stationId },
    include: {
      schedules: {
        where: { isActive: true },
        orderBy: [{ dayOfWeek: "asc" }, { startHour: "asc" }, { startMin: "asc" }],
      },
      playlists: {
        include: {
          tracks: { include: { track: true }, orderBy: { position: "asc" } },
        },
      },
    },
  });

  if (!station) return;

  // Only stations that are ON AIR run a stream. Draft/paused stations use no
  // server resources, which is what lets many stations share one server.
  if (station.status !== "ACTIVE") {
    await removeStationConfig(stationId);
    return;
  }

  const harborPort = station.harborPort ?? (await ensureHarborPort(stationId));

  // Build schedule entries — blockId is required by the new hard-cut .liq generator
  const schedules = station.schedules.map((s) => ({
    blockId: s.id,
    name: s.name,
    dayOfWeek: s.dayOfWeek,
    startHour: s.startHour,
    startMin: s.startMin,
    endHour: s.endHour,
    endMin: s.endMin,
    sourceType: s.sourceType as "PLAYLIST" | "PODCAST_EPISODE" | "RECORDING" | "TRACK" | "RANDOM_ALL" | "LIVE_SLOT",
    sourceId: s.sourceId,
    playlistId: s.playlistId,
  }));

  const cfg: LiqConfig = {
    stationId: station.id,
    stationName: station.name,
    mountPath: station.mountPath,
    harborPort,
    sourcePassword: station.sourcePassword,
    icecastOutputPassword: env.ICECAST_SOURCE_PASSWORD,
    icecastHost: env.STREAM_SOURCE_HOST,
    icecastPort: env.ICECAST_SOURCE_PORT,
    genre: station.genre ?? "Mixed",
    description: station.description ?? station.name,
    appBaseUrl: env.LIQ_INTERNAL_APP_URL,
    pollSecret: env.METRICS_POLL_SECRET,
    schedules,
    timezone: normalizeStationTimeZone(station.timezone),
    bitrate: 128,
    adsEvery: 0,
    maxBlankSec: maxBlankForGenre(station.genre),
  };

  // Auto ads: only when switched on AND there are ads to play
  const ads = await db.stationAd.findMany({ where: { stationId }, select: { filePath: true, kind: true, times: true, perDay: true } });
  const adLines = ads.filter((a) => a.kind !== "jingle").map((a) => toLiquidsoapPath(a.filePath)).filter(Boolean);
  const jingleLines = ads.filter((a) => a.kind === "jingle").map((a) => toLiquidsoapPath(a.filePath)).filter(Boolean);
  if (station.adsEvery > 0 && adLines.length > 0) cfg.adsEvery = station.adsEvery;
  if (station.jinglesEvery > 0 && jingleLines.length > 0) cfg.jinglesEvery = station.jinglesEvery;
  cfg.timedAds = ads.some((a) => a.kind !== "jingle" && (a.perDay > 0 || a.times !== ""));

  const script = generateLiqScript(cfg);

  // Per-station directory for playlist .m3u files
  const stationDir = path.join(LIQ_CONFIG_DIR, stationId);
  await mkdir(stationDir, { recursive: true });

  // Main .liq script
  await writeFile(path.join(LIQ_CONFIG_DIR, `${stationId}.liq`), script, "utf8");

  // Per-playlist .m3u files (kept for the static fallback)
  for (const playlist of station.playlists) {
    const lines = playlist.tracks
      .map((pt) => toLiquidsoapPath(pt.track.filePath ?? pt.track.fileUrl))
      .filter(Boolean);
    await writeFile(
      path.join(stationDir, `${playlist.id}.m3u`),
      lines.join("\n") + "\n",
      "utf8"
    );
  }

  // all_tracks.m3u — static fallback AutoDJ source
  const defaultPlaylist = station.playlists.find((playlist) => playlist.isDefault) ?? null;
  const defaultPlaylistLines = defaultPlaylist
    ? defaultPlaylist.tracks
        .map((pt) => toLiquidsoapPath(pt.track.filePath ?? pt.track.fileUrl))
        .filter(Boolean)
    : [];

  const fallbackAllTracks = await db.track.findMany({
    where: autoDjTracksWhere(stationId),
    select: { filePath: true, fileUrl: true },
  });
  const allTrackLines = (defaultPlaylistLines.length > 0 ? defaultPlaylistLines : fallbackAllTracks
    .map((t) => toLiquidsoapPath(t.filePath ?? t.fileUrl))
    .filter(Boolean));
  await writeFile(
    path.join(stationDir, "all_tracks.m3u"),
    allTrackLines.join("\n") + "\n",
    "utf8"
  );

  await writeFile(path.join(stationDir, "ads.m3u"), adLines.join("\n") + "\n", "utf8");
  await writeFile(path.join(stationDir, "jingles.m3u"), jingleLines.join("\n") + "\n", "utf8");

  await writeRestreamConfig(station);
}
