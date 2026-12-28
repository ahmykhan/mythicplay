import * as THREE from "three";
import { box, cyl, merge, paint } from "./models";
import { clamp, lerp, smoothstep, wrapAngle } from "./utils";
import type { World } from "./world";
import { attachModelSwap } from "./modelAssets";

/**
 * Island Rail Network: closed-loop track, steel truss bridges, grand station,
 * static siding cars and a live 5-car freight train.
 *
 * Conventions: world yaw 0 faces +Z (forward = (sin yaw, 0, cos yaw)).
 * Car-local space: origin at railhead (top of rail steel) at car centre,
 * +Z forward along the car, +X to the right, +Y up.
 */

export const STATION_POS = { x: -52, z: -50 };
/** Cruise speed: deliberately far beyond any foot speed (player hard cap
 *  8.8 m/s) — intercept/board/chase it, never outrun it on foot. */
export const TRAIN_SPEED = 17.5;
/** Slow-pass speed easing in around the station for boarding windows. */
export const STATION_SLOW = 10.5;
export const STATION_SLOW_R = 45;
/** Locomotive acceleration/braking rate (m/s²) — smooth, never snapping. */
export const TRAIN_ACCEL = 2.8;
export const CAR_PITCH = 11.5;
export const CAR_LENGTHS = [11.4, 11.0, 11.4, 11.0, 9.6];
export type CarKind = "loco" | "flat" | "box" | "ammo" | "caboose" | "coach";
export const CAR_KINDS: CarKind[] = ["loco", "flat", "box", "ammo", "caboose"];

/** Loco cab levers (car-local). Horn left, brake right. */
export const LEVER_HORN = { car: 0, x: -0.72, y: 2.0, z: -1.55 };
export const LEVER_BRAKE = { car: 0, x: 0.72, y: 2.0, z: -1.55 };
/** Mobile Buy Station point inside the tactical boxcar (car 2). */
export const BUY_LOCAL = { car: 2, x: 0.85, y: 1.02, z: -3.6 };
/** Ammo Refill Station point inside the munitions car (car 3). */
export const AMMO_LOCAL = { car: 3, x: 0, y: 1.02, z: 3.9 };
/** Flatbed legendary crate socket (car 1 deck). */
export const FLATBED_CRATE_LOCAL = { x: 0, y: 1.12, z: -0.7 };

/** Closed Catmull-Rom control polygon (probed against the heightfield: every
 *  POI disc cleared by >= 5 m, canal crossed at z~-58 and z~156 ravines,
 *  station straight runs east-west through (-52,-50)). */
const RAIL_CTRL: [number, number][] = [
  [-80, -50.5], [-52, -50], [-24, -49.5], [-2, -54], [30, -62],
  [100, -108], [168, -112], [208, -85], [203, -38], [140, 95],
  [100, 168], [48, 162], [6, 152], [-2, 178], [-22, 196], [-40, 210],
  [-95, 198], [-130, 150], [-144, 88], [-158, 20], [-138, -6],
  [-110, -36], [-95, -44],
];
const STATION_CTRL = 1;

export interface RailFrame {
  x: number; y: number; z: number; yaw: number; pitch: number;
}

const frameTmpA: RailFrame = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
const bogieA: RailFrame = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
const bogieB: RailFrame = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };

function catmull(p0: number[], p1: number[], p2: number[], p3: number[], t: number) {
  const t2 = t * t, t3 = t2 * t;
  return [
    0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
    0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
  ];
}

/** Uniformly resampled rail spline with smoothed grades. */
export class RailPath {
  readonly pts: { x: number; y: number; z: number }[] = [];
  readonly length: number;
  readonly stationS: number;
  /** platform centre point (the levelled station throat) */
  readonly stationPoint: { x: number; y: number; z: number };
  readonly bridgeSpans: { s0: number; s1: number }[] = [];

  constructor(getH: (x: number, z: number) => number, padRailY: number, ctrl: [number, number][] = RAIL_CTRL, stationCtrl = STATION_CTRL) {
    // dense Catmull-Rom sampling (~0.35 m), recording control-point arc positions
    const dense: { x: number; z: number }[] = [];
    const denseCum: number[] = [0];
    const ctrlS: number[] = [];
    const n = ctrl.length;
    const SUB = 44;
    for (let i = 0; i < n; i++) {
      ctrlS.push(denseCum[denseCum.length - 1]);
      const p0 = ctrl[(i - 1 + n) % n], p1 = ctrl[i];
      const p2 = ctrl[(i + 1) % n], p3 = ctrl[(i + 2) % n];
      for (let k = 0; k < SUB; k++) {
        const [x, z] = catmull(p0, p1, p2, p3, k / SUB);
        const prev = dense[dense.length - 1];
        dense.push({ x, z });
        denseCum.push(prev ? denseCum[denseCum.length - 1] + Math.hypot(x - prev.x, z - prev.z) : 0);
      }
    }
    const total = denseCum[denseCum.length - 1] +
      Math.hypot(dense[0].x - dense[dense.length - 1].x, dense[0].z - dense[dense.length - 1].z);
    const stationDenseS = ctrlS[stationCtrl];
    this.length = total;
    this.stationS = stationDenseS;

    // uniform 1 m resample
    const count = Math.floor(total);
    const xs = new Float64Array(count), zs = new Float64Array(count);
    let di = 0;
    for (let i = 0; i < count; i++) {
      while (di < denseCum.length - 2 && denseCum[di + 1] < i) di++;
      const a = dense[di % dense.length], b = dense[(di + 1) % dense.length];
      const segLen = Math.max(1e-6, denseCum[di + 1] - denseCum[di]);
      const t = clamp((i - denseCum[di]) / segLen, 0, 1);
      xs[i] = lerp(a.x, b.x, t);
      zs[i] = lerp(a.z, b.z, t);
    }
    // heights + grade smoothing (terrain clamp keeps the bed out of knolls;
    // ravines stay open below the smoothed deck so bridges span them)
    const ys = new Float64Array(count);
    for (let i = 0; i < count; i++) ys[i] = getH(xs[i], zs[i]) + 0.42;
    const blur = (arr: Float64Array, r: number) => {
      const out = new Float64Array(count);
      for (let i = 0; i < count; i++) {
        let sum = 0;
        for (let k = -r; k <= r; k++) sum += arr[(i + k + count) % count];
        out[i] = sum / (2 * r + 1);
      }
      return out;
    };
    const clampTerrain = (arr: Float64Array) => {
      for (let i = 0; i < count; i++) {
        const floor = getH(xs[i], zs[i]) + 0.3;
        if (arr[i] < floor) arr[i] = floor;
      }
    };
    let y = blur(ys, 14);
    y = blur(y, 14);
    clampTerrain(y);
    y = blur(y, 7);
    clampTerrain(y);
    y = blur(y, 3);
    // final terrain clamp + symmetric grade limiter, iterated: the limiter
    // (|dy| <= 4.5% per metre) always wins the last pass, so a knoll can
    // never kink the deck; the bed may dip a few cm into a sharp knoll crest
    // but the nominal 0.42 m bedding keeps it above ground between samples
    const GRADE_CAP = 0.045;
    const limitPass = (fwd: boolean) => {
      for (let n = 0; n < count; n++) {
        const i = fwd ? n : count - 1 - n;
        const j = i % count;
        const p = fwd ? (i - 1 + count) % count : (i + 1) % count;
        // spacing-aware: chords on curves run shorter than the 1 m arc step,
        // so the cap scales with the true horizontal run between samples
        const run = Math.hypot(xs[j] - xs[p], zs[j] - zs[p]) || 1;
        const cap = GRADE_CAP * run;
        const ddy = y[j] - y[p];
        if (ddy > cap) y[j] = y[p] + cap;
        else if (ddy < -cap) y[j] = y[p] - cap;
      }
    };
    clampTerrain(y);
    for (let k = 0; k < 5; k++) {
      limitPass(true);
      limitPass(false);
      clampTerrain(y);
    }
    limitPass(true);
    limitPass(false);
    y = blur(y, 1);
    limitPass(true);
    limitPass(false);
    // level the station throat so platforms and car floors meet cleanly
    for (let i = 0; i < count; i++) {
      const d = circDist(i, this.stationS, total);
      if (d < 26) y[i] = lerp(y[i], padRailY, smoothstep(26, 11, d));
    }
    // the leveling blend can steepen the deck past the grade cap near the
    // blend edge — limiter passes last so the cap always wins the final word
    limitPass(true);
    limitPass(false);
    // pull the station throat onto the straight platform corridor (east-west
    // through the station control point, x advancing at 1 m per sample) so
    // the consist rests square to the fixed platform geometry
    const anchor = ctrl[stationCtrl];
    for (let i = 0; i < count; i++) {
      let d = circDist(i, this.stationS, total);
      if (d < 34) {
        const behind = wrapS(this.stationS - i, total) < total / 2;
        const sgn = behind ? -1 : 1;
        const w = smoothstep(34, 12, d);
        xs[i] = lerp(xs[i], anchor[0] + sgn * d, w);
        zs[i] = lerp(zs[i], anchor[1], w);
      }
    }
    for (let i = 0; i < count; i++) this.pts.push({ x: xs[i], y: y[i], z: zs[i] });
    this.stationPoint = this.pts[Math.round(this.stationS) % count];
    // bridge spans: where the deck rides > 1.15 m above the ground for a stretch
    let runStart = -1;
    for (let i = 0; i <= count; i++) {
      const idx = i % count;
      const high = y[idx] - getH(xs[idx], zs[idx]) > 1.15;
      if (high && runStart < 0) runStart = i;
      if (!high && runStart >= 0) {
        if (i - runStart >= 7) {
          this.bridgeSpans.push({ s0: Math.max(0, runStart - 2), s1: Math.min(count - 1, i + 1) });
        }
        runStart = -1;
      }
    }
  }

  frameAt(sRaw: number, out: RailFrame) {
    const count = this.pts.length;
    const s = wrapS(sRaw, this.length);
    const i0 = Math.floor(s) % count;
    const i1 = (i0 + 1) % count;
    const t = s - Math.floor(s);
    const a = this.pts[i0], b = this.pts[i1];
    out.x = lerp(a.x, b.x, t);
    out.y = lerp(a.y, b.y, t);
    out.z = lerp(a.z, b.z, t);
    const pa = this.pts[(i0 - 3 + count) % count], pb = this.pts[(i1 + 3) % count];
    const fx = pb.x - pa.x, fy = pb.y - pa.y, fz = pb.z - pa.z;
    const hl = Math.hypot(fx, fz) || 1;
    out.yaw = Math.atan2(fx, fz);
    out.pitch = clamp(Math.atan2(fy, hl), -0.35, 0.35);
    return out;
  }

  /** Arc position of the sample nearest a world point (coarse scan). */
  nearestS(x: number, z: number) {
    let best = 0, bd = Infinity;
    for (let i = 0; i < this.pts.length; i += 2) {
      const d = (this.pts[i].x - x) ** 2 + (this.pts[i].z - z) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }
}

export function wrapS(s: number, len: number) {
  let r = s % len;
  if (r < 0) r += len;
  return r;
}

export function circDist(a: number, b: number, len: number) {
  const d = Math.abs(wrapS(a - b, len));
  return Math.min(d, len - d);
}

/** Car-local <-> world transforms (pitch treated as a grade slope on Y). */
export function toCarLocal(f: RailFrame, wx: number, wy: number, wz: number, out: { x: number; y: number; z: number }) {
  const dx = wx - f.x, dz = wz - f.z;
  const ca = Math.cos(f.yaw), sa = Math.sin(f.yaw);
  out.x = dx * ca - dz * sa;
  out.z = dx * sa + dz * ca;
  out.y = wy - f.y - out.z * Math.tan(f.pitch);
  return out;
}

export function fromCarLocal(f: RailFrame, lx: number, ly: number, lz: number, out: { x: number; y: number; z: number }) {
  const ca = Math.cos(f.yaw), sa = Math.sin(f.yaw);
  out.x = f.x + lx * ca + lz * sa;
  out.z = f.z - lx * sa + lz * ca;
  out.y = f.y + ly + lz * Math.tan(f.pitch);
  return out;
}

/* ------------------------------------------------------------------ train sim */

export class TrainSim {
  /** arc position of the locomotive centre */
  s: number;
  speed = 0;
  brake = false;
  private corr = 0;

  constructor(readonly path: RailPath) {
    this.s = wrapS(path.stationS - 140, path.length);
    this.speed = TRAIN_SPEED;
  }

  profileSpeed(s: number) {
    const d = circDist(s, this.path.stationS, this.path.length);
    if (d >= STATION_SLOW_R) return TRAIN_SPEED;
    return lerp(STATION_SLOW, TRAIN_SPEED, smoothstep(STATION_SLOW_R * 0.35, STATION_SLOW_R, d));
  }

  update(dt: number) {
    const target = this.brake ? 0 : this.profileSpeed(this.s);
    const rate = TRAIN_ACCEL;
    this.speed += clamp(target - this.speed, -rate * dt, rate * dt);
    this.s = wrapS(this.s + this.speed * dt, this.path.length);
    if (this.corr !== 0) {
      // multiplayer drift blend: absorb corrections over ~0.25 s, never teleport
      const step = this.corr * Math.min(1, dt * 4);
      this.s = wrapS(this.s + step, this.path.length);
      this.corr -= step;
      if (Math.abs(this.corr) < 0.02) this.corr = 0;
    }
  }

