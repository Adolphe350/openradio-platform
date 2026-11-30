/**
 * Ad schedules: each ad can play at set times of day ("08:00,12:30") and/or
 * N times a day, spread evenly between 06:00 and 22:00 in the station's time
 * zone. Liquidsoap asks /api/internal/due-ad every ~20 s; a due ad plays at
 * the next song break.
 */

export const DAY_START = 6 * 60; // 06:00
export const DAY_END = 22 * 60; // 22:00
/** a slot missed by more than this (radio off, live show…) is skipped */
export const GRACE_MIN = 30;
export const PER_DAY_CHOICES = [0, 1, 2, 3, 4, 6, 8, 12];

/** "8:5, 12:30 , 99:00" → ["08:05", "12:30"] (valid, sorted, unique, max 24) */
export function cleanTimes(raw: string | null | undefined): string[] {
  const out = new Set<string>();
  for (const part of String(raw ?? "").split(/[,\s]+/)) {
    const m = /^(\d{1,2}):(\d{1,2})$/.exec(part.trim());
    if (!m) continue;
    const h = Number(m[1]);
    const mi = Number(m[2]);
    if (h > 23 || mi > 59) continue;
    out.add(`${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`);
  }
  return [...out].sort().slice(0, 24);
}

function toMin(t: string) {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

export function minToTime(min: number) {
  const m = Math.round(min) % (24 * 60);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** All slots of the day (minutes after midnight), sorted. */
export function adSlots(times: string, perDay: number): number[] {
  const slots = new Set(cleanTimes(times).map(toMin));
  const n = Math.max(0, Math.min(48, Math.round(perDay)));
  const span = DAY_END - DAY_START;
  for (let k = 0; k < n; k++) slots.add(Math.round(DAY_START + ((k + 0.5) * span) / n));
  return [...slots].sort((a, b) => a - b);
}

/** Human summary, e.g. "08:00, 12:30 + 4 times a day (08:00, 12:00, 16:00, 20:00)". */
export function describeSchedule(times: string, perDay: number): string {
  const fixed = cleanTimes(times);
  const parts: string[] = [];
  if (fixed.length) parts.push(`at ${fixed.join(", ")}`);
  if (perDay > 0) {
    const spread = adSlots("", perDay).map(minToTime);
    parts.push(`${perDay === 1 ? "once" : `${perDay} times`} a day (${spread.join(", ")})`);
  }
  return parts.length ? `Plays ${parts.join(" and ")}` : "";
}

/** Date + minutes-of-day "now" in a time zone. */
export function zonedNow(timeZone: string, now = new Date()): { date: string; minute: number } {
  let tz = timeZone;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(now);
  } catch {
    tz = "UTC";
  }
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minute: Number(parts.hour) * 60 + Number(parts.minute) };
}

/** The slot key this ad owes right now, or null. */
export function dueSlotKey(times: string, perDay: number, lastSlotKey: string | null, now: { date: string; minute: number }): string | null {
  const slots = adSlots(times, perDay).filter((s) => s <= now.minute && now.minute - s <= GRACE_MIN);
  if (slots.length === 0) return null;
  const key = `${now.date} ${minToTime(slots[slots.length - 1])}`;
  return key === lastSlotKey ? null : key;
}
