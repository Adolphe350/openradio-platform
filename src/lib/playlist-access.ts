import type { Prisma } from "@prisma/client";

/** Playlist.sharing values */
export const PLAYLIST_SHARING = ["station", "account", "public"] as const;
export type PlaylistSharing = (typeof PLAYLIST_SHARING)[number];

export const SHARING_LABEL: Record<PlaylistSharing, string> = {
  station: "Only this station",
  account: "All my stations",
  public: "Everyone on OpenRadio",
};

export function normalizeSharing(v: unknown): PlaylistSharing {
  return PLAYLIST_SHARING.includes(v as PlaylistSharing) ? (v as PlaylistSharing) : "station";
}

/**
 * Playlists a station may schedule: its own, the ones its owner shares with all
 * their stations, and public ones. Files are never copied: a shared playlist
 * plays the original tracks, so the same episode is stored only once.
 */
export function usablePlaylistsWhere(stationId: string, ownerId: string): Prisma.PlaylistWhereInput {
  return {
    OR: [
      { stationId },
      { sharing: "account", station: { ownerId } },
      { sharing: "public" },
    ],
  };
}

/**
 * Tracks the non-stop music (AutoDJ) may pick when it falls back to "all
 * tracks": anything that is not part of a programme playlist (autoDj = false).
 */
export function autoDjTracksWhere(stationId: string): Prisma.TrackWhereInput {
  return { stationId, playlists: { none: { playlist: { autoDj: false } } } };
}
