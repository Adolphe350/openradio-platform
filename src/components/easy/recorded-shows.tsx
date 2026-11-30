"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { Icon } from "@/components/icons";
import { SubmitButton } from "@/components/easy/easy-bits";
import {
  deleteRecordingAction,
  recordingToPodcastAction,
  recordingToRadioAction,
  renameRecordingAction,
} from "@/app/(dashboard)/dashboard/easy/actions";

export type RecordedShow = {
  id: string;
  title: string;
  status: string;
  startedAt: string;
  durationSec: number | null;
  sizeBytes: number | null;
};

function fmtDur(sec: number | null) {
  if (!sec) return "";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h ? `${h} h ${m} min` : m ? `${m} min ${s} s` : `${s} s`;
}

/** Saved live shows: listen, download, rename, replay on the radio, publish as a podcast episode. */
export function RecordedShows({
  stationId,
  shows,
  podcasts,
}: {
  stationId: string;
  shows: RecordedShow[];
  podcasts: { id: string; title: string }[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState<string | null>(null);
  const busy = shows.some((s) => s.status === "recording" || s.status === "processing");

  // refresh when a show just ended, and while one is still being saved
  useEffect(() => {
    const onEnd = () => router.refresh();
    window.addEventListener("openradio:recordings", onEnd);
    const t = busy ? setInterval(() => router.refresh(), 5000) : null;
    return () => {
      window.removeEventListener("openradio:recordings", onEnd);
      if (t) clearInterval(t);
    };
  }, [busy, router]);

  return (
    <section className="easy-card" id="recordings" aria-labelledby="rec-title">
      <h2 id="rec-title">Recorded shows</h2>
      <p className="easy-hint">Every show you record is kept here until you delete it. Play it again on your radio, put it on your podcast, or download it.</p>
      {shows.length === 0 ? (
        <p className="easy-empty">No recorded shows yet. Press &quot;Record&quot; during a live show to keep it here.</p>
      ) : (
        <ul className="easy-recs">
          {shows.map((r) => {
            const ready = r.status === "done";
            const when = new Date(r.startedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
            const audio = `/api/stations/${stationId}/recordings/${r.id}/audio`;
            return (
              <li key={r.id}>
                <div className="easy-rec-head">
                  <span className="easy-song-text">
                    <strong>{r.title}</strong>
                    <span>
                      {when}
                      {r.durationSec ? ` · ${fmtDur(r.durationSec)}` : ""}
                      {r.status === "recording" ? " · recording now…" : r.status === "processing" ? " · saving…" : ""}
                    </span>
                  </span>
                  {ready ? (
                    <button type="button" className="easy-btn" onClick={() => setOpen(open === r.id ? null : r.id)} aria-expanded={open === r.id}>
                      {open === r.id ? "Close" : "Options"}
                    </button>
                  ) : null}
                </div>
                {ready ? <audio controls preload="none" src={audio} className="easy-rec-audio" /> : null}
                {ready && open === r.id ? (
                  <div className="easy-rec-tools">
                    <form action={recordingToRadioAction}>
                      <input type="hidden" name="stationId" value={stationId} />
                      <input type="hidden" name="recordingId" value={r.id} />
                      <SubmitButton pendingText="Adding…">
                        <Icon name="signal" size={16} /> Play it again on my radio
                      </SubmitButton>
                    </form>
                    {podcasts.length > 0 ? (
                      <form action={recordingToPodcastAction} className="easy-inline-form">
                        <input type="hidden" name="stationId" value={stationId} />
                        <input type="hidden" name="recordingId" value={r.id} />
                        <select name="podcastId" aria-label="Podcast" defaultValue={podcasts[0].id}>
                          {podcasts.map((p) => (
                            <option key={p.id} value={p.id}>{p.title}</option>
                          ))}
                        </select>
                        <SubmitButton pendingText="Publishing…">
                          <Icon name="mic" size={16} /> Put on podcast
                        </SubmitButton>
                      </form>
                    ) : (
                      <Link className="easy-btn" href="/dashboard/easy/podcasts">Create a podcast first</Link>
                    )}
                    <a className="easy-btn" href={`${audio}?download=1`}>
                      <Icon name="download" size={16} /> Download
                    </a>
                    <form action={renameRecordingAction} className="easy-inline-form">
                      <input type="hidden" name="stationId" value={stationId} />
                      <input type="hidden" name="recordingId" value={r.id} />
                      <input name="title" defaultValue={r.title} aria-label="Show name" maxLength={150} />
                      <SubmitButton pendingText="Saving…">Rename</SubmitButton>
                    </form>
                    <form action={deleteRecordingAction}>
                      <input type="hidden" name="stationId" value={stationId} />
                      <input type="hidden" name="recordingId" value={r.id} />
                      <SubmitButton pendingText="Deleting…" className="easy-btn-danger">
                        <Icon name="x" size={16} /> Delete
                      </SubmitButton>
                    </form>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
