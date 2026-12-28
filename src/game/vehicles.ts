import * as THREE from "three";
import { createATV, createSUV } from "./models";
import { clamp, damp, wrapAngle } from "./utils";
import type { World } from "./world";
import { attachModelSwap } from "./modelAssets";
import { collideTrainWalls } from "./train";
import type { Actor } from "./actor";

export type VehicleKind = "atv" | "suv";

/** scratch output for train-hull push-out (zero heap churn in drive updates) */
const _trainPt = { x: 0, y: 0, z: 0 };

/** Thermite burn damage per second — the vehicle-side hook for the Part 2
 *  thermite system: set `vehicle.heatDps = THERMITE_DPS` while a vehicle is
 *  inside a thermite burn zone and the host melts it at this rate. */
export const THERMITE_DPS = 190;
/** Hull fraction at/below which a vehicle is disabled (coasts, then burns). */
export const DISABLED_FRAC = 0.12;
/** Seconds of burning after being crippled before the hull cooks off. */
export const BURN_TIME = 4;

export interface SeatDef {
  /** vehicle-local offset from the vehicle origin (ground level, +Z forward) */
  x: number;
  y: number;
  z: number;
  /** eye height above the seat base point, for the first-person camera */
  eye: number;
  /** door side: +1 = vehicle-left (+X local), -1 = vehicle-right */
  side: number;
  /** yaw offset of the door normal from the chassis heading (side * π/2) */
  arcCenter: number;
  /** half-angle of the firing arc around arcCenter (Infinity = exposed seat) */
  arcHalf: number;
  /** seated legs pose (true) or standing pose on the rack (false) */
  poseDrive: boolean;
}

export const TIRE_HP = 35;
/** wheel order everywhere: 0 FL, 1 FR, 2 RL, 3 RR (matches the ground probes) */
const TIRE_SPEED_FACTOR = [1, 0.82, 0.75, 0.7, 0.68];

export interface VehicleSpec {
  kind: VehicleKind;
  maxSpeed: number;
  reverseMax: number;
  accel: number;
  brake: number;
  turnRate: number;
  grip: number;
  driftGrip: number;
  /** circle radius used for world collision while driving */
  radius: number;
  /** bullet hitbox half-extents (inset from the visual body so leaned-out
   *  heads at ±0.9 m stay targetable while the cabin still eats rounds) */
  hitHalfW: number;
  hitHalfL: number;
  hitH: number;
  /** wheel probe offsets for the 4-corner ground springs */
  trackHalf: number;
  wheelHalf: number;
  wheelR: number;
  hp: number;
  fuelCap: number;
  /** where engine smoke puffs originate, local (z forward of origin) */
  hoodZ: number;
  seats: SeatDef[];
}

const HALF_ARC = 1.85; // ≈106° each way from the door normal

const ATV_SPEC: VehicleSpec = {
  kind: "atv",
  maxSpeed: 16.5,
  reverseMax: 5.5,
  accel: 9.5,
  brake: 15,
  turnRate: 2.35,
  grip: 9.5,
  driftGrip: 3.2,
  radius: 0.95,
  hitHalfW: 0.48,
  hitHalfL: 0.98,
  hitH: 1.05,
  trackHalf: 0.52,
  wheelHalf: 0.72,
  wheelR: 0.34,
  hp: 600,
  fuelCap: 100,
  hoodZ: 0.55,
  seats: [
    { x: 0, y: 0, z: 0.05, eye: 1.5, side: 1, arcCenter: Math.PI / 2, arcHalf: HALF_ARC, poseDrive: true },
    // rear gunner: exposed, stands on the rack, free 360° arc
    { x: 0, y: 0.85, z: -0.82, eye: 1.5, side: 1, arcCenter: 0, arcHalf: Infinity, poseDrive: false },
  ],
};

