import Link from "next/link";

import { Icon } from "@/components/icons";
import { NowPlaying } from "@/components/now-playing";
import { CopyLink, ListenButton, SubmitButton, TimezoneField } from "@/components/easy/easy-bits";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { loadEasyStation } from "@/lib/easy";
import { isLive } from "@/lib/live-input";
import { createEasyStationAction, setEasyStationOnAirAction } from "./actions";

export async function EasyHome({ userId, userName, wanted }: { userId: string; userName: string; wanted?: string }) {
  const { station } = await loadEasyStation(userId, wanted);

  if (!station) {
    const first = userName.split(" ")[0] || "there";
    return (
      <div className="easy-page easy-narrow">
        <h1 className="easy-title">Welcome, {first}!</h1>
        <p className="easy-lead">Let&apos;s start your radio. It takes 10 seconds.</p>
        <CreateRadioCard back="/dashboard" />
      </div>
    );
  }

  const [songs, podcasts] = await Promise.all([
    db.track.count({ where: { stationId: station.id } }),
    db.podcast.count({ where: { ownerId: userId } }),
  ]);
  const onAir = station.status === "ACTIVE";
  const live = isLive(station.id);
  const base = env.APP_BASE_URL.replace(/\/$/, "");
  const shareUrl = `${base}/stations/${station.slug}`;
  const mount = station.mountPath.startsWith("/") ? station.mountPath : `/${station.mountPath}`;
  const q = `?s=${station.id}`;

  let sub: string;
  if (!onAir) sub = "Your radio is turned off. Nobody can hear it.";
  else if (live) sub = "Your voice is on the radio right now.";
  else if (songs === 0) sub = "Your radio is on, but it has no songs yet, so listeners hear silence.";
  else sub = `Playing your ${songs} song${songs === 1 ? "" : "s"} non-stop, 24 hours a day.`;

  return (
    <div className="easy-page">
      <section className={`easy-hero${onAir ? " is-on" : ""}`}>
        <div className="easy-hero-top">
          <span className={`easy-lamp${onAir ? " is-on" : ""}`} aria-hidden="true" />
          <span className="easy-hero-status">{live ? "You are LIVE" : onAir ? "On air" : "Off air"}</span>
        </div>
        <h1 className="easy-hero-name">{station.name}</h1>
        <p className="easy-hero-sub">{sub}</p>
        {onAir && songs > 0 ? (
          <div className="easy-now">
            <NowPlaying mountPath={mount} />
          </div>
        ) : null}

        <div className="easy-actions">
          {onAir ? <ListenButton src={`/stream${mount}`} /> : null}
          <CopyLink text={shareUrl} label="Copy link to share" />
          <form action={setEasyStationOnAirAction}>
            <input type="hidden" name="stationId" value={station.id} />
            <input type="hidden" name="on" value={onAir ? "0" : "1"} />
            <SubmitButton
              className={onAir ? "easy-btn" : "easy-btn easy-btn-primary easy-btn-lg"}
              pendingText={onAir ? "Turning off…" : "Turning on…"}
            >
              <Icon name="signal" size={18} /> {onAir ? "Turn radio off" : "Turn radio on"}
            </SubmitButton>
          </form>
        </div>
        <p className="easy-hint">
          Share this link on WhatsApp, Instagram or TikTok. People open it and press play:{" "}
          <a href={shareUrl} target="_blank" rel="noreferrer">
            {shareUrl.replace(/^https?:\/\//, "")}
          </a>
        </p>
      </section>

      {songs === 0 && onAir ? (
        <Link href={`/dashboard/easy/music${q}`} className="easy-callout">
          <Icon name="upload" size={22} />
          <span>
            <strong>Step 1: add some songs.</strong> Your radio plays them automatically, all day.
          </span>
          <Icon name="arrow-right" size={20} />
        </Link>
      ) : null}

      <div className="easy-tiles">
        <Link href={`/dashboard/easy/music${q}`} className="easy-tile">
          <Icon name="library" size={30} />
          <strong>Music</strong>
          <span>{songs === 0 ? "Add your first songs" : `${songs} song${songs === 1 ? "" : "s"}. Add more`}</span>
        </Link>
        <Link href={`/dashboard/easy/live${q}`} className="easy-tile easy-tile-live">
          <Icon name="mic" size={30} />
          <strong>Go live</strong>
          <span>Talk to your listeners and play songs from this browser. You can also go live on TikTok.</span>
        </Link>
        <Link href={`/dashboard/easy/podcasts${q}`} className="easy-tile">
          <Icon name="podcast" size={30} />
          <strong>Podcasts</strong>
          <span>{podcasts === 0 ? "Record or upload your first show" : `${podcasts} podcast${podcasts === 1 ? "" : "s"}`}</span>
        </Link>
      </div>

      <p className="easy-foot">
        <Link href="/dashboard/easy/new">+ Create another radio</Link>
      </p>
    </div>
  );
}

export function CreateRadioCard({ back, error }: { back: string; error?: string }) {
  return (
    <form action={createEasyStationAction} className="easy-card easy-form">
      {error ? (
        <p className="easy-error" role="alert">
          {error}
        </p>
      ) : null}
      <input type="hidden" name="back" value={back} />
      <TimezoneField />
      <label className="easy-field">
        <span>What is your radio called?</span>
        <input name="name" required minLength={3} maxLength={80} placeholder="e.g. Kigali Vibes FM" autoFocus />
      </label>
      <label className="easy-field">
        <span>
          What will it play? <em>(optional)</em>
        </span>
        <input name="description" maxLength={300} placeholder="e.g. Afrobeat and gospel, all day" />
      </label>
      <SubmitButton className="easy-btn easy-btn-primary easy-btn-lg" pendingText="Creating your radio…">
        <Icon name="radio" size={20} /> Create my radio
      </SubmitButton>
      <p className="easy-hint">Next you&apos;ll add songs. Your radio starts playing them right away.</p>
    </form>
  );
}
