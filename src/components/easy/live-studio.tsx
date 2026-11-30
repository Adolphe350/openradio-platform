"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@/components/icons";

type Track = { id: string; title: string; artist: string | null };

type Phase = "idle" | "starting" | "live";
type MicMode = "toggle" | "hold";

function pickMime(): string {
  const options = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
  if (typeof MediaRecorder === "undefined") return "";
  return options.find((m) => MediaRecorder.isTypeSupported(m)) ?? "";
}

function fmt(sec: number) {
  if (!Number.isFinite(sec)) return "0:00";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return `${h > 0 ? `${h}:` : ""}${String(m).padStart(h > 0 ? 2 : 1, "0")}:${String(s).padStart(2, "0")}`;
}

const TALK_LEVEL = 0.2; // music volume while the mic is on (when "lower music" is ticked)

/**
 * Browser "Go live".
 *
 * Mic + songs are mixed with Web Audio and recorded as WebM/Opus in 1-second
 * pieces, sent in order to /api/stations/:id/live/chunk. While live, the radio
 * plays exactly this mix (its normal non-stop music pauses) and returns to the
 * non-stop music when the show ends.
 *
 * Mic: "Click on / off" keeps the mic open until clicked again; "Hold to talk"
 * opens it only while the button (or the Space bar) is held. Music goes down
 * while the mic is on and back up when it is off.
 */