const SUV_SPEC: VehicleSpec = {
  kind: "suv",
  maxSpeed: 19.5,
  reverseMax: 6.5,
  accel: 8,
  brake: 17,
  turnRate: 1.7,
  grip: 7.5,
  driftGrip: 1.1,
  radius: 1.3,
  hitHalfW: 0.8,
  hitHalfL: 2.05,
  hitH: 1.74,
  trackHalf: 0.82,
  wheelHalf: 1.42,
  wheelR: 0.42,
  hp: 1100,
  fuelCap: 100,
  hoodZ: 1.55,
  seats: [
    { x: 0.48, y: 0, z: 0.8, eye: 1.35, side: 1, arcCenter: Math.PI / 2, arcHalf: HALF_ARC, poseDrive: true },
    { x: -0.48, y: 0, z: 0.8, eye: 1.35, side: -1, arcCenter: -Math.PI / 2, arcHalf: HALF_ARC, poseDrive: true },
    { x: 0.48, y: 0, z: -0.8, eye: 1.35, side: 1, arcCenter: Math.PI / 2, arcHalf: HALF_ARC, poseDrive: true },
    { x: -0.48, y: 0, z: -0.8, eye: 1.35, side: -1, arcCenter: -Math.PI / 2, arcHalf: HALF_ARC, poseDrive: true },
  ],
};

/**
 * One arcade vehicle. The driver (Seat 0 occupant) simulates the physics on
 * their own client and reports through the actor snapshot, exactly like the
 * old buggy; the host mirrors position and owns hull HP / fuel / seat claims.
 */
export class Vehicle {
  readonly kind: VehicleKind;
  readonly spec: VehicleSpec;
  readonly mesh: THREE.Group;
  /** GLB wheel nodes by placeholder tire index (0 FL, 1 FR, 2 RL, 3 RR);
   *  null until/unless the drivable-variant GLB swap lands */
  private glbWheels: (THREE.Object3D | null)[] = [null, null, null, null];
  private glbSteers: THREE.Object3D[] = [];
  private readonly glbWheelBaseY = [0, 0, 0, 0];
  private readonly spinWheels: THREE.Group[];
  private readonly steerWheels: THREE.Group[];
  private readonly squashWheels: THREE.Group[];
  private readonly wheelBaseY: number[] = [];
  /** per-corner tire health (FL/FR/RL/RR); the host owns the verdict */
  readonly tireHp = [TIRE_HP, TIRE_HP, TIRE_HP, TIRE_HP];
  readonly flat = [false, false, false, false];
  /** flat-wheel spark emission accumulator (engine FX cadence) */
  sparkAcc = 0;
  /** fresh side-scrape against a train hull this step (1 = sparks now) */
  scrapeFlash = 0;
  /** engine-side rail-crossing clunk bookkeeping */
  wasBallast = false;
  clunkCd = 0;
  private readonly bars: THREE.Group[];
  /** sync-trail state for mirror-mode wheel estimation (guests) */
  private prevYawS = 0;
  private syncPX = 0;
  private syncPZ = 0;
  private readonly world: World;
  readonly pos = new THREE.Vector3();
  yaw: number;
  velX = 0;
  velZ = 0;
  speed = 0;
  /** lateral-slip amount 0..1 (tire screech + HUD drift cue) */
  driftAmt = 0;
  steerVis = 0;
  /** occupant actor ids per seat (-1 = open); rebuilt from actor claims */
  readonly seats: number[];
  hp: number;
  fuel: number;
  /** external heat source rate (Thermite hook); consumed by the host */
  heatDps = 0;
  exploded = false;
  /** seconds spent below the disabled threshold (host counts up to BURN_TIME) */
  burnT = 0;
  /** team of the last driver — roadkill rules follow it when driverless */
  ownerTeam = -1;
  lastDriver = -1;
  /** previous glued position (host derives velocity for driverless coasting) */
  prevX = 0;
  prevZ = 0;
  /** smoke-emission accumulator (client FX) */
  fxT = 0;
  private pitchS = 0;
  private rollS = 0;

