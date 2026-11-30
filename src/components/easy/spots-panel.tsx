"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/icons";
import { describeSchedule } from "@/lib/ad-schedule";
import { AdScheduleEditor } from "./spot-schedule-editor";

export type AdKind = "ad" | "jingle";
export type StudioAd = { id: string; title: string; durationSec: number | null; kind: AdKind; times?: string; perDay?: number };

function fmt(sec: number) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function audioDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const a = new Audio();
    let settled = false;
    const done = (v: number | null) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      resolve(v);
    };
    a.preload = "metadata";
    a.onloadedmetadata = () => done(Number.isFinite(a.duration) ? a.duration : null);
    a.onerror = () => done(null);
    setTimeout(() => done(null), 5000);
    a.src = url;
  });
}

const TEXT: Record<AdKind, { title: string; upload: string; empty: string; live: string; idle: string; preview: string }> = {
  ad: {
    title: "Ads",
    upload: "Drop ads here, or click to upload",
    empty: "No ads yet.",
    live: "Click an ad to put it on air. The music fades out and comes back when the ad ends.",
    idle: "Ads stay here until you delete them. During your show, click one to put it on air.",
    preview: "Click an ad to listen (only you hear it). Ads stay until you delete them.",
  },
  jingle: {
    title: "Sound pad",
    upload: "Drop jingles & sound effects here, or click to upload",
    empty: "No sounds yet. Add your station jingle, sweepers or effects.",
    live: "Tap a sound to play it right away over the music.",
    idle: "Your jingles and effects. During your show, tap one to play it instantly over the music.",
    preview: "Tap a sound to listen (only you hear it). Sounds stay until you delete them.",
  },
};

/**
 * Ads (kind "ad": music fades out, ad plays, music comes back) or the sound
 * pad (kind "jingle": plays instantly on top of the music). Upload by drop or
 * click; items stay until deleted. In the live studio onPlay/onStop put the
 * item on air; elsewhere (no onPlay) a click previews it on your speakers.
 */
