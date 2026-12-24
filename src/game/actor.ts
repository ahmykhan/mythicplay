import * as THREE from "three";
import type { WeaponId } from "./config";
import { WEAPON_ORDER } from "./config";
import { BOT_VARIANTS } from "./cosmetics";
import { createParachute, type SoldierKind } from "./models";
import { Soldier } from "./soldier";
import type { ActorSeed } from "./types";
import type { StreakId } from "./killstreaks";
import { clamp, damp, lerp } from "./utils";
import { PLAY_RADIUS, WATER_Y, type World } from "./world";

/** ~15% of bots run the PHANTOM signature (scanner/UAV invisible), deterministic by id */
export const botIsPhantom = (id: number) => (((id + 1) * 2654435761) >>> 0) % 100 < 15;

export const GROUND = 0;
export const PLANE = 1;
export const FALL = 2;
export const CHUTE = 3;
export const ZIP = 4;
export const CHUTE_HEIGHT = 40;

export const eyeHeight = (stance: number) => (stance <= 1 ? lerp(1.66, 1.2, stance) : lerp(1.2, 0.5, stance - 1));
export const bodyHeight = (stance: number) => (stance >= 1.5 ? 0.7 : stance >= 0.5 ? 1.3 : 1.85);

/** [height, forward offset, radius, lean factor] — the first sphere is the head */
const SHAPES: [number, number, number, number][][] = [
  [[1.73, 0, 0.18, 1], [1.38, 0, 0.32, 0.7], [1.04, 0, 0.28, 0.3], [0.66, 0, 0.25, 0], [0.27, 0, 0.23, 0]],
  [[1.28, 0.12, 0.18, 1], [0.98, 0.04, 0.32, 0.7], [0.68, -0.02, 0.29, 0.3], [0.42, 0.12, 0.26, 0], [0.18, 0, 0.23, 0]],
  [[0.45, 0.78, 0.18, 0], [0.3, 0.4, 0.29, 0], [0.24, 0, 0.26, 0], [0.18, -0.45, 0.22, 0], [0.15, -0.9, 0.2, 0]],
];

function raySphere(o: THREE.Vector3, d: THREE.Vector3, c: THREE.Vector3, r: number) {
  const ox = o.x - c.x;
  const oy = o.y - c.y;
  const oz = o.z - c.z;
  const b = ox * d.x + oy * d.y + oz * d.z;
  const q = ox * ox + oy * oy + oz * oz - r * r;
  const disc = b * b - q;
  if (disc < 0) return -1;
  const t = -b - Math.sqrt(disc);
  return t >= 0 ? t : q < 0 ? 0 : -1;
}

const tmp = new THREE.Vector3();

/** Shared dive-trail cone: apex at the actor, widening/fading up the slipstream. */
const TRAIL_GEO = (() => {
  const g = new THREE.CylinderGeometry(0.5, 0.06, 9, 6, 1, true);
  g.translate(0, 4.5, 0);
  return g;
})();

export type LifeState = "alive" | "downed" | "eliminated";