  constructor(scene: THREE.Scene, world: World, kind: VehicleKind, x: number, z: number, yaw: number) {
    this.kind = kind;
    this.spec = kind === "atv" ? ATV_SPEC : SUV_SPEC;
    this.world = world;
    const built = kind === "atv" ? createATV() : createSUV();
    this.mesh = built;
    this.spinWheels = built.userData.spin as THREE.Group[];
    this.steerWheels = built.userData.steer as THREE.Group[];
    this.squashWheels = (built.userData.squash as THREE.Group[] | undefined) ?? [];
    for (const g of this.squashWheels) this.wheelBaseY.push(g.position.y);
    this.bars = (built.userData.bars as THREE.Group[] | undefined) ?? [];
    this.seats = this.spec.seats.map(() => -1);
    this.hp = this.spec.hp;
    this.fuel = this.spec.fuelCap;
    this.yaw = yaw;
    this.pos.set(x, world.getHeight(x, z), z);
    this.prevX = x;
    this.prevZ = z;
    this.prevYawS = yaw;
    this.syncPX = x;
    this.syncPZ = z;
    scene.add(this.mesh);
    // detailed GLB body swap (Settings toggle; placeholder when file absent).
    // The drivable-variant GLB carries real steer pivots + wheel nodes, so
    // they are spun/steered/squashed in sync() like the placeholder rig.
    if (kind === "atv") {
      void attachModelSwap(this.mesh, "atv", { targetLength: 2.3, maxWidth: 1.4, maxHeight: 1.45 }, { hideAll: true })
        .then((wrap) => { if (wrap) this.captureGlbWheels(wrap); });
    }
    this.sync(0.016);
  }

  get maxHp() {
    return this.spec.hp;
  }
  get hpFrac() {
    return this.hp / this.spec.hp;
  }
  get fuelFrac() {
    return this.fuel / this.spec.fuelCap;
  }
  get driverId() {
    return this.seats[0] ?? -1;
  }
  /** The engine answers the starter only with hull and fuel to spare. */
  get driveable() {
    return !this.exploded && this.hpFrac > DISABLED_FRAC && this.fuel > 0;
  }
  get disabled() {
    return !this.exploded && this.hpFrac <= DISABLED_FRAC;
  }

  reset(x: number, z: number, yaw: number) {
    this.pos.set(x, this.world.getHeight(x, z), z);
    this.prevX = x;
    this.prevZ = z;
    this.yaw = yaw;
    this.velX = this.velZ = 0;
    this.speed = 0;
    this.driftAmt = 0;
    this.steerVis = 0;
    this.seats.fill(-1);
    this.hp = this.spec.hp;
    this.fuel = this.spec.fuelCap;
    this.heatDps = 0;
    this.exploded = false;
    this.burnT = 0;
    this.ownerTeam = -1;
    this.lastDriver = -1;
    this.pitchS = 0;
    this.rollS = 0;
    this.prevYawS = yaw;
    this.syncPX = x;
    this.syncPZ = z;
    this.tireHp.fill(TIRE_HP);
    this.flat.fill(false);
    for (let w = 0; w < 4; w++) this.applySquash(w);
    this.charMesh(false);
    this.sync(0.016);
  }

  /** Firing-arc clamp for a door seat: keep aim within ±arcHalf of the door normal. */
  clampAimYaw(seat: number, aimYaw: number) {
    const def = this.spec.seats[seat];
    if (!def || !Number.isFinite(def.arcHalf)) return aimYaw;
    const center = this.yaw + def.arcCenter;
    const d = wrapAngle(aimYaw - center);
    if (Math.abs(d) <= def.arcHalf) return aimYaw;
    return center + Math.sign(d) * def.arcHalf;
  }

  /** World-space door outward normal for a seat (unit, XZ). */
  doorNormal(seat: number, out: THREE.Vector3) {
    const side = this.spec.seats[seat]?.side ?? 1;
    const c = Math.cos(this.yaw);
    const s = Math.sin(this.yaw);
    // local +X maps to (cos yaw, 0, -sin yaw); seats on the -X side flip it
    return out.set(c * side, 0, -s * side);
  }

