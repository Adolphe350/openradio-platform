import { redirect } from "next/navigation";

import { Icon } from "@/components/icons";
import { LiveStudio } from "@/components/easy/live-studio";
import { WallpaperPicker } from "@/components/easy/wallpaper-picker";
import { findWallpaper } from "@/lib/restream-files";
import { SubmitButton } from "@/components/easy/easy-bits";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { loadEasyStation } from "@/lib/easy";
import { saveRestreamAction } from "../actions";

export const metadata = { title: "Go live – OpenRadio" };

export default async function EasyLivePage({
  searchParams,
}: {
  searchParams: Promise<{ s?: string; rs_saved?: string; rs_error?: string }>;
}) {
  const user = await requireUser();
  const { s, rs_saved, rs_error } = await searchParams;
  const { station } = await loadEasyStation(user.id, s);
  if (!station) redirect("/dashboard");

  const [tracks, rs] = await Promise.all([
    db.track.findMany({
      where: { stationId: station.id },
      orderBy: { createdAt: "desc" },
      take: 1500,
      select: { id: true, title: true, artist: true },
    }),
    db.station.findUnique({
      where: { id: station.id },
      select: { restreamEnabled: true, restreamUrl: true, restreamKey: true },
    }),
  ]);
  const hasKey = Boolean(rs?.restreamKey);
  const hasWallpaper = Boolean(await findWallpaper(station.id));

  return (
    <div className="easy-page">
      <h1 className="easy-title">Go live</h1>
      <p className="easy-lead">Talk to your listeners and play songs, right from this browser. No extra apps needed.</p>

      <LiveStudio stationId={station.id} stationName={station.name} tracks={tracks} />

      <section className="easy-card easy-tiktok" id="tiktok">
        <div className="easy-tiktok-head">
          <Icon name="signal" size={24} />
          <div>
            <h2>Also stream to TikTok</h2>
            <p>Your radio also appears on TikTok LIVE as a video: your wallpaper, your radio&apos;s name, a moving sound wave and the song that is playing. It works for YouTube and Facebook Live too.</p>
          </div>
          {rs?.restreamEnabled && hasKey ? <span className="easy-pill is-on">On</span> : <span className="easy-pill">Off</span>}
        </div>

        {rs_saved ? <p className="easy-success" role="status"><Icon name="check" size={18} /> Saved. It starts within a few seconds while your radio is on air.</p> : null}
        {rs_error ? <p className="easy-error" role="alert">{rs_error}</p> : null}

        <p className="easy-hint">
          <strong>What plays on TikTok?</strong> Exactly what your radio plays: your non-stop songs from the{" "}
          <a href={`/dashboard/easy/music?s=${station.id}`}>Music</a> page, and your voice and chosen songs while you are live here.
        </p>

        <WallpaperPicker stationId={station.id} stationName={station.name} hasWallpaper={hasWallpaper} />

        <details className="easy-help">
          <summary>How do I get my TikTok key?</summary>
          <ol className="easy-steps">
            <li>
              On a computer, open <a href="https://www.tiktok.com/live/producer" target="_blank" rel="noreferrer">tiktok.com/live/producer</a> (or TikTok LIVE Studio) and sign in.
              Your TikTok account must have LIVE access. TikTok usually requires about 1,000 followers.
            </li>
            <li>Fill in the LIVE title, then find <strong>Server URL</strong> and <strong>Stream key</strong>.</li>
            <li>Copy both into the boxes below, tick <strong>Send my radio to TikTok</strong> and press <strong>Save</strong>.</li>
            <li>Wait about 10 seconds until TikTok shows a preview, then press <strong>Go LIVE</strong> in TikTok.</li>
            <li>TikTok often gives a new key each time you go live. If so, paste the new one here before each show.</li>
          </ol>
          <p className="easy-hint">
            YouTube: Server URL <code>rtmp://a.rtmp.youtube.com/live2</code> plus your stream key. Facebook: <code>rtmps://live-api-s.facebook.com:443/rtmp/</code> plus your stream key.
          </p>
        </details>

        <form action={saveRestreamAction} className="easy-form">
          <input type="hidden" name="stationId" value={station.id} />
          <label className="easy-field">
            <span>Server URL</span>
            <input name="url" defaultValue={rs?.restreamUrl ?? ""} placeholder="rtmp://push-rtmp-….tiktokcdn.com/game/" autoComplete="off" spellCheck={false} />
          </label>
          <label className="easy-field">
            <span>Stream key</span>
            <input
              name="key"
              type="password"
              placeholder={hasKey ? "Saved. Paste a new key to replace it." : "Paste your stream key"}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <label className="easy-check">
            <input type="checkbox" name="enabled" value="1" defaultChecked={rs?.restreamEnabled ?? false} />
            Send my radio to TikTok
          </label>
          <SubmitButton pendingText="Saving…">
            <Icon name="check" size={18} /> Save
          </SubmitButton>
          <p className="easy-hint">Untick and save when your TikTok LIVE is over, so it stops sending.</p>
        </form>
      </section>
    </div>
  );
}
