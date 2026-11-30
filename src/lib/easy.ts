import { db } from "@/lib/db";

/** The station a Simple-mode page is about: ?s=<id>, else the newest one. */
export async function loadEasyStation(userId: string, wanted?: string | null) {
  const stations = await db.station.findMany({
    where: { ownerId: userId },
    orderBy: { createdAt: "desc" },
    select: { id: true, name: true, slug: true, status: true, mountPath: true, description: true },
  });
  const station = stations.find((s) => s.id === wanted) ?? stations[0] ?? null;
  return { stations, station };
}