  /** World position of a seat, optionally shifted out the door by `lean` metres. */
  seatWorld(seat: number, lean: number, out: THREE.Vector3) {
    const def = this.spec.seats[seat];
    const c = Math.cos(this.yaw);
    const s = Math.sin(this.yaw);
    let x = this.pos.x + c * def.x + s * def.z;
    let z = this.pos.z - s * def.x + c * def.z;
    if (lean !== 0) {
      const n = this.doorNormal(seat, out.set(0, 0, 0));
      x += n.x * lean;
      z += n.z * lean;
    }
    return out.set(x, this.pos.y + def.y, z);
  }

  /** Smoke/fire origin at the hood, for damage-state puffs. */
  hoodWorld(out: THREE.Vector3) {
    const s = Math.sin(this.yaw);
    const c = Math.cos(this.yaw);
    return out.set(this.pos.x + s * this.spec.hoodZ, this.pos.y + 0.95, this.pos.z + c * this.spec.hoodZ);
  }

  /**
   * Arcade bicycle-lite step: heading steers, the velocity vector stays in
   * world space, and lateral grip bleeds off the sideways component. The
   * handbrake slashes grip (and adds forward drag) so the back end steps out.
   * Called by the driver client with live input, and by the host with zeroed
   * input to coast a driverless hull to a stop.
   */
  step(rawDt: number, throttle: number, steer: number, handbrake: boolean) {
    const dt = Math.min(rawDt, 0.05); // frame-spike guard
    if (dt <= 0) return;
    const spec = this.spec;
    const flats = this.flatCount;
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    let vf = this.velX * fx + this.velZ * fz;

    if (this.driveable || vf !== 0) {
      const gripSteer = clamp(Math.abs(vf) / 5, 0, 1) * (handbrake ? 1.3 : 1);
      this.yaw = wrapAngle(this.yaw - steer * spec.turnRate * gripSteer * Math.sign(vf || 1) * dt);
      // blown tires drag their side: the nose pulls toward the heavier side
      const leftFlat = (this.flat[0] ? 1 : 0) + (this.flat[2] ? 1 : 0);
      const rightFlat = (this.flat[1] ? 1 : 0) + (this.flat[3] ? 1 : 0);
      if (leftFlat !== rightFlat) {
        this.yaw = wrapAngle(this.yaw + (leftFlat - rightFlat) * 0.09 * clamp(Math.abs(vf) / spec.maxSpeed, 0, 1) * dt);
      }
    }
    this.steerVis = damp(this.steerVis, steer, 10, dt);

    // decompose along the (possibly new) heading
    const nfx = Math.sin(this.yaw);
    const nfz = Math.cos(this.yaw);
    const nrx = Math.cos(this.yaw);
    const nrz = -Math.sin(this.yaw);
    vf = this.velX * nfx + this.velZ * nfz;
    let vl = this.velX * nrx + this.velZ * nrz;

    const thr = this.driveable ? clamp(throttle, -1, 1) : 0;
    if (thr > 0.02) {
      vf = Math.min(spec.maxSpeed * TIRE_SPEED_FACTOR[flats], vf + spec.accel * thr * dt);
    } else if (thr < -0.02) {
      vf = vf > 0.4 ? Math.max(0, vf - spec.brake * -thr * dt) : Math.max(-spec.reverseMax, vf + spec.accel * 0.7 * thr * dt);
    }
    // drag: gentle at throttle, firm when coasting; handbrake scrubs speed off
    vf *= Math.exp(-(Math.abs(thr) > 0.02 ? 0.1 : 0.65) * dt);
    if (handbrake) vf *= Math.exp(-0.9 * dt);
    // lateral grip (the drift knob); flats loosen it further — fishtail city
    const gripMul = Math.max(0.35, 1 - 0.18 * flats);
    vl *= Math.exp(-(handbrake ? spec.driftGrip : spec.grip) * gripMul * dt);
    this.driftAmt = handbrake && this.speed > 3 ? clamp(Math.abs(vl) / 5, 0, 1) : 0;
    this.velX = nfx * vf + nrx * vl;
    this.velZ = nfz * vf + nrz * vl;

    const dx = this.velX * dt;
    const dz = this.velZ * dt;
    const px = this.pos.x;
    const pz = this.pos.z;
    this.world.moveCircle(this.pos, dx, dz, spec.radius, 1.7);
    // moving-train hulls are solid for vehicles too — never drive through cars
    if (this.world.trainSimRef && collideTrainWalls(this.world.trainSimRef, this.pos.x, this.pos.y, this.pos.z, spec.radius, 1.9, _trainPt)) {
      this.pos.x = _trainPt.x;
      this.pos.z = _trainPt.z;
      this.scrapeFlash = 1; // engine throws steel sparks + a soft clunk
    }
    const moved = Math.hypot(this.pos.x - px, this.pos.z - pz);
    const want = Math.hypot(dx, dz);
    if (want > 0.002 && moved < want * 0.55) {
      // wall thump: shed most of the pace instead of grinding along it
      this.velX *= 0.25;
      this.velZ *= 0.25;
    }
    this.speed = Math.hypot(this.velX, this.velZ);
  }

