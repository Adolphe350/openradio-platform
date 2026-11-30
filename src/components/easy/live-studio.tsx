"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@/components/icons";
import { SongUploader } from "@/components/easy/song-uploader";
import { createVoiceChain, type NoiseFilter, type VoiceChain } from "@/components/easy/voice-chain";
import { AdsPanel, type StudioAd } from "@/components/easy/spots-panel";

type Track = { id: string; title: string; artist: string | null };

type Phase = "idle" | "starting" | "live";
type MicMode = "toggle" | "hold";

type Deck = {
  el: HTMLAudioElement;
  gain: GainNode;
  token: number; // bumps whenever the deck gets a new job; stale timers/handlers check it
  track: Track | null;
  autoFired: boolean;
};

function pickMime(): string {
  const options = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
  if (typeof MediaRecorder === "undefined") return "";
  return options.find((m) => MediaRecorder.isTypeSupported(m)) ?? "";
}

function fmt(sec: number) {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return `${h > 0 ? `${h}:` : ""}${String(m).padStart(h > 0 ? 2 : 1, "0")}:${String(s).padStart(2, "0")}`;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type HearMode = "studio" | "listener" | "mute";
const HEAR: { v: HearMode; label: string; help: string }[] = [
  { v: "studio", label: "Studio", help: "You hear the music and ads right away, as you play them. Only your speakers change; the radio does not." },
  { v: "listener", label: "Like a listener", help: "You hear your real radio, exactly what listeners hear (about 10 seconds late). Use headphones, or your microphone picks it up." },
  { v: "mute", label: "Nothing", help: "Your speakers are silent. Listeners still hear everything as normal." },
];
const FX_LEVEL = 0.45; // music level while a jingle / sound effect plays on top
const TALK_LEVEL = 0.2; // music level while the mic is on (when "lower music" is ticked)
const FADES = [
  { v: 0, label: "Cut" },
  { v: 3, label: "3 s" },
  { v: 5, label: "5 s" },
  { v: 8, label: "8 s" },
];

/**
 * Browser "Go live" studio.
 *
 * Mic (cleaned up by the voice chain) + two music players (for crossfades) +
 * an ads player are mixed with Web Audio and recorded as WebM/Opus. Every
 * half second, everything recorded so far is sent in ONE request, so a slow
 * connection catches up instead of falling further behind.
 */
export function LiveStudio({
  stationId,
  stationName,
  tracks,
  initialAds,
  listenUrl,
}: {
  stationId: string;
  stationName: string;
  tracks: Track[];
  initialAds: StudioAd[];
  /** the public stream, for "hear it like a listener" */
  listenUrl: string;
}) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const [micMode, setMicMode] = useState<MicMode>("toggle");
  const [micOn, setMicOn] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [noiseFilter, setNoiseFilter] = useState<NoiseFilter>("normal");
  const [micVol, setMicVol] = useState(1);
  const [hasGate, setHasGate] = useState(true);
  const [elapsed, setElapsed] = useState(0);
  const [song, setSong] = useState<Track | null>(null);
  const [paused, setPaused] = useState(false);
  const [songPos, setSongPos] = useState({ t: 0, d: 0 });
  const [musicVol, setMusicVol] = useState(0.85);
  const [duck, setDuck] = useState(true);
  const [auto, setAuto] = useState(true);
  const [shuffle, setShuffle] = useState(false);
  const [fade, setFade] = useState(5);
  const [filter, setFilter] = useState("");
  const [recording, setRecording] = useState<{ startedAt: number } | null>(null);
  const [recElapsed, setRecElapsed] = useState(0);
  const [recBusy, setRecBusy] = useState(false);
  const [recNote, setRecNote] = useState("");
  const [slowNet, setSlowNet] = useState(false);
  const [showUpload, setShowUpload] = useState(false);
  const [adPlaying, setAdPlaying] = useState<string | null>(null);
  const [fxPlaying, setFxPlaying] = useState<string | null>(null);
  const [extLabel, setExtLabel] = useState<string | null>(null);
  const [extHelp, setExtHelp] = useState(false);
  // What YOU hear on your computer. Never changes what goes on air.
  const [hear, setHear] = useState<HearMode>("studio");
  const [monVol, setMonVol] = useState(0.8);
  const [hearVoice, setHearVoice] = useState(false);

  const ctxRef = useRef<AudioContext | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const voiceRef = useRef<VoiceChain | null>(null);
  const micOutRef = useRef<GainNode | null>(null);
  const musicBusRef = useRef<GainNode | null>(null);
  const extBusRef = useRef<GainNode | null>(null);
  const extStreamRef = useRef<MediaStream | null>(null);
  const monitorRef = useRef<GainNode | null>(null);
  const voiceMonRef = useRef<GainNode | null>(null);
  const listenElRef = useRef<HTMLAudioElement | null>(null);
  const decksRef = useRef<Deck[]>([]);
  const activeRef = useRef(0);
  const adElRef = useRef<HTMLAudioElement | null>(null);
  const adSeqRef = useRef(0);
  const fxElRef = useRef<HTMLAudioElement | null>(null);
  const fxSeqRef = useRef(0);
  const adResumeRef = useRef(false);
  const previewRef = useRef<HTMLAudioElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const meterTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const queueRef = useRef<Blob[]>([]);
  const mimeRef = useRef("");
  const seqRef = useRef(0);
  const tokenRef = useRef("");
  const sendingRef = useRef(false);
  const phaseRef = useRef<Phase>("idle");
  const startedAtRef = useRef(0);
  const failRef = useRef(0);
  const tracksRef = useRef(tracks);
  const state = useRef({ micOn: false, musicVol: 0.85, duck: true, auto: true, shuffle: false, fade: 5, ad: false, fx: false });

  phaseRef.current = phase;
  tracksRef.current = tracks;
  Object.assign(state.current, { micOn, musicVol, duck, auto, shuffle, fade, ad: adPlaying !== null, fx: fxPlaying !== null });

  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    const list = f ? tracks.filter((t) => `${t.title} ${t.artist ?? ""}`.toLowerCase().includes(f)) : tracks;
    return list.slice(0, 100);
  }, [filter, tracks]);

  // ── levels: mic on/off is a hard switch; music dips while you talk and is
  //    silent while an ad plays
  const applyLevels = useCallback(() => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    const s = state.current;
    const now = ctx.currentTime;
    const mic = micOutRef.current?.gain;
    if (mic) {
      mic.cancelScheduledValues(now);
      mic.setValueAtTime(mic.value, now);
      mic.linearRampToValueAtTime(s.micOn ? 1 : 0, now + 0.04);
    }
    const bus = musicBusRef.current?.gain;
    if (bus) {
      const target = s.ad ? 0 : s.musicVol * Math.min(s.duck && s.micOn ? TALK_LEVEL : 1, s.fx ? FX_LEVEL : 1);
      bus.cancelScheduledValues(now);
      bus.setValueAtTime(bus.value, now);
      bus.linearRampToValueAtTime(target, now + (s.ad ? 0.6 : 0.35));
    }
    const ext = extBusRef.current?.gain;
    if (ext) {
      const target = s.ad ? 0 : s.musicVol * Math.min(s.duck && s.micOn ? TALK_LEVEL : 1, s.fx ? FX_LEVEL : 1);
      ext.cancelScheduledValues(now);
      ext.setValueAtTime(ext.value, now);
      ext.linearRampToValueAtTime(target, now + (s.ad ? 0.6 : 0.35));
    }
  }, []);

  useEffect(() => {
    applyLevels();
  }, [micOn, musicVol, duck, adPlaying, fxPlaying, applyLevels]);

  useEffect(() => {
    voiceRef.current?.setFilter(noiseFilter);
  }, [noiseFilter]);

  // What you hear (your speakers only — the radio is not affected)
  useEffect(() => {
    const ctx = ctxRef.current;
    if (!ctx || phase !== "live") return;
    const now = ctx.currentTime;
    monitorRef.current?.gain.setTargetAtTime(hear === "studio" ? monVol : 0, now, 0.05);
    voiceMonRef.current?.gain.setTargetAtTime(hearVoice ? 1 : 0, now, 0.05);
    if (hear === "listener") {
      if (!listenElRef.current) {
        const a = new Audio(`${listenUrl}?t=${Date.now()}`);
        listenElRef.current = a;
        a.play().catch(() => setError("Could not play your radio stream. Press the button again."));
      }
      listenElRef.current.volume = monVol;
    } else if (listenElRef.current) {
      listenElRef.current.pause();
      listenElRef.current.src = "";
      listenElRef.current = null;
    }
  }, [hear, monVol, hearVoice, phase, listenUrl]);

  useEffect(() => {
    voiceRef.current?.setInputGain(micVol);
  }, [micVol]);

  // Tab title shows LIVE so it is obvious even in another tab
  useEffect(() => {
    if (phase !== "live") return;
    const before = document.title;
    document.title = `● LIVE – ${stationName}`;
    return () => {
      document.title = before;
    };
  }, [phase, stationName]);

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

  useEffect(() => {
    if (phase !== "live") return;
    const t = setInterval(() => setElapsed((Date.now() - startedAtRef.current) / 1000), 500);
    return () => clearInterval(t);
  }, [phase]);

  useEffect(() => {
    if (!recording) return;
    setRecElapsed(0);
    const t = setInterval(() => setRecElapsed((Date.now() - recording.startedAt) / 1000), 500);
    return () => clearInterval(t);
  }, [recording]);

  function cleanup() {
    try {
      if (recorderRef.current && recorderRef.current.state !== "inactive") recorderRef.current.stop();
    } catch {
      /* ignore */
    }
    if (meterTimerRef.current) clearInterval(meterTimerRef.current);
    micStreamRef.current?.getTracks().forEach((t) => t.stop());
    listenElRef.current?.pause();
    listenElRef.current = null;
    monitorRef.current = null;
    voiceMonRef.current = null;
    extStreamRef.current?.getTracks().forEach((t) => t.stop());
    extStreamRef.current = null;
    extBusRef.current = null;
    setExtLabel(null);
    for (const d of decksRef.current) {
      d.token++;
      d.el.pause();
    }
    adElRef.current?.pause();
    fxElRef.current?.pause();
    fxElRef.current = null;
    ctxRef.current?.close().catch(() => {});
    recorderRef.current = null;
    micStreamRef.current = null;
    ctxRef.current = null;
    voiceRef.current = null;
    decksRef.current = [];
    adElRef.current = null;
    meterTimerRef.current = null;
    queueRef.current = [];
  }

  // ── sending audio: everything recorded so far goes in one request ────────
  async function pump() {
    if (sendingRef.current) return;
    sendingRef.current = true;
    try {
      while (queueRef.current.length > 0 && phaseRef.current === "live") {
        const parts = queueRef.current.splice(0, queueRef.current.length);
        const body = new Blob(parts, { type: mimeRef.current });
        const seq = ++seqRef.current;
        let ok = false;
        const t0 = performance.now();
        for (let attempt = 0; attempt < 5 && !ok && phaseRef.current === "live"; attempt++) {
          try {
            const res = await fetch(`/api/stations/${stationId}/live/chunk`, {
              method: "POST",
              body,
              headers: { "x-chunk-seq": String(seq), "x-live-session": tokenRef.current },
            });
            if (res.status === 409 || res.status === 401) {
              const why = await res.json().catch(() => ({}));
              stopShow(
                why.reason === "other"
                  ? "You went live from another tab or device, so this tab stopped. Use only one Go live page at a time (to listen, use \"What you hear: Like a listener\")."
                  : "Your live show stopped because the connection dropped. Press Go live to start again.",
                why.reason === "other",
              );
              return;
            }
            ok = res.ok;
            if (!ok) await sleep(300);
          } catch {
            await sleep(500);
          }
        }
        setSlowNet(!ok || performance.now() - t0 > 2500 || queueRef.current.length > 4);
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

  function songLabel(t: Track) {
    return t.artist && t.artist !== "Unknown Artist" ? `${t.title} – ${t.artist}` : t.title;
  }

  // ── music: two players, so a new song fades in while the old fades out ──
  function currentDeck(): Deck | undefined {
    return decksRef.current[activeRef.current];
  }

  async function playSong(t: Track) {
    const ctx = ctxRef.current;
    const decks = decksRef.current;
    if (!ctx || decks.length < 2) return;
    setError("");
    if (adElRef.current && !adElRef.current.paused) stopAd(false);

    const cur = decks[activeRef.current];
    const nextIdx = 1 - activeRef.current;
    const nxt = decks[nextIdx];
    const fadeSec = state.current.fade;
    const crossfade = fadeSec > 0 && cur.track !== null && !cur.el.paused;

    const myToken = ++nxt.token;
    nxt.track = t;
    nxt.autoFired = false;
    nxt.el.src = `/api/audio/${t.id}`;
    nxt.gain.gain.cancelScheduledValues(ctx.currentTime);
    nxt.gain.gain.setValueAtTime(crossfade ? 0 : 1, ctx.currentTime);
    await ctx.resume().catch(() => {});
    try {
      await nxt.el.play();
    } catch {
      if (myToken !== nxt.token) return;
      nxt.track = null;
      failRef.current++;
      const skip = state.current.auto && failRef.current < 6;
      setError(`"${t.title}" could not be played${skip ? ", playing the next song" : ""}.`);
      if (skip) void playNext(t.id);
      return;
    }
    if (myToken !== nxt.token) return;
    failRef.current = 0;

    const now = ctx.currentTime;
    const outToken = ++cur.token; // the old song can no longer trigger "next"
    if (crossfade) {
      nxt.gain.gain.setValueAtTime(0, now);
      nxt.gain.gain.linearRampToValueAtTime(1, now + fadeSec);
      cur.gain.gain.cancelScheduledValues(now);
      cur.gain.gain.setValueAtTime(cur.gain.gain.value, now);
      cur.gain.gain.linearRampToValueAtTime(0, now + fadeSec);
      setTimeout(() => {
        if (cur.token === outToken) {
          cur.el.pause();
          cur.track = null;
        }
      }, fadeSec * 1000 + 250);
    } else {
      cur.el.pause();
      cur.track = null;
      nxt.gain.gain.setValueAtTime(1, now);
    }
    activeRef.current = nextIdx;
    setSong(t);
    setPaused(false);
    setSongPos({ t: 0, d: Number.isFinite(nxt.el.duration) ? nxt.el.duration : 0 });
    tellServerSong(songLabel(t));
  }

  function playNext(afterId?: string) {
    const list = tracksRef.current;
    if (list.length === 0) return;
    const currentId = afterId ?? currentDeck()?.track?.id ?? "";
    let next: Track;
    if (state.current.shuffle) {
      next = list[Math.floor(Math.random() * list.length)];
      if (list.length > 1 && next.id === currentId) next = list[(list.indexOf(next) + 1) % list.length];
    } else {
      const i = list.findIndex((x) => x.id === currentId);
      next = list[(i + 1) % list.length];
    }
    return playSong(next);
  }

  function togglePause() {
    const d = currentDeck();
    if (!d?.track) return;
    if (d.el.paused) {
      d.el.play().then(() => setPaused(false)).catch(() => {});
    } else {
      d.el.pause();
      setPaused(true);
    }
  }

  function stopMusic() {
    const ctx = ctxRef.current;
    const d = currentDeck();
    if (!ctx || !d) return;
    const tok = ++d.token;
    const now = ctx.currentTime;
    d.gain.gain.cancelScheduledValues(now);
    d.gain.gain.setValueAtTime(d.gain.gain.value, now);
    d.gain.gain.linearRampToValueAtTime(0, now + 1.2);
    setTimeout(() => {
      if (d.token === tok) {
        d.el.pause();
        d.track = null;
      }
    }, 1300);
    setSong(null);
    setPaused(false);
    tellServerSong("");
  }

  // ── ads ──────────────────────────────────────────────────────────────────
  async function playAd(ad: StudioAd) {
    const url = `/api/stations/${stationId}/spots/${ad.id}`;
    setError("");
    if (phaseRef.current !== "live") {
      // not live: a preview on your own speakers only
      previewRef.current?.pause();
      const a = new Audio(url);
      previewRef.current = a;
      a.onended = () => setAdPlaying(null);
      a.play().then(() => setAdPlaying(ad.id)).catch(() => setError("This ad could not be played."));
      return;
    }

    const el = adElRef.current;
    if (!el) return;
    const seq = ++adSeqRef.current;
    const d = currentDeck();
    // music fades out, pauses, and continues when the ad ends
    if (!adPlaying) adResumeRef.current = Boolean(d?.track && !d.el.paused);
    setAdPlaying(ad.id);
    state.current.ad = true;
    applyLevels();
    setTimeout(() => {
      if (adSeqRef.current === seq && d && adResumeRef.current) d.el.pause();
    }, 650);
    el.src = url;
    el.onended = () => {
      if (adSeqRef.current === seq) stopAd(true);
    };
    try {
      await ctxRef.current?.resume();
      await el.play();
      tellServerSong(`Ad: ${ad.title}`);
    } catch {
      if (adSeqRef.current === seq) {
        setError("This ad could not be played.");
        stopAd(true);
      }
    }
  }

  // ── sound pad: jingles / effects play instantly on top of the music ──────
  async function playFx(ad: StudioAd) {
    const url = `/api/stations/${stationId}/spots/${ad.id}`;
    setError("");
    if (phaseRef.current !== "live") {
      previewRef.current?.pause();
      const a = new Audio(url);
      previewRef.current = a;
      a.onended = () => setFxPlaying(null);
      a.play().then(() => setFxPlaying(ad.id)).catch(() => setError("This sound could not be played."));
      return;
    }
    const el = fxElRef.current;
    if (!el) return;
    const seq = ++fxSeqRef.current;
    el.src = url;
    el.onended = () => {
      if (fxSeqRef.current === seq) stopFx();
    };
    setFxPlaying(ad.id);
    try {
      await ctxRef.current?.resume();
      await el.play();
    } catch {
      if (fxSeqRef.current === seq) {
        setError("This sound could not be played.");
        stopFx();
      }
    }
  }

  function stopFx() {
    fxSeqRef.current++;
    fxElRef.current?.pause();
    if (phaseRef.current !== "live") previewRef.current?.pause();
    setFxPlaying(null);
  }

  function stopAd(resumeMusic: boolean) {
    adSeqRef.current++;
    adElRef.current?.pause();
    previewRef.current?.pause();
    setAdPlaying(null);
    state.current.ad = false;
    const d = currentDeck();
    if (resumeMusic && adResumeRef.current && d?.track) {
      d.el.play().catch(() => {});
      tellServerSong(songLabel(d.track));
    }
    adResumeRef.current = false;
    applyLevels();
  }

  // ── go live / end ────────────────────────────────────────────────────────
  async function goLive() {
    setError("");
    const mime = pickMime();
    if (!mime || !navigator.mediaDevices?.getUserMedia) {
      setError("This browser cannot go live. Please use Chrome, Edge or Firefox on a computer or Android phone.");
      return;
    }
    previewRef.current?.pause();
    setAdPlaying(null);

    // Create + resume the audio engine NOW, inside the click (browsers keep
    // one created later, after the microphone prompt, paused = silent).
    const ctx = new AudioContext({ latencyHint: "interactive" });
    ctxRef.current = ctx;
    void ctx.resume();

    setPhase("starting");
    try {
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          // Auto-gain pushes background noise UP whenever you are quiet; the
          // compressor in the voice chain keeps your level steady instead.
          autoGainControl: false,
          channelCount: 1,
          // Chrome's voice isolation, where the device supports it
          ...({ voiceIsolation: true } as Record<string, boolean>),
        },
      });
      micStreamRef.current = mic;
      await ctx.resume();

      const mix = ctx.createMediaStreamDestination();

      // Mic: cleaned-up voice → on/off switch → mix (never to your speakers: no echo)
      const voice = await createVoiceChain(ctx, ctx.createMediaStreamSource(mic));
      voice.setFilter(noiseFilter);
      voice.setInputGain(micVol);
      voice.onGate(setVoiceOpen);
      voiceRef.current = voice;
      setHasGate(voice.hasGate);
      const micOut = ctx.createGain();
      micOut.gain.value = 0;
      micOutRef.current = micOut;
      voice.output.connect(micOut).connect(mix);

      // Music bus (volume, dip while talking, silent during ads) → mix + your speakers
      const bus = ctx.createGain();
      bus.gain.value = state.current.musicVol;
      musicBusRef.current = bus;
      bus.connect(mix);
      // What you hear: one "monitor" knob between the studio and your speakers
      const monitor = ctx.createGain();
      monitor.gain.value = 0.8;
      monitor.connect(ctx.destination);
      monitorRef.current = monitor;
      bus.connect(monitor);

      const decks: Deck[] = [0, 1].map((i) => {
        const el = new Audio();
        el.preload = "auto";
        const gain = ctx.createGain();
        gain.gain.value = 0;
        ctx.createMediaElementSource(el).connect(gain).connect(bus);
        const deck: Deck = { el, gain, token: 0, track: null, autoFired: false };
        el.ontimeupdate = () => {
          if (activeRef.current !== i || !deck.track) return;
          const d = el.duration;
          setSongPos({ t: el.currentTime, d: Number.isFinite(d) ? d : 0 });
          // start the next song early so the two overlap (crossfade)
          const lead = Math.max(state.current.fade, 0.3);
          if (state.current.auto && !deck.autoFired && Number.isFinite(d) && d > lead + 2 && d - el.currentTime <= lead) {
            deck.autoFired = true;
            void playNext();
          }
        };
        el.onended = () => {
          if (activeRef.current !== i || !deck.track || deck.autoFired) return;
          deck.autoFired = true;
          if (state.current.auto) void playNext();
          else {
            deck.track = null;
            setSong(null);
            tellServerSong("");
          }
        };
        return deck;
      });
      decksRef.current = decks;
      activeRef.current = 0;

      // Music from another tab / app goes only into the mix (you already hear it
      // on your computer), with the same dip while you talk.
      const extBus = ctx.createGain();
      extBus.gain.value = state.current.musicVol;
      extBus.connect(mix);
      extBusRef.current = extBus;

      // Ads player: straight to the mix + your speakers (not affected by the dip)
      const adEl = new Audio();
      adEl.preload = "auto";
      const adGain = ctx.createGain();
      ctx.createMediaElementSource(adEl).connect(adGain);
      adGain.connect(mix);
      adGain.connect(monitorRef.current!);
      // optional: hear your own (on-air) voice — headphones only, or it echoes
      const voiceMon = ctx.createGain();
      voiceMon.gain.value = 0;
      micOut.connect(voiceMon).connect(monitorRef.current!);
      voiceMonRef.current = voiceMon;
      adElRef.current = adEl;

      // Sound pad (jingles / effects): on top of the music, which dips a little
      const fxEl = new Audio();
      fxEl.preload = "auto";
      const fxGain = ctx.createGain();
      ctx.createMediaElementSource(fxEl).connect(fxGain);
      fxGain.connect(mix);
      fxGain.connect(monitorRef.current!);
      fxElRef.current = fxEl;

      // Mic level meter (a timer keeps working in a background tab)
      const buf = new Uint8Array(voice.analyser.fftSize);
      meterTimerRef.current = setInterval(() => {
        voice.analyser.getByteTimeDomainData(buf);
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
      tokenRef.current = String(data.token ?? "");

      const rec = new MediaRecorder(mix.stream, { mimeType: mime, audioBitsPerSecond: 128000 });
      recorderRef.current = rec;
      mimeRef.current = mime;
      seqRef.current = 0;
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
      setSlowNet(false);
      rec.start(500);
      // The show starts with music playing and the mic OFF: click the mic when
      // you want to talk.
      setMicOn(false);
      const list = tracksRef.current;
      if (list.length > 0) void playSong(list[Math.floor(Math.random() * list.length)]);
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

  function stopShow(message?: string, takenOver = false) {
    phaseRef.current = "idle";
    const wasRecording = recording !== null;
    setRecording(null);
    setRecNote(wasRecording ? "Your recording is saved under Recorded shows below." : "");
    // send what is still waiting, then hang up
    const rest = queueRef.current.splice(0);
    const finish = () =>
      (takenOver
        ? Promise.resolve(null)
        : fetch(`/api/stations/${stationId}/live`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "stop" }),
          }).catch(() => null)
      ).then(() => {
          // the recorded show appears in the list below once it is saved
          if (wasRecording) setTimeout(() => window.dispatchEvent(new Event("openradio:recordings")), 6000);
        });
    if (rest.length && !message) {
      fetch(`/api/stations/${stationId}/live/chunk`, {
        method: "POST",
        body: new Blob(rest, { type: mimeRef.current }),
        headers: { "x-chunk-seq": String(++seqRef.current), "x-live-session": tokenRef.current },
      })
        .catch(() => null)
        .finally(() => void finish());
    } else {
      void finish();
    }
    cleanup();
    setSong(null);
    setMicOn(false);
    setMicLevel(0);
    setVoiceOpen(false);
    setAdPlaying(null);
    setPhase("idle");
    if (message) setError(message);
  }

  // ── Music from another tab or app (VLC, YouTube, Spotify…) ────────────────
  async function shareOtherAudio() {
    const ctx = ctxRef.current;
    const bus = extBusRef.current;
    if (!ctx || !bus) return;
    setError("");
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setError("This browser cannot share audio from other tabs or apps. Please use Chrome or Edge on a computer.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true, // browsers only offer audio sharing together with a screen/tab
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          // don't capture this studio's own sound (would double the songs)
          ...({ restrictOwnAudio: true, suppressLocalAudioPlayback: false } as Record<string, boolean>),
        },
        ...({ systemAudio: "include", selfBrowserSurface: "exclude", surfaceSwitching: "include" } as Record<string, string>),
      });
      const audio = stream.getAudioTracks();
      stream.getVideoTracks().forEach((t) => t.stop()); // we only need the sound
      if (audio.length === 0) {
        setExtHelp(true);
        setError('No sound was shared. Try again and tick "Share tab audio" (for a browser tab) or "Share system audio" (for VLC or another app).');
        return;
      }
      extStreamRef.current?.getTracks().forEach((t) => t.stop());
      extStreamRef.current = new MediaStream(audio);
      ctx.createMediaStreamSource(extStreamRef.current).connect(bus);
      setExtLabel(audio[0].label || "Other tab or app");
      audio[0].onended = () => stopOtherAudio();
      await ctx.resume();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!/denied|NotAllowed|AbortError|cancel/i.test(msg)) setError(msg);
    }
  }

  function stopOtherAudio() {
    extStreamRef.current?.getTracks().forEach((t) => t.stop());
    extStreamRef.current = null;
    setExtLabel(null);
  }

  // ── Record button: records what listeners hear, only when pressed ───────
  async function toggleRecording() {
    setRecBusy(true);
    setRecNote("");
    try {
      const res = await fetch(`/api/stations/${stationId}/live`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "record", on: !recording }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not change recording");
      if (data.recording) {
        setRecording({ startedAt: Date.now() });
      } else {
        setRecording(null);
        setRecNote("Recording saved. It appears under Recorded shows in a few seconds.");
        setTimeout(() => window.dispatchEvent(new Event("openradio:recordings")), 8000);
      }
    } catch (e) {
      setRecNote(e instanceof Error ? e.message : "Could not change recording");
    } finally {
      setRecBusy(false);
    }
  }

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

  const adsPanel = (
    <>
      <AdsPanel stationId={stationId} kind="jingle" initialAds={initialAds} live={live} playing={fxPlaying} onPlay={playFx} onStop={stopFx} />
      <AdsPanel stationId={stationId} kind="ad" initialAds={initialAds} live={live} playing={adPlaying} onPlay={playAd} onStop={() => stopAd(true)} />
    </>
  );

  if (!live) {
    return (
      <div className="easy-console is-setup">
        <section className="easy-card easy-live-start">
          <h2>Go live on {stationName}</h2>
          <div className="easy-setup-grid">
            <div>
              <h3 className="easy-sub">1. How should your microphone work?</h3>
              <MicModePicker value={micMode} onChange={setMicMode} />
              <p className="easy-hint">You can change this during the show.</p>
            </div>
            <div>
              <h3 className="easy-sub">2. Good to know</h3>
              <ul className="easy-bullets">
                <li>When you press <strong>Go live</strong>, music starts playing straight away and your mic is <strong>off</strong> (green). Click the mic when you want to talk: it turns <strong>red</strong> while you are on air.</li>
                <li>Use headphones if you can, so music does not echo into your microphone.</li>
                <li>
                  While you are live, your radio plays <strong>only you and the songs and ads you pick here</strong>. When you end the
                  show it goes back to its non-stop music.
                </li>
                <li>
                  Want to keep the show? Press <strong>Record</strong> during the show, and press it again to stop. Nothing is
                  recorded unless you press it.
                </li>
              </ul>
            </div>
          </div>
          {recNote ? <p className="easy-success" role="status">{recNote}</p> : null}
          {error ? <p className="easy-error" role="alert">{error}</p> : null}
          <button type="button" className="easy-btn easy-btn-live easy-btn-xl" onClick={goLive} disabled={phase !== "idle"}>
            <Icon name="mic" size={26} />
            {phase === "starting" ? "Connecting… (up to 15 seconds)" : "Go live"}
          </button>
        </section>
        <div className="easy-col-side">{adsPanel}</div>
      </div>
    );
  }

  return (
    <div className="easy-console is-live">
      <header className="easy-live-banner" aria-live="polite">
        <span className="easy-onair-big">
          <span className="easy-lamp is-on" aria-hidden="true" /> YOU ARE LIVE
        </span>
        <span className="easy-clock">{fmt(elapsed)}</span>
        <span className="easy-banner-now">
          {adPlaying ? "Ad playing" : song ? `♪ ${song.title}` : "No music playing"} · Mic {micOn ? "ON" : "off"}
        </span>
        <button
          type="button"
          className={`easy-btn easy-rec-btn${recording ? " is-on" : ""}`}
          onClick={toggleRecording}
          disabled={recBusy}
          aria-pressed={Boolean(recording)}
        >
          <span className="easy-rec-dot" aria-hidden="true" />
          {recording ? `Recording ${fmt(recElapsed)} · Stop` : "Record"}
        </button>
        <button type="button" className="easy-btn easy-btn-danger" onClick={() => stopShow()}>
          <Icon name="x" size={18} /> End show
        </button>
      </header>
      {slowNet || recNote || error ? (
        <div className="easy-console-notes">
          {slowNet ? (
            <p className="easy-warn" role="status">
              Your internet is slow right now, so listeners may hear small gaps. Close other tabs or videos, or move closer to your Wi-Fi.
            </p>
          ) : null}
          {recNote ? <p className="easy-hint" role="status">{recNote}</p> : null}
          {error ? <p className="easy-error" role="alert">{error}</p> : null}
        </div>
      ) : null}

      <section className="easy-card easy-col-mic" aria-labelledby="mic-title">
        <h3 id="mic-title">Microphone</h3>
        <button type="button" className={`easy-btn easy-btn-xl easy-mic-btn ${micOn ? "is-on" : ""}`} aria-pressed={micOn} {...holdProps}>
          <Icon name={micOn ? "mic" : "mute"} size={30} />
          <span className="easy-mic-label">
            {micMode === "hold" ? (micOn ? "ON AIR – talking" : "Hold to talk") : micOn ? "ON AIR – mic is live" : "Mic off – click to talk"}
            <small>
              {micMode === "hold"
                ? micOn
                  ? "let go to stop"
                  : "or hold the Space bar"
                : micOn
                  ? "listeners hear you · click to turn the mic off"
                  : "listeners hear the music · click when you want to talk"}
            </small>
          </span>
        </button>
        <div className="easy-meter-row">
          <div className="easy-meter" aria-label="Microphone level">
            <span style={{ width: `${Math.min(100, micLevel * 160)}%` }} className={voiceOpen ? "is-voice" : ""} />
          </div>
          <span className={`easy-voice-tag ${voiceOpen && micOn ? "is-on" : ""}`}>{voiceOpen ? "Voice" : "Quiet"}</span>
        </div>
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
        <label className="easy-field-compact">
          <span>Clean-up of clicks &amp; background noise</span>
          <select value={noiseFilter} onChange={(e) => setNoiseFilter(e.target.value as NoiseFilter)}>
            <option value="normal">Normal (recommended)</option>
            <option value="strong">Strong (noisy room)</option>
            <option value="off">Off</option>
          </select>
        </label>
        <label className="easy-field-compact">
          <span>Mic volume</span>
          <input type="range" min={0.5} max={3} step={0.1} value={micVol} onChange={(e) => setMicVol(Number(e.target.value))} />
        </label>
        <div className="easy-hear">
          <h4>What you hear</h4>
          <div className="easy-chips" role="radiogroup" aria-label="What you hear">
            {HEAR.map((h) => (
              <button key={h.v} type="button" role="radio" aria-checked={hear === h.v} className={hear === h.v ? "is-on" : ""} onClick={() => setHear(h.v)}>
                {h.label}
              </button>
            ))}
          </div>
          <p className="easy-hint">{HEAR.find((h) => h.v === hear)?.help}</p>
          {hear !== "mute" ? (
            <label className="easy-field-compact">
              <span>My speakers / headphones volume</span>
              <input type="range" min={0} max={1} step={0.05} value={monVol} onChange={(e) => setMonVol(Number(e.target.value))} />
            </label>
          ) : null}
          {hear === "studio" ? (
            <label className="easy-check">
              <input type="checkbox" checked={hearVoice} onChange={(e) => setHearVoice(e.target.checked)} />
              Hear my own voice (headphones only)
            </label>
          ) : null}
        </div>
        {!hasGate ? <p className="easy-hint">This browser cannot run the click/noise filter. Chrome or Edge give the cleanest voice.</p> : null}
        <p className="easy-hint">Listeners hear you a few seconds later (usually 5–10 s). That is normal for online radio.</p>
      </section>

      <section className="easy-card easy-col-music" aria-labelledby="music-title">
        <div className="easy-spots-head">
          <h3 id="music-title">Music</h3>
          <button type="button" className="easy-btn" onClick={() => setShowUpload((v) => !v)} aria-expanded={showUpload}>
            <Icon name="upload" size={16} /> {showUpload ? "Hide upload" : "Add songs"}
          </button>
        </div>
        {showUpload ? <SongUploader stationId={stationId} /> : null}

        <div className={`easy-extbox${extLabel ? " is-on" : ""}`}>
          {extLabel ? (
            <>
              <Icon name="external" size={20} />
              <span className="easy-song-text">
                <strong>Playing from: {extLabel}</strong>
                <span>Control the music in that app or tab. It dips when you talk.</span>
              </span>
              <button type="button" className="easy-btn" onClick={stopOtherAudio}>
                <Icon name="x" size={16} /> Stop sharing
              </button>
            </>
          ) : (
            <>
              <Icon name="external" size={20} />
              <span className="easy-song-text">
                <strong>Music from VLC, YouTube or another app</strong>
                <span>Play it there and control it there; your listeners hear it here.</span>
              </span>
              <button type="button" className="easy-btn" onClick={shareOtherAudio}>
                Use another tab or app
              </button>
              <button type="button" className="easy-icon-btn" onClick={() => setExtHelp((v) => !v)} aria-label="How does this work?" aria-expanded={extHelp}>
                ?
              </button>
            </>
          )}
        </div>
        {extHelp && !extLabel ? (
          <ol className="easy-steps easy-ext-steps">
            <li>Press <strong>Use another tab or app</strong>. Your browser asks what to share.</li>
            <li>
              <strong>YouTube or another website:</strong> choose the <strong>Tab</strong>, pick it, and keep <strong>Share tab audio</strong> switched on.
            </li>
            <li>
              <strong>VLC, Spotify or any program:</strong> choose <strong>Entire screen</strong> and switch on <strong>Share system audio</strong> (Windows / ChromeOS, Chrome or Edge).
            </li>
            <li>Only the sound goes on air; your screen is not shown to anyone. Wear headphones so the music does not go into your microphone.</li>
          </ol>
        ) : null}

        <div className={`easy-nowbox${song ? " is-on" : ""}`}>
          {song ? (
            <>
              <Icon name="wave" size={22} />
              <span className="easy-song-text">
                <strong>{song.title}</strong>
                <span>
                  {song.artist && song.artist !== "Unknown Artist" ? `${song.artist} · ` : ""}
                  {fmt(songPos.t)} / {songPos.d ? fmt(songPos.d) : "…"}
                  {paused ? " · paused" : adPlaying ? " · paused for an ad" : ""}
                </span>
                <span className="easy-progress" aria-hidden="true">
                  <span style={{ width: `${songPos.d ? Math.min(100, (songPos.t / songPos.d) * 100) : 0}%` }} />
                </span>
              </span>
              <button type="button" className="easy-icon-btn" onClick={togglePause} aria-label={paused ? "Resume" : "Pause"}>
                <Icon name={paused ? "play" : "pause"} size={18} />
              </button>
              <button type="button" className="easy-btn" onClick={() => void playNext()}>
                <Icon name="arrow-right" size={18} /> Next
              </button>
              <button type="button" className="easy-icon-btn" onClick={stopMusic} aria-label="Stop music">
                <Icon name="x" size={16} />
              </button>
            </>
          ) : tracks.length > 0 ? (
            <button type="button" className="easy-btn easy-btn-primary" onClick={() => void (shuffle ? playNext() : playSong(tracks[0]))}>
              <Icon name="play" size={18} /> Start the music
            </button>
          ) : (
            <span className="easy-hint">No songs yet. Press &quot;Add songs&quot;.</span>
          )}
        </div>

        <div className="easy-deck-controls">
          <label className="easy-field-compact">
            <span>Music volume on air</span>
            <input type="range" min={0} max={1} step={0.05} value={musicVol} onChange={(e) => setMusicVol(Number(e.target.value))} />
          </label>
          <label className="easy-check">
            <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
            Auto: next song when one ends
          </label>
          <label className="easy-check">
            <input type="checkbox" checked={shuffle} onChange={(e) => setShuffle(e.target.checked)} />
            Shuffle
          </label>
          <div className="easy-inline">
            Change songs with
            <div className="easy-chips" role="radiogroup" aria-label="Fade between songs">
              {FADES.map((f) => (
                <button key={f.v} type="button" role="radio" aria-checked={fade === f.v} className={fade === f.v ? "is-on" : ""} onClick={() => setFade(f.v)}>
                  {f.v === 0 ? f.label : `${f.label} fade`}
                </button>
              ))}
            </div>
          </div>
        </div>

        {tracks.length > 0 ? (
          <>
            <input
              className="easy-filter"
              placeholder={`Find a song (${tracks.length} songs)`}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              aria-label="Find a song"
            />
            <ul className="easy-songs easy-songs-grid">
              {shown.map((t) => (
                <li key={t.id} className={song?.id === t.id ? "is-playing" : undefined}>
                  <button type="button" className="easy-song-pick" onClick={() => void playSong(t)} aria-label={`Play ${t.title}`}>
                    <Icon name={song?.id === t.id ? "wave" : "play"} size={16} />
                    <span className="easy-song-text">
                      <strong>{t.title}</strong>
                      {t.artist && t.artist !== "Unknown Artist" ? <span>{t.artist}</span> : null}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </section>

      <div className="easy-col-side">{adsPanel}</div>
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
