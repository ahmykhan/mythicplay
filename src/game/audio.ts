import type { WeaponId } from "./config";

/**
 * Sample-based audio engine.
 *
 * Every slot in `public/sfx/` is an original procedural acoustic bake
 * (see `scripts/bake-sfx.mjs` and `public/sfx/LICENSES.md`) — recorded
 * gunshots, recorded engines and pitch-swept synth gunshots have all been
 * removed. Samples stream in on unlock (weapons/hits/footsteps first, the
 * rest in the background) and are played through a "Boost High" master bus
 * (low/high shelves + glue compressor) with a convolver wet send for
 * outdoor/indoor tails. Vehicle engines are dual crossfading combustion
 * loops with gear pitch shifts; tire skid is its own loop.
 *
 * A handful of tiny synth voices remain only as pre-load fallbacks and for
 * UI stingers (heal/warning/victory) that have no sample slot.
 */

export type AudioPreset = "boost_high" | "balanced";

export interface AudioSettings {
  sound: boolean;
  muted: boolean;
  volMaster: number;
  volSfx: number;
  volVeh: number;
  audioPreset: AudioPreset;
}

/** Weapon -> gunshot sample. The SMG in the roster is the UMP45, hence gun_ump. */
export const WEAPON_SAMPLES: Record<WeaponId, string> = {
  rifle: "gun_ar",
  smg: "gun_ump",
  shotgun: "gun_shotgun",
  sniper: "gun_sniper",
  ak762: "gun_ar",
  st77: "gun_ar",
  mcx13: "gun_ar",
  vx45: "gun_smg",
  pp41: "gun_ump",
  mp46: "gun_smg",
  mk14: "gun_sniper",
  hdr50: "gun_sniper",
  m870: "gun_shotgun",
  pk249: "gun_ar",
  p9x: "gun_pistol",
};

/** Per-weapon playback pitch offsets layered over the shared sample families. */
export const WEAPON_PITCH: Record<WeaponId, number> = {
  rifle: 1.0, smg: 1.0, shotgun: 1.0, sniper: 1.0,
  ak762: 0.88, st77: 1.05, mcx13: 1.12,
  vx45: 1.1, pp41: 0.95, mp46: 0.98,
  mk14: 1.15, hdr50: 0.84, m870: 0.9, pk249: 0.82, p9x: 1.0,
};

/** Per-weapon lowpass offsets (fraction of the 16 kHz close ceiling; <1 = darker). */
export const WEAPON_LP: Record<WeaponId, number> = {
  rifle: 1.0, smg: 1.0, shotgun: 1.0, sniper: 0.95,
  ak762: 0.9, st77: 0.95, mcx13: 1.0,
  vx45: 1.0, pp41: 0.9, mp46: 1.0,
  mk14: 1.05, hdr50: 0.75, m870: 0.85, pk249: 0.8, p9x: 1.0,
};
export const SUPPRESSED_SAMPLE = "gun_suppressed";

/** All 55 baked slots (public/sfx/<slot>.mp3, loops also .ogg). */
const ALL_SLOTS = [
  "armor_break", "atv_loop", "bolt_click", "car_crash", "car_door", "crate_hum", "crate_open",
  "door_bash", "door_open", "explosion_close", "explosion_far", "fire_loop", "flash_bang",
  "footstep_concrete", "footstep_dirt", "glass_crack", "glass_shatter", "gun_ar", "gun_pistol",
  "gun_shotgun", "gun_smg", "gun_sniper", "gun_suppressed", "gun_ump", "hit_armor", "hit_flesh",
  "hit_headshot", "kill_confirm", "molotov_shatter", "ping_enemy", "ping_normal", "plate_lock",
  "plate_pull", "plate_shove", "reload_bolt", "reload_mag_in", "reload_mag_out", "shell_drop",
  "smoke_hiss", "squad_wipe", "stim_inject", "suv_idle", "suv_rev", "tire_skid", "uav_ping",
  "weapon_swap",
  "plane_interior_loop", "plane_exterior_loop", "skydive_wind_loop", "chute_flutter_loop",
  "ramp_hydraulic", "jump_horn", "chute_open", "chute_cut", "land_heavy",
  "knife_throw", "knife_impact_flesh", "knife_impact_hard", "knife_pickup", "melee_swing", "melee_hit",
  "cash_pickup", "buy_confirm", "contract_accept", "contract_complete", "jet_flyby", "airstrike_brrrt",
  "arena_buzzer", "arena_win", "redeploy_alert", "self_revive_loop", "alert_sense",
  "scanner_sweep", "scanner_ping", "silent_step_on", "pod_deploy", "pod_intercept", "crate_deploy",
  "tire_pop", "tire_flat_loop", "mortar_whistle", "mortar_impact", "loadout_flare", "loadout_land",
  "drone_hum_loop", "radio_squelch",
  "low_hp_breath_loop", "breath_recover", "slide_gravel", "zip_attach", "zip_detach", "zip_motor_loop",
  "train_chug_loop", "train_horn", "train_brake",
  "waterfall_loop", "fountain_loop",
  "rail_crossing_clunk", "crossing_bell_loop",
  "optic_toggle", "optic_zoom", "breath_hold",
  "pin_pull", "grenade_bounce", "sticky_beep", "drill_burrow", "thermite_burn_loop", "pulse_scan",
];
/** Loaded first so combat audio is ready immediately after unlock. */
const PRIORITY_SLOTS = [
  "gun_ar", "gun_ump", "gun_smg", "gun_shotgun", "gun_sniper", "gun_pistol", "gun_suppressed",
  "hit_flesh", "hit_armor", "armor_break", "hit_headshot", "kill_confirm", "squad_wipe",
  "bolt_click", "footstep_concrete", "footstep_dirt", "explosion_close", "explosion_far",
];
const LOOP_SLOTS = new Set(["suv_idle", "suv_rev", "atv_loop", "tire_skid", "tire_flat_loop", "low_hp_breath_loop", "fire_loop", "crate_hum", "plane_interior_loop", "plane_exterior_loop", "skydive_wind_loop", "chute_flutter_loop", "self_revive_loop", "zip_motor_loop", "drone_hum_loop", "train_chug_loop", "waterfall_loop", "fountain_loop", "crossing_bell_loop", "thermite_burn_loop"]);
const COMBAT_SLOTS = new Set([
  "gun_ar", "gun_ump", "gun_smg", "gun_shotgun", "gun_sniper", "gun_pistol", "gun_suppressed",
  "hit_flesh", "hit_armor", "armor_break", "hit_headshot", "kill_confirm", "squad_wipe",
  "explosion_close", "explosion_far", "car_crash", "tire_pop",
  "knife_throw", "knife_impact_flesh", "knife_impact_hard", "melee_swing", "melee_hit",
]);
const MAX_COMBAT_VOICES = 24;
/** Slots exempt from the combat-voice cull (streak signatures must always land). */
const PRIORITY_AUDIO_SLOTS = new Set([
  "jet_flyby", "airstrike_brrrt", "explosion_close", "mortar_whistle", "mortar_impact", "loadout_land", "radio_squelch",
]);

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

interface Tone {
  freq: number;
  to?: number;
  dur: number;
  gain: number;
  type?: OscillatorType;
  delay?: number;
  pan?: number;
}

interface SampleVoice {
  src: AudioBufferSourceNode;
  g: GainNode;
}

interface EngineVoice {
  gain: GainNode; // voice master (caller volume)
  pan: StereoPannerNode;
  crackle: GainNode; // shift pops / decel crackle plug in here
  idle: SampleVoice | null;
  rev: SampleVoice | null;
  atv: SampleVoice | null;
  skid: SampleVoice | null;
  skidPan: StereoPannerNode | null;
  kind: "suv" | "atv" | "";
  eng01: number; // smoothed in-gear RPM 0..1
  gear: number;
  prevLoad: number;
  crackleUntil: number;
  dipUntil: number;
  lastVol: number;
}

