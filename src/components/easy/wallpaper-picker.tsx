"use client";

import { useRef, useState } from "react";
import { Icon } from "@/components/icons";

/**
 * Picture behind the TikTok video (portrait 9:16 works best). Shows a phone-
 * shaped preview of what viewers will see: wallpaper, station name on top,
 * the moving sound wave and the current song at the bottom.
 */
export function WallpaperPicker({ stationId, stationName, hasWallpaper }: { stationId: string; stationName: string; hasWallpaper: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [version, setVersion] = useState(hasWallpaper ? Date.now() : 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function upload(file: File) {
    setError("");
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch(`/api/stations/${stationId}/tiktok-wallpaper`, { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Upload failed");
      setVersion(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    await fetch(`/api/stations/${stationId}/tiktok-wallpaper`, { method: "DELETE" }).catch(() => {});
    setVersion(0);
    setBusy(false);
  }

  return (
    <div className="easy-wall">
      <div
        className="easy-phone"
        style={version ? { backgroundImage: `url(/api/stations/${stationId}/tiktok-wallpaper?v=${version})` } : undefined}
        aria-label="Preview of your TikTok video"
      >
        <span className="easy-phone-name">{stationName}</span>
        <span className="easy-phone-band">
          <span className="easy-phone-wave" aria-hidden="true" />
          <span className="easy-phone-now">Song title – Artist</span>
        </span>
      </div>
      <div className="easy-wall-side">
        <h3>Wallpaper</h3>
        <p className="easy-hint">The picture behind your TikTok video. A tall (portrait) photo or poster looks best, for example your logo or a photo of you.</p>
        {error ? <p className="easy-error" role="alert">{error}</p> : null}
        <div className="easy-actions">
          <button type="button" className="easy-btn easy-btn-primary" onClick={() => input.current?.click()} disabled={busy}>
            <Icon name="upload" size={18} /> {busy ? "Uploading…" : version ? "Change picture" : "Choose a picture"}
          </button>
          {version ? (
            <button type="button" className="easy-btn" onClick={remove} disabled={busy}>
              <Icon name="x" size={16} /> Remove
            </button>
          ) : null}
        </div>
        <p className="easy-hint">The video also shows your radio&apos;s name, a moving sound wave and the song that is playing (or &quot;LIVE&quot; when you talk).</p>
        <input
          ref={input}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void upload(f);
          }}
        />
      </div>
    </div>
  );
}
