"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@/components/icons";

type Track = { id: string; title: string; artist: string | null };

type Phase = "idle" | "starting" | "live" | "ending";

function pickMime(): string {
  const options = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
  if (typeof MediaRecorder === "undefined") return "";
  return options.find((m) => MediaRecorder.isTypeSupported(m)) ?? "";
}

function fmt(sec: number) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return `${h > 0 ? `${h}:` : ""}${String(m).padStart(h > 0 ? 2 : 1, "0")}:${String(s).padStart(2, "0")}`;
}

/**
 * Browser "Go live": mic + songs are mixed with Web Audio, recorded as
 * WebM/Opus in 1-second pieces and sent in order to /api/stations/:id/live/chunk.
 * The radio switches from AutoDJ to the live show, and back when it ends.
 */
export function LiveStudio({ stationId, stationName, tracks }: { stationId: string; stationName: string; tracks: Track[] }) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const [micOn, setMicOn] = useState(true);
  const [micLevel, setMicLevel] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [song, setSong] = useState<Track | null>(null);
  const [songPos, setSongPos] = useState({ t: 0, d: 0 });
  const [musicVol, setMusicVol] = useState(0.8);
  const [duck, setDuck] = useState(true);
  const [filter, setFilter] = useState("");

  const ctxRef = useRef<AudioContext | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micGainRef = useRef<GainNode | null>(null);
  const musicGainRef = useRef<GainNode | null>(null);
  const musicElRef = useRef<HTMLAudioElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const queueRef = useRef<Blob[]>([]);
  const sendingRef = useRef(false);
  const phaseRef = useRef<Phase>("idle");
  const startedAtRef = useRef(0);
  const settingsRef = useRef({ micOn: true, musicVol: 0.8, duck: true });

  phaseRef.current = phase;
  settingsRef.current = { micOn, musicVol, duck };

  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    const list = f ? tracks.filter((t) => `${t.title} ${t.artist ?? ""}`.toLowerCase().includes(f)) : tracks;
    return list.slice(0, 60);
  }, [filter, tracks]);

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

  useEffect(() => () => cleanup(), []);

  useEffect(() => {
    if (micGainRef.current) micGainRef.current.gain.value = micOn ? 1 : 0;
  }, [micOn]);

  function cleanup() {
    try {
      recorderRef.current?.state !== "inactive" && recorderRef.current?.stop();
    } catch {
      /* ignore */
    }
    micStreamRef.current?.getTracks().forEach((t) => t.stop());
    musicElRef.current?.pause();
    ctxRef.current?.close().catch(() => {});
    recorderRef.current = null;
    micStreamRef.current = null;
    ctxRef.current = null;
    musicElRef.current = null;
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
              stopShow("Your live show was ended by the server (the connection dropped). Press Go live to start again.");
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

  async function goLive() {
    setError("");
    const mime = pickMime();
    if (!mime || !navigator.mediaDevices?.getUserMedia) {
      setError("This browser cannot go live. Please use Chrome, Edge or Firefox on a computer or Android phone.");
      return;
    }
    setPhase("starting");

    try {
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      micStreamRef.current = mic;

      const ctx = new AudioContext();
      ctxRef.current = ctx;
      const mix = ctx.createMediaStreamDestination();

      const micSrc = ctx.createMediaStreamSource(mic);
      const micGain = ctx.createGain();
      micGain.gain.value = settingsRef.current.micOn ? 1 : 0;
      micGainRef.current = micGain;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      micSrc.connect(micGain).connect(mix);
      micSrc.connect(analyser);

      const musicEl = new Audio();
      musicEl.crossOrigin = "anonymous";
      musicEl.preload = "auto";
      musicElRef.current = musicEl;
      const musicSrc = ctx.createMediaElementSource(musicEl);
      const musicGain = ctx.createGain();
      musicGain.gain.value = settingsRef.current.musicVol;
      musicGainRef.current = musicGain;
      musicSrc.connect(musicGain);
      musicGain.connect(mix);
      musicGain.connect(ctx.destination); // you hear the music (not your own voice: no echo)
      musicEl.ontimeupdate = () => setSongPos({ t: musicEl.currentTime, d: musicEl.duration || 0 });
      musicEl.onended = () => setSong(null);

      // Mic meter + "lower the music while I talk"
      const buf = new Uint8Array(analyser.fftSize);
      let talkingUntil = 0;
      const tick = () => {
        if (!ctxRef.current) return;
        analyser.getByteTimeDomainData(buf);
        let peak = 0;
        for (const v of buf) peak = Math.max(peak, Math.abs(v - 128) / 128);
        setMicLevel(settingsRef.current.micOn ? peak : 0);
        const now = ctx.currentTime;
        if (settingsRef.current.micOn && peak > 0.12) talkingUntil = now + 0.8;
        const target = settingsRef.current.musicVol * (settingsRef.current.duck && now < talkingUntil ? 0.25 : 1);
        musicGain.gain.setTargetAtTime(target, now, 0.15);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);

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
      rec.start(1000);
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
    phaseRef.current = "ending";
    setPhase("ending");
    try {
      recorderRef.current?.state !== "inactive" && recorderRef.current?.stop();
    } catch {
      /* ignore */
    }
    fetch(`/api/stations/${stationId}/live`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "stop" }),
    }).catch(() => {});
    cleanup();
    setSong(null);
    setMicLevel(0);
    setPhase("idle");
    if (message) setError(message);
  }

  // live clock
  useEffect(() => {
    if (phase !== "live") return;
    const t = setInterval(() => setElapsed((Date.now() - startedAtRef.current) / 1000), 500);
    return () => clearInterval(t);
  }, [phase]);

  useEffect(() => {
    if (musicGainRef.current && ctxRef.current) musicGainRef.current.gain.setTargetAtTime(musicVol, ctxRef.current.currentTime, 0.05);
  }, [musicVol]);

  function playSong(t: Track) {
    const el = musicElRef.current;
    if (!el) return;
    el.src = `/api/audio/${t.id}`;
    el.play().then(() => setSong(t)).catch(() => setError("That song could not be played."));
  }

  function stopSong() {
    musicElRef.current?.pause();
    setSong(null);
  }

  const live = phase === "live";

  return (
    <div className="easy-live">
      {!live ? (
        <section className="easy-card easy-live-start">
          <h2>Go live on {stationName}</h2>
          <ol className="easy-steps">
            <li>Use headphones if you can, so the music does not echo into your microphone.</li>
            <li>Press <strong>Go live</strong> and allow the microphone when your browser asks.</li>
            <li>Talk, play songs from the list, and press <strong>End show</strong> when you finish. Your radio goes back to playing music by itself.</li>
          </ol>
          {error ? <p className="easy-error" role="alert">{error}</p> : null}
          <button type="button" className="easy-btn easy-btn-live easy-btn-xl" onClick={goLive} disabled={phase !== "idle"}>
            <Icon name="mic" size={26} />
            {phase === "starting" ? "Connecting… (up to 15 seconds)" : "Go live"}
          </button>
        </section>
      ) : (
        <section className="easy-card easy-live-on" aria-live="polite">
          <div className="easy-live-bar">
            <span className="easy-onair"><span className="easy-lamp is-on" aria-hidden="true" /> LIVE</span>
            <span className="easy-clock">{fmt(elapsed)}</span>
            <button type="button" className="easy-btn easy-btn-danger" onClick={() => stopShow()}>
              <Icon name="x" size={18} /> End show
            </button>
          </div>
          <p className="easy-hint">Listeners hear you about 10–20 seconds later. That is normal for radio streams.</p>

          <div className="easy-mic">
            <button
              type="button"
              className={`easy-btn easy-btn-xl ${micOn ? "easy-btn-live" : ""}`}
              onClick={() => setMicOn((v) => !v)}
              aria-pressed={micOn}
            >
              <Icon name={micOn ? "mic" : "mute"} size={26} />
              {micOn ? "Microphone ON" : "Microphone OFF (muted)"}
            </button>
            <div className="easy-meter" aria-label="Microphone level">
              <span style={{ width: `${Math.min(100, micLevel * 140)}%` }} />
            </div>
          </div>

          {error ? <p className="easy-error" role="alert">{error}</p> : null}

          <div className="easy-deck">
            <h3>Play a song</h3>
            {song ? (
              <div className="easy-playing">
                <Icon name="wave" size={20} />
                <span className="easy-song-text">
                  <strong>{song.title}</strong>
                  <span>{fmt(songPos.t)} / {songPos.d ? fmt(songPos.d) : "…"}</span>
                </span>
                <button type="button" className="easy-btn" onClick={stopSong}>
                  <Icon name="pause" size={18} /> Stop song
                </button>
              </div>
            ) : null}
            <div className="easy-deck-controls">
              <label>
                Music volume
                <input type="range" min={0} max={1} step={0.05} value={musicVol} onChange={(e) => setMusicVol(Number(e.target.value))} />
              </label>
              <label className="easy-check">
                <input type="checkbox" checked={duck} onChange={(e) => setDuck(e.target.checked)} />
                Lower the music while I talk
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
                    <li key={t.id}>
                      <button type="button" className="easy-icon-btn" onClick={() => playSong(t)} aria-label={`Play ${t.title}`}>
                        <Icon name="play" size={18} />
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