  /** Host fuel burn — one deterministic formula so the driver's mirror matches. */
  drainFuel(dt: number) {
    if (this.exploded || dt <= 0) return;
    const occupied = this.seats.some((s) => s >= 0);
    if (!occupied && this.speed < 0.5) return;
    const speedFrac = clamp(this.speed / this.spec.maxSpeed, 0, 1);
    this.fuel = Math.max(0, this.fuel - (0.12 + 0.38 * speedFrac) * dt);
  }

  get flatCount() {
    return (this.flat[0] ? 1 : 0) + (this.flat[1] ? 1 : 0) + (this.flat[2] ? 1 : 0) + (this.flat[3] ? 1 : 0);
  }

  /** Host-side tire damage. Returns true only on the transition to flat. */
  damageTire(w: number, dmg: number) {
    if (w < 0 || w > 3 || this.flat[w] || dmg <= 0) return false;
    this.tireHp[w] = Math.max(0, this.tireHp[w] - dmg);
    if (this.tireHp[w] > 0) return false;
    this.flat[w] = true;
    this.applySquash(w);
    return true;
  }

  /** Visual-only pop (host tirePop event replica): squash, zero the tire. */
  popTire(w: number) {
    if (w < 0 || w > 3 || this.flat[w]) return;
    this.flat[w] = true;
    this.tireHp[w] = 0;
    this.applySquash(w);
  }

  /** Host snapshot replica: tire health + flat bitmask (s.v indices 8–12). */
  setTireSync(hps: ArrayLike<number>, mask: number) {
    for (let w = 0; w < 4; w++) {
      this.tireHp[w] = hps[w] ?? TIRE_HP;
      this.flat[w] = (mask & (1 << w)) !== 0;
      this.applySquash(w);
    }
  }

  /** Bind the GLB swap's named wheel/steer nodes (pivot centres verified
   *  against the placeholder track/wheelbase in public/models/README.md). */
  private captureGlbWheels(wrap: THREE.Object3D) {
    const idx: Record<string, number> = { FrontLeftWheel: 0, FrontRightWheel: 1, RearLeftWheel: 2, RearRightWheel: 3 };
    wrap.traverse((o) => {
      if (o.name in idx) {
        this.glbWheels[idx[o.name]] = o;
        this.glbWheelBaseY[idx[o.name]] = o.position.y;
      } else if (o.name.includes("Steer")) {
        this.glbSteers.push(o);
      }
    });
    for (let w = 0; w < 4; w++) this.applySquash(w);
  }