/** Any combatant on the island: you, another human, or a bot. */
export class Actor {
  readonly id: number;
  readonly name: string;
  team: number;
  /** BR faction id — accessor alias of `team` so both names always agree */
  get teamId() { return this.team; }
  set teamId(v: number) { this.team = v; }
  readonly kind: SoldierKind;
  readonly bot: boolean;
  readonly soldier: Soldier;
  readonly chute: THREE.Group;
  /** set by the local camera when pull-in would bury the view in soldier/canopy */
  chuteHide = false;
  /** faint wind-dive trail rendered while freefalling */
  readonly trail: THREE.Mesh;
  readonly pos = new THREE.Vector3();
  yaw = 0;
  pitch = 0;
  /** target stance 0/1/2 and its smoothed value */
  stance = 0;
  stanceT = 0;
  lean = 0;
  leanT = 0;
  air = PLANE;
  /** zipline/ascender/balloon ride (air === ZIP): anchor id into world.zips, 0..1 progress, travel dir (+1/-1) */
  zipId = -1;
  zipT = 0;
  zipDir = 0;
  zipActive = false;
  speed = 0;
  mx = 0;
  mz = 1;
  weapon: WeaponId;
  aiming = false;
  suppressed = false;
  /** bot perception: flashbang blind-until match time (0 = unaffected) */
  blindedUntil = 0;
  /** concussion slow + sens damp (bot/match clock on host, client clock on guests) */
  stunUntil = 0;
  /** tear-gas exposure (match clock on host, client clock on guests) */
  gasUntil = 0;
  /** Pulse Scan reveal expiry (render clock of the viewing client) */
  revealedUntil = 0;
  /** world-space push direction of the killing blow (corpse collapse axis) */
  deathDirX = 0;
  deathDirZ = 1;
  /** animation-only state flags written by the owning brain (bot/local) each frame */
  poseSlide = false;
  poseTac = false;
  posePlating = false;
  plateProg = -1;
  reload = -1;
  veh = -1;
  /** seat index inside `veh` (-1 = on foot); Seat 0 is the driver */
  seat = -1;
  /** render the seated "drive" leg pose (false = standing pose, e.g. ATV rack) */
  poseDrive = true;
  hp = 100;
  armor = 0;
  helmet = false;
  /** gas-mask filter seconds remaining (0 = no mask); host decrements it in the zone */
  gasMask = 0;
  alive = true;
  /** still riding the transport (air === PLANE): damage + targeting gates read this */
  invulnerable = false;
  /** muzzle activity within the last 0.2 s (synced explicitly in snapshots) */
  isFiring = false;
  /** team modes: knocked down but still in the fight */
  downed = false;
  downedOnce = false;
  /** multi-team BR state (defaults keep legacy modes behaving as before) */
  lifeState: LifeState = "alive";
  hasSelfRevive = false;
  bleedoutTimer = 0;
  wantDrop = 0;
  bleed = 0;
  /** bleed-out clock total the current bleed counts down from (18 s kit / 45 s team / 5 s bot) */
  bleedMax = 18;
  /** synced display state: 100..0 downed HP and 0..1 revive-channel progress */
  downedHp = 0;
  reviveProg = 0;
  revive = 0;
  kills = 0;
  /** ground-cash wallet (host-owned; mirrored to guests in the snapshot) */
  cash = 0;
  /** Precision Jet Strike equipped (bought, not yet called) + airspace cooldown stamp */
  strikeHeld = false;
  /** slot-5 killstreak held (jet/mortar/loadout/drone) - exactly one at a time */
  streak: StreakId | null = null;
  strikeReadyAt = 0;
  /** Active retail counter-drone (id 0 = none): orbit centre + launch time */
  droneId = 0;
  droneCx = 0;
  droneCy = 0;
  droneCz = 0;
  droneAt = 0;
  /** 1v1 Detention Arena second chance already spent */
  arenaUsed = false;
  /** 3-slot perk ids ("" = none; host mirrors these into damage/loot logic) */
  perk1 = "";
  perk2 = "";
  perk3 = "";
  /** PHANTOM signature: hidden from Bio-Scanners and recon minimaps while moving */
  phantom = false;
  /** starting Field Upgrade kind ("silent" | "pod" | "crate", "" = none for bots) */
  fieldKind = "";
  /** Silent Step seconds remaining (host-decremented; bots stop hearing this actor) */
  silentT = 0;
  /** Field Upgrade recharge seconds remaining (host-owned) */
  fieldCdT = 0;
  /** hidden reserve bot held back for Detention Arena duels */
  arenaReserve = false;
  /** Counter-UAV seconds remaining (mirror field — the owner decrements it) */
  counterT = 0;
  lastShot = -99;
  lastHurt = -99;
  landedAt = 1e9;
  /** true while falling from a plane exit (auto-chute + fall-damage exempt) */
  skyFall = false;
  deadFor = 0;
  private shownWeapon: WeaponId;

