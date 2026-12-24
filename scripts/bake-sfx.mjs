#!/usr/bin/env node
/**
 * Acoustic DSP baker for mythicplay SFX.
 *
 * Renders every slot in public/sfx/ from deterministic physical models
 * (bandpassed noise formants, comb-filtered mechanics, combustion pulse
 * trains) — no pitch-swept sine gunshots, no sawtooth engines, no
 * third-party recordings. Output: 16-bit 44.1 kHz mono WAV, compressed to
 * MP3 (96 kbps) and OGG (loops) when ffmpeg is available.
 *
 * Usage: node scripts/bake-sfx.mjs   (FFMPEG_PATH override supported)
 * Re-running with the same script reproduces identical files (seeded RNG).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SR = 44100;
const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "sfx");
mkdirSync(OUT, { recursive: true });

/* ------------------------------------------------------------------ utils */

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function mulberry(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const secs = (s) => Math.round(s * SR);
const TAU = Math.PI * 2;

function white(r, n) {
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) o[i] = r() * 2 - 1;
  return o;
}
function pink(r, n) {
  const o = new Float32Array(n);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < n; i++) {
    const w = r() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    o[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
    b6 = w * 0.115926;
  }
  return o;
}
function brown(r, n) {
  const o = new Float32Array(n);
  let v = 0;
  for (let i = 0; i < n; i++) {
    v = (v + (r() * 2 - 1) * 0.06) * 0.998;
    o[i] = v * 3.2;
  }
  return o;
}

/** RBJ biquad (lowpass / highpass / bandpass / peaking), zero latency. */
function biquad(buf, type, freq, q = 0.707, gainDb = 0) {
  const f = Math.min(20000, Math.max(20, freq));
  const w = (2 * Math.PI * f) / SR;
  const cw = Math.cos(w);
  const sw = Math.sin(w);
  const alpha = sw / (2 * q);
  let b0, b1, b2, a0, a1, a2;
  if (type === "lowpass") {
    b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
  } else if (type === "highpass") {
    b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
  } else if (type === "bandpass") {
    b0 = alpha; b1 = 0; b2 = -alpha; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
  } else {
    const A = Math.pow(10, gainDb / 40);
    b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A;
  }
  b0 /= a0; b1 /= a0; b2 /= a0; a1 /= a0; a2 /= a0;
  const o = new Float32Array(buf.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i];
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    o[i] = y;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
  }
  return o;
}
const lp = (b, f) => biquad(b, "lowpass", f);
const hp = (b, f) => biquad(b, "highpass", f);
const bp = (b, f, q) => biquad(b, "bandpass", f, q);

/** One-pole lowpass with a time-varying cutoff (explosion rumble). */
function lpVar(buf, f0, f1) {
  const o = new Float32Array(buf.length);
  let y = 0;
  for (let i = 0; i < buf.length; i++) {
    const f = f0 + (f1 - f0) * (i / buf.length);
    const a = 1 - Math.exp((-2 * Math.PI * f) / SR);
    y += a * (buf[i] - y);
    o[i] = y;
  }
  return o;
}

/** Attack + exponential decay envelope. */
function env(buf, { attack = 0.002, tau = 0.05 } = {}) {
  const o = new Float32Array(buf.length);
  const a = Math.max(1, secs(attack));
  const t = Math.max(1, secs(tau));
  for (let i = 0; i < buf.length; i++) {
    const e = i < a ? i / a : Math.exp(-(i - a) / t);
    o[i] = buf[i] * e;
  }
  return o;
}
/** Attack ramp then constant (loop beds). */
function flat(buf, attack = 0.05) {
  const o = new Float32Array(buf.length);
  const a = Math.max(1, secs(attack));
  for (let i = 0; i < buf.length; i++) o[i] = buf[i] * Math.min(1, i / a);
  return o;
}
/** Constant-frequency sine burst (never swept). */
function sineConst(freq, dur, { attack = 0.002, tau = 0.08 } = {}) {
  const n = secs(dur);
  const o = new Float32Array(n);
  const a = Math.max(1, secs(attack));
  const t = Math.max(1, secs(tau));
  for (let i = 0; i < n; i++) {
    const e = i < a ? i / a : Math.exp(-(i - a) / t);
    o[i] = Math.sin((TAU * freq * i) / SR) * e;
  }
  return o;
}
function drive(buf, k) {
  const o = new Float32Array(buf.length);
  for (let i = 0; i < buf.length; i++) o[i] = Math.tanh(buf[i] * k);
  return o;
}
function normalize(buf, db = -1) {
  let pk = 0;
  for (let i = 0; i < buf.length; i++) pk = Math.max(pk, Math.abs(buf[i]));
  const s = pk > 1e-9 ? Math.pow(10, db / 20) / pk : 1;
  for (let i = 0; i < buf.length; i++) buf[i] *= s;
  return buf;
}
/** Feedback comb (metallic rattle / clang). */
function comb(buf, delayMs, fb) {
  const d = Math.max(1, Math.round((delayMs / 1000) * SR));
  const o = new Float32Array(buf.length);
  const line = new Float32Array(d);
  let idx = 0;
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i] + line[idx] * fb;
    o[i] = line[idx];
    line[idx] = x;
    idx = (idx + 1) % d;
  }
  return o;
}
function seg(dst, src, atSec, gain = 1) {
  const off = secs(atSec);
  for (let i = 0; i < src.length && off + i < dst.length; i++) dst[off + i] += src[i] * gain;
  return dst;
}
/** Seamless-loop wrap: render buf (lenSecs + xfSecs), fold the tail over the head. */
function loopXfade(buf, lenSecs, xfSecs) {
  const L = secs(lenSecs);
  const xf = secs(xfSecs);
  const o = new Float32Array(L);
  for (let i = 0; i < L; i++) {
    if (i < xf && L + i < buf.length) {
      const w = i / xf;
      o[i] = buf[i] * w + buf[L + i] * (1 - w);
    } else {
      o[i] = buf[i];
    }
  }
  return o;
}

/* ---------------------------------------------------------- one-shot bits */

function tick(out, r, { at = 0, f = 2000, q = 1.2, dur = 0.05, g = 0.6, type = "bandpass" }) {
  const w = white(r, secs(dur + 0.06));
  const src = env(type === "highpass" ? hp(w, f) : type === "lowpass" ? lp(w, f) : bp(w, f, q), {
    attack: 0.001,
    tau: Math.max(0.004, dur / 2.5),
  });
  seg(out, src, at, g);
}
function thud(out, r, { at = 0, f = 220, dur = 0.15, g = 0.7 }) {
  const br = brown(r, secs(dur + 0.05));
  seg(out, env(lp(br, f), { attack: 0.002, tau: Math.max(0.01, dur / 3) }), at, g);
}
function grains(out, r, { at = 0, count = 12, fMin = 3000, fMax = 7000, dur = 0.3, g = 0.5, q = 4 }) {
  for (let k = 0; k < count; k++) {
    tick(out, r, {
      at: at + r() * dur,
      f: fMin + r() * (fMax - fMin),
      q,
      dur: 0.02 + r() * 0.05,
      g: g * (0.4 + r() * 0.6),
    });
  }
}
function slideNoise(out, r, { at = 0, f = 900, q = 1.2, dur = 0.15, g = 0.5, tau = 0.05 }) {
  const w = white(r, secs(dur + 0.05));
  seg(out, env(bp(w, f, q), { attack: 0.004, tau }), at, g);
}

/* ---------------------------------------------------------------- gunshots
 * Multi-stage acoustic impulse per caliber: N-wave shock + HP crack,
 * parallel bandpass formant body over pink noise, constant-frequency sub
 * (lowpassed brown noise + fixed sine — zero pitch sweeps), comb-filtered
 * bolt mechanics, baked reflection taps in the tail, soft saturation,
 * true-peak normalization to -1 dBFS, zero leading silence. */

function gunshot(name, cfg) {
  const r = mulberry(hashStr(name));
  const N = secs(cfg.dur);
  const out = new Float32Array(N);
  const w = white(r, N);
  const pk = pink(r, N);
  const br = brown(r, N);
  // 1) muzzle shockwave + supersonic crack (instant attack, no sweep)
  seg(out, env(hp(w, cfg.crack.hp), { attack: 0.0003, tau: cfg.crack.tau }), 0, cfg.crack.g);
  // 2) propellant body: parallel resonant formants over pink noise
  const body = new Float32Array(N);
  for (const b of cfg.bands) {
    seg(body, env(bp(pk, b.f, b.q), { attack: 0.002, tau: cfg.bodyTau }), 0, b.g);
  }
  if (cfg.grit) {
    const gd = drive(body, cfg.grit);
    for (let i = 0; i < N; i++) body[i] = body[i] * 0.55 + gd[i] * 0.65;
  }
  seg(out, body, 0, 1);
  // chest sub: lowpassed brown noise + constant-frequency sine (no sweep)
  seg(out, env(lp(br, 150), { attack: 0.001, tau: cfg.subTau }), 0, cfg.subG);
  seg(out, sineConst(cfg.subF, cfg.dur * 0.6, { tau: cfg.subTau }), 0, cfg.subG * 0.5);
  // 3) bolt mechanics: comb-filtered metallic rattle shortly after the shot
  if (cfg.mech) {
    seg(out, env(comb(bp(w, cfg.mech.f, 2.2), 3.2, 0.62), { attack: 0.001, tau: 0.045 }), cfg.mech.at, cfg.mech.g);
  }
  if (cfg.pump) {
    slideNoise(out, r, { at: 0.21, f: 820, q: 1.6, dur: 0.07, g: 0.5, tau: 0.03 });
    slideNoise(out, r, { at: 0.335, f: 640, q: 1.6, dur: 0.06, g: 0.42, tau: 0.028 });
  }
  if (cfg.boltClack) {
    seg(out, env(comb(bp(w, 3600, 2.4), 2.6, 0.65), { attack: 0.001, tau: 0.03 }), cfg.boltClack, 0.55);
  }
  // 4) early reflections baked into the tail + a soft room tail
  const tailSrc = lp(body, 850);
  for (const t of cfg.taps || []) seg(out, tailSrc, t.d, t.g);
  seg(out, env(lp(pk, 500), { attack: 0.01, tau: cfg.tailTau }), 0, cfg.tailG);
  // asymmetric soft saturation, then true-peak normalize
  const sat = drive(out, cfg.drive);
  sat.set(out.map((v, i) => v * 0.35 + sat[i] * 0.85));
  return normalize(sat, -1);
}

const GUNSHOT_CFGS = {
  gun_ar: {
    dur: 0.45, bands: [{ f: 140, q: 0.9, g: 0.95 }, { f: 1100, q: 1, g: 0.85 }, { f: 3400, q: 1.4, g: 0.5 }],
    bodyTau: 0.045, crack: { hp: 2400, tau: 0.006, g: 0.9 }, subF: 62, subTau: 0.05, subG: 0.55,
    mech: { f: 3600, g: 0.35, at: 0.014 }, taps: [{ d: 0.028, g: 0.16 }, { d: 0.061, g: 0.1 }, { d: 0.105, g: 0.05 }],
    tailG: 0.06, tailTau: 0.09, drive: 1.6,
  },
  gun_ump: {
    dur: 0.35, bands: [{ f: 260, q: 1, g: 1.0 }, { f: 1700, q: 1.1, g: 0.75 }, { f: 3200, q: 1.6, g: 0.35 }],
    bodyTau: 0.038, crack: { hp: 2000, tau: 0.005, g: 0.8 }, subF: 58, subTau: 0.045, subG: 0.5,
    mech: { f: 3200, g: 0.3, at: 0.014 }, taps: [{ d: 0.024, g: 0.14 }, { d: 0.052, g: 0.07 }],
    tailG: 0.045, tailTau: 0.07, drive: 1.5,
  },
  gun_smg: {
    dur: 0.3, bands: [{ f: 300, q: 1, g: 0.6 }, { f: 1950, q: 1.2, g: 0.9 }, { f: 3600, q: 1.5, g: 0.4 }],
    bodyTau: 0.03, crack: { hp: 2800, tau: 0.004, g: 0.85 }, subF: 70, subTau: 0.035, subG: 0.38,
    mech: { f: 4200, g: 0.28, at: 0.012 }, taps: [{ d: 0.02, g: 0.12 }],
    tailG: 0.04, tailTau: 0.05, drive: 1.4,
  },
  gun_pistol: {
    dur: 0.3, bands: [{ f: 320, q: 1, g: 0.7 }, { f: 1400, q: 1.2, g: 0.85 }],
    bodyTau: 0.035, crack: { hp: 2200, tau: 0.005, g: 0.85 }, subF: 75, subTau: 0.04, subG: 0.4,
    mech: { f: 3800, g: 0.3, at: 0.014 }, taps: [{ d: 0.026, g: 0.1 }],
    tailG: 0.04, tailTau: 0.06, drive: 1.5,
  },
  gun_shotgun: {
    dur: 0.7, bands: [{ f: 90, q: 0.8, g: 1.05 }, { f: 650, q: 0.9, g: 1.0 }, { f: 2100, q: 1.3, g: 0.45 }],
    bodyTau: 0.07, grit: 2.2, crack: { hp: 1500, tau: 0.008, g: 0.9 }, subF: 52, subTau: 0.09, subG: 0.8,
    mech: { f: 2400, g: 0.4, at: 0.016 }, pump: true,
    taps: [{ d: 0.035, g: 0.2 }, { d: 0.08, g: 0.12 }, { d: 0.15, g: 0.06 }],
    tailG: 0.08, tailTau: 0.12, drive: 1.8,
  },
  gun_sniper: {
    dur: 1.15, bands: [{ f: 75, q: 0.7, g: 1.05 }, { f: 420, q: 0.8, g: 1.0 }, { f: 2600, q: 1.1, g: 0.6 }],
    bodyTau: 0.11, crack: { hp: 1800, tau: 0.012, g: 1.0 }, subF: 48, subTau: 0.16, subG: 0.95,
    mech: { f: 2900, g: 0.35, at: 0.02 },
    taps: [{ d: 0.09, g: 0.22 }, { d: 0.19, g: 0.16 }, { d: 0.31, g: 0.1 }, { d: 0.45, g: 0.06 }],
    tailG: 0.12, tailTau: 0.22, drive: 1.7,
  },
  gun_suppressed: {
    dur: 0.4, bands: [{ f: 190, q: 1.1, g: 0.35 }, { f: 2800, q: 1.6, g: 0.8 }],
    bodyTau: 0.03, crack: { hp: 3000, tau: 0.004, g: 0.16 }, subF: 66, subTau: 0.03, subG: 0.12,
    boltClack: 0.035, taps: [{ d: 0.02, g: 0.05 }],
    tailG: 0.02, tailTau: 0.04, drive: 1.2,
  },
};

