import Link from "next/link";
import { redirect } from "next/navigation";

import { Icon } from "@/components/icons";
import { SongPreview, SongUploader } from "@/components/easy/song-uploader";
import { SubmitButton } from "@/components/easy/easy-bits";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { loadEasyStation } from "@/lib/easy";
import { deleteEasyTrackAction, savePlaylistSettingsAction } from "../actions";
import { SHARING_LABEL, PLAYLIST_SHARING, normalizeSharing, usablePlaylistsWhere } from "@/lib/playlist-access";

export const metadata = { title: "Music – OpenRadio" };

const PAGE = 100;

export default async function EasyMusicPage({ searchParams }: { searchParams: Promise<{ s?: string; new?: string; q?: string; more?: string }> }) {
  const user = await requireUser();
  const { s, new: isNew, q, more } = await searchParams;
  const { station } = await loadEasyStation(user.id, s);
  if (!station) redirect("/dashboard");

  const search = (q ?? "").trim();
  const take = more ? PAGE * 10 : PAGE;
  // Programme playlists (drama series etc.) are listed in their own card, not as songs
  const songsOnly = { playlists: { none: { playlist: { autoDj: false } } } };
  const where = {
    stationId: station.id,
    ...songsOnly,
    ...(search
      ? { OR: [{ title: { contains: search, mode: "insensitive" as const } }, { artist: { contains: search, mode: "insensitive" as const } }] }
      : {}),
  };
  const [total, tracks, programmes] = await Promise.all([
    db.track.count({ where: { stationId: station.id, ...songsOnly } }),
    db.track.findMany({ where, orderBy: { createdAt: "desc" }, take, select: { id: true, title: true, artist: true } }),
    db.playlist.findMany({
      where: { isDefault: false, ...usablePlaylistsWhere(station.id, user.id) },
      orderBy: { name: "asc" },
      select: { id: true, name: true, autoDj: true, sharing: true, stationId: true, station: { select: { name: true } }, _count: { select: { tracks: true } } },
    }),
  ]);

  return (
    <div className="easy-page">
      {isNew ? (
        <div className="easy-success" role="status">
          <Icon name="check" size={20} /> <strong>{station.name}</strong> is created and on air! Now add some songs.
        </div>
      ) : null}

      <h1 className="easy-title">Music</h1>
      <p className="easy-lead">
        Every song you add here plays on <strong>{station.name}</strong> automatically, in random order, all day and night.
      </p>

      {programmes.length > 0 ? (
        <section className="easy-card easy-programmes" aria-labelledby="programmes-h">
          <div className="easy-list-head">
            <h2 id="programmes-h">
              Programmes &amp; playlists <span className="easy-count">{programmes.length}</span>
            </h2>
          </div>
          <p className="easy-hint">
            A programme (a drama series, a talk show…) stays out of the non-stop music, so it never mixes with your
            songs. Play it at set times with the <Link href={`/dashboard/stations/${station.id}/scheduler`}>schedule</Link>.
            Sharing it with all your stations uses the same files, so nothing is uploaded twice.
          </p>
          <ul className="easy-programme-list">
            {programmes.map((p) =>
              p.stationId === station.id ? (
                <li key={p.id}>
                  <div className="easy-programme-name">
                    <strong>{p.name}</strong>
                    <span>{p._count.tracks} episodes · {p.autoDj ? "mixes into the non-stop music" : "programme, not in the non-stop music"}</span>
                  </div>
                  <form action={savePlaylistSettingsAction} className="easy-programme-form">
                    <input type="hidden" name="stationId" value={station.id} />
                    <input type="hidden" name="playlistId" value={p.id} />
                    <label>
                      Who can use it
                      <select name="sharing" defaultValue={normalizeSharing(p.sharing)}>
                        {PLAYLIST_SHARING.map((v) => (
                          <option key={v} value={v}>{SHARING_LABEL[v]}</option>
                        ))}
                      </select>
                    </label>
                    <label className="easy-programme-check">
                      <input type="checkbox" name="autoDj" value="1" defaultChecked={p.autoDj} /> Mix into the non-stop music
                    </label>
                    <SubmitButton className="easy-btn easy-btn-small" pendingText="Saving…">Save</SubmitButton>
                  </form>
                </li>
              ) : (
                <li key={p.id}>
                  <div className="easy-programme-name">
                    <strong>{p.name}</strong>
                    <span>
                      {p._count.tracks} episodes · shared from {p.station.name}
                      {p.sharing === "public" ? " (public)" : ""}
                    </span>
                  </div>
                  <Link className="easy-btn easy-btn-small" href={`/dashboard/stations/${station.id}/scheduler`}>Schedule it</Link>
                </li>
              ),
            )}
          </ul>
        </section>
      ) : null}
      <div className="easy-cols easy-cols-side-right">
      <section className="easy-card easy-col-main">
        <div className="easy-list-head">
          <h2>
            Your songs <span className="easy-count">{total}</span>
          </h2>
          {total > 10 ? (
            <form className="easy-search" role="search">
              <input type="hidden" name="s" value={station.id} />
              <input name="q" defaultValue={search} placeholder="Find a song" aria-label="Find a song" />
            </form>
          ) : null}
        </div>

        {tracks.length === 0 ? (
          <p className="easy-empty">{search ? "No song matches that." : "No songs yet. Add some with the upload box and they will appear here."}</p>
        ) : (
          <ul className="easy-songs">
            {tracks.map((t) => (
              <li key={t.id}>
                <SongPreview src={`/api/audio/${t.id}`} />
                <span className="easy-song-text">
                  <strong>{t.title}</strong>
                  {t.artist && t.artist !== "Unknown Artist" ? <span>{t.artist}</span> : null}
                </span>
                <form action={deleteEasyTrackAction}>
                  <input type="hidden" name="stationId" value={station.id} />
                  <input type="hidden" name="trackId" value={t.id} />
                  <SubmitButton className="easy-icon-btn easy-danger" pendingText="…">
                    <Icon name="x" size={16} />
                    <span className="sr-only">Remove {t.title}</span>
                  </SubmitButton>
                </form>
              </li>
            ))}
          </ul>
        )}
        {!more && !search && total > tracks.length ? (
          <p className="easy-foot">
            <Link href={`/dashboard/easy/music?s=${station.id}&more=1`}>Show more songs</Link>
          </p>
        ) : null}
      </section>
      <aside className="easy-col-side">
        <SongUploader stationId={station.id} />
        <p className="easy-hint">
          MP3, M4A, WAV, FLAC, OGG or AAC, up to 50 MB each. You can drop many songs at once. New songs join the
          non-stop music within a minute.
        </p>
      </aside>
      </div>
    </div>
  );
}