export function LiveStudio({ stationId, stationName, tracks }: { stationId: string; stationName: string; tracks: Track[] }) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const [micMode, setMicMode] = useState<MicMode>("toggle");
  const [micOn, setMicOn] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [song, setSong] = useState<Track | null>(null);
  const [paused, setPaused] = useState(false);
  const [songPos, setSongPos] = useState({ t: 0, d: 0 });
  const [musicVol, setMusicVol] = useState(0.85);
  const [duck, setDuck] = useState(true);
  const [auto, setAuto] = useState(true);
  const [shuffle, setShuffle] = useState(false);
  const [filter, setFilter] = useState("");

  const ctxRef = useRef<AudioContext | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micGainRef = useRef<GainNode | null>(null);
  const musicGainRef = useRef<GainNode | null>(null);
  const musicElRef = useRef<HTMLAudioElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const meterTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const queueRef = useRef<Blob[]>([]);
  const sendingRef = useRef(false);
  const phaseRef = useRef<Phase>("idle");
  const startedAtRef = useRef(0);
  const state = useRef({ micOn: false, musicVol: 0.85, duck: true, auto: true, shuffle: false, songId: "" as string });

  phaseRef.current = phase;
  state.current.micOn = micOn;
  state.current.musicVol = musicVol;
  state.current.duck = duck;
  state.current.auto = auto;
  state.current.shuffle = shuffle;

  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    const list = f ? tracks.filter((t) => `${t.title} ${t.artist ?? ""}`.toLowerCase().includes(f)) : tracks;
    return list.slice(0, 80);
  }, [filter, tracks]);

  // ── volume rules: mic gain follows the mic button, music dips while mic is on
  const applyLevels = useCallback(() => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    const s = state.current;
    micGainRef.current?.gain.setTargetAtTime(s.micOn ? 1 : 0, ctx.currentTime, 0.03);
    const music = s.musicVol * (s.duck && s.micOn ? TALK_LEVEL : 1);
    musicGainRef.current?.gain.setTargetAtTime(music, ctx.currentTime, 0.25);
  }, []);

  useEffect(() => {
    applyLevels();
  }, [micOn, musicVol, duck, applyLevels]);

  // Tab title shows LIVE so it is obvious even in another tab
  useEffect(() => {
    if (phase !== "live") return;
    const before = document.title;
    document.title = `● LIVE – ${stationName}`;
    return () => {
      document.title = before;
    };
  }, [phase, stationName]);

  // Warn before closing the tab while live
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (phaseRef.current === "live") {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, []);

  // Hold Space to talk (hold mode only, not while typing)
  useEffect(() => {
    if (phase !== "live" || micMode !== "hold") return;
    const typing = (e: KeyboardEvent) => (e.target as HTMLElement)?.closest("input, textarea, select");
    const down = (e: KeyboardEvent) => {
      if (e.code === "Space" && !e.repeat && !typing(e)) {
        e.preventDefault();
        setMicOn(true);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space" && !typing(e)) {
        e.preventDefault();
        setMicOn(false);
      }
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [phase, micMode]);

  useEffect(() => () => cleanup(), []);

  function cleanup() {
    try {
      if (recorderRef.current && recorderRef.current.state !== "inactive") recorderRef.current.stop();
    } catch {
      /* ignore */
    }
    if (meterTimerRef.current) clearInterval(meterTimerRef.current);
    micStreamRef.current?.getTracks().forEach((t) => t.stop());
    musicElRef.current?.pause();
    ctxRef.current?.close().catch(() => {});
    recorderRef.current = null;
    micStreamRef.current = null;
    ctxRef.current = null;
    musicElRef.current = null;
    meterTimerRef.current = null;
    queueRef.current = [];
  }

  async function pump() {
    if (sendingRef.current) return;
    sendingRef.current = true;
    try {
      while (queueRef.current.length > 0 && phaseRef.current === "live") {
        const blob = queueRef.current.shift()!;
        let ok = false;
        for (let attempt = 0; attempt < 3 && !ok; attempt++) {
          try {
            const res = await fetch(`/api/stations/${stationId}/live/chunk`, { method: "POST", body: blob });
            if (res.status === 409 || res.status === 401) {
              stopShow("Your live show stopped because the connection dropped. Press Go live to start again.");
              return;
            }
            ok = res.ok;
          } catch {
            await new Promise((r) => setTimeout(r, 500));
          }
        }
      }
    } finally {
      sendingRef.current = false;
    }
  }

  function tellServerSong(title: string) {
    fetch(`/api/stations/${stationId}/live`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "nowplaying", title }),
    }).catch(() => {});
  }

  // ── songs ────────────────────────────────────────────────────────────────
  function playSong(t: Track) {
    const el = musicElRef.current;
    if (!el) return;
    setError("");
    state.current.songId = t.id;
    el.src = `/api/audio/${t.id}`;
    ctxRef.current?.resume().catch(() => {});
    el.play()
      .then(() => {
        setSong(t);
        setPaused(false);
        tellServerSong(t.artist && t.artist !== "Unknown Artist" ? `${t.title} – ${t.artist}` : t.title);
      })
      .catch(() => {
        setError(`"${t.title}" could not be played. Skipping it.`);
        if (state.current.auto) nextSong();
      });
  }

  function nextSong() {
    if (tracks.length === 0) return;
    let next: Track;
    if (state.current.shuffle) {
      next = tracks[Math.floor(Math.random() * tracks.length)];
      if (tracks.length > 1 && next.id === state.current.songId) next = tracks[(tracks.indexOf(next) + 1) % tracks.length];
    } else {
      const i = tracks.findIndex((x) => x.id === state.current.songId);
      next = tracks[(i + 1) % tracks.length];
    }
    playSong(next);
  }

  function togglePause() {
    const el = musicElRef.current;
    if (!el || !song) return;
    if (el.paused) {
      el.play().then(() => setPaused(false)).catch(() => {});
    } else {
      el.pause();
      setPaused(true);
    }
  }

  function stopSong() {
    musicElRef.current?.pause();
    state.current.songId = "";
    setSong(null);
    setPaused(false);
    tellServerSong("");
  }

  // ── go live / end ────────────────────────────────────────────────────────
  async function goLive() {
    setError("");
    const mime = pickMime();
    if (!mime || !navigator.mediaDevices?.getUserMedia) {
      setError("This browser cannot go live. Please use Chrome, Edge or Firefox on a computer or Android phone.");
      return;
    }

    // Create + resume the audio engine NOW, inside the click. Created later
    // (after the microphone prompt) browsers start it paused, and then the
    // mic, the songs and the music dip are all silent.
    const ctx = new AudioContext();
    ctxRef.current = ctx;
    void ctx.resume();

    setPhase("starting");
    try {
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      micStreamRef.current = mic;
      await ctx.resume();

      const mix = ctx.createMediaStreamDestination();

      const micSrc = ctx.createMediaStreamSource(mic);
      const micGain = ctx.createGain();
      micGain.gain.value = 0;
      micGainRef.current = micGain;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      micSrc.connect(analyser);
      micSrc.connect(micGain).connect(mix);

      const musicEl = new Audio();
      musicEl.preload = "auto";
      musicElRef.current = musicEl;
      const musicSrc = ctx.createMediaElementSource(musicEl);
      const musicGain = ctx.createGain();
      musicGain.gain.value = state.current.musicVol;
      musicGainRef.current = musicGain;
      musicSrc.connect(musicGain);
      musicGain.connect(mix);
      musicGain.connect(ctx.destination); // you hear the songs (not your own voice, so no echo)
      musicEl.ontimeupdate = () => setSongPos({ t: musicEl.currentTime, d: musicEl.duration || 0 });
      musicEl.onended = () => {
        if (state.current.auto) nextSong();
        else {
          state.current.songId = "";
          setSong(null);
          tellServerSong("");
        }
      };

      // Mic level meter (a timer, so it keeps working in a background tab)
      const buf = new Uint8Array(analyser.fftSize);
      meterTimerRef.current = setInterval(() => {
        analyser.getByteTimeDomainData(buf);
        let peak = 0;
        for (const v of buf) peak = Math.max(peak, Math.abs(v - 128) / 128);
        setMicLevel(peak);
      }, 80);

      const res = await fetch(`/api/stations/${stationId}/live`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start", mimeType: mime }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not go live");

      const rec = new MediaRecorder(mix.stream, { mimeType: mime, audioBitsPerSecond: 128000 });
      recorderRef.current = rec;
      rec.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          queueRef.current.push(e.data);
          void pump();
        }
      };
      phaseRef.current = "live";
      setPhase("live");
      startedAtRef.current = Date.now();
      setElapsed(0);
      rec.start(1000);
      // Toggle mode: mic starts ON so you can talk straight away.
      setMicOn(micMode === "toggle");
    } catch (err) {
      cleanup();
      setPhase("idle");
      const msg = err instanceof Error ? err.message : String(err);
      setError(
        /denied|NotAllowed|Permission/i.test(msg)
          ? "We need your microphone. Click the lock icon next to the web address, allow the microphone, then try again."
          : /NotFound|no.*device/i.test(msg)
            ? "No microphone found. Plug in a microphone or headset and try again."
            : msg,
      );
    }
  }

  function stopShow(message?: string) {
    phaseRef.current = "idle";
    fetch(`/api/stations/${stationId}/live`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "stop" }),
    }).catch(() => {});
    cleanup();
    state.current.songId = "";
    setSong(null);
    setMicOn(false);
    setMicLevel(0);
    setPhase("idle");
    if (message) setError(message);
  }

  useEffect(() => {
    if (phase !== "live") return;
    const t = setInterval(() => setElapsed((Date.now() - startedAtRef.current) / 1000), 500);
    return () => clearInterval(t);
  }, [phase]);

  const live = phase === "live";
  const holdProps =
    micMode === "hold"
      ? {
          onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            setMicOn(true);
          },
          onPointerUp: () => setMicOn(false),
          onPointerCancel: () => setMicOn(false),
          onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
        }
      : { onClick: () => setMicOn((v) => !v) };

  return (
    <div className="easy-live">
      {!live ? (
        <section className="easy-card easy-live-start">
          <h2>Go live on {stationName}</h2>
          <ol className="easy-steps">
            <li>Use headphones if you can, so the music does not echo into your microphone.</li>
            <li>Choose how your microphone works (you can change it later):</li>
          </ol>
          <MicModePicker value={micMode} onChange={setMicMode} />
          <ol className="easy-steps" start={3}>
            <li>Press <strong>Go live</strong> and allow the microphone when your browser asks.</li>
            <li>While you are live, your radio plays <strong>you and the songs you pick here</strong>. When you press <strong>End show</strong>, it goes back to its non-stop music.</li>
          </ol>
          {error ? <p className="easy-error" role="alert">{error}</p> : null}
          <button type="button" className="easy-btn easy-btn-live easy-btn-xl" onClick={goLive} disabled={phase !== "idle"}>
            <Icon name="mic" size={26} />
            {phase === "starting" ? "Connecting… (up to 15 seconds)" : "Go live"}
          </button>
        </section>
      ) : (
        <section className="easy-card easy-live-on" aria-live="polite">
          <div className="easy-live-banner">
            <span className="easy-onair-big"><span className="easy-lamp is-on" aria-hidden="true" /> YOU ARE LIVE</span>
            <span className="easy-clock">{fmt(elapsed)}</span>
            <button type="button" className="easy-btn easy-btn-danger" onClick={() => stopShow()}>
              <Icon name="x" size={18} /> End show
            </button>
          </div>
          <p className="easy-hint">Listeners hear you about 10–20 seconds later. That is normal for online radio.</p>

          <div className="easy-mic">
            <button
              type="button"
              className={`easy-btn easy-btn-xl easy-mic-btn ${micOn ? "is-on" : ""}`}
              aria-pressed={micOn}
              {...holdProps}
            >
              <Icon name={micOn ? "mic" : "mute"} size={28} />
              {micMode === "hold"
                ? micOn
                  ? "Talking… (let go to stop)"
                  : "Hold to talk"
                : micOn
                  ? "Mic ON – click to turn off"
                  : "Mic OFF – click to talk"}
            </button>
            <div className="easy-meter" aria-label="Microphone level">
              <span style={{ width: `${micOn ? Math.min(100, micLevel * 160) : 0}%` }} />
            </div>
            <div className="easy-mic-row">
              <MicModePicker
                value={micMode}
                onChange={(m) => {
                  setMicMode(m);
                  setMicOn(false);
                }}
              />
              <label className="easy-check">
                <input type="checkbox" checked={duck} onChange={(e) => setDuck(e.target.checked)} />
                Lower the music while the mic is on
              </label>
            </div>
            {micMode === "hold" ? <p className="easy-hint">Tip: on a computer you can also hold the <strong>Space</strong> bar to talk.</p> : null}
          </div>

          {error ? <p className="easy-error" role="alert">{error}</p> : null}

          <div className="easy-deck">
            <h3>Music</h3>
            {song ? (
              <div className="easy-playing">
                <Icon name="wave" size={20} />
                <span className="easy-song-text">
                  <strong>{song.title}</strong>
                  <span>{fmt(songPos.t)} / {songPos.d ? fmt(songPos.d) : "…"}{paused ? " · paused" : ""}</span>
                </span>
                <button type="button" className="easy-icon-btn" onClick={togglePause} aria-label={paused ? "Resume" : "Pause"}>
                  <Icon name={paused ? "play" : "pause"} size={18} />
                </button>
                <button type="button" className="easy-btn" onClick={nextSong}>
                  <Icon name="arrow-right" size={18} /> Next
                </button>
                <button type="button" className="easy-icon-btn" onClick={stopSong} aria-label="Stop music">
                  <Icon name="x" size={16} />
                </button>
              </div>
            ) : tracks.length > 0 ? (
              <button type="button" className="easy-btn easy-btn-primary" onClick={() => (shuffle ? nextSong() : playSong(tracks[0]))}>
                <Icon name="play" size={18} /> Start the music
              </button>
            ) : null}
            <div className="easy-deck-controls">
              <label>
                Music volume
                <input type="range" min={0} max={1} step={0.05} value={musicVol} onChange={(e) => setMusicVol(Number(e.target.value))} />
              </label>
              <label className="easy-check">
                <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
                Auto: play the next song when one ends
              </label>
              <label className="easy-check">
                <input type="checkbox" checked={shuffle} onChange={(e) => setShuffle(e.target.checked)} />
                Shuffle
              </label>
            </div>
            {tracks.length === 0 ? (
              <p className="easy-empty">You have no songs yet. Add some on the Music page.</p>
            ) : (
              <>
                {tracks.length > 8 ? (
                  <input className="easy-filter" placeholder="Find a song" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Find a song" />
                ) : null}
                <ul className="easy-songs easy-songs-compact">
                  {shown.map((t) => (
                    <li key={t.id} className={song?.id === t.id ? "is-playing" : undefined}>
                      <button type="button" className="easy-icon-btn" onClick={() => playSong(t)} aria-label={`Play ${t.title}`}>
                        <Icon name={song?.id === t.id ? "wave" : "play"} size={18} />
                      </button>
                      <span className="easy-song-text">
                        <strong>{t.title}</strong>
                        {t.artist && t.artist !== "Unknown Artist" ? <span>{t.artist}</span> : null}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

function MicModePicker({ value, onChange }: { value: MicMode; onChange: (m: MicMode) => void }) {
  return (
    <div className="easy-segment" role="radiogroup" aria-label="How the microphone works">
      <button type="button" role="radio" aria-checked={value === "toggle"} className={value === "toggle" ? "is-on" : ""} onClick={() => onChange("toggle")}>
        <strong>Click on / off</strong>
        <span>Click once to talk, click again to stop</span>
      </button>
      <button type="button" role="radio" aria-checked={value === "hold"} className={value === "hold" ? "is-on" : ""} onClick={() => onChange("hold")}>
        <strong>Hold to talk</strong>
        <span>Mic is on only while you hold the button</span>
      </button>
    </div>
  );
}