  constructor(seed: ActorSeed, weapon: WeaponId) {
    this.id = seed.id;
    this.name = seed.name;
    this.team = seed.team;
    this.kind = seed.kind;
    this.bot = seed.bot;
    this.weapon = this.shownWeapon = weapon;
    if (seed.bot && !seed.perks?.length) {
      // bots roll a full perk package; ~15% carry the PHANTOM signature
      const h = ((seed.id + 1) * 2654435761) >>> 0;
      this.perk1 = (["marathon", "scavenger", "flak"] as const)[h % 3];
      this.perk2 = (["tempered", "rapidmend", "restock"] as const)[(h >> 2) % 3];
      this.perk3 = botIsPhantom(seed.id) ? "phantom" : (["phantom", "sixthsense", "amped"] as const)[(h >> 4) % 3];
    } else {
      this.perk1 = seed.perks?.[0] ?? "";
      this.perk2 = seed.perks?.[1] ?? "";
      this.perk3 = seed.perks?.[2] ?? "";
    }
    this.phantom = this.perk3 === "phantom";
    this.fieldKind = seed.field ?? "";
    if (seed.bot && seed.kind !== "player") {
      // bots get a random appearance variant for their kind
      const variants = BOT_VARIANTS[seed.kind];
      const vi = Math.floor(Math.random() * variants.length);
      const v = variants[vi];
      this.soldier = new Soldier(seed.kind, weapon, { palette: v.palette, key: `bot-${seed.kind}-${vi}`, head: v.head, ghillie: v.ghillie });
    } else {
      this.soldier = new Soldier(seed.kind, weapon);
    }
    this.chute = seed.bot ? createParachute(0x8a3a2a, 0x3a3f46) : createParachute();
    this.chute.visible = false;
    this.trail = new THREE.Mesh(TRAIL_GEO, new THREE.MeshBasicMaterial({
      color: seed.bot ? 0xff9a66 : 0x86d8ff, transparent: true, opacity: 0.2,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    }));
    this.trail.visible = false;
  }

  /** Position of hit sphere `i` (0 = head), following stance and lean. */
  point(i: number, out: THREE.Vector3) {
    const s = Math.min(2, Math.max(0, this.stanceT));
    const a = SHAPES[s < 1 ? 0 : 1][i];
    const b = SHAPES[s < 1 ? 1 : 2][i];
    const k = s < 1 ? s : s - 1;
    const scale = this.kind === "heavy" ? 1.1 : 1;
    const f = lerp(a[1], b[1], k) * scale;
    const side = this.leanT * 0.42 * lerp(a[3], b[3], k);
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    return out.set(this.pos.x + sin * f - cos * side, this.pos.y + lerp(a[0], b[0], k) * scale, this.pos.z + cos * f + sin * side);
  }

  intersect(origin: THREE.Vector3, dir: THREE.Vector3, maxT: number, grow: number) {
    if (!this.alive || this.air === PLANE) return null;
    let headT = Infinity;
    let bodyT = Infinity;
    let bodyLimb = false;
    for (let i = 0; i < 5; i++) {
      const r = SHAPES[Math.round(Math.min(2, this.stanceT))][i][2] * (this.kind === "heavy" ? 1.1 : 1);
      const t = raySphere(origin, dir, this.point(i, tmp), r + grow * (i === 0 ? 0.4 : 1));
      if (t < 0 || t >= maxT) continue;
      if (i === 0) headT = t;
      else if (t < bodyT) {
        bodyT = t;
        bodyLimb = i >= 3;
      }
    }
    if (headT !== Infinity && headT < bodyT + 0.3) return { t: headT, head: true, limb: false };
    return bodyT !== Infinity ? { t: bodyT, head: false, limb: bodyLimb } : null;
  }