  private applySquash(w: number) {
    const g = this.squashWheels[w];
    if (!g) return;
    const flat = this.flat[w];
    g.scale.y = flat ? 0.52 : 1;
    g.position.y = (this.wheelBaseY[w] ?? g.position.y) - (flat ? this.spec.wheelR * 0.42 : 0);
    const gw = this.glbWheels[w];
    if (gw) {
      gw.scale.y = flat ? 0.52 : 1;
      gw.position.y = (this.glbWheelBaseY[w] ?? gw.position.y) - (flat ? this.spec.wheelR * 0.42 : 0);
    }
  }

  /** World position of wheel w's hub (0 FL, 1 FR, 2 RL, 3 RR) — FX anchor. */
  tireWorld(w: number, out: THREE.Vector3) {
    const spec = this.spec;
    const lx = w === 0 || w === 2 ? spec.trackHalf : -spec.trackHalf;
    const lz = w < 2 ? spec.wheelHalf : -spec.wheelHalf;
    const c = Math.cos(this.yaw);
    const s = Math.sin(this.yaw);
    return out.set(this.pos.x + c * lx + s * lz, this.pos.y + spec.wheelR, this.pos.z - s * lx + c * lz);
  }

  /** Ray vs the four wheel bounding spheres (vehicle-local, mirrors raycast). */
  raycastTire(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number) {
    const spec = this.spec;
    const dx = origin.x - this.pos.x;
    const dy = origin.y - this.pos.y;
    const dz = origin.z - this.pos.z;
    const c = Math.cos(this.yaw);
    const s = Math.sin(this.yaw);
    const lox = dx * c - dz * s;
    const loy = dy;
    const loz = dx * s + dz * c;
    const ldx = dir.x * c - dir.z * s;
    const ldy = dir.y;
    const ldz = dir.x * s + dir.z * c;
    const r = spec.wheelR * 1.18;
    const a = ldx * ldx + ldy * ldy + ldz * ldz;
    if (a < 1e-9) return null;
    let bestW = -1;
    let bestT = maxDist;
    for (let w = 0; w < 4; w++) {
      const cx = w === 0 || w === 2 ? spec.trackHalf : -spec.trackHalf;
      const cz = w < 2 ? spec.wheelHalf : -spec.wheelHalf;
      const cy = spec.wheelR - (this.flat[w] ? spec.wheelR * 0.42 : 0);
      const ox = lox - cx;
      const oy = loy - cy;
      const oz = loz - cz;
      const b = ox * ldx + oy * ldy + oz * ldz;
      const cc = ox * ox + oy * oy + oz * oz - r * r;
      const disc = b * b - a * cc;
      if (disc < 0) continue;
      const t = (-b - Math.sqrt(disc)) / a;
      if (t < 0 || t >= bestT) continue;
      bestT = t;
      bestW = w;
    }
    if (bestW < 0) return null;
    return { w: bestW, t: bestT, point: origin.clone().addScaledVector(dir, bestT) };
  }

  /** Apply hull damage. Returns true only on the transition to exploded. */
  applyDamage(dmg: number) {
    if (this.exploded || dmg <= 0) return false;
    this.hp = Math.max(0, this.hp - dmg);
    if (this.hp <= 0) {
      this.explodeVisual();
      return true;
    }
    return false;
  }

  /** Char the mesh into a permanent wreck (idempotent). */
  explodeVisual() {
    if (this.exploded) return;
    this.exploded = true;
    this.hp = 0;
    this.charMesh(true);
  }