const FALLBACK_GUNS: Record<WeaponId, { crack: number; body: number; crackDur: number; bodyDur: number }> = {
  rifle: { crack: 2400, body: 850, crackDur: 0.02, bodyDur: 0.12 },
  smg: { crack: 2000, body: 1200, crackDur: 0.016, bodyDur: 0.09 },
  shotgun: { crack: 1500, body: 620, crackDur: 0.03, bodyDur: 0.18 },
  sniper: { crack: 1800, body: 500, crackDur: 0.035, bodyDur: 0.22 },
  ak762: { crack: 2100, body: 700, crackDur: 0.022, bodyDur: 0.13 },
  st77: { crack: 2600, body: 900, crackDur: 0.018, bodyDur: 0.11 },
  mcx13: { crack: 2800, body: 1100, crackDur: 0.016, bodyDur: 0.09 },
  vx45: { crack: 3400, body: 1600, crackDur: 0.012, bodyDur: 0.07 },
  pp41: { crack: 2400, body: 1300, crackDur: 0.015, bodyDur: 0.08 },
  mp46: { crack: 3200, body: 1500, crackDur: 0.014, bodyDur: 0.08 },
  mk14: { crack: 2400, body: 600, crackDur: 0.025, bodyDur: 0.16 },
  hdr50: { crack: 1600, body: 420, crackDur: 0.04, bodyDur: 0.26 },
  m870: { crack: 1900, body: 560, crackDur: 0.032, bodyDur: 0.19 },
  pk249: { crack: 2000, body: 760, crackDur: 0.02, bodyDur: 0.12 },
  p9x: { crack: 3000, body: 1400, crackDur: 0.014, bodyDur: 0.07 },
};

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null; // user master gain
  private muffle: BiquadFilterNode | null = null; // shared lowpass riding the whole mix
  private muffleFlash = false;
  private lowHpMuffle = false;
  private busIn: GainNode | null = null; // everything sums here, pre-master
  private sfxBus: GainNode | null = null;
  private vehBus: GainNode | null = null;
  private lowShelf: BiquadFilterNode | null = null;
  private highShelf: BiquadFilterNode | null = null;
  private comp: DynamicsCompressorNode | null = null;
  private wetOut: ConvolverNode | null = null;
  private wetIn: ConvolverNode | null = null;
  private noise: AudioBuffer | null = null;
  private samples = new Map<string, AudioBuffer>();
  private loadingStarted = false;
  private muted = false;
  private enabled = true;
  private volMaster = 1;
  private volSfx = 1;
  private volVeh = 1;
  private preset: AudioPreset = "boost_high";
  private engOwn: EngineVoice | null = null;
  private engFar: EngineVoice | null = null;
  private gasGain: GainNode | null = null;
  private gasLevel = 0;
  private beds = new Map<string, { gain: GainNode; pan: StereoPannerNode; level: number; panVal: number; max: number; src: AudioBufferSourceNode; rate: number }>();
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windLevel = 0;
  private stepSide = 1;
  private combatVoices = new Map<AudioBufferSourceNode, { dist: number }>();

  private onVis = () => {
    if (!this.ctx) return;
    if (document.hidden) void this.ctx.suspend();
    else if (this.enabled) void this.ctx.resume();
  };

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
      const ctx = this.ctx;
      // Boost High master bus: user master -> shelves -> glue compressor
      this.master = ctx.createGain();
      this.busIn = ctx.createGain();
      this.sfxBus = ctx.createGain();
      this.vehBus = ctx.createGain();
      this.lowShelf = ctx.createBiquadFilter();
      this.lowShelf.type = "lowshelf";
      this.lowShelf.frequency.value = 85;
      this.highShelf = ctx.createBiquadFilter();
      this.highShelf.type = "highshelf";
      this.highShelf.frequency.value = 3600;
      this.comp = ctx.createDynamicsCompressor();
      this.muffle = ctx.createBiquadFilter();
      this.muffle.type = "lowpass";
      this.muffle.frequency.value = 18000;
      this.muffle.Q.value = 0.4;
      this.busIn.connect(this.muffle);
      this.muffle.connect(this.master);
      this.master.connect(this.lowShelf);
      this.lowShelf.connect(this.highShelf);
      this.highShelf.connect(this.comp);
      this.comp.connect(ctx.destination);
      this.sfxBus.connect(this.busIn);
      this.vehBus.connect(this.busIn);
      // convolver wet returns (procedural impulses: long outdoor / short room)
      const wetRet = ctx.createGain();
      wetRet.gain.value = 0.9;
      wetRet.connect(this.busIn);
      this.wetOut = ctx.createConvolver();
      this.wetOut.buffer = this.makeImpulse(1.7, 900);
      this.wetOut.connect(wetRet);
      this.wetIn = ctx.createConvolver();
      this.wetIn.buffer = this.makeImpulse(0.35, 2200);
      this.wetIn.connect(wetRet);
      // shared noise buffer for synth fallbacks / gas hiss / exhaust pops
      const len = ctx.sampleRate * 2;
      this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      document.addEventListener("visibilitychange", this.onVis);
      this.applyGraph();
      this.loadSamples();
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
  }

  private makeImpulse(durSec: number, cutoff: number) {
    const ctx = this.ctx!;
    const len = Math.max(1, Math.round(ctx.sampleRate * durSec));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    const a = 1 - Math.exp((-2 * Math.PI * cutoff) / ctx.sampleRate);
    let y = 0;
    for (let i = 0; i < len; i++) {
      const x = Math.random() * 2 - 1;
      y += a * (x - y);
      const env = Math.exp(-3.2 * (i / len)) * (1 - i / len);
      d[i] = y * env * 0.55;
    }
    return buf;
  }

  private loadSamples() {
    if (this.loadingStarted || !this.ctx) return;
    this.loadingStarted = true;
    const base = `${import.meta.env.BASE_URL}sfx/`;
    let oggOk = false;
    try {
      oggOk = document.createElement("audio").canPlayType('audio/ogg; codecs="vorbis"') !== "";
    } catch {
      oggOk = false;
    }
    const loadOne = async (slot: string) => {
      const ext = LOOP_SLOTS.has(slot) && oggOk ? "ogg" : "mp3";
      try {
        const res = await fetch(`${base}${slot}.${ext}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const ab = await res.arrayBuffer();
        const buf = await this.ctx!.decodeAudioData(ab);
        this.samples.set(slot, buf);
      } catch {
        console.warn(`[audio] failed to load sfx/${slot}.${ext}`);
      }
    };
    void (async () => {
      await Promise.all(PRIORITY_SLOTS.map(loadOne));
      await Promise.all(ALL_SLOTS.filter((s) => !PRIORITY_SLOTS.includes(s)).map(loadOne));
    })();
  }

  private applyGraph() {
    if (!this.ctx || !this.master || !this.comp || !this.lowShelf || !this.highShelf) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.enabled ? 0.6 * this.volMaster : 0, t, 0.03);
    this.sfxBus?.gain.setTargetAtTime(this.volSfx, t, 0.03);
    this.vehBus?.gain.setTargetAtTime(this.volVeh, t, 0.03);
    if (this.preset === "boost_high") {
      this.lowShelf.gain.setTargetAtTime(3.5, t, 0.05);
      this.highShelf.gain.setTargetAtTime(3.0, t, 0.05);
      this.comp.threshold.value = -12;
      this.comp.knee.value = 10;
      this.comp.ratio.value = 8;
      this.comp.attack.value = 0.002;
      this.comp.release.value = 0.08;
    } else {
      this.lowShelf.gain.setTargetAtTime(0, t, 0.05);
      this.highShelf.gain.setTargetAtTime(0, t, 0.05);
      this.comp.threshold.value = -18;
      this.comp.knee.value = 18;
      this.comp.ratio.value = 3;
      this.comp.attack.value = 0.01;
      this.comp.release.value = 0.15;
    }
  }

  setEnabled(v: boolean) {
    this.enabled = v && !this.muted;
    this.applyGraph();
  }

  applySettings(s: AudioSettings) {
    this.muted = s.muted;
    this.enabled = s.sound && !s.muted;
    this.volMaster = clamp01(s.volMaster);
    this.volSfx = clamp01(s.volSfx);
    this.volVeh = clamp01(s.volVeh);
    this.preset = s.audioPreset;
    this.applyGraph();
  }

  dispose() {
    document.removeEventListener("visibilitychange", this.onVis);
    for (const v of [this.engOwn, this.engFar]) {
      if (!v) continue;
      for (const sv of [v.idle, v.rev, v.atv, v.skid]) {
        try {
          sv?.src.stop();
        } catch {
          /* already stopped */
        }
      }
    }
    this.engOwn = null;
    this.engFar = null;
    this.gasGain = null;
    this.gasLevel = 0;
    this.beds.clear();
    this.windGain = null;
    this.windFilter = null;
    this.windLevel = 0;
    this.samples.clear();
    this.loadingStarted = false;
    this.combatVoices.clear();
    this.master = null;
    this.muffle = null;
    this.busIn = null;
    this.sfxBus = null;
    this.vehBus = null;
    this.comp = null;
    void this.ctx?.close();
    this.ctx = null;
  }

  /* ------------------------------------------------------------ playback */

  /**
   * Play a baked sample. Returns false when the sample is not loaded yet
   * (or audio is suspended/muted) so callers can fall back to a synth tick.
   * Distance lowpass: 16 kHz close rolling off to 850 Hz past 100 m.
   */
  private play(
    slot: string,
    vol = 1,
    pan = 0,
    o: { dist?: number; rate?: number; delay?: number; wet?: number; indoor?: boolean; combat?: boolean; veh?: boolean; lpMul?: number } = {},
  ): boolean {
    const ctx = this.ctx;
    const buf = this.samples.get(slot);
    if (!ctx || !buf || !this.enabled || ctx.state !== "running" || vol <= 0.001) return false;
    const dest = o.veh ? this.vehBus : this.sfxBus;
    if (!dest) return false;
    const dist = o.dist ?? 0;
    const combat = o.combat ?? COMBAT_SLOTS.has(slot);
    const priority = PRIORITY_AUDIO_SLOTS.has(slot);
    if (combat && !priority) {
      if (this.combatVoices.size >= MAX_COMBAT_VOICES) {
        // cull the farthest bot voice first; local (dist 0) voices win
        let farSrc: AudioBufferSourceNode | null = null;
        let farDist = -1;
        let oldest: AudioBufferSourceNode | null = null;
        for (const [s, v] of this.combatVoices) {
          if (!oldest) oldest = s;
          if (v.dist > farDist) {
            farDist = v.dist;
            farSrc = s;
          }
        }
        if (farSrc && farDist > dist) {
          try {
            farSrc.stop();
          } catch {
            /* already stopped */
          }
          this.combatVoices.delete(farSrc);
        } else if (dist === 0 && oldest) {
          try {
            oldest.stop();
          } catch {
            /* already stopped */
          }
          this.combatVoices.delete(oldest);
        } else {
          return false;
        }
      }
    }
    const t = ctx.currentTime + (o.delay ?? 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    if (o.rate) src.playbackRate.value = o.rate;
    const g = ctx.createGain();
    g.gain.value = vol;
    src.connect(g);
    let head: AudioNode = g;
    const lpMul = o.lpMul ?? 1;
    if (dist > 1 || lpMul < 0.99) {
      const f = (dist > 1 ? 16000 * Math.pow(850 / 16000, Math.min(dist, 100) / 100) : 16000) * lpMul;
      if (f < 15000) {
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = f;
        g.connect(lp);
        head = lp;
      }
    }
    if (pan) {
      const p = ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, pan));
      head.connect(p);
      p.connect(dest);
    } else {
      head.connect(dest);
    }
    const conv = o.indoor ? this.wetIn : this.wetOut;
    if (o.wet && o.wet > 0.001 && conv) {
      const wg = ctx.createGain();
      wg.gain.value = o.wet;
      src.connect(wg);
      wg.connect(conv);
    }
    src.start(t);
    if (combat && !priority) {
      this.combatVoices.set(src, { dist });
      src.onended = () => this.combatVoices.delete(src);
    }
    return true;
  }

  /** Noise burst through a filter — synth fallback/UI texture only. */
  private warT = 4;

  /** Distant battle ambience: far-off gunfire bursts and artillery, all match. */
  warAmbience(dt: number) {
    if (!this.ctx || !this.enabled || this.ctx.state !== "running") return;
    this.warT -= dt;
    if (this.warT <= 0) {
      this.warT = 3.5 + Math.random() * 6;
      const pan = Math.random() * 1.6 - 0.8;
      if (Math.random() < 0.65) {
        const shots = 4 + Math.floor(Math.random() * 7);
        for (let i = 0; i < shots; i++) this.play("gun_ar", 0.11, pan, { dist: 100, delay: i * 0.095, rate: 0.9, combat: false });
      } else this.play("explosion_far", 0.22, pan, { dist: 80, combat: false });
    }
  }

  private burst(o: Burst) {
    if (!this.ctx || !this.noise || !this.enabled || !this.sfxBus) return;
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
    if (o.pan && this.ctx.createStereoPanner) {
      const p = this.ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, o.pan));
      g.connect(p);
      p.connect(this.sfxBus);
    } else {
      g.connect(this.sfxBus);
    }
    src.start(t, Math.random());
    src.stop(t + o.dur + 0.05);
  }

  /** Oscillator tick for UI stingers/fallbacks (fixed pitch unless `to`). */
  private tone(o: Tone) {
    if (!this.ctx || !this.enabled || !this.sfxBus) return;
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
    if (o.pan && this.ctx.createStereoPanner) {
      const p = this.ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, o.pan));
      g.connect(p);
      p.connect(this.sfxBus);
    } else {
      g.connect(this.sfxBus);
    }
    osc.start(t);
    osc.stop(t + o.dur + 0.05);
  }

  /* ------------------------------------------------------------- weapons */

  /**
   * Baked gunshot sample per weapon class, with per-shot playback-rate and
   * gain jitter. Own shots (dist 0) layer the mechanical bolt click and a
   * right-panned casing drop. Falls back to a noise-only synth shot while
   * samples are still streaming in.
   */
  shot(kind: WeaponId, vol = 1, pan = 0, dist = 0, indoor = false, suppressed = false) {
    if (!this.ctx || vol < 0.02) return;
    const slot = suppressed ? SUPPRESSED_SAMPLE : WEAPON_SAMPLES[kind];
    const rate = (0.96 + Math.random() * 0.08) * (suppressed ? 1 : WEAPON_PITCH[kind]);
    const gainJit = 0.94 + Math.random() * 0.12;
    const played = this.play(slot, vol * 0.95 * gainJit, pan, {
      dist,
      rate,
      indoor,
      wet: indoor ? 0.22 : 0.1,
      combat: true,
      lpMul: suppressed ? 0.6 : WEAPON_LP[kind],
    });
    if (!played) {
      if (!this.enabled || this.ctx.state !== "running") return;
      const f = FALLBACK_GUNS[kind];
      const rolloff = dist > 18 ? Math.max(0.25, 1 - dist / 160) : 1;
      this.burst({ dur: f.crackDur, gain: 0.7 * vol * rolloff, freq: f.crack, type: "highpass", pan });
      this.burst({ dur: f.bodyDur, gain: 0.55 * vol * rolloff, freq: f.body, type: "bandpass", q: 0.9, pan });
      this.tone({ freq: 58, dur: 0.09, gain: 0.28 * vol, pan });
    }
  }

  /* -------------------------------------------------------- combat feedback */

  hit() {
    if (!this.play("hit_flesh", 0.5, 0, { combat: true })) {
      this.tone({ freq: 1700, dur: 0.04, gain: 0.12, type: "square" });
    }
  }

  headshot() {
    if (!this.play("hit_headshot", 0.65, 0, { combat: true })) {
      this.tone({ freq: 2500, dur: 0.18, gain: 0.14 });
      this.burst({ dur: 0.05, gain: 0.22, freq: 4000, type: "highpass" });
    }
  }

  kill() {
    if (!this.play("kill_confirm", 0.7, 0, { combat: true })) {
      this.tone({ freq: 660, dur: 0.09, gain: 0.18, type: "triangle", delay: 0.05 });
      this.tone({ freq: 990, dur: 0.14, gain: 0.18, type: "triangle", delay: 0.13 });
    }
  }

  /** squad-wipe / eliminated sting */
  stinger() {
    if (!this.play("squad_wipe", 0.85, 0, { combat: true })) {
      this.tone({ freq: 220, dur: 0.16, gain: 0.2, type: "triangle" });
      this.tone({ freq: 196, dur: 0.16, gain: 0.2, type: "triangle", delay: 0.15 });
      this.tone({ freq: 147, dur: 0.45, gain: 0.22, type: "triangle", delay: 0.3 });
    }
  }

  hurt() {
    this.tone({ freq: 120, dur: 0.16, gain: 0.42 });
    this.burst({ dur: 0.12, gain: 0.28, freq: 600 });
  }

  whiz(pan: number) {
    this.burst({ dur: 0.16, gain: 0.16, freq: 3800, sweep: 900, type: "bandpass", q: 5, pan });
  }

  /** bright metallic tick when a shot lands on armor plating */
  armorHit() {
    if (!this.play("hit_armor", 0.55, 0, { combat: true })) {
      this.tone({ freq: 2100, dur: 0.045, gain: 0.12, type: "square" });
      this.burst({ dur: 0.04, gain: 0.14, freq: 5200, type: "highpass" });
    }
  }

  /** ceramic/metallic crack of a plate shattering */
  armorBreak(vol = 1, pan = 0) {
    if (vol < 0.03) return;
    if (!this.play("armor_break", vol * 0.9, pan, { combat: true })) {
      this.burst({ dur: 0.16, gain: 0.45 * vol, freq: 3400, sweep: 500, type: "bandpass", q: 1.2, pan });
      this.burst({ dur: 0.3, gain: 0.12 * vol, freq: 900, sweep: 300, delay: 0.05, pan });
    }
  }

  /* ------------------------------------------------------------- actions */

  /** Battle-royale plate sequence: velcro rip (pull), ceramic thud (shove), metallic lock tick. */
  plateSfx(phase: "pull" | "shove" | "plateInserted") {
    if (phase === "pull") {
      if (!this.play("plate_pull", 0.7, 0, {})) this.burst({ dur: 0.16, gain: 0.18, freq: 1900, sweep: 3400, type: "bandpass", q: 1.4 });
    } else if (phase === "shove") {
      if (!this.play("plate_shove", 0.7, 0, {})) {
        this.tone({ freq: 150, dur: 0.13, gain: 0.34, type: "triangle" });
        this.burst({ dur: 0.09, gain: 0.12, freq: 700, sweep: 240 });
      }
    } else {
      this.plateLock();
    }
  }

  private plateLock() {
    if (!this.play("plate_lock", 0.7, 0, {})) {
      this.tone({ freq: 1100, dur: 0.07, gain: 0.14, type: "sine" });
      this.burst({ dur: 0.05, gain: 0.08, freq: 3200, type: "highpass" });
    }
  }

  /** stim jab: pressurized hiss + plunger click */
  stim() {
    if (!this.play("stim_inject", 0.75, 0, {})) {
      this.burst({ dur: 0.35, gain: 0.13, freq: 4200, type: "highpass" });
      this.tone({ freq: 1200, dur: 0.09, gain: 0.1, type: "square" });
    }
  }

  /** UAV online ping */
  uav() {
    if (!this.play("uav_ping", 0.7, 0, {})) {
      this.tone({ freq: 880, dur: 0.16, gain: 0.12, type: "sine" });
      this.tone({ freq: 1320, dur: 0.14, gain: 0.1, type: "sine", delay: 0.12 });
    }
  }

  plateStart() {
    if (!this.play("plate_pull", 0.55, 0, {})) {
      this.burst({ dur: 0.22, gain: 0.26, freq: 900, sweep: 2600, type: "bandpass", q: 2 });
    }
  }

  /** plate seats with a clunk and latch clicks */
  plateDone() {
    if (!this.play("plate_lock", 0.75, 0, {})) {
      this.tone({ freq: 220, dur: 0.1, gain: 0.26, type: "triangle" });
      this.burst({ dur: 0.05, gain: 0.26, freq: 2800, type: "highpass", delay: 0.02 });
    }
  }

  /** fabric whoosh as a slide launches */
  slide() {
    if (!this.play("slide_gravel", 0.9, 0, {})) {
      this.burst({ dur: 0.3, gain: 0.3, freq: 500, sweep: 1500, type: "bandpass", q: 1.5 });
    }
  }

  /**
   * Footstep sample (concrete/dirt) with per-step pitch variation and
   * alternating L/R feet for the player's own steps.
   */
  step(vol = 1, pan = 0, rate = 1, dirt = false, wet = false) {
    if (!this.ctx || !this.enabled) return;
    const side = pan ? 0 : (this.stepSide = -this.stepSide) * 0.16;
    const p = pan || side;
    const r = rate * (0.94 + Math.random() * 0.12);
    if (wet) {
      // wading splash: soft bandpassed noise wash + low plip (synth; no slot)
      this.burst({ dur: 0.16, gain: 0.11 * vol, freq: (2600 + Math.random() * 1200) * r, sweep: 700, type: "bandpass", q: 0.9, pan: p });
      this.tone({ freq: 300 * r, dur: 0.09, gain: 0.05 * vol, type: "triangle", pan: p });
      return;
    }
    if (this.play(dirt ? "footstep_dirt" : "footstep_concrete", vol * (dirt ? 0.3 : 0.22), p, { rate: r })) return;
    const f = 600 * r;
    this.burst({ dur: 0.07, gain: 0.055 * vol, freq: f, q: 0.7, pan: p });
    this.tone({ freq: 100 * rate, dur: 0.08, gain: 0.04 * vol, type: "triangle", pan: p });
  }

  /** Explosion: close bunker-cracker for near blasts, rolling far rumble otherwise. */
  boom(vol = 1, pan = 0) {
    if (vol < 0.02) return;
    const slot = vol >= 0.5 ? "explosion_close" : "explosion_far";
    if (this.play(slot, Math.min(1, vol) * 0.95, pan, { wet: 0.08, combat: true })) return;
    this.burst({ dur: 0.7, gain: 0.8 * vol, freq: 1400, sweep: 90, pan });
    this.tone({ freq: 48, dur: 0.6, gain: 0.6 * vol, type: "triangle", pan });
  }

  /** Tactical smoke deployment hiss (played once as the cloud bills out). */
  smokeHiss(vol = 1, pan = 0) {
    if (!this.play("smoke_hiss", vol * 0.8, pan, { wet: 0.06 })) {
      this.burst({ dur: 0.5, gain: 0.12 * vol, freq: 4200, type: "highpass", pan });
    }
  }

  land() {
    this.burst({ dur: 0.2, gain: 0.32, freq: 420 });
  }

  reload() {
    if (!this.play("reload_mag_out", 0.75, 0, {})) {
      this.burst({ dur: 0.05, gain: 0.24, freq: 2600, type: "highpass" });
      this.burst({ dur: 0.07, gain: 0.2, freq: 1400, type: "bandpass", delay: 0.28 });
    }
  }

  /** Magazine seats home (reload FSM phase trigger). */
  reloadMagIn() {
    if (!this.play("reload_mag_in", 0.8, 0, {})) {
      this.burst({ dur: 0.04, gain: 0.26, freq: 3200, type: "highpass" });
      this.tone({ freq: 300, dur: 0.06, gain: 0.13, type: "square", delay: 0.05 });
    }
  }

  /** Bolt/charging-handle snap (reload FSM phase trigger). */
  reloadBoltSfx() {
    if (!this.play("reload_bolt", 0.75, 0, {})) {
      this.burst({ dur: 0.05, gain: 0.24, freq: 2400, type: "highpass" });
    }
  }

  /** Molotov bottle shatter at the impact point (distance/pan attenuated). */
  molotovShatter(vol = 1, pan = 0, dist = 0) {
    if (!this.play("molotov_shatter", vol, pan, { dist, combat: true, lpMul: 0.9 })) {
      this.burst({ dur: 0.18, gain: 0.5 * vol, freq: 900, sweep: 300, type: "bandpass", pan });
    }
  }

  /** Flashbang pop (distance/pan attenuated). */
  flashBang(vol = 1, pan = 0, dist = 0) {
    if (!this.play("flash_bang", vol, pan, { dist, combat: true })) {
      this.burst({ dur: 0.12, gain: 0.6 * vol, freq: 4000, type: "highpass", pan });
    }
  }

  /** Temporary master lowpass muffle while flashbanged (rides the whole mix, recovers smoothly). */
  setMuffled(on: boolean) {
    this.muffleFlash = on; // flashbang whiteout wins over everything
    this.applyMuffle();
  }

  /** Critical-health tunnel hearing: distant world muffles to ~2.6 kHz. */
  setLowHp(on: boolean) {
    this.lowHpMuffle = on;
    this.applyMuffle();
  }

  private applyMuffle() {
    if (!this.ctx || !this.muffle) return;
    const f = this.muffleFlash ? 620 : this.lowHpMuffle ? 2600 : 18000;
    this.muffle.frequency.setTargetAtTime(f, this.ctx.currentTime, this.muffleFlash ? 0.03 : 0.35);
  }

  reloadDone() {
    if (this.play("reload_mag_in", 0.75, 0, {})) {
      this.play("reload_bolt", 0.7, 0, { delay: 0.13 });
      return;
    }
    this.burst({ dur: 0.04, gain: 0.26, freq: 3200, type: "highpass" });
    this.tone({ freq: 300, dur: 0.06, gain: 0.13, type: "square", delay: 0.05 });
  }

  empty() {
    if (!this.play("bolt_click", 0.55, 0, { rate: 0.82 })) {
      this.burst({ dur: 0.03, gain: 0.22, freq: 3500, type: "highpass" });
    }
  }

  swap() {
    if (!this.play("weapon_swap", 0.6, 0, {})) {
      this.burst({ dur: 0.09, gain: 0.16, freq: 1800, type: "bandpass" });
    }
  }

  pickup() {
    this.tone({ freq: 660, dur: 0.09, gain: 0.16, type: "triangle" });
    this.tone({ freq: 990, dur: 0.12, gain: 0.15, type: "triangle", delay: 0.08 });
  }

  /** Contextual ping chirp; double-tap danger marks get a sharper two-note alarm. */
  ping(danger = false) {
    if (this.play(danger ? "ping_enemy" : "ping_normal", danger ? 0.6 : 0.55, 0, {})) return;
    if (danger) {
      this.tone({ freq: 880, dur: 0.07, gain: 0.14, type: "square" });
      this.tone({ freq: 660, dur: 0.1, gain: 0.12, type: "square", delay: 0.07 });
    } else {
      this.tone({ freq: 1320, dur: 0.07, gain: 0.11, type: "sine" });
    }
  }

  /* ---------------------------------------------------------------- glass */

  /** Layered shatter with crystalline shard pings (baked sample). */
  glass(vol = 1, pan = 0) {
    if (vol < 0.03) return;
    if (!this.play("glass_shatter", vol * 0.9, pan, { wet: 0.06 })) {
      this.burst({ dur: 0.11, gain: 0.4 * vol, freq: 4200, sweep: 1200, type: "highpass", pan });
      this.tone({ freq: 2900, dur: 0.09, gain: 0.14 * vol, type: "triangle", pan });
    }
  }

  /** Stage-1 crack "tink": one sharp tick + a bright ringing partial. */
  glassCrack(vol = 1, pan = 0) {
    if (vol < 0.03) return;
    if (!this.play("glass_crack", vol * 0.8, pan, {})) {
      this.burst({ dur: 0.045, gain: 0.26 * vol, freq: 4600, type: "highpass", pan });
      this.tone({ freq: 3600, dur: 0.07, gain: 0.12 * vol, type: "sine", pan });
    }
  }

  /** Tiny crunch tick when a boot lands on shattered floor flakes. */
  glassTick(vol = 1, pan = 0) {
    if (vol < 0.03) return;
    if (!this.play("glass_crack", vol * 0.4, pan, { rate: 1.35 })) {
      this.burst({ dur: 0.03, gain: 0.12 * vol, freq: 5200, type: "bandpass", q: 7, pan });
    }
  }

  /* ---------------------------------------------------------------- loops */

  /**
   * Looped toxic-gas hiss/wind: band-passed noise whose gain follows the
   * caller's 0..1 gas proximity (0 = silent). Created lazily after unlock.
   */
  gasHiss(level: number) {
    if (!this.ctx || !this.sfxBus || !this.noise) return;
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
      this.gasGain.connect(this.sfxBus);
      src.start(0, 0.7);
    }
    const v = clamp01(level) * 0.13;
    if (Math.abs(v - this.gasLevel) < 0.008) return;
    this.gasGain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.45);
    this.gasLevel = v;
  }

  /** Shared persistent-loop plumbing: one looping source per named bed, gain/pan-smoothed. */
  private loopBed(slot: string, level: number, pan: number, key: string, max = 0.5, rate = 1) {
    if (!this.ctx || !this.sfxBus) return;
    const buf = this.samples.get(slot);
    if (!buf) return;
    const ctx = this.ctx;
    let bed = this.beds.get(key);
    if (!bed) {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const p = ctx.createStereoPanner();
      src.connect(gain);
      gain.connect(p);
      p.connect(this.sfxBus);
      src.start();
      bed = { gain, pan: p, level: 0, panVal: 99, max, src, rate };
      this.beds.set(key, bed);
    }
    bed.max = max;
    if (Math.abs(rate - bed.rate) > 0.02) {
      bed.src.playbackRate.setTargetAtTime(rate, ctx.currentTime, 0.15);
      bed.rate = rate;
    }
    const p = Math.max(-1, Math.min(1, pan));
    const lv = clamp01(level) * max;
    if (Math.abs(lv - bed.level) < 0.008 && Math.abs(p - bed.panVal) < 0.03) return;
    bed.gain.gain.setTargetAtTime(lv, ctx.currentTime, 0.25);
    bed.pan.pan.setTargetAtTime(p, ctx.currentTime, 0.2);
    bed.level = lv;
    bed.panVal = p;
  }

  /** Match teardown: silence every persistent bed + vehicle loop (no stuck hiss/hum in menus). */
  resetBeds() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    for (const bed of this.beds.values()) {
      bed.gain.gain.setTargetAtTime(0, t, 0.08);
      bed.level = 0;
    }
    this.muffleFlash = false;
    this.lowHpMuffle = false;
    this.applyMuffle();
    if (this.gasGain) {
      this.gasGain.gain.setTargetAtTime(0, t, 0.08);
      this.gasLevel = 0;
    }
    if (this.windGain) {
      this.windGain.gain.setTargetAtTime(0, t, 0.08);
      this.windLevel = 0;
    }
    if (this.engOwn) this.stopEngineLoops(this.engOwn);
    if (this.engFar) this.stopEngineLoops(this.engFar);
  }

  /** Crackling fire bed (nearest burning vehicle wreck), level 0..1. */
  fireLoop(level: number, pan = 0) {
    this.loopBed("fire_loop", level, pan, "fire", 0.5);
  }

  /** Supply-crate hum bed (nearest unopened crate), level 0..1. */
  crateHum(level: number, pan = 0) {
    this.loopBed("crate_hum", level, pan, "crate", 0.35);
  }

  /** Zipline/ascender/balloon motor bed: level 0..1, playback rate tracks ride speed. */
  zipMotor(level: number, pan = 0, rate = 1) {
    this.loopBed("zip_motor_loop", level, pan, "zipMotor", 0.55, rate);
  }

  /** Freight train rolling bed (locomotive): level 0..1 by distance (<=120 m), rate tracks speed. */
  trainChug(level: number, pan = 0, rate = 1) {
    this.loopBed("train_chug_loop", level, pan, "train", 0.62, rate);
  }

  /** Waterfall roar bed (cliff falls): level 0..1 by distance (<=110 m). */
  waterfall(level: number, pan = 0) {
    this.loopBed("waterfall_loop", level, pan, "falls", 0.85);
  }

  /** Plaza fountain splash bed: level 0..1 by distance (<=55 m). */
  fountain(level: number, pan = 0) {
    this.loopBed("fountain_loop", level, pan, "fountain", 0.5);
  }

  /** Multi-tone air horn blast (vol/pan/dist from the locomotive). */
  trainHorn(vol = 1, pan = 0, dist = 0) {
    if (!this.play("train_horn", vol, pan, { dist })) {
      this.burst({ dur: 0.9, gain: 0.25 * vol, freq: 233, sweep: 180, type: "bandpass", q: 1.2, pan });
    }
  }

  /** Tire ba-dump crossing steel rails + wooden ties (vol by impact). */
  railClunk(vol = 1, pan = 0) {
    if (!this.play("rail_crossing_clunk", vol, pan)) {
      this.burst({ dur: 0.22, gain: 0.3 * vol, freq: 320, sweep: 130, type: "lowpass", q: 0.8, pan });
    }
  }

  /** Crossing warning bell bed (per-crossing key; level 0 when the train clears). */
  crossingBell(idx: number, level: number, pan = 0) {
    this.loopBed("crossing_bell_loop", level, pan, `bell${idx}`, 0.5);
  }

  /** Frag pin pull + spoon spring (cook start). */
  pinPull() {
    if (!this.play("pin_pull", 0.85)) { this.tone({ freq: 3400, dur: 0.05, gain: 0.12, type: "square" }); }
  }

  /** Hard shell clink on concrete/wall bounce (vol/pan spatial). */
  bounceClink(vol = 0.6, pan = 0) {
    if (!this.play("grenade_bounce", vol, pan)) this.burst({ dur: 0.06, gain: 0.2 * vol, freq: 2600, type: "bandpass", q: 2 });
  }

  /** Accelerating detonator piezo chirp (sticky charge countdown). */
  stickyBeep(vol = 0.7, pan = 0) {
    if (!this.play("sticky_beep", vol, pan)) this.tone({ freq: 2350, dur: 0.05, gain: 0.12 * vol, type: "square", pan });
  }

  /** Warning chirp before remote C4 detonation (0.35 s lead). */
  c4Beep(vol = 0.8, pan = 0) {
    this.tone({ freq: 1900, dur: 0.07, gain: 0.16 * vol, type: "square", pan });
    this.tone({ freq: 1900, dur: 0.07, gain: 0.16 * vol, type: "square", pan, delay: 0.11 });
  }

  /** Concrete drill burrow whine at stick point (vol/pan spatial). */
  drillBurrow(vol = 0.8, pan = 0) {
    if (!this.play("drill_burrow", vol, pan)) this.burst({ dur: 0.9, gain: 0.18 * vol, freq: 1400, type: "bandpass", q: 1.2 });
  }

  /** Thermite burn bed (per-charge key; level 0 silences). */
  thermiteBed(key: string, level: number, pan = 0) {
    this.loopBed("thermite_burn_loop", level, pan, key, 0.55);
  }

  /** Pulse Scan sonar sweep + lock chime (vol/pan spatial). */
  pulseScan(vol = 0.85, pan = 0) {
    if (!this.play("pulse_scan", vol, pan)) this.tone({ freq: 980, dur: 0.2, gain: 0.12 * vol, type: "sine", pan });
  }

  /** Concussion crack (synth bed under the visual flash). */
  stunBlast(vol = 0.8, pan = 0) {
    this.burst({ dur: 0.22, gain: 0.3 * vol, freq: 900, sweep: 220, type: "lowpass", q: 0.7, pan });
    this.tone({ freq: 140, dur: 0.18, gain: 0.14 * vol, pan });
  }

  /** Sharp mine trigger click (spring release). */
  mineTrigger(vol = 0.8, pan = 0) {
    this.tone({ freq: 2900, dur: 0.03, gain: 0.2 * vol, type: "square", pan });
    this.burst({ dur: 0.05, gain: 0.18 * vol, freq: 3800, type: "highpass", pan });
  }

  /** Tear-gas cough (short dry burst pair, synth). */
  cough() {
    this.burst({ dur: 0.09, gain: 0.16, freq: 700, sweep: 300, type: "bandpass", q: 1 });
    this.burst({ dur: 0.07, gain: 0.2, freq: 550, sweep: 260, type: "bandpass", q: 1, delay: 0.13 });
  }

  /** Machined steel detent click (hybrid flip / thermal toggle). */
  opticToggle() {
    if (!this.play("optic_toggle", 0.8)) this.burst({ dur: 0.08, gain: 0.25, freq: 3200, sweep: 1800, type: "bandpass", q: 1.6 });
  }

  /** Knurled zoom-ring ratchet (variable magnification snap). */
  opticZoom() {
    if (!this.play("optic_zoom", 0.85)) this.burst({ dur: 0.14, gain: 0.2, freq: 2200, sweep: 1500, type: "bandpass", q: 1.4 });
  }

  /** Quiet focused inhale as breath-hold steady aim engages. */
  breathHold() {
    if (!this.play("breath_hold", 0.7)) this.burst({ dur: 0.4, gain: 0.05, freq: 900, type: "bandpass", q: 0.7 });
  }

  /** Rangefinder lock confirmation beep (ballistic smart scope). */
  rangeZero() {
    if (!this.play("ping_enemy", 0.5)) this.tone({ freq: 1560, dur: 0.09, gain: 0.16 });
  }

  /** Air-brake screech + release hiss (vol/pan/dist from the locomotive). */
  trainBrakeSfx(vol = 1, pan = 0, dist = 0) {
    if (!this.play("train_brake", vol, pan, { dist })) {
      this.burst({ dur: 0.6, gain: 0.2 * vol, freq: 2600, sweep: 1500, type: "bandpass", q: 5, pan });
    }
  }

  /** Falling mortar shell scream (vol/pan/dist from the shell). */
  mortarWhistle(vol = 1, pan = 0, dist = 0) {
    if (!this.play("mortar_whistle", vol, pan, { dist })) {
      this.burst({ dur: 0.7, gain: 0.3 * vol, freq: 2600, sweep: 700, type: "bandpass", q: 6, pan });
    }
  }

  /** Mortar shell concussion (vol/pan/dist from the impact). */
  mortarImpact(vol = 1, pan = 0, dist = 0) {
    if (!this.play("mortar_impact", vol, pan, { dist })) {
      this.burst({ dur: 0.7, gain: 0.55 * vol, freq: 150, type: "lowpass", pan });
    }
  }

  /** Loadout canister pop + smoke hiss (vol/pan/dist from the marker). */
  loadoutFlare(vol = 1, pan = 0, dist = 0) {
    if (!this.play("loadout_flare", vol, pan, { dist })) {
      this.burst({ dur: 0.9, gain: 0.14 * vol, freq: 3200, type: "highpass", pan });
    }
  }

  /** Armored crate slam (vol/pan/dist from the touchdown). */
  loadoutLand(vol = 1, pan = 0, dist = 0) {
    if (!this.play("loadout_land", vol, pan, { dist })) {
      this.burst({ dur: 0.45, gain: 0.6 * vol, freq: 160, type: "lowpass", pan });
    }
  }

  /** Headset static click-burst that prefaces streak radio banners. */
  radioSquelch(vol = 0.8) {
    if (!this.play("radio_squelch", vol, 0, {})) {
      this.burst({ dur: 0.18, gain: 0.25 * vol, freq: 2800, type: "bandpass", q: 1.2 });
    }
  }

  /** Counter-radar drone twin-rotor hum bed (level 0..1, spatial pan). */
  droneHum(level: number, pan = 0) {
    this.loopBed("drone_hum_loop", level, pan, "droneHum", 0.4);
  }

  /** Carabiner clack on cable attach (vol by proximity, audible ≤35 m). */
  zipAttach(vol = 1, pan = 0, dist = 0) {
    this.play("zip_attach", vol, pan, { dist });
  }

  /** Harness snap + air burst on detach. */
  zipDetach(vol = 1, pan = 0, dist = 0) {
    this.play("zip_detach", vol, pan, { dist });
  }

  /* ------------------------------------------------------- infil beds */

  /** Cargo-bay interior drone while the intro cinematic plays. */
  planeInterior(level: number) {
    this.loopBed("plane_interior_loop", level, 0, "planeIn", 0.5);
  }

  /** External turboprop wash; driven by distance to the transport. */
  planeExterior(level: number) {
    this.loopBed("plane_exterior_loop", level, 0, "planeOut", 0.55);
  }

  /** Ram-air canopy canvas flutter while under canopy. */
  chuteFlutter(level: number) {
    this.loopBed("chute_flutter_loop", level, 0, "flutter", 0.4);
  }

  /**
   * Freefall wind rush: gain + lowpass cutoff both track the real sink
   * speed, so a dive screams and a glide just breathes.
   */
  skydiveWind(level: number, cutoffHz = 900) {
    if (!this.ctx || !this.sfxBus) return;
    const buf = this.samples.get("skydive_wind_loop");
    if (!buf) return;
    const ctx = this.ctx;
    if (!this.windGain) {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const f = ctx.createBiquadFilter();
      f.type = "lowpass";
      f.frequency.value = cutoffHz;
      f.Q.value = 0.4;
      const g = ctx.createGain();
      g.gain.value = 0;
      src.connect(f);
      f.connect(g);
      g.connect(this.sfxBus);
      src.start();
      this.windGain = g;
      this.windFilter = f;
    }
    const lv = clamp01(level) * 0.6;
    if (Math.abs(lv - this.windLevel) > 0.01) {
      this.windGain.gain.setTargetAtTime(lv, ctx.currentTime, 0.12);
      this.windLevel = lv;
    }
    this.windFilter?.frequency.setTargetAtTime(Math.max(240, Math.min(4200, cutoffHz)), ctx.currentTime, 0.15);
  }

  /** Rear ramp hydraulics driving down (intro cinematic). */
  rampHydraulic() {
    if (!this.play("ramp_hydraulic", 0.9, 0, {})) {
      this.burst({ dur: 0.5, gain: 0.16, freq: 900, type: "bandpass", q: 6 });
    }
  }

  /** Green-light jump klaxon. */
  jumpHorn() {
    if (!this.play("jump_horn", 1, 0, {})) {
      this.tone({ freq: 430, dur: 0.8, gain: 0.22, type: "square" });
    }
  }

  /** Canopy inflation snap-whhoosh on deploy / re-deploy. */
  chuteOpen() {
    if (!this.play("chute_open", 0.95, 0, {})) {
      this.burst({ dur: 0.3, gain: 0.4, freq: 1200, type: "bandpass" });
    }
  }

  /** Harness release click-snap when cutting the canopy away (C). */
  chuteCut() {
    if (!this.play("chute_cut", 0.9, 0, {})) {
      this.burst({ dur: 0.05, gain: 0.3, freq: 2600, type: "highpass" });
    }
  }

  /** Detention gate buzzer klaxon (duel start). */
  arenaBuzzer() {
    if (!this.play("arena_buzzer", 1, 0, {})) {
      this.burst({ dur: 0.5, gain: 0.35, freq: 620, type: "bandpass", q: 1.6 });
    }
  }

  /** Duel victory percussion sting. */
  arenaWin() {
    if (!this.play("arena_win", 1, 0, {})) {
      this.burst({ dur: 0.4, gain: 0.4, freq: 200, type: "lowpass" });
    }
  }

  /** Sixth Sense off-screen threat pulse (directional, deliberately quiet). */
  alertSense(pan = 0) {
    if (!this.play("alert_sense", 0.5, pan, {})) {
      this.burst({ dur: 0.18, gain: 0.12, freq: 210, type: "bandpass", q: 1.2 });
    }
  }

  /** Bio-Scanner sweep pulse (every 2.4 s cycle while raised). */
  scannerSweep() {
    if (!this.play("scanner_sweep", 0.55, 0, {})) {
      this.burst({ dur: 0.12, gain: 0.1, freq: 720, type: "bandpass", q: 2.5 });
    }
  }

  /** Bio-Scanner contact chirp (twin rising blip). */
  scannerPing() {
    if (!this.play("scanner_ping", 0.7, 0, {})) {
      this.burst({ dur: 0.1, gain: 0.16, freq: 1560, type: "bandpass", q: 4 });
    }
  }

  /** Silent Step activation inhale/whoosh. */
  silentStepOn() {
    if (!this.play("silent_step_on", 0.8, 0, {})) {
      this.burst({ dur: 0.35, gain: 0.18, freq: 320, type: "bandpass", q: 0.8 });
    }
  }

  /** Interceptor Pod tripod click-lock. */
  podDeploy() {
    if (!this.play("pod_deploy", 0.85, 0, {})) {
      this.burst({ dur: 0.08, gain: 0.25, freq: 1500, type: "bandpass", q: 2 });
    }
  }

  /** Interceptor Pod mid-air zap (positional). */
  podIntercept(vol = 0.8, pan = 0) {
    if (!this.play("pod_intercept", vol, pan, {})) {
      this.burst({ dur: 0.1, gain: 0.3 * vol, freq: 2600, type: "highpass" });
    }
  }

  /** Munitions Crate heavy steel thud. */
  crateDeploy() {
    if (!this.play("crate_deploy", 0.9, 0, {})) {
      this.burst({ dur: 0.25, gain: 0.4, freq: 180, type: "lowpass" });
    }
  }

  /** Urgent metallic chirp: arena closed / surge disabled. */
  redeployAlert() {
    if (!this.play("redeploy_alert", 0.95, 0, {})) {
      this.burst({ dur: 0.3, gain: 0.3, freq: 1800, type: "bandpass", q: 3 });
    }
  }

  /** Critical-health breathing bed: ragged breaths over a deep heartbeat. */
  lowHpBreath(level: number) {
    this.loopBed("low_hp_breath_loop", level, 0, "lowhp", 0.8);
  }

  /** Synthetic heartbeat: lub-dub thump pair for critical health (<25 HP). */
  heartbeat(vol = 1) {
    this.tone({ freq: 66, to: 40, dur: 0.14, gain: 0.5 * vol });
    this.tone({ freq: 58, to: 36, dur: 0.12, gain: 0.34 * vol, delay: 0.19 });
  }

  /** Relieved exhale when health climbs back above the danger line. */
  breathRecover() {
    if (!this.play("breath_recover", 0.9, 0, {})) {
      this.burst({ dur: 0.4, gain: 0.18, freq: 700, sweep: 220, type: "bandpass", q: 1 });
    }
  }

  /** Self-revive syringe hold loop (hiss + heartbeat bed), on/off. */
  setSelfRevive(on: boolean) {
    this.loopBed("self_revive_loop", on ? 1 : 0, 0, "revive", 0.55);
  }

  /** Crisp cash-bundle rustle + chime (own pickup). */
  cashPickup() {
    if (!this.play("cash_pickup", 0.9, 0, {})) {
      this.burst({ dur: 0.14, gain: 0.3, freq: 3200, type: "highpass" });
    }
  }

  /** Buy Station terminal confirm (double-beep + latch). */
  buyConfirm() {
    if (!this.play("buy_confirm", 0.9, 0, {})) {
      this.burst({ dur: 0.12, gain: 0.25, freq: 1900, type: "bandpass", q: 6 });
    }
  }

  /** Contract radio accept (static burst + tactical tone). */
  contractAccept() {
    if (!this.play("contract_accept", 0.95, 0, {})) {
      this.burst({ dur: 0.2, gain: 0.3, freq: 1500, type: "bandpass", q: 1.2 });
    }
  }

  /** Contract payout confirmation chord. */
  contractComplete() {
    if (!this.play("contract_complete", 0.95, 0, {})) {
      this.burst({ dur: 0.4, gain: 0.25, freq: 500, type: "bandpass", q: 1.5 });
    }
  }

  /** Twin-jet doppler flyby roar (vol/pan from the strike corridor). */
  jetFlyby(vol = 1, pan = 0, dist = 0) {
    if (!this.play("jet_flyby", vol, pan, { dist })) {
      this.burst({ dur: 1.6, gain: 0.4 * vol, freq: 700, type: "bandpass", q: 0.8, pan });
    }
  }

  /** Rotary cannon BRRRT + valley thunder (vol/pan from the impacts). */
  airstrikeBrrrt(vol = 1, pan = 0, dist = 0) {
    if (!this.play("airstrike_brrrt", vol, pan, { dist })) {
      this.burst({ dur: 0.9, gain: 0.5 * vol, freq: 240, type: "lowpass", pan });
    }
  }

  /** Throwing-knife release (own throw, full volume). */
  knifeThrow() {
    if (!this.play("knife_throw", 1, 0, {})) {
      this.burst({ dur: 0.16, gain: 0.3, freq: 2100, type: "bandpass", q: 1.2 });
    }
  }

  /** Wet blade-into-flesh thud (vol/pan from the hit point). */
  knifeImpactFlesh(vol = 1, pan = 0, dist = 0) {
    if (!this.play("knife_impact_flesh", vol, pan, { dist })) {
      this.burst({ dur: 0.12, gain: 0.4 * vol, freq: 380, pan });
    }
  }

  /** Metallic ricochet/embed ting off a hard surface. */
  knifeImpactHard(vol = 1, pan = 0, dist = 0) {
    if (!this.play("knife_impact_hard", vol, pan, { dist })) {
      this.burst({ dur: 0.2, gain: 0.3 * vol, freq: 3800, type: "bandpass", q: 8, pan });
    }
  }

  /** Quiet steel shing when a knife is recovered off the ground. */
  knifePickup() {
    if (!this.play("knife_pickup", 0.8, 0, {})) {
      this.burst({ dur: 0.1, gain: 0.18, freq: 5200, type: "bandpass", q: 9 });
    }
  }

  /** Gun-butt / blade swing whoosh. */
  meleeSwing() {
    if (!this.play("melee_swing", 0.95, 0, {})) {
      this.burst({ dur: 0.16, gain: 0.3, freq: 800, type: "lowpass" });
    }
  }

  /** Blunt stock crunch on melee impact (own hit or nearby). */
  meleeHit(vol = 1, pan = 0, dist = 0) {
    if (!this.play("melee_hit", vol, pan, { dist })) {
      this.burst({ dur: 0.18, gain: 0.5 * vol, freq: 300, pan });
    }
  }

  /** Weighty infil touchdown: boots, dirt/concrete and gear rattle. */
  landHeavy(vol = 1, pan = 0, dist = 0) {
    if (!this.play("land_heavy", vol, pan, { dist })) {
      this.burst({ dur: 0.2, gain: 0.32 * vol, freq: 420, pan });
    }
  }

  /* ---------------------------------------------------------------- doors */

  /** Sprint-burst door: wood crack + latch snap. */
  doorBurst(pan = 0, vol = 0.9) {
    if (!this.play("door_bash", vol, pan, { combat: true })) {
      this.burst({ dur: 0.16, gain: 0.45, freq: 900, sweep: 220, pan });
      this.burst({ dur: 0.05, gain: 0.25, freq: 2800, type: "highpass", delay: 0.02, pan });
    }
  }

  /** Quiet hinge sweep when a door is eased open/closed (not when bashed). */
  doorCreak(vol = 0.8, pan = 0, steel = false) {
    if (!this.play("door_open", vol * 0.55, pan, { rate: steel ? 1.06 : 0.94 })) {
      this.burst({ dur: 0.34, gain: 0.09 * vol, freq: steel ? 900 : 480, sweep: steel ? 1500 : 300, type: "bandpass", q: 7, pan });
    }
  }

  /** Tire blowout: sharp crack + rushing air. */
  tirePop(vol = 1, pan = 0) {
    if (!this.play("tire_pop", vol, pan, { combat: true })) {
      this.burst({ dur: 0.08, gain: 0.4 * vol, freq: 2600, type: "highpass", pan });
      this.burst({ dur: 0.28, gain: 0.25 * vol, freq: 1100, sweep: 250, type: "bandpass", q: 1, pan });
    }
  }

  /** Driving on a flat: rubber-flop + rim-scrape loop; level follows speed. */
  tireFlat(level: number, pan = 0) {
    this.loopBed("tire_flat_loop", level, pan, "tireflat", 0.45);
  }

  /** Bullet/explosion strike on a door: woody thock-crack or hollow steel clang. */
  doorHit(steel: boolean, vol = 1, pan = 0) {
    if (steel) {
      this.tone({ freq: 210, dur: 0.14, gain: 0.24 * vol, type: "square", pan });
      this.burst({ dur: 0.14, gain: 0.14 * vol, freq: 2400, type: "bandpass", q: 3, pan });
      this.burst({ dur: 0.05, gain: 0.26 * vol, freq: 3200, type: "highpass", pan });
    } else {
      this.tone({ freq: 110, dur: 0.1, gain: 0.3 * vol, type: "triangle", pan });
      this.burst({ dur: 0.09, gain: 0.36 * vol, freq: 750, sweep: 260, pan });
      this.burst({ dur: 0.04, gain: 0.2 * vol, freq: 2600, type: "highpass", pan });
    }
  }

  /** Latch kick: a closed door rattled ajar by a near-lock hit. */
  doorKick(vol = 0.9, pan = 0) {
    this.burst({ dur: 0.13, gain: 0.38 * vol, freq: 520, sweep: 180, pan });
    this.tone({ freq: 85, dur: 0.12, gain: 0.28 * vol, type: "triangle", pan });
  }

  /** Door blown off its hinges: frame crack, slab crash, debris ticks. */
  doorCrunch(vol = 1, pan = 0) {
    if (!this.play("door_bash", vol * 0.95, pan, { rate: 0.82, combat: true })) {
      this.burst({ dur: 0.5, gain: 0.65 * vol, freq: 340, sweep: 90, pan });
    }
    this.burst({ dur: 0.4, gain: 0.3 * vol, freq: 300, sweep: 90, pan });
  }

  /* ------------------------------------------------------------- vehicles */

  /** Car door slam (enter/exit). */
  carDoor(vol = 1, pan = 0) {
    if (!this.play("car_door", vol * 0.85, pan, {})) {
      this.burst({ dur: 0.09, gain: 0.3 * vol, freq: 300, pan });
    }
  }

  /** Hard vehicle impact. */
  carCrash(vol = 1, pan = 0) {
    if (!this.play("car_crash", Math.min(1, vol) * 0.9, pan, { combat: true })) {
      this.burst({ dur: 0.25, gain: 0.5 * vol, freq: 500, sweep: 120, pan });
      this.burst({ dur: 0.12, gain: 0.3 * vol, freq: 3000, type: "highpass", pan });
    }
  }

  /** Supply crate lid thrown open. */
  crateOpen(vol = 1, pan = 0) {
    if (!this.play("crate_open", vol * 0.9, pan, { wet: 0.05 })) {
      this.burst({ dur: 0.12, gain: 0.3 * vol, freq: 600, sweep: 200, pan });
      this.burst({ dur: 0.05, gain: 0.2 * vol, freq: 2400, type: "highpass", delay: 0.03, pan });
    }
  }

  private ensureVoice(idx: number): EngineVoice | null {
    if (!this.ctx || !this.vehBus) return null;
    let v = idx === 0 ? this.engOwn : this.engFar;
    if (v) return v;
    const ctx = this.ctx;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const pan = ctx.createStereoPanner();
    gain.connect(pan);
    pan.connect(this.vehBus);
    const crackle = ctx.createGain();
    crackle.gain.value = 1;
    crackle.connect(gain);
    v = {
      gain, pan, crackle,
      idle: null, rev: null, atv: null, skid: null, skidPan: null,
      kind: "",
      eng01: 0.22, gear: 1, prevLoad: 0, crackleUntil: 0, dipUntil: 0, lastVol: 0,
    };
    if (idx === 0) this.engOwn = v;
    else this.engFar = v;
    return v;
  }

  private startEngineLoop(v: EngineVoice, which: "idle" | "rev" | "atv" | "skid") {
    if (v[which] || !this.ctx) return;
    const slot = which === "idle" ? "suv_idle" : which === "rev" ? "suv_rev" : which === "atv" ? "atv_loop" : "tire_skid";
    const buf = this.samples.get(slot);
    if (!buf || !this.vehBus) return;
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const g = ctx.createGain();
    g.gain.value = 0;
    if (which === "skid") {
      const p = ctx.createStereoPanner();
      src.connect(g);
      g.connect(p);
      p.connect(this.vehBus);
      v.skidPan = p;
    } else {
      src.connect(g);
      g.connect(v.gain);
    }
    src.start();
    v[which] = { src, g };
  }

  private stopEngineLoops(v: EngineVoice) {
    for (const which of ["idle", "rev", "atv", "skid"] as const) {
      const sv = v[which];
      if (sv) {
        try {
          sv.src.stop();
        } catch {
          /* already stopped */
        }
        v[which] = null;
      }
    }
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
   * Sample-loop vehicle engine (no oscillators). `speed01` is road speed
   * 0..1 (≈ ÷19 m/s); `load` is throttle 0..1. SUVs crossfade the idle and
   * rev loops by load; ATVs run their pop-train loop. Four gear bands map
   * to playback-rate shifts (0.90→1.30) with a shift dip. Voice 0 = the
   * player's own vehicle, voice 1 = nearest heard vehicle.
   */
  engine(speed01: number, vol: number, pan = 0, voice = 0, load = 0, kind: "suv" | "atv" = "suv") {
    if (!this.ctx || !this.vehBus) return;
    const v = this.ensureVoice(voice);
    if (!v) return;
    if (v.kind !== kind) {
      this.stopEngineLoops(v);
      v.kind = kind;
    }
    if (kind === "atv") this.startEngineLoop(v, "atv");
    else {
      this.startEngineLoop(v, "idle");
      this.startEngineLoop(v, "rev");
    }
    const s = clamp01(speed01);
    const ld = clamp01(load);
    const t = this.ctx.currentTime;

    // gear bands over speed01; rate sweeps 0.90..1.30 inside each gear
    const edges = [0, 0.22, 0.45, 0.7, 1.05];
    let gear = 4;
    for (let i = 1; i < edges.length; i++) {
      if (s < edges[i]) {
        gear = i;
        break;
      }
    }
    const frac = clamp01((s - edges[gear - 1]) / (edges[gear] - edges[gear - 1]));
    const target = 0.22 + 0.78 * frac;
    v.eng01 += (target - v.eng01) * (target > v.eng01 ? 0.14 : 0.09); // falls a touch slower: shift feel
    if (gear > v.gear && ld > 0.25) {
      v.dipUntil = t + 0.14; // gear-shift pitch dip
      if (Math.random() < 0.35) this.pop(v, 0.3); // shift bark
    }
    v.gear = gear;

    // lifting off the throttle at revs -> exhaust crackle for a second
    if (v.prevLoad > 0.55 && ld < 0.12 && v.eng01 > 0.42) {
      v.crackleUntil = t + 0.6;
      this.pop(v, 0.5);
    }
    v.prevLoad += (ld - v.prevLoad) * 0.4;
    if (t < v.crackleUntil && Math.random() < 0.012) this.pop(v, 0.4);

    const e = v.eng01;
    let rate = 0.9 + frac * 0.4;
    if (t < v.dipUntil) rate *= 0.88;
    if (kind === "atv") {
      if (v.atv) {
        v.atv.src.playbackRate.setTargetAtTime(rate * (0.95 + ld * 0.1), t, 0.06);
        v.atv.g.gain.setTargetAtTime(0.55 + ld * 0.3, t, 0.09);
      }
    } else {
      // dual-loop crossfade: idle bed gives way to the rev loop under load
      const revShare = clamp01(ld * 0.85 + s * 0.25);
      if (v.idle) {
        v.idle.src.playbackRate.setTargetAtTime(rate * 0.92, t, 0.06);
        v.idle.g.gain.setTargetAtTime((1 - revShare) * 0.85, t, 0.09);
      }
      if (v.rev) {
        v.rev.src.playbackRate.setTargetAtTime(rate * 1.02, t, 0.06);
        v.rev.g.gain.setTargetAtTime(revShare * 0.9 + 0.04, t, 0.09);
      }
    }
    v.gain.gain.setTargetAtTime(Math.max(0, vol) * (0.5 + e * 0.12 + ld * 0.06), t, 0.09);
    const p = Math.max(-1, Math.min(1, pan));
    v.pan.pan.setTargetAtTime(p, t, 0.1);
    if (v.skidPan) v.skidPan.pan.setTargetAtTime(p, t, 0.1);
    v.lastVol = Math.max(0, vol);
    if (Math.max(0, vol) <= 0.001 && v.skid) v.skid.g.gain.setTargetAtTime(0, t, 0.08);
  }

  /**
   * Tire skid loop for handbrake drifts. `amount` 0..1 is the lateral-slip
   * amount; voice 0 = own vehicle (driver), voice 1 = nearest heard vehicle.
   */
  screech(amount: number, vol: number, pan = 0, voice = 0) {
    if (!this.ctx || !this.vehBus) return;
    const v = this.ensureVoice(voice);
    if (!v) return;
    this.startEngineLoop(v, "skid");
    const t = this.ctx.currentTime;
    const a = clamp01(amount);
    if (v.skid) {
      v.skid.src.playbackRate.setTargetAtTime(0.9 + a * 0.3, t, 0.08);
      v.skid.g.gain.setTargetAtTime(a * a * Math.max(0, vol) * 0.5, t, 0.07);
    }
    if (v.skidPan) v.skidPan.pan.setTargetAtTime(Math.max(-1, Math.min(1, pan)), t, 0.1);
  }

  /** Car door slam, then starter cranking that catches with a flare. */
  ignition() {
    this.carDoor(0.9, 0);
    this.burst({ dur: 0.5, gain: 0.06, freq: 520, type: "bandpass", q: 1.1 });
    this.tone({ freq: 72, dur: 0.4, gain: 0.1, type: "triangle", delay: 0.52 });
    this.burst({ dur: 0.09, gain: 0.07, freq: 1200, type: "highpass", delay: 0.54 });
  }

  /* ------------------------------------------------------------ UI tones */

  heal() {
    this.tone({ freq: 440, dur: 0.18, gain: 0.13 });
    this.tone({ freq: 660, dur: 0.25, gain: 0.13, delay: 0.1 });
  }

  warning() {
    this.tone({ freq: 520, dur: 0.18, gain: 0.15, type: "square" });
    this.tone({ freq: 520, dur: 0.18, gain: 0.15, type: "square", delay: 0.28 });
  }

  victory() {
    [523, 659, 784, 1047, 784, 1047].forEach((f, i) =>
      this.tone({ freq: f, dur: i === 5 ? 0.8 : 0.22, gain: 0.19, type: "triangle", delay: i * 0.15 }),
    );
  }

  defeat() {
    [392, 330, 262, 196].forEach((f, i) => this.tone({ freq: f, dur: 0.4, gain: 0.17, type: "triangle", delay: i * 0.25 }));
  }

  /** Distant cargo-plane pass: washed noise + a fixed low drone. */
  plane() {
    if (!this.ctx || !this.noise || !this.enabled || !this.sfxBus) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 240;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.11, t + 2.2);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 6);
    src.connect(lp);
    lp.connect(g);
    g.connect(this.sfxBus);
    src.start(t, Math.random());
    src.stop(t + 6.1);
    this.tone({ freq: 56, dur: 6, gain: 0.04, type: "triangle" });
  }
}