/* ------------------------------------------------------------- engine loops
 * Combustion pulse trains (no continuous oscillators): per-pulse exhaust
 * puffs with combustion jitter, summed through a resonant exhaust path +
 * intake hiss, wrapped seamless with a 300 ms crossfade. */

function engineLoop(name, { pps, dur = 2, formantF, formantG, puffHz = 750, barkF = 0, jitter = 0.03, missEvery = 0, fundG = 0.3 }) {
  const r = mulberry(hashStr(name));
  const cycles = Math.round(dur * pps);
  const total = cycles / pps;
  const xf = 0.3;
  const N = secs(total + xf);
  const out = new Float32Array(N);
  const w = white(r, N);
  const br = brown(r, N);
  const puff = env(lp(w, puffHz), { attack: 0.004, tau: 0.055 });
  const bark = barkF ? env(bp(w, barkF, 1.1), { attack: 0.002, tau: 0.03 }) : null;
  const nPulses = cycles + Math.ceil(xf * pps) + 1;
  for (let c = 0; c < nPulses; c++) {
    const jr = mulberry(hashStr(name) + c * 7919 + 13);
    const t0 = Math.max(0, c / pps + ((jr() - 0.5) * 2 * jitter) / pps);
    let amp = 0.8 + jr() * 0.35;
    if (missEvery && c % missEvery === missEvery - 1) amp *= 0.35;
    seg(out, puff, t0, amp);
    if (bark) seg(out, bark, t0, amp * 0.5);
  }
  // firing fundamental + exhaust growl formant + intake hiss
  seg(out, flat(sineConst(pps, total + xf, { attack: 0.05, tau: 1e9 }), 0.05), 0, fundG);
  seg(out, flat(bp(lp(br, 900), formantF, 1.1), 0.05), 0, formantG);
  seg(out, flat(bp(w, 2600, 0.7), 0.2), 0, 0.045);
  // exhaust pipe lowpass (two cascaded stages mixed under the dry bark)
  const smoothed = lp(lp(out, 520), 520);
  for (let i = 0; i < N; i++) out[i] = out[i] * 0.45 + smoothed[i] * 0.6;
  return normalize(loopXfade(out, total, xf), -7);
}

function lowHpBreathLoop(name) {
  const r = mulberry(hashStr(name));
  const dur = 2.2;
  const xf = 0.3;
  const N = secs(dur + xf);
  const out = new Float32Array(N);
  const w = white(r, N);
  const breath = bp(w, 620, 0.8); // airy airway band
  const breathLo = lp(w, 280); // chest rumble under the breath
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    // ragged cycle: sharp gasp in, tense hold, long wheeze out with flutter
    const cyc = t % dur;
    let env;
    if (cyc < 0.45) env = Math.sin((cyc / 0.45) * Math.PI * 0.5);
    else if (cyc < 0.8) env = 1 - (cyc - 0.45) / 0.35 * 0.35;
    else env = Math.max(0, 1 - (cyc - 0.8) / 1.4) * (0.65 + 0.35 * Math.sin(TAU * 2.3 * t));
    const flutter = 1 + 0.12 * Math.sin(TAU * 11 * t) * (cyc > 0.8 ? 1 : 0.3);
    out[i] = (breath[i] * 0.85 + breathLo[i] * 0.5) * env * flutter;
  }
  // deep double-thump heartbeat: 55 Hz pair every 1.1 s (two per loop)
  for (let k = 0; k < 2; k++) {
    const at = k * 1.1;
    thud(out, r, { at, f: 58, dur: 0.16, g: 1.0 });
    thud(out, r, { at: at + 0.3, f: 52, dur: 0.13, g: 0.7 });
    seg(out, sineConst(55, 0.22, { tau: 0.07 }), at, 0.55);
    seg(out, sineConst(55, 0.18, { tau: 0.06 }), at + 0.3, 0.4);
  }
  return normalize(loopXfade(out, dur, xf), -7);
}

function tireFlatLoop(name) {
  const r = mulberry(hashStr(name));
  const dur = 1.2;
  const xf = 0.3;
  const N = secs(dur + xf);
  const out = new Float32Array(N);
  const w = white(r, N);
  // rim scrape: gritty bandpassed + highpassed noise bed
  const scrape = bp(w, 2800, 1.1);
  const grit = hp(w, 4200);
  // rubber flop: low thumps pulsing ~9x/s with a slow wobble so the loop
  // never lands on the same beat twice
  const flop = lp(white(r, N), 300);
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    const thump = Math.pow(Math.max(0, Math.sin(TAU * 9 * t + 0.6 * Math.sin(TAU * 0.7 * t))), 6);
    out[i] = scrape[i] * 0.5 + grit[i] * 0.22 + flop[i] * (0.25 + thump * 1.1);
  }
  // rim chatter ticks sprinkled through the scrape
  for (let k = 0; k < 46; k++) {
    const t = r() * (dur + xf);
    tick(out, r, { at: t, f: 3800 + r() * 2600, q: 2.5, dur: 0.01, g: 0.08 + r() * 0.12, type: "highpass" });
  }
  return normalize(loopXfade(out, dur, xf), -8);
}

function tireSkidLoop(name) {
  const r = mulberry(hashStr(name));
  const dur = 2;
  const xf = 0.3;
  const N = secs(dur + xf);
  const out = new Float32Array(N);
  const w = white(r, N);
  const amSrc = lp(white(r, N), 2.5);
  const a = bp(w, 1350, 9);
  const b = bp(w, 2250, 9);
  for (let i = 0; i < N; i++) {
    const am = 0.65 + 0.35 * Math.max(-1, Math.min(1, amSrc[i] * 3));
    out[i] = (a[i] * 0.7 + b[i] * 0.55) * am;
  }
  for (let k = 0; k < 70; k++) {
    const t = r() * (dur + xf);
    tick(out, r, { at: t, f: 4500 + r() * 3000, q: 2, dur: 0.012, g: 0.12 + r() * 0.15, type: "highpass" });
  }
  return normalize(loopXfade(out, dur, xf), -8);
}

function fireLoop(name) {
  const r = mulberry(hashStr(name));
  const dur = 3;
  const xf = 0.4;
  const N = secs(dur + xf);
  const out = new Float32Array(N);
  const br = brown(r, N);
  seg(out, flat(lp(br, 240), 0.1), 0, 0.55);
  const pk = pink(r, N);
  seg(out, flat(bp(pk, 800, 0.7), 0.1), 0, 0.16);
  for (let k = 0; k < 110; k++) {
    const t = r() * (dur + xf);
    const w = white(r, secs(0.09));
    seg(out, env(bp(w, 1200 + r() * 2600, 2), { attack: 0.001, tau: 0.012 + r() * 0.02 }), t, 0.2 + r() * 0.5);
  }
  return normalize(loopXfade(out, dur, xf), -9);
}

function crateHumLoop(name) {
  const r = mulberry(hashStr(name));
  const dur = 2;
  const N = secs(dur);
  const out = new Float32Array(N);
  seg(out, flat(sineConst(120, dur, { attack: 0.05, tau: 1e9 }), 0.05), 0, 0.22);
  seg(out, flat(sineConst(60, dur, { attack: 0.05, tau: 1e9 }), 0.05), 0, 0.12);
  seg(out, flat(sineConst(240, dur, { attack: 0.05, tau: 1e9 }), 0.05), 0, 0.07);
  const pk = pink(r, N);
  seg(out, flat(bp(pk, 480, 1), 0.05), 0, 0.03);
  return normalize(out, -12);
}

/* ------------------------------------------------------------ infil loops
 * Transport-aircraft beds: prop-blur amplitude beats over bandpassed-noise
 * airframe resonance (no tuned oscillators), flight-line wind, and the
 * canvas flutter of an open ram-air canopy. All wrapped seamless. */
function zipMotorLoop(name) {
  const r = mulberry(hashStr(name));
  const dur = 1.4;
  const xf = 0.3;
  const N = secs(dur + xf);
  const out = new Float32Array(N);
  const pk = pink(r, N);
  const w = white(r, N);
  seg(out, flat(sineConst(100, dur + xf, { attack: 0.05, tau: 1e9 }), 0.05), 0, 0.16); // mains hum
  seg(out, flat(sineConst(200, dur + xf, { attack: 0.05, tau: 1e9 }), 0.05), 0, 0.07);
  seg(out, flat(bp(pk, 700, 1.1), 0.06), 0, 0.5);   // gear-mesh body
  seg(out, flat(bp(pk, 2400, 2.2), 0.06), 0, 0.35); // whine band
  seg(out, flat(bp(w, 5200, 1.2), 0.06), 0, 0.12);  // cable hiss
  seg(out, flat(lp(pk, 180), 0.06), 0, 0.3);        // motor thrum
  // gear-tooth pulse train + load wander (seam handled by loopXfade)
  const am = lp(white(r, N), 4);
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    const teeth = 0.8 + 0.2 * Math.sin(TAU * 27 * t) + 0.08 * Math.sin(TAU * 54 * t + 1.3);
    const wander = 0.88 + 0.24 * Math.max(-1, Math.min(1, am[i] * 2.2));
    out[i] *= teeth * wander;
  }
  return normalize(loopXfade(out, dur, xf), -10);
}

function droneHumLoop(name) {
  const r = mulberry(hashStr(name));
  const dur = 1.4;
  const xf = 0.3;
  const N = secs(dur + xf);
  const out = new Float32Array(N);
  const pk = pink(r, N);
  const w = white(r, N);
  // twin-rotor buzz: two blade-pass pulse trains (~23 Hz + ~26 Hz) beating
  // against a shared frame resonance, plus a quiet electric motor whine.
  seg(out, flat(bp(pk, 850, 1.3), 0.06), 0, 0.55);   // frame buzz body
  seg(out, flat(bp(pk, 1700, 2.0), 0.06), 0, 0.3);   // second harmonic bite
  seg(out, flat(bp(w, 3400, 1.2), 0.08), 0, 0.14);   // rotor tip hiss
  seg(out, flat(sineConst(188, dur + xf, { attack: 0.05, tau: 1e9 }), 0.05), 0, 0.12); // motor whine
  seg(out, flat(lp(pk, 220), 0.06), 0, 0.25);        // downwash thrum
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    const blade1 = 0.72 + 0.28 * Math.sin(TAU * 23 * t) + 0.1 * Math.sin(TAU * 46 * t + 0.7);
    const blade2 = 0.72 + 0.28 * Math.sin(TAU * 26.3 * t + 1.9) + 0.1 * Math.sin(TAU * 52.6 * t);
    out[i] *= (blade1 + blade2) * 0.62;
  }
  return normalize(loopXfade(out, dur, xf), -11);
}


/** Tire ba-dump over steel rails + wooden ties (one-shot, 0.28 s): paired
 *  low thumps a suspension-stroke apart, bright rail ticks, gravel spray. */
