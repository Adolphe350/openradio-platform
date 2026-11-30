import { redirect } from "next/navigation";

import { Icon } from "@/components/icons";
import { AdsPanel, type StudioAd } from "@/components/easy/spots-panel";
import { SubmitButton } from "@/components/easy/easy-bits";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { loadEasyStation } from "@/lib/easy";
import { saveAutoAdsAction } from "../actions";

export const metadata = { title: "Ads & jingles – OpenRadio" };

const AD_CHOICES = [3, 5, 8, 10, 15, 20];
const JINGLE_CHOICES = [1, 2, 3, 4, 5];

function EveryChoices({
  name,
  every,
  choices,
  noun,
  offText,
}: {
  name: string;
  every: number;
  choices: number[];
  noun: string;
  offText: string;
}) {
  const custom = every > 0 && !choices.includes(every);
  return (
    <fieldset className="easy-radio-list">
      <legend className="sr-only">How often</legend>
      <label className="easy-radio">
        <input type="radio" name={name} value="0" defaultChecked={every === 0} />
        <span>
          <strong>Off</strong>
          <small>{offText}</small>
        </span>
      </label>
      {[...choices, ...(custom ? [every] : [])].map((n) => (
        <label className="easy-radio" key={n}>
          <input type="radio" name={name} value={n} defaultChecked={every === n} />
          <span>
            <strong>
              One {noun} after {n === 1 ? "every song" : `every ${n} songs`}
            </strong>
            <small>about every {Math.round(n * 3.5)} minutes</small>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

export default async function EasyAdsPage({ searchParams }: { searchParams: Promise<{ s?: string; saved?: string }> }) {
  const user = await requireUser();
  const { s, saved } = await searchParams;
  const { station } = await loadEasyStation(user.id, s);
  if (!station) redirect("/dashboard");

  const [rows, st] = await Promise.all([
    db.stationAd.findMany({
      where: { stationId: station.id },
      orderBy: { createdAt: "desc" },
      select: { id: true, title: true, durationSec: true, kind: true, times: true, perDay: true },
    }),
    db.station.findUnique({ where: { id: station.id }, select: { adsEvery: true, jinglesEvery: true } }),
  ]);
  const items: StudioAd[] = rows.map((r) => ({ ...r, kind: r.kind === "jingle" ? "jingle" : "ad" }));
  const hasAds = items.some((a) => a.kind === "ad");
  const hasJingles = items.some((a) => a.kind === "jingle");

  return (
    <div className="easy-page easy-page-wide">
      <h1 className="easy-title">Ads &amp; jingles</h1>
      <p className="easy-lead">
        Upload them once; they stay until you delete them. Your radio can play them by itself between songs, and during a live show you
        play them whenever you want from the right side of the Go live page.
      </p>

      {saved ? (
        <p className="easy-success" role="status">
          <Icon name="check" size={18} /> Saved. Your radio uses the new setting within a few seconds.
        </p>
      ) : null}

      <div className="easy-cols easy-cols-even">
        <AdsPanel stationId={station.id} kind="ad" initialAds={items} big />
        <AdsPanel stationId={station.id} kind="jingle" initialAds={items} big />
      </div>

      <form action={saveAutoAdsAction} className="easy-card easy-form">
        <h2>Play them automatically</h2>
        <p className="easy-hint">
          While your radio plays its non-stop music, it can slip in an ad or a jingle every few songs, then carry on with the music. They
          take turns, so each one gets played. During your live show this pauses: you decide.
        </p>
        <input type="hidden" name="stationId" value={station.id} />
        <div className="easy-cols easy-cols-even">
          <div>
            <h3 className="easy-sub">Ads</h3>
            <EveryChoices
              name="adsEvery"
              every={st?.adsEvery ?? 0}
              choices={AD_CHOICES}
              noun="ad"
              offText="Ads only play when you click them during a live show"
            />
            {!hasAds ? <p className="easy-hint">Upload at least one ad first; until then the radio just plays music.</p> : null}
          </div>
          <div>
            <h3 className="easy-sub">Jingles (station sounds)</h3>
            <EveryChoices
              name="jinglesEvery"
              every={st?.jinglesEvery ?? 0}
              choices={JINGLE_CHOICES}
              noun="jingle"
              offText="Jingles only play when you tap them during a live show"
            />
            {!hasJingles ? <p className="easy-hint">Upload at least one jingle first.</p> : null}
          </div>
        </div>
        <SubmitButton pendingText="Saving…">
          <Icon name="check" size={18} /> Save
        </SubmitButton>
      </form>
    </div>
  );
}
