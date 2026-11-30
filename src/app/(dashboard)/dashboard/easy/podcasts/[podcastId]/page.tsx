import Link from "next/link";
import { notFound } from "next/navigation";

import { Icon } from "@/components/icons";
import { CopyLink, SubmitButton } from "@/components/easy/easy-bits";
import { EpisodeMaker } from "@/components/easy/episode-maker";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { deleteEasyEpisodeAction } from "../../actions";

export const metadata = { title: "Podcast – OpenRadio" };

export default async function EasyPodcastPage({ params }: { params: Promise<{ podcastId: string }> }) {
  const user = await requireUser();
  const { podcastId } = await params;
  const podcast = await db.podcast.findFirst({
    where: { id: podcastId, ownerId: user.id },
    include: { episodes: { orderBy: { publishedAt: "desc" } } },
  });
  if (!podcast) notFound();

  const base = env.APP_BASE_URL.replace(/\/$/, "");
  const pageUrl = `${base}/podcasts/${podcast.slug}`;
  const rssUrl = `${base}/api/podcasts/${podcast.id}/rss`;

  return (
    <div className="easy-page">
      <p className="easy-back">
        <Link href="/dashboard/easy/podcasts"><Icon name="arrow-left" size={16} /> All podcasts</Link>
      </p>
      <h1 className="easy-title">{podcast.title}</h1>
      {podcast.description ? <p className="easy-lead">{podcast.description}</p> : null}

      <div className="easy-actions">
        <CopyLink text={pageUrl} label="Copy link to share" />
        <a className="easy-btn" href={pageUrl} target="_blank" rel="noreferrer">
          <Icon name="external" size={18} /> Open public page
        </a>
      </div>

      <div className="easy-cols easy-cols-side-left">
      <div className="easy-col-side">
        <EpisodeMaker podcastId={podcast.id} />
      </div>

      <section className="easy-card easy-col-main">
        <div className="easy-list-head">
          <h2>Episodes <span className="easy-count">{podcast.episodes.length}</span></h2>
        </div>
        {podcast.episodes.length === 0 ? (
          <p className="easy-empty">No episodes yet. Record or upload your first one with the box on the left.</p>
        ) : (
          <ul className="easy-episodes">
            {podcast.episodes.map((ep) => (
              <li key={ep.id}>
                <div className="easy-song-text">
                  <strong>{ep.title}</strong>
                  <span>{ep.publishedAt.toLocaleDateString()}</span>
                </div>
                {ep.fileUrl ? <audio controls preload="none" src={ep.fileUrl} /> : null}
                <form action={deleteEasyEpisodeAction}>
                  <input type="hidden" name="podcastId" value={podcast.id} />
                  <input type="hidden" name="episodeId" value={ep.id} />
                  <SubmitButton className="easy-icon-btn easy-danger" pendingText="…">
                    <Icon name="x" size={16} />
                    <span className="sr-only">Delete {ep.title}</span>
                  </SubmitButton>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>

      </div>

      <details className="easy-card easy-help">
        <summary>Put this podcast on Spotify or Apple Podcasts</summary>
        <p>Give them this feed link. New episodes appear there automatically.</p>
        <div className="easy-actions">
          <code className="easy-code">{rssUrl}</code>
          <CopyLink text={rssUrl} label="Copy feed link" />
        </div>
      </details>
    </div>
  );
}
