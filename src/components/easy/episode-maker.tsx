"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/icons";

function pickMime(): string {
  if (typeof MediaRecorder === "undefined") return "";
  return ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"].find((m) => MediaRecorder.isTypeSupported(m)) ?? "";
}

function fmt(sec: number) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function send(podcastId: string, file: Blob, name: string, title: string, durationSec: number | null, onProgress: (p: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const fd = new FormData();
    fd.append("file", file, name);
    fd.append("title", title);
    if (durationSec) fd.append("durationSec", String(Math.round(durationSec)));
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/podcasts/${podcastId}/episodes`);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      try {
        reject(new Error(JSON.parse(xhr.responseText).error ?? "Upload failed"));
      } catch {
        reject(new Error(`Upload failed (${xhr.status})`));
      }
    };
    xhr.onerror = () => reject(new Error("Internet connection problem"));
    xhr.send(fd);
  });
}

/** Record an episode with the microphone, or upload an audio file. */
export function EpisodeMaker({ podcastId }: { podcastId: string }) {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [mode, setMode] = useState<"idle" | "recording" | "recorded" | "uploading">("idle");
  const [seconds, setSeconds] = useState(0);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [take, setTake] = useState<{ blob: Blob; url: string; secs: number } | null>(null);
  const recRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const startRef = useRef(0);

  useEffect(() => {
    if (mode !== "recording") return;
    const t = setInterval(() => setSeconds((Date.now() - startRef.current) / 1000), 500);
    return () => clearInterval(t);
  }, [mode]);

  useEffect(() => () => streamRef.current?.getTracks().forEach((t) => t.stop()), []);

  async function startRecording() {
    setError("");
    setDone("");
    const mime = pickMime();
    if (!mime || !navigator.mediaDevices?.getUserMedia) {
      setError("This browser cannot record. Please use Chrome, Edge, Firefox or Safari, or upload a file instead.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      streamRef.current = stream;
      const rec = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 96000 });
      const parts: Blob[] = [];
      rec.ondataavailable = (e) => e.data.size > 0 && parts.push(e.data);
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(parts, { type: mime.split(";")[0] });
        const secs = (Date.now() - startRef.current) / 1000;
        setTake({ blob, url: URL.createObjectURL(blob), secs });
        setMode("recorded");
      };
      recRef.current = rec;
      startRef.current = Date.now();
      setSeconds(0);
      rec.start(1000);
      setMode("recording");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(/denied|NotAllowed|Permission/i.test(msg) ? "Please allow the microphone (lock icon next to the web address) and try again." : msg);
    }
  }

  async function publish(blob: Blob, name: string, secs: number | null) {
    setError("");
    setMode("uploading");
    setProgress(0);
    const finalTitle = title.trim() || `Episode of ${new Date().toLocaleDateString()}`;
    try {
      await send(podcastId, blob, name, finalTitle, secs, setProgress);
      setDone(`"${finalTitle}" is published.`);
      setTitle("");
      if (take) URL.revokeObjectURL(take.url);
      setTake(null);
      setMode("idle");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
      setMode(take ? "recorded" : "idle");
    }
  }

  return (
    <section className="easy-card easy-form">
      <h2>Add an episode</h2>
      <label className="easy-field">
        <span>Episode title</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="e.g. Episode 1: Hello everyone" />
      </label>

      {error ? <p className="easy-error" role="alert">{error}</p> : null}
      {done ? <p className="easy-success" role="status"><Icon name="check" size={18} /> {done}</p> : null}

      {mode === "idle" ? (
        <div className="easy-actions">
          <button type="button" className="easy-btn easy-btn-live easy-btn-lg" onClick={startRecording}>
            <Icon name="record" size={20} /> Record now
          </button>
          <button type="button" className="easy-btn easy-btn-lg" onClick={() => fileRef.current?.click()}>
            <Icon name="upload" size={20} /> Upload a file
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="audio/*,.mp3,.m4a,.wav,.ogg"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) {
                if (!title.trim()) setTitle(f.name.replace(/\.[^.]+$/, ""));
                void publish(f, f.name, null);
              }
            }}
          />
        </div>
      ) : null}

      {mode === "recording" ? (
        <div className="easy-actions">
          <span className="easy-onair"><span className="easy-lamp is-on" aria-hidden="true" /> Recording {fmt(seconds)}</span>
          <button type="button" className="easy-btn easy-btn-danger easy-btn-lg" onClick={() => recRef.current?.stop()}>
            <Icon name="pause" size={20} /> Stop recording
          </button>
        </div>
      ) : null}

      {mode === "recorded" && take ? (
        <div className="easy-take">
          <p>Listen back before you publish:</p>
          <audio controls src={take.url} />
          <div className="easy-actions">
            <button type="button" className="easy-btn easy-btn-primary easy-btn-lg" onClick={() => publish(take.blob, `recording.${take.blob.type.includes("mp4") ? "m4a" : "webm"}`, take.secs)}>
              <Icon name="check" size={20} /> Publish episode
            </button>
            <button
              type="button"
              className="easy-btn"
              onClick={() => {
                URL.revokeObjectURL(take.url);
                setTake(null);
                setMode("idle");
              }}
            >
              <Icon name="x" size={18} /> Throw away and record again
            </button>
          </div>
        </div>
      ) : null}

      {mode === "uploading" ? (
        <div className="easy-uploads">
          <p className="easy-uploads-sum">Publishing… {progress}%. Keep this page open.</p>
          <span className="easy-bar easy-bar-block" style={{ width: `${progress}%` }} />
        </div>
      ) : null}
    </section>
  );
}