  setFromSnap(s: number, speed: number, brake: boolean) {
    const len = this.path.length;
    let err = wrapS(s - this.s, len);
    if (err > len / 2) err -= len;
    if (Math.abs(err) > 3) { this.s = wrapS(s, len); this.corr = 0; }
    else this.corr = err;
    this.speed = speed;
    this.brake = brake;
  }

  copyFrom(o: TrainSim) {
    this.s = o.s; this.speed = o.speed; this.brake = o.brake; this.corr = 0;
  }

  carS(car: number) {
    return wrapS(this.s - car * CAR_PITCH, this.path.length);
  }

  /**
   * Rigid bogie frame: position/yaw/pitch derived from the front and rear
   * bogie wheel points (carS ± half-wheelbase) so the car stays a rigid body
   * coupled through every curve — no stretching, overlap or snapping.
   */
  frame(car: number, out: RailFrame) {
    const hw = CAR_LENGTHS[car] / 2 - 1.7;
    const s = this.carS(car);
    this.path.frameAt(s + hw, bogieA);
    this.path.frameAt(s - hw, bogieB);
    out.x = (bogieA.x + bogieB.x) / 2;
    out.y = (bogieA.y + bogieB.y) / 2;
    out.z = (bogieA.z + bogieB.z) / 2;
    const dx = bogieA.x - bogieB.x, dz = bogieA.z - bogieB.z, dy = bogieA.y - bogieB.y;
    out.yaw = Math.atan2(dx, dz);
    out.pitch = clamp(Math.atan2(dy, Math.hypot(dx, dz) || 1), -0.35, 0.35);
    return out;
  }

