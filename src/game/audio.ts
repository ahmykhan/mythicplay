import type { WeaponId } from "./config";

interface Burst {
  dur: number;
  gain: number;
  freq: number;
  sweep?: number;
  type?: BiquadFilterType;
  q?: number;
  pan?: number;
  delay?: number;
}

interface EngineVoice {
  osc: OscillatorNode; // sawtooth fundamental
  osc2: OscillatorNode; // square fundamental (hollow body)
  sub: OscillatorNode; // sine sub-octave thump
  subGain: GainNode;
  mix: GainNode;
  filter: BiquadFilterNode; // main lowpass (RPM/load brightness)
  exhaustFilter: BiquadFilterNode; // bandpass for exhaust noise
  exhaust: GainNode;
  windFilter: BiquadFilterNode;
  wind: GainNode;
  crackle: GainNode;
  gain: GainNode; // voice master (caller volume)
  pan: StereoPannerNode;
  screechFilter: BiquadFilterNode;
  screechGain: GainNode;
  eng01: number; // smoothed in-gear RPM 0..1
  gear: number;
  prevLoad: number;
  crackleUntil: number;
  lastVol: number;
}

interface Tone {
  freq: number;
  to?: number;
  dur: number;
  gain: number;
  type?: OscillatorType;
  delay?: number;
  pan?: number;
}

/** Per-weapon layered-gunshot profiles; see AudioEngine.shot. */
export interface GunProfile {
  subFrom: number; subTo: number; subDur: number; subGain: number; subTriangle?: boolean;
  crackFreq: number; crackDur: number; crackGain: number;
  bodyFreq: number; bodyQ: number; bodyDur: number; bodyGain: number;
  boltFreq: number; boltDur: number;
  echo: number; drive: number;
}

export const GUN_PROFILES: Record<"ar" | "smg" | "sniper" | "shotgun" | "pistol" | "suppressed", GunProfile> = {
  ar:         { subFrom: 165, subTo: 38, subDur: 0.085, subGain: 0.72, crackFreq: 3200, crackDur: 0.022, crackGain: 0.85, bodyFreq: 850,  bodyQ: 0.9, bodyDur: 0.115, bodyGain: 0.68, boltFreq: 3600, boltDur: 0.024, echo: 0.24, drive: 2.8 },
  smg:        { subFrom: 190, subTo: 52, subDur: 0.055, subGain: 0.52, crackFreq: 3900, crackDur: 0.016, crackGain: 0.72, bodyFreq: 1350, bodyQ: 1.1, bodyDur: 0.072, bodyGain: 0.56, boltFreq: 4400, boltDur: 0.018, echo: 0.16, drive: 2.3 },
  sniper:     { subFrom: 130, subTo: 26, subDur: 0.165, subGain: 0.95, subTriangle: true, crackFreq: 2600, crackDur: 0.036, crackGain: 1.0, bodyFreq: 540, bodyQ: 0.7, bodyDur: 0.220, bodyGain: 0.88, boltFreq: 2900, boltDur: 0.055, echo: 0.42, drive: 3.6 },
  shotgun:    { subFrom: 145, subTo: 30, subDur: 0.140, subGain: 0.92, crackFreq: 2100, crackDur: 0.032, crackGain: 0.88, bodyFreq: 620,  bodyQ: 0.6, bodyDur: 0.175, bodyGain: 0.85, boltFreq: 2400, boltDur: 0.220, echo: 0.34, drive: 3.4 },
  pistol:     { subFrom: 210, subTo: 60, subDur: 0.052, subGain: 0.48, crackFreq: 3500, crackDur: 0.016, crackGain: 0.74, bodyFreq: 1150, bodyQ: 1.2, bodyDur: 0.068, bodyGain: 0.52, boltFreq: 4100, boltDur: 0.020, echo: 0.18, drive: 2.1 },
  suppressed: { subFrom: 150, subTo: 48, subDur: 0.048, subGain: 0.40, crackFreq: 4600, crackDur: 0.012, crackGain: 0.32, bodyFreq: 1850, bodyQ: 1.8, bodyDur: 0.045, bodyGain: 0.26, boltFreq: 4800, boltDur: 0.016, echo: 0.04, drive: 1.4 },
};