  private charMesh(charred: boolean) {
    const col = charred ? 0x17130f : 0xffffff;
    this.mesh.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        const m = o.material as THREE.Material & { color?: THREE.Color };
        m.color?.setHex(col);
      }
    });
  }

  /** Ray vs the vehicle's yaw-aligned hitbox. Returns travel t or null. */
  raycast(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number) {
    const spec = this.spec;
    const dx = origin.x - this.pos.x;
    const dy = origin.y - this.pos.y;
    const dz = origin.z - this.pos.z;
    const c = Math.cos(this.yaw);
    const s = Math.sin(this.yaw);
    // origin + dir into vehicle-local space (inverse yaw rotation)
    const lo: [number, number, number] = [dx * c - dz * s, dy, dx * s + dz * c];
    const ld: [number, number, number] = [dir.x * c - dir.z * s, dir.y, dir.x * s + dir.z * c];
    const half = [spec.hitHalfW, spec.hitH / 2, spec.hitHalfL];
    const centerY = spec.hitH / 2;
    let tmin = 0;
    let tmax = maxDist;
    for (let i = 0; i < 3; i++) {
      const loI = lo[i];
      const ldI = ld[i];
      const bmin = i === 1 ? 0 : -half[i];
      const bmax = i === 1 ? spec.hitH : half[i];
      void centerY;
      if (Math.abs(ldI) < 1e-8) {
        if (loI < bmin || loI > bmax) return null;
      } else {
        let t1 = (bmin - loI) / ldI;
        let t2 = (bmax - loI) / ldI;
        if (t1 > t2) {
          const tmp = t1;
          t1 = t2;
          t2 = tmp;
        }
        tmin = Math.max(tmin, t1);
        tmax = Math.min(tmax, t2);
        if (tmin > tmax) return null;
      }
    }
    if (tmax < 0) return null;
    const t = Math.max(tmin, 0);
    return { t, point: origin.clone().addScaledVector(dir, t) };
  }

  /**
   * 4-corner spring ground probes: sample support height at each wheel,
   * derive target pitch/roll, and spring the hull so no corner sinks.
   * Runs every frame for every vehicle (parked ones settle too).
   */
  sync(dt: number) {
    const spec = this.spec;
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const rx = Math.cos(this.yaw);
    const rz = -Math.sin(this.yaw);
    const probe = (lx: number, lz: number) => {
      const wx = this.pos.x + rx * lx + fx * lz;
      const wz = this.pos.z + rz * lx + fz * lz;
      // ballast running surface: wheels ride the gravel bed clean over the
      // rails (ties/rails are decorative height only, never chassis blockers)
      return Math.max(this.world.supportHeight(wx, wz, this.pos.y + 2), this.world.railBallastHeight(wx, wz));
    };
    const hw = spec.trackHalf;
    const hl = spec.wheelHalf;
    // a flat corner sags ~0.14 m: the pitch/roll springs tilt the hull
    // toward the blown wheel(s) with no extra rigging
    const sag = 0.14;
    const gFL = probe(hw, hl) - (this.flat[0] ? sag : 0);
    const gFR = probe(-hw, hl) - (this.flat[1] ? sag : 0);
    const gRL = probe(hw, -hl) - (this.flat[2] ? sag : 0);
    const gRR = probe(-hw, -hl) - (this.flat[3] ? sag : 0);
    const targetPitch = Math.atan2((gRL + gRR) / 2 - (gFL + gFR) / 2, 2 * hl);
    const targetRoll = Math.atan2((gFL + gRL) / 2 - (gFR + gRR) / 2, 2 * hw);
    const k = 1 - Math.exp(-10 * Math.max(dt, 0.001));
    this.pitchS += (targetPitch - this.pitchS) * k;
    this.rollS += (targetRoll - this.rollS) * k;
    const sp = Math.sin(this.pitchS);
    const sr = Math.sin(this.rollS);
    const cornerY = (lx: number, lz: number) => -sp * lz + sr * lx;
    const targetY = Math.max(
      gFL - cornerY(hw, hl),
      gFR - cornerY(-hw, hl),
      gRL - cornerY(hw, -hl),
      gRR - cornerY(-hw, -hl),
    );
    this.pos.y += (targetY - this.pos.y) * k;

    this.mesh.position.copy(this.pos);
    this.mesh.rotation.set(this.pitchS, this.yaw, this.rollS);
    if (dt > 0 && !this.exploded) {
      let vf = this.velX * fx + this.velZ * fz;
      const mirrored = Math.abs(this.velX) + Math.abs(this.velZ) < 0.05 && this.speed > 0.5;
      if (mirrored) {
        // guest mirror: recover ground speed + steering from the synced
        // transform trail so wheels roll and turn for distant viewers too
        vf = ((this.pos.x - this.syncPX) * fx + (this.pos.z - this.syncPZ) * fz) / dt;
        const yawRate = wrapAngle(this.yaw - this.prevYawS) / dt;
        const grip = clamp(Math.abs(vf) / 5, 0.2, 1);
        const target = clamp((-yawRate * Math.sign(vf || 1)) / (spec.turnRate * grip), -1, 1);
        this.steerVis = damp(this.steerVis, target, 8, dt);
      }
      this.prevYawS = this.yaw;
      this.syncPX = this.pos.x;
      this.syncPZ = this.pos.z;
      const spin = (vf / spec.wheelR) * dt;
      for (const w of this.spinWheels) w.rotation.x += spin;
      for (const w of this.steerWheels) w.rotation.y = -this.steerVis * 0.42;
      // GLB swap mirrors the same spin/steer on its real wheel nodes
      for (const w of this.glbWheels) if (w) w.rotation.x += spin;
      for (const s of this.glbSteers) s.rotation.y = -this.steerVis * 0.42;
      for (const b of this.bars) b.rotation.y = -this.steerVis * 0.5;
    }
  }
}