  carPoint(car: number, lx: number, ly: number, lz: number, out: { x: number; y: number; z: number }) {
    const f = this.frame(car, frameTmpA);
    return fromCarLocal(f, lx, ly, lz, out);
  }
}

/* --------------------------------------------------------- car-local surfaces */

/** Standable top inside a car-local footprint (x right, z forward, y up from railhead). */
export interface CarSolid { x0: number; x1: number; z0: number; z1: number; top: number }
/** Sloped standable top (boarding ramp). */
export interface CarRamp { x0: number; x1: number; z0: number; z1: number; y0: number; y1: number }
/** Interior ceiling underside. */
export interface CarCeil { x0: number; x1: number; z0: number; z1: number; bottom: number }

const FLOOR = 1.02;
// loco: cab floor/roof, hood top, walkways, cab steps both sides
const LOCO_SOLIDS: CarSolid[] = [
  { x0: -1.25, x1: 1.25, z0: -5.5, z1: -0.8, top: FLOOR },
  { x0: -1.45, x1: 1.45, z0: -5.7, z1: -0.6, top: 3.66 },
  { x0: -1.12, x1: 1.12, z0: -0.6, z1: 5.5, top: 2.3 },
  { x0: -1.5, x1: -1.3, z0: -5.5, z1: 5.4, top: 1.04 },
  { x0: 1.3, x1: 1.5, z0: -5.5, z1: 5.4, top: 1.04 },
  { x0: -1.68, x1: -1.32, z0: -5.2, z1: -4.5, top: 0.6 },
  { x0: 1.32, x1: 1.68, z0: -5.2, z1: -4.5, top: 0.6 },
  { x0: -1.62, x1: -1.34, z0: -5.1, z1: -4.6, top: 0.15 },
  { x0: 1.34, x1: 1.62, z0: -5.1, z1: -4.6, top: 0.15 },
];
const FLAT_SOLIDS: CarSolid[] = [
  { x0: -1.35, x1: 1.35, z0: -5.5, z1: 5.5, top: 1.12 },
  { x0: -1.25, x1: 0.1, z0: -3.4, z1: -1.2, top: 2.22 },
  { x0: 0.15, x1: 1.25, z0: -0.2, z1: 2.0, top: 2.22 },
  { x0: -1.25, x1: -0.1, z0: 3.0, z1: 4.6, top: 2.22 },
];
const BOX_SOLIDS: CarSolid[] = [
  { x0: -1.3, x1: 1.3, z0: -5.7, z1: 5.7, top: FLOOR },
  { x0: -1.4, x1: 1.4, z0: -5.7, z1: 5.7, top: 3.66 },
  { x0: -0.6, x1: 0.6, z0: -5.7, z1: 5.7, top: 3.78 },
  { x0: -1.2, x1: -0.2, z0: -1.5, z1: 0.5, top: 2.12 },
  { x0: 0.3, x1: 1.2, z0: 0.8, z1: 2.2, top: 2.12 },
  { x0: 0.55, x1: 1.28, z0: -4.3, z1: -2.9, top: 2.0 },
  { x0: -1.7, x1: -1.35, z0: -4.4, z1: -2.2, top: 0.55 },
  { x0: 1.35, x1: 1.7, z0: -4.4, z1: -2.2, top: 0.55 },
  { x0: -1.7, x1: -1.35, z0: 2.2, z1: 4.4, top: 0.55 },
  { x0: 1.35, x1: 1.7, z0: 2.2, z1: 4.4, top: 0.55 },
];
const AMMO_SOLIDS: CarSolid[] = [
  { x0: -1.3, x1: 1.3, z0: -5.5, z1: 5.5, top: FLOOR },
  { x0: -1.4, x1: 1.4, z0: -5.5, z1: 5.5, top: 3.52 },
  { x0: -1.25, x1: -0.45, z0: -3.0, z1: 3.0, top: 1.95 },
  { x0: 0.45, x1: 1.25, z0: -3.0, z1: 3.0, top: 1.95 },
  { x0: -1.7, x1: -1.35, z0: 3.6, z1: 4.8, top: 0.55 },
  { x0: 1.35, x1: 1.7, z0: 3.6, z1: 4.8, top: 0.55 },
  { x0: -0.34, x1: 0.34, z0: -5.9, z1: -5.55, top: 3.05 },
  { x0: -0.34, x1: 0.34, z0: -5.9, z1: -5.55, top: 2.35 },
  { x0: -0.34, x1: 0.34, z0: -5.9, z1: -5.55, top: 1.65 },
];
const CAB_SOLIDS: CarSolid[] = [
  { x0: -1.3, x1: 1.3, z0: -4.8, z1: 0.6, top: 1.05 },
  { x0: -1.25, x1: 1.25, z0: 0.6, z1: 4.6, top: FLOOR },
  { x0: -1.4, x1: 1.4, z0: 0.4, z1: 4.8, top: 3.3 },
  { x0: -1.62, x1: -1.3, z0: -1.2, z1: -0.4, top: 0.55 },
  { x0: 1.3, x1: 1.62, z0: -1.2, z1: -0.4, top: 0.55 },
];
const CAB_RAMPS: CarRamp[] = [
  { x0: -1.05, x1: 1.05, z0: -7.0, z1: -4.8, y0: 0.32, y1: 1.05 },
];

export const CAR_SOLIDS: CarSolid[][] = [LOCO_SOLIDS, FLAT_SOLIDS, BOX_SOLIDS, AMMO_SOLIDS, CAB_SOLIDS];
export const CAR_RAMPS: CarRamp[][] = [[], [], [], [], CAB_RAMPS];
export const CAR_CEILS: CarCeil[][] = [
  [{ x0: -1.25, x1: 1.25, z0: -5.5, z1: -0.8, bottom: 3.38 }],
  [],
  [{ x0: -1.3, x1: 1.3, z0: -5.7, z1: 5.7, bottom: 3.38 }],
  [{ x0: -1.3, x1: 1.3, z0: -5.5, z1: 5.5, bottom: 3.23 }],
  [{ x0: -1.25, x1: 1.25, z0: 0.6, z1: 4.6, bottom: 3.02 }],
];

export interface TrainSupport {
  top: number;
  car: number;
  ceiling: number;
}

const supFrame: RailFrame = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
const supLocal = { x: 0, y: 0, z: 0 };

/**
 * Highest moving-train surface under (x,z) near foot height y (mirrors the
 * world supportHeight window), plus the owning car and any interior ceiling.
 */
export function trainSupport(sim: TrainSim, x: number, y: number, z: number, out: TrainSupport): boolean {
  let found = false;
  let best = -Infinity;
  let ceil = Infinity;
  let bestCar = -1;
  for (let car = 0; car < 5; car++) {
    const f = sim.frame(car, supFrame);
    toCarLocal(f, x, y, z, supLocal);
    const { x: lx, z: lz } = supLocal;
    const halfLen = CAR_LENGTHS[car] / 2;
    if (Math.abs(lx) > 1.85 || Math.abs(lz) > halfLen + 2.4) continue;
    const tanP = Math.tan(f.pitch);
    for (const s of CAR_SOLIDS[car]) {
      if (lx < s.x0 - 0.25 || lx > s.x1 + 0.25 || lz < s.z0 - 0.25 || lz > s.z1 + 0.25) continue;
      const topW = f.y + s.top + lz * tanP;
      if (topW > y + 0.62 || topW < y - 1.2) continue;
      if (topW > best) { best = topW; bestCar = car; found = true; }
    }
    for (const r of CAR_RAMPS[car]) {
      if (lx < r.x0 - 0.25 || lx > r.x1 + 0.25 || lz < r.z0 - 0.25 || lz > r.z1 + 0.25) continue;
      const t = clamp((lz - r.z0) / (r.z1 - r.z0), 0, 1);
      const topW = f.y + lerp(r.y0, r.y1, t) + lz * tanP;
      if (topW > y + 0.62 || topW < y - 1.2) continue;
      if (topW > best) { best = topW; bestCar = car; found = true; }
    }
    if (bestCar === car) {
      for (const c of CAR_CEILS[car]) {
        if (lx >= c.x0 && lx <= c.x1 && lz >= c.z0 && lz <= c.z1) {
          ceil = Math.min(ceil, f.y + c.bottom + lz * tanP);
        }
      }
    }
  }
  if (!found) return false;
  out.top = best;
  out.car = bestCar;
  out.ceiling = ceil;
  return true;
}

/** Car-local point of any car (for side-swipe push-out checks). */
export function trainCarLocal(sim: TrainSim, car: number, x: number, y: number, z: number, out: { x: number; y: number; z: number }) {
  const f = sim.frame(car, supFrame);
  return toCarLocal(f, x, y, z, out);
}


/* ------------------------------------------------- solid car-local wall hulls */

/** Solid wall volume in car-local space (x right, y up from railhead, z fwd). */
export interface CarWall { x0: number; x1: number; z0: number; z1: number; y0: number; y1: number }

const mx = (w: CarWall): CarWall => ({ x0: -w.x1, x1: -w.x0, z0: w.z0, z1: w.z1, y0: w.y0, y1: w.y1 });
const sides = (list: CarWall[]): CarWall[] => [...list, ...list.map(mx)];

// loco: hood solid + nose, cab lower panels, window pillars (band between
// pillars open), upper panels, front bulkhead + rear wall
const LOCO_WALLS: CarWall[] = [
  ...sides([
    { x0: 1.05, x1: 1.18, z0: -0.6, z1: 5.5, y0: 0.9, y1: 2.3 },      // hood side
    { x0: 1.21, x1: 1.35, z0: -5.5, z1: -0.8, y0: 1.0, y1: 2.04 },   // cab lower panel (entry via window band)
    { x0: 1.21, x1: 1.35, z0: -1.92, z1: -0.78, y0: 2.04, y1: 2.94 }, // front pillar
    { x0: 1.21, x1: 1.35, z0: -5.52, z1: -3.17, y0: 2.04, y1: 2.94 }, // rear pillar
    { x0: 1.21, x1: 1.35, z0: -5.5, z1: -0.8, y0: 2.94, y1: 3.5 },    // cab upper panel
  ]),
  { x0: -1.18, x1: 1.18, z0: 5.43, z1: 5.57, y0: 0.9, y1: 2.3 },      // nose face
  { x0: -1.35, x1: 1.35, z0: -5.59, z1: -5.45, y0: 1.0, y1: 3.5 },    // rear wall
  { x0: -1.35, x1: 1.35, z0: -0.89, z1: -0.75, y0: 2.47, y1: 3.5 },   // front header
  { x0: -0.4, x1: 0.4, z0: -0.89, z1: -0.75, y0: 1.0, y1: 2.02 },     // front centre post
];
// flatbed: low side/end rails + crate stacks (walkable deck between them)
const FLAT_WALLS: CarWall[] = [
  ...sides([
    { x0: 1.26, x1: 1.38, z0: -5.3, z1: 5.3, y0: 1.07, y1: 1.57 },
    { x0: -1.25, x1: 0.1, z0: -3.4, z1: -1.2, y0: 1.12, y1: 2.22 },
    { x0: 0.15, x1: 1.25, z0: -0.2, z1: 2.0, y0: 1.12, y1: 2.22 },
    { x0: -1.25, x1: -0.1, z0: 3.0, z1: 4.6, y0: 1.12, y1: 2.22 },
    { x0: 0.35, x1: 1.25, z0: -5.0, z1: -3.6, y0: 1.12, y1: 1.85 },
  ]),
  { x0: -1.3, x1: 1.3, z0: 5.35, z1: 5.49, y0: 1.1, y1: 1.8 },
  { x0: -1.3, x1: 1.3, z0: -5.49, z1: -5.35, y0: 1.1, y1: 1.8 },
];
// boxcar: side walls with both doorways (z ±2.2..4.4) open, window-slot sill +
// pillars, upper band, solid ends (centre coupler panels are visual bulkheads)
const BOX_WALLS: CarWall[] = [
  ...sides([
    { x0: 1.25, x1: 1.37, z0: -5.7, z1: -4.4, y0: 1.0, y1: 1.97 },
    { x0: 1.25, x1: 1.37, z0: -2.2, z1: 2.2, y0: 1.0, y1: 1.97 },
    { x0: 1.25, x1: 1.37, z0: 4.4, z1: 5.7, y0: 1.0, y1: 1.97 },
    { x0: 1.25, x1: 1.37, z0: -2.2, z1: 2.2, y0: 1.97, y1: 2.15 },    // slot sill
    { x0: 1.25, x1: 1.37, z0: -2.45, z1: -1.95, y0: 2.15, y1: 2.6 },  // slot pillars
    { x0: 1.25, x1: 1.37, z0: 1.95, z1: 2.45, y0: 2.15, y1: 2.6 },
    { x0: 1.25, x1: 1.37, z0: -5.7, z1: -4.4, y0: 2.6, y1: 3.5 },      // upper band
    { x0: 1.25, x1: 1.37, z0: -2.2, z1: 2.2, y0: 2.6, y1: 3.5 },      // upper band over the slot
    { x0: 1.25, x1: 1.37, z0: 4.4, z1: 5.7, y0: 2.6, y1: 3.5 },
    { x0: 1.25, x1: 1.37, z0: -4.4, z1: -2.2, y0: 2.85, y1: 3.5 },    // doorway lintels (head clearance)
    { x0: 1.25, x1: 1.37, z0: 2.2, z1: 4.4, y0: 2.85, y1: 3.5 },
  ]),
  { x0: -1.31, x1: 1.31, z0: 5.6, z1: 5.72, y0: 1.0, y1: 3.5 },
  { x0: -1.31, x1: 1.31, z0: -5.72, z1: -5.6, y0: 1.0, y1: 3.5 },
];
// munitions car: solid sides (front doorway z 3.5..4.8 open), solid ends
const AMMO_WALLS: CarWall[] = [
  ...sides([
    { x0: 1.24, x1: 1.38, z0: -5.5, z1: 3.5, y0: 1.02, y1: 3.33 },
    { x0: 1.24, x1: 1.38, z0: 4.8, z1: 5.5, y0: 1.02, y1: 3.33 },
  ]),
  { x0: -1.31, x1: 1.31, z0: 5.43, z1: 5.57, y0: 1.02, y1: 3.33 },
  { x0: -1.31, x1: 1.31, z0: -5.57, z1: -5.43, y0: 1.02, y1: 3.33 },
];
// caboose: cabin walls with window gaps, centre door in the front wall to the
// rear platform (side rails solid), open rear wall centre onto the ramp
const CAB_WALLS: CarWall[] = [
  ...sides([
    { x0: 1.2, x1: 1.32, z0: 0.6, z1: 4.6, y0: 1.02, y1: 1.87 },      // cabin lower
    { x0: 1.2, x1: 1.32, z0: 0.6, z1: 4.6, y0: 2.67, y1: 3.17 },      // cabin upper
    { x0: 1.2, x1: 1.32, z0: 0.6, z1: 1.3, y0: 1.87, y1: 2.67 },      // pillars
    { x0: 1.2, x1: 1.32, z0: 1.75, z1: 3.45, y0: 1.87, y1: 2.67 },
    { x0: 1.2, x1: 1.32, z0: 3.85, z1: 4.6, y0: 1.87, y1: 2.67 },
    { x0: 1.22, x1: 1.34, z0: -4.75, z1: 0.6, y0: 1.05, y1: 1.92 },   // rear platform rails
    { x0: 0.55, x1: 1.25, z0: 4.56, z1: 4.68, y0: 1.0, y1: 3.15 },    // front wall beside door
    { x0: 0.84, x1: 1.26, z0: 0.56, z1: 0.68, y0: 1.03, y1: 3.13 },   // rear wall sides (centre open)
  ]),
  { x0: -0.55, x1: 0.55, z0: 4.56, z1: 4.68, y0: 2.88, y1: 3.15 },    // front header over door (head clearance)
];

export const CAR_WALLS: CarWall[][] = [LOCO_WALLS, FLAT_WALLS, BOX_WALLS, AMMO_WALLS, CAB_WALLS];

const wallFrame: RailFrame = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
const wallLoc = { x: 0, y: 0, z: 0 };
const wallBack = { x: 0, y: 0, z: 0 };

/**
 * Push a capsule (feet at y, given radius/height) out of every solid car-local
 * wall hull of the moving consist, horizontally. Doorways, window slots and
 * the caboose rear ramp are genuine gaps in CAR_WALLS and stay walk-through.
 * Writes the corrected world XZ into `out`; returns true when adjusted.
 * Zero heap allocations (module scratch only).
 */
export function collideTrainWalls(
  sim: TrainSim, x: number, y: number, z: number, radius: number, height: number,
  out: { x: number; z: number },
): boolean {
  let wx = x, wz = z, changed = false;
  for (let car = 0; car < 5; car++) {
    const f = sim.frame(car, wallFrame);
    const dxc = wx - f.x, dzc = wz - f.z;
    const reach = CAR_LENGTHS[car] / 2 + radius + 1.6;
    if (dxc * dxc + dzc * dzc > reach * reach) continue;
    toCarLocal(f, wx, y, wz, wallLoc);
    let { x: lx, z: lz } = wallLoc;
    const ly = wallLoc.y;
    const tanP = Math.tan(f.pitch);
    let carChanged = false;
    for (const w of CAR_WALLS[car]) {
      if (ly + height <= w.y0 || ly >= w.y1) continue;
      // pitch the wall band along the car so grades test at true height
      const y0 = w.y0 + lz * tanP, y1 = w.y1 + lz * tanP;
      if (ly + height <= y0 || ly >= y1) continue;
      if (lx < w.x0 - radius || lx > w.x1 + radius || lz < w.z0 - radius || lz > w.z1 + radius) continue;
      const cx = clamp(lx, w.x0, w.x1), cz = clamp(lz, w.z0, w.z1);
      let ddx = lx - cx, ddz = lz - cz;
      const d2 = ddx * ddx + ddz * ddz;
      if (d2 > radius * radius) continue;
      if (d2 > 1e-12) {
        const d = Math.sqrt(d2);
        const push = (radius - d) / d;
        lx += ddx * push; lz += ddz * push;
      } else {
        // centre inside the box: exit along the shallowest face
        const pl = lx + radius - w.x0, pr = w.x1 - (lx - radius);
        const pb = lz + radius - w.z0, pf = w.z1 - (lz - radius);
        const m = Math.min(pl, pr, pb, pf);
        if (m === pl) lx = w.x0 - radius;
        else if (m === pr) lx = w.x1 + radius;
        else if (m === pb) lz = w.z0 - radius;
        else lz = w.z1 + radius;
      }
      carChanged = true;
    }
    if (carChanged) {
      fromCarLocal(f, lx, ly, lz, wallBack);
      wx = wallBack.x; wz = wallBack.z;
      changed = true;
    }
  }
  if (changed) { out.x = wx; out.z = wz; }
  return changed;
}

/** Slab test in car-local space; returns entry t (Infinity on miss/origin-inside). */
function raySlab(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, b: CarWall) {
  let t0 = 0, t1 = Infinity;
  if (Math.abs(dx) < 1e-9) { if (ox < b.x0 || ox > b.x1) return Infinity; }
  else {
    let ta = (b.x0 - ox) / dx, tb = (b.x1 - ox) / dx;
    if (ta > tb) { const s = ta; ta = tb; tb = s; }
    if (ta > t0) t0 = ta; if (tb < t1) t1 = tb;
    if (t0 > t1) return Infinity;
  }
  if (Math.abs(dy) < 1e-9) { if (oy < b.y0 || oy > b.y1) return Infinity; }
  else {
    let ta = (b.y0 - oy) / dy, tb = (b.y1 - oy) / dy;
    if (ta > tb) { const s = ta; ta = tb; tb = s; }
    if (ta > t0) t0 = ta; if (tb < t1) t1 = tb;
    if (t0 > t1) return Infinity;
  }
  if (Math.abs(dz) < 1e-9) { if (oz < b.z0 || oz > b.z1) return Infinity; }
  else {
    let ta = (b.z0 - oz) / dz, tb = (b.z1 - oz) / dz;
    if (ta > tb) { const s = ta; ta = tb; tb = s; }
    if (ta > t0) t0 = ta; if (tb < t1) t1 = tb;
    if (t0 > t1) return Infinity;
  }
  return t0 > 0 ? t0 : Infinity;
}

/**
 * First hit distance (dir normalised) of a ray against the moving consist:
 * solid wall hulls, floor/roof/crate slabs from CAR_SOLIDS, ceilings and the
 * underframe — so steel cars are hard cover for bullets, knives and thrown
 * grenades, while open doorways/windows/ramps let shots pass through.
 */
export function raycastTrainCars(
  sim: TrainSim, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxT: number,
): number {
  let best = Infinity;
  for (let car = 0; car < 5; car++) {
    const f = sim.frame(car, wallFrame);
    const dcx = f.x - ox, dzc = f.z - oz, dcy = f.y - oy;
    const reach = maxT + CAR_LENGTHS[car] / 2 + 3;
    if (dcx * dcx + dzc * dzc + dcy * dcy > reach * reach) continue;
    toCarLocal(f, ox, oy, oz, wallLoc);
    const ca = Math.cos(f.yaw), sa = Math.sin(f.yaw);
    const ldx = dx * ca - dz * sa;
    const ldz = dx * sa + dz * ca;
    const ldy = dy - ldz * Math.tan(f.pitch);
    const lo = wallLoc;
    for (const w of CAR_WALLS[car]) {
      const t = raySlab(lo.x, lo.y, lo.z, ldx, ldy, ldz, w);
      if (t < best) best = t;
    }
    // underframe slab (bogies/under-gear read as solid to fire)
    const uf = raySlab(lo.x, lo.y, lo.z, ldx, ldy, ldz, { x0: -1.21, x1: 1.21, z0: -CAR_LENGTHS[car] / 2 + 0.3, z1: CAR_LENGTHS[car] / 2 - 0.3, y0: 0.5, y1: 0.95 });
    if (uf < best) best = uf;
    // floor/roof/crate/ceiling slabs
    for (const s of CAR_SOLIDS[car]) {
      const t = raySlab(lo.x, lo.y, lo.z, ldx, ldy, ldz, { x0: s.x0, x1: s.x1, z0: s.z0, z1: s.z1, y0: s.top - 0.28, y1: s.top });
      if (t < best) best = t;
    }
    for (const c of CAR_CEILS[car]) {
      const t = raySlab(lo.x, lo.y, lo.z, ldx, ldy, ldz, { x0: c.x0, x1: c.x1, z0: c.z0, z1: c.z1, y0: c.bottom, y1: c.bottom + 0.28 });
      if (t < best) best = t;
    }
    if (best <= 0) break;
  }
  return best;
}

/* ------------------------------------------- onboard bot decks & cover spots */

/** Walkable deck rectangle in car-local space (floor or roof level). */
export interface CarDeckRect { x0: number; x1: number; z0: number; z1: number; y: number }

/** Per-car deck levels onboard bots may stand on (cab floor, hood, roofs…). */
export const CAR_DECKS: CarDeckRect[][] = [
  [
    { x0: -0.95, x1: 0.95, z0: -5.3, z1: -1.0, y: 1.02 },
    { x0: -0.95, x1: 0.95, z0: -0.4, z1: 5.3, y: 2.3 },
    { x0: -1.1, x1: 1.1, z0: -5.4, z1: -0.9, y: 3.66 },
  ],
  [{ x0: -1.15, x1: 1.15, z0: -5.2, z1: 5.2, y: 1.12 }],
  [
    { x0: -0.95, x1: 0.95, z0: -5.4, z1: 5.4, y: 1.02 },
    { x0: -1.15, x1: 1.15, z0: -5.5, z1: 5.5, y: 3.66 },
  ],
  [
    { x0: -0.55, x1: 0.55, z0: -5.2, z1: 5.2, y: 1.02 },
    { x0: -1.15, x1: 1.15, z0: -5.4, z1: 5.4, y: 3.52 },
  ],
  [
    { x0: -0.95, x1: 0.95, z0: 0.8, z1: 4.4, y: 1.02 },
    { x0: -1.05, x1: 1.05, z0: -4.6, z1: 0.5, y: 1.05 },
    { x0: -1.1, x1: 1.1, z0: 0.6, z1: 4.6, y: 3.3 },
  ],
];

/** Cover stand-points (car-local) per car: behind flatbed crates, boxcar door
 *  corners, munitions pallets, caboose platform corners. */
export const CAR_COVER: { x: number; y: number; z: number }[][] = [
  [
    { x: -0.7, y: 1.02, z: -2.6 }, { x: 0.7, y: 1.02, z: -2.6 },
    { x: 0, y: 1.02, z: -4.9 }, { x: 0, y: 2.3, z: 3.8 },
  ],
  [
    { x: -0.6, y: 1.12, z: -4.75 }, { x: 0.7, y: 1.12, z: -0.55 },
    { x: -0.67, y: 1.12, z: 2.35 }, { x: 0.8, y: 1.12, z: 4.95 },
  ],
  [
    { x: -0.8, y: 1.02, z: -4.95 }, { x: 0.8, y: 1.02, z: -4.95 },
    { x: -0.8, y: 1.02, z: 4.95 }, { x: 0.8, y: 1.02, z: 4.95 },
    { x: 0.35, y: 1.02, z: -3.3 },
  ],
  [
    { x: -0.25, y: 1.02, z: -2.4 }, { x: 0.25, y: 1.02, z: -2.4 },
    { x: -0.25, y: 1.02, z: 2.2 }, { x: 0, y: 1.02, z: 4.7 },
  ],
  [
    { x: -0.7, y: 1.02, z: 2.8 }, { x: 0.7, y: 1.02, z: 2.8 },
    { x: 0, y: 1.05, z: -2.6 }, { x: 0, y: 1.05, z: -4.3 },
  ],
];

/**
 * Clamp a car-local point into the deck rectangle nearest its level, inset by
 * radius r. Picks the rect whose height is closest to ly; writes back into
 * `out` (local coords, out.y = deck height). Returns false if the car has no
 * decks (never for the live consist).
 */
export function clampToDeck(car: number, lx: number, ly: number, lz: number, r: number, out: { x: number; y: number; z: number }) {
  const decks = CAR_DECKS[car];
  let best = decks[0], bd = Infinity;
  for (const d of decks) {
    const dd = Math.abs(d.y - ly);
    if (dd < bd) { bd = dd; best = d; }
  }
  out.x = clamp(lx, best.x0 + r, best.x1 - r);
  out.z = clamp(lz, best.z0 + r, best.z1 - r);
  out.y = best.y;
  return best;
}

/** Level-crossing activation: loco within 110 m ahead of arc position s, or
 *  the consist (loco..caboose tail) currently covering s. */
export function trainNearCrossing(sim: TrainSim, s: number): boolean {
  const len = sim.path.length;
  const fwd = wrapS(s - sim.s, len);
  const consistLen = 4 * CAR_PITCH + CAR_LENGTHS[4];
  return fwd < 110 || fwd > len - consistLen;
}

/* ----------------------------------------------------------------- mesh utils */

const geoTmpM = new THREE.Matrix4();
const geoTmpQ = new THREE.Quaternion();
const geoTmpE = new THREE.Euler();

function mixColor(c: number, toward: number, f: number) {
  const r = ((c >> 16) & 255) / 255, g = ((c >> 8) & 255) / 255, b = (c & 255) / 255;
  const tr = ((toward >> 16) & 255) / 255, tg = ((toward >> 8) & 255) / 255, tb = (toward & 255) / 255;
  const rr = Math.round(lerp(r, tr, f) * 255), gg = Math.round(lerp(g, tg, f) * 255), bb = Math.round(lerp(b, tb, f) * 255);
  return (rr << 16) | (gg << 8) | bb;
}

function hashN(n: number) {
  let h = (n * 374761393) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Box geometry of (w,h,d) centred, oriented by yaw/pitch (YXZ), translated, painted. */
function tbox(w: number, h: number, d: number, px: number, py: number, pz: number, yaw: number, pitch: number, color: number) {
  const g = new THREE.BoxGeometry(w, h, d);
  geoTmpQ.setFromEuler(geoTmpE.set(-pitch, yaw, 0, "YXZ"));
  geoTmpM.compose(new THREE.Vector3(px, py, pz), geoTmpQ, new THREE.Vector3(1, 1, 1));
  g.applyMatrix4(geoTmpM);
  return paint(g, color);
}

const carMat = new THREE.MeshLambertMaterial({ vertexColors: true });
const trackMat = new THREE.MeshLambertMaterial({
  vertexColors: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
});

/* -------------------------------------------------------------- car builders */

interface CarExtras {
  group: THREE.Group;
  puffs: THREE.Sprite[];
  stack: THREE.Vector3;
}

function bogies(parts: ReturnType<typeof box>[], len: number) {
  for (const sgn of [1, -1]) {
    const cz = sgn * (len / 2 - 1.7);
    parts.push(box(2.24, 0.42, 2.7, 0x23262a, [0, 0.62, cz]));
    for (const dz of [-0.88, 0.88]) {
      for (const sx of [-0.72, 0.72]) {
        parts.push(cyl(0.42, 0.42, 0.16, 0x2e3237, [sx, 0.42, cz + dz], [0, 0, Math.PI / 2], 12));
      }
    }
    parts.push(box(1.7, 0.16, 0.3, 0x3a3e44, [0, 0.98, cz + (sgn > 0 ? 1.45 : -1.45)]));
  }
  parts.push(box(2.42, 0.3, len - 0.5, 0x33373c, [0, 0.82, 0]));
}

function crateCluster(parts: ReturnType<typeof box>[], x: number, z: number, w: number, d: number, topY: number, base: number, tint: number) {
  const h = topY - base;
  parts.push(box(w, h, d, tint, [x, base + h / 2, z]));
  parts.push(box(w + 0.06, 0.09, d + 0.06, 0x2b2e33, [x, base + h - 0.05, z]));
  parts.push(box(w * 0.5, h * 0.4, 0.08, 0x23262b, [x, base + h * 0.45, z + d / 2 + 0.03]));
}

function buildCarGroup(kind: CarKind, weathered: boolean): CarExtras {
  const W = (c: number) => (weathered ? mixColor(c, 0x6f6259, 0.38) : c);
  const parts: ReturnType<typeof box>[] = [];
  const group = new THREE.Group();
  group.rotation.order = "YXZ";
  const puffs: THREE.Sprite[] = [];
  const stack = new THREE.Vector3(0, 3.1, 3.9);
  let len = 11;

  if (kind === "loco") {
    len = CAR_LENGTHS[0];
    bogies(parts, len);
    const GREEN = W(0x1f3a2a), DARK = W(0x23282b), ROOF = W(0x3d4348);
    // hood + nose step
    parts.push(box(2.24, 1.28, 6.1, GREEN, [0, 1.66, 2.45]));
    parts.push(box(2.3, 0.5, 1.3, GREEN, [0, 1.45, 4.95]));
    parts.push(box(2.34, 0.14, 6.2, DARK, [0, 2.36, 2.45]));
    for (const sx of [-1, 1]) {
      parts.push(box(0.1, 0.5, 5.6, W(0xcf8833), [sx * 1.14, 1.85, 2.4])); // stripe
      parts.push(box(0.42, 0.08, 10.6, DARK, [sx * 1.42, 1.0, -0.1])); // running board
      parts.push(box(0.36, 0.07, 0.8, DARK, [sx * 1.5, 0.58, -4.85])); // cab steps
      parts.push(box(0.3, 0.07, 0.6, DARK, [sx * 1.47, 0.13, -4.85]));
    }
    // radiator grilles + exhaust stack + horn trumpets
    parts.push(box(1.8, 0.7, 0.08, 0x14181a, [0, 1.75, 5.52]));
    parts.push(cyl(0.3, 0.38, 0.85, DARK, [0, 2.8, 3.9], undefined, 10));
    parts.push(cyl(0.16, 0.2, 0.5, DARK, [-0.5, 2.55, 1.2], undefined, 8));
    parts.push(cyl(0.16, 0.2, 0.5, DARK, [0.5, 2.55, 1.2], undefined, 8));
    for (const sx of [-0.42, 0.42]) parts.push(cyl(0.07, 0.16, 0.55, 0x9aa0a6, [sx, 3.82, -1.2], [Math.PI / 2.4, 0, 0], 8));
    // plow + pilot beam
    parts.push(box(2.3, 0.8, 0.16, W(0x8a3324), [0, 0.62, 5.78], [0.5, 0, 0]));
    parts.push(box(2.36, 0.3, 0.3, DARK, [0, 0.95, 5.6]));
    // fuel tank
    parts.push(cyl(0.55, 0.55, 3.4, DARK, [0, 0.55, -2.6], [Math.PI / 2, 0, 0], 12));
    // cab walls (window openings) z -5.5..-0.8
    const wallC = GREEN;
    for (const sx of [-1, 1]) {
      const wx = sx * 1.28;
      parts.push(box(0.14, 1.02, 4.7, wallC, [wx, 1.53, -3.15]));      // lower panel
      parts.push(box(0.14, 0.55, 4.7, wallC, [wx, 3.22, -3.15]));      // upper panel
      parts.push(box(0.14, 0.95, 1.15, wallC, [wx, 2.5, -1.35]));      // front pillar
      parts.push(box(0.14, 0.95, 2.35, wallC, [wx, 2.5, -4.35]));      // rear pillar (door gap behind)
    }
    parts.push(box(2.66, 0.95, 0.14, wallC, [0, 2.95, -0.82]));        // front header
    parts.push(box(0.8, 1.0, 0.14, wallC, [0, 1.52, -0.82]));          // front centre post lower
    parts.push(box(2.66, 1.45, 0.14, wallC, [0, 1.75, -5.52]));        // rear wall (door gap upper covered by header below)
    parts.push(box(2.9, 0.16, 5.3, ROOF, [0, 3.58, -3.15]));           // cab roof
    // levers: posts + red/black knobs at the interact points
    for (const sx of [-1, 1]) {
      parts.push(box(0.09, 1.0, 0.09, DARK, [sx * 0.72, 1.5, -1.55]));
      parts.push(box(0.2, 0.16, 0.2, sx < 0 ? 0xb3261c : 0xe8e2d0, [sx * 0.72, 2.02, -1.55]));
      parts.push(box(0.3, 0.5, 0.06, 0x14181a, [sx * 0.72, 2.45, -0.95])); // cab front window shades edge
    }
    // headlight housing (discs added separately as emissive mesh)
    parts.push(box(0.8, 0.42, 0.24, DARK, [0, 2.52, 5.62]));
    // handrails along hood
    for (const sx of [-1, 1]) parts.push(cyl(0.03, 0.03, 5.6, 0x9aa0a6, [sx * 1.18, 2.62, 2.4], [Math.PI / 2, 0, 0], 6));
  } else if (kind === "flat") {
    len = CAR_LENGTHS[1];
    bogies(parts, len);
    const DECK = W(0x4c3d2b), STEEL = W(0x3a4046);
    parts.push(box(2.7, 0.3, len, DECK, [0, 0.97, 0]));
    for (const sx of [-1, 1]) {
      parts.push(box(0.12, 0.5, len - 0.4, STEEL, [sx * 1.32, 1.32, 0]));
      for (let i = 0; i < 5; i++) parts.push(box(0.16, 0.75, 0.16, STEEL, [sx * 1.3, 1.45, -4.4 + i * 2.2]));
    }
    crateCluster(parts, -0.57, -2.3, 1.35, 2.2, 2.22, 1.12, W(0x5c4a33));
    crateCluster(parts, 0.7, 0.9, 1.1, 2.2, 2.22, 1.12, W(0x46543e));
    crateCluster(parts, -0.67, 3.8, 1.15, 1.6, 2.22, 1.12, W(0x5c4a33));
    crateCluster(parts, 0.8, -4.3, 0.9, 1.4, 1.85, 1.12, W(0x3e4c66));
    parts.push(box(2.6, 0.7, 0.14, STEEL, [0, 1.45, 5.42]));
    parts.push(box(2.6, 0.7, 0.14, STEEL, [0, 1.45, -5.42]));
  } else if (kind === "box" || kind === "coach") {
    len = CAR_LENGTHS[2];
    bogies(parts, len);
    const WALL = W(0x6e4a35), WALL2 = W(0x7d5640), ROOF = W(0x494f54);
    parts.push(box(2.62, 0.24, len, W(0x3a332b), [0, 0.9, 0]));
    for (const sx of [-1, 1]) {
      const wx = sx * 1.31;
      parts.push(box(0.12, 0.95, len, WALL, [wx, 1.5, 0])); // lower band (door gaps cut visually by steps below) -- split below
      parts.pop();
      // lower band segments leave the side doorways open
      parts.push(box(0.12, 0.95, 1.3, WALL, [wx, 1.5, -5.05]));
      parts.push(box(0.12, 0.95, 4.4, WALL, [wx, 1.5, 0]));
      parts.push(box(0.12, 0.95, 1.3, WALL, [wx, 1.5, 5.05]));
      parts.push(box(0.12, 0.9, len, WALL2, [wx, 3.05, 0])); // upper band
      if (kind === "box") {
        // centre pillars between doorways and the long shooting window (mid band y1.95..2.6)
        parts.push(box(0.12, 0.65, 0.5, WALL, [wx, 2.28, -2.2]));
        parts.push(box(0.12, 0.65, 0.5, WALL, [wx, 2.28, 2.2]));
        parts.push(box(0.12, 0.2, 3.9, WALL, [wx, 2.05, 0])); // sill: slot opening y2.15..2.6
      } else {
        // coach window pillars: band y1.95..2.6 with window openings between pillars
        for (let i = 0; i < 6; i++) parts.push(box(0.12, 0.65, 0.55, WALL, [wx, 2.28, -4.6 + i * 1.85]));
      }
      // door steps
      parts.push(box(0.42, 0.1, 2.2, 0x2b2e33, [sx * 1.52, 0.52, sx > 0 ? 3.3 : 3.3]));
      parts.push(box(0.42, 0.1, 2.2, 0x2b2e33, [sx * 1.52, 0.52, -3.3]));
    }
    // end walls (centre door panels)
    for (const sz of [-1, 1]) {
      parts.push(box(1.7, 2.5, 0.12, WALL2, [0, 2.28, sz * 5.66]));
      parts.push(box(0.46, 2.5, 0.12, WALL, [-1.08, 2.28, sz * 5.66]));
      parts.push(box(0.46, 2.5, 0.12, WALL, [1.08, 2.28, sz * 5.66]));
    }
    // roof + clerestory
    parts.push(box(2.84, 0.16, len + 0.15, ROOF, [0, 3.58, 0]));
    if (kind === "coach") {
      parts.push(box(1.3, 0.36, len - 1.6, ROOF, [0, 3.82, 0]));
      for (const sx of [-1, 1]) parts.push(box(0.08, 0.2, len - 2.2, 0xbfe0ee, [sx * 0.66, 3.82, 0]));
      // interior seat rows (cover + walkable benches)
      for (let i = 0; i < 4; i++) {
        parts.push(box(0.75, 0.55, 1.1, W(0x5d4a35), [-0.85, 1.3, -3.6 + i * 2.3]));
        parts.push(box(0.75, 0.55, 1.1, W(0x5d4a35), [0.85, 1.3, -3.6 + i * 2.3]));
      }
    } else {
      parts.push(box(1.2, 0.14, len - 1.2, ROOF, [0, 3.72, 0]));
      crateCluster(parts, -0.7, -0.5, 1.0, 2.0, 2.12, 1.02, W(0x5c4a33));
      crateCluster(parts, 0.75, 1.5, 0.9, 1.4, 2.12, 1.02, W(0x46543e));
      // mobile buy kiosk (counter + teal screen)
      parts.push(box(0.62, 1.0, 1.3, 0x1f4a44, [0.92, 1.52, -3.6]));
      parts.push(box(0.66, 0.08, 1.36, 0x2b2e33, [0.92, 2.04, -3.6]));
    }
  } else if (kind === "ammo") {
    len = CAR_LENGTHS[3];
    bogies(parts, len);
    const WALL = W(0x4a5244), ROOF = W(0x3d4348);
    parts.push(box(2.62, 0.24, len, W(0x33302a), [0, 0.9, 0]));
    for (const sx of [-1, 1]) {
      const wx = sx * 1.31;
      parts.push(box(0.14, 2.3, len - 2.0, WALL, [wx, 2.18, -1.0])); // main wall (front doorway gap z 3.6..4.8)
      parts.push(box(0.14, 2.3, 0.7, WALL, [wx, 2.18, 5.15]));
      parts.push(box(0.42, 0.1, 1.2, 0x2b2e33, [sx * 1.52, 0.52, 4.2]));
      // narrow firing slot (dark inset + sill)
      parts.push(box(0.06, 0.7, 0.9, 0x14181a, [sx * 1.36, 2.3, 1.2]));
    }
    for (const sz of [-1, 1]) parts.push(box(2.62, 2.3, 0.14, WALL, [0, 2.18, sz * 5.43]));
    parts.push(box(2.84, 0.18, len + 0.12, ROOF, [0, 3.44, 0]));
    // rear roof ladder rungs + rails (car-local, rear face)
    parts.push(box(0.07, 2.5, 0.07, 0x9aa0a6, [-0.36, 2.2, -5.62]));
    parts.push(box(0.07, 2.5, 0.07, 0x9aa0a6, [0.36, 2.2, -5.62]));
    for (let i = 0; i < 4; i++) parts.push(box(0.72, 0.06, 0.06, 0x9aa0a6, [0, 1.35 + i * 0.62, -5.62]));
    // interior pallet rows + ammo station stack
    crateCluster(parts, -0.85, -1.6, 0.8, 2.6, 1.95, 1.02, W(0x44523c));
    crateCluster(parts, 0.85, -1.6, 0.8, 2.6, 1.95, 1.02, W(0x44523c));
    crateCluster(parts, -0.85, 1.6, 0.8, 2.2, 1.95, 1.02, W(0x5c4a33));
    crateCluster(parts, 0.85, 1.6, 0.8, 2.2, 1.95, 1.02, W(0x5c4a33));
    parts.push(box(1.1, 0.9, 0.9, 0x3d4a38, [0, 1.47, 3.9]));
    parts.push(box(0.7, 0.5, 0.08, 0x53ffd8, [0, 2.1, 3.42]));
  } else {
    // caboose
    len = CAR_LENGTHS[4];
    bogies(parts, len);
    const WALL = W(0x7a2e22), ROOF = W(0x3d4348);
    parts.push(box(2.62, 0.24, len, W(0x3a332b), [0, 0.92, 0]));
    // cabin z 0.6..4.6
    for (const sx of [-1, 1]) {
      const wx = sx * 1.26;
      parts.push(box(0.12, 0.85, 4.0, WALL, [wx, 1.45, 2.6]));
      parts.push(box(0.12, 0.45, 4.0, WALL, [wx, 2.95, 2.6]));
      parts.push(box(0.12, 1.05, 0.7, WALL, [wx, 2.35, 0.95]));
      parts.push(box(0.12, 1.05, 0.8, WALL, [wx, 2.35, 4.25]));
      parts.push(box(0.12, 0.75, 1.7, WALL, [wx, 2.3, 2.6])); // centre pillar between windows
      parts.push(box(0.4, 0.1, 0.9, 0x2b2e33, [sx * 1.45, 0.52, -0.8]));
    }
    parts.push(box(2.5, 0.6, 0.12, WALL, [0, 2.85, 4.62]));   // front header
    parts.push(box(2.5, 0.85, 0.12, WALL, [0, 1.45, 4.62]));  // front lower
    parts.push(box(0.7, 1.05, 0.12, WALL, [-0.9, 2.35, 4.62]));
    parts.push(box(0.7, 1.05, 0.12, WALL, [0.9, 2.35, 4.62]));
    for (const sx of [-1, 1]) parts.push(box(0.42, 2.1, 0.12, WALL, [sx * 1.05, 2.08, 0.62])); // rear wall sides (door gap centre)
    parts.push(box(2.74, 0.16, 4.5, ROOF, [0, 3.22, 2.6]));
    parts.push(box(1.2, 0.3, 1.6, ROOF, [0, 3.42, 2.6])); // cupola
    // rear platform + rails + ramp
    parts.push(box(2.62, 0.14, 5.4, W(0x4c3d2b), [0, 0.98, -2.1]));
    for (const sx of [-1, 1]) {
      parts.push(box(0.08, 0.85, 5.2, 0x3a4046, [sx * 1.26, 1.5, -2.15]));
      for (let i = 0; i < 4; i++) parts.push(box(0.1, 0.95, 0.1, 0x3a4046, [sx * 1.26, 1.5, -4.5 + i * 1.55]));
    }
    const rampLen = Math.hypot(2.2, 0.73);
    const ramp = box(2.1, 0.12, rampLen, W(0x5c4a33), [0, 0.68, -5.9], [Math.atan2(0.73, 2.2), 0, 0]);
    parts.push(ramp);
    parts.push(box(0.5, 0.42, 0.5, 0xc23b2c, [0.95, 1.35, -4.35])); // rear lamp housing
  }

  const mesh = new THREE.Mesh(merge(parts), carMat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);

  if (kind === "loco") {
    const lensMat = new THREE.MeshBasicMaterial({ color: 0xffe9b8 });
    for (const sx of [-0.28, 0.28]) {
      const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.06, 12), lensMat);
      disc.rotation.x = Math.PI / 2;
      disc.position.set(sx, 2.52, 5.75);
      group.add(disc);
    }
    const beam = new THREE.SpotLight(0xffe2a8, 90, 115, 0.34, 0.55, 1.4);
    beam.position.set(0, 2.52, 5.7);
    beam.target.position.set(0, 1.1, 46);
    group.add(beam, beam.target);
    // exhaust puffs
    const cnv = document.createElement("canvas");
    cnv.width = cnv.height = 64;
    const g2 = cnv.getContext("2d")!;
    const grad = g2.createRadialGradient(32, 32, 2, 32, 32, 30);
    grad.addColorStop(0, "rgba(210,210,215,0.85)");
    grad.addColorStop(1, "rgba(210,210,215,0)");
    g2.fillStyle = grad;
    g2.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(cnv);
    for (let i = 0; i < 6; i++) {
      const m = new THREE.SpriteMaterial({ map: tex, transparent: true, opacity: 0, depthWrite: false });
      const sp = new THREE.Sprite(m);
      sp.position.copy(stack);
      group.add(sp);
      puffs.push(sp);
    }
  }
  if (kind === "box" && !weathered) {
    const scr = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.55, 0.95), new THREE.MeshBasicMaterial({ color: 0x53ffd8 }));
    scr.position.set(0.56, 1.95, -3.6);
    scr.rotation.z = 0.35;
    group.add(scr);
  }
  if (kind === "caboose") {
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.08), new THREE.MeshBasicMaterial({ color: 0xff5a3c }));
    lamp.position.set(0.95, 1.35, -4.56);
    group.add(lamp);
  }
  return { group, puffs, stack };
}

