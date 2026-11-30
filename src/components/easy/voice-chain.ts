/**
 * Radio-style microphone processing, all in the browser:
 *
 *   mic → mic volume → low-cut 90 Hz → voice presence +2 dB @ 3 kHz
 *       → VOICE GATE → compressor → make-up gain → limiter → out
 *
 * The voice gate is what removes clicks and room/computer noise. It stays
 * closed (silent) until sound fills most of a 60 ms window: speech does, a
 * mouse click, key tap or desk knock does not. A 45 ms look-ahead delay means
 * the first syllable is never cut off. It stays open 350 ms after you stop so
 * words are not chopped.
 */

export type NoiseFilter = "off" | "normal" | "strong";

const THRESHOLD_DB: Record<NoiseFilter, number> = { off: -100, normal: -48, strong: -38 };

const GATE_WORKLET = `
class VoiceGate extends AudioWorkletProcessor {
  constructor() {
    super();
    this.thr = Math.pow(10, -48 / 20);
    this.enabled = true;
    this.look = Math.max(1, Math.round(sampleRate * 0.045));   // look-ahead delay
    this.win = Math.round(sampleRate * 0.06);                   // 60 ms activity window
    this.need = Math.round(this.win * 0.65);                    // ≈ 39 ms of sound in it
    this.ring = new Uint8Array(this.win); this.ri = 0; this.count = 0;
    this.holdLen = Math.round(sampleRate * 0.35);
    this.rel = Math.exp(-1 / (sampleRate * 0.003));
    this.gA = 1 - Math.exp(-1 / (sampleRate * 0.002));
    this.gR = 1 - Math.exp(-1 / (sampleRate * 0.12));
    this.env = 0; this.hold = 0; this.g = 0;
    this.buf = new Float32Array(this.look); this.pos = 0;
    this.tick = 0; this.lastOpen = false;
    this.port.onmessage = (e) => {
      const d = e.data || {};
      if (typeof d.thresholdDb === "number") this.thr = Math.pow(10, d.thresholdDb / 20);
      if (typeof d.enabled === "boolean") this.enabled = d.enabled;
    };
  }
  process(inputs, outputs) {
    const out = outputs[0] && outputs[0][0];
    if (!out) return true;
    const inp = inputs[0] && inputs[0][0];
    const n = out.length;
    for (let i = 0; i < n; i++) {
      const x = inp ? inp[i] : 0;
      const a = x < 0 ? -x : x;
      this.env = a > this.env ? a : this.env * this.rel;
      const above = this.env > this.thr ? 1 : 0;
      this.count += above - this.ring[this.ri];
      this.ring[this.ri] = above;
      this.ri = this.ri + 1 === this.win ? 0 : this.ri + 1;
      // open on sustained sound (speech); once open, any sound keeps it open
      if (this.count >= this.need || (this.hold > 0 && above)) this.hold = this.holdLen;
      let target = 0;
      if (!this.enabled) target = 1;
      else if (this.hold > 0) { target = 1; this.hold--; }
      this.g += (target - this.g) * (target > this.g ? this.gA : this.gR);
      const delayed = this.buf[this.pos];
      this.buf[this.pos] = x;
      this.pos = this.pos + 1 === this.look ? 0 : this.pos + 1;
      out[i] = delayed * this.g;
    }
    for (let c = 1; c < outputs[0].length; c++) outputs[0][c].set(out);
    if (++this.tick % 16 === 0) {
      const open = this.g > 0.5;
      if (open !== this.lastOpen) { this.lastOpen = open; this.port.postMessage({ open }); }
    }
    return true;
  }
}
registerProcessor("voice-gate", VoiceGate);
`;

export type VoiceChain = {
  output: AudioNode;
  /** raw mic level (before the gate), for the meter */
  analyser: AnalyserNode;
  /** false if this browser cannot run the voice gate (rare) */
  hasGate: boolean;
  setFilter(f: NoiseFilter): void;
  setInputGain(g: number): void;
  onGate(cb: (open: boolean) => void): void;
};

export async function createVoiceChain(ctx: AudioContext, source: AudioNode): Promise<VoiceChain> {
  const inputGain = ctx.createGain();
  inputGain.gain.value = 1;

  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;

  const lowCut = ctx.createBiquadFilter();
  lowCut.type = "highpass";
  lowCut.frequency.value = 90;
  lowCut.Q.value = 0.7;

  const presence = ctx.createBiquadFilter();
  presence.type = "peaking";
  presence.frequency.value = 3000;
  presence.Q.value = 1;
  presence.gain.value = 2;

  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -24;
  comp.knee.value = 8;
  comp.ratio.value = 4;
  comp.attack.value = 0.003;
  comp.release.value = 0.2;

  const makeup = ctx.createGain();
  makeup.gain.value = 2; // ≈ +6 dB after compression

  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -1.5;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.001;
  limiter.release.value = 0.06;

  source.connect(inputGain);
  inputGain.connect(analyser);
  inputGain.connect(lowCut).connect(presence);

  let gate: AudioWorkletNode | null = null;
  let gateCb: ((open: boolean) => void) | null = null;
  try {
    const url = URL.createObjectURL(new Blob([GATE_WORKLET], { type: "application/javascript" }));
    await ctx.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    gate = new AudioWorkletNode(ctx, "voice-gate", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    gate.port.onmessage = (e) => gateCb?.(Boolean(e.data?.open));
    presence.connect(gate).connect(comp);
  } catch {
    presence.connect(comp); // no gate on this browser: still filtered + compressed
  }
  comp.connect(makeup).connect(limiter);

  return {
    output: limiter,
    analyser,
    hasGate: Boolean(gate),
    setFilter(f) {
      gate?.port.postMessage({ enabled: f !== "off", thresholdDb: THRESHOLD_DB[f] });
    },
    setInputGain(g) {
      inputGain.gain.setTargetAtTime(g, ctx.currentTime, 0.05);
    },
    onGate(cb) {
      gateCb = cb;
    },
  };
}