function railCrossingClunk(name) {
  return oneShot(name, 0.28, (out, r) => {
    const br = brown(r, out.length);
    seg(out, env(lp(br, 260), { attack: 0.001, tau: 0.05 }), 0, 0.35); // chassis groan bed
    thud(out, r, { at: 0.0, f: 165, dur: 0.09, g: 0.95 });              // first axle
    thud(out, r, { at: 0.12, f: 140, dur: 0.1, g: 0.85 });              // second axle (ba-DUMP)
    tick(out, r, { at: 0.004, f: 2500, q: 2.0, dur: 0.028, g: 0.5 });   // steel rail tick
    tick(out, r, { at: 0.124, f: 2150, q: 2.0, dur: 0.028, g: 0.45 });
    seg(out, sineConst(1875, 0.09, { tau: 0.028 }), 0.008, 0.22);       // rail ring ping
    seg(out, sineConst(1560, 0.09, { tau: 0.026 }), 0.128, 0.18);
    grains(out, r, { at: 0.01, count: 7, fMin: 350, fMax: 1000, dur: 0.07, g: 0.32, q: 1.4 }); // gravel spray
  });
}

/** Mechanical crossing warning bell (seamless 1.20 s loop): crisp metallic
 *  strikes every 0.3 s (4 per loop) — period divides the loop, decay < period,
 *  so the crossfade wrap is inaudible. */
function crossingBellLoop(name) {
  const r = mulberry(hashStr(name));
  const dur = 1.2;
  const xf = 0.25;
  const N = secs(dur + xf);
  const out = new Float32Array(N);
  const partials = [
    [1318, 0.11, 0.5], [1760, 0.07, 0.32], [2217, 0.045, 0.2], [2960, 0.03, 0.12], [880, 0.14, 0.16],
  ];
  for (let k = 0; k < 5; k++) {
    const at = k * 0.3;
    for (const [f, tau, g] of partials) seg(out, sineConst(f, 0.29, { tau }), at, g);
    tick(out, r, { at, f: 3300, q: 1.6, dur: 0.018, g: 0.35 });   // striker clack
    tick(out, r, { at: at + 0.004, f: 5200, q: 2.5, dur: 0.012, g: 0.2 });
  }
  // faint mechanism whir under the strikes
  const w = white(r, N);
  seg(out, env(bp(w, 2400, 0.8), { attack: 0.02, tau: 2 }), 0, 0.03);
  return normalize(loopXfade(out, dur, xf), -6);
}

/** Optic detent click (0.16 s): crisp machined-steel snap — short filtered
 *  noise strike + two resonant pings (latch + housing ring), quick decay. */
function opticToggle(name) {
  return oneShot(name, 0.16, (out, r) => {
    const w = white(r, out.length);
    seg(out, env(lp(w, 5200), { attack: 0.0005, tau: 0.012 }), 0, 0.9);      // latch snap
    tick(out, r, { at: 0.002, f: 3400, q: 3.0, dur: 0.03, g: 0.55 });          // steel ping
    seg(out, sineConst(4700, 0.045, { tau: 0.016 }), 0.003, 0.3);              // high ring
    seg(out, sineConst(2150, 0.07, { tau: 0.028 }), 0.006, 0.22);              // housing body
    tick(out, r, { at: 0.045, f: 2600, q: 2.2, dur: 0.02, g: 0.28 });          // detent seat
  });
}

/** Zoom-ring ratchet (0.20 s): smooth knurled clicks sweeping in — four
 *  staggered detent ticks with a low mechanical thunk bed. */
function opticZoom(name) {
  return oneShot(name, 0.2, (out, r) => {
    const w = white(r, out.length);
    seg(out, env(lp(w, 1800), { attack: 0.002, tau: 0.09 }), 0, 0.35);        // ring drag bed
    thud(out, r, { at: 0.01, f: 320, dur: 0.06, g: 0.4 });                      // mechanism thunk
    for (let k = 0; k < 4; k++) {
      const at = 0.015 + k * 0.042;
      tick(out, r, { at, f: 2900 - k * 220, q: 2.6, dur: 0.022, g: 0.4 });     // knurl ratchet clicks
    }
    tick(out, r, { at: 0.16, f: 1800, q: 2.0, dur: 0.03, g: 0.35 });           // final detent seat
    seg(out, sineConst(1650, 0.05, { tau: 0.02 }), 0.162, 0.18);
  });
}

/** Breath hold (0.55 s): quiet focused tactical inhale — slow swelling
 *  band-passed breath noise, no harsh attack, gentle release tail. */
function breathHold(name) {
  return oneShot(name, 0.55, (out, r) => {
    const w = white(r, out.length);
    const br = bp(w, 900, 0.7);
    const swelled = env(br, { attack: 0.16, tau: 0.34 });
    seg(out, swelled, 0, 0.5);
    const w2 = white(r, out.length);
    seg(out, env(lp(w2, 1400), { attack: 0.2, tau: 0.3 }), 0.02, 0.16);       // soft chest undertone
  });
}

function trainChugLoop(name) {
  const r = mulberry(hashStr(name));
  const dur = 1.6;
  const xf = 0.3;
  const N = secs(dur + xf);
  const out = new Float32Array(N);
  const w = white(r, N);
  const br = brown(r, N);
  const pk = pink(r, N);
  // diesel rumble bed: brown-noise body + firing fundamental + exhaust formant
  seg(out, flat(lp(br, 240), 0.05), 0, 0.9);
  seg(out, flat(sineConst(47, dur + xf, { attack: 0.05, tau: 1e9 }), 0.05), 0, 0.55);
  seg(out, flat(bp(lp(br, 700), 210, 1.2), 0.05), 0, 0.4);
  // steel roller rumble
  seg(out, flat(bp(pk, 320, 0.8), 0.05), 0, 0.55);
  seg(out, flat(lp(pk, 1400), 0.05), 0, 0.14);
  seg(out, flat(bp(w, 1900, 0.7), 0.05), 0, 0.05);
  // rail-joint clack-clack: bogie pairs (two joints per 1.6 s loop)
  for (const t0 of [0.02, 0.82]) {
    tick(out, r, { at: t0, f: 900, q: 1.1, dur: 0.05, g: 0.95 });
    tick(out, r, { at: t0 + 0.11, f: 740, q: 1.1, dur: 0.05, g: 0.8 });
    tick(out, r, { at: t0, f: 2600, q: 2.2, dur: 0.03, g: 0.5 });
    tick(out, r, { at: t0 + 0.11, f: 2250, q: 2.2, dur: 0.03, g: 0.42 });
    thud(out, r, { at: t0, f: 150, dur: 0.14, g: 0.5 });
    thud(out, r, { at: t0 + 0.11, f: 130, dur: 0.12, g: 0.4 });
  }
  // exhaust chug pulsation (~9.4 Hz) over the whole bed
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    const chug = 0.8 + 0.2 * Math.sin(TAU * 9.4 * t) + 0.07 * Math.sin(TAU * 18.8 * t + 1.3);
    out[i] *= chug;
  }
  return normalize(loopXfade(out, dur, xf), -8);
}

function waterfallLoop(name) {
  const r = mulberry(hashStr(name));
  const dur = 2.0;
  const xf = 0.35;
  const N = secs(dur + xf);
  const out = new Float32Array(N);
  const pk = pink(r, N);
  const br = brown(r, N);
  const w = white(r, N);
  // deep cascading roar: pink-noise body + brown sub-rumble, broadband rush
  // on top, airy mist hiss above — slow surge so the falls breathe.
  seg(out, flat(lp(pk, 520), 0.05), 0, 0.95);
  seg(out, flat(lp(br, 230), 0.05), 0, 0.75);
  seg(out, flat(bp(pk, 880, 0.55), 0.05), 0, 0.55);
  seg(out, flat(lp(w, 3200), 0.05), 0, 0.3);
  seg(out, flat(bp(w, 4300, 0.45), 0.05), 0, 0.16); // mist spray air
  seg(out, flat(bp(pk, 2100, 0.8), 0.05), 0, 0.22);
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    out[i] *= 0.86 + 0.14 * Math.sin(TAU * 1.5 * t) + 0.05 * Math.sin(TAU * 3.7 * t + 1.2);
  }
  return normalize(loopXfade(out, dur, xf), -9);
}

function fountainLoop(name) {
  const r = mulberry(hashStr(name));
  const dur = 1.6;
  const xf = 0.25;
  const N = secs(dur + xf);
  const out = new Float32Array(N);
  const pk = pink(r, N);
  const w = white(r, N);
  // stone-basin splash bed: soft pink wash + bright trickle band
  seg(out, flat(lp(pk, 1300), 0.05), 0, 0.42);
  seg(out, flat(bp(pk, 2600, 0.7), 0.05), 0, 0.3);
  seg(out, flat(bp(w, 3800, 0.6), 0.05), 0, 0.16);
  seg(out, flat(lp(w, 2400), 0.05), 0, 0.1);
  // bubbling droplets: short resonant ticks scattered through the loop
  for (let i = 0; i < 46; i++) {
    const at = r() * (dur + 0.1);
    tick(out, r, { at, f: 1600 + r() * 3400, q: 5 + r() * 4, dur: 0.03 + r() * 0.03, g: 0.25 + r() * 0.4 });
  }
  // occasional plip drops into the basin
  for (const t0 of [0.18, 0.71, 1.23]) {
    thud(out, r, { at: t0, f: 1500 + r() * 500, dur: 0.055, g: 0.4 });
    tick(out, r, { at: t0 + 0.012, f: 3200, q: 4, dur: 0.03, g: 0.3 });
  }
  return normalize(loopXfade(out, dur, xf), -12);
}

function planeInteriorLoop(name) {
  const r = mulberry(hashStr(name));
  const dur = 6;
  const xf = 0.4;
  const N = secs(dur + xf);
  const out = new Float32Array(N);
  const br = brown(r, N);
  const pk = pink(r, N);
  const w = white(r, N);
  seg(out, flat(lp(br, 190), 0.1), 0, 0.95);          // deep airframe rumble
  seg(out, flat(bp(pk, 92, 5), 0.1), 0, 0.5);         // fuselage breathing resonance
  seg(out, flat(bp(pk, 235, 4), 0.1), 0, 0.28);
  seg(out, flat(bp(pk, 640, 1.2), 0.1), 0, 0.12);     // cabin hiss under the drone
  seg(out, flat(bp(w, 3400, 0.6), 0.1), 0, 0.045);
  // four-prop beat + slow load wander (11 Hz = 66 cycles over the loop)
  const am = lp(white(r, N), 3);
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    const beat = 0.82 + 0.18 * Math.sin(TAU * 11 * t);
    const wander = 0.85 + 0.3 * Math.max(-1, Math.min(1, am[i] * 2.4));
    out[i] *= beat * wander;
  }
  return normalize(loopXfade(out, dur, xf), -6);
}

function planeExteriorLoop(name) {
  const r = mulberry(hashStr(name));
  const dur = 6;
  const xf = 0.4;
  const N = secs(dur + xf);
  const out = new Float32Array(N);
  const br = brown(r, N);
  const pk = pink(r, N);
  const w = white(r, N);
  seg(out, flat(lp(br, 170), 0.1), 0, 0.7);           // turboprop wash sub
  seg(out, flat(bp(pk, 850, 0.45), 0.1), 0, 0.55);    // broad prop roar
  seg(out, flat(bp(pk, 180, 1.6), 0.1), 0, 0.3);
  seg(out, flat(hp(w, 2600), 0.1), 0, 0.16);          // high-altitude air rush
  const am = lp(white(r, N), 2);
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    const beat = 0.88 + 0.12 * Math.sin(TAU * 13 * t); // 78 cycles per loop
    const wander = 0.85 + 0.3 * Math.max(-1, Math.min(1, am[i] * 2.4));
    out[i] *= beat * wander;
  }
  return normalize(loopXfade(out, dur, xf), -6);
}

function skydiveWindLoop(name) {
  const r = mulberry(hashStr(name));
  const dur = 6;
  const xf = 0.5;
  const N = secs(dur + xf);
  const out = new Float32Array(N);
  const pk = pink(r, N);
  const w = white(r, N);
  seg(out, flat(bp(pk, 1100, 0.35), 0.1), 0, 0.8);    // broadband rush core
  seg(out, flat(lp(pk, 400), 0.1), 0, 0.35);          // low body the chest feels
  seg(out, flat(hp(w, 2000), 0.1), 0, 0.22);          // tearing edge hiss
  seg(out, flat(bp(pk, 260, 1.2), 0.1), 0, 0.2);
  const am = lp(white(r, N), 1.5);
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    const swell = 0.78 + 0.22 * Math.sin(TAU * 0.5 * t); // 3 swells per loop
    const wander = 0.85 + 0.3 * Math.max(-1, Math.min(1, am[i] * 2.2));
    out[i] *= swell * wander;
  }
  return normalize(loopXfade(out, dur, xf), -7);
}