/* -------------------------------------------------------------------- the rig */

/** Detailed GLB locomotive shell swap: procedural car visuals hide while
 *  swapped (exhaust puffs + headlight beam stay), colliders and the cab
 *  interior logic are untouched. No-op when public/models/locomotive.glb
 *  is absent. Yaw: model nose must end along car-local +Z. */
function maybeSwapLocomotive(group: THREE.Group) {
  group.traverse((o) => {
    if (o instanceof THREE.SpotLight || o instanceof THREE.Sprite) o.userData.keepOnModelSwap = true;
  });
  attachModelSwap(group, "locomotive", { targetLength: CAR_LENGTHS[0], maxWidth: 3.0, maxHeight: 4.05 }, { hideAll: true });
}

export class TrainRig {
  readonly sim: TrainSim;
  readonly groups: THREE.Group[] = [];
  private puffs: THREE.Sprite[] = [];
  private stackLocal = new THREE.Vector3(0, 3.25, 3.9);
  private time = 0;

  constructor(path: RailPath, scene: THREE.Scene) {
    this.sim = new TrainSim(path);
    for (let i = 0; i < 5; i++) {
      const built = buildCarGroup(CAR_KINDS[i], false);
      if (i === 0) {
        this.puffs = built.puffs;
        maybeSwapLocomotive(built.group);
      }
      this.groups.push(built.group);
      scene.add(built.group);
    }
    this.pose(0);
  }

