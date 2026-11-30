"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/icons";

export type StudioAd = { id: string; title: string; durationSec: number | null };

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

/**
 * The station's ads & jingles: upload (kept until deleted), listen, delete.
 * In the live studio, onPlay/onStop put an ad on air; on the Ads page (no
 * onPlay) a click just previews it on your own speakers.
 */
export function AdsPanel({
  stationId,
  initialAds,
  live = false,
  playing: playingOnAir = null,
  onPlay,
  onStop,
  title = "Ads & jingles",
  big = false,
}: {
  stationId: string;
  initialAds: StudioAd[];
  live?: boolean;
  playing?: string | null;
  onPlay?: (ad: StudioAd) => void;
  onStop?: () => void;
  title?: string;
  big?: boolean;
}) {
  const router = useRouter();
  const [ads, setAds] = useState(initialAds);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState<string | null>(null);
  const previewRef = useRef<HTMLAudioElement | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => () => previewRef.current?.pause(), []);

  const standalone = !onPlay;
  const playing = standalone ? previewing : playingOnAir;

  function play(ad: StudioAd) {
    if (!standalone) return onPlay!(ad);
    previewRef.current?.pause();
    const a = new Audio(`/api/stations/${stationId}/ads/${ad.id}`);
    previewRef.current = a;
    a.onended = () => setPreviewing(null);
    a.play().then(() => setPreviewing(ad.id)).catch(() => setErr("This ad could not be played."));
  }

  function stop() {
    if (!standalone) return onStop?.();
    previewRef.current?.pause();
    setPreviewing(null);
  }

  async function upload(files: FileList) {
    setErr("");
    setBusy(true);
    for (const file of Array.from(files)) {
      try {
        const fd = new FormData();
        fd.append("file", file);
        fd.append("title", file.name.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim());
        const dur = await audioDuration(file);
        if (dur) fd.append("durationSec", String(Math.round(dur)));
        const res = await fetch(`/api/stations/${stationId}/ads`, { method: "POST", body: fd });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Upload failed");
        setAds((prev) => [data.ad as StudioAd, ...prev]);
      } catch (e) {
        setErr(`${file.name}: ${e instanceof Error ? e.message : "Upload failed"}`);
      }
    }
    setBusy(false);
    if (standalone) router.refresh();
  }

  async function remove(id: string) {
    if (playing === id) stop();
    setConfirmId(null);
    const res = await fetch(`/api/stations/${stationId}/ads/${id}`, { method: "DELETE" }).catch(() => null);
    if (res?.ok) {
      setAds((prev) => prev.filter((a) => a.id !== id));
      if (standalone) router.refresh();
    } else setErr("Could not delete that ad. Try again.");
  }

  return (
    <aside className={`easy-card easy-ads${big ? " is-big" : ""}`} aria-labelledby={`ads-title-${big ? "page" : "studio"}`}>
      <div className="easy-ads-head">
        <h3 id={`ads-title-${big ? "page" : "studio"}`}>
          {title} <span className="easy-count">{ads.length}</span>
        </h3>
        <button type="button" className="easy-btn easy-btn-primary" onClick={() => input.current?.click()} disabled={busy}>
          <Icon name="upload" size={16} /> {busy ? "Uploading…" : "Upload ads"}
        </button>
      </div>
      <p className="easy-hint">
        {live
          ? "Click an ad to play it on air. The music fades out and comes back when the ad ends."
          : standalone
            ? "Click an ad to listen to it (only you hear it). Ads stay here until you delete them."
            : "Upload your ads once; they stay until you delete them. During your show, click one to put it on air."}
      </p>
      {err ? <p className="easy-error" role="alert">{err}</p> : null}
      {ads.length === 0 ? (
        <p className="easy-empty">No ads yet. Upload an MP3, M4A, WAV or OGG file.</p>
      ) : (
        <ul className="easy-ad-list">
          {ads.map((ad) => (
            <li key={ad.id} className={playing === ad.id ? "is-playing" : undefined}>
              <button type="button" className="easy-ad-play" onClick={() => (playing === ad.id ? stop() : play(ad))}>
                <Icon name={playing === ad.id ? "pause" : "play"} size={18} />
                <span>
                  <strong>{ad.title}</strong>
                  <span>
                    {playing === ad.id ? (live ? "On air now · click to stop" : "Playing · click to stop") : ad.durationSec ? fmt(ad.durationSec) : "Ad"}
                  </span>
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
                <button type="button" className="easy-icon-btn" onClick={() => setConfirmId(ad.id)} aria-label={`Delete ${ad.title}`}>
                  <Icon name="x" size={14} />
                </button>
              )}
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
    </aside>
  );
}