function chuteFlutterLoop(name) {
  const r = mulberry(hashStr(name));
  const dur = 4;
  const xf = 0.3;
  const N = secs(dur + xf);
  const out = new Float32Array(N);
  const pk = pink(r, N);
  seg(out, flat(bp(pk, 520, 1.1), 0.08), 0, 0.7);     // canvas belly band
  seg(out, flat(bp(pk, 980, 1.6), 0.08), 0, 0.3);     // cell flutter edge
  seg(out, flat(bp(pk, 240, 1.4), 0.08), 0, 0.22);
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    // ripstop flapping: 6.5 Hz primary (26 cycles/loop) + 13 Hz shimmer
    const flap = 0.55 + 0.45 * Math.sin(TAU * 6.5 * t) * (0.8 + 0.2 * Math.sin(TAU * 13 * t));
    out[i] *= flap;
  }
  return normalize(loopXfade(out, dur, xf), -8);
}

/* ------------------------------------------------------------- knife/melee
 * Throwing-knife and gun-butt sounds: stepped bandpass air-slice formants,
 * resonant steel pings (tuned noise bands + comb ring), wet flesh thuds,
 * stock whoosh/crunch — all filtered-noise physical models. */
function knifeThrow(name) {
  return oneShot(name, 0.22, (o, r) => {
    const w = white(r, secs(0.22));
    seg(o, env(bp(w, 1700, 1.1), { attack: 0.008, tau: 0.055 }), 0, 0.85); // blade slicing air
    seg(o, env(bp(w, 2600, 1.3), { attack: 0.004, tau: 0.045 }), 0.015, 0.7);
    seg(o, env(hp(w, 4200), { attack: 0.002, tau: 0.035 }), 0.03, 0.45);
    seg(o, env(lp(w, 900), { attack: 0.01, tau: 0.06 }), 0, 0.3);          // hand/cloth whoosh under the blade
  });
}

function knifeImpactFlesh(name) {
  return oneShot(name, 0.18, (o, r) => {
    const w = white(r, secs(0.18));
    const br = brown(r, secs(0.18));
    thud(o, r, { f: 200, dur: 0.14, g: 0.9 });                              // dense low-mid wet thud
    seg(o, env(bp(br, 340, 1.2), { attack: 0.002, tau: 0.07 }), 0, 0.7);   // body squelch
    seg(o, env(bp(w, 1500, 1.6), { attack: 0.001, tau: 0.03 }), 0.004, 0.55); // blade sink edge
    tick(o, r, { at: 0.002, f: 900, q: 1.2, dur: 0.03, g: 0.5 });
  });
}

function knifeImpactHard(name) {
  return oneShot(name, 0.32, (o, r) => {
    const w = white(r, secs(0.32));
    // resonant metallic ting: tuned noise-band pings + comb ring (concrete/steel)
    seg(o, env(bp(w, 4300, 11), { attack: 0.001, tau: 0.16 }), 0, 0.8);
    seg(o, env(bp(w, 6200, 13), { attack: 0.001, tau: 0.11 }), 0.004, 0.55);
    seg(o, env(bp(w, 2700, 5), { attack: 0.001, tau: 0.2 }), 0.002, 0.5);
    seg(o, env(comb(bp(w, 3400, 2), 2.6, 0.55), { attack: 0.001, tau: 0.09 }), 0.001, 0.45);
    tick(o, r, { at: 0, f: 1800, q: 1.5, dur: 0.02, g: 0.6 });              // strike tick
    thud(o, r, { at: 0, f: 900, dur: 0.05, g: 0.25 });                      // faint surface knock under the ring
  });
}

function knifePickup(name) {
  return oneShot(name, 0.16, (o, r) => {
    const w = white(r, secs(0.16));
    seg(o, env(hp(w, 3800), { attack: 0.001, tau: 0.03 }), 0, 0.6);        // sheath scrape
    seg(o, env(bp(w, 5400, 9), { attack: 0.001, tau: 0.075 }), 0.01, 0.55); // steel shing ping
    seg(o, env(bp(w, 2900, 4), { attack: 0.002, tau: 0.05 }), 0.03, 0.4);
    tick(o, r, { at: 0.045, f: 2100, q: 2, dur: 0.02, g: 0.35 });          // sheath seat click
  });
}

function meleeSwing(name) {
  return oneShot(name, 0.2, (o, r) => {
    const w = white(r, secs(0.2));
    seg(o, env(lp(w, 750), { attack: 0.05, tau: 0.055 }), 0, 0.9);         // weighty stock whoosh
    seg(o, env(bp(w, 1300, 1.4), { attack: 0.04, tau: 0.04 }), 0.01, 0.5);
    tick(o, r, { at: 0.09, f: 2400, q: 2, dur: 0.025, g: 0.3 });           // tactical cloth snap at apex
  });
}

function meleeHit(name) {
  return oneShot(name, 0.24, (o, r) => {
    const w = white(r, secs(0.24));
    const br = brown(r, secs(0.24));
    thud(o, r, { f: 165, dur: 0.2, g: 1.0 });                              // blunt stock crunch core
    seg(o, env(lp(br, 300), { attack: 0.002, tau: 0.09 }), 0, 0.85);
    seg(o, sineConst(58, 0.22, { tau: 0.08 }), 0, 0.6);                    // chest punch sub
    grains(o, r, { at: 0.004, count: 9, fMin: 1300, fMax: 3400, dur: 0.09, g: 0.5, q: 1.6 }); // armor/bone crackle
    tick(o, r, { at: 0, f: 720, q: 1.4, dur: 0.035, g: 0.65 });           // crack transient
    seg(o, env(bp(w, 420, 1.2), { attack: 0.001, tau: 0.07 }), 0.002, 0.7); // meaty body band
  });
}

/* --------------------------------------------------------- economy/contracts
 * Cash, buy-terminal, contract-radio and twin-jet strike sounds: paper
 * snaps, resonant terminal pings, radio static squelch, stacked formant
 * brass and a doppler-stepped turbine sweep — filtered-noise models only. */
function cashPickup(name) {
  return oneShot(name, 0.22, (o, r) => {
    const w = white(r, secs(0.22));
    seg(o, env(hp(w, 3200), { attack: 0.001, tau: 0.028 }), 0, 0.85);      // dry paper snap
    seg(o, env(hp(w, 2600), { attack: 0.001, tau: 0.024 }), 0.05, 0.6);     // bundle flick
    seg(o, env(bp(w, 5200, 9), { attack: 0.001, tau: 0.07 }), 0.02, 0.45);  // light tactical chime
    seg(o, env(bp(w, 3400, 6), { attack: 0.001, tau: 0.05 }), 0.09, 0.32);
    tick(o, r, { at: 0.12, f: 2100, q: 2, dur: 0.02, g: 0.3 });             // strap settle
  });
}

function buyConfirm(name) {
  return oneShot(name, 0.28, (o, r) => {
    const w = white(r, secs(0.28));
    seg(o, env(bp(w, 1950, 7), { attack: 0.001, tau: 0.045 }), 0, 0.7);     // terminal double-beep (resonant pings)
    seg(o, env(bp(w, 1950, 7), { attack: 0.001, tau: 0.045 }), 0.09, 0.7);
    seg(o, env(bp(w, 2900, 6), { attack: 0.001, tau: 0.08 }), 0.1, 0.4);    // confirm overtone bloom
    tick(o, r, { at: 0.17, f: 900, q: 1.4, dur: 0.025, g: 0.55 });          // latch clack
    thud(o, r, { at: 0.17, f: 240, dur: 0.07, g: 0.3 });
  });
}

function contractAccept(name) {
  return oneShot(name, 0.38, (o, r) => {
    const w = white(r, secs(0.38));
    seg(o, env(hp(w, 1800), { attack: 0.004, tau: 0.05 }), 0, 0.55);        // radio static burst
    seg(o, env(bp(w, 1500, 1.2), { attack: 0.004, tau: 0.06 }), 0.01, 0.5); // squelch body
    seg(o, env(bp(w, 920, 5), { attack: 0.001, tau: 0.11 }), 0.13, 0.65);   // decisive tactical tone
    seg(o, env(bp(w, 1840, 6), { attack: 0.001, tau: 0.07 }), 0.14, 0.35);
    tick(o, r, { at: 0.24, f: 1200, q: 2, dur: 0.02, g: 0.4 });             // key click
  });
}

function contractComplete(name) {
  return oneShot(name, 0.65, (o, r) => {
    const w = white(r, secs(0.65));
    const br = brown(r, secs(0.65));
    // triumphant low-brass/radio confirmation: stacked formant bands swell
    seg(o, env(lp(br, 340), { attack: 0.03, tau: 0.22 }), 0, 0.8);
    seg(o, env(bp(w, 392, 2.2), { attack: 0.02, tau: 0.2 }), 0.0, 0.5);
    seg(o, env(bp(w, 494, 2.2), { attack: 0.02, tau: 0.2 }), 0.03, 0.45);
    seg(o, env(bp(w, 587, 2.4), { attack: 0.02, tau: 0.18 }), 0.05, 0.5);
    seg(o, env(bp(w, 784, 3), { attack: 0.015, tau: 0.14 }), 0.07, 0.38);
    seg(o, env(bp(w, 2350, 5), { attack: 0.002, tau: 0.1 }), 0.1, 0.3);     // radio sheen
    tick(o, r, { at: 0.02, f: 700, q: 1.6, dur: 0.03, g: 0.4 });            // confirmation click
  });
}

function jetFlyby(name) {
  return oneShot(name, 2.6, (o, r) => {
    const w = white(r, secs(2.6));
    const br = brown(r, secs(2.6));
    // doppler-stepped turbine sweep: bandpass formant falls 1250 -> 420 Hz
    // across the pass while the low body swells then recedes
    const steps = 7;
    for (let i = 0; i < steps; i++) {
      const t0 = (i / steps) * 2.2;
      const f = 1250 * Math.pow(420 / 1250, i / (steps - 1));
      const g = 0.32 + 0.5 * Math.exp(-Math.pow((i - 3.4) / 1.7, 2));
      seg(o, env(bp(w, f, 1.1), { attack: 0.12, tau: 0.34 }), t0, g);
    }
    seg(o, env(lp(br, 500), { attack: 0.3, tau: 0.8 }), 0.2, 0.75);         // engine body
    seg(o, env(lp(br, 240), { attack: 0.4, tau: 0.9 }), 0.5, 0.6);          // chest thump of the pass
    seg(o, env(hp(w, 5000), { attack: 0.2, tau: 0.4 }), 0.4, 0.32);         // intake hiss peak
  });
}

function airstrikeBrrrt(name) {
  return oneShot(name, 1.4, (o, r) => {
    const w = white(r, secs(1.4));
    const br = brown(r, secs(1.4));
    // rotary-cannon rip: dense 45 ms thud train (~22 Hz shell cycle feel
    // under a 65 Hz body) over a tearing noise bed
    for (let i = 0; i < 20; i++) {
      thud(o, r, { at: i * 0.045, f: 150 - (i % 3) * 18, dur: 0.055, g: 0.75 });
      tick(o, r, { at: i * 0.045 + 0.004, f: 1600, q: 1.1, dur: 0.02, g: 0.35 });
    }
    seg(o, env(lp(br, 300), { attack: 0.005, tau: 0.35 }), 0, 0.85);        // 65 Hz-class body
    seg(o, env(bp(w, 700, 0.9), { attack: 0.004, tau: 0.22 }), 0, 0.6);     // tearing bed
    seg(o, env(hp(w, 2800), { attack: 0.003, tau: 0.16 }), 0.01, 0.4);
    thud(o, r, { at: 0.95, f: 58, dur: 0.42, g: 0.9 });                     // valley thunder tail
    seg(o, env(lp(br, 140), { attack: 0.03, tau: 0.3 }), 0.95, 0.55);
  });
}

/* ------------------------------------------------------ downed/arena/surge
 * Self-revive syringe hold, detention buzzer/win sting and the surge
 * redeploy alert: pulsed resonant bands, heartbeat thuds under a hiss
 * bed and metallic chirps — filtered-noise physical models only. */
function arenaBuzzer(name) {
  return oneShot(name, 0.75, (o, r) => {
    const w = white(r, secs(0.75));
    const br = brown(r, secs(0.75));
    // gritty steel-gate klaxon: rapid resonant pulses over a buzz body
    for (let i = 0; i < 11; i++) {
      seg(o, env(bp(w, 620, 1.6), { attack: 0.002, tau: 0.018 }), i * 0.055, 0.75);
      seg(o, env(bp(w, 1240, 2.2), { attack: 0.002, tau: 0.014 }), i * 0.055 + 0.008, 0.45);
    }
    seg(o, env(bp(br, 180, 1.4), { attack: 0.004, tau: 0.3 }), 0, 0.7);
    seg(o, env(lp(br, 420), { attack: 0.01, tau: 0.25 }), 0, 0.55);
    tick(o, r, { at: 0, f: 900, q: 1.2, dur: 0.03, g: 0.7 });               // gate slam
  });
}