  pose(dt: number) {
    this.time += dt;
    const f: RailFrame = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    for (let i = 0; i < 5; i++) {
      this.sim.frame(i, f);
      const g = this.groups[i];
      g.position.set(f.x, f.y, f.z);
      g.rotation.set(-f.pitch, f.yaw, 0);
    }
    // diesel exhaust puffs, rate follows throttle
    const spdK = clamp(this.sim.speed / TRAIN_SPEED, 0, 1);
    for (let i = 0; i < this.puffs.length; i++) {
      const sp = this.puffs[i];
      const age = ((this.time * (0.55 + spdK * 0.9) + i / this.puffs.length) % 1 + 1) % 1;
      sp.position.set(
        this.stackLocal.x + Math.sin(i * 7.3) * 0.12,
        this.stackLocal.y + age * 3.4,
        this.stackLocal.z - age * (2.5 + this.sim.speed * 0.55),
      );
      const sc = 0.7 + age * 2.4;
      sp.scale.set(sc, sc, 1);
      (sp.material as THREE.SpriteMaterial).opacity = (1 - age) * 0.5 * (0.25 + spdK * 0.75);
    }
  }

  supportAt(x: number, y: number, z: number, out: TrainSupport) {
    return trainSupport(this.sim, x, y, z, out);
  }

  carPoint(car: number, lx: number, ly: number, lz: number, out: { x: number; y: number; z: number }) {
    return this.sim.carPoint(car, lx, ly, lz, out);
  }

  frame(car: number, out: RailFrame) {
    return this.sim.frame(car, out);
  }
}

/* ------------------------------------------------------------ static building */

const TRAK_MATS = { gravel: 0x6e675c, sleeper: 0x4c3a26, rail: 0x9aa2a8, railDark: 0x565e64 };

