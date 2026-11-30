"use client";

import { useState } from "react";
import { Icon } from "@/components/icons";
import { cleanTimes, describeSchedule, PER_DAY_CHOICES } from "@/lib/ad-schedule";

/** Inline editor: set times of day + "N times a day" for one ad. */
export function AdScheduleEditor({
  stationId,
  adId,
  times: initialTimes,
  perDay: initialPerDay,
  onSaved,
  onClose,
}: {
  stationId: string;
  adId: string;
  times: string;
  perDay: number;
  onSaved: (times: string, perDay: number) => void;
  onClose: () => void;
}) {
  const [times, setTimes] = useState(cleanTimes(initialTimes));
  const [perDay, setPerDay] = useState(initialPerDay);
  const [pick, setPick] = useState("08:00");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  function add() {
    setTimes((t) => cleanTimes([...t, pick].join(",")));
  }

  async function save() {
    setBusy(true);
    setErr("");
    const res = await fetch(`/api/stations/${stationId}/spots/${adId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ times: times.join(","), perDay }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setErr("Could not save. Try again.");
    onSaved(times.join(","), perDay);
    onClose();
  }

  const summary = describeSchedule(times.join(","), perDay);

  return (
    <div className="easy-sched">
      <div className="easy-sched-row">
        <span className="easy-sched-label">At set times</span>
        <div className="easy-sched-times">
          {times.map((t) => (
            <span key={t} className="easy-chip">
              {t}
              <button type="button" onClick={() => setTimes((x) => x.filter((v) => v !== t))} aria-label={`Remove ${t}`}>
                <Icon name="x" size={12} />
              </button>
            </span>
          ))}
          <span className="easy-sched-add">
            <input type="time" value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Time" />
            <button type="button" className="easy-btn" onClick={add}>
              Add time
            </button>
          </span>
        </div>
      </div>
      <label className="easy-sched-row">
        <span className="easy-sched-label">And / or</span>
        <select value={perDay} onChange={(e) => setPerDay(Number(e.target.value))}>
          {PER_DAY_CHOICES.map((n) => (
            <option key={n} value={n}>
              {n === 0 ? "No extra plays" : n === 1 ? "Once a day" : `${n} times a day`}
            </option>
          ))}
        </select>
      </label>
      <p className="easy-hint">
        {summary ? `${summary}.` : "No schedule: this ad plays only when you click it, or with “Play them automatically”."} Times use your
        radio&apos;s time zone. The ad plays at the next song break after its time (not during your live show).
      </p>
      {err ? <p className="easy-error" role="alert">{err}</p> : null}
      <div className="easy-sched-actions">
        <button type="button" className="easy-btn easy-btn-primary" onClick={() => void save()} disabled={busy}>
          <Icon name="check" size={16} /> {busy ? "Saving…" : "Save schedule"}
        </button>
        <button type="button" className="easy-btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}