  animate(dt: number, time: number, camera: THREE.Vector3) {
    // infil safety derives from air state every frame: touchdown (incl.
    // quick-drop ground spawns) can never leave a fighter stuck invulnerable
    this.invulnerable = this.air === PLANE;
    this.isFiring = time - this.lastShot < 0.2;
    this.stanceT = damp(this.stanceT, this.stance, 9, dt);
    this.leanT = damp(this.leanT, this.lean, 12, dt);
    const s = this.soldier;
    const root = s.root;
    if (this.shownWeapon !== this.weapon) {
      this.shownWeapon = this.weapon;
      s.setWeapon(this.weapon);
    }
    this.trail.visible = this.alive && (this.air === FALL || this.air === ZIP);
    if (this.trail.visible) {
      this.trail.position.set(this.pos.x, this.pos.y + 0.5, this.pos.z);
      this.trail.rotation.set(0, this.yaw, 0);
    }
    this.chute.visible = this.alive && this.air === CHUTE && !this.chuteHide;
    if (this.chute.visible) {
      this.chute.position.copy(this.pos);
      this.chute.rotation.set(0, this.yaw, Math.sin(time * 1.7 + this.id) * 0.06);
    }
    if (!this.alive) {
      this.deadFor += dt;
      const t = Math.min(1, this.deadFor / 0.45);
      s.die(t, this.stanceT, this.deathDirX, this.deathDirZ, this.yaw);
      const fade = clamp((this.deadFor - 4) / 0.7, 0, 1);
      if (fade > 0) s.setFade(1 - fade);
      root.position.set(this.pos.x, this.pos.y + t * 0.22, this.pos.z);
      root.visible = fade < 1;
      return;
    }
    s.setFade(1);
    root.visible = this.air !== PLANE;
    root.position.copy(this.pos);
    const driving = this.veh >= 0;
    if (driving) root.position.y -= 0.02;
    const near = root.position.distanceToSquared(camera);
    s.setShadows(near < 38 * 38);
    s.animate(dt, {
      speed: driving ? 0 : this.speed,
      mx: this.mx,
      mz: this.mz,
      stance: this.stanceT,
      lean: this.leanT,
      pitch: this.pitch,
      air: driving && this.poseDrive ? "drive" : driving ? "ground" : this.air === ZIP ? "zip" : this.air === FALL ? "fall" : this.air === CHUTE ? "chute" : "ground",
      aiming: this.aiming,
      reload: this.reload,
      sprint: this.speed > 6 && !this.aiming && this.air === GROUND && !driving,
      slide: this.poseSlide,
      tac: this.poseTac,
      plating: this.posePlating,
      downed: this.downed,
    });
    root.rotation.y = this.yaw;
  }

  /** Flat array for network snapshots. */
  pack(time: number): number[] {
    const r = (v: number) => Math.round(v * 100) / 100;
    return [
      r(this.pos.x), r(this.pos.y), r(this.pos.z), r(this.yaw), r(this.pitch), this.stance, this.lean, this.air, r(this.speed),
      r(this.mx), r(this.mz), WEAPON_ORDER.indexOf(this.weapon), this.aiming ? 1 : 0, r(this.reload), this.veh,
      Math.ceil(this.hp), Math.ceil(this.armor), this.helmet ? 1 : 0, this.alive ? 1 : 0, this.kills, r(Math.min(9, time - this.lastShot)),
      this.downed ? 1 : 0, Math.round(this.gasMask * 10) / 10,
      this.veh >= 0 ? this.seat : -1,
      Math.round(this.cash), Math.round(this.counterT), this.suppressed ? 1 : 0,
      this.phantom ? 1 : 0,
      this.air === PLANE ? 1 : 0,
      time - this.lastShot < 0.2 ? 1 : 0,
      this.downed ? Math.round(clamp(this.bleed / Math.max(1, this.bleedMax), 0, 1) * 100) : 0,
      this.downed ? Math.round(clamp(this.reviveProg, 0, 1) * 100) / 100 : 0,
      this.zipActive ? 1 : 0, this.zipId, r(this.zipT), this.zipDir,
      this.poseSlide ? 1 : 0, this.posePlating ? 1 : 0, this.poseTac ? 1 : 0, r(this.plateProg),
    ];
  }