function trackVisuals(world: World, frames: RailFrame[], loop: boolean, every = 2) {
  const bedParts: ReturnType<typeof tbox>[] = [];
  const slpParts: ReturnType<typeof tbox>[] = [];
  const railParts: ReturnType<typeof tbox>[] = [];
  const n = frames.length;
  const segCount = loop ? n : n - 1;
  const p: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < segCount; i += 3) {
    const a = frames[i], b = frames[(i + 1) % n];
    const mil = (i * 7.13) % 1;
    bedParts.push(tbox(4.4, 0.5, 3.5, a.x, a.y - 0.3, a.z, a.yaw, a.pitch, mixColor(TRAK_MATS.gravel, 0x4a443c, mil * 0.35)));
    for (const sx of [-0.72, 0.72]) {
      fromCarLocal(a, sx, 0.045, 1.5, p);
      railParts.push(tbox(0.09, 0.15, 3.08, p.x, p.y, p.z, a.yaw, a.pitch, sx < 0 ? TRAK_MATS.rail : TRAK_MATS.railDark));
    }
    void b;
  }
  for (let i = 0; i < segCount; i++) {
    const a = frames[i];
    // sleepers spaced by arc length along the frame list (frames are ~1 m apart on the loop)
    const stepIdx = Math.max(1, Math.round(every));
    if (i % stepIdx !== 0) continue;
    slpParts.push(tbox(2.5, 0.13, 0.27, a.x, a.y - 0.055, a.z, a.yaw, a.pitch, mixColor(TRAK_MATS.sleeper, 0x2e2115, hashN(i * 3.7) * 0.5)));
  }
  const bed = new THREE.Mesh(merge(bedParts), trackMat);
  const slp = new THREE.Mesh(merge(slpParts), trackMat);
  const rail = new THREE.Mesh(merge(railParts), trackMat);
  bed.receiveShadow = true;
  world.group.add(bed, slp, rail);
}

function textPlate(text: string, fg = "#e8e2d0", bg = "#232a2e") {
  const cnv = document.createElement("canvas");
  cnv.width = 1024; cnv.height = 160;
  const g = cnv.getContext("2d")!;
  g.fillStyle = bg;
  g.fillRect(0, 0, 1024, 160);
  g.strokeStyle = fg;
  g.lineWidth = 6;
  g.strokeRect(10, 10, 1004, 140);
  g.fillStyle = fg;
  g.font = "700 74px Georgia, serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(text, 512, 84);
  const tex = new THREE.CanvasTexture(cnv);
  tex.anisotropy = 4;
  return new THREE.MeshBasicMaterial({ map: tex });
}

/** AABB collider (invisible) around a car-local box placed by a frame. */
function pushCarCollider(world: World, f: RailFrame, lx: number, ly: number, lz: number, w: number, h: number, d: number) {
  const p: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 };
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const cx of [-1, 1]) for (const cy of [-1, 1]) for (const cz of [-1, 1]) {
    fromCarLocal(f, lx + cx * w / 2, ly + cy * h / 2, lz + cz * d / 2, p);
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
  }
  world.colliders.push({ t: "box", minX, maxX, minY, maxY, minZ, maxZ });
}

function staticCarColliders(world: World, f: RailFrame, kind: CarKind) {
  const len = kind === "coach" || kind === "box" ? CAR_LENGTHS[2] : kind === "flat" ? CAR_LENGTHS[1] : kind === "ammo" ? CAR_LENGTHS[3] : CAR_LENGTHS[4];
  // floor (segmented so pitched cars keep tight AABBs), roof, end walls
  for (let i = 0; i < 4; i++) {
    pushCarCollider(world, f, 0, 0.92, -len / 2 + (i + 0.5) * (len / 4), 2.62, 0.24, len / 4 + 0.05);
  }
  pushCarCollider(world, f, 0, 3.58, 0, 2.84, 0.16, len + 0.15);
  pushCarCollider(world, f, 0, 2.28, len / 2 - 0.06, 2.62, 2.5, 0.12);
  pushCarCollider(world, f, 0, 2.28, -len / 2 + 0.06, 2.62, 2.5, 0.12);
  for (const sx of [-1, 1]) {
    const wx = sx * 1.31;
    if (kind === "box" || kind === "coach") {
      // side walls with the two doorways left open (segmented), sill band solid
      pushCarCollider(world, f, wx, 1.5, -5.05, 0.12, 0.95, 1.3);
      pushCarCollider(world, f, wx, 1.5, 0, 0.12, 0.95, 4.4);
      pushCarCollider(world, f, wx, 1.5, 5.05, 0.12, 0.95, 1.3);
      pushCarCollider(world, f, wx, 3.05, 0, 0.12, 0.9, len);
      pushCarCollider(world, f, wx, 2.12, 0, 0.12, 0.33, 4.4);
    } else if (kind === "flat") {
      pushCarCollider(world, f, wx, 1.32, 0, 0.12, 0.5, len - 0.4);
    } else if (kind === "ammo") {
      pushCarCollider(world, f, wx, 2.18, -1.0, 0.14, 2.3, len - 2.0);
      pushCarCollider(world, f, wx, 2.18, 5.15, 0.14, 2.3, 0.7);
    } else {
      // caboose cabin
      pushCarCollider(world, f, wx, 1.45, 2.6, 0.12, 0.85, 4.0);
      pushCarCollider(world, f, wx, 2.95, 2.6, 0.12, 0.45, 4.0);
    }
  }
}

function placeStaticCar(world: World, kind: CarKind, f: RailFrame) {
  const built = buildCarGroup(kind, true);
  if (kind === "loco") maybeSwapLocomotive(built.group);
  built.group.position.set(f.x, f.y, f.z);
  built.group.rotation.set(-f.pitch, f.yaw, 0);
  world.group.add(built.group);
  staticCarColliders(world, f, kind);
}

/**
 * Builds the whole static rail network into the world. The path is passed in
 * pre-built against natural (pre-grading) terrain so the world can grade the
 * rail corridor to it before raising terrain/structures (see World).
 */