export function AdsPanel({
  stationId,
  kind,
  initialAds,
  live = false,
  playing: playingOnAir = null,
  onPlay,
  onStop,
  big = false,
}: {
  stationId: string;
  kind: AdKind;
  initialAds: StudioAd[];
  live?: boolean;
  playing?: string | null;
  onPlay?: (ad: StudioAd) => void;
  onStop?: () => void;
  big?: boolean;
}) {
  const router = useRouter();
  const t = TEXT[kind];
  const [items, setItems] = useState(initialAds.filter((a) => a.kind === kind));
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [drag, setDrag] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState<string | null>(null);
  const [schedId, setSchedId] = useState<string | null>(null);
  const previewRef = useRef<HTMLAudioElement | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => () => previewRef.current?.pause(), []);

  const standalone = !onPlay;
  const playing = standalone ? previewing : playingOnAir;
  const pad = kind === "jingle";

  function play(ad: StudioAd) {
    if (!standalone) return onPlay!(ad);
    previewRef.current?.pause();
    const a = new Audio(`/api/stations/${stationId}/spots/${ad.id}`);
    previewRef.current = a;
    a.onended = () => setPreviewing(null);
    a.play().then(() => setPreviewing(ad.id)).catch(() => setErr("This sound could not be played."));
  }

  function stop() {
    if (!standalone) return onStop?.();
    previewRef.current?.pause();
    setPreviewing(null);
  }

  async function upload(files: FileList | File[]) {
    const list = Array.from(files);
    if (list.length === 0) return;
    setErr("");
    for (let i = 0; i < list.length; i++) {
      const file = list[i];
      setBusy(`Uploading ${i + 1} of ${list.length}…`);
      try {
        const fd = new FormData();
        fd.append("file", file);
        fd.append("kind", kind);
        fd.append("title", file.name.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim());
        const dur = await audioDuration(file);
        if (dur) fd.append("durationSec", String(Math.round(dur)));
        const res = await fetch(`/api/stations/${stationId}/spots`, { method: "POST", body: fd });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Upload failed");
        setItems((prev) => [{ ...(data.ad as StudioAd), kind }, ...prev]);
      } catch (e) {
        setErr(`${file.name}: ${e instanceof Error ? e.message : "Upload failed"}`);
      }
    }
    setBusy("");
    if (standalone) router.refresh();
  }

  async function remove(id: string) {
    if (playing === id) stop();
    setConfirmId(null);
    const res = await fetch(`/api/stations/${stationId}/spots/${id}`, { method: "DELETE" }).catch(() => null);
    if (res?.ok) {
      setItems((prev) => prev.filter((a) => a.id !== id));
      if (standalone) router.refresh();
    } else setErr("Could not delete it. Try again.");
  }

  const headId = `spots-${kind === "jingle" ? "pad" : "list"}-${big ? "page" : "studio"}`;

  return (
    <section className={`easy-card easy-spots${big ? " is-big" : ""}${pad ? " is-pad" : ""}`} aria-labelledby={headId}>
      <div className="easy-spots-head">
        <h3 id={headId}>
          {t.title} <span className="easy-count">{items.length}</span>
        </h3>
      </div>
      <p className="easy-hint">{live ? t.live : standalone ? t.preview : t.idle}</p>

      <button
        type="button"
        className={`easy-spot-drop${drag ? " is-drag" : ""}`}
        onClick={() => input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          void upload(e.dataTransfer.files);
        }}
        disabled={Boolean(busy)}
      >
        <Icon name="upload" size={20} />
        <span>{busy || t.upload}</span>
      </button>

      {err ? <p className="easy-error" role="alert">{err}</p> : null}

      {items.length === 0 ? (
        <p className="easy-empty">{t.empty}</p>
      ) : pad ? (
        <ul className="easy-pad">
          {items.map((ad) => (
            <li key={ad.id} className={playing === ad.id ? "is-playing" : undefined}>
              <button type="button" className="easy-pad-btn" onClick={() => (playing === ad.id ? stop() : play(ad))} title={ad.title}>
                <Icon name={playing === ad.id ? "pause" : "wave"} size={18} />
                <span>{ad.title}</span>
                {ad.durationSec ? <small>{fmt(ad.durationSec)}</small> : null}
              </button>
              {confirmId === ad.id ? (
                <span className="easy-pad-confirm">
                  <button type="button" onClick={() => void remove(ad.id)}>Delete</button>
                  <button type="button" onClick={() => setConfirmId(null)}>Keep</button>
                </span>
              ) : (
                <button type="button" className="easy-pad-del" onClick={() => setConfirmId(ad.id)} aria-label={`Delete ${ad.title}`}>
                  <Icon name="x" size={12} />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <ul className="easy-spot-list">
          {items.map((ad) => (
            <li key={ad.id} className={`${playing === ad.id ? "is-playing" : ""}${schedId === ad.id ? " is-editing" : ""}`}>
              <button type="button" className="easy-spot-play" onClick={() => (playing === ad.id ? stop() : play(ad))}>
                <Icon name={playing === ad.id ? "pause" : "play"} size={18} />
                <span>
                  <strong>{ad.title}</strong>
                  <span>
                    {playing === ad.id ? (live ? "On air now · click to stop" : "Playing · click to stop") : ad.durationSec ? fmt(ad.durationSec) : "Ad"}
                  </span>
                  {describeSchedule(ad.times ?? "", ad.perDay ?? 0) ? (
                    <span className="easy-spot-sched">
                      <Icon name="clock" size={13} /> {describeSchedule(ad.times ?? "", ad.perDay ?? 0)}
                    </span>
                  ) : null}
                </span>
              </button>
              {confirmId === ad.id ? (
                <span className="easy-confirm">
                  <button type="button" className="easy-btn easy-btn-danger" onClick={() => void remove(ad.id)}>
                    Delete
                  </button>
                  <button type="button" className="easy-btn" onClick={() => setConfirmId(null)}>
                    Keep
                  </button>
                </span>
              ) : (
                <span className="easy-spot-actions">
                  <button type="button" className="easy-btn easy-btn-sm" onClick={() => setSchedId(schedId === ad.id ? null : ad.id)}>
                    <Icon name="clock" size={14} /> Schedule
                  </button>
                  <button type="button" className="easy-icon-btn" onClick={() => setConfirmId(ad.id)} aria-label={`Delete ${ad.title}`}>
                    <Icon name="x" size={14} />
                  </button>
                </span>
              )}
              {schedId === ad.id ? (
                <AdScheduleEditor
                  stationId={stationId}
                  adId={ad.id}
                  times={ad.times ?? ""}
                  perDay={ad.perDay ?? 0}
                  onClose={() => setSchedId(null)}
                  onSaved={(times, perDay) => {
                    setItems((prev) => prev.map((a) => (a.id === ad.id ? { ...a, times, perDay } : a)));
                    if (standalone) router.refresh();
                  }}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <input
        ref={input}
        type="file"
        accept="audio/*,.mp3,.m4a,.wav,.ogg,.aac"
        multiple
        hidden
        onChange={(e) => {
          const f = e.target.files;
          if (f?.length) void upload(f);
          e.target.value = "";
        }}
      />
    </section>
  );
}