  /** Apply the movement part of a snapshot (health is handled separately). */
  unpackMotion(d: number[]) {
    this.pos.set(d[0], d[1], d[2]);
    this.yaw = d[3];
    this.pitch = d[4];
    this.stance = d[5];
    this.lean = d[6];
    this.air = d[7];
    this.speed = d[8];
    this.mx = d[9];
    this.mz = d[10];
    this.weapon = WEAPON_ORDER[d[11]] ?? "rifle";
    this.aiming = d[12] === 1;
    this.suppressed = d[26] === 1;
    this.phantom = d[27] === 1;
    this.invulnerable = d[28] === 1;
    this.isFiring = d[29] === 1;
    this.downedHp = d[30] ?? 0;
    this.reviveProg = d[31] ?? 0;
    this.zipActive = d[32] === 1;
    this.zipId = d[33] ?? -1;
    this.zipT = d[34] ?? 0;
    this.zipDir = d[35] ?? 0;
    this.poseSlide = d[36] === 1;
    this.posePlating = d[37] === 1;
    this.poseTac = d[38] === 1;
    this.plateProg = d[39] ?? this.plateProg;
    this.reload = d[13];
    this.veh = d[14];
    this.seat = d[23] ?? -1;
    if (this.veh < 0) this.seat = -1;
    this.downed = d[21] === 1;
    this.gasMask = d[22] ?? 0;
    this.lifeState = this.downed ? "downed" : this.alive ? "alive" : "eliminated";
    this.cash = d[24] ?? this.cash;
    this.counterT = d[25] ?? 0;
  }
}

/**
 * Shared skydive physics for humans and bots. `dx/dz` is the steering direction,
 * `dive` 0..1 trades glide for speed. Returns true on touchdown.
 */
export interface DescendOpts {
  /** height above the surface below at which the canopy auto-deploys (default CHUTE_HEIGHT) */
  autoHeight?: number;
  /** momentum velocity (m/s, mutated): eases toward the steering target instead of snapping */
  vel?: { x: number; z: number };
}

/**
 * One physics substep of `descend`. `dive` 0..1 trades glide for sink:
 * freefall glides at ~21 m/s sinking 14 m/s, full dive sinks ~38 m/s with
 * little forward drive; under canopy it's a gentle 13 m/s glide at −6.2 m/s.
 */
function descendStep(a: Actor, world: World, dt: number, dx: number, dz: number, dive: number, noAutoChute: boolean, opts?: DescendOpts) {
  const falling = a.air === FALL;
  const speed = falling ? 21 - dive * 13 : 13;
  const dl = Math.hypot(dx, dz);
  const ux = dl > 0.001 ? dx / dl : 0;
  const uz = dl > 0.001 ? dz / dl : 0;
  if (opts?.vel) {
    // momentum: the ejection carries the plane's speed, then eases into the steering target
    const rate = falling ? 2.2 : 3.5;
    const k = 1 - Math.exp(-rate * dt);
    opts.vel.x += (ux * speed - opts.vel.x) * k;
    opts.vel.z += (uz * speed - opts.vel.z) * k;
    a.pos.x += opts.vel.x * dt;
    a.pos.z += opts.vel.z * dt;
  } else {
    a.pos.x += ux * speed * dt;
    a.pos.z += uz * speed * dt;
  }
  const r = Math.hypot(a.pos.x, a.pos.z);
  const limit = PLAY_RADIUS - 6;
  if (r > limit) {
    // drift back toward the island rather than snapping
    const k = Math.max(limit, r - 30 * dt) / r;
    a.pos.x *= k;
    a.pos.z *= k;
  }
  a.pos.y -= (falling ? 14 + dive * 24 : 6.2) * dt;
  const ground = Math.max(world.supportHeight(a.pos.x, a.pos.z, a.pos.y), WATER_Y - 1.15); // never sink under the sea
  if (falling && !noAutoChute && a.pos.y - ground < (opts?.autoHeight ?? CHUTE_HEIGHT)) a.air = CHUTE;
  if (a.pos.y > ground) return false;
  a.pos.y = ground;
  world.moveCircle(a.pos, 0, 0, 0.55, 1.8);
  a.pos.y = Math.max(world.supportHeight(a.pos.x, a.pos.z, a.pos.y), WATER_Y - 1.15);
  a.air = GROUND;
  a.skyFall = false;
  return true;
}

export function descend(a: Actor, world: World, dt: number, dx: number, dz: number, dive: number, noAutoChute = false, opts?: DescendOpts) {
  // substep fast falls so a thin roof slab can't be tunneled in one frame
  const steps = Math.max(1, Math.min(8, Math.ceil(dt / (1 / 120))));
  const sdt = dt / steps;
  for (let s = 0; s < steps; s++) {
    if (descendStep(a, world, sdt, dx, dz, dive, noAutoChute, opts)) return true;
  }
  return false;
}
