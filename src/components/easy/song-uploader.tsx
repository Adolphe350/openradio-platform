"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/icons";

type Item = { name: string; progress: number; state: "waiting" | "uploading" | "done" | "error"; error?: string };

const MAX_BYTES = 50 * 1024 * 1024;

function uploadOne(stationId: string, file: File, onProgress: (p: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("title", file.name.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim());
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/stations/${stationId}/upload`);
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

/** Drop many songs at once; they upload one by one and go straight on the radio. */
export function SongUploader({ stationId }: { stationId: string }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [dragging, setDragging] = useState(false);
  const busy = items.some((i) => i.state === "uploading" || i.state === "waiting");

  async function handle(files: FileList | File[]) {
    const list = Array.from(files);
    if (list.length === 0) return;
    const start = items.length;
    setItems((prev) => [...prev, ...list.map((f) => ({ name: f.name, progress: 0, state: "waiting" as const }))]);

    const patch = (idx: number, p: Partial<Item>) =>
      setItems((prev) => prev.map((it, i) => (i === idx ? { ...it, ...p } : it)));

    for (let k = 0; k < list.length; k++) {
      const idx = start + k;
      const file = list[k];
      if (file.size > MAX_BYTES) {
        patch(idx, { state: "error", error: "Too big (max 50 MB)" });
        continue;
      }
      patch(idx, { state: "uploading" });
      try {
        await uploadOne(stationId, file, (p) => patch(idx, { progress: p }));
        patch(idx, { state: "done", progress: 100 });
      } catch (err) {
        patch(idx, { state: "error", error: err instanceof Error ? err.message : "Upload failed" });
      }
    }
    router.refresh();
  }

  const done = items.filter((i) => i.state === "done").length;

  return (
    <div className="easy-card">
      <div
        className={`easy-drop${dragging ? " is-drag" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          handle(e.dataTransfer.files);
        }}
        onClick={() => input.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
      >
        <Icon name="upload" size={36} />
        <strong>Add songs</strong>
        <span>Tap here to choose songs, or drag them here. You can pick many at once.</span>
        <input
          ref={input}
          type="file"
          multiple
          accept="audio/*,.mp3,.m4a,.wav,.flac,.ogg,.aac"
          hidden
          onChange={(e) => {
            if (e.target.files) handle(e.target.files);
            e.target.value = "";
          }}
        />
      </div>

      {items.length > 0 ? (
        <div className="easy-uploads" aria-live="polite">
          <p className="easy-uploads-sum">
            {busy ? `Uploading… ${done} of ${items.length} done. Keep this page open.` : `${done} of ${items.length} songs added to your radio.`}
          </p>
          <ul>
            {items.map((it, i) => (
              <li key={`${it.name}-${i}`} className={`is-${it.state}`}>
                <span className="easy-up-name">{it.name}</span>
                <span className="easy-up-state">
                  {it.state === "done" ? (
                    <><Icon name="check" size={16} /> Added</>
                  ) : it.state === "error" ? (
                    it.error
                  ) : it.state === "uploading" ? (
                    `${it.progress}%`
                  ) : (
                    "Waiting"
                  )}
                </span>
                {it.state === "uploading" ? <span className="easy-bar" style={{ width: `${it.progress}%` }} /> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

let currentPreview: HTMLAudioElement | null = null;

/** Small play/stop preview for one song in the list. */
export function SongPreview({ src }: { src: string }) {
  const ref = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  return (
    <button
      type="button"
      className="easy-icon-btn"
      aria-label={playing ? "Stop" : "Play"}
      onClick={() => {
        if (playing) {
          ref.current?.pause();
          setPlaying(false);
          return;
        }
        if (!ref.current) {
          ref.current = new Audio(src);
          ref.current.onended = () => setPlaying(false);
          ref.current.onpause = () => setPlaying(false);
        }
        // only one preview at a time
        if (currentPreview && currentPreview !== ref.current) currentPreview.pause();
        currentPreview = ref.current;
        ref.current.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
      }}
    >
      <Icon name={playing ? "pause" : "play"} size={18} />
    </button>
  );
}