export function buildRailWorld(world: World, path: RailPath): RailPath {
  const f0: RailFrame = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
  path.frameAt(path.stationS, f0);
  const padRailY = f0.y;
  const padY = padRailY - 0.42;

  // ---- main loop track visuals (bed, sleepers, rails) ----
  const frames: RailFrame[] = [];
  const fr: RailFrame = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
  for (let i = 0; i < path.pts.length; i++) {
    path.frameAt(i, fr);
    frames.push({ ...fr });
  }
  trackVisuals(world, frames, true, 2);

  // ---- trestle posts where the smoothed bed rides above the ground (non-bridge) ----
  const inSpan = (s: number) => path.bridgeSpans.some((sp) => s >= sp.s0 - 3 && s <= sp.s1 + 3);
  const postParts: ReturnType<typeof tbox>[] = [];
  for (let i = 0; i < path.pts.length; i += 3) {
    if (inSpan(i)) continue;
    const p = path.pts[i];
    const gy = world.getHeight(p.x, p.z);
    const rise = p.y - 0.7 - gy;
    if (rise < 0.75) continue;
    const f = frames[i];
    const lp: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 };
    for (const sx of [-1.5, 1.5]) {
      fromCarLocal(f, sx, (rise + 0.7) / 2, 0, lp);
      postParts.push(tbox(0.34, rise + 0.7, 0.34, lp.x, lp.y - (rise + 0.7) / 2 + ((rise + 0.7) / 2 - (rise + 0.7) / 2), lp.z, f.yaw, 0, 0x4c3a26));
      // simpler: vertical post from ground to bed underside
      postParts[postParts.length - 1] = tbox(0.34, rise + 0.7, 0.34, lp.x, gy + (rise + 0.7) / 2 - 0.3, lp.z, f.yaw, 0, 0x4c3a26);
    }
  }
  if (postParts.length) {
    const posts = new THREE.Mesh(merge(postParts), trackMat);
    world.group.add(posts);
  }

  // ---- road level crossings: flush timber planks + flashing crossbucks ----
  {
    const plankParts: ReturnType<typeof tbox>[] = [];
    const postParts: ReturnType<typeof tbox>[] = [];
    const xbox = (parts: ReturnType<typeof tbox>[], w: number, h: number, d: number, color: number,
      px: number, py: number, pz: number, yaw: number, pitch: number, roll: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      geoTmpQ.setFromEuler(geoTmpE.set(pitch, yaw, roll, "YXZ"));
      geoTmpM.compose(new THREE.Vector3(px, py, pz), geoTmpQ, new THREE.Vector3(1, 1, 1));
      g.applyMatrix4(geoTmpM);
      parts.push(paint(g, color));
    };
    const lampGeo = new THREE.CylinderGeometry(0.115, 0.115, 0.06, 12);
    for (const cr of world.crossings) {
      const f: RailFrame = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
      path.frameAt(cr.s, f);
      const rvx = Math.cos(cr.yaw), rvz = -Math.sin(cr.yaw); // rail lateral (right)
      const rdx = Math.sin(cr.roadYaw), rdz = Math.cos(cr.roadYaw); // road direction
      // flush timber planks across the rails (top just under the railhead)
      for (let k = -2; k <= 2; k++) {
        const ox = Math.sin(cr.yaw) * k * 1.03, oz = Math.cos(cr.yaw) * k * 1.03;
        plankParts.push(tbox(7.2, 0.16, 0.92, cr.x + ox, cr.y - 0.05, cr.z + oz, cr.yaw, f.pitch, k % 2 ? 0x6e5136 : 0x7d5f40));
      }
      const matA = new THREE.MeshBasicMaterial({ color: 0x2a0805 });
      const matB = new THREE.MeshBasicMaterial({ color: 0x2a0805 });
      world.crossingUnits.push({ x: cr.x, y: cr.y, z: cr.z, s: cr.s, a: matA, b: matB });
      for (const sgn of [1, -1]) {
        const px = cr.x + rdx * sgn * 4.9 + rvx * sgn * 3.0;
        const pz = cr.z + rdz * sgn * 4.9 + rvz * sgn * 3.0;
        const gy = world.getHeight(px, pz);
        const fy = sgn > 0 ? cr.roadYaw : cr.roadYaw + Math.PI; // face approaching traffic
        const fx = Math.sin(fy), fz = Math.cos(fy);
        const rxv = Math.cos(fy), rzv = -Math.sin(fy);
        const at = (dr: number, df: number, y: number) => [px + rxv * dr + fx * df, gy + y, pz + rzv * dr + fz * df] as const;
        let q = at(0, 0, 1.7);
        xbox(postParts, 0.09, 3.4, 0.09, 0x3a4046, q[0], q[1] - 0.25, q[2], fy, 0, 0); // pole
        q = at(0, 0.07, 3.08);
        xbox(postParts, 1.5, 0.22, 0.05, 0xe8e2d0, q[0], q[1], q[2], fy, 0, 0.72);       // crossbuck arms
        xbox(postParts, 1.5, 0.22, 0.05, 0xe8e2d0, q[0], q[1], q[2], fy, 0, -0.72);
        q = at(0, 0.05, 2.52);
        xbox(postParts, 0.66, 0.3, 0.1, 0x23262a, q[0], q[1], q[2], fy, 0, 0);            // lamp housing
        q = at(0, -0.14, 2.78);
        xbox(postParts, 0.3, 0.38, 0.2, 0x8a3324, q[0], q[1], q[2], fy, 0, 0);             // bell mechanism box
        for (const [side, mat] of [[-1, matA], [1, matB]] as const) {
          const lp = at(side * 0.17, 0.13, 2.52);
          const disc = new THREE.Mesh(lampGeo, mat);
          disc.position.set(lp[0], lp[1], lp[2]);
          disc.rotation.order = "YXZ";
          disc.rotation.y = fy;
          disc.rotation.x = Math.PI / 2;
          world.group.add(disc);
        }
      }
    }
    if (plankParts.length) world.group.add(new THREE.Mesh(merge(plankParts), trackMat));
    if (postParts.length) {
      const posts = new THREE.Mesh(merge(postParts), trackMat);
      posts.castShadow = true;
      world.group.add(posts);
    }
  }

  // ---- steel truss bridges over the ravines ----
  for (const span of path.bridgeSpans) {
    const s0 = span.s0, s1 = span.s1;
    const fA: RailFrame = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    const fB: RailFrame = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    path.frameAt(s0, fA);
    path.frameAt(s1, fB);
    const lp: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 };
    const pt = (s: number, lx: number, ly: number, lz: number) => {
      const f = path.frameAt(s, fB);
      fromCarLocal(f, lx, ly, lz, lp);
      return { x: lp.x, y: lp.y, z: lp.z };
    };
    // deck girders + truss chords following the grade
    let prevL: { x: number; y: number; z: number } | null = null;
    let prevR: { x: number; y: number; z: number } | null = null;
    let prevLb: { x: number; y: number; z: number } | null = null;
    let prevRb: { x: number; y: number; z: number } | null = null;
    const stepS = 3.2;
    for (let s = s0; s <= s1 + 0.01; s += stepS) {
      const cL = pt(s, -1.55, 3.3, 0), cR = pt(s, 1.55, 3.3, 0);
      const cLb = pt(s, -1.05, -0.55, 0), cRb = pt(s, 1.05, -0.55, 0);
      if (prevL) {
        world.railBeam(prevL.x, prevL.y, prevL.z, cL.x, cL.y, cL.z, 0.22, "steel", 0x51606a);
        world.railBeam(prevR!.x, prevR!.y, prevR!.z, cR.x, cR.y, cR.z, 0.22, "steel", 0x51606a);
        world.railBeam(prevLb!.x, prevLb!.y, prevLb!.z, cLb.x, cLb.y, cLb.z, 0.3, "steel", 0x46525c);
        world.railBeam(prevRb!.x, prevRb!.y, prevRb!.z, cRb.x, cRb.y, cRb.z, 0.3, "steel", 0x46525c);
        // verticals + diagonals (alternating)
        world.railBeam(cLb.x, cLb.y, cLb.z, cL.x, cL.y, cL.z, 0.16, "steel", 0x5a6873);
        world.railBeam(cRb.x, cRb.y, cRb.z, cR.x, cR.y, cR.z, 0.16, "steel", 0x5a6873);
        const up = Math.round((s - s0) / stepS) % 2 === 0;
        if (up) {
          world.railBeam(prevLb!.x, prevLb!.y, prevLb!.z, cL.x, cL.y, cL.z, 0.13, "steel", 0x5a6873);
          world.railBeam(prevRb!.x, prevRb!.y, prevRb!.z, cR.x, cR.y, cR.z, 0.13, "steel", 0x5a6873);
        } else {
          world.railBeam(prevL.x, prevL.y, prevL.z, cLb.x, cLb.y, cLb.z, 0.13, "steel", 0x5a6873);
          world.railBeam(prevR!.x, prevR!.y, prevR!.z, cRb.x, cRb.y, cRb.z, 0.13, "steel", 0x5a6873);
        }
      }
      prevL = cL; prevR = cR;
      prevLb = cLb; prevRb = cRb;
    }
    // portal frames at both ends
    for (const sEnd of [s0, s1]) {
      const l = pt(sEnd, -1.55, 3.3, 0), r = pt(sEnd, 1.55, 3.3, 0);
      world.railBeam(l.x, l.y, l.z, r.x, r.y, r.z, 0.24, "steel", 0x51606a);
    }
    // piers at thirds (concrete, collidable) + abutments at the banks
    const pierAt = (s: number) => {
      const f = path.frameAt(s, fA);
      const deckY = f.y - 0.75;
      for (const sx of [-1, 1]) {
        fromCarLocal(f, sx * 1.35, 0, 0, lp);
        const gy = world.getHeight(lp.x, lp.z);
        const hgt = Math.max(0.6, deckY - gy);
        world.railBlock("concrete", lp.x, gy + hgt / 2 - 0.3, lp.z, 1.15, hgt + 0.6, 1.15, 0x8f8b82);
      }
      fromCarLocal(f, 0, 0, 0, lp);
      world.railBlock("concrete", lp.x, deckY - 0.35, lp.z, 4.1, 0.5, 0.9, 0x847f74);
    };
    pierAt(s0 + (s1 - s0) / 3);
    pierAt(s0 + (2 * (s1 - s0)) / 3);
    for (const sEnd of [s0 - 2.5, s1 + 2.5]) {
      const f = path.frameAt(sEnd, fA);
      fromCarLocal(f, 0, 0, 0, lp);
      const gy = world.getHeight(lp.x, lp.z);
      const hgt = Math.max(0.5, f.y - 0.55 - gy);
      world.railBlock("concrete", lp.x, gy + hgt / 2 - 0.25, lp.z, 4.4, hgt + 0.5, 2.2, 0x8f8b82);
    }
  }

  const B = (bucket: string, x: number, y: number, z: number, w: number, h: number, d: number, color: number, collide = true) =>
    world.railBlock(bucket, x, y, z, w, h, d, color, collide);
  const railY = padRailY;
  const SX = path.stationPoint.x, SZ = path.stationPoint.z;

  // ---- station sidings track (straight, north of the main line) ----
  const sidingFrames: RailFrame[] = [];
  for (let x = SX - 36; x <= SX + 36; x += 2) sidingFrames.push({ x, y: railY, z: SZ - 6.8, yaw: Math.PI / 2, pitch: 0 });
  trackVisuals(world, sidingFrames, false, 2);
  // buffer stops
  for (const bx of [SX - 36.5, SX + 36.5]) {
    B("steel", bx, railY + 0.55, SZ - 6.8, 0.5, 1.1, 2.4, 0x8a3324);
    B("steel", bx, railY + 0.95, SZ - 6.8, 0.7, 0.35, 2.5, 0xd8d3c3);
  }

  // ---- platforms (1.1 m above the pad) ----
  const platTop = padY + 1.1;
  B("concrete", SX, (padY + platTop) / 2, SZ + 3.6, 52, platTop - padY + 0.3, 3.5, 0x9a958a);       // south z -48.15..-44.65
  B("concrete", SX, (padY + platTop) / 2, SZ - 3.35, 52, platTop - padY + 0.3, 3.5, 0x9a958a);      // north z -55.1..-51.6
  B("concrete", SX, platTop + 0.02, SZ + 1.95, 52, 0.06, 0.35, 0xd8c95a, false);                    // edge warning strips
  B("concrete", SX, platTop + 0.02, SZ - 1.7, 52, 0.06, 0.35, 0xd8c95a, false);
  // platform end ramps (steps + ramp colliders)
  for (const ex of [SX - 27.5, SX + 27.5]) {
    const dir = ex < SX ? -1 : 1;
    for (let i = 0; i < 4; i++) {
      const top = platTop - (i + 1) * ((platTop - padY) / 4);
      B("concrete", ex + dir * (i * 0.85 + 0.4), (top + padY) / 2, SZ + 3.6, 0.9, top - padY, 3.2, 0x8f8b82);
      B("concrete", ex + dir * (i * 0.85 + 0.4), (top + padY) / 2, SZ - 3.35, 0.9, top - padY, 3.2, 0x8f8b82);
    }
    world.railRamp(Math.min(ex, ex + dir * 3.6), Math.max(ex, ex + dir * 3.6), SZ + 2.1, SZ + 5.1, dir > 0 ? padY : platTop, dir > 0 ? platTop : padY, "x");
    world.railRamp(Math.min(ex, ex + dir * 3.6), Math.max(ex, ex + dir * 3.6), SZ - 4.9, SZ - 1.8, dir > 0 ? padY : platTop, dir > 0 ? platTop : padY, "x");
  }
  world.railFootprint(SX, SZ + 3.6, 52, 3.5, 0x8f8b82);
  world.railFootprint(SX, SZ - 3.35, 52, 3.5, 0x8f8b82);

  // ---- concourse building (vaulted steel-and-glass, 36 m) ----
  const floorY = padY + 0.15;
  const cz0 = SZ + 5.4;          // front wall (track side) z = -44.6
  const cz1 = SZ + 14.5;         // back wall z = -35.5
  const cx0 = SX - 18, cx1 = SX + 18;
  const wallTop = floorY + 3.75;
  B("concrete", SX, floorY - 0.08, (cz0 + cz1) / 2, 37, 0.16, (cz1 - cz0) + 1.2, 0xa39c8e); // floor slab
  const wallBand = (z: number, x0: number, x1: number, y0: number, y1: number, color: number, bucket = "plaster") => {
    if (x1 - x0 < 0.05 || y1 - y0 < 0.05) return;
    B(bucket, (x0 + x1) / 2, (y0 + y1) / 2, z, x1 - x0, y1 - y0, 0.3, color);
  };
  // front wall: door gaps at x offsets -14,-5,5,14 (2 m wide), window band above y+1.15..+3.1
  {
    const doors = [-14, -5, 5, 14].map((o) => SX + o);
    let cur = cx0;
    const edges = [...doors.flatMap((d) => [d - 1, d + 1]), cx1].sort((a, b) => a - b);
    for (const e of edges) {
      if (e > cur) wallBand(cz0, cur, e, floorY, floorY + 1.15, 0xb8ac96);
      cur = Math.max(cur, e);
    }
    wallBand(cz0, cx0, cx1, floorY + 3.1, wallTop, 0xb8ac96);
    for (let i = 0; i < 8; i++) {
      const wx = cx0 + 2.2 + i * 4.45;
      wallBand(cz0, wx, wx + 3.1, floorY + 1.15, floorY + 3.1, 0x9db8c4, "glassish" in {} ? "plaster" : "plaster");
    }
    // glass panes (visual pale panels in the window band)
    const glassParts: ReturnType<typeof tbox>[] = [];
    for (let i = 0; i < 8; i++) {
      const wx = cx0 + 2.2 + i * 4.45;
      glassParts.push(tbox(3.1, 1.95, 0.06, wx + 1.55, floorY + 2.12, cz0, 0, 0, 0x9fc6d8));
    }
    const gm = new THREE.Mesh(merge(glassParts), new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.55 }));
    world.group.add(gm);
  }
  // back wall: solid with two window strips + centre door
  wallBand(cz1, cx0, SX - 1.1, floorY, wallTop, 0xafa28c);
  wallBand(cz1, SX + 1.1, cx1, floorY, wallTop, 0xafa28c);
  wallBand(cz1, SX - 1.1, SX + 1.1, floorY + 2.4, wallTop, 0xafa28c);
  // end walls
  for (const ex of [cx0, cx1]) {
    B("plaster", ex, (floorY + wallTop) / 2, (cz0 + cz1) / 2, 0.3, wallTop - floorY, cz1 - cz0, 0xb0a38d);
  }
  // side waiting-room partitions with door gaps
  for (const px of [SX - 9, SX + 9]) {
    wallBand(px, cz0, (cz0 + cz1) / 2 - 1.1, floorY, wallTop - 0.5, 0xbcb09a);
    // (partition built along z: emulate with rotated thin boxes)
    const pLen = (cz1 - cz0) / 2 - 1.1;
    B("plaster", px, (floorY + wallTop - 0.5) / 2, cz0 + pLen / 2, 0.22, wallTop - 0.5 - floorY, pLen, 0xbcb09a);
    B("plaster", px, (floorY + wallTop - 0.5) / 2, cz1 - pLen / 2, 0.22, wallTop - 0.5 - floorY, pLen, 0xbcb09a);
  }
  // ticket counters + benches + board
  for (const cxo of [-6, 0, 6]) {
    B("wood", SX + cxo, floorY + 0.55, cz0 + 1.5, 3.4, 1.1, 0.85, 0x6e5136);
    B("metal", SX + cxo, floorY + 1.16, cz0 + 1.5, 3.5, 0.12, 0.95, 0x3a4046, false);
  }
  const bench = (x: number, y: number, z: number, alongX: boolean) => {
    if (alongX) {
      B("wood", x, y + 0.45, z, 2.4, 0.12, 0.55, 0x6e5136);
      B("wood", x, y + 0.85, z + (z > SZ ? 0.24 : -0.24), 2.4, 0.4, 0.1, 0x6e5136, false);
      B("metal", x - 1.0, y + 0.22, z, 0.12, 0.44, 0.5, 0x33373c, false);
      B("metal", x + 1.0, y + 0.22, z, 0.12, 0.44, 0.5, 0x33373c, false);
    } else {
      B("wood", x, y + 0.45, z, 0.55, 0.12, 2.4, 0x6e5136);
      B("metal", x, y + 0.22, z - 1.0, 0.5, 0.44, 0.12, 0x33373c, false);
      B("metal", x, y + 0.22, z + 1.0, 0.5, 0.44, 0.12, 0x33373c, false);
    }
  };
  bench(SX - 13.5, floorY, SZ + 9.5, true);
  bench(SX + 13.5, floorY, SZ + 9.5, true);
  bench(SX - 13.5, floorY, SZ + 12.5, true);
  bench(SX + 13.5, floorY, SZ + 12.5, true);
  bench(SX - 20, platTop, SZ + 4.6, true);
  bench(SX + 20, platTop, SZ + 4.6, true);
  bench(SX - 20, platTop, SZ - 4.3, true);
  bench(SX + 20, platTop, SZ - 4.3, true);
  // vaulted roof: two sloped strips + clerestory band + gable steps (visual merged mesh)
  const roofParts: ReturnType<typeof tbox>[] = [];
  const eaveY = wallTop + 0.15, clerBaseY = wallTop + 1.35, clerTopY = wallTop + 2.1, ridgeY = clerTopY + 0.35;
  const slopeLen = Math.hypot((cz0 + cz1) / 2 - (SZ + 8.3) - (cz0 - 0.4) + 3.9, clerBaseY - eaveY);
  void slopeLen;
  {
    const midZ = (cz0 + cz1) / 2;
    const halfSpan = (cz1 - cz0) / 2 + 0.7;
    const ang = Math.atan2(clerBaseY - eaveY, halfSpan - 3.1);
    const sLen = Math.hypot(halfSpan - 3.1, clerBaseY - eaveY) + 0.5;
    roofParts.push(tbox(37.4, 0.14, sLen, SX, (eaveY + clerBaseY) / 2, midZ - (halfSpan + 3.1) / 2 + 0.4, 0, -ang, 0x5d6468));
    roofParts.push(tbox(37.4, 0.14, sLen, SX, (eaveY + clerBaseY) / 2, midZ + (halfSpan + 3.1) / 2 - 0.4, 0, ang, 0x5d6468));
    // clerestory glass band + caps
    roofParts.push(tbox(37.4, clerTopY - clerBaseY, 0.1, SX, (clerBaseY + clerTopY) / 2, midZ - 3.1, 0, 0, 0xa8cede));
    roofParts.push(tbox(37.4, clerTopY - clerBaseY, 0.1, SX, (clerBaseY + clerTopY) / 2, midZ + 3.1, 0, 0, 0xa8cede));
    roofParts.push(tbox(37.6, 0.18, 2.6, SX, ridgeY, midZ - 2.2, 0, -0.22, 0x4c5357));
    roofParts.push(tbox(37.6, 0.18, 2.6, SX, ridgeY, midZ + 2.2, 0, 0.22, 0x4c5357));
    roofParts.push(tbox(37.6, 0.2, 0.5, SX, ridgeY + 0.28, midZ, 0, 0, 0x3c4245));
  }
  const roofMesh = new THREE.Mesh(merge(roofParts), trackMat);
  roofMesh.castShadow = true;
  world.group.add(roofMesh);
  // gable steps + interior arch ribs (visual beams)
  for (const ex of [cx0 - 0.1, cx1 + 0.1]) {
    B("steel", ex, wallTop + 0.55, (cz0 + cz1) / 2, 0.35, 1.1, 13.4, 0x8a7f6d, false);
    B("steel", ex, clerBaseY + 0.35, (cz0 + cz1) / 2, 0.35, 0.8, 8.2, 0x8a7f6d, false);
    B("steel", ex, ridgeY, (cz0 + cz1) / 2, 0.35, 0.5, 4.2, 0x8a7f6d, false);
  }
  for (let i = 0; i < 6; i++) {
    const ax = cx0 + 3 + i * 6;
    world.railBeam(ax, floorY + 0.2, cz0 + 0.3, ax, clerBaseY - 0.2, (cz0 + cz1) / 2 - 3.4, 0.16, "steel", 0x51606a);
    world.railBeam(ax, floorY + 0.2, cz1 - 0.3, ax, clerBaseY - 0.2, (cz0 + cz1) / 2 + 3.4, 0.16, "steel", 0x51606a);
    world.railBeam(ax, clerBaseY - 0.2, (cz0 + cz1) / 2 - 3.4, ax, clerBaseY - 0.2, (cz0 + cz1) / 2 + 3.4, 0.16, "steel", 0x51606a);
  }
  // exterior eave ledge + walkable roof slopes: the back-wall ladders land on
  // the ledge and connect straight onto the south slope (ramp colliders follow
  // the visual strips up to the clerestory caps and ridge)
  B("steel", SX, wallTop + 0.08, cz1 + 0.75, 36, 0.16, 1.3, 0x4c5357);
  {
    const midZ = (cz0 + cz1) / 2;
    world.railRamp(SX - 18, SX + 18, midZ + 3.1, cz1 + 0.55, clerBaseY + 0.12, wallTop + 0.16, "z");
    world.railRamp(SX - 18, SX + 18, cz0 - 0.55, midZ - 3.1, wallTop + 0.16, clerBaseY + 0.12, "z");
    world.railRamp(SX - 18, SX + 18, midZ, midZ + 3.1, ridgeY + 0.3, clerTopY + 0.12, "z");
    world.railRamp(SX - 18, SX + 18, midZ - 3.1, midZ, clerTopY + 0.12, ridgeY + 0.3, "z");
    B("steel", SX, ridgeY + 0.3, midZ, 36, 0.16, 0.8, 0x4c5357);
  }
  // exterior roof ladders (back wall, clear of the eave overhang)
  world.ladders.push({ x: SX - 11, z: cz1 + 0.95, y0: padY, y1: wallTop + 0.16, nx: 0, nz: 1 });
  world.ladders.push({ x: SX + 11, z: cz1 + 0.95, y0: padY, y1: wallTop + 0.16, nx: 0, nz: 1 });
  const ladParts: ReturnType<typeof tbox>[] = [];
  for (const lx of [SX - 11, SX + 11]) {
    ladParts.push(tbox(0.07, wallTop + 0.16 - padY, 0.07, lx - 0.25, (padY + wallTop + 0.16) / 2, cz1 + 1.02, 0, 0, 0x9aa0a6));
    ladParts.push(tbox(0.07, wallTop + 0.16 - padY, 0.07, lx + 0.25, (padY + wallTop + 0.16) / 2, cz1 + 1.02, 0, 0, 0x9aa0a6));
    for (let ry = padY + 0.4; ry < wallTop; ry += 0.42) ladParts.push(tbox(0.55, 0.05, 0.05, lx, ry, cz1 + 1.02, 0, 0, 0x9aa0a6));
  }
  world.group.add(new THREE.Mesh(merge(ladParts), trackMat));
  // station sign + hanging platform signs
  const signMat = textPlate("TRAIN STATION");
  const sign = new THREE.Mesh(new THREE.BoxGeometry(10, 1.5, 0.18), [
    new THREE.MeshLambertMaterial({ color: 0x232a2e }), new THREE.MeshLambertMaterial({ color: 0x232a2e }),
    new THREE.MeshLambertMaterial({ color: 0x232a2e }), new THREE.MeshLambertMaterial({ color: 0x232a2e }),
    signMat, new THREE.MeshLambertMaterial({ color: 0x232a2e }),
  ]);
  sign.position.set(SX, wallTop + 0.15, cz0 - 0.65);
  world.group.add(sign);
  for (const hx of [SX - 16, SX + 16]) {
    const hs = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.55, 0.08), textPlate("TRAIN STATION", "#ffd76a", "#232a2e"));
    hs.position.set(hx, platTop + 3.1, SZ + 4.4);
    world.group.add(hs);
    B("metal", hx - 1.5, platTop + 3.45, SZ + 4.4, 0.08, 0.5, 0.08, 0x33373c, false);
    B("metal", hx + 1.5, platTop + 3.45, SZ + 4.4, 0.08, 0.5, 0.08, 0x33373c, false);
  }
  // lamps along platforms
  const lampParts: ReturnType<typeof tbox>[] = [];
  const lampHeads: ReturnType<typeof tbox>[] = [];
  for (let i = 0; i < 5; i++) {
    const lx = SX - 24 + i * 12;
    for (const lz of [SZ + 4.9, SZ - 4.8]) {
      lampParts.push(cyl(0.05, 0.08, 3.6, 0x33373c, [lx, platTop + 1.8, lz], undefined, 6));
      lampHeads.push(box(0.34, 0.12, 0.2, 0xfff2c8, [lx, platTop + 3.66, lz]));
    }
  }
  world.group.add(new THREE.Mesh(merge(lampParts), trackMat));
  world.group.add(new THREE.Mesh(merge(lampHeads), new THREE.MeshBasicMaterial({ vertexColors: true })));
  // concourse contents: supply crates + loot spots
  world.railCrate(SX - 16.5, SZ + 7, true, floorY, 0.5);
  world.railCrate(SX + 15.5, SZ + 8, false, floorY, 2.4);
  world.railCrate(SX + 3, SZ + 13.2, false, floorY, 1.2);
  world.railLootSpot(SX - 6, floorY + 0.15, cz0 + 2.6);
  world.railLootSpot(SX + 6, floorY + 0.15, cz0 + 2.6);
  world.railFootprint(SX, (cz0 + cz1) / 2, 36, 9.1, 0x9c9484);

  // ---- pedestrian overpass footbridge ----
  const deckY = padY + 5.35;
  const fbX = SX;
  B("steel", fbX, deckY - 0.14, SZ - 2.2, 2.6, 0.28, 25, 0x46525c); // deck z -64.7..-39.7 approx via centre below
  world.colliders.pop(); // replaced by exact deck below (kept simple: rebuild)
  B("steel", fbX, deckY - 0.14, (SZ - 13.5 + SZ + 11) / 2, 2.6, 0.28, (SZ + 11) - (SZ - 13.5), 0x46525c);
  // truss sides
  for (const sx of [-1, 1]) {
    const bx = fbX + sx * 1.35;
    world.railBeam(bx, deckY + 0.1, SZ - 13.5, bx, deckY + 0.1, SZ + 11, 0.18, "steel", 0x51606a);
    world.railBeam(bx, deckY + 1.85, SZ - 13.5, bx, deckY + 1.85, SZ + 11, 0.18, "steel", 0x51606a);
    world.railBeam(bx, deckY + 0.95, SZ - 13.5, bx, deckY + 0.95, SZ + 11, 0.1, "steel", 0x5a6873);
    for (let z = SZ - 13.5; z <= SZ + 11; z += 3.05) {
      world.railBeam(bx, deckY + 0.1, z, bx, deckY + 1.85, z, 0.12, "steel", 0x5a6873);
      world.railBeam(bx, deckY + 0.1, z, bx, deckY + 1.85, Math.min(z + 3.05, SZ + 11), 0.09, "steel", 0x46525c);
    }
  }
  // support towers on the platforms
  for (const tz of [SZ - 5.6, SZ + 5.9]) {
    for (const sx of [-1, 1]) B("steel", fbX + sx * 1.1, (platTop + deckY) / 2, tz, 0.4, deckY - platTop, 0.4, 0x46525c);
    world.railBeam(fbX - 1.1, platTop + 0.3, tz - 1.2, fbX + 1.1, deckY - 0.4, tz + 1.2, 0.1, "steel", 0x51606a);
    world.railBeam(fbX + 1.1, platTop + 0.3, tz - 1.2, fbX - 1.1, deckY - 0.4, tz + 1.2, 0.1, "steel", 0x51606a);
  }
  // stairs both ends
  world.buildStairs(fbX, SZ + 18.5, 2.4, "z", -1, padY + 0.15, deckY, "steel", 0x46525c);
  world.buildStairs(fbX, SZ - 21.5, 2.4, "z", 1, padY + 0.15, deckY, "steel", 0x46525c);
  // forecourt slabs at stair feet
  B("concrete", fbX, padY + 0.06, SZ + 19, 14, 0.12, 9, 0x9a958a);
  B("concrete", fbX, padY + 0.06, SZ - 22, 12, 0.12, 8, 0x9a958a);

  // ---- static cars: station siding (4) ----
  const sidingZ = SZ - 6.8;
  const carAt = (kind: CarKind, cx: number, cz: number, yaw: number) => {
    const f: RailFrame = { x: cx, y: railY, z: cz, yaw, pitch: 0 };
    placeStaticCar(world, kind, f);
    return f;
  };
  carAt("flat", SX - 28, sidingZ, Math.PI / 2);
  carAt("box", SX - 16.5, sidingZ, Math.PI / 2);
  carAt("coach", SX - 5, sidingZ, Math.PI / 2);
  carAt("box", SX + 6.5, sidingZ, Math.PI / 2);
  // contents + roof ladders on the static cars
  const carFloorY = railY + 1.02;
  world.railCrate(SX - 16.5, sidingZ, false, carFloorY, 0.3);
  world.railCrate(SX - 5, sidingZ + 0.4, true, carFloorY, 1.1);
  world.railCrate(SX + 6.5, sidingZ, false, carFloorY, 2.2);
  world.railLootSpot(SX - 28, railY + 1.27, sidingZ);
  const roofY = railY + 3.66;
  for (const [lx, lz, nx, nz] of [
    [SX - 16.5, sidingZ + 1.55, 0, 1], [SX - 5, sidingZ - 1.55, 0, -1], [SX + 6.5, sidingZ + 1.55, 0, 1],
  ] as const) {
    world.ladders.push({ x: lx, z: lz, y0: platTop, y1: roofY, nx, nz });
  }
  // visual ladder rungs on siding cars (south faces toward main platform)
  const rungParts: ReturnType<typeof tbox>[] = [];
  for (const [lx, lz] of [[SX - 16.5, sidingZ + 1.5], [SX + 6.5, sidingZ + 1.5]] as const) {
    rungParts.push(tbox(0.06, roofY - platTop, 0.06, lx - 0.25, (platTop + roofY) / 2, lz, 0, 0, 0x9aa0a6));
    rungParts.push(tbox(0.06, roofY - platTop, 0.06, lx + 0.25, (platTop + roofY) / 2, lz, 0, 0, 0x9aa0a6));
    for (let ry = platTop + 0.35; ry < roofY - 0.2; ry += 0.4) rungParts.push(tbox(0.55, 0.05, 0.05, lx, ry, lz, 0, 0, 0x9aa0a6));
  }
  world.group.add(new THREE.Mesh(merge(rungParts), trackMat));

  // ---- static cars: IRONWORKS siding along the main line (2) ----
  const sIron = path.nearestS(-152, 62);
  const ironFrames: RailFrame[] = [];
  for (let dz = -16; dz <= 16; dz += 2) {
    const f = path.frameAt(sIron + dz, fr);
    ironFrames.push({ ...f });
  }
  // offset the siding 4.6 m right of the main line
  const lp2: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 };
  const ironOffset = ironFrames.map((f) => {
    fromCarLocal(f, 4.6, 0, 0, lp2);
    return { ...f, x: lp2.x, y: lp2.y, z: lp2.z };
  });
  trackVisuals(world, ironOffset, false, 2);
  for (const dz of [-5.9, 5.9]) {
    const f = path.frameAt(sIron + dz, fr);
    fromCarLocal(f, 4.6, 0, 0, lp2);
    const carF: RailFrame = { x: lp2.x, y: lp2.y, z: lp2.z, yaw: f.yaw, pitch: f.pitch };
    placeStaticCar(world, dz < 0 ? "box" : "flat", carF);
    if (dz < 0) {
      fromCarLocal(carF, 0, 0, -3.2, lp2);
      world.railCrate(lp2.x, lp2.z, false, lp2.y + 1.06, f.yaw);
    }
  }

  return path;
}

/** Rail polyline for the baked minimap canvas (call from World.buildMap). */
export function railMapPoints(path: RailPath, step = 3): { x: number; z: number }[] {
  const out: { x: number; z: number }[] = [];
  for (let i = 0; i < path.pts.length; i += step) out.push({ x: path.pts[i].x, z: path.pts[i].z });
  return out;
}

export { wrapAngle };
