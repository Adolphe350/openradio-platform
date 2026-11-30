import { db } from "@/lib/db";
import { generateStationConfig } from "@/lib/generate-station-config";
import { recoverRecordings } from "@/lib/live-recorder";

/**
 * Startup tasks (Node runtime only), run after every deploy:
 *  - rewrite each on-air station's radio-engine config so engine fixes reach
 *    existing stations without the owner having to save anything;
 *  - finish live-show recordings that an app restart cut off.
 */
setTimeout(async () => {
  try {
    const stations = await db.station.findMany({ where: { status: "ACTIVE" }, select: { id: true } });
    for (const s of stations) {
      await generateStationConfig(s.id).catch((err) => console.error("[boot] config", s.id, err));
    }
    console.log(`[boot] refreshed ${stations.length} station config(s)`);
    await recoverRecordings();
  } catch (err) {
    console.error("[boot] startup tasks failed", err);
  }
}, 5000);