export class ATV extends Vehicle {
  constructor(scene: THREE.Scene, world: World, x: number, z: number, yaw: number) {
    super(scene, world, "atv", x, z, yaw);
  }
}

export class SUV extends Vehicle {
  constructor(scene: THREE.Scene, world: World, x: number, z: number, yaw: number) {
    super(scene, world, "suv", x, z, yaw);
  }
}

export function spawnVehicle(scene: THREE.Scene, world: World, kind: VehicleKind, x: number, z: number, yaw: number) {
  return kind === "atv" ? new ATV(scene, world, x, z, yaw) : new SUV(scene, world, x, z, yaw);
}

/** Four vehicles on the named roads: one at each landmark POI, verified
 *  clear of colliders with a straight driving run ahead. */
export const VEHICLE_SPOTS: { kind: VehicleKind; x: number; z: number; yaw: number }[] = [
  { kind: "suv", x: 0, z: 30, yaw: 0 }, // Crossroads north road
  { kind: "atv", x: 34, z: 228, yaw: 1.57 }, // Fuel Stop east road
  { kind: "suv", x: -176, z: 78, yaw: 1.57 }, // Ironworks east road
  { kind: "atv", x: -156, z: 146, yaw: 2.36 }, // Old Farm southeast road
];

/** The actor currently claiming a seat of a vehicle, or null. */
export function seatOccupant(actors: Actor[], vehIdx: number, seat: number): Actor | null {
  for (const a of actors) {
    if (a.veh === vehIdx && a.seat === seat) return a;
  }
  return null;
}

/** Nearest vehicle hitbox crossed by a ray (optionally ignoring one vehicle). */
/** Nearest tire crossed by a ray (optionally ignoring one vehicle). */
export function raycastTires(vehicles: Vehicle[], origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number, ignoreIdx = -1) {
  let best: { i: number; w: number; t: number; point: THREE.Vector3 } | null = null;
  for (let i = 0; i < vehicles.length; i++) {
    if (i === ignoreIdx) continue;
    const hit = vehicles[i].raycastTire(origin, dir, maxDist);
    if (hit && (!best || hit.t < best.t)) best = { i, w: hit.w, t: hit.t, point: hit.point };
  }
  return best;
}

export function raycastVehicles(vehicles: Vehicle[], origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number, ignoreIdx = -1) {
  let best: { i: number; t: number; point: THREE.Vector3 } | null = null;
  for (let i = 0; i < vehicles.length; i++) {
    if (i === ignoreIdx) continue;
    const hit = vehicles[i].raycast(origin, dir, maxDist);
    if (hit && (!best || hit.t < best.t)) best = { i, t: hit.t, point: hit.point };
  }
  return best;
}
