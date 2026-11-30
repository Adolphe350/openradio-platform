import Link from "next/link";

import { Icon } from "@/components/icons";
import { SubmitButton } from "@/components/easy/easy-bits";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { createEasyPodcastAction } from "../actions";

export const metadata = { title: "Podcasts – OpenRadio" };

export default async function EasyPodcastsPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const user = await requireUser();
  const { error } = await searchParams;
  const podcasts = await db.podcast.findMany({
    where: { ownerId: user.id },
    orderBy: { createdAt: "desc" },
    include: { _count: { select: { episodes: true } } },
  });

  return (
    <div className="easy-page">
      <h1 className="easy-title">Podcasts</h1>
      <p className="easy-lead">A podcast is a show people can listen to any time. Record it here or upload a file.</p>

      <div className="easy-cols easy-cols-side-right">
      <div className="easy-col-main">
      {podcasts.length > 0 ? (
        <div className="easy-tiles">
          {podcasts.map((p) => (
            <Link key={p.id} href={`/dashboard/easy/podcasts/${p.id}`} className="easy-tile">
              <Icon name="podcast" size={30} />
              <strong>{p.title}</strong>
              <span>
                {p._count.episodes === 0 ? "No episodes yet. Add the first one" : `${p._count.episodes} episode${p._count.episodes === 1 ? "" : "s"}`}
              </span>
            </Link>
          ))}
        </div>
      ) : (
        <div className="easy-card easy-empty-big">
          <Icon name="podcast" size={36} />
          <p>You have no podcasts yet. Create one on the right, then record or upload episodes.</p>
        </div>
      )}
      </div>

      <form action={createEasyPodcastAction} className="easy-card easy-form easy-col-side">
        <h2>{podcasts.length === 0 ? "Start your first podcast" : "Start a new podcast"}</h2>
        {error ? <p className="easy-error" role="alert">{error}</p> : null}
        <label className="easy-field">
          <span>Podcast name</span>
          <input name="title" required minLength={2} maxLength={120} placeholder="e.g. Morning Talk with Grace" />
        </label>
        <label className="easy-field">
          <span>What is it about? <em>(optional)</em></span>
          <input name="description" maxLength={1000} placeholder="e.g. Weekly chats about business and life" />
        </label>
        <SubmitButton pendingText="Creating…">
          <Icon name="plus" size={18} /> Create podcast
        </SubmitButton>
      </form>
      </div>
    </div>
  );
}