function arenaWin(name) {
  return oneShot(name, 0.85, (o, r) => {
    const w = white(r, secs(0.85));
    const br = brown(r, secs(0.85));
    // punchy tactical percussion sting: low thumps + rising metallic pings
    thud(o, r, { at: 0, f: 120, dur: 0.3, g: 0.95 });
    thud(o, r, { at: 0.09, f: 95, dur: 0.35, g: 0.8 });
    seg(o, env(bp(w, 1560, 4), { attack: 0.001, tau: 0.09 }), 0.02, 0.55);
    seg(o, env(bp(w, 2090, 4), { attack: 0.001, tau: 0.1 }), 0.12, 0.5);
    seg(o, env(bp(w, 2790, 4), { attack: 0.001, tau: 0.13 }), 0.22, 0.45);
    seg(o, env(hp(w, 3400), { attack: 0.002, tau: 0.06 }), 0, 0.4);         // impact sizzle
    seg(o, env(lp(br, 300), { attack: 0.01, tau: 0.3 }), 0, 0.65);
    tick(o, r, { at: 0.3, f: 2600, q: 3, dur: 0.04, g: 0.4 });              // latch of victory
  });
}

function selfReviveLoop(name) {
  const r = mulberry(hashStr(name));
  const dur = 1.6;
  const xf = 0.3;
  const N = secs(dur + xf);
  const out = new Float32Array(N);
  const w = white(r, N);
  const br = brown(r, N);
  // steady injector hiss bed (wraps seamlessly through the crossfade)
  seg(out, env(lp(w, 1700), { attack: 0.06, tau: 3 }), 0, 0.5);
  seg(out, env(bp(br, 220, 1.1), { attack: 0.04, tau: 2 }), 0, 0.4);
  // heartbeat-pulse tension: twin low thuds per cycle
  for (const at of [0.11, 0.88]) {
    seg(out, flat(sineConst(54, 0.16, { attack: 0.004, tau: 0.07 }), at), at, 0.85);
    seg(out, flat(sineConst(58, 0.12, { attack: 0.004, tau: 0.06 }), at + 0.21), at + 0.21, 0.55);
  }
  seg(out, env(bp(w, 3200, 2), { attack: 0.02, tau: 0.5 }), 0.3, 0.16);     // pressurised hiss shimmer
  return normalize(loopXfade(out, dur, xf), -9);
}

function redeployAlert(name) {
  return oneShot(name, 0.65, (o, r) => {
    const w = white(r, secs(0.65));
    // urgent metallic radio siren: three rising chirps + static edge
    const chirp = (at, f0, f1, g) => {
      seg(o, env(bp(w, f0, 3), { attack: 0.002, tau: 0.05 }), at, g);
      seg(o, env(bp(w, f1, 3), { attack: 0.002, tau: 0.06 }), at + 0.05, g * 0.9);
    };
    chirp(0, 1350, 1850, 0.6);
    chirp(0.16, 1350, 1850, 0.65);
    chirp(0.32, 1500, 2200, 0.7);
    seg(o, env(hp(w, 2400), { attack: 0.002, tau: 0.03 }), 0, 0.35);        // radio static edge
    seg(o, env(bp(w, 440, 1.4), { attack: 0.003, tau: 0.09 }), 0.02, 0.4);
  });
}

function alertSense(name) {
  return oneShot(name, 0.22, (o, r) => {
    const w = white(r, secs(0.22));
    const br = brown(r, secs(0.22));
    // subtle low-mid sonar-cloth warning: muted pulse under a soft cloth swish
    seg(o, env(bp(w, 190, 1.2), { attack: 0.01, tau: 0.09 }), 0, 0.55);
    seg(o, env(bp(w, 380, 2), { attack: 0.008, tau: 0.07 }), 0.01, 0.32);
    seg(o, env(lp(br, 300), { attack: 0.01, tau: 0.1 }), 0, 0.5);
    seg(o, env(bp(w, 950, 0.8), { attack: 0.005, tau: 0.05 }), 0.03, 0.16); // cloth edge
    tick(o, r, { at: 0.02, f: 190, q: 1, dur: 0.05, g: 0.3 });
  });
}

/* ------------------------------------------------ scanners / field gear
 * Bio-scanner pulses, silent-step inhale, interceptor pod latch/snap and
 * the munitions crate thud: filtered-noise physical models, no synth beeps. */
function scannerSweep(name) {
  return oneShot(name, 0.18, (o, r) => {
    const w = white(r, secs(0.18));
    const br = brown(r, secs(0.18));
    // ultra-subtle tactical sonar pulse: soft band swell, fast decay
    seg(o, env(bp(w, 720, 2.5), { attack: 0.004, tau: 0.055 }), 0, 0.5);
    seg(o, env(lp(br, 500), { attack: 0.006, tau: 0.07 }), 0, 0.28);
    seg(o, env(bp(w, 1440, 3), { attack: 0.003, tau: 0.03 }), 0.005, 0.18);
  });
}

function scannerPing(name) {
  return oneShot(name, 0.22, (o, r) => {
    const w = white(r, secs(0.22));
    // twin crisp radar blips on contact
    for (const at of [0, 0.09]) {
      seg(o, env(bp(w, 1560, 4), { attack: 0.001, tau: 0.028 }), at, 0.55);
      seg(o, env(bp(w, 2090, 4), { attack: 0.001, tau: 0.022 }), at + 0.008, 0.4);
    }
    seg(o, env(hp(w, 3200), { attack: 0.001, tau: 0.02 }), 0.002, 0.22); // glassy edge
  });
}

function silentStepOn(name) {
  return oneShot(name, 0.42, (o, r) => {
    const w = white(r, secs(0.42));
    const br = brown(r, secs(0.42));
    // deep airy focus inhale: slow band swell over a low breath body
    seg(o, env(bp(w, 320, 0.7), { attack: 0.13, tau: 0.16 }), 0, 0.65);
    seg(o, env(lp(br, 240), { attack: 0.1, tau: 0.2 }), 0, 0.5);
    seg(o, env(bp(w, 640, 1.1), { attack: 0.16, tau: 0.1 }), 0.04, 0.3);
    seg(o, env(hp(w, 1900), { attack: 0.2, tau: 0.05 }), 0.22, 0.12); // exhale tail
  });
}

function podDeploy(name) {
  return oneShot(name, 0.3, (o, r) => {
    const w = white(r, secs(0.3));
    const br = brown(r, secs(0.3));
    // compact tripod click-lock: two metallic ticks over a floor thump
    tick(o, r, { at: 0, f: 1500, q: 2, dur: 0.035, g: 0.7 });
    seg(o, env(bp(w, 2300, 3), { attack: 0.001, tau: 0.02 }), 0.004, 0.4);
    thud(o, r, { at: 0.03, f: 110, dur: 0.16, g: 0.55 });
    tick(o, r, { at: 0.14, f: 900, q: 1.6, dur: 0.04, g: 0.55 }); // latch
    seg(o, env(lp(br, 380), { attack: 0.008, tau: 0.1 }), 0.02, 0.4);
  });
}

function podIntercept(name) {
  return oneShot(name, 0.26, (o, r) => {
    const w = white(r, secs(0.26));
    const br = brown(r, secs(0.26));
    // high-voltage capacitor snap + mini airburst pop
    seg(o, env(hp(w, 2800), { attack: 0.001, tau: 0.03 }), 0, 0.8);
    seg(o, env(bp(w, 2600, 5), { attack: 0.001, tau: 0.045 }), 0, 0.55);
    tick(o, r, { at: 0.004, f: 3400, q: 2.5, dur: 0.03, g: 0.6 });
    thud(o, r, { at: 0.015, f: 180, dur: 0.14, g: 0.5 }); // airburst pop body
    seg(o, env(lp(br, 600), { attack: 0.004, tau: 0.08 }), 0.01, 0.35);
  });
}

function crateDeploy(name) {
  return oneShot(name, 0.34, (o, r) => {
    const w = white(r, secs(0.34));
    const br = brown(r, secs(0.34));
    // heavy hollow steel ammo-box thud + latch clink
    thud(o, r, { at: 0, f: 72, dur: 0.3, g: 0.95 });
    seg(o, env(lp(br, 280), { attack: 0.004, tau: 0.14 }), 0, 0.7);
    seg(o, env(bp(w, 460, 1.4), { attack: 0.003, tau: 0.09 }), 0.002, 0.5); // hollow shell ring
    tick(o, r, { at: 0.13, f: 1100, q: 2, dur: 0.03, g: 0.45 }); // latch clink
    seg(o, env(hp(w, 2600), { attack: 0.002, tau: 0.025 }), 0.13, 0.2);
  });
}

/* --------------------------------------------------------------- one-shots */

function oneShot(name, dur, render) {
  const r = mulberry(hashStr(name));
  const out = new Float32Array(secs(dur));
  render(out, r);
  return normalize(out, -1);
}

function explosion(name, close) {
  return oneShot(name, close ? 1.8 : 2.4, (out, r) => {
    const N = out.length;
    const br = brown(r, N);
    const w = white(r, N);
    const body = lpVar(br, close ? 850 : 300, close ? 75 : 60);
    seg(out, env(body, { attack: 0.002, tau: close ? 0.5 : 0.85 }), 0, 1);
    seg(out, env(lp(w, close ? 500 : 240), { attack: 0.001, tau: close ? 0.3 : 0.5 }), 0, 0.7);
    seg(out, env(hp(w, 1600), { attack: 0.0005, tau: 0.01 }), 0, close ? 0.85 : 0.15);
    seg(out, sineConst(close ? 44 : 40, 1.2, { tau: close ? 0.35 : 0.6 }), 0, close ? 0.9 : 0.7);
    const d = drive(out, close ? 1.5 : 1.2);
    for (let i = 0; i < N; i++) out[i] = out[i] * 0.4 + d[i] * 0.75;
  });
}

function creak(out, r, { at = 0, f = 560, q = 6, dur = 0.7, g = 0.5, wobble = 4.7 }) {
  const w = white(r, secs(dur));
  const src = bp(w, f, q);
  const am = new Float32Array(src.length);
  // slow noise-driven AM makes the band squeal hesitate like a real hinge
  const slow = lp(white(r, src.length), 6);
  for (let i = 0; i < src.length; i++) {
    const t = i / SR;
    const gate = 0.45 + 0.55 * Math.max(0, Math.min(1, 0.5 + slow[i] * 1.4 + 0.3 * Math.sin(TAU * wobble * t)));
    am[i] = src[i] * gate;
  }
  seg(out, env(am, { attack: 0.03, tau: dur / 2.2 }), at, g);
}

