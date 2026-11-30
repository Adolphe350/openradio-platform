import { redirect } from "next/navigation";

import { Icon } from "@/components/icons";
import { AdsPanel } from "@/components/easy/ads-panel";
import { SubmitButton } from "@/components/easy/easy-bits";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { loadEasyStation } from "@/lib/easy";
import { saveAutoAdsAction } from "../actions";

export const metadata = { title: "Ads – OpenRadio" };

const CHOICES = [3, 5, 8, 10, 15, 20];

export default async function EasyAdsPage({ searchParams }: { searchParams: Promise<{ s?: string; saved?: string }> }) {
  const user = await requireUser();
  const { s, saved } = await searchParams;
  const { station } = await loadEasyStation(user.id, s);
  if (!station) redirect("/dashboard");

  const [ads, st] = await Promise.all([
    db.stationAd.findMany({
      where: { stationId: station.id },
      orderBy: { createdAt: "desc" },
      select: { id: true, title: true, durationSec: true },
    }),
    db.station.findUnique({ where: { id: station.id }, select: { adsEvery: true } }),
  ]);
  const every = st?.adsEvery ?? 0;
  const custom = every > 0 && !CHOICES.includes(every);

  return (
    <div className="easy-page">
      <h1 className="easy-title">Ads</h1>
      <p className="easy-lead">
        Upload your ads and jingles once. Your radio can play them by itself between songs, and you can play any of them
        yourself when you are live.
      </p>

      {saved ? (
        <p className="easy-success" role="status">
          <Icon name="check" size={18} /> Saved. Your radio uses the new setting within a few seconds.
        </p>
      ) : null}

      <div className="easy-cols easy-cols-side-right">
        <div className="easy-col-main">
          <AdsPanel stationId={station.id} initialAds={ads} title="Your ads & jingles" big />
        </div>

        <aside className="easy-col-side">
          <form action={saveAutoAdsAction} className="easy-card easy-form">
            <h2>Play ads automatically</h2>
            <p className="easy-hint">
              While your radio plays its non-stop music, it can play one of your ads after every few songs, then carry on with the
              music. Ads take turns, so each one gets played.
            </p>
            <input type="hidden" name="stationId" value={station.id} />
            <fieldset className="easy-radio-list">
              <legend className="sr-only">How often</legend>
              <label className="easy-radio">
                <input type="radio" name="adsEvery" value="0" defaultChecked={every === 0} />
                <span>
                  <strong>Off</strong>
                  <small>Ads only play when you click them during a live show</small>
                </span>
              </label>
              {CHOICES.map((n) => (
                <label className="easy-radio" key={n}>
                  <input type="radio" name="adsEvery" value={n} defaultChecked={every === n} />
                  <span>
                    <strong>One ad after every {n} songs</strong>
                    <small>about every {Math.round(n * 3.5)} minutes</small>
                  </span>
                </label>
              ))}
              {custom ? (
                <label className="easy-radio">
                  <input type="radio" name="adsEvery" value={every} defaultChecked />
                  <span>
                    <strong>One ad after every {every} songs</strong>
                  </span>
                </label>
              ) : null}
            </fieldset>
            {ads.length === 0 ? <p className="easy-hint">Upload at least one ad first; until then the radio just plays music.</p> : null}
            <SubmitButton pendingText="Saving…">
              <Icon name="check" size={18} /> Save
            </SubmitButton>
            <p className="easy-hint">When you go live, automatic ads pause: during your show you decide when an ad plays.</p>
          </form>
        </aside>
      </div>
    </div>
  );
}