/** Every sound is synthesised with WebAudio — no audio files needed. */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private enabled = true;
  private engOwn: EngineVoice | null = null;
  private engFar: EngineVoice | null = null;
  private gasGain: GainNode | null = null;
  private gasLevel = 0;
  private stepSide = 1;

  /** Must be called from a user gesture. */
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      try {
        this.ctx = new AC();
      } catch {
        return;
      }
      this.master = this.ctx.createGain();
      this.master.gain.value = this.enabled ? 0.6 : 0;
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -10;
      comp.knee.value = 12;
      comp.ratio.value = 6;
      comp.attack.value = 0.002;
      comp.release.value = 0.09;
      this.master.connect(comp);
      comp.connect(this.ctx.destination);
      const len = this.ctx.sampleRate * 2;
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
  }

  setEnabled(v: boolean) {
    this.enabled = v;
    if (this.master) this.master.gain.value = v ? 0.6 : 0;
  }

  dispose() {
    this.engOwn = null;
    this.engFar = null;
    this.gasGain = null;
    this.gasLevel = 0;
    void this.ctx?.close();
    this.ctx = null;
  }

  private route(node: AudioNode, pan = 0) {
    if (!this.ctx || !this.master) return;
    if (pan && this.ctx.createStereoPanner) {
      const p = this.ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, pan));
      node.connect(p);
      p.connect(this.master);
    } else node.connect(this.master);
  }

  private burst(o: Burst) {
    if (!this.ctx || !this.noise || !this.enabled) return;
    const t = this.ctx.currentTime + (o.delay ?? 0);
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = o.type ?? "lowpass";
    f.frequency.setValueAtTime(o.freq, t);
    if (o.sweep) f.frequency.exponentialRampToValueAtTime(o.sweep, t + o.dur);
    f.Q.value = o.q ?? 0.8;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, o.gain), t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
    src.connect(f);
    f.connect(g);
    this.route(g, o.pan);
    src.start(t, Math.random());
    src.stop(t + o.dur + 0.05);
  }

  private tone(o: Tone) {
    if (!this.ctx || !this.enabled) return;
    const t = this.ctx.currentTime + (o.delay ?? 0);
    const osc = this.ctx.createOscillator();
    osc.type = o.type ?? "sine";
    osc.frequency.setValueAtTime(o.freq, t);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t + o.dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, o.gain), t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
    osc.connect(g);
    this.route(g, o.pan);
    osc.start(t);
    osc.stop(t + o.dur + 0.05);
  }

  /**
   * Layered gunshot synth (Warzone-style): sub thump + supersonic crack +
   * bandpassed combustion body + mechanical bolt + room/valley echo taps,
   * all through the shared master compressor. Per-shot pitch jitter keeps
   * identical weapons from phasing. `dist` rolls off highs past ~18m so
   * far fights thud instead of snapping; `indoor` swaps the long outdoor
   * slapback for a short room slap.
   */
  shot(kind: WeaponId, vol = 1, pan = 0, dist = 0, indoor = false, suppressed = false) {
    if (!this.ctx || !this.noise || !this.enabled || vol < 0.02) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const prof = GUN_PROFILES[suppressed ? "suppressed" : kind === "rifle" ? "ar" : kind];
    const jit = 0.94 + Math.random() * 0.12; // +-6% pitch/filter micro-randomization
    const bus = ctx.createGain();
    bus.gain.value = vol;
    // distance air absorption: far shots lose their top end (>45m = heavy muffle)
    let head: AudioNode = bus;
    if (dist > 18) {
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = Math.max(550, 14000 / (1 + dist * 0.09));
      bus.connect(lp);
      head = lp;
    }
    this.route(head, pan);

    const shaper = (drive: number) => {
      const ws = ctx.createWaveShaper();
      const n = 256;
      const curve = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const x = (i / (n - 1)) * 2 - 1;
        curve[i] = Math.tanh(drive * x) / Math.tanh(drive);
      }
      ws.curve = curve;
      ws.oversample = "2x";
      return ws;
    };
    // noise voice: buffer source -> filter -> shaper? -> gain envelope -> bus
    const noiseHit = (o: {
      delay: number; dur: number; gain: number; type: BiquadFilterType; freq: number; q?: number;
      drive?: number; sustain?: number;
    }) => {
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      const f = ctx.createBiquadFilter();
      f.type = o.type;
      f.frequency.value = o.freq;
      f.Q.value = o.q ?? 0.8;
      const g = ctx.createGain();
      const a = t + o.delay;
      const peak = Math.max(0.0002, o.gain);
      g.gain.setValueAtTime(0.0001, a);
      g.gain.exponentialRampToValueAtTime(peak, a + 0.003);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0001, peak * (o.sustain ?? 0)), a + o.dur * 0.35);
      g.gain.exponentialRampToValueAtTime(0.0001, a + o.dur);
      if (o.drive) {
        const ws = shaper(o.drive);
        src.connect(f); f.connect(ws); ws.connect(g);
      } else {
        src.connect(f); f.connect(g);
      }
      g.connect(bus);
      src.start(a, Math.random());
      src.stop(a + o.dur + 0.05);
    };

    // 1) sub-bass thump: chest punch that drops 165->38Hz (AR) / 130->26Hz (sniper)
    const sub = ctx.createOscillator();
    sub.type = prof.subTriangle ? "triangle" : "sine";
    sub.frequency.setValueAtTime(prof.subFrom * jit, t);
    sub.frequency.exponentialRampToValueAtTime(Math.max(20, prof.subTo * jit), t + prof.subDur);
    const subG = ctx.createGain();
    subG.gain.setValueAtTime(0.0001, t);
    subG.gain.exponentialRampToValueAtTime(Math.max(0.0002, prof.subGain), t + 0.004);
    subG.gain.exponentialRampToValueAtTime(0.0001, t + prof.subDur);
    sub.connect(subG); subG.connect(bus);
    sub.start(t); sub.stop(t + prof.subDur + 0.05);

    // 2) supersonic crack: 14-36ms high-passed noise through soft-clip saturation
    noiseHit({
      delay: 0, dur: prof.crackDur, gain: prof.crackGain,
      type: "highpass", freq: Math.min(5500, Math.max(2400, prof.crackFreq * 0.72 * jit)),
      drive: prof.drive,
    });
    // 3) combustion body: bandpassed midrange roar with gentle saturation
    noiseHit({
      delay: 0.002, dur: prof.bodyDur, gain: prof.bodyGain,
      type: "bandpass", freq: prof.bodyFreq * jit, q: prof.bodyQ,
      drive: 1 + prof.drive * 0.35,
    });

    // 4) mechanical signature: bolt clack 22ms later (+ pump rack on the shotgun),
    //    plus a faint casing tinkle on hard surfaces indoors/close
    if (kind === "shotgun" && !suppressed) {
      noiseHit({ delay: 0.24, dur: 0.035, gain: 0.4, type: "bandpass", freq: prof.boltFreq * jit, q: 2.4 });
      noiseHit({ delay: 0.36, dur: 0.03, gain: 0.32, type: "bandpass", freq: prof.boltFreq * 0.85 * jit, q: 2.4 });
    } else {
      noiseHit({ delay: 0.022, dur: prof.boltDur, gain: 0.3, type: "bandpass", freq: prof.boltFreq * jit, q: 2.6 });
    }
    if (indoor || dist < 14) {
      noiseHit({ delay: 0.28, dur: 0.03, gain: 0.05, type: "highpass", freq: 5200 * jit });
    }

    // 5) environment: outdoor slapback taps (~90/185/310ms) or tight indoor slap (~35ms)
    const taps = indoor ? [0.032, 0.068] : [0.085, 0.175, 0.29];
    const tapGains = [0.5, 0.34, 0.2];
    const tapDur = 0.05 + prof.echo * 0.18;
    taps.forEach((delay, i) => {
      noiseHit({
        delay, dur: tapDur, gain: prof.echo * tapGains[i],
        type: "lowpass", freq: (700 + Math.random() * 400) * jit, q: 0.6,
      });
    });
  }

  hit() {
    this.tone({ freq: 1900, to: 1300, dur: 0.05, gain: 0.14, type: "square" });
  }

  headshot() {
    this.tone({ freq: 2500, dur: 0.22, gain: 0.18 });
    this.tone({ freq: 3740, dur: 0.16, gain: 0.1 });
    this.burst({ dur: 0.05, gain: 0.25, freq: 4000, type: "highpass" });
  }

  kill() {
    this.tone({ freq: 660, dur: 0.09, gain: 0.2, type: "triangle", delay: 0.05 });
    this.tone({ freq: 990, dur: 0.14, gain: 0.2, type: "triangle", delay: 0.13 });
  }

  hurt() {
    this.tone({ freq: 140, to: 55, dur: 0.18, gain: 0.5 });
    this.burst({ dur: 0.12, gain: 0.3, freq: 600 });
  }

  whiz(pan: number) {
    this.burst({ dur: 0.16, gain: 0.16, freq: 3800, sweep: 900, type: "bandpass", q: 5, pan });
  }

  /** bright metallic tick when a shot lands on armor plating */
  armorHit() {
    this.tone({ freq: 2300, to: 1700, dur: 0.045, gain: 0.16, type: "square" });
    this.burst({ dur: 0.04, gain: 0.14, freq: 5200, type: "highpass" });
  }

  /** ceramic/metallic crack of a plate shattering */
  armorBreak(vol = 1, pan = 0) {
    if (vol < 0.03) return;
    this.burst({ dur: 0.16, gain: 0.5 * vol, freq: 3400, sweep: 500, type: "bandpass", q: 1.2, pan });
    this.tone({ freq: 2800, to: 1400, dur: 0.12, gain: 0.2 * vol, type: "triangle", pan });
    this.tone({ freq: 3600, to: 1900, dur: 0.1, gain: 0.15 * vol, type: "triangle", delay: 0.03, pan });
    this.tone({ freq: 1500, to: 700, dur: 0.18, gain: 0.14 * vol, delay: 0.06, pan });
    this.burst({ dur: 0.3, gain: 0.12 * vol, freq: 900, sweep: 300, delay: 0.05, pan });
  }

  /** velcro rip pulling a plate from the pouch */
  /** Warzone plate sequence: velcro rip (pull), ceramic thud (shove), metallic lock tick. */
  plateSfx(phase: "pull" | "shove" | "plateInserted") {
    if (phase === "pull") {
      this.burst({ dur: 0.16, gain: 0.2, freq: 1900, sweep: 3400, type: "bandpass", q: 1.4 });
    } else if (phase === "shove") {
      this.tone({ freq: 165, to: 52, dur: 0.13, gain: 0.38, type: "triangle" });
      this.burst({ dur: 0.09, gain: 0.12, freq: 700, sweep: 240 });
    } else {
      this.tone({ freq: 980, to: 1520, dur: 0.07, gain: 0.16, type: "sine" });
      this.burst({ dur: 0.05, gain: 0.08, freq: 3200, type: "highpass" });
    }
  }

  /** stim jab: pressurized hiss + plunger click */
  stim() {
    this.burst({ dur: 0.35, gain: 0.15, freq: 4200, type: "highpass" });
    this.tone({ freq: 1500, to: 900, dur: 0.09, gain: 0.12, type: "square" });
    this.tone({ freq: 260, to: 180, dur: 0.12, gain: 0.1, type: "triangle" });
  }

  /** UAV online chirp */
  uav() {
    this.tone({ freq: 880, to: 1318, dur: 0.16, gain: 0.13, type: "sine" });
    this.tone({ freq: 1318, to: 1760, dur: 0.14, gain: 0.1, type: "sine" });
  }

  plateStart() {
    this.burst({ dur: 0.22, gain: 0.3, freq: 900, sweep: 2600, type: "bandpass", q: 2 });
    this.burst({ dur: 0.05, gain: 0.25, freq: 2400, type: "highpass", delay: 0.05 });
  }

  /** plate seats with a clunk and latch clicks */
  plateDone() {
    this.tone({ freq: 300, to: 120, dur: 0.1, gain: 0.3, type: "triangle" });
    this.burst({ dur: 0.05, gain: 0.3, freq: 2800, type: "highpass", delay: 0.02 });
    this.tone({ freq: 880, dur: 0.07, gain: 0.14, type: "square", delay: 0.08 });
  }

  /** fabric whoosh as a slide launches */
  slide() {
    this.burst({ dur: 0.3, gain: 0.32, freq: 500, sweep: 1500, type: "bandpass", q: 1.5 });
  }

  step(vol = 1, pan = 0, rate = 1) {
    // layered footstep: soft thump + ground scuff + faint cloth tick, with
    // per-step pitch variation and alternating L/R feet (own steps only) so
    // running/walking doesn't sound like a repetitive noise zipper
    const side = pan ? 0 : (this.stepSide = -this.stepSide) * 0.16;
    const p = pan || side;
    const f = 600 * rate * (0.88 + Math.random() * 0.24);
    this.burst({ dur: 0.07, gain: 0.055 * vol, freq: f, q: 0.7, pan: p });
    this.tone({ freq: 105 * rate, to: 52, dur: 0.08, gain: 0.04 * vol, type: "triangle", pan: p });
    this.burst({ dur: 0.045, gain: 0.02 * vol, freq: 1900 * rate, type: "bandpass", q: 1.1, delay: 0.018, pan: p });
  }

  boom(vol = 1, pan = 0) {
    this.burst({ dur: 0.7, gain: 0.9 * vol, freq: 1400, sweep: 90, pan });
    this.tone({ freq: 90, to: 28, dur: 0.6, gain: 0.7 * vol, type: "triangle", pan });
    this.burst({ dur: 1.4, gain: 0.14 * vol, freq: 500, delay: 0.1, pan });
  }

  land() {
    this.burst({ dur: 0.2, gain: 0.35, freq: 420 });
  }

  reload() {
    this.burst({ dur: 0.05, gain: 0.28, freq: 2600, type: "highpass" });
    this.burst({ dur: 0.07, gain: 0.24, freq: 1400, type: "bandpass", delay: 0.28 });
  }

  reloadDone() {
    this.burst({ dur: 0.04, gain: 0.3, freq: 3200, type: "highpass" });
    this.tone({ freq: 420, to: 180, dur: 0.06, gain: 0.16, type: "square", delay: 0.05 });
  }

  empty() {
    this.burst({ dur: 0.03, gain: 0.25, freq: 3500, type: "highpass" });
  }

  swap() {
    this.burst({ dur: 0.09, gain: 0.18, freq: 1800, type: "bandpass" });
  }

  pickup() {
    this.tone({ freq: 520, to: 1040, dur: 0.14, gain: 0.18, type: "triangle" });
  }

  /** Contextual ping chirp; double-tap danger marks get a sharper two-note alarm. */
  ping(danger = false) {
    if (danger) {
      this.tone({ freq: 880, to: 660, dur: 0.07, gain: 0.16, type: "square" });
      this.tone({ freq: 660, to: 520, dur: 0.1, gain: 0.14, type: "square", delay: 0.07 });
    } else {
      this.tone({ freq: 1320, to: 1760, dur: 0.07, gain: 0.12, type: "sine" });
      this.burst({ dur: 0.03, gain: 0.06, freq: 5200, type: "highpass" });
    }
  }

  /**
   * Layered shatter: impact snap, then 7 crystalline shard pings
   * (2.8–6.8 kHz) staggering out over ~0.35s, plus a 200ms highpass
   * dust sprinkle as fragments settle.
   */
  glass(vol = 1, pan = 0) {
    if (vol < 0.03) return;
    this.burst({ dur: 0.11, gain: 0.42 * vol, freq: 4200, sweep: 1200, type: "highpass", pan });
    this.tone({ freq: 2900, to: 1900, dur: 0.09, gain: 0.16 * vol, type: "triangle", pan });
    for (let i = 0; i < 7; i++) {
      const d = 0.025 + i * 0.042 + Math.random() * 0.03;
      this.burst({ dur: 0.05, gain: (0.17 - i * 0.015) * vol, freq: 2800 + Math.random() * 4000, type: "bandpass", q: 6, delay: d, pan });
      this.tone({ freq: 2600 + Math.random() * 2200, dur: 0.04, gain: 0.07 * vol, type: "sine", delay: d, pan });
    }
    this.burst({ dur: 0.2, gain: 0.06 * vol, freq: 6200, type: "highpass", delay: 0.03, pan });
  }

  /** Stage-1 crack "tink": one sharp tick + a bright ringing partial. */
  glassCrack(vol = 1, pan = 0) {
    if (vol < 0.03) return;
    this.burst({ dur: 0.045, gain: 0.28 * vol, freq: 4600, type: "highpass", pan });
    this.tone({ freq: 3800, to: 2700, dur: 0.07, gain: 0.14 * vol, type: "sine", pan });
    this.tone({ freq: 5600, to: 4300, dur: 0.05, gain: 0.08 * vol, type: "sine", delay: 0.015, pan });
    this.burst({ dur: 0.03, gain: 0.08 * vol, freq: 3200, type: "bandpass", q: 5, delay: 0.02, pan });
  }

  /** Tiny crunch tick when a boot lands on shattered floor flakes. */
  glassTick(vol = 1, pan = 0) {
    if (vol < 0.03) return;
    this.burst({ dur: 0.03, gain: 0.13 * vol, freq: 5200, type: "bandpass", q: 7, pan });
    this.tone({ freq: 3400 + Math.random() * 1600, dur: 0.025, gain: 0.05 * vol, type: "sine", pan });
  }

  /**
   * Looped toxic-gas hiss/wind: band-passed noise whose gain follows the
   * caller's 0..1 gas proximity (0 = silent). Created lazily after unlock.
   */
  gasHiss(level: number) {
    if (!this.ctx || !this.master || !this.noise) return;
    if (!this.gasGain) {
      const ctx = this.ctx;
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      src.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = 720;
      bp.Q.value = 0.55;
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 1400;
      const hpGain = ctx.createGain();
      hpGain.gain.value = 0.35;
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 320;
      const lpGain = ctx.createGain();
      lpGain.gain.value = 0.5;
      this.gasGain = ctx.createGain();
      this.gasGain.gain.value = 0;
      src.connect(bp);
      bp.connect(this.gasGain);
      src.connect(hp);
      hp.connect(hpGain);
      hpGain.connect(this.gasGain);
      src.connect(lp);
      lp.connect(lpGain);
      lpGain.connect(this.gasGain);
      this.gasGain.connect(this.master);
      src.start(0, 0.7);
    }
    const v = Math.max(0, Math.min(1, level)) * 0.13;
    if (Math.abs(v - this.gasLevel) < 0.008) return;
    this.gasGain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.45);
    this.gasLevel = v;
  }

  /** Sprint-burst door: wood crack + latch snap. */
  doorBurst(pan = 0) {
    this.burst({ dur: 0.16, gain: 0.5, freq: 900, sweep: 220, pan });
    this.tone({ freq: 140, to: 55, dur: 0.14, gain: 0.35, type: "triangle", pan });
    this.burst({ dur: 0.05, gain: 0.28, freq: 2800, type: "highpass", delay: 0.02, pan });
  }

  /** Quiet hinge sweep when a door is eased open/closed (not when bashed). */
  doorCreak(vol = 0.8, pan = 0, steel = false) {
    this.burst({ dur: 0.34, gain: 0.1 * vol, freq: steel ? 900 : 480, sweep: steel ? 1500 : 300, type: "bandpass", q: 7, pan });
    this.tone({ freq: steel ? 210 : 130, to: steel ? 150 : 95, dur: 0.3, gain: 0.05 * vol, type: "sine", pan });
  }

  /** Bullet/explosion strike on a door: woody thock-crack or hollow steel clang. */
  doorHit(steel: boolean, vol = 1, pan = 0) {
    if (steel) {
      this.tone({ freq: 430, to: 170, dur: 0.16, gain: 0.3 * vol, type: "square", pan });
      this.burst({ dur: 0.14, gain: 0.16 * vol, freq: 2400, type: "bandpass", q: 3, pan });
      this.burst({ dur: 0.05, gain: 0.3 * vol, freq: 3200, type: "highpass", pan });
    } else {
      this.tone({ freq: 150, to: 68, dur: 0.11, gain: 0.34 * vol, type: "triangle", pan });
      this.burst({ dur: 0.09, gain: 0.4 * vol, freq: 750, sweep: 260, pan });
      this.burst({ dur: 0.04, gain: 0.22 * vol, freq: 2600, type: "highpass", pan });
    }
  }

  /** Latch kick: a closed door rattled ajar by a near-lock hit. */
  doorKick(vol = 0.9, pan = 0) {
    this.burst({ dur: 0.13, gain: 0.42 * vol, freq: 520, sweep: 180, pan });
    this.tone({ freq: 95, to: 55, dur: 0.12, gain: 0.3 * vol, type: "triangle", pan });
  }

  /** Door blown off its hinges: frame crack, slab crash, debris ticks. */
  doorCrunch(vol = 1, pan = 0) {
    this.burst({ dur: 0.5, gain: 0.75 * vol, freq: 340, sweep: 90, pan });
    this.tone({ freq: 78, to: 30, dur: 0.42, gain: 0.5 * vol, type: "triangle", pan });
    this.burst({ dur: 0.08, gain: 0.4 * vol, freq: 2400, type: "highpass", pan });
    this.burst({ dur: 0.06, gain: 0.22 * vol, freq: 3000, type: "highpass", delay: 0.16, pan });
    this.burst({ dur: 0.06, gain: 0.14 * vol, freq: 3400, type: "highpass", delay: 0.3, pan });
  }

  heal() {
    this.tone({ freq: 440, dur: 0.18, gain: 0.14 });
    this.tone({ freq: 660, dur: 0.25, gain: 0.14, delay: 0.1 });
  }

  warning() {
    this.tone({ freq: 520, dur: 0.18, gain: 0.16, type: "square" });
    this.tone({ freq: 520, dur: 0.18, gain: 0.16, type: "square", delay: 0.28 });
  }

  victory() {
    [523, 659, 784, 1047, 784, 1047].forEach((f, i) =>
      this.tone({ freq: f, dur: i === 5 ? 0.8 : 0.22, gain: 0.2, type: "triangle", delay: i * 0.15 }),
    );
  }

  defeat() {
    [392, 330, 262, 196].forEach((f, i) => this.tone({ freq: f, dur: 0.4, gain: 0.18, type: "triangle", delay: i * 0.25 }));
  }

  /** squad-wipe / eliminated sting: three descending pulses */
  stinger() {
    this.tone({ freq: 220, dur: 0.16, gain: 0.2, type: "triangle" });
    this.tone({ freq: 196, dur: 0.16, gain: 0.2, type: "triangle", delay: 0.15 });
    this.tone({ freq: 147, dur: 0.45, gain: 0.22, type: "triangle", delay: 0.3 });
  }

  plane() {
    for (const freq of [58, 61.5, 118]) {
      this.tone({ freq, to: freq * 0.82, dur: 6, gain: freq > 100 ? 0.035 : 0.09, type: "sawtooth" });
    }
    this.burst({ dur: 6, gain: 0.06, freq: 320 });
  }

  private makeEngineVoice(): EngineVoice {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.value = 55;
    const osc2 = ctx.createOscillator();
    osc2.type = "sine"; // smooth octave, no buzzy harmonic edge
    osc2.frequency.value = 110;
    const sub = ctx.createOscillator();
    sub.type = "sine";
    sub.frequency.value = 28;
    // slow detune wander so the note sounds mechanical, not digital
    const lfo = ctx.createOscillator();
    lfo.type = "sine";
    lfo.frequency.value = 7.3;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 2; // barely-there mechanical wander (more = ear-itch warble)
    lfo.connect(lfoGain);
    lfoGain.connect(osc.detune);
    lfoGain.connect(osc2.detune);

    const mix = ctx.createGain();
    mix.gain.value = 0.5;
    const sawGain = ctx.createGain();
    sawGain.gain.value = 0.22; // saw kept faint under the sine body
    const g2 = ctx.createGain();
    g2.gain.value = 0.18;
    const subGain = ctx.createGain();
    subGain.gain.value = 0.85;
    osc.connect(sawGain);
    sawGain.connect(mix);
    osc2.connect(g2);
    g2.connect(mix);
    sub.connect(subGain);
    subGain.connect(mix);

    // main lowpass, then two fixed formants for the chesty engine growl
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 420;
    filter.Q.value = 1.1;
    const formant = (freq: number, q: number, gainDb: number) => {
      const f = ctx.createBiquadFilter();
      f.type = "peaking";
      f.frequency.value = freq;
      f.Q.value = q;
      f.gain.value = gainDb;
      return f;
    };
    const f1 = formant(320, 1.0, 1.5);
    const f2 = formant(700, 1.4, 0.8);

    // two saturation stages for exhaust grit: soft tanh body, then a harder
    // clip that only bites at high RPM/load
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = (i / 128) - 1;
      curve[i] = Math.tanh(1.0 * x) * 0.7;
    }
    shaper.curve = curve;
    shaper.oversample = "2x";
    const shaper2 = ctx.createWaveShaper();
    const curve2 = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = (i / 128) - 1;
      curve2[i] = Math.tanh(2.4 * x) * 0.85;
    }
    shaper2.curve = curve2;
    shaper2.oversample = "2x";

    const gain = ctx.createGain();
    gain.gain.value = 0;
    const pan = ctx.createStereoPanner();
    mix.connect(filter);
    filter.connect(f1);
    f1.connect(f2);
    f2.connect(shaper);
    shaper.connect(shaper2);
    shaper2.connect(gain);


    // exhaust bark: looped noise through a bandpass, level follows load
    const noiseSrc = (offset: number) => {
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      src.loop = true;
      src.start(0, offset);
      return src;
    };
    const exhaustFilter = ctx.createBiquadFilter();
    exhaustFilter.type = "bandpass";
    exhaustFilter.frequency.value = 400;
    exhaustFilter.Q.value = 0.9;
    const exhaust = ctx.createGain();
    exhaust.gain.value = 0;
    noiseSrc(0.3).connect(exhaustFilter);
    exhaustFilter.connect(exhaust);
    exhaust.connect(mix);

    // wind/road rush, bypasses the saturation but follows voice volume
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = "lowpass";
    windFilter.frequency.value = 420;
    const wind = ctx.createGain();
    wind.gain.value = 0;
    noiseSrc(1.1).connect(windFilter);
    windFilter.connect(wind);
    wind.connect(gain);

    // decel/gear-shift pops plug in here
    const crackle = ctx.createGain();
    crackle.gain.value = 1;
    crackle.connect(gain);

    // tire screech: looped noise through a resonant bandpass, driven by the
    // lateral-slip amount (handbrake drifts); shares the voice pan bus
    const screechFilter = ctx.createBiquadFilter();
    screechFilter.type = "bandpass";
    screechFilter.frequency.value = 900;
    screechFilter.Q.value = 3.2;
    const screechGain = ctx.createGain();
    screechGain.gain.value = 0;
    noiseSrc(0.7).connect(screechFilter);
    screechFilter.connect(screechGain);

    gain.connect(pan);
    screechGain.connect(pan);
    pan.connect(this.master!);
    osc.start();
    osc2.start();
    sub.start();
    lfo.start();
    return {
      osc, osc2, sub, subGain, mix, filter, exhaustFilter, exhaust, windFilter, wind, crackle, gain, pan,
      screechFilter, screechGain,
      eng01: 0.22, gear: 1, prevLoad: 0, crackleUntil: 0, lastVol: 0,
    };
  }

  /** Short exhaust pop through the voice's own pan/volume path. */
  private pop(v: EngineVoice, scale: number) {
    const ctx = this.ctx;
    if (!ctx || !this.noise) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 280 + Math.random() * 450; // low thumps, no ear-piercing clicks
    bp.Q.value = 1.0;
    const g = ctx.createGain();
    const peak = (0.08 + Math.random() * 0.12) * scale * (0.2 + v.lastVol);
    g.gain.setValueAtTime(peak, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.04 + Math.random() * 0.06);
    src.connect(bp);
    bp.connect(g);
    g.connect(v.crackle);
    src.start(t, Math.random() * 1.2, 0.14);
  }

  /**
   * Continuous buggy engine. `speed01` is road speed 0..1 (≈ ÷19 m/s);
   * `load` is throttle 0..1. Gears subdivide the speed range, so pitch
   * climbs within each gear and drops at shift points like a real car.
   * voice 0 = the player's own vehicle, voice 1 = nearest heard vehicle.
   */
  engine(speed01: number, vol: number, pan = 0, voice = 0, load = 0) {
    if (!this.ctx || !this.master) return;
    let v = voice === 0 ? this.engOwn : this.engFar;
    if (!v) {
      v = this.makeEngineVoice();
      if (voice === 0) this.engOwn = v;
      else this.engFar = v;
    }
    const s = Math.max(0, Math.min(1, speed01));
    const ld = Math.max(0, Math.min(1, load));
    const t = this.ctx.currentTime;

    // gear bands over speed01; RPM sweeps 0.22..1 inside each gear
    const edges = [0, 0.16, 0.34, 0.54, 0.76, 1.05];
    let gear = 5;
    for (let i = 1; i < edges.length; i++) {
      if (s < edges[i]) {
        gear = i;
        break;
      }
    }
    const frac = Math.max(0, Math.min(1, (s - edges[gear - 1]) / (edges[gear] - edges[gear - 1])));
    const target = 0.22 + 0.78 * frac;
    v.eng01 += (target - v.eng01) * (target > v.eng01 ? 0.14 : 0.09); // falls a touch slower: shift feel
    if (gear > v.gear && ld > 0.25 && Math.random() < 0.35) this.pop(v, 0.3); // shift bark
    v.gear = gear;

    // lifting off the throttle at revs -> exhaust crackle for a second
    if (v.prevLoad > 0.55 && ld < 0.12 && v.eng01 > 0.42) {
      v.crackleUntil = t + 0.6;
      this.pop(v, 0.5);
    }
    v.prevLoad += (ld - v.prevLoad) * 0.4;
    if (t < v.crackleUntil && Math.random() < 0.012) this.pop(v, 0.4);

    const e = v.eng01;
    const f = 30 + e * 122; // ≈57 Hz idle burble → ≈152 Hz at the redline (deep, not buzzy)
    v.osc.frequency.setTargetAtTime(f, t, 0.05);
    v.osc2.frequency.setTargetAtTime(f * 2.003, t, 0.05);
    v.sub.frequency.setTargetAtTime(f * 0.5, t, 0.05);
    v.subGain.gain.setTargetAtTime(0.85 - e * 0.3, t, 0.1);
    v.filter.frequency.setTargetAtTime(260 + e * 620 + ld * 160, t, 0.07);
    v.exhaustFilter.frequency.setTargetAtTime(180 + e * 320, t, 0.1);
    v.exhaust.gain.setTargetAtTime(0.015 + e * 0.035 + ld * 0.07, t, 0.09);
    v.windFilter.frequency.setTargetAtTime(300 + s * 450, t, 0.15);
    v.wind.gain.setTargetAtTime(s * s * 0.16, t, 0.15);
    v.gain.gain.setTargetAtTime(Math.max(0, vol) * (0.13 + e * 0.07 + ld * 0.02), t, 0.09);
    v.pan.pan.setTargetAtTime(Math.max(-1, Math.min(1, pan)), t, 0.1);
    v.lastVol = Math.max(0, vol);
    if (Math.max(0, vol) <= 0.001) v.screechGain.gain.setTargetAtTime(0, t, 0.08);
  }

  /**
   * Tire screech for handbrake drifts. `amount` 0..1 is the lateral-slip
   * amount; voice 0 = own vehicle (driver), voice 1 = nearest heard vehicle.
   */
  screech(amount: number, vol: number, pan = 0, voice = 0) {
    if (!this.ctx || !this.master) return;
    let v = voice === 0 ? this.engOwn : this.engFar;
    if (!v) {
      v = this.makeEngineVoice();
      if (voice === 0) this.engOwn = v;
      else this.engFar = v;
    }
    const t = this.ctx.currentTime;
    const a = Math.max(0, Math.min(1, amount));
    v.screechFilter.frequency.setTargetAtTime(650 + a * 750, t, 0.06);
    v.screechGain.gain.setTargetAtTime(a * a * Math.max(0, vol) * 0.2, t, 0.07);
    v.pan.pan.setTargetAtTime(Math.max(-1, Math.min(1, pan)), t, 0.1);
  }

  /** Starter motor cranking, then the engine catches with a flare and a pop. */
  ignition() {
    this.tone({ freq: 46, to: 68, dur: 0.55, gain: 0.13, type: "square" });
    this.burst({ dur: 0.5, gain: 0.07, freq: 520, sweep: 260, type: "bandpass", q: 1.1 });
    this.tone({ freq: 80, to: 155, dur: 0.4, gain: 0.12, type: "triangle", delay: 0.52 });
    this.burst({ dur: 0.09, gain: 0.08, freq: 1200, type: "highpass", delay: 0.54 });
    this.tone({ freq: 66, to: 50, dur: 0.85, gain: 0.12, type: "triangle", delay: 0.6 });
  }
}
