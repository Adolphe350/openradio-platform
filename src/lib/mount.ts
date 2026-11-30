import { db } from "@/lib/db";

/**
 * Stream addresses ("mount paths") must be unique across ALL stations:
 * Icecast refuses a second source on a mount that is in use, so a duplicate
 * would leave the second station silent — or let someone take over another
 * station's stream. "/x" and "/x.mp3" share one HLS address, so they clash too.
 */

const RESERVED = new Set(["demo", "live", "admin", "status", "hls", "stream"]);

/** Lower-case, URL-safe "/name.mp3"-style mount, or "" when nothing usable is left. */
export function sanitizeMountPath(raw: string): string {
  const base = raw
    .trim()
    .toLowerCase()
    .replace(/^\/+/, "")
    .replace(/\.mp3$/i, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return base ? `/${base}.mp3` : "";
}

function mountBase(mount: string) {
  return mount.toLowerCase().replace(/^\/+/, "").replace(/\.mp3$/i, "");
}

export async function isMountTaken(mount: string, exceptStationId?: string): Promise<boolean> {
  const base = mountBase(mount);
  if (!base || RESERVED.has(base)) return true;
  const clash = await db.station.findFirst({
    where: {
      mountPath: { in: [`/${base}`, `/${base}.mp3`, base, `${base}.mp3`], mode: "insensitive" },
      ...(exceptStationId ? { id: { not: exceptStationId } } : {}),
    },
    select: { id: true },
  });
  return Boolean(clash);
}

/** A free mount derived from the wanted name: /name.mp3, /name-2.mp3, ... */
export async function generateUniqueMountPath(wanted: string): Promise<string> {
  const first = sanitizeMountPath(wanted) || "/station.mp3";
  const base = mountBase(first);
  for (let n = 1; n < 1000; n++) {
    const candidate = n === 1 ? `/${base}.mp3` : `/${base}-${n}.mp3`;
    if (!(await isMountTaken(candidate))) return candidate;
  }
  return `/${base}-${Date.now()}.mp3`;
}
