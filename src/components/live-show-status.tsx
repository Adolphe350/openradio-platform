"use client";

import { useEffect, useState } from "react";

type Data = { title: string | null; liveShow?: boolean; live: boolean };

/** Public page: a red "LIVE NOW" bar while a presenter is on air, else the song. */
export function LiveShowStatus({ mountPath }: { mountPath: string }) {
  const [data, setData] = useState<Data | null>(null);

  useEffect(() => {
    let stop = false;
    const poll = async () => {
      try {
        const res = await fetch(`/api/now-playing?mount=${encodeURIComponent(mountPath)}`, { cache: "no-store" });
        if (res.ok && !stop) setData(await res.json());
      } catch {
        /* ignore */
      }
    };
    poll();
    const t = setInterval(poll, 15_000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [mountPath]);

  if (!data?.live) return null;
  if (data.liveShow) {
    return (
      <p className="live-show-bar is-live" role="status">
        <span className="live-show-dot" aria-hidden="true" /> LIVE NOW: a presenter is on air
      </p>
    );
  }
  return data.title ? (
    <p className="live-show-bar" role="status">
      <span className="live-show-label">Now playing</span> {data.title}
    </p>
  ) : null;
}