/** Slot name -> renderer. Loops flagged in LOOPS below. */
const RENDERERS = {
  ...Object.fromEntries(Object.entries(GUNSHOT_CFGS).map(([k, cfg]) => [k, () => gunshot(k, cfg)])),
  bolt_click: () => oneShot("bolt_click", 0.07, (o, r) => {
    tick(o, r, { f: 3400, q: 2, dur: 0.03, g: 0.85 });
    tick(o, r, { at: 0.009, f: 5200, q: 3, dur: 0.02, g: 0.4 });
  }),
  reload_mag_out: () => oneShot("reload_mag_out", 0.22, (o, r) => {
    slideNoise(o, r, { f: 900, q: 1.2, dur: 0.14, g: 0.6, tau: 0.05 });
    tick(o, r, { at: 0.13, f: 2400, q: 2, dur: 0.03, g: 0.5 });
    tick(o, r, { at: 0.17, f: 1800, q: 2, dur: 0.03, g: 0.35 });
  }),
  reload_mag_in: () => oneShot("reload_mag_in", 0.18, (o, r) => {
    thud(o, r, { f: 300, dur: 0.09, g: 0.85 });
    tick(o, r, { at: 0.02, f: 1700, q: 2, dur: 0.03, g: 0.5 });
    tick(o, r, { at: 0.07, f: 2600, q: 2.5, dur: 0.025, g: 0.4 });
  }),
  reload_bolt: () => oneShot("reload_bolt", 0.14, (o, r) => {
    const w = white(r, secs(0.12));
    seg(o, env(comb(bp(w, 2800, 2), 2.8, 0.6), { attack: 0.001, tau: 0.025 }), 0, 0.75);
    tick(o, r, { at: 0.05, f: 3600, q: 2.5, dur: 0.025, g: 0.5 });
  }),
  shell_drop: () => oneShot("shell_drop", 0.2, (o, r) => {
    tick(o, r, { f: 5200, q: 6, dur: 0.1, g: 0.4 });
    tick(o, r, { at: 0.07, f: 6400, q: 6, dur: 0.08, g: 0.24 });
  }),
  weapon_swap: () => oneShot("weapon_swap", 0.26, (o, r) => {
    slideNoise(o, r, { f: 650, q: 1, dur: 0.18, g: 0.5, tau: 0.09 });
    thud(o, r, { at: 0.11, f: 180, dur: 0.1, g: 0.3 });
  }),
  hit_flesh: () => oneShot("hit_flesh", 0.07, (o, r) => {
    tick(o, r, { f: 1700, q: 1, dur: 0.032, g: 0.95 });
    thud(o, r, { f: 240, dur: 0.05, g: 0.25 });
  }),
  hit_armor: () => oneShot("hit_armor", 0.09, (o, r) => {
    tick(o, r, { f: 3300, q: 2, dur: 0.04, g: 0.85 });
    const w = white(r, secs(0.08));
    seg(o, env(comb(bp(w, 4200, 2.5), 1.9, 0.55), { attack: 0.001, tau: 0.02 }), 0, 0.4);
  }),
  armor_break: () => oneShot("armor_break", 0.5, (o, r) => {
    tick(o, r, { f: 5000, q: 1, dur: 0.04, g: 0.7, type: "highpass" });
    tick(o, r, { at: 0.02, f: 2100, q: 1.5, dur: 0.05, g: 0.5 });
    grains(o, r, { count: 26, fMin: 2800, fMax: 7500, dur: 0.3, g: 0.55 });
  }),
  hit_headshot: () => oneShot("hit_headshot", 0.14, (o, r) => {
    const w = white(r, secs(0.1));
    seg(o, env(lp(w, 900), { attack: 0.001, tau: 0.028 }), 0, 0.95);
    tick(o, r, { at: 0.002, f: 4300, q: 2.5, dur: 0.03, g: 0.7 });
  }),
  kill_confirm: () => oneShot("kill_confirm", 0.22, (o, r) => {
    seg(o, sineConst(65, 0.2, { tau: 0.035 }), 0, 0.95);
    tick(o, r, { f: 1700, q: 1, dur: 0.032, g: 0.6 });
  }),
  squad_wipe: () => oneShot("squad_wipe", 0.65, (o, r) => {
    seg(o, sineConst(65, 0.3, { tau: 0.05 }), 0, 0.9);
    tick(o, r, { f: 1700, q: 1, dur: 0.032, g: 0.65 });
    tick(o, r, { at: 0.09, f: 1700, q: 1, dur: 0.032, g: 0.5 });
    tick(o, r, { at: 0.18, f: 2300, q: 1.5, dur: 0.04, g: 0.45 });
    grains(o, r, { at: 0.05, count: 8, fMin: 4000, fMax: 7500, dur: 0.25, g: 0.18 });
  }),
  plate_pull: () => oneShot("plate_pull", 0.34, (o, r) => {
    const w = white(r, secs(0.32));
    const src = bp(w, 1300, 1.1);
    const gate = lp(white(r, src.length), 38);
    const e = env(src, { attack: 0.01, tau: 0.13 });
    for (let i = 0; i < e.length; i++) {
      const g = 0.3 + 0.7 * Math.max(0, Math.min(1, 0.5 + gate[i] * 2.2));
      o[i] += e[i] * g * 0.85;
    }
  }),
  plate_shove: () => oneShot("plate_shove", 0.24, (o, r) => {
    thud(o, r, { f: 200, dur: 0.16, g: 0.85 });
    slideNoise(o, r, { f: 700, q: 1, dur: 0.14, g: 0.3, tau: 0.06 });
  }),
  plate_lock: () => oneShot("plate_lock", 0.14, (o, r) => {
    tick(o, r, { f: 2600, q: 2, dur: 0.04, g: 0.85 });
    tick(o, r, { at: 0.015, f: 3900, q: 2.5, dur: 0.03, g: 0.5 });
    thud(o, r, { at: 0.005, f: 320, dur: 0.06, g: 0.4 });
  }),
  stim_inject: () => oneShot("stim_inject", 0.38, (o, r) => {
    const w = white(r, secs(0.36));
    seg(o, env(hp(w, 3800), { attack: 0.012, tau: 0.11 }), 0, 0.55); // pressurized snap-hiss
    tick(o, r, { at: 0.02, f: 1500, q: 2, dur: 0.03, g: 0.55 });       // plunger latch click
    thud(o, r, { at: 0.05, f: 240, dur: 0.08, g: 0.32 });              // heartbeat kick
    seg(o, sineConst(64, 0.12, { tau: 0.05 }), 0.09, 0.3);             // second soft thump
  }),
  pin_pull: () => oneShot("pin_pull", 0.18, (o, r) => {
    tick(o, r, { at: 0.0, f: 4200, q: 3.2, dur: 0.035, g: 0.55 });     // ring pull break
    seg(o, sineConst(5100, 0.06, { tau: 0.02 }), 0.004, 0.3);          // steel ring ping
    tick(o, r, { at: 0.028, f: 3100, q: 2.6, dur: 0.03, g: 0.5 });     // spoon spring snap
    seg(o, sineConst(2600, 0.09, { tau: 0.035 }), 0.032, 0.26);        // spoon twang
    const w = white(r, secs(0.06));
    seg(o, env(hp(w, 5000), { attack: 0.001, tau: 0.02 }), 0.03, 0.22);
  }),
  grenade_bounce: () => oneShot("grenade_bounce", 0.14, (o, r) => {
    tick(o, r, { at: 0.0, f: 2900, q: 2.8, dur: 0.03, g: 0.6 });       // hard shell clink
    seg(o, sineConst(3400, 0.05, { tau: 0.016 }), 0.001, 0.32);        // tink partial
    seg(o, sineConst(1950, 0.08, { tau: 0.03 }), 0.003, 0.22);         // hollow body ring
    thud(o, r, { at: 0.0, f: 380, dur: 0.045, g: 0.3 });               // concrete bed thock
  }),
  sticky_beep: () => oneShot("sticky_beep", 0.14, (o, r) => {
    seg(o, sineConst(2350, 0.055, { tau: 0.03 }), 0.005, 0.5);      // piezo chirp body
    seg(o, sineConst(4700, 0.05, { tau: 0.02 }), 0.005, 0.22);         // piezo harmonic sting
    const w = white(r, secs(0.03));
    seg(o, env(hp(w, 6000), { attack: 0.001, tau: 0.012 }), 0.004, 0.25);
  }),
  drill_burrow: () => oneShot("drill_burrow", 1.4, (o, r) => {
    const w = white(r, secs(1.35));
    const grind = bp(w, 900, 1.1);
    seg(o, env(grind, { attack: 0.05, tau: 0.5 }), 0, 0.55);           // concrete grind bed
    for (let k = 0; k < 26; k++) {
      const at = 0.04 + k * 0.052 + (r() - 0.5) * 0.012;
      const f = 1300 + k * 55 + (r() - 0.5) * 220;                     // rising bit whine
      tick(o, r, { at, f, q: 4.5, dur: 0.03, g: 0.22 });
    }
    seg(o, sineConst(1180, 1.1, { tau: 0.55 }), 0.08, 0.1);            // motor whine fundamental
    const w2 = white(r, secs(0.3));
    seg(o, env(lp(w2, 500), { attack: 0.02, tau: 0.2 }), 0, 0.3);      // dust rumble
    for (let k = 0; k < 9; k++) grains(o, r, { at: 0.06 + k * 0.15, count: 3, fMin: 1800, fMax: 4200, dur: 0.06, g: 0.2, q: 2 });
  }),
  thermite_burn_loop: () => {
    const r = mulberry(hashStr("thermite_burn_loop"));
    const dur = 1.6;
    const xf = 0.3;
    const N = secs(dur + xf);
    const out = new Float32Array(N);
    const w = white(r, N);
    seg(out, env(hp(w, 2600), { attack: 0.05, tau: 2 }), 0, 0.5);      // fierce chemical hiss
    const w2 = white(r, N);
    seg(out, env(bp(w2, 5200, 0.9), { attack: 0.05, tau: 2 }), 0, 0.5);
    for (let k = 0; k < 240; k++) {                                     // magnesium crackle pops
      const at = r() * dur;
      const f = 2800 + r() * 3800;
      tick(out, r, { at, f, q: 3, dur: 0.012 + r() * 0.02, g: 0.12 + r() * 0.22 });
    }
    seg(out, sineConst(320, 0.5, { tau: 0.6 }), 0.1, 0.05);
    return normalize(loopXfade(out, dur, xf), -7);
  },
  pulse_scan: () => oneShot("pulse_scan", 0.55, (o, r) => {
    const chirp = new Float32Array(secs(0.4));
    for (let i = 0; i < chirp.length; i++) {
      const t = i / SR;
      const f = 240 + 1500 * (t / 0.38);
      chirp[i] = Math.sin(2 * Math.PI * f * t) * Math.exp(-t * 3.2);
    }
    seg(o, chirp, 0, 0.5);                                             // deep sonar sweep up
    seg(o, sineConst(1560, 0.14, { tau: 0.05 }), 0.3, 0.3);            // digital lock chime
    seg(o, sineConst(2340, 0.12, { tau: 0.045 }), 0.34, 0.2);
  }),
  suv_idle: () => engineLoop("suv_idle", { pps: 35, formantF: 320, formantG: 0.5, puffHz: 650, jitter: 0.03 }),
  suv_rev: () => engineLoop("suv_rev", { pps: 120, formantF: 430, formantG: 0.45, puffHz: 900, jitter: 0.02 }),
  atv_loop: () => engineLoop("atv_loop", { pps: 47, formantF: 500, formantG: 0.35, puffHz: 800, barkF: 720, jitter: 0.05, missEvery: 7 }),
  tire_skid: () => tireSkidLoop("tire_skid"),
  tire_flat_loop: () => tireFlatLoop("tire_flat_loop"),
  low_hp_breath_loop: () => lowHpBreathLoop("low_hp_breath_loop"),
self_revive_loop: () => selfReviveLoop("self_revive_loop"),
  car_crash: () => oneShot("car_crash", 0.85, (o, r) => {
    thud(o, r, { f: 300, dur: 0.3, g: 1.0 });
    const w = white(r, secs(0.4));
    seg(o, env(comb(bp(w, 1800, 1.4), 3, 0.55), { attack: 0.001, tau: 0.12 }), 0, 0.8);
    grains(o, r, { count: 16, fMin: 2400, fMax: 7000, dur: 0.35, g: 0.45 });
    seg(o, sineConst(52, 0.35, { tau: 0.12 }), 0, 0.6);
  }),
  car_door: () => oneShot("car_door", 0.16, (o, r) => {
    thud(o, r, { f: 170, dur: 0.1, g: 0.95 });
    tick(o, r, { at: 0.012, f: 2100, q: 2, dur: 0.03, g: 0.5 });
  }),
  explosion_close: () => explosion("explosion_close", true),
  explosion_far: () => explosion("explosion_far", false),
  molotov_shatter: () => oneShot("molotov_shatter", 0.85, (o, r) => {
    grains(o, r, { count: 18, fMin: 3000, fMax: 8000, dur: 0.2, g: 0.55 });
    tick(o, r, { f: 4800, q: 1, dur: 0.04, g: 0.7, type: "highpass" });
    slideNoise(o, r, { at: 0.03, f: 750, q: 0.9, dur: 0.7, g: 0.6, tau: 0.3 });
  }),
  fire_loop: () => fireLoop("fire_loop"),
  plane_interior_loop: () => planeInteriorLoop("plane_interior_loop"),
  plane_exterior_loop: () => planeExteriorLoop("plane_exterior_loop"),
  skydive_wind_loop: () => skydiveWindLoop("skydive_wind_loop"),
  chute_flutter_loop: () => chuteFlutterLoop("chute_flutter_loop"),
  arena_buzzer: () => arenaBuzzer("arena_buzzer"),
  arena_win: () => arenaWin("arena_win"),
  redeploy_alert: () => redeployAlert("redeploy_alert"),
  alert_sense: () => alertSense("alert_sense"),
  scanner_sweep: () => scannerSweep("scanner_sweep"),
  scanner_ping: () => scannerPing("scanner_ping"),
  silent_step_on: () => silentStepOn("silent_step_on"),
  pod_deploy: () => podDeploy("pod_deploy"),
  pod_intercept: () => podIntercept("pod_intercept"),
  crate_deploy: () => crateDeploy("crate_deploy"),
  cash_pickup: () => cashPickup("cash_pickup"),
  buy_confirm: () => buyConfirm("buy_confirm"),
  contract_accept: () => contractAccept("contract_accept"),
  contract_complete: () => contractComplete("contract_complete"),
  jet_flyby: () => jetFlyby("jet_flyby"),
  airstrike_brrrt: () => airstrikeBrrrt("airstrike_brrrt"),
  knife_throw: () => knifeThrow("knife_throw"),
  knife_impact_flesh: () => knifeImpactFlesh("knife_impact_flesh"),
  knife_impact_hard: () => knifeImpactHard("knife_impact_hard"),
  knife_pickup: () => knifePickup("knife_pickup"),
  melee_swing: () => meleeSwing("melee_swing"),
  melee_hit: () => meleeHit("melee_hit"),
  ramp_hydraulic: () => oneShot("ramp_hydraulic", 1.6, (o, r) => {
    const w = white(r, secs(1.6));
    // electric servo whine climbing in stages as the ramp drives down
    seg(o, env(bp(w, 620, 7), { attack: 0.12, tau: 0.5 }), 0.02, 0.32);
    seg(o, env(bp(w, 880, 7), { attack: 0.05, tau: 0.35 }), 0.14, 0.28);
    seg(o, env(bp(w, 1180, 6), { attack: 0.05, tau: 0.3 }), 0.36, 0.24);
    seg(o, env(bp(w, 1240, 5), { attack: 0.04, tau: 1.1 }), 0.58, 0.18);
    grains(o, r, { at: 0.15, count: 22, fMin: 2400, fMax: 4200, dur: 0.9, g: 0.15, q: 5 }); // gear chatter
    tick(o, r, { at: 0.02, f: 1500, q: 2, dur: 0.03, g: 0.5 });                               // latch release
    // end-of-travel steel clunk + ring
    thud(o, r, { at: 1.32, f: 240, dur: 0.16, g: 0.9 });
    tick(o, r, { at: 1.32, f: 850, q: 1.5, dur: 0.05, g: 0.7 });
    seg(o, env(comb(bp(w, 2100, 2), 4.5, 0.5), { attack: 0.001, tau: 0.09 }), 1.34, 0.35);
  }),
  jump_horn: () => oneShot("jump_horn", 0.85, (o, r) => {
    const w = white(r, secs(0.85));
    // harsh klaxon: saturated resonant noise bands, hard attack, choked tail
    seg(o, env(drive(bp(w, 430, 1.6), 2.6), { attack: 0.008, tau: 0.5 }), 0, 0.8);
    seg(o, env(drive(bp(w, 860, 1.2), 2.2), { attack: 0.008, tau: 0.42 }), 0, 0.55);
    seg(o, env(bp(w, 1750, 3), { attack: 0.005, tau: 0.3 }), 0, 0.35);
    seg(o, env(bp(w, 215, 1.4), { attack: 0.008, tau: 0.45 }), 0, 0.4);
    for (let i = 0; i < o.length; i++) {
      const t = i / SR;
      o[i] *= 0.72 + 0.28 * Math.sin(TAU * 28 * t); // diaphragm roughness
    }
  }),
  chute_open: () => oneShot("chute_open", 0.65, (o, r) => {
    const w = white(r, secs(0.65));
    const pk = pink(r, secs(0.65));
    seg(o, env(bp(w, 1500, 0.9), { attack: 0.006, tau: 0.16 }), 0, 1.0);   // fabric snap crack
    seg(o, env(bp(w, 640, 0.8), { attack: 0.03, tau: 0.24 }), 0.02, 0.8);  // canopy fill whoosh
    seg(o, env(lp(pk, 900), { attack: 0.1, tau: 0.3 }), 0.03, 0.5);        // low inflation rush
    tick(o, r, { at: 0.01, f: 2400, q: 2, dur: 0.03, g: 0.5 });             // harness slap
    tick(o, r, { at: 0.08, f: 1900, q: 2, dur: 0.03, g: 0.35 });
  }),
  chute_cut: () => oneShot("chute_cut", 0.28, (o, r) => {
    const w = white(r, secs(0.28));
    tick(o, r, { at: 0, f: 2600, q: 3, dur: 0.025, g: 0.9 });               // release click
    seg(o, env(hp(w, 3200), { attack: 0.0005, tau: 0.018 }), 0, 0.7);      // strap snap
    seg(o, env(bp(w, 5200, 9), { attack: 0.001, tau: 0.07 }), 0.004, 0.5); // buckle ping
    seg(o, env(comb(bp(w, 3000, 2), 2.2, 0.45), { attack: 0.001, tau: 0.05 }), 0.01, 0.4);
    thud(o, r, { at: 0.01, f: 600, dur: 0.06, g: 0.3 });                    // strap slap
  }),
  land_heavy: () => oneShot("land_heavy", 0.4, (o, r) => {
    const br = brown(r, secs(0.4));
    thud(o, r, { at: 0, f: 150, dur: 0.28, g: 1.0 });                       // boots meet ground
    seg(o, env(lp(br, 320), { attack: 0.002, tau: 0.1 }), 0, 0.8);
    seg(o, sineConst(54, 0.3, { tau: 0.09 }), 0, 0.55);                    // chest-thump body
    grains(o, r, { at: 0.02, count: 7, fMin: 2400, fMax: 5200, dur: 0.22, g: 0.4, q: 3 }); // gear rattle
    tick(o, r, { at: 0.05, f: 480, q: 2, dur: 0.04, g: 0.5 });             // buckle knock
    tick(o, r, { at: 0.14, f: 3100, q: 3, dur: 0.02, g: 0.3 });
  }),
  smoke_hiss: () => oneShot("smoke_hiss", 1.7, (o, r) => {
    const w = white(r, secs(1.65));
    seg(o, env(bp(w, 4200, 0.8), { attack: 0.3, tau: 1.4 }), 0, 0.5);
  }),
  flash_bang: () => oneShot("flash_bang", 0.75, (o, r) => {
    const w = white(r, secs(0.2));
    seg(o, env(hp(w, 1800), { attack: 0.0005, tau: 0.008 }), 0, 1.0);
    seg(o, env(bp(w, 900, 1), { attack: 0.001, tau: 0.05 }), 0, 0.5);
    seg(o, sineConst(3200, 0.65, { tau: 0.22 }), 0, 0.34);
  }),
  glass_crack: () => oneShot("glass_crack", 0.2, (o, r) => {
    tick(o, r, { f: 5200, q: 1, dur: 0.04, g: 0.65, type: "highpass" });
    grains(o, r, { count: 7, fMin: 3200, fMax: 6800, dur: 0.09, g: 0.6 });
  }),
  glass_shatter: () => oneShot("glass_shatter", 0.7, (o, r) => {
    tick(o, r, { f: 4800, q: 1, dur: 0.05, g: 0.8, type: "highpass" });
    grains(o, r, { count: 30, fMin: 2600, fMax: 8200, dur: 0.45, g: 0.55 });
    thud(o, r, { f: 500, dur: 0.08, g: 0.3 });
  }),
  door_bash: () => oneShot("door_bash", 0.55, (o, r) => {
    thud(o, r, { f: 170, dur: 0.2, g: 1.0 });
    tick(o, r, { at: 0.01, f: 700, q: 1.2, dur: 0.05, g: 0.6 });
    grains(o, r, { at: 0.02, count: 14, fMin: 900, fMax: 3200, dur: 0.3, g: 0.5, q: 2.5 });
  }),
  breath_recover: () => oneShot("breath_recover", 0.65, (o, r) => {
    const w = white(r, secs(0.65));
    // one long relieved exhale: airy band swelling, then settling away
    seg(o, env(bp(w, 520, 0.8), { attack: 0.06, tau: 0.34 }), 0, 0.9);
    seg(o, env(lpVar(w, 900, 240), { attack: 0.04, tau: 0.3 }), 0.02, 0.5);
    thud(o, r, { at: 0.02, f: 120, dur: 0.2, g: 0.35 }); // chest release
  }),
  slide_gravel: () => oneShot("slide_gravel", 0.55, (o, r) => {
    const w = white(r, secs(0.55));
    // boot/fabric scrape: mid-band roar with a fast attack, gritty decay
    seg(o, env(bp(w, 1400, 0.9), { attack: 0.008, tau: 0.22 }), 0, 0.85);
    seg(o, env(hp(w, 3000), { attack: 0.005, tau: 0.12 }), 0.01, 0.5); // gravel hiss
    seg(o, env(lp(w, 420), { attack: 0.01, tau: 0.18 }), 0, 0.55); // cloth weight
    grains(o, r, { at: 0.02, count: 20, fMin: 1600, fMax: 6200, dur: 0.1, g: 0.4, q: 2.5 }); // kicking grit
    thud(o, r, { at: 0.01, f: 180, dur: 0.12, g: 0.5 }); // boot dig-in
  }),
  tire_pop: () => oneShot("tire_pop", 0.38, (o, r) => {
    const w = white(r, secs(0.36));
    // bead-seat crack: full-band snap in the first 15 ms
    seg(o, env(hp(w, 900), { attack: 0.0005, tau: 0.012 }), 0, 1.0);
    thud(o, r, { f: 240, dur: 0.09, g: 0.8 }); // rubber body thump
    // pssshh: escaping air, bright hiss decaying over ~0.3 s
    seg(o, env(bp(w, 2400, 0.7), { attack: 0.001, tau: 0.16 }), 0.005, 0.75);
    seg(o, env(lp(w, 700), { attack: 0.004, tau: 0.1 }), 0.02, 0.5);
    grains(o, r, { at: 0.01, count: 9, fMin: 1800, fMax: 5200, dur: 0.12, g: 0.35, q: 2 }); // debris ticks
  }),
  door_open: () => oneShot("door_open", 0.85, (o, r) => {
    tick(o, r, { f: 1900, q: 2, dur: 0.03, g: 0.5 });
    creak(o, r, { f: 560, q: 6, dur: 0.7, g: 0.5 });
    tick(o, r, { at: 0.55, f: 1500, q: 2, dur: 0.03, g: 0.3 });
  }),
  crate_hum: () => crateHumLoop("crate_hum"),
  zip_attach: () => oneShot("zip_attach", 0.24, (o, r) => {
    const w = white(r, secs(0.22));
    // carabiner gate snap: twin full-band clacks ~45 ms apart + housing knock
    seg(o, env(hp(w, 1800), { attack: 0.0005, tau: 0.018 }), 0, 1.0);
    seg(o, env(bp(w, 4200, 3), { attack: 0.0005, tau: 0.01 }), 0.004, 0.7);
    seg(o, env(hp(w, 2000), { attack: 0.0005, tau: 0.015 }), 0.045, 0.8);
    thud(o, r, { f: 900, dur: 0.05, g: 0.35 });
    seg(o, env(bp(w, 6100, 9), { attack: 0.001, tau: 0.07 }), 0.01, 0.25); // spring ring tail
  }),
  zip_detach: () => oneShot("zip_detach", 0.26, (o, r) => {
    const w = white(r, secs(0.24));
    // harness release snap + the pulley spinning free with an air burst
    seg(o, env(bp(w, 1500, 1.5), { attack: 0.0008, tau: 0.03 }), 0, 0.9);
    seg(o, env(hp(w, 1200), { attack: 0.0005, tau: 0.012 }), 0.006, 0.7);
    thud(o, r, { f: 420, dur: 0.08, g: 0.5 });
    seg(o, env(bp(w, 2600, 0.7), { attack: 0.002, tau: 0.09 }), 0.015, 0.55);
    seg(o, env(lp(w, 900), { attack: 0.003, tau: 0.12 }), 0.02, 0.4);
    grains(o, r, { at: 0.01, count: 5, fMin: 2200, fMax: 4800, dur: 0.08, g: 0.3, q: 3 });
  }),
  zip_motor_loop: () => zipMotorLoop("zip_motor_loop"),
  mortar_whistle: () => oneShot("mortar_whistle", 0.75, (o, r) => {
    const dur = 0.75;
    const N = secs(dur);
    const w = white(r, N);
    // falling-shell scream: resonant sweep 3400→850 Hz with tumble wobble,
    // hard cut at the end (the sample is timed to the impact frame).
    for (let i = 0; i < N; i++) {
      const t = i / SR;
      const u = t / dur;
      const f = 3400 * Math.pow(850 / 3400, u * u * 0.85 + u * 0.15);
      const wob = 1 + 0.03 * Math.sin(TAU * 9 * t + u * 4);
      const envv = Math.min(1, t / 0.12) * (t < dur - 0.02 ? 1 : 0.12);
      const s1 = Math.sin(TAU * f * wob * t);
      const s2 = Math.sin(TAU * f * 2.02 * wob * t);
      o[i] += (s1 * 0.5 + s2 * 0.14) * envv;
      o[i] += w[i] * 0.05 * envv; // airframe wind rush under the scream
    }
  }),
  mortar_impact: () => oneShot("mortar_impact", 0.95, (o, r) => {
    const br = brown(r, secs(0.95));
    // bass concussion: sub thump + lowpassed brown roar
    thud(o, r, { f: 58, dur: 0.34, g: 1.0 });
    seg(o, env(lp(br, 130), { attack: 0.001, tau: 0.3 }), 0, 0.9);
    seg(o, env(bp(br, 320, 0.8), { attack: 0.001, tau: 0.18 }), 0.002, 0.5);
    grains(o, r, { at: 0.005, count: 26, fMin: 1800, fMax: 7000, dur: 0.28, g: 0.4, q: 2 }); // dirt crackle
    tick(o, r, { at: 0.001, f: 2400, q: 0.8, dur: 0.03, g: 0.4, type: "highpass" });
  }),
  loadout_flare: () => oneShot("loadout_flare", 1.6, (o, r) => {
    const w = white(r, secs(1.6));
    // canister pop, then a sustained chemical-smokegenerator hiss
    seg(o, env(hp(w, 1500), { attack: 0.0005, tau: 0.02 }), 0, 0.9);
    tick(o, r, { f: 2100, q: 2.5, dur: 0.05, g: 0.6 });
    thud(o, r, { f: 340, dur: 0.07, g: 0.4 });
    seg(o, env(bp(w, 3900, 0.7), { attack: 0.06, tau: 0.85 }), 0.015, 0.55); // generator hiss
    seg(o, env(bp(w, 1500, 1.0), { attack: 0.05, tau: 0.7 }), 0.015, 0.3);   // smoke body
    grains(o, r, { at: 0.03, count: 10, fMin: 2600, fMax: 6500, dur: 0.12, g: 0.2, q: 3 }); // grit in the jet
  }),
  loadout_land: () => oneShot("loadout_land", 0.55, (o, r) => {
    const w = white(r, secs(0.55));
    // armored crate slam: deep thud + steel clang ring + latch rattle
    thud(o, r, { f: 85, dur: 0.22, g: 1.0 });
    seg(o, env(lp(w, 500), { attack: 0.001, tau: 0.12 }), 0, 0.6); // dust burst body
    seg(o, env(bp(w, 2350, 6), { attack: 0.0008, tau: 0.16 }), 0.001, 0.55); // clang partial
    seg(o, env(bp(w, 3650, 8), { attack: 0.0008, tau: 0.1 }), 0.002, 0.35);
    tick(o, r, { at: 0.045, f: 2900, q: 4, dur: 0.04, g: 0.5 });  // latch slap
    grains(o, r, { at: 0.05, count: 12, fMin: 2400, fMax: 6800, dur: 0.14, g: 0.45, q: 3 }); // rattle
    thud(o, r, { at: 0.12, f: 140, dur: 0.08, g: 0.35 });          // settling knock
  }),
  drone_hum_loop: () => droneHumLoop("drone_hum_loop"),
  train_chug_loop: () => trainChugLoop("train_chug_loop"),
  optic_toggle: () => opticToggle("optic_toggle"),
  optic_zoom: () => opticZoom("optic_zoom"),
  breath_hold: () => breathHold("breath_hold"),
  rail_crossing_clunk: () => railCrossingClunk("rail_crossing_clunk"),
  crossing_bell_loop: () => crossingBellLoop("crossing_bell_loop"),
  waterfall_loop: () => waterfallLoop("waterfall_loop"),
  fountain_loop: () => fountainLoop("fountain_loop"),
  train_horn: () => oneShot("train_horn", 1.45, (o, r) => {
    const w = white(r, secs(1.45));
    // multi-tone airhorn chord (cluster of brass fundamentals + harmonics),
    // fast attack, sustained blast, ~0.4 s release
    const freqs = [185.0, 233.1, 311.1, 466.2];
    const gains = [0.62, 0.85, 0.7, 0.45];
    for (let fi = 0; fi < freqs.length; fi++) {
      const f = freqs[fi], fg = gains[fi];
      for (const [g, m] of [[1, 1], [2, 0.42], [3, 0.2], [0.5, 0.3]]) {
        const partial = new Float32Array(o.length);
        for (let i = 0; i < o.length; i++) {
          const t = i / SR;
          const atk = Math.min(1, t / 0.07);
          const rel = t > 1.02 ? Math.max(0, (1.45 - t) / 0.43) : 1;
          const sag = 1 - 0.012 * Math.max(0, (t - 1.02) / 0.43); // pitch sag on release
          partial[i] = Math.sin(TAU * f * m * sag * t) * atk * rel * rel;
        }
        seg(o, partial, 0, fg * g);
      }
    }
    seg(o, env(bp(w, 900, 0.8), { attack: 0.05, tau: 0.9 }), 0, 0.1); // breath
    const d = drive(o, 1.35);
    for (let i = 0; i < o.length; i++) o[i] = o[i] * 0.55 + d[i] * 0.6;
  }),
  train_brake: () => oneShot("train_brake", 0.9, (o, r) => {
    const w = white(r, secs(0.9));
    // wheel/brake-shoe screech: gliding dissonant partials with vibrato
    for (const [mul, g] of [[1, 0.75], [1.51, 0.4], [2.27, 0.22]]) {
      const partial = new Float32Array(o.length);
      let phase = 0;
      for (let i = 0; i < o.length; i++) {
        const t = i / SR;
        const f = (t < 0.38 ? 2450 + 800 * (t / 0.38) : 3250 - 1400 * ((t - 0.38) / 0.52)) * mul;
        const vib = 1 + 0.018 * Math.sin(TAU * 13 * t + mul * 2);
        phase += (TAU * f * vib) / SR;
        const envv = Math.min(1, t / 0.06) * (t > 0.62 ? Math.max(0, (0.9 - t) / 0.28) : 1);
        partial[i] = Math.sin(phase) * envv;
      }
      seg(o, partial, 0, g);
    }
    seg(o, env(bp(w, 2700, 3), { attack: 0.04, tau: 0.55 }), 0, 0.5);   // screech body noise
    seg(o, env(hp(w, 4200), { attack: 0.3, tau: 0.16 }), 0.18, 0.55);    // air-release hiss burst
    thud(o, r, { at: 0.03, f: 140, dur: 0.16, g: 0.6 });                 // brake shoes bite
  }),
  radio_squelch: () => oneShot("radio_squelch", 0.22, (o, r) => {
    const w = white(r, secs(0.22));
    // headset squelch tail: gated static burst with click edges
    let gate = 1;
    let hold = 0;
    for (let i = 0; i < o.length; i++) {
      if (--hold <= 0) {
        gate = r() < 0.42 ? 0.15 + r() * 0.5 : 0.75 + r() * 0.25;
        hold = 40 + (r() * 260) | 0;
      }
      o[i] = w[i] * gate;
    }
    const b = bp(o, 2600, 0.8);
    o.set(b);
    tick(o, r, { f: 3200, q: 1.5, dur: 0.02, g: 0.7 }); // squelch click open
    tick(o, r, { at: 0.19, f: 2400, q: 1.5, dur: 0.025, g: 0.55 }); // click shut
  }),
  crate_open: () => oneShot("crate_open", 1.05, (o, r) => {
    tick(o, r, { f: 1600, q: 2, dur: 0.03, g: 0.6 });
    thud(o, r, { at: 0.05, f: 230, dur: 0.14, g: 0.7 });
    creak(o, r, { at: 0.08, f: 480, q: 5, dur: 0.3, g: 0.4 });
    thud(o, r, { at: 0.4, f: 180, dur: 0.1, g: 0.5 });
  }),
  ping_normal: () => oneShot("ping_normal", 0.28, (o) => {
    seg(o, sineConst(1240, 0.24, { tau: 0.06 }), 0, 0.5);
  }),
  ping_enemy: () => oneShot("ping_enemy", 0.4, (o) => {
    seg(o, sineConst(880, 0.12, { tau: 0.04 }), 0, 0.55);
    seg(o, sineConst(880, 0.18, { tau: 0.05 }), 0.13, 0.55);
  }),
  footstep_concrete: () => oneShot("footstep_concrete", 0.14, (o, r) => {
    tick(o, r, { f: 1850, q: 1, dur: 0.035, g: 0.85 });
    thud(o, r, { f: 500, dur: 0.05, g: 0.3 });
    tick(o, r, { at: 0.045, f: 1250, q: 1.2, dur: 0.03, g: 0.4 });
  }),
  footstep_dirt: () => oneShot("footstep_dirt", 0.18, (o, r) => {
    const w = white(r, secs(0.16));
    seg(o, env(lp(w, 520), { attack: 0.003, tau: 0.05 }), 0, 0.75);
    grains(o, r, { at: 0.02, count: 5, fMin: 400, fMax: 950, dur: 0.06, g: 0.3, q: 1.5 });
    thud(o, r, { f: 140, dur: 0.07, g: 0.35 });
  }),
  uav_ping: () => oneShot("uav_ping", 0.75, (o) => {
    seg(o, sineConst(1450, 0.65, { tau: 0.18 }), 0, 0.45);
    seg(o, sineConst(1450, 0.45, { tau: 0.15 }), 0.22, 0.2);
  }),
};

const LOOPS = new Set(["suv_idle", "suv_rev", "atv_loop", "tire_skid", "tire_flat_loop", "low_hp_breath_loop", "fire_loop", "crate_hum", "plane_interior_loop", "plane_exterior_loop", "skydive_wind_loop", "chute_flutter_loop", "self_revive_loop", "zip_motor_loop", "drone_hum_loop", "train_chug_loop", "waterfall_loop", "fountain_loop", "crossing_bell_loop", "thermite_burn_loop"]);
const SLOTS = Object.keys(RENDERERS).sort();

/* ------------------------------------------------------------------ output */

function writeWav(path, buf) {
  const n = buf.length;
  const data = new ArrayBuffer(44 + n * 2);
  const v = new DataView(data);
  const wstr = (off, s) => {
    for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
  };
  wstr(0, "RIFF");
  v.setUint32(4, 36 + n * 2, true);
  wstr(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, SR, true);
  v.setUint32(28, SR * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  wstr(36, "data");
  v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-32768, Math.min(32767, Math.round(buf[i] * 32767)));
    v.setInt16(44 + i * 2, s, true);
  }
  writeFileSync(path, new Uint8Array(data));
}

function findFfmpeg() {
  const env = process.env.FFMPEG_PATH;
  const candidates = [
    env,
    "ffmpeg",
    join(OUT, "..", "..", "node_modules", ".bin", "ffmpeg"),
  ].filter(Boolean);
  for (const c of candidates) {
    const r = spawnSync(c, ["-version"], { encoding: "utf8" });
    if (r.status === 0) return c;
  }
  return null;
}

const ffmpeg = findFfmpeg();
const manifest = [];

for (const slot of SLOTS) {
  const buf = RENDERERS[slot]();
  const wavPath = join(OUT, `${slot}.wav`);
  writeWav(wavPath, buf);
  const entry = { slot, loop: LOOPS.has(slot), wav: statSync(wavPath).size };
  if (ffmpeg) {
    const mp3 = join(OUT, `${slot}.mp3`);
    let r = spawnSync(ffmpeg, ["-y", "-v", "error", "-i", wavPath, "-ac", "1", "-ar", String(SR), "-codec:a", "libmp3lame", "-b:a", "96k", mp3], { encoding: "utf8" });
    if (r.status === 0) entry.mp3 = statSync(mp3).size;
    if (LOOPS.has(slot)) {
      const ogg = join(OUT, `${slot}.ogg`);
      r = spawnSync(ffmpeg, ["-y", "-v", "error", "-i", wavPath, "-ac", "1", "-ar", String(SR), "-codec:a", "libvorbis", "-q:a", "5", ogg], { encoding: "utf8" });
      if (r.status === 0) entry.ogg = statSync(ogg).size;
    }
    if (entry.mp3) rmSync(wavPath);
  }
  manifest.push(entry);
  const parts = [entry.mp3 ? `mp3 ${(entry.mp3 / 1024).toFixed(1)}KB` : `wav ${(entry.wav / 1024).toFixed(1)}KB`];
  if (entry.ogg) parts.push(`ogg ${(entry.ogg / 1024).toFixed(1)}KB`);
  console.log(`${slot.padEnd(18)} ${entry.loop ? "LOOP " : "     "} ${parts.join(" + ")}`);
}

/* LICENSES.md — every asset is an original procedural bake (public domain).
 * Build-sandbox note: outbound access to kenney.nl / freesound.org was
 * blocked (HTTP 000), so Plan A CC0 downloads were unavailable; no
 * third-party recordings of any license are used. */
const totalBytes = readdirSync(OUT)
  .filter((f) => !f.endsWith(".md"))
  .reduce((acc, f) => acc + statSync(join(OUT, f)).size, 0);
const fmt = ffmpeg ? (manifest[0].mp3 ? "MP3 96 kbps"+(manifest.some((m) => m.ogg) ? " (+ OGG Vorbis for loops)" : "") : "WAV") : "WAV";
const licenses = `# mythicplay SFX licenses

Every file in this directory was synthesized in-repo by the deterministic
DSP baker \`scripts/bake-sfx.mjs\` (seeded physical models: bandpassed noise
formants, comb-filtered mechanics, combustion pulse trains). No third-party
recordings are used.

- **Source:** Original Procedural Acoustic Bake — public domain (CC0-equivalent, authored for this project)
- **Generator:** \`scripts/bake-sfx.mjs\` (re-run \`node scripts/bake-sfx.mjs\` to reproduce byte-identical assets)
- **Format:** ${fmt}, mono 44.1 kHz${ffmpeg ? " (loops crossfade-wrapped for gapless playback)" : ""}

Build note: outbound access to public CC0 hosts (kenney.nl, freesound.org)
was unavailable from the build environment, so no downloaded CC0 packs were
used; all ${manifest.length} slots are original bakes.

## Assets

${manifest.map((m) => `- \`${m.slot}\`${m.loop ? " (loop)" : ""} — Original Procedural Acoustic Bake`).join("\n")}

Total payload: ${(totalBytes / 1024).toFixed(0)} KB across ${manifest.length} slots.
`;
writeFileSync(join(OUT, "LICENSES.md"), licenses);
console.log(`\n${manifest.length} slots -> ${OUT}`);
console.log(`total public/sfx payload: ${(totalBytes / 1024).toFixed(0)} KB (${(totalBytes / 1048576).toFixed(2)} MB), ffmpeg: ${ffmpeg ?? "none (WAV)"}`);
