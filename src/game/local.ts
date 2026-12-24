import * as THREE from "three";
import { Actor, CHUTE, FALL, GROUND, PLANE, ZIP, bodyHeight, descend, eyeHeight } from "./actor";
import { PLANE_SPEED } from "./flight";
import { PlateAnimation } from "./plateAnim";
import type { AudioEngine } from "./audio";
import { MAX_ARMOR, MOVE, OPTICS, OPTIC_ORDER, PLATE_ARMOR, WEAPONS, ATTACHMENT_OPTIC, OPTIC_ATTACHMENT, damageAt, effectiveDef, normalizeOpticSlot, opticLegal, WEAPON_ORDER, type BuyItemId, type LevelConfig, type OpticId, type OpticSlot, type WeaponAttachments, type WeaponDef, type WeaponId } from "./config";
import type { Effects } from "./effects";
import { gunSkinGeometry, type OutfitDef } from "./cosmetics";
import { box, buildOptic, createBinoculars, createBioScanner, createKnifeHandViewmodel, createSignalCanister, createStimViewmodel, gunParts, merge, MUZZLE_Z, type BioScanner, type GunPart } from "./models";
import { isSharedGeometry } from "./geometryCache";
import { AIRSPACE_CD, BINOC_RANGE, type StreakId } from "./killstreaks";
import { FIELD_KILL_CREDIT, FIELD_RECHARGE, SILENT_STEP_DUR, type FieldKind } from "./fieldUpgrades";
import { bindLabel } from "./keybinds";
import type { Action, Input } from "./input";
import type { LootType } from "./models";
import { loadoutSlots, type Loadout } from "./loadout";
import { raycastTires, raycastVehicles, seatOccupant, type Vehicle } from "./vehicles";
import type { Pickups } from "./pickups";
import { ARC_SEGMENTS, simulateArc, type Grenades, type Knives } from "./props";
import type { LethalId, Nade, Perk, Req } from "./types";
import { TAU, clamp, damp, lerp, rand, wrapAngle } from "./utils";
import { PLAY_RADIUS, WATER_Y, type Ladder, type World } from "./world";
import { ZIP_GRAB_RANGE, balloonRayHit, zipDirAt, zipNearest, zipPointAt, zipRayHit, type ZipAnchor } from "./ziplines";
import { AMMO_LOCAL, CAR_LENGTHS, LEVER_BRAKE, LEVER_HORN, collideTrainWalls, fromCarLocal, trainCarLocal, type RailFrame, type TrainRig } from "./train";

const HEAL_TIME = 2.8;
const SLIDE_CD = 2.5;
const MANTLE_TIME = 0.32;
const INSPECT_TIME = 1.6;
/** sniper ballistics: scope zeroed at SNIPER_ZERO, gravity drop beyond it */
const SNIPER_ZERO = 90; // metres
const GRAVITY = 9.8;

export type PState =
  | "idle" | "walk" | "sprint" | "tacsprint" | "crouch" | "crouchwalk" | "slide" | "jump" | "fall"
  | "mantle" | "ladder" | "ads" | "hipfire" | "reload" | "grenade" | "melee" | "downed" | "dead" | "zip";

export interface LocalDeps {
  input: Input;
  world: World;
  effects: Effects;
  audio: AudioEngine;
  camera: THREE.PerspectiveCamera;
  vehicles: Vehicle[];
  actors: Actor[];
  req: (r: Req) => void;
  marker: (kind: "hit" | "head" | "armor" | "veh") => void;
  dmg: (pos: THREE.Vector3, amount: number, head: boolean) => void;
  door: (i: number, loud?: boolean, ajar?: boolean) => void;
  pickups?: Pickups;
  /** freight train rig (carry/support/interact); absent in menus */
  train?: TrainRig;
  /** world throwing-knife simulation (silent walk-over recovery) */
  knives?: Knives;
  /** world grenade simulation (throw-back snatch, C4 count, gid allocation) */
  grenades?: Grenades;
  /** Munitions Crate id at a bullet endpoint (-1 = none; host owns crate HP) */
  crateAt?: (x: number, y: number, z: number) => number;
  /** SURGE REDEPLOY: aerial spectate centre while the countdown runs */
  aerialSpectate?: () => { x: number; z: number } | null;
  say: (title: string, sub: string, tone: "info" | "warn") => void;
  stats: { shots: number; hits: number; platesUsed: number };
}

export interface LocalFrame {
  mt: number;
  plane: THREE.Vector3;
  planeYaw: number;
  window: [number, number];
  blocked: boolean;
  autoFire: boolean;
  sensitivity: number;
  /** reticle artwork style 0..3 (Settings) */
  reticleStyle: number;
  /** micro dot colour pick (Settings) */
  dotColor: "red" | "cyan" | "green";
  /** stage-1 cargo-bay cinematic camera pose (null = normal camera rig) */
  infilCam: { pos: THREE.Vector3; look: THREE.Vector3 } | null;
}

/** Contextual ping: static point, or a danger mark tracking an enemy for 4s. */
export interface PingState {
  pos: THREE.Vector3;
  until: number;
  enemyId: number;
  label: string;
  danger: boolean;
}

const perWeapon = (fn: (id: WeaponId) => number) =>
  Object.fromEntries(WEAPON_ORDER.map((id) => [id, fn(id)])) as Record<WeaponId, number>;

const smooth = (t: number) => t * t * (3 - 2 * t);

/** Everything that belongs to the person at this device: controls, inventory, camera. */
const UP_Y = new THREE.Vector3(0, 1, 0);

/** Grip points in gun space (+Z forward), used to place the first-person hands on each weapon. */
const HAND_RIG: Record<WeaponId, { right: [number, number, number]; left: [number, number, number] }> = {
  rifle: { right: [0, -0.1, -0.11], left: [0, -0.05, 0.2] },
  smg: { right: [0, -0.11, -0.09], left: [0, -0.05, 0.21] },
  shotgun: { right: [0, -0.11, -0.12], left: [0, -0.07, 0.22] },
  sniper: { right: [0, -0.06, -0.17], left: [0, -0.06, 0.22] },
  ak762: { right: [0, -0.1, -0.11], left: [0, -0.05, 0.24] },
  st77: { right: [0, -0.07, -0.06], left: [0, -0.06, 0.3] },
  mcx13: { right: [0, -0.1, -0.11], left: [0, -0.055, 0.26] },
  vx45: { right: [0, -0.11, -0.1], left: [0, -0.07, 0.16] },
  pp41: { right: [0, -0.1, -0.11], left: [0, -0.06, 0.2] },
  mp46: { right: [0, -0.13, -0.08], left: [0, -0.07, 0.18] },
  mk14: { right: [0, -0.09, -0.12], left: [0, -0.055, 0.3] },
  hdr50: { right: [0, -0.08, -0.14], left: [0, -0.06, 0.3] },
  m870: { right: [0, -0.1, -0.13], left: [0, -0.055, 0.26] },
  pk249: { right: [0, -0.11, -0.09], left: [0, -0.06, 0.24] },
  p9x: { right: [0, -0.1, -0.05], left: [0, -0.09, 0.1] },
};

/** Seconds per shell on the M870 tube reload (its interruptible checkpoints). */
export function shellInterval(def: WeaponDef): number {
  return Math.max(0.3, def.tacticalReloadSec / Math.max(1, def.mag));
}

/** Throw launch velocity for a hold charge 0..1 (tap = lob, full hold = hard throw). */
export function throwVelocity(forward: THREE.Vector3, charge: number, out: THREE.Vector3): THREE.Vector3 {
  out.copy(forward).multiplyScalar(lerp(13, 23, clamp(charge, 0, 1)));
  out.y += 2.2;
  return out;
}

export interface ReloadPose {
  magDrop: number;
  magBack: number;
  gunDip: number;
  gunPitch: number;
  gunRoll: number;
  gunYaw: number;
  handToMag: number;
  handToBolt: number;
  boltK: number;
  slideK: number;
}

/**
 * Archetype reload choreography as a pure function of reload progress p
 * (0..1): magazine travel, gun cant/roll, which phase the free hand runs,
 * and bolt/slide snaps — selected by each weapon's reloadStyle.
 */
export function reloadPose(style: WeaponDef["reloadStyle"], p: number): ReloadPose {
  const ss = (a: number, b: number) => {
    const t = clamp((p - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const pulse = (a: number, b: number, c: number, d: number) => ss(a, b) * (1 - ss(c, d));
  const sin = Math.sin(p * Math.PI);
  const base: ReloadPose = { magDrop: 0, magBack: 0, gunDip: 0, gunPitch: 0, gunRoll: 0, gunYaw: 0, handToMag: 0, handToBolt: 0, boltK: 0, slideK: 0 };
  switch (style) {
    case "front_mag": {
      const out = pulse(0.08, 0.38, 0.5, 0.72);
      return { ...base, magDrop: out * 0.13, magBack: out * 0.02, gunDip: sin * 0.09, gunPitch: sin * 0.45, gunRoll: sin * 0.32, handToMag: pulse(0.04, 0.16, 0.66, 0.8), handToBolt: pulse(0.74, 0.84, 0.94, 1), boltK: pulse(0.8, 0.88, 0.92, 1) };
    }
    case "drum": {
      const out = pulse(0.08, 0.38, 0.5, 0.72);
      return { ...base, magDrop: out * 0.09, magBack: out * 0.015, gunDip: sin * 0.08, gunPitch: sin * 0.4, gunRoll: sin * 0.2, handToMag: pulse(0.04, 0.16, 0.66, 0.8), handToBolt: pulse(0.74, 0.84, 0.94, 1), boltK: pulse(0.8, 0.88, 0.92, 1) };
    }
    case "bullpup_rear": {
      const out = pulse(0.1, 0.4, 0.52, 0.74);
      return { ...base, magDrop: out * 0.07, magBack: out * 0.1, gunDip: sin * 0.06, gunPitch: sin * 0.3, gunYaw: sin * 0.35, handToMag: pulse(0.06, 0.2, 0.68, 0.82), handToBolt: pulse(0.76, 0.86, 0.94, 1), boltK: pulse(0.82, 0.9, 0.95, 1) };
    }
    case "belt_box": {
      const out = pulse(0.08, 0.36, 0.5, 0.7);
      return { ...base, magDrop: out * 0.2, magBack: out * 0.03, gunDip: sin * 0.1, gunPitch: sin * 0.3, gunRoll: sin * 0.5, handToMag: pulse(0.04, 0.16, 0.64, 0.78), handToBolt: pulse(0.72, 0.82, 0.94, 1), boltK: pulse(0.84, 0.92, 0.97, 1) };
    }
    case "shell_tube": {
      const rock = Math.sin(p * Math.PI * 12);
      return { ...base, gunDip: 0.04 + rock * 0.02, gunPitch: 0.3 + rock * 0.12, gunRoll: rock * 0.14, handToMag: 0.85 };
    }
    case "bolt_clip": {
      return { ...base, gunDip: sin * 0.05, gunPitch: -sin * 0.5, handToMag: pulse(0.08, 0.25, 0.5, 0.65), handToBolt: pulse(0.6, 0.75, 0.9, 1), boltK: pulse(0.62, 0.78, 0.86, 0.98) };
    }
    case "pistol_grip": {
      const out = pulse(0.05, 0.25, 0.38, 0.55);
      return { ...base, magDrop: out * 0.15, gunDip: sin * 0.06, gunPitch: sin * 0.3, gunRoll: sin * 0.45, handToMag: pulse(0.03, 0.14, 0.5, 0.62), handToBolt: pulse(0.66, 0.76, 0.9, 1), slideK: pulse(0.68, 0.8, 0.88, 0.98) };
    }
    default:
      return base;
  }
}

/** Tactical-slot throwable kinds (everything else projectile-like is a Lethal). */
function isTacKind(kind: Nade): boolean {
  return kind === "smoke" || kind === "stun" || kind === "flash" || kind === "pulse" || kind === "gas";
}

function lam(color: number) {
  return new THREE.MeshLambertMaterial({ color });
}
function led(color: number) {
  return new THREE.MeshBasicMaterial({ color });
}

/** Throwable prop riding the left glove while a throw is held/wind-up. */
function buildHandProp(kind: string) {
  const g = new THREE.Group();
  const add = (mesh: THREE.Mesh, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
    mesh.position.set(x, y, z);
    mesh.rotation.set(rx, ry, rz);
    g.add(mesh);
    return mesh;
  };
  switch (kind) {
    case "sticky":
      add(new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.075, 0.032), lam(0xc96a1e)));
      add(new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.014, 0.006), led(0xff3b30)), 0.02, 0.02, 0.02);
      break;
    case "thermite":
      add(new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.17, 8), lam(0x8a8f96)), 0, 0, -0.02, 0, 0, Math.PI / 2);
      add(new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.017, 0.03, 8), lam(0xd8d8d8)), -0.07, 0, -0.02, 0, 0, Math.PI / 2);
      break;
    case "drill":
      add(new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.03, 0.07, 8), lam(0x2e3138)), 0, 0, -0.01);
      add(new THREE.Mesh(new THREE.ConeGeometry(0.02, 0.05, 8), lam(0x9aa0a8)), 0, 0.055, -0.01);
      add(new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.012, 0.008), led(0xff3b30)), 0.018, 0.02, 0.02);
      break;
    case "c4":
      add(new THREE.Mesh(new THREE.BoxGeometry(0.115, 0.04, 0.075), lam(0x3a3f36)));
      add(new THREE.Mesh(new THREE.CylinderGeometry(0.002, 0.002, 0.09, 4), lam(0x222222)), -0.04, 0.055, -0.02, 0, 0, 0.35);
      add(new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.012, 0.006), led(0x53ff5e)), 0.04, 0.012, 0.04);
      break;
    case "mine":
      add(new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.055, 0.022, 12), lam(0x33382c)));
      add(new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.008, 0.01), led(0xffb52e)), 0.03, 0.014, 0);
      break;
    case "molotov":
      add(new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.032, 0.11, 10), lam(0x9a5a1e)), 0, -0.01, 0);
      add(new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.02, 0.05, 8), lam(0x9a5a1e)), 0, 0.07, 0);
      add(new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.012, 0.045, 6), lam(0xd8d0b8)), 0, 0.11, 0);
      break;
    case "smoke":
    case "gas":
      add(new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.095, 10), lam(kind === "gas" ? 0xa8b545 : 0x8d949c)));
      add(new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.02, 8), lam(0x2a2d30)), 0, 0.058, 0);
      break;
    case "stun":
      add(new THREE.Mesh(new THREE.CylinderGeometry(0.027, 0.027, 0.1, 10), lam(0x4a5560)));
      add(new THREE.Mesh(new THREE.TorusGeometry(0.028, 0.006, 6, 14), lam(0x22282e)), 0, 0.025, 0, Math.PI / 2);
      add(new THREE.Mesh(new THREE.TorusGeometry(0.028, 0.006, 6, 14), lam(0x22282e)), 0, -0.025, 0, Math.PI / 2);
      break;
    case "flash":
      add(new THREE.Mesh(new THREE.CylinderGeometry(0.027, 0.027, 0.1, 10), lam(0xb9bfc4)));
      add(new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.013, 0.02, 8), lam(0x555b60)), 0, 0.06, 0);
      break;
    case "pulse":
      add(new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.1, 0.035), lam(0x2c3438)));
      add(new THREE.Mesh(new THREE.PlaneGeometry(0.05, 0.06), led(0xff7a2a)), 0, 0.005, 0.019);
      add(new THREE.Mesh(new THREE.CylinderGeometry(0.002, 0.002, 0.07, 4), lam(0x222222)), 0.025, 0.08, 0, 0, 0, -0.3);
      break;
    default: // frag + anything else: olive sphere with a fuse cap
      add(new THREE.Mesh(new THREE.SphereGeometry(0.032, 10, 8), lam(0x3d4a2a)));
      add(new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.013, 0.025, 8), lam(0x222222)), 0, 0.04, 0);
  }
  return g;
}

function buildHandNade() {
  const g = buildHandProp("frag");
  g.position.set(0, -0.045, -0.055);
  g.rotation.x = 0.5;
  return g;
}

export class LocalPlayer {
  readonly me: Actor;
  private readonly d: LocalDeps;
  loadout: Loadout;
  perk: Perk;
  slots: WeaponId[];
  private optics: Record<WeaponId, OpticId>;
  private attachments: Record<WeaponId, { optic: OpticSlot; muzzle: "standard" | "suppressor" | "compensator"; mag: "standard" | "extended_mag" | "fast_hands" }>;
  private sandboxGuns: boolean;
  state: PState = "idle";
  yaw = 0;
  pitch = -0.6;
  mag = perWeapon((id) => WEAPONS[id].mag);
  reserve: Record<WeaponId, number>;
  medkits: number;
  plates = 2;
  /** pooled Lethal-slot count (frag/sticky/thermite/drill/c4/mine/molotov) */
  lethalCount = 0;
  /** pooled Tactical-slot count (smoke/stun/flash/pulse/gas) */
  tacticalCount = 0;
  /** HUD: frag cook progress 0..1 across the 4.0 s fuse while primed */
  cookK = 0;
  /** HUD: a live enemy frag is inside throw-back range this frame */
  throwBackActive = false;
  /** HUD: combat-stim edge flash 0..1 (decays after the jab) */
  stimFlashK = 0;
  /** HUD: tear-gas vision interference 0..1 while exposed */
  gasVisionK = 0;
  heal = -1;
  plateT = -1;
  plateFlashT = 0;
  /** smoothed ground velocity (Battle-royale accel/decel model) */
  velX = 0;
  velZ = 0;
  private diveT = 0;
  private diveK = 0;
  private slideHoldT = 0;
  private dustT = 0;
  uavT = 0;
  /** stacked active UAVs: 1 = basic, 3 = Advanced (facing triangles on the map) */
  uavStack = 0;
  /** Counter-UAV seconds remaining (mirrored onto the actor for the host) */
  counterT = 0;
  /** Trophy System devices carried (N deploys one) */
  trophies = 1;
  pingState: PingState | null = null;
  /** actor id to orbit after death (killer or last living team-mate); -1 = own corpse */
  spectateId = -1;
  stimT = 0;
  stims = 1;
  uavCharges = 1;
  private stimAnimT = 0;
  private stimApplied = false;
  private stimHealT = 0;
  private lastFTapT = -9;
  private coughT = 0;
  /** silent plate timer while driving (consumables work in-vehicle, FPP viewmodels stay hidden in TPP) */
  private plateDriveT = 0;
  private prevVehSpeed = 0;
  private crashSfxT = 0;
  private readonly stimVm = createStimViewmodel();
  private readonly plateAnim = new PlateAnimation();
  aimT = 0;
  canJump = false;
  /** infil HUD readouts (altitude over the surface below, sink speed, dive 0..1) */
  airAlt = 0;
  airSink = 0;
  airDive = 0;
  private airVel = { x: 0, z: 0 };
  private ejectRollT = 0;
  private chuteJoltT = 0;
  private wasInfilCam = false;
  nearVehicle = -1;
  nearAirdrop = false;
  onTarget = false;
  shake = 0;
  slideT = 0;
  tacSprint = false;
  /** tactical-sprint stamina, 0..1 (drained by tac-sprint, refills after a delay) */
  stamina = 1;
  private slideElapsed = 0;
  private strafeK = 0;
  private tacK = 0;
  private slideRollDir = 1;
  private stamDelay = 0;
  private tacExhausted = false;
  sprinting = false;
  private cooldown = 0;
  private switchT = 0;
  private reloadT = 0;
  private reloadDur = 0;
  private switchDur = 0.38;
  private burstLeft = 3;
  private pumpT = 0;
  private boltT = 0;
  private boltDur = 0.001;
  private slideKickT = 0;
  /** archetype reload animation progress 0..1 (0 when idle), driven by updateWeapons */
  private reloadP = 0;
  private reloadSfxIn = false;
  private reloadSfxBolt = false;
  /** shell_tube progressive reload beat accumulator */
  private shellTimer = 0;
  /** sprint key was already held when the current reload began (rising-edge sprint cancel) */
  private reloadSprintHeld = false;
  /** throwable hold-to-aim state (null when not holding the throw key) */
  private throwHold: { kind: Nade; action: Action; t: number; cookSec: number } | null = null;
  private throwHoldK = 0;
  /* Bio-Scanner (tactical device): raised/lowered tablet, battery, pulse cycle */
  /** last auto-opened door + time (approach trigger debounce) */
  private autoDoorIdx = -1;
  private autoDoorAt = -10;
  /** last walk-opened door + time (push-open debounce) */
  private walkDoorIdx = -1;
  private walkDoorAt = -10;
  private scannerVm!: BioScanner;
  private scannerTap = false;
  private scannerK = 0;
  scannerRaised = false;
  scannerBattery = 1;
  /** engine-set Munitions Crate in F range (-1 = none) */
  nearCrateId = -1;
  /** F-key targets refreshed per frame: supply crate id / ground weapon id, -1 = none */
  crateTarget = -1;
  groundWepTarget = -1;
  /** freight-train F target while aboard ("[F] SOUND HORN" etc), "" = none */
  trainTargetKind: "" | "horn" | "brake" | "ammo" = "";
  trainTargetLabel: string | null = null;
  /** car the player is riding (-1 = on foot); exact per-tick deltaPos/deltaYaw carry */
  private trainCar = -1;
  private trainPrev: RailFrame[] = Array.from({ length: 5 }, () => ({ x: 0, y: 0, z: 0, yaw: 0, pitch: 0 }));
  private trainPrevInit = false;
  private trainLostT = 0;
  private trainVelX = 0;
  private trainVelZ = 0;
  private readonly trainFrameTmp: RailFrame = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
  private readonly trainLocTmp = { x: 0, y: 0, z: 0 };
  private readonly trainPtTmp = { x: 0, y: 0, z: 0 };
  private readonly trainSupTmp = { top: 0, car: -1, ceiling: Infinity };
  private scannerDrawT = 0;
  private scannerPulseT = 0;
  private scannerNearest = Infinity;
  private readonly scannerCache: { rx: number; fwd: number; hd: number; dist: number; up: boolean; down: boolean }[] = [];
  /* Field Upgrade (X): held kind + recharge + Silent Step + Restock cadence */
  field: FieldKind = "silent";
  fieldCd = 0;
  silentT = 0;
  private restockT = 32;
  scannerLoot = false;
  readonly crateUsedIds = new Set<number>();
  private throwArc: THREE.Line | null = null;
  private readonly throwArcPoints: THREE.Vector3[] = [];
  private handNade: THREE.Group | null = null;
  private readonly tmpThrowVel = new THREE.Vector3();
  private readonly tmpHand = new THREE.Vector3();
  private throwT = 0;
  private throwDur = 0.55;
  private meleeT = 0;
  /** carried throwing knives (lethal slot, max 2) */
  knives = 0;
  /** Precision Jet Strike: equipped charges, airspace cooldown, binocular mode */
  strikeHeld = 0;
  strikeCdT = 0;
  binoc = false;
  binocDist = 0;
  /** slot-5 streak held ("jet" mirrors strikeHeld); exactly one at a time */
  streak: StreakId | null = null;
  /** binocular lock state for the HUD reticle ("range" = far lock, amber) */
  binocState: "none" | "range" | "locked" | "sky" = "none";
  private binocPoint = new THREE.Vector3();
  private prevAim = false;
  /** loadout canister raised in hand (5 equips, LMB tosses) + toss anim timer */
  loadoutRaised = false;
  private canisterT = 0;
  private fireBlockT = 0;
  private canisterVm: THREE.Mesh | null = null;
  private binocVm: THREE.Mesh | null = null;
  private prevFire = false;
  /** self-revive injector held in view while the F-hold channels */
  private reviveVis = false;
  private aerialLook: THREE.Vector3 | null = null;
  private handKnife: THREE.Mesh | null = null;
  private meleeDur = 0.44;
  private meleeKind = "";
  private meleeDir = 1;
  /** screen-space roll punch applied on a landed melee hit (decays fast) */
  private meleeRoll = 0;
  private lastMeleeAt = -10;
  private lastMeleeKind = "";
  /** close-quarters lunge: remaining surge vector (m), consumed in movement */
  private lungeT = 0;
  private lungeX = 0;
  private lungeZ = 0;
  private inspectT = 0;
  private lastPingTap = -1e9;
  private selfReviveT = 0;
  private recoil = 0;
  private recoilSide = 1;
  /** visual-only recoil kicks (spring-settled in updateCamera; shots unaffected) */
  private camPitchKick = 0;
  private camRollKick = 0;
  /** directional strafe camera tilt (±1.1°) */
  private strafeTilt = 0;
  private bloom = 0;
  private vy = 0;
  private grounded = true;
  private keyHold = 0;
  private step = 0;
  private orbit = 0;
  /**0..1 how far the local passenger is leaned out of the door/window (vehicle seats) */
  leanAlpha = 0;
  private leanToggle = false;
  private firing = false;
  private sprintTime = 0;
  private sprintOut = 0;
  private sprintCancel = false;
  private raiseT = 1;
  private slideCd = 0;
  private slideYaw = 0;
  private slideK = 0;
  private adsBlockT = 0;
  private mantleT = 0;
  private mantleArc = 0.4;
  /** active mantle duration (window pass-throughs run a snappier 0.26 s hop) */
  private mantleDur = MANTLE_TIME;
  /** this mantle exits through a window over a long drop: end it in freefall */
  private mantleDrop = false;
  private readonly mantleFrom = new THREE.Vector3();
  private readonly mantleTo = new THREE.Vector3();
  /** ladder climb staging point (just outside the wall face) + active flag */
  private readonly mantleMid = new THREE.Vector3();
  /** scratch capsule for mantle-landing probes + anti-wedge escape checks */
  private readonly mantleProbe = new THREE.Vector3();
  private stuckT = 0;
  private ladderClimb = false;
  private ladderRung = -1;
  private activeLadder: Ladder | null = null;
  private ladderRungY = -1;
  private breathT = 0;
  private breathCd = 0;
  // optic dual-mode state (reset on ADS exit / swap / vehicle / death)
  private cantOn = false;
  private cantK = 0;
  private flipOn = false;
  private flipK = 0;
  private varHi = false;
  private varK = 0;
  private thermalMode = 0; // 0 off · 1 orange-hot · 2 white-hot (atherm only)
  private rangeLive = -1;
  private rangeLocked = -1;
  private rangeTickT = 0;
  private shadowX = 0;
  private shadowY = 0;
  private retStyle = 0;
  private dotColorName: "red" | "cyan" | "green" = "red";
  private opticFlipPivot: THREE.Group | null = null;
  private opticHiReticle: THREE.Mesh | null = null;
  private opticLoReticle: THREE.Mesh | null = null;
  private opticScreen: THREE.Mesh | null = null;
  private readonly adsAnchorAlt = new THREE.Vector3();
  private hasAltAnchor = false;
  private readonly rangeStart = new THREE.Vector3();
  private readonly rangeDir = new THREE.Vector3();
  private landDip = 0;
  /** movement slowdown right after a hard landing, decaying over ~0.6s */
  private stagger = 0;
  /** previous frame's height while airborne, for measuring touchdown sink speed */
  private fallY = Number.NaN;
  /** smoothed camera eye height (stair-step glide) */
  private camEyeY = 0;
  /** height where the current uncontrolled fall began (0 = grounded/none) */
  private fallStartY = 0;
  /** true from plane-exit until touchdown: skydive landings never take fall damage */
  private skyFall = false;
  /** critical-health audio state (hysteresis: on at <=35 HP, off above 65) */
  private lowHpOn = false;
  private beatT = 0;
  /** seconds since the parachute was cut, during which it won't auto-reopen */
  private chuteLock = 0;
  /** zipline/ascender/balloon interaction state */
  zipTargetId = -1;
  zipTargetT = 0;
  /** HUD prompt text while a cable is in grab range or being ridden */
  zipPrompt: string | null = null;
  private zipNear = { t: 0, d: 0 };
  private zipRay = { t: 0, d: 0, along: 0 };
  private zipViewDir = new THREE.Vector3();
  private zipStowT = 0;
  private zipGripK = 0;
  private zipTilt = 0;
  private zipTiltK = 0;
  private zipRiseT = 0;
  private zipAttachAt = -10;
  private zipPrevHp = 0;
  /** current ride speed (m/s) for audio pitch, 0 when not riding */
  zipRideSpd = 0;
  /** 1 = third-person landing camera, 0 = first person; eases between the two on touchdown */
  private landBlend = 0;
  private wallK = 0;
  private t = 0;

  /* first-person view-model */
  private readonly view = new THREE.Group();
  private readonly viewGun = new THREE.Group();
  private viewBody: THREE.Mesh | null = null;
  private magMesh: THREE.Mesh | null = null;
  private boltMesh: THREE.Mesh | null = null;
  private pumpMesh: THREE.Mesh | null = null;
  private slideMesh: THREE.Mesh | null = null;
  private partMat: THREE.MeshLambertMaterial | null = null;
  private opticGroup: THREE.Group | null = null;
  /** sight anchor in gun space (front-post tip / lens centre), refreshed by applyViewWeapon */
  private readonly adsAnchor = new THREE.Vector3();
  private readonly viewMuzzle = new THREE.Object3D();
  /* first-person arm rigs (camera space; posed every frame in updateView) */
  private readonly armR = new THREE.Group();
  private readonly armL = new THREE.Group();
  private foreR!: THREE.Group;
  private foreL!: THREE.Group;
  private upR!: THREE.Group;
  private upL!: THREE.Group;
  private handR!: THREE.Mesh;
  private handL!: THREE.Mesh;
  private readonly armRootR = new THREE.Vector3(0.3, -0.36, 0.05);
  private readonly armRootL = new THREE.Vector3(-0.29, -0.34, -0.02);
  /** grip anchors in view space, refreshed by applyViewWeapon */
  private readonly gripR = new THREE.Vector3();
  private readonly gripL = new THREE.Vector3();
  private readonly armDir = new THREE.Vector3();
  private readonly armElbow = new THREE.Vector3();
  private readonly armSeg = new THREE.Vector3();
  private armPhase = 0;
  /** 0 = left hand pumping free (tac-sprint), 1 = on the handguard */
  private leftGrip = 1;
  private leftGripT = 0;
  private landDip2 = 0;
  private sleeveColor = 0x7d8f55;
  private gloveColor = 0x232323;
  private walkCycle = 0;
  private swayX = 0;
  private swayY = 0;
  private lastYaw = 0;
  private lastPitch = 0;
  private viewKick = 0;
  private meleeK = 0;

  private readonly forward = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly v1 = new THREE.Vector3();
  private readonly v2 = new THREE.Vector3();
  /** body position at the start of this tick's movement (glass sweep segment) */
  private readonly prevBodyPos = new THREE.Vector3();

  private readonly gunSkinId: string;

  constructor(
    me: Actor,
    deps: LocalDeps,
    cfg: LevelConfig,
    campaign: boolean,
    yaw: number,
    loadout: Loadout,
    cosmetics?: { outfit: OutfitDef; gunSkinId: string },
    sandboxGuns = false,
    brDrop = false,
  ) {
    this.gunSkinId = cosmetics?.gunSkinId ?? "standard";
    this.me = me;
    this.d = deps;
    this.loadout = loadout;
    this.field = brDrop ? "silent" : loadout.field; // no free field upgrade on a BR drop
    this.perk = loadout.perk;
    this.slots = brDrop ? ["p9x"] : loadoutSlots(loadout, sandboxGuns); // BR drop: starter pistol only
    this.attachments = {} as Record<WeaponId, { optic: OpticSlot; muzzle: "standard" | "suppressor" | "compensator"; mag: "standard" | "extended_mag" | "fast_hands" }>;
    for (const id of WEAPON_ORDER) {
      const att = { ...loadout.attachments[id], optic: normalizeOpticSlot(loadout.attachments[id].optic) };
      if (!opticLegal(WEAPONS[id], att.optic)) att.optic = "micro";
      this.attachments[id] = att;
    }
    this.optics = {} as Record<WeaponId, OpticId>;
    for (const id of WEAPON_ORDER) this.optics[id] = ATTACHMENT_OPTIC[this.attachments[id].optic];
    this.yaw = yaw;
    this.lastYaw = yaw;
    me.weapon = brDrop ? "p9x" : loadout.primary;
    const bonus = campaign ? cfg.bonus.reserve : 30;
    this.reserve = perWeapon((id) => brDrop
      ? (id === "p9x" ? WEAPONS[id].mag * 2 : 0) // starter pistol + ~2 spare mags; everything else is looted
      : Math.min(WEAPONS[id].maxReserve, WEAPONS[id].reserve + bonus));
    for (const id of WEAPON_ORDER) {
      const cap = this.effDef(id).mag;
      this.mag[id] = brDrop && id !== "p9x" ? 0 : Math.min(cap, Math.max(this.mag[id], WEAPONS[id].mag));
    }
    this.medkits = brDrop ? 0 : campaign ? cfg.bonus.medkits : 2;
    const grantLethal = (kind: LethalId, base: number) => {
      if (kind === "knife") this.knives = Math.min(2, this.knives + base);
      else this.lethalCount += base;
    };
    if (!brDrop) {
      grantLethal(loadout.lethal, 2);
      if (loadout.tactical === "stim") this.stims = Math.max(this.stims, 2); // Combat Stim carries 2
      else if (loadout.tactical !== "scanner") this.tacticalCount += 1;
    }
    if (brDrop) {
      // Authentic BR drop kit: starter pistol (full mag + 2 spare), 2 plates
      // worn (100/150) + 2 spare plates, $0, no free lethal/tactical/stim/
      // trophy/field upgrade. Custom loadout is earned via the Buy Station
      // Loadout Drop Marker, a landed loadout crate, or the free drop event.
      this.trophies = 0;
      this.stims = 0;
      this.plates = 2;
      me.armor = Math.min(MAX_ARMOR, 100);
    }

    // cosmetics: outfit on the third-person soldier, gun skin on both gun models
    if (cosmetics) {
      me.soldier.setOutfit(cosmetics.outfit.palette, cosmetics.outfit.id, cosmetics.outfit.head, cosmetics.outfit.ghillie);
      me.soldier.applyGunSkin(cosmetics.gunSkinId);
    }
    this.viewGun.scale.setScalar(0.68);
    this.viewGun.rotation.y = Math.PI; // gun space is +Z forward; the camera looks down -Z
    this.sleeveColor = cosmetics?.outfit.palette.jacket ?? 0x7d8f55;
    this.gloveColor = cosmetics?.outfit.palette.glove ?? 0x232323;
    this.view.add(this.viewGun, this.viewMuzzle);
    this.buildArms();
    this.sandboxGuns = sandboxGuns;
    this.applyViewWeapon(me.weapon);
    this.syncAttachmentState(me.weapon);
    // throwable aim preview: 28-segment dashed ballistic arc (world space)
    const arcGeo = new THREE.BufferGeometry();
    arcGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array((ARC_SEGMENTS + 1) * 3), 3));
    this.throwArc = new THREE.Line(arcGeo, new THREE.LineDashedMaterial({ color: 0xffd23a, dashSize: 0.35, gapSize: 0.22, transparent: true, opacity: 0.95, depthWrite: false }));
    this.throwArc.frustumCulled = false;
    this.throwArc.visible = false;
    this.throwArc.renderOrder = 20;
    deps.camera.add(this.throwArc);
    // held throwable riding the left glove (shown while aiming a throw)
    this.handNade = buildHandNade();
    this.handKnife = createKnifeHandViewmodel();
    this.handKnife.visible = false;
    this.view.add(this.handKnife);
    this.binocVm = createBinoculars();
    this.binocVm.visible = false;
    this.view.add(this.binocVm);
    this.canisterVm = createSignalCanister();
    this.canisterVm.visible = false;
    this.canisterVm.scale.setScalar(1.6);
    this.view.add(this.canisterVm);
    this.scannerVm = createBioScanner(this.sleeveColor);
    this.scannerVm.view.visible = false;
    this.view.add(this.scannerVm.view);
    this.handNade.visible = false;
    this.handL.add(this.handNade);
    this.view.visible = false;
    deps.camera.add(this.view, this.armR, this.armL);
    deps.camera.add(this.plateAnim.group);
    deps.camera.add(this.stimVm);
  }

  /** Live stats for a weapon with its Gunsmith attachments fitted. */
  private effDef(id: WeaponId) {
    return effectiveDef(WEAPONS[id], this.attachments[id]);
  }

  /** Sync actor suppressed flag + third-person fittings from the fitted attachments. */
  private syncAttachmentState(id: WeaponId) {
    const att = this.attachments[id];
    this.me.suppressed = att.muzzle === "suppressor";
    this.me.soldier.setOptic(this.optics[id]);
    this.me.soldier.setAttachments(att.muzzle, att.mag);
  }

  /** Point the view-model at a weapon: gun geometry, muzzle anchor and gripping hands. */
  private applyViewWeapon(id: WeaponId) {
    const optic = this.optics[id];
    // painted body (cached; bare = no housing when the hollow FP optic rides on top)
    const att = this.attachments[id];
    if (!this.viewBody) {
      this.viewBody = new THREE.Mesh(
        gunSkinGeometry(id, this.gunSkinId, optic, optic !== "iron", true, att.muzzle, att.mag),
        new THREE.MeshLambertMaterial({ vertexColors: true }),
      );
      this.viewGun.add(this.viewBody);
    } else {
      this.viewBody.geometry = gunSkinGeometry(id, this.gunSkinId, optic, optic !== "iron", true, att.muzzle, att.mag);
    }
    // hollow first-person optic (per-build meshes; disposed on swap)
    if (this.opticGroup) {
      this.viewGun.remove(this.opticGroup);
      this.opticGroup.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        if (!isSharedGeometry(m.geometry)) m.geometry.dispose();
        (m.material as THREE.Material).dispose();
      });
      this.opticGroup = null;
    }
    const dotRgb = this.dotColorName === "cyan" ? "64,220,255" : this.dotColorName === "green" ? "90,255,140" : "255,64,40";
    const built = buildOptic(id, optic, this.retStyle, dotRgb);
    this.opticGroup = built.group;
    this.viewGun.add(built.group);
    this.opticFlipPivot = built.flipPivot ?? null;
    this.opticHiReticle = built.hiReticle ?? null;
    this.opticLoReticle = built.loReticle ?? null;
    this.opticScreen = built.screenMesh ?? null;
    this.hasAltAnchor = !!built.altAnchor;
    if (built.altAnchor) this.adsAnchorAlt.copy(built.group.position).add(built.altAnchor.position);
    this.resetOpticModes();
    if (this.opticFlipPivot) this.opticFlipPivot.rotation.z = 0;
    // articulated parts (mag/bolt/pump/slide) animated for reloads and cycling
    for (const m of [this.magMesh, this.boltMesh, this.pumpMesh, this.slideMesh]) {
      if (m) this.viewGun.remove(m);
    }
    this.magMesh = this.boltMesh = this.pumpMesh = this.slideMesh = null;
    if (!this.partMat) this.partMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const parts = att.mag === "extended_mag" ? {} : gunParts(id, optic);
    const mountPart = (part: GunPart | undefined, name: string) => {
      if (!part) return null;
      const mesh = new THREE.Mesh(part.geo, this.partMat!);
      mesh.name = name;
      mesh.position.set(part.pos[0], part.pos[1], part.pos[2]);
      if (part.rot) mesh.rotation.set(part.rot[0], part.rot[1], part.rot[2]);
      mesh.userData.base = mesh.position.clone();
      this.viewGun.add(mesh);
      return mesh;
    };
    this.magMesh = mountPart(parts.mag, "magMesh");
    this.boltMesh = mountPart(parts.bolt, "boltMesh");
    this.pumpMesh = mountPart(parts.pump, "pumpMesh");
    this.slideMesh = mountPart(parts.slide, "slideMesh");
    // sight anchor in gun space (optic-group offset + anchor offset; nothing rotates between)
    this.adsAnchor.copy(built.group.position).add(built.sightAnchor.position);
    const muzzleExt = att.muzzle === "suppressor" ? 0.2 : att.muzzle === "compensator" ? 0.05 : 0;
    this.viewMuzzle.position.set(0, 0.01, -(MUZZLE_Z[id] + muzzleExt) * 0.68);
    // grip anchors in view space (gun turned PI about Y and scaled by 0.68)
    const rig = HAND_RIG[id];
    this.gripR.set(-rig.right[0] * 0.68 + 0.03, rig.right[1] * 0.68 - 0.022, -rig.right[2] * 0.68 + 0.014);
    this.gripL.set(-rig.left[0] * 0.68 - 0.055, rig.left[1] * 0.68 - 0.032, -rig.left[2] * 0.68);
  }

  /**
   * Persistent first-person arms: tapered sleeved forearms rooted at the
   * bottom corners of the screen and detailed gloved hands (knuckle guards,
   * curled fingers, thumb wrap, wristwatch). Posed every frame in updateView
   * so the hands track the grips through bob, sway, sprint and recoil.
   */
  private buildArms() {
    // camo cloth: grey blotches multiplied over the outfit colour (breaks up the sleeve tube)
    const camo = document.createElement("canvas");
    camo.width = camo.height = 128;
    const cx = camo.getContext("2d")!;
    cx.fillStyle = "#e8e8e8";
    cx.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 90; i++) {
      cx.fillStyle = ["#8a8a8a", "#b4b4b4", "#666666"][i % 3];
      cx.beginPath();
      cx.ellipse(Math.random() * 128, Math.random() * 128, 4 + Math.random() * 12, 3 + Math.random() * 7, Math.random() * 3, 0, TAU);
      cx.fill();
    }
    const camoMap = new THREE.CanvasTexture(camo);
    camoMap.colorSpace = THREE.SRGBColorSpace;
    const sleeveMat = new THREE.MeshLambertMaterial({ color: new THREE.Color(this.sleeveColor).multiplyScalar(1.05), map: camoMap });
    const cuffMat = new THREE.MeshLambertMaterial({ color: 0x24262a });
    const foreGeo = new THREE.CylinderGeometry(0.036, 0.052, 1, 10);
    foreGeo.translate(0, 0.5, 0);
    const cuffGeo = new THREE.CylinderGeometry(0.04, 0.043, 0.1, 10);
    cuffGeo.translate(0, 0.94, 0);
    const upGeo = new THREE.CylinderGeometry(0.052, 0.07, 1, 10);
    upGeo.translate(0, 0.5, 0);
    const mkFore = () => {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(foreGeo, sleeveMat), new THREE.Mesh(cuffGeo, cuffMat));
      return g;
    };
    const mkUpper = () => {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(upGeo, sleeveMat));
      return g;
    };
    this.foreR = mkFore();
    this.foreL = mkFore();
    this.upR = mkUpper();
    this.upL = mkUpper();
    const glove = this.gloveColor;
    const dark = 0x1c1c1e;
    // right hand wrapped on the pistol grip: palm, knuckle plate, finger roll,
    // thumb wrap and a trigger finger pointing down the grip
    const handRGeo = merge([
      box(0.082, 0.15, 0.052, glove, [0, 0.01, 0.012], [0.42, 0, 0.08]),
      box(0.078, 0.055, 0.02, dark, [0, 0.078, 0.045], [0.42, 0, 0.08]),
      box(0.076, 0.032, 0.034, glove, [0, -0.035, -0.026], [0.95, 0, 0.04]),
      box(0.076, 0.032, 0.034, glove, [0, -0.068, -0.02], [0.95, 0, 0.04]),
      box(0.076, 0.032, 0.034, glove, [0, -0.1, -0.012], [0.95, 0, 0.04]),
      box(0.032, 0.1, 0.032, glove, [-0.046, 0.03, -0.008], [0.3, 0, 0.5]),
      box(0.02, 0.075, 0.02, glove, [-0.052, -0.015, -0.055], [0.15, 0, 0.1]),
    ]);
    // left hand cradling the handguard from below: palm, four curled fingers
    // up the near side, thumb over the far side, wrist strap + watch
    const handLParts = [
      box(0.09, 0.042, 0.16, glove, [0, -0.006, 0.012], [0.06, 0, 0]),
      box(0.1, 0.032, 0.055, dark, [-0.002, -0.018, 0.078], [0.06, 0, 0]),
      box(0.03, 0.034, 0.095, glove, [-0.042, 0.028, -0.005], [-0.1, 0, -0.25]),
      ...[0, 1, 2, 3].map((i) => box(0.021, 0.062, 0.036, glove, [0.03, 0.034, -0.052 + i * 0.034], [-0.45, 0, 0])),
    ];
    this.handR = new THREE.Mesh(handRGeo, new THREE.MeshLambertMaterial({ vertexColors: true }));
    this.handL = new THREE.Mesh(merge(handLParts), new THREE.MeshLambertMaterial({ vertexColors: true }));
    const strap = new THREE.Mesh(
      new THREE.BoxGeometry(0.104, 0.03, 0.05),
      new THREE.MeshStandardMaterial({ color: 0x191b1d, roughness: 0.6 }),
    );
    strap.position.set(-0.002, -0.004, 0.082);
    strap.rotation.x = 0.06;
    const face = new THREE.Mesh(
      new THREE.CylinderGeometry(0.012, 0.012, 0.01, 14),
      new THREE.MeshBasicMaterial({ color: 0x1d5f6b }),
    );
    face.rotation.x = Math.PI / 2 - 0.25;
    face.position.set(-0.002, 0.016, 0.092);
    this.handL.add(strap, face);
    this.armR.add(this.upR, this.foreR, this.handR);
    this.armL.add(this.upL, this.foreL, this.handL);
    this.armR.visible = this.armL.visible = false;
  }

  /** Place a hand at a camera-space point with a two-bone arm: the elbow
   *  drops below the root->hand line (relaxing straight as the hand reaches
   *  for the gun), so reload/inspect/sprint poses read as bent arms. */
  private posHand(hand: THREE.Object3D, fore: THREE.Group, upper: THREE.Group, root: THREE.Vector3, x: number, y: number, z: number, erx: number, ery: number, erz: number) {
    hand.position.set(x, y, z);
    hand.rotation.set(erx, ery, erz);
    const toHand = this.armDir.set(x - root.x, y - root.y, z - root.z);
    const len = Math.max(0.06, toHand.length());
    const reach = clamp(len / 0.62, 0, 1);
    const bend = 0.13 * (1 - reach * reach);
    const elbow = this.armElbow.set(
      root.x + toHand.x * 0.42 + Math.sign(root.x) * 0.02,
      root.y + toHand.y * 0.42 - bend,
      root.z + toHand.z * 0.42 + 0.035,
    );
    upper.position.copy(root);
    const upLen = Math.max(0.05, this.armSeg.set(elbow.x - root.x, elbow.y - root.y, elbow.z - root.z).length());
    upper.quaternion.setFromUnitVectors(UP_Y, this.armSeg.divideScalar(upLen));
    upper.scale.set(1, upLen, 1);
    fore.position.copy(elbow);
    const foreLen = Math.max(0.05, this.armSeg.set(x - elbow.x, y - elbow.y, z - elbow.z).length());
    fore.quaternion.setFromUnitVectors(UP_Y, this.armSeg.divideScalar(foreLen));
    fore.scale.set(1, foreLen, 1);
  }


  /** In mid-air, on foot and high enough (4.5 m) to open the chute. */
  get canRedeploy() {
    const me = this.me;
    return me.alive && !me.downed && me.air === GROUND && me.veh < 0 && !this.grounded && this.vy < -2.5 && this.mantleT <= 0
      && me.pos.y - this.d.world.supportHeight(me.pos.x, me.pos.z, me.pos.y) > 4.5;
  }

  get sliding() {
    return this.slideT > 0;
  }

  /**
   * Detach the first-person view-model (gun + hands) from the camera.
   * The view group is a camera child, so without this every previous match's
   * gun stays on screen — visible in the plane, while falling/landing and
   * while driving, and stacked on top of the current gun once on foot.
   */
  dispose() {
    this.activeLadder = null;
    this.mantleT = 0;
    this.ladderClimb = false;
    this.ladderRung = -1;
    this.view.visible = false;
    this.view.removeFromParent();
    this.armR.removeFromParent();
    this.armL.removeFromParent();
    for (const g of [this.armR, this.armL]) {
      g.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        if (!isSharedGeometry(mesh.geometry)) mesh.geometry.dispose();
        const mat = mesh.material as THREE.Material | THREE.Material[];
        (Array.isArray(mat) ? mat : [mat]).forEach((m) => {
          (m as THREE.MeshBasicMaterial).map?.dispose(); // frees the scanner OLED CanvasTexture etc.
          m.dispose();
        });
      });
    }
    this.view.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      // the view gun's geometry comes from the shared cache in models.ts — never dispose it
      if (mesh !== this.viewBody && !isSharedGeometry(mesh.geometry)) mesh.geometry.dispose();
      const mat = mesh.material as THREE.Material | THREE.Material[];
      (Array.isArray(mat) ? mat : [mat]).forEach((m) => {
        (m as THREE.MeshBasicMaterial).map?.dispose();
        m.dispose();
      });
    });
  }

  /* -------------------------------------------------------------- loot */

  grant(loot: LootType, amt = 500) {
    if (loot === "cash") this.d.audio.cashPickup();
    else this.d.audio.pickup();
    if (loot === "medkit") {
      this.medkits = Math.min(6, this.medkits + 1);
      return "+1 MEDKIT";
    }
    if (loot === "plate") {
      this.plates = Math.min(8, this.plates + 1);
      return "+1 ARMOR PLATE";
    }
    const lethalLoot: Partial<Record<LootType, [string, number]>> = {
      frag: ["FRAG GRENADES", 2], sticky: ["STICKY CHARGE", 1], thermite: ["THERMITE ROD", 1],
      drill: ["BREACH DRILL", 1], c4: ["REMOTE C4", 1], mine: ["SPRING MINE", 1], molotov: ["MOLOTOVS", 2],
    };
    const ll = lethalLoot[loot];
    if (ll) {
      this.lethalCount = Math.min(4, this.lethalCount + ll[1]);
      return `+${ll[1]} ${ll[0]}`;
    }
    const tacLoot: Partial<Record<LootType, [string, number]>> = {
      smoke: ["SMOKE GRENADES", 2], flash: ["FLASHBANGS", 2], stun: ["STUN GRENADE", 1],
      pulse: ["PULSE SCAN", 1], gas: ["TEAR GAS", 1],
    };
    const tl = tacLoot[loot];
    if (tl) {
      this.tacticalCount = Math.min(4, this.tacticalCount + tl[1]);
      return `+${tl[1]} ${tl[0]}`;
    }
    if (loot === "knife") {
      this.knives = Math.min(2, this.knives + 1);
      return "+1 THROWING KNIFE";
    }
    if (loot === "stim") {
      this.stims = Math.min(3, this.stims + 1);
      return "+1 STIM";
    }
    if (loot === "cash") {
      this.me.cash += Math.max(0, Math.round(amt));
      return `+$${Math.round(amt)}`;
    }
    if (loot === "trophy") {
      this.trophies = Math.min(3, this.trophies + 1);
      return "+1 TROPHY SYSTEM";
    }
    if (loot === "fieldup") return "FIELD UPGRADE ACQUIRED [X]";
    if (loot === "scanner") {
      this.scannerLoot = true;
      this.scannerBattery = 1;
      return "BIO-SCANNER ACQUIRED [T]";
    }
    if (loot === "gasmask") {
      this.me.gasMask = 12; // auto-equip with a fresh 12s filter
      return "GAS MASK EQUIPPED";
    }
    if (loot === "selfrevive") {
      this.me.hasSelfRevive = true;
      return "SELF-REVIVE KIT";
    }
    if (loot === "strike") {
      this.strikeHeld = 1;
      this.streak = "jet";
      return "PRECISION JET STRIKE [5]";
    }
    if (loot === "mortar") {
      this.streak = "mortar";
      return "CLUSTER MORTAR [5]";
    }
    if (loot === "drone") {
      this.streak = "drone";
      return "COUNTER-RADAR DRONE [5]";
    }
    if (loot === "loadout") {
      this.streak = "loadout";
      return "TACTICAL LOADOUT DROP [5]";
    }
    if (loot === "armor") return "+50 ARMOR VEST";
    if (loot === "helmet") return "LEVEL 3 HELMET";
    for (const id of WEAPON_ORDER) this.reserve[id] = Math.min(WEAPONS[id].maxReserve, this.reserve[id] + WEAPONS[id].ammoPickup);
    return "+ AMMO";
  }

  /** Ground-weapon swap landed (host verdict): the picked gun takes the active
   *  slot with its attachments; the old gun is already lying on the floor. */
  equipGroundWeapon(w: WeaponId, atts: WeaponAttachments) {
    const att = { ...atts };
    att.optic = normalizeOpticSlot(att.optic);
    if (!opticLegal(WEAPONS[w], att.optic)) att.optic = "micro";
    this.attachments[w] = att;
    this.optics[w] = ATTACHMENT_OPTIC[att.optic];
    const idx = Math.max(0, this.slots.indexOf(this.me.weapon));
    this.slots[idx] = w;
    if (this.mag[w] <= 0) this.mag[w] = this.effDef(w).mag;
    this.me.weapon = w;
    this.switchT = 0.24;
    this.switchDur = this.switchT;
    this.reloadT = 0;
    this.aimT = 0;
    this.applyViewWeapon(w);
    this.syncAttachmentState(w);
    this.d.audio.swap();
  }

  /** Lower the designator binoculars for free: weapon + FOV restored, no charge spent. */
  cancelBinoc() {
    if (!this.binoc) return;
    this.binoc = false;
    this.binocState = "none";
    this.prevAim = false;
    this.d.pickups?.clearDesignators();
    this.d.audio.swap();
  }

  /** Cycle this weapon's fitting through the Gunsmith optics legal for its class. */
  private cycleOptic() {
    const me = this.me;
    const legal: OpticSlot[] = OPTIC_ORDER.filter((o) => opticLegal(WEAPONS[me.weapon], o));
    const cur = this.attachments[me.weapon].optic;
    const nextSlot = legal[(legal.indexOf(cur) + 1) % legal.length];
    this.attachments[me.weapon] = { ...this.attachments[me.weapon], optic: nextSlot };
    this.optics[me.weapon] = ATTACHMENT_OPTIC[nextSlot];
    this.applyViewWeapon(me.weapon);
    this.syncAttachmentState(me.weapon);
    this.d.audio.swap();
    this.d.say(OPTICS[ATTACHMENT_OPTIC[nextSlot]].name, "optic fitted", "info");
  }

  /** Toss the red signal canister to the aimed ground/rooftop point (host drops the crate). */
  private tossCanister() {
    const me = this.me;
    this.aimBasis();
    const eye = this.v1.set(me.pos.x, me.pos.y + eyeHeight(me.stanceT), me.pos.z);
    const hit = this.d.world.raycastHit(eye, this.forward, 48, 0, true);
    let tx = eye.x + this.forward.x * 18;
    let tz = eye.z + this.forward.z * 18;
    let ty = this.d.world.getHeight(tx, tz);
    if (hit) {
      tx = eye.x + this.forward.x * hit.t;
      ty = eye.y + this.forward.y * hit.t;
      tz = eye.z + this.forward.z * hit.t;
    }
    const dx = tx - me.pos.x, dz = tz - me.pos.z;
    const dh = Math.hypot(dx, dz);
    if (dh > 45) {
      tx = me.pos.x + (dx / dh) * 45;
      tz = me.pos.z + (dz / dh) * 45;
    }
    this.d.req({ k: "loadoutCall", x: tx, y: ty, z: tz });
    this.streak = null;
    this.loadoutRaised = false;
    this.canisterT = 0.45;
    this.fireBlockT = 0.3;
    this.d.audio.swap();
    this.d.say("LOADOUT MARKED", "Crate inbound", "info");
  }

  /**
   * Mid-match full kit swap from a saved Custom Loadout (Loadout Drop picker):
   * both weapons with full Gunsmith fits, 3 perks and full ammunition.
   */
  applyLoadoutFull(next: Loadout) {
    const me = this.me;
    this.binoc = false;
    this.binocState = "none";
    this.loadoutRaised = false;
    this.d.pickups?.clearDesignators();
    this.loadout = next;
    this.field = next.field;
    this.perk = next.perk;
    this.slots = loadoutSlots(next, false);
    for (const id of WEAPON_ORDER) {
      const att = { ...next.attachments[id], optic: normalizeOpticSlot(next.attachments[id].optic) };
      if (!opticLegal(WEAPONS[id], att.optic)) att.optic = "micro";
      this.attachments[id] = att;
      this.optics[id] = ATTACHMENT_OPTIC[att.optic];
      this.reserve[id] = WEAPONS[id].maxReserve;
      this.mag[id] = this.effDef(id).mag;
    }
    me.weapon = next.primary;
    this.lethalCount = 0;
    this.tacticalCount = 0;
    this.knives = 0;
    const grantLethal = (kind: LethalId, base: number) => {
      if (kind === "knife") this.knives = Math.min(2, this.knives + base);
      else this.lethalCount += base;
    };
    grantLethal(next.lethal, 2);
    if (next.tactical === "stim") this.stims = Math.max(this.stims, 2);
    else if (next.tactical !== "scanner") this.tacticalCount += 1;
    this.reloadT = 0;
    this.throwT = 0;
    this.switchT = 0.24;
    this.switchDur = this.switchT;
    this.aimT = 0;
    this.applyViewWeapon(me.weapon);
    this.syncAttachmentState(me.weapon);
    this.d.audio.swap();
  }

  refill() {
    for (const id of WEAPON_ORDER) {
      this.reserve[id] = WEAPONS[id].maxReserve;
      this.mag[id] = WEAPONS[id].mag;
    }
    this.medkits = Math.min(6, this.medkits + 3);
    this.plates = Math.min(8, this.plates + 3);
    this.lethalCount = Math.max(this.lethalCount, 3);
    this.tacticalCount = Math.max(this.tacticalCount, 2);
    this.knives = 2;
    this.reloadT = 0;
    this.d.audio.heal();
  }

  /** Micro camera punch: brief shake impulse (armor break / door bash / blast). */
  punch(k: number) {
    this.shake = Math.max(this.shake, k);
  }

  /** Hard teleport (sky redeploy): position + velocity reset. */
  teleportReset(x: number, y: number, z: number, yaw?: number) {
    this.me.pos.set(x, y, z);
    if (yaw !== undefined) this.yaw = yaw;
    this.pitch = 0;
    this.velX = 0;
    this.velZ = 0;
    this.vy = 0;
    this.grounded = false;
    this.lungeT = 0;
    this.binoc = false;
  }

  /** SURGE REDEPLOY relaunch kit: starter SMG topped up + 2 plates. */
  resetSurgeGear() {
    this.slots[0] = "smg";
    this.me.weapon = "smg";
    this.mag.smg = this.effDef("smg").mag;
    this.reserve.smg = this.effDef("smg").maxReserve;
    this.plates = 2;
    this.applyViewWeapon("smg");
  }

  /** Credit a host-paid tactical contract reward (cash + bonus plates). */
  contractPaid(amt: number, plates: number): string {
    this.me.cash += Math.max(0, amt);
    if (plates > 0) this.plates = Math.min(8, this.plates + plates);
    return amt >= 3000 ? "+$3,000 BOUNTY" : amt > 0 ? `+$${amt.toLocaleString()}` : "";
  }

  /** Apply a Buy Station purchase the host has approved. */
  grantBuy(item: BuyItemId): string {
    switch (item) {
      case "plate":
        this.plates = Math.min(8, this.plates + 3);
        return "+3 ARMOR PLATES";
      case "gasmask":
        this.me.gasMask = 12;
        return "GAS MASK EQUIPPED";
      case "selfrevive":
        this.me.hasSelfRevive = true;
        return "SELF-REVIVE READY";
      case "uav":
        this.uavCharges = Math.min(3, this.uavCharges + 1);
        return "+1 UAV CHARGE";
      case "counterdrone":
        this.streak = "drone";
        this.counterT = 0;
        return "COUNTER-RADAR DRONE \u2014 PRESS 5";
      case "refill": {
        for (const id of this.slots) {
          this.reserve[id] = this.effDef(id).maxReserve;
          this.mag[id] = this.effDef(id).mag;
        }
        this.lethalCount = Math.max(this.lethalCount, 3);
        this.tacticalCount = Math.max(this.tacticalCount, 2);
        this.knives = 2;
        return "MUNITIONS REFILLED";
      }
      case "airstrike":
        this.strikeHeld = 1;
        this.streak = "jet";
        return "JET STRIKE EQUIPPED \u2014 PRESS 5";
      case "mortar":
        this.streak = "mortar";
        return "MORTAR BARRAGE \u2014 PRESS 5";
      case "loadout":
        this.streak = "loadout";
        return "LOADOUT DROP \u2014 PRESS 5";
    }
  }

  /** 3-kill streak (and friends): bring up a basic UAV sweep. */
  activateUav() {
    if (this.uavT <= 0) {
      this.uavT = 20;
      this.uavStack = Math.max(1, this.uavStack);
    }
  }

  hurt() {
    this.binoc = false;
    this.shake = Math.max(this.shake, 0.24);
    this.d.audio.hurt();
    this.d.effects.burst(this.v1.copy(this.me.pos).setY(this.me.pos.y + 1), 0x9c1717, 4, 2, 0.045);
  }

  /* -------------------------------------------------------------- update */

  update(dt: number, f: LocalFrame) {
    dt = Math.min(dt, 0.05); // never tunnel physics on a lag spike
    const { input } = this.d;
    const me = this.me;
    this.t += dt;
    if (f.reticleStyle !== this.retStyle || f.dotColor !== this.dotColorName) {
      this.retStyle = f.reticleStyle;
      this.dotColorName = f.dotColor;
      this.applyViewWeapon(me.weapon); // rebuild the hollow optic with the new reticle art
    }
    this.updateSurvivalFeel(dt);
    if (!me.downed) this.selfReviveT = 0;
    this.updatePing();
    this.updateLook(dt, f);
    this.nearVehicle = -1;
    this.nearAirdrop = false;
    this.canJump = false;
    if (!me.alive) {
      this.heal = -1;
      me.veh = -1;
      this.state = "dead";
      return;
    }
    if (me.air === PLANE) {
      input.sprintLocked = false;
      me.pos.copy(f.plane);
      me.yaw = f.planeYaw;
      this.canJump = f.mt > Math.max(1, f.window[0]) && f.mt <= f.window[1];
      const jump = input.consume("jump");
      if ((this.canJump && jump && !f.blocked) || f.mt > f.window[1]) {
        // step out of the rear ramp mouth carrying most of the plane's speed;
        // skydive momentum eases it into your steering over ~half a second
        const sy = Math.sin(f.planeYaw);
        const cy = Math.cos(f.planeYaw);
        me.pos.x -= 11 * sy;
        me.pos.z -= 11 * cy;
        me.pos.y -= 1;
        this.airVel.x = sy * PLANE_SPEED * 0.85;
        this.airVel.z = cy * PLANE_SPEED * 0.85;
        me.air = FALL;
        this.fallStartY = me.pos.y;
        this.skyFall = true;
        me.skyFall = true;
        this.ejectRollT = 0.35;
      }
      this.state = "fall";
      return;
    }
    if (me.air !== ZIP) this.updateZipTarget(); // prompt/target freshness in every other state
    if (me.air === ZIP) {
      this.updateZipRide(dt, f);
      this.state = "zip";
      return;
    }
    if (me.air === FALL || me.air === CHUTE) {
      this.updateSkydive(dt, f);
      this.state = "fall";
      return;
    }
    if (me.veh >= 0) {
      this.updateVehicle(dt, f);
      if (me.veh >= 0 && me.seat > 0) this.updateWeapons(dt, f); // passengers keep their guns; the driver works the wheel
    }
    else {
      this.updateTrainCarry(dt); // riders inherit the consist's exact per-tick delta before own movement
      if (me.downed) this.updateDowned(dt, f);
      else {
        this.updateMovement(dt, f);
        this.updateWeapons(dt, f);
      }
    }
    this.updateHealing(dt);
    this.updateScanner(dt, f);
    this.updateFieldTimers(dt, f);
    this.computeState();
  }

  private computeState() {
    const me = this.me;
    if (!me.alive) this.state = "dead";
    else if (me.downed) this.state = "downed";
    else if (this.mantleT > 0) this.state = "mantle";
    else if (this.activeLadder) this.state = "ladder";
    else if (this.slideT > 0) this.state = "slide";
    else if (!this.grounded) this.state = this.vy > 0 ? "jump" : "fall";
    else if (this.throwHold || this.throwT > 0) this.state = "grenade";
    else if (this.meleeT > 0) this.state = "melee";
    else if (this.reloadT > 0) this.state = "reload";
    else if (this.aimT > 0.5) this.state = "ads";
    else if (this.firing) this.state = "hipfire";
    else if (this.tacSprint) this.state = "tacsprint";
    else if (this.sprinting) this.state = "sprint";
    else if (me.stance === 1) this.state = me.speed > 0.3 ? "crouchwalk" : "crouch";
    else if (me.stance === 2) this.state = "crouchwalk";
    else this.state = me.speed > 0.3 ? "walk" : "idle";
  }

  private updateLook(dt: number, f: LocalFrame) {
    const { input } = this.d;
    const look = input.takeLook();
    if (!this.me.alive || f.blocked) return;
    const zoom = clamp(lerp(1, this.sensNow(), this.aimT), 0.1, 1);
    const sticky = this.onTarget && input.lookSource !== "mouse" ? 0.65 : 1;
    const sens = f.sensitivity * zoom * sticky * (f.mt < this.me.stunUntil ? 0.35 : 1); // Stun Grenade -65% sens
    this.yaw -= look.x * 0.0023 * sens;
    this.pitch -= look.y * 0.002 * sens;
    const k = input.keyLook();
    this.keyHold = k.x || k.y ? this.keyHold + dt : 0;
    const rate = lerp(1.2, 2.9, clamp(this.keyHold / 0.55, 0, 1)) * sens;
    this.yaw -= k.x * rate * dt;
    this.pitch += k.y * rate * 0.5 * dt;
    this.pitch = clamp(this.pitch, this.me.air === GROUND ? -1.1 : -1.35, this.me.stance === 2 ? 0.6 : 0.95);
  }

  /** Nearest grabbable cable within ZIP_GRAB_RANGE of the feet curve. */
  private updateZipTarget() {
    const me = this.me;
    this.zipTargetId = -1;
    if (!me.alive || me.downed || me.veh >= 0 || me.air === ZIP || me.air === PLANE) {
      this.zipPrompt = null;
      return;
    }
    let best = ZIP_GRAB_RANGE;
    let bid = -1;
    let bt = 0;
    for (const z of this.d.world.zips) {
      if (z.kind === "balloon" && !this.d.world.balloons[z.balloon]?.ready) continue;
      zipNearest(z, me.pos.x, me.pos.y, me.pos.z, this.zipNear);
      if (this.zipNear.d < best) {
        best = this.zipNear.d;
        bid = z.id;
        bt = this.zipNear.t;
      }
    }
    if (bid < 0) {
      // crosshair fallback: looking up at a tripod/balloon cable whose low
      // end hangs above reach must still offer the grab (ray-vs-curve)
      const cam = this.d.camera;
      cam.getWorldDirection(this.zipViewDir);
      let bestAlong = Infinity;
      for (const z of this.d.world.zips) {
        if (z.kind === "balloon" && !this.d.world.balloons[z.balloon]?.ready) continue;
        if (zipRayHit(z, cam.position.x, cam.position.y, cam.position.z, this.zipViewDir.x, this.zipViewDir.y, this.zipViewDir.z, this.zipRay)) {
          if (this.zipRay.along < bestAlong) {
            bestAlong = this.zipRay.along;
            bid = z.id;
            bt = this.zipRay.t;
          }
        }
      }
    }
    if (bid >= 0) {
      this.zipTargetId = bid;
      this.zipTargetT = bt;
      const z = this.d.world.zips[bid];
      this.zipPrompt = z.kind === "ascender" ? `[${bindLabel("use")}] USE ASCENDER` : z.kind === "zip" ? `[${bindLabel("use")}] RIDE ZIPLINE` : `[${bindLabel("use")}] REDEPLOY BALLOON`;
    } else this.zipPrompt = null;
  }

  /** Snap onto a cable at curve parameter t0 (jump-then-F grabs work mid-air). */
  private attachZip(z: ZipAnchor, t0: number) {
    const me = this.me;
    me.air = ZIP;
    me.zipId = z.id;
    me.zipT = clamp(t0, 0.02, 0.98);
    me.zipDir = z.kind === "ascender" ? 1 : t0 < 0.5 ? 1 : -1;
    me.zipActive = true;
    zipPointAt(z, me.zipT, this.v1);
    me.pos.copy(this.v1);
    me.speed = me.zipDir > 0 ? z.speed : z.downSpeed;
    me.yaw = this.yaw;
    this.grounded = false;
    this.vy = 0;
    this.velX = 0;
    this.velZ = 0;
    this.fallStartY = 0;
    this.skyFall = false;
    this.mantleT = 0;
    this.slideT = 0;
    this.zipStowT = 0.14; // gun stows for a beat while the glove clamps on
    this.zipAttachAt = this.t;
    this.zipPrevHp = me.hp;
    this.zipRideSpd = me.speed;
    this.d.audio.zipAttach(1, 0, 0);
    this.d.effects.burst(this.v2.set(me.pos.x, me.pos.y + 1.9, me.pos.z), 0x9aa4ac, 5, 1.3, 0.05);
  }

  /** Leave the cable. pop=true is the deliberate Space launch (rise + weapon snap-up). */
  private detachZip(pop: boolean, keepMomentum = false) {
    const me = this.me;
    if (me.air !== ZIP) return;
    let keepX = 0;
    let keepZ = 0;
    if (keepMomentum && me.zipId >= 0) {
      const z = this.d.world.zips[me.zipId];
      if (z) {
        zipDirAt(z, me.zipT, this.v2);
        const sp = (me.zipDir > 0 ? z.speed : z.downSpeed) * 0.55 * me.zipDir;
        keepX = this.v2.x * sp;
        keepZ = this.v2.z * sp;
      }
    }
    me.air = FALL;
    me.zipActive = false;
    me.zipId = -1;
    me.zipT = 0;
    me.zipDir = 0;
    this.zipPrompt = null;
    this.zipRideSpd = 0;
    this.zipGripK = 0;
    this.chuteLock = 0.9; // no canopy snap for a beat after a pop-off
    this.fallY = me.pos.y;
    this.fallStartY = me.pos.y;
    this.airVel.x = keepX;
    this.airVel.z = keepZ;
    this.zipRiseT = 0;
    if (pop) {
      this.zipRiseT = 0.55;
      this.raiseT = Math.min(this.raiseT, 0.2); // weapon snaps back in ~0.18 s
      this.airVel.x = Math.sin(this.yaw) * 2.5;
      this.airVel.z = Math.cos(this.yaw) * 2.5;
      this.d.audio.zipDetach(0.9, 0, 0);
    }
  }

  /** Reached a cable end: ascender tops auto-vault the parapet; other ends stand or spill into a glide. */
  private zipArrive(z: ZipAnchor, end: 0 | 1) {
    const me = this.me;
    const world = this.d.world;
    this.zipRideSpd = 0;
    zipPointAt(z, end, this.v1);
    if (z.kind === "ascender" && end === 1) {
      me.air = GROUND;
      me.zipActive = false;
      me.zipId = -1;
      me.zipT = 0;
      me.zipDir = 0;
      this.zipPrompt = null;
      this.mantleFrom.copy(me.pos);
      this.mantleTo.copy(z.surfB); // +1.3 m inward, over the parapet
      this.ladderClimb = false;
      this.mantleArc = 1.3;
      this.mantleDur = 0.26;
      this.mantleT = 0.26;
      this.mantleDrop = false;
      this.grounded = false;
      this.vy = 0;
      this.velX = 0;
      this.velZ = 0;
      this.raiseT = Math.min(this.raiseT, 0.15);
      this.zipGripK = 0;
      this.d.audio.zipDetach(0.9, 0, 0);
      return;
    }
    if (z.kind === "balloon" && end === 1) {
      // top of the cable: launched into freefall (Space = chute, weapon out)
      this.detachZip(true, true);
      this.zipRiseT = 0.4;
      return;
    }
    const ground = Math.max(world.supportHeight(this.v1.x, this.v1.z, this.v1.y + 0.5), WATER_Y - 1.15);
    if (this.v1.y - ground < 1.4) {
      me.air = GROUND;
      me.zipActive = false;
      me.zipId = -1;
      me.zipT = 0;
      me.zipDir = 0;
      this.zipPrompt = null;
      me.pos.set(this.v1.x, ground, this.v1.z);
      this.grounded = true;
      this.vy = 0;
      this.velX = 0;
      this.velZ = 0;
      this.raiseT = Math.min(this.raiseT, 0.3);
    } else {
      this.detachZip(false, true);
    }
  }

  /** Riding a cable (air === ZIP): locked to the curve, free look, gun out after the stow beat. */
  private updateZipRide(dt: number, f: LocalFrame) {
    const me = this.me;
    const world = this.d.world;
    const z = world.zips[me.zipId];
    this.prevBodyPos.copy(me.pos);
    this.zipStowT = Math.max(0, this.zipStowT - dt);
    this.raiseT = damp(this.raiseT, 1, 12, dt);
    if (!z || !me.alive || me.downed || me.veh >= 0) {
      this.detachZip(false);
      return;
    }
    if (z.kind === "balloon" && !world.balloons[z.balloon]?.ready) {
      this.detachZip(false); // canopy shot away under you
      return;
    }
    // shot off the cable: a fresh wound knocks the rider loose (brief attach grace)
    if (me.hp < this.zipPrevHp - 0.5 && this.t - this.zipAttachAt > 0.25) {
      this.detachZip(false);
      return;
    }
    this.zipPrevHp = me.hp;
    if (z.kind === "ascender" && me.zipDir > 0 && me.zipT > 0.9 && this.d.input.consume("use") && !f.blocked) me.zipDir = -1; // rappel down
    if (this.d.input.consume("jump") && !f.blocked) {
      this.detachZip(true); // Space pops off anywhere along the line
      return;
    }
    const speed = me.zipDir > 0 ? z.speed : z.downSpeed;
    this.zipRideSpd = speed;
    me.zipT += (me.zipDir * speed * dt) / z.len;
    if (me.zipT >= 1) {
      this.zipArrive(z, 1);
      return;
    }
    if (me.zipT <= 0) {
      this.zipArrive(z, 0);
      return;
    }
    zipPointAt(z, me.zipT, this.v1);
    me.pos.set(this.v1.x, this.v1.y + Math.sin(this.t * 43 + me.zipId * 1.7) * 0.012, this.v1.z); // cable vibration hum
    me.yaw = this.yaw;
    me.pitch = this.pitch;
    me.speed = speed;
    me.zipActive = true;
    this.grounded = false;
    // camera lean: pendulum sway against the travel direction + look offset
    zipDirAt(z, me.zipT, this.v2);
    const travelYaw = Math.atan2(this.v2.x * me.zipDir, this.v2.z * me.zipDir);
    this.zipTiltK = clamp(wrapAngle(this.yaw - travelYaw) * 0.1, -0.13, 0.13) + Math.sin(this.t * 2.1 + me.zipId) * 0.012;
    this.zipPrompt = z.kind === "ascender" && me.zipDir > 0 && me.zipT > 0.9 ? `[${bindLabel("use")}] RAPPEL DOWN · [${bindLabel("jump")}] DETACH` : `[${bindLabel("jump")}] DETACH`;
    this.updateWeapons(dt, f);
  }

  private updateSkydive(dt: number, f: LocalFrame) {
    const me = this.me;
    this.prevBodyPos.copy(me.pos);
    this.d.input.sprintLocked = false;
    if (this.zipRiseT > 0) {
      // pop-off launch: a brief upward arc before the sink takes over
      this.zipRiseT -= dt;
      me.pos.y += 5.8 * Math.max(0, this.zipRiseT / 0.55) * dt;
    }
    // mid-air cable grab (jump-then-F onto an ascender/zipline/balloon line)
    this.updateZipTarget();
    if (this.d.input.consume("use") && !f.blocked && this.zipTargetId >= 0) {
      this.attachZip(this.d.world.zips[this.zipTargetId], this.zipTargetT);
      return;
    }
    const move = f.blocked ? { x: 0, y: 0 } : this.d.input.move();
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    me.yaw = this.yaw;
    me.speed = 0;
    this.chuteLock = Math.max(0, this.chuteLock - dt);
    if (this.d.input.consume("jump") && !f.blocked && me.air === FALL) {
      // Space deploys (and re-deploys after a cut); the snap plays on transition
      me.air = CHUTE;
      this.chuteLock = 0;
    }
    if (this.d.input.consume("crouch") && !f.blocked && me.air === CHUTE) {
      // C cuts the chute away and freefalls; Space reopens (Battle-royale-style)
      me.air = FALL;
      this.fallStartY = me.pos.y;
      this.chuteLock = 0.9;
      this.d.audio.chuteCut();
    }
    // pitch-driven dive/glide: near horizon = flat track, steep down = terminal dive
    const dive = me.air === FALL ? clamp((-this.pitch - 0.35) / 0.45, 0, 1) : 0;
    const wasFalling = me.air === FALL;
    // sink speed entering this frame (the landing frame itself is truncated by the ground)
    const sinkNow = Number.isNaN(this.fallY) || dt <= 0 ? 0 : Math.max(0, (this.fallY - me.pos.y) / dt);
    this.fallY = me.pos.y;
    const landed = descend(
      me, this.d.world, dt, fx * move.y - fz * move.x, fz * move.y + fx * move.x, dive,
      this.chuteLock > 0, { autoHeight: this.skyFall ? 18 : 0, vel: this.airVel },
    );
    this.checkBodyGlass(this.prevBodyPos, dt); // falling through a window shatters it on the way down
    this.airSink = sinkNow;
    this.airDive = dive;
    this.airAlt = landed ? 0 : Math.max(0, me.pos.y - this.d.world.supportHeight(me.pos.x, me.pos.z, me.pos.y));
    if (wasFalling && me.air === CHUTE) {
      // manual pull or the 18 m auto-deploy safety caught us: canopy snap + camera jolt
      this.chuteJoltT = 0.3;
      this.d.audio.chuteOpen();
    }
    if (landed) {
      // uncontrolled freefall above ~9 m bites on touchdown (host applies it);
      // parachute landings never reach here (wasFalling) and skydives are exempt
      if (wasFalling && this.fallStartY > 0 && !this.skyFall) {
        const fallH = this.fallStartY - me.pos.y;
        if (fallH > 9) {
          this.d.req({ k: "fallDmg", dmg: Math.min(150, Math.round((fallH - 9) * 9)) });
          this.shake = Math.max(this.shake, clamp((fallH - 9) / 14, 0.3, 0.85));
        }
      }
      this.fallStartY = 0;
      this.skyFall = false;
      me.landedAt = f.mt;
      this.fallY = Number.NaN;
      this.airVel.x = 0;
      this.airVel.z = 0;
      // touching down from a dive staggers you briefly; a chute landing barely does
      this.stagger = clamp((sinkNow - 4) / 10, 0, 0.85);
      this.grounded = true;
      this.vy = 0;
      this.pitch = -0.05;
      this.adsBlockT = 0.4;
      this.landDip = 1;
      this.d.effects.burst(me.pos, 0xb29d78, 18, 3, 0.1);
      this.d.audio.landHeavy();
      this.d.req({ k: "land" }); // host-authoritative infilLand fan-out (optimistic local FX above)
      this.d.input.consume("jump");
    }
    // freefall gunplay: the weapon is back in hand the moment the canopy is
    // gone (cut, or never deployed) — under canopy it stays stowed overhead
    if (me.air === FALL) this.updateWeapons(dt, f);
  }

  /** Critical-health tension: <=40 HP brings in ragged breathing, <25 HP a
   *  heartbeat, plus a world muffle; climbing back above 55 HP earns one long
   *  relieved exhale and clear audio again. Stops on death/knock (level 0). */
  private updateSurvivalFeel(dt: number) {
    const me = this.me;
    if (!this.lowHpOn && me.alive && !me.downed && me.hp <= 40) {
      this.lowHpOn = true;
      this.d.audio.setLowHp(true);
    } else if (this.lowHpOn && (!me.alive || me.downed)) {
      this.lowHpOn = false;
      this.d.audio.setLowHp(false);
    } else if (this.lowHpOn && me.hp > 55) {
      this.lowHpOn = false;
      this.d.audio.setLowHp(false);
      this.d.audio.breathRecover();
    }
    const lvl = this.lowHpOn && me.alive && !me.downed ? clamp((40 - me.hp) / 40, 0, 1) : 0;
    this.d.audio.lowHpBreath(this.lowHpOn ? 0.45 + lvl * 0.55 : 0);
    // under 25 HP: heartbeat joins the breathing, faster and louder as HP falls
    if (me.alive && !me.downed && me.hp < 25) {
      this.beatT -= dt;
      if (this.beatT <= 0) {
        const k = clamp((25 - me.hp) / 25, 0, 1);
        this.beatT = 0.95 - 0.4 * k;
        this.d.audio.heartbeat(0.5 + 0.5 * k);
      }
    } else {
      this.beatT = 0;
    }
  }

  /* -------------------------------------------------------------- vehicles */

  /** Nearest open seat index of a vehicle (closeness to its door point), -1 if none. */
  private openSeatFor(v: Vehicle, vi: number) {
    const me = this.me;
    const tmp = new THREE.Vector3();
    let best = -1;
    let bestD = Infinity;
    for (let s = 0; s < v.spec.seats.length; s++) {
      if (seatOccupant(this.d.actors, vi, s)) continue;
      v.seatWorld(s, 0, tmp);
      const n = v.doorNormal(s, this.v2);
      const d = Math.hypot(tmp.x + n.x * 0.9 - me.pos.x, tmp.z + n.z * 0.9 - me.pos.z);
      if (d < bestD) {
        bestD = d;
        best = s;
      }
    }
    return best;
  }

  private seatIsOpen(vi: number, seat: number) {
    return seat === this.me.seat || !seatOccupant(this.d.actors, vi, seat);
  }

  /** Tab cycles seats; Ctrl+1..4 jumps straight to one. (Plain 1/2 stay weapons.) */
  private handleSeatKeys(vi: number, v: Vehicle) {
    const input = this.d.input;
    const me = this.me;
    if (input.consume("inventory")) {
      // Tab is queued as "inventory"; the engine leaves it alone while riding
      for (let k = 1; k <= v.spec.seats.length; k++) {
        const idx = (me.seat + k) % v.spec.seats.length;
        if (idx !== me.seat && this.seatIsOpen(vi, idx)) {
          this.switchSeat(v, idx);
          return;
        }
      }
    }
    for (let s = 1; s <= 4; s++) {
      if (input.consume(`seat${s}` as Action)) {
        const idx = s - 1;
        if (idx < v.spec.seats.length && this.seatIsOpen(vi, idx)) this.switchSeat(v, idx);
      }
    }
  }

  private switchSeat(v: Vehicle, idx: number) {
    const me = this.me;
    if (v.seats[me.seat] === me.id) v.seats[me.seat] = -1; // release the old claim
    me.seat = idx;
    v.seats[idx] = me.id;
    this.leanToggle = false;
    this.leanAlpha = v.spec.seats[idx].arcHalf === Infinity ? 1 : 0;
    if (idx === 0) {
      me.yaw = v.yaw;
      this.yaw = v.yaw;
      this.pitch = 0;
      me.pos.copy(v.pos);
      this.d.audio.ignition();
      this.prevVehSpeed = 0;
      this.crashSfxT = 0;
    } else {
      v.seatWorld(idx, 0, me.pos);
      this.d.audio.swap();
    }
  }

  /**
   * In-vehicle tick. Seat 0 drives: the vehicle physics run here and the
   * driver actor carries the vehicle exactly like the old buggy did, so the
   * host/guest snapshot glue needs no special cases. Passengers stay seated
   * at their seat transform, aim in world space (clamped to their door arc),
   * and lean out with C (toggle) or by holding RMB.
   */
  private updateVehicle(dt: number, f: LocalFrame) {
    const me = this.me;
    const { input, audio } = this.d;
    const vi = me.veh;
    const v = this.d.vehicles[vi];
    if (!v) {
      me.veh = -1;
      me.seat = -1;
      return;
    }
    if (v.exploded) {
      this.forceExitVehicle();
      return;
    }
    this.handleSeatKeys(vi, v);
    if (me.veh < 0) return;
    if (input.consume("vehicle")) {
      this.exitVehicle();
      return;
    }

    if (me.seat === 0) {
      input.consume("jump"); // Space is the handbrake here, not a jump
      const move = f.blocked ? { x: 0, y: 0, sprint: false } : input.move();
      v.step(dt, move.y, move.x, input.jumpHeld());
      me.pos.copy(v.pos);
      me.yaw = v.yaw;
      me.pitch = 0;
      me.aiming = false;
      me.speed = v.speed;
      me.stance = 0;
      if (input.lookSource !== "mouse") this.yaw += wrapAngle(me.yaw - this.yaw) * Math.min(1, dt * 2);
      this.leanAlpha = 0;
      // engine note follows road speed (gears) + throttle load; tires screech on drift
      const spdNow = Math.abs(v.speed);
      const spdDrop = this.prevVehSpeed - spdNow;
      this.crashSfxT -= dt;
      if (spdDrop > 5 && this.crashSfxT <= 0) {
        audio.carCrash(Math.min(1, spdDrop / 14));
        this.crashSfxT = 0.7;
      }
      this.prevVehSpeed = spdNow;
      audio.engine(Math.min(1, v.speed / 19), 1, 0, 0, Math.max(0, move.y), v.kind);
      audio.screech(v.driftAmt, 1, 0, 0);
      audio.tireFlat(v.flatCount > 0 ? Math.min(1, v.speed / 14) * 0.95 : 0, 0);
    } else {
      const sd = v.spec.seats[me.seat];
      if (input.consume("crouch")) this.leanToggle = !this.leanToggle;
      const exposed = sd.arcHalf === Infinity;
      const leanTarget = exposed ? 1 : this.leanToggle || input.rmbHeld() ? 1 : 0;
      this.leanAlpha = damp(this.leanAlpha, leanTarget, 7, dt);
      if (!exposed) this.yaw = v.clampAimYaw(me.seat, this.yaw);
      // rig follows the seat out the door as the lean comes up
      v.seatWorld(me.seat, exposed ? 0 : 0.42 * this.leanAlpha, me.pos);
      const blend = v.yaw + wrapAngle(this.yaw - v.yaw) * this.leanAlpha;
      me.yaw += wrapAngle(blend - me.yaw) * Math.min(1, dt * 14);
      me.pitch = this.pitch * this.leanAlpha;
      me.speed = 0;
      me.stance = 0;
      me.aiming = exposed ? input.aiming() : this.leanAlpha > 0.5;
    }
  }

  /** True when nobody (teammate included) holds the driver's seat. */
  driverSeatOpen(vi: number) {
    return !seatOccupant(this.d.actors, vi, 0);
  }

  /**
   * Enter a vehicle — two distinct buttons, Warzone-style:
   *  - E ("vehicle" action): DRIVE — take the driver's seat (Seat 0). If a
   *    teammate already drives, E refuses with a hint instead of silently
   *    dumping you in the back like the old closest-seat rule did.
   *  - F ("use", via the interact chain): RIDE — closest open passenger seat.
   * An enemy holding Seat 0 blocks entry entirely — no hijacking.
   */
  private tryEnterVehicle(preferDriver: boolean) {
    const me = this.me;
    const vi = this.nearVehicle;
    const v = this.d.vehicles[vi];
    if (!v || v.exploded) return;
    const drv = seatOccupant(this.d.actors, vi, 0);
    if (drv && drv.teamId !== me.teamId) {
      this.d.say("DRIVER SEATED", "Can't hijack a vehicle with an enemy driver", "warn");
      this.d.audio.swap();
      return;
    }
    if (preferDriver && drv) {
      this.d.say("DRIVER SEATED", "Press F to ride as a passenger", "warn");
      this.d.audio.swap();
      return;
    }
    let seat = -1;
    if (preferDriver) {
      seat = 0;
    } else {
      // closest open passenger seat (never steal the driver's seat via F)
      const tmp = new THREE.Vector3();
      let bestD = Infinity;
      for (let s = 1; s < v.spec.seats.length; s++) {
        if (seatOccupant(this.d.actors, vi, s)) continue;
        v.seatWorld(s, 0, tmp);
        const n = v.doorNormal(s, this.v2);
        const d = Math.hypot(tmp.x + n.x * 0.9 - me.pos.x, tmp.z + n.z * 0.9 - me.pos.z);
        if (d < bestD) {
          bestD = d;
          seat = s;
        }
      }
      if (seat < 0 && !drv) seat = 0; // empty vehicle: F still gets you in (as driver)
    }
    if (seat < 0) return;
    me.veh = vi;
    me.seat = seat;
    v.seats[seat] = me.id;
    me.stance = 0;
    me.stanceT = 0;
    me.lean = 0;
    me.reload = -1;
    me.aiming = false;
    this.reloadT = 0;
    this.leanToggle = false;
    // consumables keep working in the vehicle, but silently: no FPP plate
    // "shield" or syringe in the TPP driving view (heal/UAV run as normal)
    if (this.plateT >= 0) {
      this.plateAnim.cancel();
      this.plateDriveT = 0;
    }
    this.stimVm.visible = false;
    this.aimT = 0;
    this.d.input.aimToggle = false;
    this.d.input.sprintLocked = false;
    if (seat === 0) {
      me.yaw = this.yaw = v.yaw;
      this.pitch = 0;
      me.pos.copy(v.pos);
      this.leanAlpha = 0;
      this.d.audio.ignition();
      this.prevVehSpeed = 0;
      this.crashSfxT = 0;
      this.d.audio.reload();
    } else {
      this.leanAlpha = v.spec.seats[seat].arcHalf === Infinity ? 1 : 0;
      v.seatWorld(seat, 0.42 * this.leanAlpha, me.pos);
      this.d.audio.swap();
    }
  }

  /**
   * E to exit: an ordered radial clearance probe — own door, opposite door,
   * rear, front, then the roof as a last resort — so stepping out flush
   * against a wall never clips the player into solid geometry.
   */
  private exitVehicle() {
    const me = this.me;
    const v = this.d.vehicles[me.veh];
    if (!v) {
      me.veh = -1;
      me.seat = -1;
      return;
    }
    const world = this.d.world;
    const sd = v.spec.seats[me.seat] ?? v.spec.seats[0];
    const c = Math.cos(v.yaw);
    const s = Math.sin(v.yaw);
    const doorX = v.spec.hitHalfW + 0.62;
    const endZ = v.spec.hitHalfL + 0.75;
    const cands: [number, number][] = [
      [sd.side * doorX, sd.z],
      [-sd.side * doorX, sd.z],
      [0, -endZ],
      [0, endZ],
    ];
    let placed = false;
    for (const [lx, lz] of cands) {
      const wx = v.pos.x + c * lx + s * lz;
      const wz = v.pos.z - s * lx + c * lz;
      const sup = world.supportHeight(wx, wz, v.pos.y + 2.2);
      if (sup < v.pos.y - 1.8 || sup > v.pos.y + 1.2) continue;
      if (!world.hasHeadroom(wx, wz, sup)) continue;
      const p = new THREE.Vector3(wx, sup, wz);
      const bx = p.x;
      const bz = p.z;
      world.moveCircle(p, 0, 0, 0.45, 1.8);
      if (Math.hypot(p.x - bx, p.z - bz) > 0.25) continue;
      me.pos.copy(p);
      placed = true;
      break;
    }
    if (!placed) me.pos.set(v.pos.x, v.pos.y + v.spec.hitH + 0.02, v.pos.z); // roof: gravity settles us
    const wasDriver = me.seat === 0;
    if (v.seats[me.seat] === me.id) v.seats[me.seat] = -1; // release the claim
    me.veh = -1;
    me.seat = -1;
    me.speed = 0;
    this.vy = 0;
    this.leanAlpha = 0;
    this.leanToggle = false;
    this.d.input.sprintLocked = false;
    if (wasDriver) {
      this.d.audio.engine(0, 0);
      this.d.audio.screech(0, 0);
      this.d.audio.tireFlat(0);
    }
    this.d.audio.carDoor();
    if (this.plateT >= 0) {
      this.plateAnim.start(true); // resume plating visibly now we're back in FPP
      this.plateDriveT = 0;
    }
    this.d.audio.swap();
  }

  /** Eject right now (explosion / host correction), probe-permitting. */
  forceExitVehicle() {
    if (this.me.veh >= 0) this.exitVehicle();
  }

  /** Host knockback impulse (roadkill tiers): world-space velocity shove. */
  knockback(x: number, y: number, z: number) {
    const me = this.me;
    if (!me.alive || me.veh >= 0) return;
    if (me.air === ZIP) this.detachZip(false); // blasts shake riders off the line
    this.velX += x;
    this.velZ += z;
    if (y > 0) this.vy = Math.max(this.vy, y);
    this.grounded = false;
  }

  /** Downed players crawl toward their team-mates. */
  /** 0..1 hold-F self-revive progress while downed with a kit, else -1 */
  get selfReviveProgress() {
    return this.me.downed && this.me.hasSelfRevive ? clamp(this.selfReviveT / 4, 0, 1) : -1;
  }

  private updateDowned(dt: number, f: LocalFrame) {
    const me = this.me;
    const { input, world } = this.d;
    input.sprintLocked = false;
    // Last Stand: hold F for 4.0s with a self-revive kit to get back up at 40 HP
    const reviving = me.hasSelfRevive && !f.blocked && input.useHeld();
    this.reviveVis = reviving;
    this.d.audio.setSelfRevive(reviving);
    me.reviveProg = reviving ? clamp(this.selfReviveT / 4, 0, 1) : 0;
    if (reviving) {
      this.selfReviveT += dt;
      if (this.selfReviveT >= 4) {
        this.selfReviveT = 0;
        me.downed = false;
        me.hasSelfRevive = false; // the kit is consumed
        me.lifeState = "alive";
        me.hp = 40;
        me.bleed = 0;
        me.bleedoutTimer = 0;
        me.revive = 0;
        this.reviveVis = false;
        this.d.audio.setSelfRevive(false);
        this.d.say("BACK UP", "Self-revive complete", "info");
        this.d.audio.heal();
      }
    } else this.selfReviveT = Math.max(0, this.selfReviveT - dt * 2);
    me.stance = 2;
    const move = f.blocked ? { x: 0, y: 0 } : input.move();
    const moving = Math.hypot(move.x, move.y);
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    if (moving > 0.05) {
      world.moveCircle(me.pos, (fx * move.y - fz * move.x) * 2.1 * dt, (fz * move.y + fx * move.x) * 2.1 * dt, 0.45, 0.7);
    }
    me.speed = moving > 0.05 ? 2.1 : 0;
    me.mx = moving > 0.05 ? move.x / moving : 0;
    me.mz = moving > 0.05 ? move.y / moving : 1;
    me.yaw = this.yaw;
    me.pitch = this.pitch;
    me.pos.y = world.getHeight(me.pos.x, me.pos.z);
    me.aiming = false;
    me.reload = -1;
  }

  /** Interactable door: within 2.6 m of its centre and inside the view cone
   *  (forward · to-door > 0.35). Centre-distance based, so the leaf's own
   *  collider can never block the [F] prompt or press. */
  /** Refresh F-key targets: unopened supply crates within 2.4 m (any facing)
   *  and the ground weapon under the crosshair within 3.4 m. */
  /**
   * Freight-train riding: refresh the mounted car from the moving support
   * surfaces, shove a standing player out of a passing car's volume, and
   * carry a rider by the car's exact per-tick deltaPos/deltaYaw (applied
   * before own movement, so aiming/shooting/reloading/sliding never drift).
   */
  private updateTrainCarry(dt: number) {
    const rig = this.d.train;
    if (!rig) return;
    const me = this.me;
    const world = this.d.world;
    const f = this.trainFrameTmp;
    // refresh mounted state from the support surfaces at the current position
    const sup = this.trainSupTmp;
    const onTrain = rig.supportAt(me.pos.x, me.pos.y, me.pos.z, sup);
    const staticG = world.supportHeight(me.pos.x, me.pos.z, me.pos.y);
    if (onTrain && sup.top >= staticG - 0.05) {
      this.trainCar = sup.car;
      this.trainLostT = 0;
    } else if (this.trainCar >= 0) {
      this.trainLostT += dt;
      if (this.trainLostT > 0.35) {
        // left the consist: keep pace with the train's velocity as we step off
        this.velX += this.trainVelX * 0.88;
        this.velZ += this.trainVelZ * 0.88;
        this.trainCar = -1;
        this.trainLostT = 0;
        this.trainVelX = 0;
        this.trainVelZ = 0;
      }
    }
    // side-swipe: shove a footing player out of a passing car's volume
    if (this.trainCar < 0 && rig.sim.speed > 0.5) {
      const loc = this.trainLocTmp;
      for (let car = 0; car < 5; car++) {
        trainCarLocal(rig.sim, car, me.pos.x, me.pos.y, me.pos.z, loc);
        if (Math.abs(loc.x) < 1.82 && Math.abs(loc.z) < CAR_LENGTHS[car] / 2 && loc.y > -0.8 && loc.y < 0.8) {
          rig.frame(car, f);
          const p = this.trainPtTmp;
          fromCarLocal(f, (loc.x >= 0 ? 1 : -1) * 1.82, loc.y, loc.z, p);
          me.pos.x = p.x;
          me.pos.z = p.z;
        }
      }
    }
    // exact deltaPos/deltaYaw carry for the mounted car
    if (this.trainCar >= 0) {
      rig.frame(this.trainCar, f);
      const prev = this.trainPrev[this.trainCar];
      if (this.trainPrevInit) {
        const dyaw = wrapAngle(f.yaw - prev.yaw);
        const rx = me.pos.x - prev.x, rz = me.pos.z - prev.z;
        const ca = Math.cos(dyaw), sa = Math.sin(dyaw);
        me.pos.x = f.x + rx * ca + rz * sa;
        me.pos.z = f.z - rx * sa + rz * ca;
        me.pos.y += f.y - prev.y;
        this.yaw += dyaw;
        me.yaw = this.yaw;
        const inv = 1 / Math.max(dt, 0.001);
        this.trainVelX = lerp(this.trainVelX, (f.x - prev.x) * inv, 0.3);
        this.trainVelZ = lerp(this.trainVelZ, (f.z - prev.z) * inv, 0.3);
      }
    }
    // refresh every car's previous frame for next tick's delta
    for (let car = 0; car < 5; car++) {
      rig.frame(car, f);
      const pf = this.trainPrev[car];
      pf.x = f.x; pf.y = f.y; pf.z = f.z; pf.yaw = f.yaw; pf.pitch = f.pitch;
    }
    this.trainPrevInit = true;
  }

  /** Locomotive strike impulse (host-validated): shove + hop off the player's feet. */
  trainKnock(dx: number, dz: number, power: number) {
    this.velX += dx * power;
    this.velZ += dz * power;
    if (this.me.air === FALL) {
      this.airVel.x += dx * power * 0.8;
      this.airVel.z += dz * power * 0.8;
    }
    if (this.grounded) this.vy = Math.max(this.vy, 3.4);
    this.grounded = false;
    this.stagger = Math.max(this.stagger, 0.45);
    this.trainCar = -1; // knocked clear of the consist
  }

  private updateInteractTargets() {
    this.crateTarget = -1;
    this.groundWepTarget = -1;
    this.trainTargetKind = "";
    this.trainTargetLabel = null;
    const me = this.me;
    const pk = this.d.pickups;
    if (!pk || !me.alive || me.downed || me.veh >= 0 || me.air !== GROUND) return;
    let bd = 2.4 * 2.4;
    for (const c of pk.crates) {
      if (c.open) continue;
      if (Math.abs(c.y - me.pos.y) > 2.2) continue;
      const dx = c.x - me.pos.x;
      const dz = c.z - me.pos.z;
      const dd = dx * dx + dz * dz;
      if (dd < bd) { bd = dd; this.crateTarget = c.id; }
    }
    this.aimBasis();
    bd = 3.4 * 3.4;
    for (const gw of pk.weapons.values()) {
      if (Math.abs(gw.y - me.pos.y) > 2.0) continue;
      const dx = gw.x - me.pos.x;
      const dz = gw.z - me.pos.z;
      const dd = dx * dx + dz * dz;
      if (dd >= bd) continue;
      const len = Math.sqrt(dd);
      if (len > 0.05 && (this.forward.x * dx + this.forward.z * dz) / len <= 0.78) continue;
      bd = dd;
      this.groundWepTarget = gw.id;
    }
    // freight-train levers + ammo station (only while aboard the consist)
    const rig = this.d.train;
    if (rig && this.trainCar >= 0) {
      const pt = this.trainPtTmp;
      let tbd = 2.7 * 2.7;
      const lever = (car: number, lx: number, ly: number, lz: number) => {
        rig.carPoint(car, lx, ly, lz, pt);
        const dx = pt.x - me.pos.x, dy = pt.y - me.pos.y, dz = pt.z - me.pos.z;
        return dx * dx + dy * dy + dz * dz;
      };
      const dHorn = lever(LEVER_HORN.car, LEVER_HORN.x, LEVER_HORN.y, LEVER_HORN.z);
      if (dHorn < tbd) { tbd = dHorn; this.trainTargetKind = "horn"; this.trainTargetLabel = `[${bindLabel("use")}] SOUND HORN`; }
      const dBrake = lever(LEVER_BRAKE.car, LEVER_BRAKE.x, LEVER_BRAKE.y, LEVER_BRAKE.z);
      if (dBrake < tbd) { tbd = dBrake; this.trainTargetKind = "brake"; this.trainTargetLabel = rig.sim.brake ? `[${bindLabel("use")}] RESUME TRAIN` : `[${bindLabel("use")}] BRAKE TRAIN`; }
      const dAmmo = lever(AMMO_LOCAL.car, AMMO_LOCAL.x, AMMO_LOCAL.y, AMMO_LOCAL.z);
      if (dAmmo < 3.0 * 3.0 && this.trainTargetKind === "") {
        this.trainTargetKind = "ammo";
        this.trainTargetLabel = `[${bindLabel("use")}] REFILL AMMO`;
      }
    }
  }

  /** True when the eye ray reaches the door centre without crossing a wall
   *  (centre-distance alone prompts/opens doors through thin walls). */
  private doorVisible(i: number) {
    const me = this.me;
    const d = this.d.world.doors[i];
    const eyeY = me.pos.y + eyeHeight(me.stanceT);
    const dx = d.x - me.pos.x;
    const dy = d.baseY + 1.2 - eyeY;
    const dz = d.z - me.pos.z;
    const total = Math.hypot(dx, dy, dz);
    if (total < 0.4) return true;
    const hit = this.d.world.raycast(
      this.v2.set(me.pos.x, eyeY, me.pos.z),
      this.v1.set(dx / total, dy / total, dz / total),
      total + 0.01, 0,
    );
    return hit >= total - 0.35;
  }

  doorTarget() {
    const me = this.me;
    this.aimBasis();
    let best = -1;
    let bd = 2.6 * 2.6;
    const doors = this.d.world.doors;
    for (let i = 0; i < doors.length; i++) {
      const d = doors[i];
      if (d.state === "broken") continue;
      const dx = d.x - me.pos.x;
      const dz = d.z - me.pos.z;
      const dd = dx * dx + dz * dz;
      if (dd >= bd) continue;
      const len = Math.sqrt(dd);
      if (len > 0.05 && (this.forward.x * dx + this.forward.z * dz) / len <= 0.35) continue;
      if (!this.doorVisible(i)) continue;
      bd = dd;
      best = i;
    }
    return best;
  }

  /** sprint/tac-sprint held right now (F on a shut door becomes a burst) */
  get sprintHeld() {
    return this.sprinting || this.tacSprint;
  }

  /** Jump toward a low wall and pull yourself up onto it. */
  private tryMantle(sprint = false) {
    const me = this.me;
    // Facade ladder: attach and let movement control the climb, like a
    // Warzone ladder, instead of a one-shot teleport over the parapet.
    this.ladderClimb = false;
    const lad = sprint ? null : this.d.world.ladderAt(me.pos.x, me.pos.z, me.pos.y);
    if (lad && -(Math.sin(this.yaw) * lad.nx + Math.cos(this.yaw) * lad.nz) > 0.1) {
      this.activeLadder = lad;
      this.ladderRungY = Math.floor((me.pos.y - lad.y0) / 0.42);
      me.pos.x = lad.x + lad.nx * 0.55;
      me.pos.z = lad.z + lad.nz * 0.55;
      this.velX = 0;
      this.velZ = 0;
      this.vy = 0;
      this.grounded = false;
      this.inspectT = 0;
      return true;
    }
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const origin = this.v1.set(me.pos.x, me.pos.y + 0.55, me.pos.z);
    const dir = this.v2.set(fx, 0, fz);
    const hit = this.d.world.raycastHit(origin, dir, 1.8);
    if (!hit || hit.thickness === Infinity) return false;
    const hitTop = hit.top;
    const hitT = hit.t;
    const rise = hitTop - me.pos.y;
    if (rise < 0.35 || rise > 1.55) return false;
    // waist-high cover only: the space above (y+1.55) must be clear to vault over it
    const hi = this.d.world.raycastHit(this.v1.set(me.pos.x, me.pos.y + 1.55, me.pos.z), dir, 1.8);
    if (hi && hi.thickness !== Infinity && hi.top > me.pos.y + 1.55) return false;
    // land just inside the face of whatever you grabbed
    const reach = hitT + 0.35;
    const lx = me.pos.x + fx * reach;
    const lz = me.pos.z + fz * reach;
    if (this.d.world.getHeight(lx, lz) > hitTop + 0.3) return false;
    // a window pane at the hit point means a window vault (0.26 s hop through
    // the opening, out to a balcony or a long drop), not a ledge-top mantle
    // onto the sill — even when the far side has open headroom
    const hx = me.pos.x + fx * hitT;
    const hz = me.pos.z + fz * hitT;
    const isWindow = this.d.world.glass.some(
      (p) => Math.abs(p.x - hx) < 1.0 && Math.abs(p.z - hz) < 1.0 && Math.abs(p.y - p.h / 2 - hitTop) < 0.4,
    );
    this.mantleFrom.copy(me.pos);
    if (!isWindow && this.d.world.hasHeadroom(lx, lz, hitTop)) {
      // land on top of the ledge
      this.mantleDur = MANTLE_TIME;
      this.mantleDrop = false;
      this.mantleArc = 0.4;
      this.mantleTo.set(lx, hitTop, lz);
    } else {
      // no headroom up here (e.g. a window sill under a lintel): climb through
      // the opening instead and land on the floor inside the room
      const inX = me.pos.x + fx * (hitT + 1.25);
      const inZ = me.pos.z + fz * (hitT + 1.25);
      const sup = this.d.world.supportHeight(inX, inZ, hitTop);
      if (sup > hitTop + 0.05 || !this.d.world.hasHeadroom(inX, inZ, sup)) return false;
      this.mantleDur = 0.26; // window vault: a snappy 0.26 s hop through the opening
      if (hitTop - sup > 1.2) {
        // long drop on the far side (2nd-floor window): vault out over the
        // sill and end the hop in freefall — chute-ready the next instant
        this.mantleArc = 0.55;
        this.mantleTo.set(me.pos.x + fx * (hitT + 0.95), hitTop, me.pos.z + fz * (hitT + 0.95));
        this.mantleDrop = true;
      } else {
        this.mantleArc = 0.9; // feet rise to sill height so the body passes through the opening
        this.mantleTo.set(inX, sup, inZ);
        this.mantleDrop = false;
      }
    }
    this.mantleT = this.mantleDur;
    this.inspectT = 0;
    this.vy = 0;
    this.grounded = false;
    this.d.audio.step(0.6);
    return true;
  }

  /** Dolphin dive: forward+down impulse off a slide or sprint; touchdown flows into a slide. */
  private dolphinDive() {
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    this.slideT = 0;
    this.slideHoldT = 0;
    this.diveT = 0.6;
    this.velX = fx * 12.5;
    this.velZ = fz * 12.5;
    // small launch pop so the dive actually arcs (forward + nose-down), then gravity slams it home
    this.vy = 3.2;
    this.grounded = false;
    this.me.stance = 0;
    this.d.audio.slide();
  }

  /**
   * Swept body-vs-glass check for this tick's movement segment: sprinting,
   * jumping, falling, sliding or mantling through a window shatters intact
   * panes on contact (never waits for a bullet), keeps ~88% momentum, kicks
   * the camera, and reports the break to the host like crateOpen. The pane
   * has no movement collider, so the opening is freely passable afterwards.
   */
  private checkBodyGlass(prev: THREE.Vector3, dt: number) {
    void dt;
    const me = this.me;
    if (!me.alive || me.downed || me.veh >= 0) return;
    const hits = this.d.world.sweepBodyGlass(prev.x, prev.y, prev.z, me.pos.x, me.pos.y, me.pos.z, 0.45, bodyHeight(me.stanceT));
    if (!hits.length) return;
    const dx = me.pos.x - prev.x;
    const dy = me.pos.y - prev.y;
    const dz = me.pos.z - prev.z;
    const len = Math.hypot(dx, dy, dz);
    const dir = len > 1e-4
      ? new THREE.Vector3(dx / len, dy / len, dz / len)
      : new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    for (const hit of hits) {
      const stage = this.d.world.hitGlassPane(hit.i, { u: hit.u, v: hit.v, body: true });
      if (stage !== "broken") continue;
      const pane = this.d.world.glass[hit.i];
      this.d.effects.shardBurst(hit.point, dir);
      this.d.effects.splinters(hit.point, dir, false); // mullion cross shatters too
      this.d.effects.dropGlitter(hit.point, pane.y - pane.h / 2);
      this.d.effects.puff(hit.point, 0xe8f4ff, 0.8, 0.45, 0.2, 0.55, 1.5);
      this.velX *= 0.88;
      this.velZ *= 0.88;
      this.vy *= 0.92;
      this.shake = Math.max(this.shake, 0.16); // micro camera punch
      this.d.audio.glass(1, 0);
      this.d.req({ k: "glass", i: hit.i, u: hit.u, v: hit.v, body: true, dir: [dir.x, dir.y, dir.z] });
      break; // one pane per tick; a second pane in the path goes next tick
    }
  }

  private updateMovement(dt: number, f: LocalFrame) {
    const me = this.me;
    this.prevBodyPos.copy(me.pos);
    const { input, world, audio, vehicles } = this.d;
    const move = f.blocked ? { x: 0, y: 0, sprint: false } : input.move();
    const moving = Math.hypot(move.x, move.y);
    this.strafeK = damp(this.strafeK, clamp(move.x, -1, 1), 8, dt);
    const crouchPressed = input.consume("crouch");
    const sprintEdge = input.takeSprintEdge();
    if (input.consume("prone")) me.stance = me.stance === 2 ? 0 : 2;
    let jump = input.consume("jump") && !f.blocked;

    // Warzone-style facade ladders: face one, hold W to attach and climb,
    // hold S to descend, Space to jump away, and W at the top to mantle over.
    if (this.activeLadder) {
      const lad = this.activeLadder;
      if (jump) {
        this.activeLadder = null;
        me.pos.x += lad.nx * 0.85;
        me.pos.z += lad.nz * 0.85;
        this.velX = lad.nx * 2.5;
        this.velZ = lad.nz * 2.5;
        this.vy = MOVE.jumpVel * 0.8;
        this.grounded = false;
        this.fallStartY = me.pos.y;
      } else if (crouchPressed) {
        this.activeLadder = null;
        me.pos.x += lad.nx * 0.35;
        me.pos.z += lad.nz * 0.35;
        this.grounded = false;
        this.vy = -1;
      } else {
        const vertical = clamp(move.y, -1, 1);
        const speed = 2.8;
        me.pos.x = lad.x + lad.nx * 0.55;
        me.pos.z = lad.z + lad.nz * 0.55;
        me.pos.y = clamp(me.pos.y + vertical * speed * dt, lad.y0, lad.y1 + 0.12);
        me.stance = 0;
        me.speed = Math.abs(vertical) * speed;
        this.velX = 0;
        this.velZ = 0;
        this.vy = 0;
        this.grounded = false;
        this.inspectT = 0;

        const rung = Math.floor((me.pos.y - lad.y0) / 0.42);
        if (rung !== this.ladderRungY && Math.abs(vertical) > 0.05) {
          this.ladderRungY = rung;
          this.d.audio.step(Math.abs(vertical) * 0.42);
        }

        if (me.pos.y >= lad.y1 - 0.08 && vertical > 0.15) {
          const world = this.d.world;
          let landing = false;
          let landX = 0;
          let landY = lad.y1;
          let landZ = 0;
          for (const inset of [0.95, 1.35, 1.75, 2.2, 2.7, 3.3, 4.0]) {
            let lx = lad.x - lad.nx * inset;
            let lz = lad.z - lad.nz * inset;
            const distance = Math.hypot(lx, lz);
            if (distance > PLAY_RADIUS) {
              lx *= PLAY_RADIUS / distance;
              lz *= PLAY_RADIUS / distance;
            }
            const support = world.supportHeight(lx, lz, lad.y1);
            if (Math.abs(support - lad.y1) > 0.4 || !world.hasHeadroom(lx, lz, support)) continue;
            const probe = this.mantleProbe.set(lx, support, lz);
            world.moveCircle(probe, 0, 0, 0.45, bodyHeight(0));
            if (Math.hypot(probe.x - lx, probe.z - lz) > 0.06) continue;
            landing = true;
            landX = lx;
            landY = support;
            landZ = lz;
            break;
          }
          if (landing) {
            this.activeLadder = null;
            this.mantleFrom.copy(me.pos);
            this.mantleMid.set(lad.x + lad.nx * 0.55, lad.y1, lad.z + lad.nz * 0.55);
            this.mantleTo.set(landX, landY, landZ);
            this.mantleArc = 1.15;
            this.mantleDur = MANTLE_TIME;
            this.mantleDrop = false;
            this.ladderClimb = true;
            this.ladderRung = -1;
            this.mantleT = this.mantleDur;
            this.grounded = false;
          } else {
            me.pos.y = lad.y1 - 0.08;
          }
        } else if (me.pos.y <= lad.y0 + 0.06 && vertical < -0.15) {
          this.activeLadder = null;
          me.pos.y = lad.y0;
          this.grounded = true;
          this.vy = 0;
        }
      }
      me.mx = 0;
      me.mz = clamp(move.y, -1, 1);
      me.yaw = this.yaw;
      me.pitch = this.pitch;
      return;
    }

    if (this.grounded && moving > 0.05 && move.y > 0.25) {
      const lad = world.ladderAt(me.pos.x, me.pos.z, me.pos.y);
      if (lad && -(Math.sin(this.yaw) * lad.nx + Math.cos(this.yaw) * lad.nz) > 0.1) {
        this.activeLadder = lad;
        this.ladderRungY = Math.floor((me.pos.y - lad.y0) / 0.42);
        me.pos.x = lad.x + lad.nx * 0.55;
        me.pos.z = lad.z + lad.nz * 0.55;
        this.velX = 0;
        this.velZ = 0;
        this.vy = 0;
        this.grounded = false;
        this.inspectT = 0;
        me.stance = 0;
        me.mx = 0;
        me.mz = clamp(move.y, -1, 1);
        me.yaw = this.yaw;
        me.pitch = this.pitch;
        return;
      }
    }

    // sprinting builds into a tac-sprint; once cancelled it stays off until the weapon is raised
    // the cancel must also survive while aim/fire stays held — otherwise sprint re-engages
    // the instant sprint-out expires (before ADS can rise) and the two loop forever
    if (!move.sprint || move.y < 0.4 || (this.reloadT <= 0 && this.sprintOut <= 0 && !input.aiming() && !input.firing())) this.sprintCancel = false;
    this.sprinting = !this.sprintCancel && move.sprint && move.y > 0.4 && this.aimT < 0.5 && this.heal < 0 && !this.firing && me.stance === 0 && this.slideT <= 0;
    this.sprintTime = this.sprinting ? this.sprintTime + dt : 0;
    // double-tap Shift engages tactical sprint immediately; otherwise it builds up while sprinting
    if (input.takeDoubleTapSprint() && this.sprinting) this.sprintTime = Math.max(this.sprintTime, MOVE.tacEngageTime);
    // auto tactical sprint: sprinting engages tac right away (setting, default on)
    if (input.autoTacEnabled && this.sprinting) this.sprintTime = Math.max(this.sprintTime, MOVE.tacEngageTime);
    this.tacSprint = this.sprinting && this.sprintTime >= MOVE.tacEngageTime && !this.tacExhausted && this.stamina > 0.01; // plating no longer breaks tac-sprint (plate-chaining while sprinting)
    // stamina: tac-sprint drains it; it refills after a short delay, and an emptied bar
    // must recover to tacResumeAt before tac-sprint works again
    this.stamDelay = Math.max(0, this.stamDelay - dt);
    if (this.tacSprint) {
      this.stamina = Math.max(0, this.stamina - dt / MOVE.tacDuration * (this.loadout.perks[0] === "marathon" ? 1 / 1.8 : 1));
      this.stamDelay = MOVE.staminaRegenDelay;
      // latch exhaustion at the cutoff (not exactly 0) so the bar can't flicker around empty
      if (this.stamina <= 0.01) {
        this.stamina = 0;
        this.tacExhausted = true;
      }
    } else if (this.stamDelay <= 0 && this.stamina < 1) {
      this.stamina = Math.min(1, this.stamina + dt / MOVE.staminaRegenTime);
      if (this.tacExhausted && this.stamina >= MOVE.tacResumeAt) this.tacExhausted = false;
    }
    if (this.sprinting) me.stance = 0;
    if (this.sprinting || this.tacSprint) { this.inspectT = 0; this.reloadT = 0; } // sprinting cancels a reload
    // (sprinting into a shut door no longer bursts it by touch — press F at
    // a sprint to breach deliberately; see the use-key door handling below)
    // weapon lowers while sprinting and raises afterwards
    this.raiseT = damp(this.raiseT, this.sprinting ? 0 : 1, 10, dt);
    this.sprintOut = Math.max(0, this.sprintOut - dt);
    this.slideCd = Math.max(0, this.slideCd - dt);
    this.diveT = Math.max(0, this.diveT - dt);
    this.diveK = damp(this.diveK, this.diveT > 0 && !this.grounded ? 1 : 0, 10, dt);
    this.adsBlockT = Math.max(0, this.adsBlockT - dt);

    // mantle animation locks movement
    if (this.mantleT > 0) {
      this.mantleT -= dt;
      const k = smooth(clamp(1 - Math.max(0, this.mantleT) / this.mantleDur, 0, 1));
      if (this.ladderClimb) {
        // phase A (k<0.62): move to the ladder line and rise the FULL height
        // in 0.42 m rung steps (soft catch per rung + grip sound); only then
        // phase B steps over the parapet — the old path cut diagonally
        // through the parapet/wall because Y lagged the horizontal step-over
        const ka = smooth(clamp(k / 0.62, 0, 1));
        const kx = smooth(clamp((k - 0.62) / 0.38, 0, 1));
        me.pos.x = lerp(lerp(this.mantleFrom.x, this.mantleMid.x, ka), this.mantleTo.x, kx);
        me.pos.z = lerp(lerp(this.mantleFrom.z, this.mantleMid.z, ka), this.mantleTo.z, kx);
        const riseTotal = Math.max(0.01, this.mantleTo.y - this.mantleFrom.y);
        const rungP = (ka * riseTotal) / 0.42;
        const rungIdx = Math.floor(rungP);
        if (rungIdx !== this.ladderRung) {
          this.ladderRung = rungIdx;
          if (rungIdx > 0 && this.mantleT > 0.1) this.d.audio.step(0.45);
        }
        const rungY = this.mantleFrom.y + (rungIdx + smooth(rungP - rungIdx)) * 0.42;
        me.pos.y = Math.min(rungY, this.mantleTo.y) + Math.sin(kx * Math.PI) * this.mantleArc;
      } else {
        me.pos.lerpVectors(this.mantleFrom, this.mantleTo, k);
        me.pos.y += Math.sin(k * Math.PI) * this.mantleArc; // arc over the sill instead of clipping through it
      }
      me.speed = 0;
      if (this.mantleT <= 0) {
        this.ladderClimb = false;
        this.ladderRung = -1;
        if (this.mantleDrop) {
          // window exit over a long drop: release into freefall (Space = chute)
          this.mantleDrop = false;
          this.grounded = false;
          this.vy = -0.5;
          me.air = FALL;
          this.fallStartY = me.pos.y;
        } else {
          this.grounded = true;
          this.vy = 0;
        }
        this.mantleDur = MANTLE_TIME;
      }
      this.checkBodyGlass(this.prevBodyPos, dt); // vaulting through a closed window still shatters it
      return;
    }

    // slide: tap C while moving fast. Double-tap C (press again mid-slide), hold C
    // through a slide, or press C mid-air at speed -> dolphin dive.
    if (crouchPressed) {
      if (this.slideT > 0 && this.diveT <= 0) {
        // C mid-slide: crisp cancel back into the sprint (holding C still dives)
        this.slideT = 0;
        this.slideCd = 0.4;
        me.stance = 0;
      } else if (!this.grounded && this.diveT <= 0 && me.speed > 7) {
        this.dolphinDive();
      } else if (this.slideT <= 0 && this.slideCd <= 0 && this.grounded && me.speed > 6.2 && me.stance === 0) {
        this.slideT = MOVE.slideDuration;
        this.slideElapsed = 0;
        this.slideHoldT = 0;
        this.slideRollDir = move.x < -0.05 ? -1 : 1;
        this.slideYaw = this.yaw;
        this.inspectT = 0;
        me.stance = 1;
        audio.slide();
      } else me.stance = me.stance === 1 ? 0 : 1;
    }
    if (this.slideT > 0) {
      this.slideT -= dt;
      this.slideElapsed += dt;
      // exponential friction decay: fast burst that bleeds off smoothly
      const slideSpeed = Math.max(MOVE.slideEndSpeed, MOVE.slideStartSpeed * Math.exp(-MOVE.slideFriction * (this.loadout.perks[0] === "marathon" ? 0.62 : 1) * this.slideElapsed));
      world.moveCircle(me.pos, Math.sin(this.slideYaw) * slideSpeed * dt, Math.cos(this.slideYaw) * slideSpeed * dt, 0.45, 1.3);
      me.speed = slideSpeed;
      this.velX = Math.sin(this.slideYaw) * slideSpeed;
      this.velZ = Math.cos(this.slideYaw) * slideSpeed;
      // kicked-up dust trail
      this.dustT -= dt;
      if (this.dustT <= 0) {
        this.dustT = 0.045;
        this.d.effects.burst(me.pos, 0xb29d78, 3, 1.1, 0.09);
      }
      // holding C through the slide turns it into a dolphin dive
      if (input.crouchHeld()) {
        this.slideHoldT += dt;
        if (this.slideHoldT > 0.35 && this.diveT <= 0) this.dolphinDive();
      } else this.slideHoldT = 0;
      if (jump) {
        // slide-cancel into a hop
        this.slideT = 0;
        this.slideCd = SLIDE_CD;
        me.stance = 0;
        this.vy = MOVE.slideHopVel;
        this.grounded = false;
        jump = false;
      } else if (sprintEdge) {
        // slide-cancel straight back into a sprint, keeping momentum
        this.slideT = 0;
        this.slideCd = 0.4;
        me.stance = 0;
      } else if (this.slideT <= 0) {
        this.slideCd = SLIDE_CD;
        me.stance = 0;
      }
    }

    this.stagger = Math.max(0, this.stagger - dt * 1.5);
    let speed = me.stance === 2 ? MOVE.proneSpeed : me.stance === 1 ? MOVE.crouchSpeed : this.aimT > 0.5 ? MOVE.adsSpeed : this.tacSprint ? MOVE.tacSprint : this.sprinting ? MOVE.sprint : MOVE.walk;
    if (this.loadout.perks[0] === "marathon" && me.stance === 1) speed *= 1.25; // MARATHON crouch pace
    if (this.silentT > 0 && (this.sprinting || this.tacSprint)) speed *= 1.12; // SILENT STEP ghost pace
    speed *= this.aimT > 0.5 ? WEAPONS[me.weapon].adsStrafeMult : WEAPONS[me.weapon].moveSpeedMult;
    if (this.aimT > 0.5 && me.stance === 0) speed = clamp(speed, 3.0, 3.5); // ADS strafe band (weapon-scaled)
    if (this.stimT > 0) speed *= 1.1; // combat-stim burst (+10% for 2.5 s)
    if (f.mt < me.stunUntil) speed *= 0.45; // Stun Grenade: -55% move
    if (f.mt < me.gasUntil) speed *= 0.65; // Tear Gas: -35% speed
    speed = Math.min(speed, MOVE.maxSprint); // hard cap incl. SILENT STEP/MARATHON/stim: never near the 17.5 m/s freight
    // wading: waist-deep river/pool/stream water drags the pace down
    const wade = world.wadeDepth(me.pos.x, me.pos.z, me.pos.y);
    if (wade > 0.12) speed *= wade > 0.55 ? 0.55 : 0.74;
    if (this.heal >= 0) speed = Math.min(speed, 2);
    if (this.stagger > 0.01) speed *= 1 - Math.min(0.9, this.stagger);
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const px = me.pos.x;
    const pz = me.pos.z;
    if (this.slideT <= 0) {
      // velocity-based movement: linear accel/decel (58/42 m/s²) toward the wish
      // velocity; airborne keeps momentum with gentler blending (dolphins stay ballistic)
      const airK = this.grounded ? 1 : MOVE.airControl;
      const wishX = (fx * move.y - fz * move.x) * speed * airK;
      const wishZ = (fz * move.y + fx * move.x) * speed * airK;
      const rate = this.diveT > 0 ? 3 : this.grounded ? (moving > 0.05 ? MOVE.groundAccel : MOVE.groundDecel) : MOVE.airAccel;
      const ddx = wishX - this.velX;
      const ddz = wishZ - this.velZ;
      const len = Math.hypot(ddx, ddz);
      const step = rate * dt;
      if (len <= step || len === 0) {
        this.velX = wishX;
        this.velZ = wishZ;
      } else {
        this.velX += (ddx / len) * step;
        this.velZ += (ddz / len) * step;
      }
      {
        let mx = this.velX * dt;
        let mz = this.velZ * dt;
        if (this.lungeT > 0) {
          this.lungeT -= dt;
          const rem = Math.hypot(this.lungeX, this.lungeZ);
          if (rem > 0.001) {
            const sp = Math.min(11, rem * 11) * dt; // ~11 m/s surge, easing into the stop point
            const step = Math.min(sp, rem);
            const ux = (this.lungeX / rem) * step;
            const uz = (this.lungeZ / rem) * step;
            this.lungeX -= ux;
            this.lungeZ -= uz;
            mx += ux;
            mz += uz;
          }
          if (rem <= 0.02) this.lungeT = 0;
        }
        world.moveCircle(me.pos, mx, mz, 0.45, bodyHeight(me.stance));
      }
    }
    if (this.slideT <= 0) me.speed = dt > 0 ? Math.hypot(me.pos.x - px, me.pos.z - pz) / dt : 0;
    // anti-wedge failsafe: holding into a wall at ~zero speed only matters if
    // the capsule is actually INSIDE geometry (a mantle-path clip, a vehicle
    // overlap, a knockback into a too-narrow pocket) — depenetration-probe
    // and hop to the nearest free, supported spot instead of sealing the
    // camera inside a mesh forever. Wall-hugging probes clean (~0), so
    // ordinary cover play never triggers this.
    if (me.veh < 0 && me.air === GROUND && !me.downed && !f.blocked && this.mantleT <= 0 && this.slideT <= 0) {
      if (moving > 0.1 && this.grounded && me.speed < 0.4) this.stuckT += dt;
      else this.stuckT = 0;
      if (this.stuckT > 0.6) {
        this.stuckT = 0;
        const probe = this.mantleProbe;
        const embeddedAt = (x: number, y: number, z: number) => {
          probe.set(x, y, z);
          world.moveCircle(probe, 0, 0, 0.45, bodyHeight(me.stanceT));
          return Math.hypot(probe.x - x, probe.z - z);
        };
        if (embeddedAt(me.pos.x, me.pos.y, me.pos.z) > 0.18) {
          let placed = false;
          for (const up of [0.55, 1.05]) {
            if (placed) break;
            const sup = world.supportHeight(me.pos.x, me.pos.z, me.pos.y + up);
            if (Math.abs(sup - (me.pos.y + up)) > 0.45) continue;
            if (embeddedAt(me.pos.x, sup, me.pos.z) < 0.06 && world.hasHeadroom(me.pos.x, me.pos.z, sup)) {
              me.pos.set(me.pos.x, sup, me.pos.z);
              placed = true;
            }
          }
          for (const dist of [0.7, 1.2, 1.9, 2.8]) {
            if (placed) break;
            for (let k = 0; k < 8 && !placed; k++) {
              const ang = (k / 8) * Math.PI * 2;
              const cx = me.pos.x + Math.sin(ang) * dist;
              const cz = me.pos.z + Math.cos(ang) * dist;
              const sup = world.supportHeight(cx, cz, me.pos.y);
              if (sup < me.pos.y - 1.4 || sup > me.pos.y + 0.7) continue;
              if (embeddedAt(cx, sup, cz) < 0.06 && world.hasHeadroom(cx, cz, sup)) {
                me.pos.set(cx, sup, cz);
                placed = true;
              }
            }
          }
          if (placed) { this.velX = 0; this.velZ = 0; this.vy = 0; }
        }
      }
    }
    me.mx = moving > 0.05 ? move.x / moving : 0;
    me.mz = moving > 0.05 ? move.y / moving : 1;
    me.yaw = this.yaw;
    me.pitch = this.pitch;
    const leanRaw = me.stance < 2 && !f.blocked ? input.lean() : 0;
    if (leanRaw !== 0) {
      // lean toward the wall until your head nearly touches it, then stop —
      // fading out early would kill peeking around the very cover you're hugging
      const side = leanRaw > 0 ? 1 : -1;
      this.v1.set(-Math.cos(this.yaw) * side, 0, Math.sin(this.yaw) * side);
      const origin = this.v2.set(me.pos.x, me.pos.y + eyeHeight(me.stanceT), me.pos.z);
      const hit = world.raycast(origin, this.v1, 0.9, 0);
      me.lean = leanRaw * clamp((hit - 0.12) / 0.45, 0, 1);
    } else me.lean = 0;

    // redeploy: off a roof or ledge, SPACE opens the chute again
    if (jump && this.canRedeploy) {
      me.air = CHUTE;
      this.airVel.x = this.velX;
      this.airVel.z = this.velZ;
      this.velX = this.velZ = this.vy = 0;
      this.slideT = 0;
      this.fallY = Number.NaN;
      this.chuteLock = 0;
      this.chuteJoltT = 0.3;
      this.d.audio.chuteOpen();
      return;
    }
    if (jump && this.grounded && this.stagger < 0.3) {
      if (!this.tryMantle()) {
        this.vy = MOVE.jumpVel;
        this.grounded = false;
        this.fallStartY = me.pos.y;
      }
    } else if (jump && !this.grounded && this.vy > -3 && this.mantleT <= 0) {
      // grab a ledge mid-jump instead of sailing past it
      this.tryMantle();
    } else if (!jump && this.grounded && this.mantleT <= 0 && this.sprintHeld && this.stagger < 0.3 && Math.hypot(this.velX, this.velZ) > 5.5) {
      // sprinting straight at a window sill or low cover vaults clean through
      this.tryMantle(true);
    }
    this.vy -= (this.vy > 0 ? MOVE.gravityUp : MOVE.gravityDown) * dt; // heavier fall than rise
    me.pos.y += this.vy * dt;
    let ground = Math.max(world.supportHeight(me.pos.x, me.pos.z, me.pos.y), WATER_Y - 1.15); // wade, never sink
    // moving-train surfaces (floors, roofs, crate tops, boarding ramp) plus interior ceilings
    if (this.d.train) {
      const sup = this.trainSupTmp;
      if (this.d.train.supportAt(me.pos.x, me.pos.y, me.pos.z, sup)) {
        if (sup.top > ground) ground = sup.top;
        if (sup.ceiling < Infinity && me.pos.y > sup.ceiling - 1.72) {
          me.pos.y = sup.ceiling - 1.72;
          if (this.vy > 0) this.vy = 0;
        }
      }
    }
    if (me.pos.y <= ground || (this.grounded && this.vy <= 0 && me.pos.y - ground < 0.45)) {
      if (!this.grounded && this.vy < -4) audio.land();
      if (!this.grounded) {
        this.adsBlockT = 0.4;
        this.landDip = 1;
        this.stagger = Math.max(this.stagger, clamp((-this.vy - 7) / 18, 0, 0.5));
        if (this.diveT > 0) {
          // dolphin-dive touchdown: thud straight into a momentum slide
          this.diveT = 0;
          audio.land();
          this.d.effects.burst(me.pos, 0xb29d78, 14, 2.4, 0.1);
          if (Math.hypot(this.velX, this.velZ) > 5) {
            this.slideT = 0.75;
            this.slideElapsed = 0;
            this.slideHoldT = 0;
            this.slideYaw = Math.atan2(this.velX, this.velZ);
            me.stance = 1;
            audio.slide();
          }
        }
      }
      me.pos.y = ground;
      this.vy = 0;
      this.grounded = true;
      this.fallStartY = 0;
    } else this.grounded = false;

    // solid car-local hulls: walls/ends/nose push the capsule out every frame
    // (doorways, window slots and the caboose ramp stay clean gaps)
    if (this.d.train) {
      const tw = this.trainPtTmp;
      if (collideTrainWalls(this.d.train.sim, me.pos.x, me.pos.y, me.pos.z, me.stance === 2 ? 0.48 : 0.38, bodyHeight(me.stanceT), tw)) {
        me.pos.x = tw.x;
        me.pos.z = tw.z;
      }
    }

    // walked/jumped off a tall edge: once clear of the takeoff point this is
    // a real freefall — chute rules + fall damage take over (updateSkydive)
    if (!this.grounded && me.air === GROUND && this.vy < -2) {
      if (this.fallStartY <= 0) this.fallStartY = me.pos.y;
      if (this.fallStartY - me.pos.y > 1.4) {
        me.air = FALL;
        this.airVel.x = this.velX;
        this.airVel.z = this.velZ;
        this.fallY = me.pos.y;
      }
    }

    if (this.grounded && me.speed > 1 && me.stance < 2 && this.slideT <= 0) {
      this.step += me.speed * dt;
      if (this.step > (this.tacSprint ? 2.7 : this.sprinting ? 2.4 : 1.9)) {
        this.step = 0;
        if (this.silentT <= 0) {
          audio.step(me.stance === 1 ? 0.4 : 1, 0, this.tacSprint ? 1.25 : this.sprinting ? 1.08 : 0.92, !world.isInside(me.pos.x, me.pos.z), wade > 0.12);
          if (world.nearestShatteredGlass(me.pos.x, me.pos.z) < 1.4) audio.glassTick(0.8, 0);
        }
      }
    }

    // interaction targets: supply crates by proximity, ground weapons by aim
    this.updateInteractTargets();
    this.throwBackActive = !f.blocked && me.veh < 0 && !!this.d.grenades && this.d.grenades.findThrowback(me.pos, me.id) >= 0;
    if (!this.throwHold) this.cookK = damp(this.cookK, 0, 8, dt);
    this.gasVisionK = damp(this.gasVisionK, f.mt < me.gasUntil ? 1 : 0, 6, dt);
    this.stimFlashK = Math.max(0, this.stimFlashK - dt * 1.6);
    if (f.mt < me.gasUntil) {
      this.coughT -= dt;
      if (this.coughT <= 0) { this.coughT = 1.15; this.d.audio.cough(); }
    }
    if (f.mt < me.stunUntil) this.shake = Math.max(this.shake, 0.14); // double-vision jolt
    this.updateZipTarget();
    vehicles.forEach((v, i) => {
      if (!v.exploded && v.pos.distanceTo(me.pos) < 3.4 && this.openSeatFor(v, i) >= 0) this.nearVehicle = i;
    });
    if (input.consume("vehicle") && !f.blocked && this.nearVehicle >= 0 && this.aimT < 0.35) {
      // E = DRIVE (driver's seat), F = RIDE passenger (see tryEnterVehicle).
      // The aim gate keeps a lean-peek (held E while ADS) from climbing in.
      this.tryEnterVehicle(true);
    }
    if (input.consume("use") && !f.blocked) {
      if (this.tryThrowback()) {
        // snatched a live frag — F consumed by the throw-back
      } else if (this.tryC4DoubleTap()) {
        // double-tap F detonated a placed Remote C4
      } else if (this.zipTargetId >= 0) {
        this.attachZip(world.zips[this.zipTargetId], this.zipTargetT);
      } else if (this.trainTargetKind === "horn") {
        this.d.req({ k: "trainHorn" });
      } else if (this.trainTargetKind === "brake") {
        this.d.req({ k: "trainBrake" });
      } else if (this.trainTargetKind === "ammo") {
        this.d.req({ k: "trainAmmo" });
      } else if (this.nearCrateId >= 0) {
        this.d.req({ k: "crateUse", id: this.nearCrateId }); // Munitions Crate refill (host grants once)
      } else if (this.groundWepTarget >= 0) {
        const att = this.attachments[me.weapon];
        this.d.req({ k: "swapWep", id: this.groundWepTarget, atts: [att.optic, att.muzzle, att.mag] });
      } else if (this.crateTarget >= 0) {
        this.d.req({ k: "openCrate", id: this.crateTarget }); // host validates the range, then fountains the loot
      } else if (this.nearVehicle >= 0) {
        this.tryEnterVehicle(false); // F = ride passenger (E = drive, handled above)
      } else {
        const di = this.doorTarget();
        if (di >= 0) {
          const door = world.doors[di];
          this.d.door(di);
          audio.doorCreak(door.open ? 0.5 : 0.85, 0, door.steel);
        }
      }
    }
    // Sprint door-bash: at speed (> 5.5 m/s — sprint, tac-sprint or slide),
    // a shut door within 1.25 m in your path bursts wide with no slowdown
    // and no F press; walked-up doors stay manual ([F]).
    if (me.veh < 0 && me.alive && me.air === GROUND && !me.downed) {
      const spd = Math.hypot(this.velX, this.velZ);
      if (spd > 5.5) {
        const di = world.nearDoor(me.pos.x, me.pos.z, 1.25);
        if (di >= 0 && (di !== this.autoDoorIdx || this.t - this.autoDoorAt > 0.8)) {
          const door = world.doors[di];
          if (door.state === "closed") {
            const dx = door.x - me.pos.x;
            const dz = door.z - me.pos.z;
            const len = Math.hypot(dx, dz) || 1;
            if ((this.velX * dx + this.velZ * dz) / (len * spd) > 0.3 && this.doorVisible(di)) {
              this.autoDoorIdx = di;
              this.autoDoorAt = this.t;
              this.d.door(di, true);
              audio.doorBurst();
              this.shake = Math.max(this.shake, 0.16); // shoulder punch
              const cp = this.v1.set(door.x, me.pos.y + 1.2, door.z);
              this.d.effects.burst(cp, door.steel ? 0x8a959e : 0x8a6a48, 8, 2.2, 0.06);
              this.d.effects.splinters(cp, this.v2.set(Math.sin(this.yaw), 0.25, Math.cos(this.yaw)).normalize(), door.steel);
            }
          }
        }
      }
    }
    // walking into a shut door pushes it open (quietly); sprinting bursts it
    // (above). Prone players keep manual [F] control so a crawl stays silent.
    if (me.veh < 0 && me.alive && me.air === GROUND && !me.downed && this.grounded && me.stance !== 2) {
      const spd = Math.hypot(this.velX, this.velZ);
      if (spd > 1.2) {
        const di = world.nearDoor(me.pos.x, me.pos.z, 1.15);
        if (di >= 0 && (di !== this.walkDoorIdx || this.t - this.walkDoorAt > 1.2)) {
          const door = world.doors[di];
          if (door.state === "closed") {
            const dx = door.x - me.pos.x;
            const dz = door.z - me.pos.z;
            const len = Math.hypot(dx, dz) || 1;
            if ((this.velX * dx + this.velZ * dz) / (len * spd) > 0.45 && this.doorVisible(di)) {
              this.walkDoorIdx = di;
              this.walkDoorAt = this.t;
              this.d.door(di);
              audio.doorCreak(0.85, 0, door.steel);
            }
          }
        }
      }
    }
    this.checkBodyGlass(this.prevBodyPos, dt);
  }

  /* -------------------------------------------------------------- weapons */

  private startReload() {
    const id = this.me.weapon;
    const rdef = this.effDef(id);
    if (this.reloadT > 0 || this.mag[id] >= rdef.mag || this.reserve[id] <= 0) return;
    const fastK = 1; // legacy perk retired by the 3-slot package
    if (rdef.reloadStyle === "shell_tube") {
      // progressive shell-by-shell load: each shell lands (and counts) at its own beat
      this.reloadDur = Math.min(rdef.mag - this.mag[id], this.reserve[id]) * shellInterval(rdef) * fastK;
      this.shellTimer = 0;
    } else {
      this.reloadDur = (this.mag[id] <= 0 ? rdef.reloadSec : rdef.tacticalReloadSec) * fastK;
    }
    this.reloadT = this.reloadDur;
    this.reloadP = 0;
    this.reloadSfxIn = false;
    this.reloadSfxBolt = false;
    this.reloadSprintHeld = this.d.input.sprintHeld();
    // Reloading breaks sprint: drop straight to a normal walk until the reload
    // finishes (and release a shift-locked sprint so W stays a walk afterwards).
    if (this.sprinting || this.tacSprint) {
      this.sprintCancel = true;
      this.sprintTime = 0;
      this.sprinting = false;
      this.tacSprint = false;
      this.d.input.sprintLocked = false;
    }
    this.heal = -1;
    this.stopPlating();
    this.inspectT = 0;
    this.d.audio.reload();
  }

  private startInspect() {
    const me = this.me;
    if (this.inspectT > 0 || this.slideT > 0 || this.mantleT > 0) return;
    if (!me.alive || me.air !== GROUND || me.veh >= 0 || me.downed) return;
    if (this.sprinting || this.tacSprint || this.reloadT > 0 || this.switchT > 0 || this.sprintOut > 0) return;
    this.inspectT = INSPECT_TIME;
    this.d.audio.swap();
  }

  private updateWeapons(dt: number, f: LocalFrame) {
    const me = this.me;
    const { input, audio } = this.d;
    let next: WeaponId | null = null;
    this.slots.forEach((w, i) => {
      if (input.consume(`slot${i + 1}` as Action)) next = w;
    });
    const index = this.slots.indexOf(me.weapon);
    if (input.consume("next")) next = this.slots[(index + 1) % this.slots.length];
    if (input.consume("prev")) next = this.slots[(index + this.slots.length - 1) % this.slots.length];
    const chosen = next as WeaponId | null;
    if (chosen && chosen !== me.weapon) {
      const def = WEAPONS[chosen];
      me.weapon = chosen;
      // Overkill quick-swap between the two equipped slots; sandbox cycling stays class-speed.
      const quick = !this.sandboxGuns && this.slots.includes(chosen);
      this.switchT = quick ? 0.24 : def.swapSec;
      if (chosen === "p9x") this.switchT = 0.14;
      if (this.loadout.perks[2] === "amped") this.switchT *= 0.65; // FAST HANDS swap
      this.switchDur = this.switchT;
      this.reloadT = 0;
      this.heal = -1;
      this.stopPlating();
      this.inspectT = 0;
      this.aimT = 0;
      input.aimToggle = false;
      this.applyViewWeapon(chosen);
      this.syncAttachmentState(chosen);
      audio.swap();
    }

    this.cooldown -= dt;
    this.pumpT = Math.max(0, this.pumpT - dt);
    this.boltT = Math.max(0, this.boltT - dt);
    this.slideKickT = Math.max(0, this.slideKickT - dt * 5);
    this.switchT -= dt;
    this.throwT -= dt;
    this.inspectT = Math.max(0, this.inspectT - dt);
    this.meleeT = Math.max(0, this.meleeT - dt);
    this.meleeRoll = damp(this.meleeRoll, 0, 9, dt);
    this.strikeCdT = Math.max(0, this.strikeCdT - dt);
    this.canisterT = Math.max(0, this.canisterT - dt);
    this.fireBlockT = Math.max(0, this.fireBlockT - dt);
    if (!me.downed) this.d.audio.setSelfRevive(false);
    const firingNow = input.firing();
    const fireEdge = firingNow && !this.prevFire;
    this.prevFire = firingNow;
    const designating = this.streak === "jet" || this.streak === "mortar";
    if (this.binoc) {
      this.aimT = 0;
      if (this.switchT > 0 || this.throwT > 0 || f.blocked || me.veh >= 0 || !designating || this.strikeCdT > 0) {
        this.cancelBinoc();
      } else {
        this.aimBasis();
        const eye = this.v1.set(me.pos.x, me.pos.y + eyeHeight(me.stanceT), me.pos.z);
        // solid-surface rangefind: terrain + structures only (bullet-flagged
        // colliders skipped: glass, triggers, foliage, cables never block)
        const hit = this.d.world.raycastHit(eye, this.forward, BINOC_RANGE, 0, true);
        if (hit) {
          const t = hit.t;
          this.binocPoint.set(eye.x + this.forward.x * t, eye.y + this.forward.y * t, eye.z + this.forward.z * t);
          this.binocDist = Math.round(t);
          this.binocState = t > 235 ? "range" : "locked";
          if (this.streak === "jet") {
            this.d.pickups?.showJetDesignator(this.binocPoint.x, this.binocPoint.y, this.binocPoint.z, this.yaw);
          } else {
            this.d.pickups?.showMortarDesignator(this.binocPoint.x, this.binocPoint.y, this.binocPoint.z);
          }
        } else {
          this.binocDist = BINOC_RANGE;
          this.binocState = "sky";
          this.d.pickups?.clearDesignators();
        }
        // LMB locks the exact surface point; nothing fires into the sky
        if (fireEdge && this.binocState !== "sky") {
          const pt = this.binocPoint;
          if (this.streak === "jet") {
            this.d.req({ k: "strikeCall", x: pt.x, y: pt.y, z: pt.z, yaw: this.yaw });
            this.streak = null;
            this.strikeHeld = 0;
            this.strikeCdT = AIRSPACE_CD;
            this.d.say("JET STRIKE DESIGNATED", "Twin jets inbound", "warn");
          } else if (this.streak === "mortar") {
            this.d.req({ k: "mortarCall", x: pt.x, y: pt.y, z: pt.z });
            this.streak = null;
            this.strikeCdT = AIRSPACE_CD;
            this.d.say("MORTAR MARKED", "Barrage inbound", "warn");
          }
          this.binoc = false;
          this.binocState = "none";
          this.d.pickups?.clearDesignators();
          this.d.audio.swap();
        }
        // RMB cancels the designator for free (weapon + FOV restored)
        const aimingNow = input.aiming();
        if (aimingNow && !this.prevAim) this.cancelBinoc();
        this.prevAim = aimingNow;
      }
    }
    if (this.loadoutRaised) {
      this.aimT = 0;
      if (fireEdge) this.tossCanister();
      this.loadoutRaised = this.streak === "loadout" && this.loadoutRaised && !f.blocked && me.veh < 0 && !me.downed;
      if (this.streak !== "loadout") this.loadoutRaised = false;
    }
    if (this.knives < 2 && this.d.knives && !f.blocked && me.veh < 0 && this.grounded) {
      if (this.d.knives.tryRecover(me.pos.x, me.pos.y + 0.5, me.pos.z)) {
        this.knives++;
        this.d.audio.knifePickup();
      }
    }
    this.bloom = damp(this.bloom, 0, 5, dt);
    const settle = this.recoil * Math.min(1, dt * 10);
    this.recoil -= settle;
    this.pitch -= settle * 0.6;

    const id = me.weapon;
    const def = this.effDef(id);
    if (this.reloadT > 0) {
      const rfull = this.effDef(id);
      // instant sprint-cancel on a FRESH sprint press (loaded shells / partial mag kept; swap cancels too)
      const sprintNow = input.sprintHeld();
      if (sprintNow && !this.reloadSprintHeld && this.grounded) {
        this.reloadT = 0;
        this.reloadP = 0;
      } else {
        this.reloadSprintHeld = sprintNow;
        this.reloadT -= dt;
        this.reloadP = clamp(1 - this.reloadT / Math.max(0.01, this.reloadDur), 0, 1);
        if (rfull.reloadStyle === "shell_tube") {
          this.shellTimer += dt;
          const perShell = shellInterval(rfull) * (this.perk === "fastHands" ? 0.75 : 1);
          while (this.shellTimer >= perShell && this.mag[id] < rfull.mag && this.reserve[id] > 0) {
            this.shellTimer -= perShell;
            this.mag[id]++;
            this.reserve[id]--;
            audio.reloadMagIn();
          }
          if (this.mag[id] >= rfull.mag || this.reserve[id] <= 0 || this.reloadT <= 0) this.reloadT = 0;
        } else {
          // archetype SFX beats: magazine seats at ~62%, bolt/charging handle snaps at ~86%
          if (this.reloadP >= 0.62 && !this.reloadSfxIn) {
            this.reloadSfxIn = true;
            audio.reloadMagIn();
          }
          if (this.reloadP >= 0.86 && !this.reloadSfxBolt) {
            this.reloadSfxBolt = true;
            audio.reloadBoltSfx();
          }
          if (this.reloadT <= 0) {
            const take = Math.min(rfull.mag - this.mag[id], this.reserve[id]);
            this.mag[id] += take;
            this.reserve[id] -= take;
            this.reloadT = 0;
          }
        }
        if (this.reloadT <= 0) this.reloadP = 0;
      }
    }
    if (input.consume("reload")) this.startReload();
    if (input.consume("inspect") && !f.blocked) this.startInspect();
    if (input.consume("opticToggle") && !f.blocked) this.toggleOpticMode(true);
    else if (input.consume("ping") && !f.blocked) this.placePing();
    const streakTap = input.consume("streak") && !f.blocked;
    if (streakTap) {
      if (this.binoc) {
        this.cancelBinoc(); // 5 again = cancel the designator (free)
      } else if (this.streak === "jet" || this.streak === "mortar") {
        if (this.strikeCdT > 0) {
          this.d.say("AIRSPACE COOLDOWN", `${Math.ceil(this.strikeCdT)}s`, "warn");
        } else if (this.aimT < 0.3) {
          this.binoc = true;
          this.binocState = "range";
          this.d.audio.swap();
        }
      } else if (this.streak === "loadout") {
        this.loadoutRaised = !this.loadoutRaised;
        if (this.loadoutRaised) this.d.audio.swap();
      } else if (this.streak === "drone") {
        this.d.req({ k: "droneLaunch" });
        this.streak = null;
        this.d.audio.swap();
        this.d.say("COUNTER-RADAR DEPLOYED", "Jammer airborne", "info");
      } else {
        this.cycleOptic(); // slot 5 empty: 5 keeps its legacy optic-cycling job
      }
    }
    this.updateThrowInput(dt, f);
    if (input.consume("melee") && !f.blocked) this.melee();

    // firing or aiming while sprinting cancels the sprint and raises the weapon first
    const wantsFire = input.firing() || (f.autoFire && this.onTarget);
    const wantsAim = input.aiming();
    if (wantsFire || wantsAim) this.inspectT = 0;
    if ((this.sprinting || this.tacSprint) && (wantsFire || wantsAim) && this.sprintOut <= 0) {
      this.sprintOut = def.sprintOut;
      this.sprintTime = 0;
      this.sprintCancel = true;
      // aiming/firing also releases a shift-locked sprint (holding Shift still resumes it)
      input.sprintLocked = false;
    }
    if (def.fireMode === "burst3" && !input.firing()) this.burstLeft = 3;
    this.firing = !f.blocked && !this.binoc && !this.loadoutRaised && this.fireBlockT <= 0 && wantsFire && this.sprintOut <= 0 && this.raiseT > 0.7 && this.mantleT <= 0 && this.zipStowT <= 0;
    if (this.firing) {
      this.heal = -1;
      this.stopPlating();
      // shell_tube reloads interrupt-commit: fire instantly with whatever shells are loaded
      const tubeInterrupt = def.reloadStyle === "shell_tube" && this.reloadT > 0 && this.mag[id] > 0;
      if ((this.reloadT <= 0 || tubeInterrupt) && this.switchT <= 0 && this.cooldown <= 0 && this.throwT <= 0 && this.meleeT <= 0 && !(def.fireMode === "burst3" && this.burstLeft <= 0)) {
        if (tubeInterrupt) {
          this.reloadT = 0;
          this.reloadP = 0;
        }
        if (this.mag[id] > 0) this.fire();
        else if (this.reserve[id] > 0) this.startReload();
        else {
          audio.empty();
          this.cooldown = 0.4;
          const other = this.slots.find((w) => this.mag[w] + this.reserve[w] > 0);
          if (other) input.press(`slot${this.slots.indexOf(other) + 1}` as Action);
          else this.d.say("OUT OF AMMO", "Grab loot from fallen enemies", "warn");
        }
      }
    }
    if (this.mag[id] === 0 && this.cooldown < -0.15 && this.switchT <= 0 && this.heal < 0) this.startReload();
    me.reload = this.reloadT > 0 ? 1 - this.reloadT / Math.max(0.01, this.reloadDur) : -1;
    // vehicle passengers manage their own aiming pose (lean-out), set in updateVehicle
    if (me.veh < 0) me.aiming = this.aimT > 0.4 || this.firing;
  }

  /** Battle-royale-style ping: single tap marks what you're looking at; double-tap (within 350ms) on an enemy pins a 4s red danger tracker. */
  private placePing() {
    const me = this.me;
    const { world, audio } = this.d;
    if (!me.alive || me.air !== GROUND || me.downed || me.veh >= 0) return;
    this.aimBasis();
    const start = new THREE.Vector3();
    const base = new THREE.Vector3();
    this.aimRay(start, base);
    const now = this.t;
    const doubleTap = now - this.lastPingTap <= 0.35;
    this.lastPingTap = now;
    const wallHit = world.raycastHit(start, base, 160, 0, true);
    const wallT = wallHit ? wallHit.t : 160;
    let foe: Actor | null = null;
    let foeT = Infinity;
    for (const e of this.enemies()) {
      const hit = e.intersect(start, base, wallT, 0.08);
      if (hit && hit.t < foeT) { foeT = hit.t; foe = e; }
    }
    if (foe && doubleTap) {
      const pos = foe.point(1, new THREE.Vector3());
      this.pingState = { pos, until: now + 4, enemyId: foe.id, label: "ENEMY SPOTTED", danger: true };
      audio.ping(true);
      return;
    }
    if (doubleTap && this.pingState && this.pingState.enemyId >= 0) {
      const e = this.d.actors[this.pingState.enemyId];
      if (e?.alive && e.team !== me.team) {
        e.point(1, this.pingState.pos);
        this.pingState.until = now + 4;
        this.pingState.label = "ENEMY SPOTTED";
        this.pingState.danger = true;
        audio.ping(true);
        return;
      }
    }
    if (foe) {
      const pos = foe.point(1, new THREE.Vector3());
      this.pingState = { pos, until: now + 6, enemyId: -1, label: "ENEMY", danger: false };
      audio.ping(false);
      return;
    }
    const groundHit = world.raycastHit(start, base, 140);
    const dist = groundHit ? groundHit.t : 70;
    const pos = start.clone().addScaledVector(base, dist);
    this.pingState = { pos, until: now + 10, enemyId: -1, label: this.classifyPing(pos), danger: false };
    audio.ping(false);
  }

  private classifyPing(pos: THREE.Vector3) {
    const me = this.me;
    for (const v of this.d.vehicles) {
      if (Math.hypot(v.pos.x - pos.x, v.pos.z - pos.z) < 3.4 && Math.abs(v.pos.y - pos.y) < 3.5) return "VEHICLE";
    }
    const pk = this.d.pickups;
    if (pk) {
      const drop = pk.airdrop;
      if (drop?.state === "landed" && Math.hypot(drop.target.x - pos.x, drop.target.z - pos.z) < 3.2) return "SUPPLY DROP";
      for (const c of pk.crates) {
        if (!c.open && Math.hypot(c.x - pos.x, c.z - pos.z) < 2.8) return "SUPPLY CRATE";
      }
      for (const item of pk.items.values()) {
        const p = item.obj.position;
        if (Math.hypot(p.x - pos.x, p.z - pos.z) < 2.4 && Math.abs(p.y - pos.y) < 3) return "LOOT";
      }
    }
    void me;
    return "LOCATION";
  }

  private updatePing() {
    const p = this.pingState;
    if (!p) return;
    if (this.t > p.until) { this.pingState = null; return; }
    if (p.enemyId >= 0) {
      const e = this.d.actors[p.enemyId];
      if (!e?.alive) { this.pingState = null; return; }
      e.point(1, p.pos);
    }
  }

  /**
   * Gun-butt melee (V / side mouse): magnetic close-quarters lunge into
   * range, then a two-hit combo — 95 dmg stock whip, chained within 0.75 s
   * into a 160 dmg slam (two-hit elimination through full armor). Carrying
   * a throwing knife swaps the butt for a faster 130 dmg blade slash.
   * Whiffed swings still breach cracked glass and closed wooden doors.
   */
  private melee() {
    const me = this.me;
    const slash = this.knives >= 1;
    // self-gate: a fresh press is ignored mid-swing, accepted in recovery
    if (this.meleeT > (slash ? 0.2 : 0.26)) return;
    const chained = this.t - this.lastMeleeAt <= 0.75 && this.lastMeleeKind !== "";
    let kind: string;
    let dur: number;
    let dmg: number;
    let dir: number;
    let weaponName: string;
    if (slash) {
      const second = chained && this.lastMeleeKind.startsWith("slash");
      dir = second ? -this.meleeDir : 1;
      kind = second ? "slash2" : "slash1";
      dur = 0.16 + 0.18; // 0.16 s slash + 0.18 s recovery
      dmg = 130;
      weaponName = "KNIFE";
    } else if (chained && this.lastMeleeKind.startsWith("butt")) {
      kind = "butt2";
      dir = -1; // left-to-right heavy slam
      dur = 0.2 + 0.26;
      dmg = 160;
      weaponName = "MELEE";
    } else {
      kind = "butt1";
      dir = 1; // right-to-left whip
      dur = 0.2 + 0.24;
      dmg = 95;
      weaponName = "MELEE";
    }
    this.meleeKind = kind;
    this.meleeDir = dir;
    this.meleeDur = dur;
    this.meleeT = dur;
    this.lastMeleeAt = this.t;
    this.lastMeleeKind = kind;
    // cancel ADS / reload / plating / inspect cleanly
    this.heal = -1;
    this.stopPlating();
    this.reloadT = 0;
    this.reloadP = 0;
    this.inspectT = 0;
    this.aimT = 0;
    this.d.audio.meleeSwing();
    this.aimBasis();
    const eye = this.v1.set(me.pos.x, me.pos.y + eyeHeight(me.stanceT), me.pos.z);
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);

    // magnetic lunge: closest living enemy within 2.6 m, in a 35° cone, clear LOS
    let target: Actor | null = null;
    let targetDist = 2.6;
    for (const e of this.d.actors) {
      if (e === me || !e.alive || e.team === me.team) continue;
      const dx = e.pos.x - me.pos.x;
      const dz = e.pos.z - me.pos.z;
      const dist = Math.hypot(dx, dz);
      if (dist > targetDist || Math.abs(e.pos.y - me.pos.y) > 1.8) continue;
      if (dist > 0.05 && (dx * fx + dz * fz) / dist < 0.819) continue; // cos 35°
      this.v2.set(dx, e.pos.y + 1.1 - eye.y, dz).normalize();
      if (this.d.world.raycast(eye, this.v2, dist * 0.92) < dist * 0.92) continue; // obstructed
      target = e;
      targetDist = dist;
    }
    if (target && this.grounded) {
      const dx = target.pos.x - me.pos.x;
      const dz = target.pos.z - me.pos.z;
      const dist = Math.max(0.05, Math.hypot(dx, dz));
      const move = Math.min(Math.max(0, dist - 0.85), 1.75);
      this.lungeX = (dx / dist) * move;
      this.lungeZ = (dz / dist) * move;
      this.lungeT = 0.14;
    }

    // connect: a lunge-locked target is struck as the surge carries us in;
    // otherwise re-scan at flat strike range for a point-blank whiff-hit
    let victim: Actor | null = target;
    if (!victim) {
      let best = 2.3;
      for (const e of this.d.actors) {
        if (e === me || !e.alive || e.team === me.team) continue;
        const dx = e.pos.x - me.pos.x;
        const dz = e.pos.z - me.pos.z;
        const dist = Math.hypot(dx, dz);
        if (dist > best) continue;
        if (dist > 0.05 && (dx * fx + dz * fz) / dist < 0.5) continue;
        victim = e;
        best = dist;
      }
    }
    const hitNow = victim !== null;
    if (hitNow && victim) {
      victim.point(1, this.v2);
      this.d.req({ k: "hit", t: victim.id, dmg, head: false, w: WEAPON_ORDER.indexOf(me.weapon), weapon: weaponName });
      this.d.dmg(this.v2, dmg, false);
      if (slash) this.d.audio.knifeImpactFlesh(1, 0, 0);
      else this.d.audio.meleeHit(kind === "butt2" ? 1 : 0.85, 0, 0);
      this.meleeRoll = dir * (kind === "butt2" ? 0.1 : 0.065);
      return;
    }

    // whiff: breach the world instead — glass shatters, wooden doors take 65
    const gh = this.d.world.raycastGlass(eye, this.forward, 2.7);
    if (gh) {
      const idx = this.d.world.glass.indexOf(gh.pane);
      if (idx >= 0 && this.d.world.hitGlassPane(idx, { heavy: true }) === "broken") {
        const hp = this.v2.copy(eye).addScaledVector(this.forward, gh.t);
        this.d.effects.shardBurst(hp, this.forward);
        this.d.effects.dropGlitter(hp, gh.pane.y - gh.pane.h / 2);
        this.d.req({ k: "glass", i: idx, heavy: true, dir: [this.forward.x, this.forward.y, this.forward.z] });
        this.meleeRoll = dir * 0.05;
      }
      return;
    }
    // a melee swing pops a tire outright (40 dmg > 35 hp)
    const th = raycastTires(this.d.vehicles, eye, this.forward, 2.7, me.veh);
    if (th) {
      this.d.marker("hit");
      this.d.req({ k: "tireHit", v: th.i, w: th.w, dmg: 40, x: th.point.x, y: th.point.y, z: th.point.z });
      this.d.effects.puff(th.point, 0x2b2b2b, 0.35, 0.55, 0.35, 0.7, 1.8);
      this.d.audio.meleeHit(0.85, 0, 0);
      this.meleeRoll = dir * 0.06;
      return;
    }
    const di = this.doorTarget();
    if (di >= 0) {
      const door = this.d.world.doors[di];
      if (door.state === "closed") {
        this.v2.set(door.x, me.pos.y + 1.1, door.z);
        this.d.req({
          k: "doorHit", i: di, dmg: Math.ceil(door.maxHp / 2) + 1,
          x: this.v2.x, y: this.v2.y, z: this.v2.z,
          dx: this.forward.x, dy: this.forward.y, dz: this.forward.z, lock: true,
        });
        this.meleeRoll = dir * 0.06;
      }
    }
  }

  private nadeCount(kind: Nade) {
    if (kind === "knife") return this.knives;
    return isTacKind(kind) ? this.tacticalCount : this.lethalCount;
  }

  private spendNade(kind: Nade) {
    if (kind === "knife") this.knives--;
    else if (isTacKind(kind)) this.tacticalCount--;
    else this.lethalCount--;
  }

  /** Swap the held glove prop to the drawn throwable's shape. */
  private setHandProp(kind: Nade) {
    const g = this.handNade;
    if (!g) return;
    while (g.children.length) g.remove(g.children[0]);
    for (const c of buildHandProp(kind).children) g.add(c);
  }

  /**
   * Silent throwing-knife release: a tap, not a hold — 0.13 s snap throw at
   * 42 m/s along the crosshair ray, no movement slowdown, usable mid-sprint,
   * mid-slide and mid-jump. No arc preview, no charge.
   */
  private releaseKnifeThrow() {
    const me = this.me;
    if (this.knives <= 0 || (me.veh >= 0 && me.seat === 0)) return;
    this.knives--;
    this.throwDur = this.loadout.perks[2] === "amped" ? 0.105 : 0.13;
    this.throwT = this.throwDur;
    this.reloadT = 0;
    this.reloadP = 0;
    this.heal = -1;
    this.stopPlating();
    this.inspectT = 0;
    this.aimBasis();
    const p = me.pos;
    const from: [number, number, number] = [p.x + this.forward.x * 0.45, p.y + eyeHeight(me.stanceT) - 0.04, p.z + this.forward.z * 0.45];
    const sp = 42;
    const v: [number, number, number] = [
      this.forward.x * sp + this.velX * 0.2,
      this.forward.y * sp + 0.5,
      this.forward.z * sp + this.velZ * 0.2,
    ];
    this.d.audio.knifeThrow();
    this.d.req({ k: "nade", kind: "knife", p: from, v });
  }

  /* ------------------------------------------------- Bio-Scanner + Field */

  /** Scanner is usable when equipped in the loadout or looted from a crate. */
  scannerEquipped() {
    return this.loadout.tactical === "scanner" || this.scannerLoot;
  }

  /** Grant nades by kind (RESTOCK cadence, crate refill). */
  addNade(kind: Nade, base: number) {
    if (kind === "knife") this.knives = Math.min(2, this.knives + base);
    else if (isTacKind(kind)) this.tacticalCount += base;
    else this.lethalCount += base;
  }

  /** TEMPERED plates are worth 75 (2 x 75 = 150 max); everyone else 50. */
  private plateValue() {
    return this.loadout.perks[1] === "tempered" ? 75 : PLATE_ARMOR;
  }

  /** TEMPERED re-plates a third faster; FAST HANDS inserts 18% quicker. */
  private plateSpeedK() {
    return (this.loadout.perks[1] === "tempered" ? 1.33 : 1) * (this.loadout.perks[2] === "amped" ? 1.18 : 1);
  }

  /** Host event: field activation / kill credit landed on us. */
  applyFieldUp(kind: string, refresh: boolean) {
    if (refresh) {
      this.fieldCd = Math.max(0, this.fieldCd - FIELD_KILL_CREDIT);
      if (this.silentT > 0) this.silentT = SILENT_STEP_DUR;
      return;
    }
    this.fieldCd = FIELD_RECHARGE;
    if (kind === "silent") {
      this.silentT = SILENT_STEP_DUR;
      this.d.audio.silentStepOn();
    }
  }

  /** Host event: a new charged Field Upgrade was granted (buy/loot). */
  setField(kind: string) {
    this.field = kind === "pod" || kind === "crate" ? kind : "silent";
    this.fieldCd = 0;
  }

  /** Host event: our Munitions Crate refill (once per player per crate). */
  crateRefillSelf() {
    for (const id of this.slots) {
      this.reserve[id] = this.effDef(id).maxReserve;
      this.mag[id] = this.effDef(id).mag;
    }
    this.addNade(this.loadout.lethal, 1);
    if (this.scannerEquipped()) this.scannerBattery = 1;
    else if (this.loadout.tactical === "stim") this.stims = Math.min(3, this.stims + 1);
    else if (this.loadout.tactical !== "scanner") this.addNade(this.loadout.tactical as Nade, 1);
    this.d.audio.pickup();
  }

  /**
   * Handheld Bio-Scanner: tap/hold T raises the tablet in the off hand in
   * ~0.12 s; firing or ADS stows it just as fast. 18 s battery drains while
   * up and recharges while stowed. Radar detects living non-stealthed
   * enemies within 36 m in the forward 180 degrees, through walls/floors.
   */
  private updateScanner(dt: number, f: LocalFrame) {
    const me = this.me;
    const input = this.d.input;
    const tap = this.scannerTap;
    this.scannerTap = false;
    if (!this.scannerEquipped() || !me.alive || me.downed || me.air !== GROUND || me.veh >= 0 || f.blocked) {
      this.scannerRaised = false;
    } else if (tap) {
      this.scannerRaised = !this.scannerRaised && this.scannerBattery > 0.02;
    }
    if (this.scannerRaised && (input.firing() || input.aiming() || this.aimT > 0.35 || this.plateT >= 0 || this.throwHold !== null)) {
      this.scannerRaised = false;
    }
    if (this.scannerBattery <= 0) this.scannerRaised = false;
    this.scannerK = damp(this.scannerK, this.scannerRaised ? 1 : 0, 16, dt);
    if (this.scannerRaised) this.scannerBattery = Math.max(0, this.scannerBattery - dt / 18);
    else this.scannerBattery = Math.min(1, this.scannerBattery + dt / 18);
    const view = this.scannerVm.view;
    view.visible = this.scannerK > 0.02 && me.air === GROUND && me.veh < 0;
    if (view.visible) {
      const k = this.scannerK;
      view.position.set(-0.34, -0.74 + 0.44 * k + Math.sin(this.t * 1.7) * 0.003 * k, -0.44 - 0.13 * k);
      view.rotation.set(0.38 - 0.3 * k, 0.12 - 0.12 * k, 0.04);
    }
    if (!this.scannerRaised || this.scannerK < 0.3) return;
    // 20 Hz canvas refresh; sweep pulse every 2.4 s with contact chirp
    this.scannerPulseT += dt;
    if (this.scannerPulseT >= 2.4) {
      this.scannerPulseT = 0;
      this.scanContacts();
      this.d.audio.scannerSweep();
      if (this.scannerCache.length > 0) this.d.audio.scannerPing();
    }
    this.scannerDrawT += dt;
    if (this.scannerDrawT >= 0.05) {
      this.scannerDrawT = 0;
      this.scanContacts();
      this.drawScannerScreen();
    }
  }

  /** Living enemies in the 180 degree forward cone within 36 m (walls ignored). */
  private scanContacts() {
    const me = this.me;
    const list = this.scannerCache;
    list.length = 0;
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    const rx = -Math.cos(this.yaw), rz = Math.sin(this.yaw);
    let nearest = Infinity;
    for (const a of this.d.actors) {
      if (a === me || !a.alive || a.air === PLANE || a.teamId === me.teamId) continue;
      if (a.phantom && a.speed > 0.6) continue; // PHANTOM ghosts the sweep while moving
      const dx = a.pos.x - me.pos.x, dz = a.pos.z - me.pos.z, dy = a.pos.y - me.pos.y;
      const hd = Math.hypot(dx, dz);
      const dist = Math.hypot(dx, dy, dz);
      if (dist > 36 || hd < 0.001) continue;
      const fwd = (dx * fx + dz * fz) / hd;
      if (fwd <= 0) continue;
      list.push({ rx: (dx * rx + dz * rz) / hd, fwd, hd, dist, up: dy > 2.5, down: dy < -2.5 });
      if (dist < nearest) nearest = dist;
    }
    this.scannerNearest = nearest;
  }

  /** Radar OLED: emerald grid, 12/24/36 m rings, 2.4 s radial sweep, exact nearest range, battery. */
  private drawScannerScreen() {
    const canvas = this.scannerVm.canvas;
    const g = canvas.getContext("2d");
    if (!g) return;
    const W = canvas.width, H = canvas.height;
    const cx = W / 2, cy = 94, maxR = 78;
    g.fillStyle = "#03130b";
    g.fillRect(0, 0, W, H);
    // forward cone (upper semicircle) + range rings
    g.fillStyle = "rgba(53,242,160,0.08)";
    g.beginPath();
    g.moveTo(cx, cy);
    g.arc(cx, cy, maxR, Math.PI, 0);
    g.closePath();
    g.fill();
    g.strokeStyle = "rgba(53,242,160,0.4)";
    g.lineWidth = 1;
    for (const d of [12, 24, 36]) {
      g.beginPath();
      g.arc(cx, cy, (d / 36) * maxR, Math.PI, 0);
      g.stroke();
    }
    g.strokeStyle = "rgba(53,242,160,0.18)";
    for (const a of [Math.PI * 1.25, Math.PI * 1.5, Math.PI * 1.75]) {
      g.beginPath();
      g.moveTo(cx, cy);
      g.lineTo(cx + Math.cos(a) * maxR, cy + Math.sin(a) * maxR);
      g.stroke();
    }
    // radial sweep, trailing ghosts (one full pass per 2.4 s pulse)
    const phase = (this.t % 2.4) / 2.4;
    g.lineWidth = 1.5;
    for (let k = 0; k < 8; k++) {
      const a = Math.PI * (1 - phase) - k * 0.045;
      g.strokeStyle = `rgba(120,255,190,${0.75 - k * 0.09})`;
      g.beginPath();
      g.moveTo(cx, cy);
      g.lineTo(cx + Math.cos(a) * maxR, cy + Math.sin(a) * maxR);
      g.stroke();
    }
    // blips: pulsing heat dots + floor chevrons
    const pulse = 0.6 + 0.4 * Math.sin(this.t * 6);
    g.font = "bold 11px monospace";
    g.textAlign = "center";
    for (const c of this.scannerCache) {
      const bx = cx + c.rx * (c.hd / 36) * maxR;
      const by = cy - c.fwd * (c.hd / 36) * maxR;
      g.fillStyle = `rgba(255,106,85,${0.55 + 0.45 * pulse})`;
      g.beginPath();
      g.arc(bx, by, 2.2 + 1.6 * pulse, 0, Math.PI * 2);
      g.fill();
      if (c.up || c.down) {
        g.fillStyle = "#ffd23a";
        g.fillText(c.up ? "\u25B2" : "\u25BC", bx, by + (c.up ? -6 : 14));
      }
    }
    // exact nearest range + device label
    g.textAlign = "left";
    g.font = "bold 15px monospace";
    g.fillStyle = "#9dffd0";
    g.fillText(Number.isFinite(this.scannerNearest) ? `${this.scannerNearest.toFixed(1)}m` : "NO CONTACT", 10, H - 22);
    g.font = "bold 10px monospace";
    g.fillStyle = "rgba(157,255,208,0.6)";
    g.fillText("BIO-SCAN 36M", 10, 16);
    // battery bar
    const bw = 92, bx0 = W - bw - 10, by0 = H - 30;
    g.strokeStyle = "rgba(157,255,208,0.5)";
    g.strokeRect(bx0, by0, bw, 8);
    g.fillStyle = this.scannerBattery > 0.25 ? "#35f2a0" : "#ff5544";
    g.fillRect(bx0 + 1, by0 + 1, Math.max(0, (bw - 2) * this.scannerBattery), 6);
    this.scannerVm.texture.needsUpdate = true;
  }

  /** Field Upgrade charge/Silent Step timers, RESTOCK cadence and the X key. */
  private updateFieldTimers(dt: number, f: LocalFrame) {
    const me = this.me;
    this.fieldCd = Math.max(0, this.fieldCd - dt);
    this.silentT = Math.max(0, this.silentT - dt);
    if (this.loadout.perks[1] === "restock") {
      this.restockT -= dt;
      if (this.restockT <= 0) {
        this.restockT = 32;
        this.addNade(this.loadout.lethal, 1);
        if (this.scannerEquipped()) this.scannerBattery = 1;
        else if (this.loadout.tactical === "stim") this.stims = Math.min(3, this.stims + 1);
    else if (this.loadout.tactical !== "scanner") this.addNade(this.loadout.tactical as Nade, 1);
        this.d.audio.pickup();
        this.d.say("RESTOCK", "+1 LETHAL / +1 TACTICAL", "info");
      }
    }
    if (this.d.input.consume("field") && !f.blocked && me.alive && !me.downed) {
      this.scannerRaised = false;
      if (this.fieldCd <= 0) {
        this.fieldCd = FIELD_RECHARGE; // optimistic; the host event confirms
        this.d.req({ k: "fieldUse" });
      } else {
        this.d.say("FIELD UPGRADE", `${Math.ceil(this.fieldCd)}s TO RECHARGE`, "warn");
      }
    }
  }

  /** Combat Stim: 0.45 s left-hand syringe jab (usable sprinting/sliding/
   *  hip-firing) — then +100 HP over 1.4 s, full stamina refill, and a 2.5 s
   *  +10% sprint burst with a blue-white edge flash. */
  private useStim() {
    const me = this.me;
    if (this.stims <= 0 || this.stimAnimT > 0 || me.downed || !me.alive) return;
    this.stims--;
    this.stimAnimT = 0.45;
    this.stimApplied = false;
  }

  /** F: snatch a live enemy frag inside 2.4 m and one-hand toss it back along
   *  the crosshair — ownership resets to you with a >=1.2 s fuse refresh. */
  private tryThrowback(): boolean {
    if (!this.throwBackActive) return false;
    const g = this.d.grenades;
    const gid = g?.findThrowback(this.me.pos, this.me.id) ?? -1;
    if (!g || gid < 0) return false;
    const live = g.liveFrags().find((x) => x.gid === gid);
    this.aimBasis();
    const v = this.forward.clone().multiplyScalar(15);
    v.y += 2.5;
    const fuse = Math.max(1.2, live?.fuse ?? 1.2);
    g.applyThrowback(gid, this.me.id, [v.x, v.y, v.z], fuse);
    this.d.req({ k: "nadeBack", gid, v: [v.x, v.y, v.z], fuse });
    this.d.audio.swap();
    this.throwDur = 0.3;
    this.throwT = 0.3;
    return true;
  }

  /** F double-tap: detonate your placed Remote C4 (the host adds the 0.35 s
   *  chirp). The first tap still falls through to doors/crates/etc. */
  private tryC4DoubleTap(): boolean {
    const g = this.d.grenades;
    if (!g?.hasPlacedC4(this.me.id)) {
      this.lastFTapT = this.t;
      return false;
    }
    if (this.t - this.lastFTapT < 0.35) {
      this.lastFTapT = -9;
      this.d.req({ k: "c4Boom" });
      this.d.audio.c4Beep(0.8, 0);
      return true;
    }
    this.lastFTapT = this.t;
    return false;
  }

  /** Release velocity, shared by the dashed preview arc and the real throw. */
  private throwVel(kind: Nade, charge: number, out: THREE.Vector3): THREE.Vector3 {
    throwVelocity(this.forward, charge, out);
    if (kind === "thermite") { out.multiplyScalar(1.35); out.y *= 0.45; } // fast, flat rod launch
    else if (kind === "c4") out.multiplyScalar(0.55); // heavy brick, short arc
    else if (kind === "mine") out.multiplyScalar(0.8); // lobbed flat onto floors/roads
    else if (kind === "drill") out.multiplyScalar(1.1);
    return out;
  }

  /**
   * Hold-to-preview throwables: holding G/Q pulls the pin (frag cooks on a
   * 4.0 s fuse) and previews the dashed ballistic arc; releasing throws with
   * charge-scaled power. Pressing 1/2/R while holding a primed non-cooked
   * throwable (or any non-frag) re-inserts the pin and stows — nothing spent.
   * A cooked frag held the full 4.0 s detonates in hand. Firing or getting
   * blocked cancels the hold without spending the item. Touch taps (queued
   * press without a held key) throw instantly at medium charge.
   */
  private updateThrowInput(dt: number, f: LocalFrame) {
    const input = this.d.input;
    const me = this.me;
    // Combat Stim is a Tactical you use, not throw: Q tap = jab (B still works).
    if (this.loadout.tactical === "stim" && input.consume("tactical") && !f.blocked && !me.downed) this.useStim();
    const pairs: [Action, Nade, boolean][] = [["lethal", this.loadout.lethal, false], ["tactical", this.scannerEquipped() ? "smoke" : (this.loadout.tactical as Nade), this.scannerEquipped()]];
    for (const [action, kind, isScanner] of pairs) {
      if (isScanner) {
        // Bio-Scanner is a held device, not a throw: tap/hold T raises it,
        // firing or ADS stows it (handled in updateScanner).
        const queued = input.consume(action);
        const held = input.actionDown(action);
        if (queued || held) this.scannerTap = true;
        continue;
      }
      if (action === "tactical" && this.loadout.tactical === "stim") continue; // used above
      const queued = input.consume(action);
      const held = input.actionDown(action);
      if (f.blocked || this.throwHold || this.throwT > 0) continue;
      if (kind === "knife") {
        // throwing knives release instantly on tap — no hold-to-aim state
        if (queued && this.knives > 0) {
          this.releaseKnifeThrow();
          return;
        }
        continue;
      }
      // Remote C4 clacker: the Lethal key with none left to throw detonates
      // a placed charge (F double-tap works anytime, see tryC4DoubleTap).
      if (kind === "c4" && queued && this.lethalCount <= 0 && this.d.grenades?.hasPlacedC4(me.id)) {
        this.d.req({ k: "c4Boom" });
        this.d.audio.c4Beep(0.9, 0);
        return;
      }
      if (held && this.nadeCount(kind) > 0) {
        this.throwHold = { kind, action, t: 0, cookSec: 0 };
        this.setHandProp(kind);
        if (kind === "frag") this.d.audio.pinPull(); // pin out — the 4.0 s fuse is burning
      } else if (queued && this.nadeCount(kind) > 0 && this.throwT <= 0) {
        this.releaseThrow(kind, 0.5, kind === "frag" ? 4 : undefined);
        return;
      }
    }
    const hold = this.throwHold;
    if (!hold) {
      this.throwHoldK = damp(this.throwHoldK, 0, 10, dt);
      if (this.throwArc) this.throwArc.visible = false;
      return;
    }
    if (f.blocked || input.firing()) {
      this.throwHold = null; // cancelled: nothing spent
      if (this.throwArc) this.throwArc.visible = false;
      return;
    }
    hold.t += dt;
    // Clean cancel: 1/2/R re-inserts the pin and stows (nothing spent) — but a
    // cooking frag is already live, so only the first draw beat can cancel it.
    const cancelTap = input.consume("slot1") || input.consume("slot2") || input.consume("reload");
    if (cancelTap && (hold.kind !== "frag" || hold.t < 0.25)) {
      this.throwHold = null;
      this.d.audio.bounceClink(0.5, 0);
      if (this.throwArc) this.throwArc.visible = false;
      return;
    }
    this.throwHoldK = damp(this.throwHoldK, 1, 12, dt);
    if (hold.kind === "frag") {
      this.cookK = clamp(hold.t / 4, 0, 1);
      const sec = Math.floor(hold.t);
      if (sec > hold.cookSec) {
        hold.cookSec = sec;
        if (sec < 4) this.d.audio.pinPull(); // fuse tick each second (reticle pulses faster too)
      }
      if (hold.t >= 4) {
        // Held the full fuse: it cooks off in your hand.
        this.throwHold = null;
        if (this.throwArc) this.throwArc.visible = false;
        this.releaseThrow("frag", 0, 0.05);
        return;
      }
    }
    if (!input.actionDown(hold.action) || (hold.kind !== "frag" && hold.t > 1.8)) {
      this.throwHold = null;
      if (this.throwArc) this.throwArc.visible = false;
      const fuse = hold.kind === "frag" ? Math.max(0.08, 4 - hold.t) : undefined;
      this.releaseThrow(hold.kind, clamp(hold.t / 1.1, 0, 1), fuse);
      return;
    }
    // refresh the aim preview from the live crosshair ray
    this.aimBasis();
    const p = this.me.pos;
    const from: [number, number, number] = [p.x + this.forward.x * 0.4, p.y + eyeHeight(this.me.stanceT) + 0.1, p.z + this.forward.z * 0.4];
    const v = this.throwVel(hold.kind, clamp(hold.t / 1.1, 0, 1), this.tmpThrowVel);
    const n = simulateArc(this.d.world, from, [v.x, v.y, v.z], this.throwArcPoints);
    if (this.throwArc && n > 1) {
      const attr = this.throwArc.geometry.getAttribute("position") as THREE.BufferAttribute;
      for (let i = 0; i < n; i++) attr.setXYZ(i, this.throwArcPoints[i].x, this.throwArcPoints[i].y, this.throwArcPoints[i].z);
      attr.needsUpdate = true;
      this.throwArc.geometry.setDrawRange(0, n);
      this.throwArc.computeLineDistances();
      (this.throwArc.material as THREE.LineDashedMaterial).color.setHex(hold.kind === "molotov" ? 0xff8a2a : hold.kind === "flash" ? 0xffffff : hold.kind === "thermite" ? 0xffb52e : hold.kind === "gas" ? 0xc8e62e : hold.kind === "pulse" ? 0xff7a2a : hold.kind === "smoke" ? 0xd8d8d8 : 0xffd23a);
      this.throwArc.visible = true;
    }
  }

  private releaseThrow(kind: Nade, charge: number, fuse?: number) {
    if (this.nadeCount(kind) <= 0) return;
    this.spendNade(kind);
    this.throwDur = this.loadout.perks[2] === "amped" ? 0.44 : 0.55;
    this.throwT = this.throwDur;
    this.reloadT = 0;
    this.reloadP = 0;
    this.heal = -1;
    this.stopPlating();
    this.inspectT = 0;
    this.aimBasis();
    const p = this.me.pos;
    const from: [number, number, number] = [p.x + this.forward.x * 0.4, p.y + eyeHeight(this.me.stanceT) + 0.1, p.z + this.forward.z * 0.4];
    const v = this.throwVel(kind, charge, this.tmpThrowVel);
    if (kind !== "frag") this.d.audio.swap(); // frag: pin already pulled, fuse ticks instead
    const gid = this.d.grenades ? this.d.grenades.allocGid(this.me.id) : undefined;
    this.d.req({ k: "nade", kind, p: from, v: [v.x, v.y, v.z], fuse, gid });
  }
  spread() {
    const me = this.me;
    const def = this.effDef(me.weapon);
    let s = lerp(def.hipSpread, def.adsSpread, this.aimT);
    const stance = me.stance === 2 ? 0.45 : me.stance === 1 ? 0.72 : 1;
    // scoped bolt-action on the ground: exactly on the red dot/centre —
    // no spread randomness at all (airborne still wild)
    if (def.fireMode === "bolt" && this.aimT > 0.5 && this.slideT <= 0) {
      return this.grounded ? 0 : def.adsSpread * stance + 0.035;
    }
    s *= stance * (1 + clamp(me.speed / 5, 0, 1.5) * (this.aimT > 0.5 ? 0.35 : 0.8));
    if (this.slideT > 0) s *= def.slideSpreadMult;
    if (!this.grounded) s += 0.035;
    s += this.bloom * (1 - this.aimT * 0.55);
    return s;
  }

  private aimBasis() {
    const cp = Math.cos(this.pitch);
    this.forward.set(Math.sin(this.yaw) * cp, Math.sin(this.pitch), Math.cos(this.yaw) * cp);
    this.right.set(-Math.cos(this.yaw), 0, Math.sin(this.yaw));
  }

  /**
   * Bullet origin and direction: shots land exactly on the crosshair/scope
   * centre at every range. Direction is the current yaw/pitch centre ray
   * (stable — visual-only effects like breathing sway, shake and last
   * frame's camera orientation must not throw shots around). The origin is
   * slid along that same ray to the eye plane (or just ahead of the camera
   * in FPP, where the eye plane sits behind it) so cover between a
   * pulled-back camera and the player doesn't eat the shot.
   *
   * (Previously FPP shots converged from the eye to a point 10 m ahead of the
   * camera; with the camera offset ~0.16 m right of the eye that threw long
   * sniper shots noticeably right of the scope centre.)
   */
  private aimRay(origin: THREE.Vector3, dir: THREE.Vector3) {
    const me = this.me;
    const cam = this.d.camera.position;
    this.aimBasis();
    dir.copy(this.forward);
    const eye = this.v2.set(me.pos.x, me.pos.y + eyeHeight(me.stanceT), me.pos.z);
    const depth = eye.sub(cam).dot(dir);
    origin.copy(cam).addScaledVector(dir, Math.max(depth, 0.05));
  }

  private grow() {
    const s = this.d.input.lookSource;
    return s === "touch" ? 0.12 : s === "keys" ? 0.11 : 0.02;
  }

  private enemies() {
    return this.d.actors.filter((a) => a !== this.me && a.alive && a.team !== this.me.team);
  }

  private fire() {
    const me = this.me;
    const { world, effects, audio, camera } = this.d;
    const def = this.effDef(me.weapon);
    if (me.veh >= 0) {
      // the driver keeps both hands on the wheel; cabin passengers fire only
      // leaned out of their door (exterior muzzle), rack gunners anytime
      if (me.seat === 0) return;
      const sd = this.d.vehicles[me.veh]?.spec.seats[me.seat];
      if (sd && Number.isFinite(sd.arcHalf) && this.leanAlpha < 0.5) return;
    }
    this.mag[me.weapon]--;
    if (def.fireMode === "burst3") {
      this.burstLeft = Math.max(0, this.burstLeft - 1);
      this.cooldown = this.burstLeft > 0 ? def.interval : def.burstDelaySec;
    } else this.cooldown = def.interval;
    if (def.fireMode === "pump") this.pumpT = 0.26;
    if (def.fireMode === "bolt") {
      this.boltDur = Math.max(0.05, def.interval * 0.8);
      this.boltT = this.boltDur;
    }
    if (me.weapon === "p9x") this.slideKickT = 1;
    this.d.stats.shots++;
    this.aimBasis();
    const start = new THREE.Vector3();
    const base = new THREE.Vector3();
    this.aimRay(start, base);
    const up = new THREE.Vector3().crossVectors(this.right, base);
    const spread = this.spread();
    const muzzle = this.viewMuzzle.getWorldPosition(new THREE.Vector3());
    const struck = new Map<Actor, { damage: number; head: boolean; pos: THREE.Vector3 }>();
    const vehDmg = new Map<number, { dmg: number; point: THREE.Vector3 }>();
    const tireDmg = new Map<number, { dmg: number; point: THREE.Vector3; v: number; w: number }>();
    const doorDmg = new Map<number, { dmg: number; x: number; y: number; z: number; dx: number; dy: number; dz: number; lock: boolean }>();
    const ends: [number, number, number][] = [];
    const dir = new THREE.Vector3();
    const enemies = this.enemies();

    for (let i = 0; i < def.pellets; i++) {
      const a = rand(0, TAU);
      const r = Math.sqrt(Math.random()) * spread;
      dir.copy(base).addScaledVector(this.right, Math.cos(a) * r).addScaledVector(up, Math.sin(a) * r).normalize();
      // sniper gravity: dead-on inside the zero range, then the bullet falls
      // below the line of sight with distance (drop grows quadratically)
      let shotRange = def.range;
      if (def.fireMode === "bolt") {
        const w0 = world.raycastHit(start, dir, def.range, 0, true);
        let tHit = Infinity;
        for (const e of enemies) {
          const h0 = e.intersect(start, dir, def.range, this.grow());
          if (h0 && h0.t < tHit) tHit = h0.t;
        }
        // a penetrable wall before the target doesn't shorten the flight
        if (w0 && w0.t < tHit && w0.thickness > def.penetration) tHit = w0.t;
        if (!Number.isFinite(tHit)) tHit = w0 ? w0.t : def.range;
        const drop = tHit > SNIPER_ZERO ? (0.5 * GRAVITY * tHit * (tHit - SNIPER_ZERO)) / (def.bulletVelocity * def.bulletVelocity) : 0;
        if (drop > 0.001) {
          const end0 = start.clone().addScaledVector(dir, tHit).addScaledVector(up, -drop);
          shotRange = start.distanceTo(end0);
          dir.copy(end0).sub(start).normalize();
        }
      }
      // breakable glass: the pane (if crossed before the endpoint) shatters and
      // the bullet continues straight through at 85% velocity/damage
      const glassHit = world.raycastGlass(start, dir, shotRange);
      let glassDone = false;
      let glassMult = 1;
      // wallbangs: keep going through thin walls while the penetration budget lasts
      let origin = start.clone();
      let budget = def.penetration;
      let mult = 1;
      let end = new THREE.Vector3();
      for (let pen = 0; pen < 4; pen++) {
        const wall = world.raycastHit(origin, dir, shotRange, 0, true);
        const wallT = wall ? wall.t : def.range;
        let best = wallT;
        let target: Actor | null = null;
        let head = false;
        let limb = false;
        for (const e of enemies) {
          const hit = e.intersect(origin, dir, best, this.grow());
          if (hit) {
            best = hit.t;
            target = e;
            head = hit.head;
            limb = hit.limb;
          }
        }
        if (glassHit && !glassDone && glassHit.t < origin.distanceTo(start) + best) {
          glassDone = true;
          glassMult = 0.85;
          const paneIdx = world.glass.indexOf(glassHit.pane);
          if (paneIdx >= 0) {
            const gp = start.clone().addScaledVector(dir, glassHit.t);
            const u = clamp((glassHit.pane.axis === "x" ? gp.x - glassHit.pane.x : gp.z - glassHit.pane.z) / glassHit.pane.w + 0.5, 0, 1);
            const v = clamp(0.5 + (gp.y - glassHit.pane.y) / glassHit.pane.h, 0, 1);
            // snipers and multi-pellet guns shatter outright; rifles/SMGs crack first, break on the next hit
            const heavy = def.fireMode === "bolt" || def.pellets > 1;
            const stage = world.hitGlassPane(paneIdx, { u, v, heavy });
            const gd = gp.distanceTo(camera.position);
            const gpan = -Math.sin(wrapAngle(Math.atan2(gp.x - me.pos.x, gp.z - me.pos.z) - this.yaw)) * 0.8;
            if (stage === "cracked") {
              effects.puff(gp, 0xe8f4ff, 0.55, 0.4, 0.15, 0.5, 1.4);
              audio.glassCrack(clamp(1 - gd / 70, 0.12, 1), gpan);
            } else if (stage === "broken") {
              effects.shardBurst(gp, dir);
              effects.splinters(gp, dir, false); // mullion cross shatters too
              effects.dropGlitter(gp, glassHit.pane.y - glassHit.pane.h / 2);
              audio.glass(clamp(1 - gd / 70, 0.12, 1), gpan);
            }
            this.d.req({ k: "glass", i: paneIdx, u, v, heavy, dir: [dir.x, dir.y, dir.z] });
          }
        }
        // tires are checked BEFORE the chassis box: a wheel hit pops rubber,
        // not hull — vehicle hulls still eat bullets outright (cabin cover)
        const th = raycastTires(this.d.vehicles, origin, dir, best, me.veh);
        const vh = raycastVehicles(this.d.vehicles, origin, dir, best, me.veh);
        if (th && th.t < best && (!vh || th.t <= vh.t)) {
          end.copy(origin).addScaledVector(dir, th.t);
          const tdist = th.point.distanceTo(me.pos);
          const key = th.i * 4 + th.w;
          const prevT = tireDmg.get(key);
          tireDmg.set(key, { dmg: (prevT?.dmg ?? 0) + damageAt(def, tdist) * mult * glassMult, point: th.point, v: th.i, w: th.w });
          effects.puff(th.point, 0x2b2b2b, 0.3, 0.5, 0.35, 0.7, 1.8);
          effects.burst(th.point, 0x555049, 4, 2.2, 0.045);
          break;
        }
        if (vh && vh.t < best) {
          end.copy(origin).addScaledVector(dir, vh.t);
          const vdist = vh.point.distanceTo(me.pos);
          const prevV = vehDmg.get(vh.i);
          vehDmg.set(vh.i, { dmg: (prevV?.dmg ?? 0) + damageAt(def, vdist) * def.vehicleDmgMult * mult * glassMult, point: vh.point });
          effects.burst(vh.point, 0xffc46b, 5, 2.8, 0.05);
          effects.puff(vh.point, 0x8a8f94, 0.3, 0.5, 0.8, 0.5, 1.6);
          break;
        }
        // explosive fuel barrels: the round cooks it off (host confirms)
        const bh = world.raycastBarrel(origin, dir, best);
        if (bh && bh.t < best) {
          end.copy(origin).addScaledVector(dir, bh.t);
          if (world.explodeBarrelLocal(bh.i)) {
            const bp = start.clone().addScaledVector(dir, origin.distanceTo(start) + bh.t);
            effects.fireball(bp);
            const bd = bp.distanceTo(camera.position);
            audio.boom(clamp(1 - bd / 130, 0.1, 1), -Math.sin(wrapAngle(Math.atan2(bp.x - me.pos.x, bp.z - me.pos.z) - this.yaw)) * 0.8);
            this.d.req({ k: "barrel", i: bh.i });
          }
          break;
        }
        // shut doors eat bullets (host owns door HP; resolve + predict locally)
        const dh = world.raycastDoor(origin, dir, shotRange);
        if (dh.i >= 0 && dh.t < best) {
          end.copy(origin).addScaledVector(dir, dh.t);
          const dDoor = world.doors[dh.i];
          const ddist = dh.t + origin.distanceTo(start);
          const prevD = doorDmg.get(dh.i);
          doorDmg.set(dh.i, {
            dmg: (prevD?.dmg ?? 0) + damageAt(def, ddist) * mult * glassMult,
            x: end.x, y: end.y, z: end.z, dx: dir.x, dy: dir.y, dz: dir.z,
            lock: dh.lock || prevD?.lock || false,
          });
          effects.splinters(end, dir, dDoor.steel);
          if (dDoor.steel) effects.burst(end, 0xffc46b, 5, 3, 0.045);
          effects.puff(end, 0x6b5a48, 0.2, 0.4, 0.4, 0.5, 1.8);
          break;
        }
        if (target) {
          end.copy(origin).addScaledVector(dir, best);
          const dist = target.pos.distanceTo(me.pos);
          const zone = head ? def.headMult * (target.kind === "heavy" ? 0.65 : 1) : limb ? def.limbMult : 1;
          let damage = damageAt(def, dist) * mult * zone * glassMult;
          // designated one-shot headshot weapons drop a full-HP/armor target inside their zero
          if (head && def.oneShotHeadshotMaxM > 0 && dist <= def.oneShotHeadshotMaxM) damage = Math.max(damage, 255);
          const prev = struck.get(target);
          struck.set(target, { damage: (prev?.damage ?? 0) + damage, head: head || !!prev?.head, pos: end.clone() });
          effects.burst(end, 0x9e141c, head ? 9 : 4, 2.6, 0.065);
          break;
        }
        if (!wall) {
          end.copy(origin).addScaledVector(dir, shotRange);
          break;
        }
        if (wall.thickness <= budget && pen < 3) {
          budget -= wall.thickness;
          mult *= 0.6;
          origin.addScaledVector(dir, wall.t + wall.thickness + 0.06);
          continue;
        }
        end.copy(origin).addScaledVector(dir, wall.t);
        effects.burst(end, 0xa08f70, 4, 2.6, 0.055);
        effects.puff(end, 0xc2b59a, 0.22, 0.45, 0.4, 0.55, 2);
        break;
      }
      if (ends.length < 4) ends.push([end.x, end.y, end.z]);
      if (i < 4) effects.tracer(muzzle, end);
    }

    const w = WEAPON_ORDER.indexOf(me.weapon);
    this.d.req({ k: "shot", w, m: [muzzle.x, muzzle.y, muzzle.z], ends });
    if (this.d.crateAt) {
      for (const e of ends) {
        const cid = this.d.crateAt(e[0], e[1], e[2]);
        if (cid >= 0) {
          const cd = Math.hypot(e[0] - me.pos.x, e[1] - me.pos.y, e[2] - me.pos.z);
          this.d.req({ k: "crateHit", id: cid, dmg: damageAt(def, cd) });
          effects.burst(this.v1.set(e[0], e[1], e[2]), 0xffc46b, 5, 2.8, 0.05);
        }
      }
    }
    // shots connecting with a redeploy balloon canopy (host owns its HP)
    {
      const eye = this.d.camera.position;
      const wallT = world.raycast(eye, this.forward, def.range, 0, true);
      for (const z of world.zips) {
        if (z.kind !== "balloon" || !world.balloons[z.balloon]?.ready) continue;
        const t = balloonRayHit(z, eye.x, eye.y, eye.z, this.forward.x, this.forward.y, this.forward.z, def.range);
        if (t >= 0 && t < wallT) {
          this.d.req({ k: "balloonHit", id: z.balloon, dmg: damageAt(def, t) });
          effects.burst(this.v1.copy(eye).addScaledVector(this.forward, t), 0xffc46b, 6, 3, 0.06);
          this.d.marker("hit");
          break;
        }
      }
    }
    // shots connecting with a Counter-Radar Drone (host owns its HP)
    if (this.d.pickups && this.d.pickups.drones.size > 0) {
      const eye = this.d.camera.position;
      const wallT = world.raycast(eye, this.forward, def.range, 0, true);
      for (const d of this.d.pickups.drones.values()) {
        const dx = d.group.position.x - eye.x, dy = d.group.position.y - eye.y, dz = d.group.position.z - eye.z;
        const t = dx * this.forward.x + dy * this.forward.y + dz * this.forward.z;
        if (t <= 0 || t >= wallT) continue;
        const px = eye.x + this.forward.x * t, py = eye.y + this.forward.y * t, pz = eye.z + this.forward.z * t;
        if (Math.hypot(px - d.group.position.x, py - d.group.position.y, pz - d.group.position.z) > 1.9) continue;
        const dd = Math.hypot(dx, dy, dz);
        this.d.req({ k: "droneHit", id: d.id, dmg: damageAt(def, dd) });
        effects.burst(this.v1.copy(d.group.position), 0xffc46b, 7, 3.2, 0.06);
        this.d.marker("hit");
        break;
      }
    }
    if (struck.size) this.d.stats.hits++;
    for (const [vi, hit] of vehDmg) {
      if (hit.dmg > 0) this.d.marker("veh");
      this.d.req({ k: "vehHit", v: vi, dmg: hit.dmg, x: hit.point.x, y: hit.point.y, z: hit.point.z });
    }
    for (const [, hit] of tireDmg) {
      if (hit.dmg > 0) this.d.marker("hit");
      this.d.req({ k: "tireHit", v: hit.v, w: hit.w, dmg: hit.dmg, x: hit.point.x, y: hit.point.y, z: hit.point.z });
    }
    for (const [di, hit] of doorDmg) {
      const res = world.damageDoor(di, hit.dmg, hit.lock);
      world.addScorch(di, hit.x, hit.y, hit.z);
      const dDoor = world.doors[di];
      if (res.broke) {
        effects.doorDebris(this.v1.set(hit.x, hit.y, hit.z), this.v2.set(hit.dx, hit.dy, hit.dz), dDoor.steel);
        audio.doorCrunch(0.9, 0);
      } else {
        audio.doorHit(dDoor.steel, 0.9, 0);
        if (res.lock) audio.doorKick(0.8, 0);
      }
      this.d.req({ k: "doorHit", i: di, dmg: hit.dmg, x: hit.x, y: hit.y, z: hit.z, dx: hit.dx, dy: hit.dy, dz: hit.dz, lock: hit.lock || undefined });
    }
    for (const [target, hit] of struck) {
      this.d.marker(hit.head ? "head" : target.armor > 0 ? "armor" : "hit");
      this.d.dmg(hit.pos, hit.damage, hit.head);
      if (hit.head) audio.headshot();
      else if (target.armor > 0) audio.armorHit();
      else audio.hit();
      this.d.req({ k: "hit", t: target.id, dmg: hit.damage, head: hit.head, w });
    }

    // recoil climbs upward with a slight alternating horizontal drift, then recovers
    const kick = def.recoil * (this.aimT > 0.5 ? 0.7 : 1) * (me.stance === 2 ? 0.45 : me.stance === 1 ? 0.75 : 1);
    this.pitch = Math.min(0.95, this.pitch + kick);
    this.recoil += kick;
    // horizontal recoil is a small deterministic alternating drift (tiny when
    // scoped with the sniper) — never random, so shots stay predictable
    const driftScale = def.fireMode === "bolt" && this.aimT > 0.5 ? 0.25 : 1;
    this.yaw += 0.22 * this.recoilSide * kick * driftScale;
    // visual-only camera weight: pitch climbs, roll bucks with the drift side
    this.camPitchKick = Math.min(0.05, this.camPitchKick + kick * 0.55);
    this.camRollKick = clamp(this.camRollKick + kick * 0.5 * this.recoilSide, -0.035, 0.035);
    this.recoilSide *= -1;
    this.bloom = Math.min(this.bloom + def.recoil * 1.2, 0.04);
    const heavy = def.pellets > 1 || def.fireMode === "bolt";
    this.shake = Math.max(this.shake, heavy ? 0.16 : 0.05);
    this.viewKick = Math.min(1, this.viewKick + def.recoil * 22);
    // eject a shell from the side of the gun
    const port = this.v1.copy(camera.position).addScaledVector(this.right, 0.22);
    port.y -= 0.12;
    port.addScaledVector(this.forward, 0.25);
    effects.eject(port, this.right, this.forward);
    effects.muzzle(muzzle, heavy ? 0.85 : 0.55, true);
    me.soldier.recoil();
    audio.shot(me.weapon, 1, 0, 0, world.isInside(me.pos.x, me.pos.z), me.suppressed);
    this.leftGripT = 0.22;
  }

  /** End plating immediately (fire/ADS/swap/reload/heal all funnel here); the gun snaps back up in ~0.15s. */
  private stopPlating() {
    this.plateAnim.cancel();
    this.plateT = -1;
    this.plateDriveT = 0;
  }

  private updateHealing(dt: number) {
    const me = this.me;
    // driving uses the third-person camera: consumables still work, but the
    // first-person plate/stim viewmodels stay hidden (no FPP shield in TPP)
    if (me.veh >= 0) {
      this.stimVm.visible = false;
      this.plateAnim.group.visible = false;
    }
    // combat stim: 0.45s syringe jab -> +100 HP over 1.4s, stamina refill, 2.5s +10% burst
    const stimTap = this.d.input.consume("stim");
    if (stimTap && this.optic.mode === "ballistic" && this.aimT > 0.5) {
      this.lockRange(); // B while scoped through Ballistic Smart = range zero (stim stays on B otherwise)
    } else if (stimTap) {
      this.useStim(); // 0.45 s jab — sprint/slide/hip-fire stay live (no plate/heal cancel)
    }
    if (this.stimAnimT > 0) {
      this.stimAnimT -= dt;
      if (this.stimAnimT <= 0 && !this.stimApplied) {
        this.stimApplied = true;
        this.stimHealT = 1.4; // +100 HP streamed over 1.4 s
        this.stimT = 2.5;
        this.stamina = 1; // 100% tac-sprint stamina refill
        this.tacExhausted = false;
        this.stimFlashK = 1;
        this.d.audio.stim();
      }
    }
    if (this.stimHealT > 0) {
      this.stimHealT -= dt;
      me.hp = Math.min(100, me.hp + (100 / 1.4) * dt);
    }
    if (this.stimT > 0) {
      this.stimT -= dt;
      this.tacExhausted = false; // burst keeps tac-sprint breathing room for 2.5 s
    }
    // UAV: U brings up a 20s sweep (a 3-kill streak triggers it automatically too).
    // Launching while one is already airborne stacks it: 3 stacked = Advanced UAV.
    if (this.d.input.consume("uav") && this.uavCharges > 0) {
      this.uavCharges--;
      if (this.uavT <= 0) this.uavStack = 1;
      else this.uavStack = Math.min(3, this.uavStack + 1);
      this.uavT = 20;
      this.d.audio.uav();
    }
    this.uavT = Math.max(0, this.uavT - dt);
    if (this.uavT <= 0) this.uavStack = 0;
    this.counterT = Math.max(0, this.counterT - dt);
    me.counterT = this.counterT; // mirror for the host snapshot (enemy minimap scramble)
    if (this.d.input.consume("trophy") && !me.downed) this.deployTrophy();
    if (this.d.input.consume("heal")) {
      if (this.heal >= 0) this.heal = -1;
      else if (this.medkits > 0 && me.hp < 100) {
        this.heal = 0;
        this.reloadT = 0;
        this.stopPlating();
      }
    }
    if (this.heal >= 0) {
      this.heal += dt;
      if (this.heal >= HEAL_TIME) {
        this.heal = -1;
        this.medkits--;
        this.d.req({ k: "heal" });
        this.d.audio.heal();
      }
    }
    if (this.d.input.consume("plate")) {
      if (this.plateT >= 0) this.stopPlating();
      else if (this.plates > 0 && me.armor < MAX_ARMOR) {
        this.plateT = 0;
        if (me.veh < 0) this.plateAnim.start(false);
        else {
          this.plateDriveT = 0;
          this.plateAnim.group.visible = false;
        }
        this.heal = -1;
        this.reloadT = 0;
      }
    }
    this.plateFlashT = Math.max(0, this.plateFlashT - dt * 2.2);
    if (this.plateT >= 0) {
      if (me.veh >= 0) {
        // silent in-vehicle plating: same cadence, no FPP shield in the TPP view
        this.plateAnim.group.visible = false;
        this.plateDriveT += dt;
        if (this.plateDriveT >= 0.9 / this.plateSpeedK()) {
          this.plateDriveT = 0;
          if (this.plates > 0 && me.armor < MAX_ARMOR) {
            this.plates--;
            me.armor = Math.min(MAX_ARMOR, me.armor + this.plateValue());
            this.plateFlashT = 1;
            this.d.stats.platesUsed++;
            this.d.audio.plateSfx("plateInserted");
            if (this.loadout.perks[1] === "rapidmend") this.d.req({ k: "mend" });
          }
          if (this.plates <= 0 || me.armor >= MAX_ARMOR) this.stopPlating();
        }
      } else if (this.d.input.aiming()) this.stopPlating(); // ADS cancels instantly, like Battle-royale
      else {
        // plates chain seamlessly (weapon stays dropped) until armor is full or plates run out
        const ev = this.plateAnim.update(dt * this.plateSpeedK(), this.plates > 0 && me.armor < MAX_ARMOR, clamp(me.speed / 8, 0, 1), this.t);
        if (ev === "pull") this.d.audio.plateSfx("pull");
        else if (ev === "shove") this.d.audio.plateSfx("shove");
        else if (ev === "plateInserted") {
          this.plates--;
          me.armor = Math.min(MAX_ARMOR, me.armor + this.plateValue());
          this.plateFlashT = 1;
          this.d.stats.platesUsed++;
          this.d.audio.plateSfx("plateInserted");
          if (this.loadout.perks[1] === "rapidmend") this.d.req({ k: "mend" });
        } else if (ev === "finished") this.stopPlating();
      }
    } else if (me.veh < 0 && !this.plateAnim.active) {
      // plating already stopped (cancelled by ADS/fire/heal/swap): keep ticking
      // the inactive animation so weaponHideAmount eases the gun back up over
      // ~0.15s instead of leaving it shifted down-right until the next plate
      this.plateAnim.update(dt, false, 0, this.t);
    }
  }

  /** N: plant a Trophy System at your feet — or stick it on the nearest hull's roof. */
  private deployTrophy() {
    const me = this.me;
    const world = this.d.world;
    if (this.trophies <= 0 || !me.alive) return;
    let veh = me.veh;
    if (veh < 0) {
      let bestD = 3.6;
      this.d.vehicles.forEach((v, i) => {
        if (v.exploded) return;
        const d = v.pos.distanceTo(me.pos);
        if (d < bestD) {
          bestD = d;
          veh = i;
        }
      });
    }
    let x = me.pos.x;
    let y = world.getHeight(me.pos.x, me.pos.z) + 0.4;
    let z = me.pos.z;
    if (veh >= 0) {
      const v = this.d.vehicles[veh];
      if (!v || v.exploded) return;
      x = v.pos.x;
      y = v.pos.y + v.spec.hitH + 0.45;
      z = v.pos.z;
    }
    this.trophies--;
    this.d.audio.swap();
    this.d.effects.burst(this.v1.set(x, y + 0.4, z), 0x53d8ff, 14, 3.5, 0.1);
    this.d.say("TROPHY SYSTEM", veh >= 0 ? "stuck on the roof" : "deployed", "info");
    this.d.req({ k: "trophy", x, y, z, veh });
  }

  get healProgress() {
    return this.heal >= 0 ? this.heal / HEAL_TIME : -1;
  }

  get plateProgress() {
    if (this.plateT < 0) return -1;
    return this.me.veh >= 0 ? clamp(this.plateDriveT / 0.9, 0, 1) : this.plateAnim.progress;
  }

  /** 0..1 white flash on the armor segment that just filled (HUD). */
  get plateFlash() {
    return this.plateFlashT;
  }

  get uavActive() {
    return this.uavT > 0;
  }

  get advancedUav() {
    return this.uavT > 0 && this.uavStack >= 3;
  }

  get counterActive() {
    return this.counterT > 0;
  }

  get stimActive() {
    return this.stimT > 0;
  }

  /** currently fitted optic for the weapon in hand */
  get opticId(): OpticId {
    return this.optics[this.me.weapon];
  }
  set opticId(o: OpticId) {
    this.optics[this.me.weapon] = o;
    const slot = OPTIC_ATTACHMENT[o];
    if (slot && opticLegal(WEAPONS[this.me.weapon], slot)) {
      this.attachments[this.me.weapon] = { ...this.attachments[this.me.weapon], optic: slot };
    }
    this.applyViewWeapon(this.me.weapon);
    this.syncAttachmentState(this.me.weapon);
  }

  get optic() {
    return OPTICS[this.opticId];
  }

  opticOf(id: WeaponId): OpticId {
    return this.optics[id];
  }

  /** magnified modes that render the clean 2D sight picture: dedicated
   *  overlay scopes always; canted only on its 4x main tube; flip only
   *  when the magnifier is engaged. (Looking down a long 3D tube from eye
   *  relief shows mostly dark tube interior — the reported "not a proper
   *  scope" Eagle picture.) */
  private get overlayActive() {
    const o = this.optic;
    if (o.scopeMode === "2d_overlay") return true;
    if (o.mode === "canted") return !this.cantOn;
    if (o.mode === "flip") return this.flipOn;
    return false;
  }

  /** 0..1 scope-overlay fade: fades in as the gun comes up, so the reticle never pops */
  get scopeK() {
    return this.overlayActive ? smooth(clamp((this.aimT - 0.5) / 0.32, 0, 1)) : 0;
  }

  /** fully scoped in: 3D gun + hands hidden behind the 2D scope overlay */
  get scoped() {
    return this.overlayActive && this.aimT >= 0.72;
  }

  /** subtle reticle drift inside the 2D scope lens (px); >=6x glass adds a
   *  gentle figure-8 breathing sway (stilled by breath-hold, worsened in exhale) */
  get scopeSwayX() {
    let x = this.swayX * 26;
    if (this.optic.zoomFactor >= 6 && this.aimT > 0.5) {
      const amp = this.breathT > 0 ? 0.6 : this.breathCd > 0 ? 7 : 2.2;
      x += Math.sin(this.t * 0.9) * amp + Math.sin(this.t * 2.3 + 1.1) * amp * 0.45;
    }
    return x;
  }

  get scopeSwayY() {
    let y = -this.swayY * 26;
    if (this.optic.zoomFactor >= 6 && this.aimT > 0.5) {
      const amp = this.breathT > 0 ? 0.6 : this.breathCd > 0 ? 7 : 2.2;
      y += Math.cos(this.t * 0.9 + 0.7) * amp;
    }
    return y;
  }

  /** ADS FOV right now (primary or toggled mode) */
  private fovNow(): number {
    const o = this.optic;
    if (o.mode === "canted" && this.cantOn) return o.fovAlt ?? o.fov;
    if (o.mode === "flip" && this.flipOn) return o.fovAlt ?? o.fov;
    if (o.mode === "varzoom" && this.varHi) return o.fovAlt ?? o.fov;
    return o.fov;
  }

  /** look-sensitivity multiplier right now (primary or toggled mode) */
  private sensNow(): number {
    const o = this.optic;
    if (o.mode === "canted" && this.cantOn) return o.sensAlt ?? o.sensMultiplier;
    if (o.mode === "flip" && this.flipOn) return o.sensAlt ?? o.sensMultiplier;
    if (o.mode === "varzoom" && this.varHi) return o.sensAlt ?? o.sensMultiplier;
    return o.sensMultiplier;
  }

  /** eye relief right now, blended through cant/flip/zoom transitions */
  private eyeNow(): number {
    const o = this.optic;
    if (o.mode === "canted" && o.eyeAlt !== undefined) return lerp(o.eyeRelief, o.eyeAlt, this.cantK);
    if (o.mode === "flip" && o.eyeAlt !== undefined) return lerp(o.eyeRelief, o.eyeAlt, this.flipK);
    if (o.mode === "varzoom" && o.eyeAlt !== undefined) return lerp(o.eyeRelief, o.eyeAlt, this.varK);
    return o.eyeRelief;
  }

  /** any toggled optic mode currently engaged (HUD badge) */
  get opticAltActive(): boolean {
    return this.cantOn || this.flipOn || this.varHi || this.thermalMode > 0;
  }

  /** 0..1 ADS blend (engine marker/tag hygiene while aiming) */
  get adsK(): number {
    return this.aimT;
  }

  /** HOLO-THERM 3D screen mesh (engine FLIR pass binds its texture while active) */
  get thermalScreenMesh(): THREE.Mesh | null {
    return this.opticScreen;
  }

  /** thermal heat-vision rendering right now (ADS through a live thermal optic) */
  get thermalActive(): boolean {
    return this.thermalMode > 0 && this.aimT > 0.5 && this.me.alive && !this.me.downed;
  }

  /** 0 = orange-hot, 1 = white-hot */
  get thermalPal(): number {
    return this.thermalMode === 2 ? 1 : 0;
  }

  /** 0 none · 1 breath held (steady) · 2 exhale recovery */
  get breathState(): number {
    return this.breathT > 0 ? 1 : this.breathCd > 0 ? 2 : 0;
  }

  get breathLeft(): number {
    return this.breathT > 0 ? Math.max(0, 4.5 - this.breathT) : 0;
  }

  get rangeDist(): number {
    return this.rangeLive;
  }
  get rangeLock(): number {
    return this.rangeLocked;
  }

  /** ballistic drop dot offset as a fraction of the lens radius (same gravity
   *  model as the bolt-action shot solver: zeroed at 90 m, drop beyond). The
   *  true drop at 250 m is ~1 mrad (under 1% of the lens), so the indicator
   *  is display-amplified x12 to read inside the glass — monotonic in the
   *  real solver drop, which is computed exactly from velocity + gravity. */
  get dropK(): number {
    if (this.rangeLocked <= 0 || this.optic.mode !== "ballistic") return 0;
    const d = this.rangeLocked;
    if (d <= SNIPER_ZERO) return 0;
    const v = this.effDef(this.me.weapon).bulletVelocity;
    const dropM = (0.5 * GRAVITY * d * (d - SNIPER_ZERO)) / (v * v);
    const ang = dropM / d;
    const fovRad = THREE.MathUtils.degToRad(this.fovNow());
    return clamp((Math.tan(ang) / Math.tan(fovRad / 2)) * 12, 0, 0.95);
  }

  /** dynamic scope-shadow drift (px): fast flicks + recoil kick shove the
   *  lens shadow, then it settles back to centre */
  get scopeShadowX(): number {
    return this.shadowX * this.scopeK;
  }
  get scopeShadowY(): number {
    return this.shadowY * this.scopeK;
  }

  /** guaranteed cleanup: modes never survive ADS exit, swaps, vehicles, death */
  private resetOpticModes() {
    this.cantOn = false;
    this.flipOn = false;
    this.varHi = false;
    this.thermalMode = 0;
    this.rangeLocked = -1;
    this.rangeLive = -1;
    this.breathT = 0;
    if (this.opticScreen) (this.opticScreen.material as THREE.MeshBasicMaterial).color.setHex(0x24333d);
  }

  /** T / middle-mouse while ADS drives the fitted optic's mode; off-ADS it pings */
  private toggleOpticMode(fromMouse: boolean) {
    const me = this.me;
    if (!me.alive || me.downed || me.veh >= 0) return;
    const mode = this.optic.mode;
    if (this.aimT <= 0.35 || mode === "none") {
      if (fromMouse) this.placePing();
      return;
    }
    const audio = this.d.audio;
    switch (mode) {
      case "canted":
        this.cantOn = !this.cantOn;
        audio.opticToggle();
        break;
      case "flip":
        this.flipOn = !this.flipOn;
        audio.opticToggle();
        break;
      case "thermal": {
        const maxMode = this.opticId === "atherm" ? 2 : 1; // atherm cycles off -> orange -> white
        this.thermalMode = this.thermalMode >= maxMode ? 0 : this.thermalMode + 1;
        audio.opticToggle();
        break;
      }
      case "varzoom":
        this.varHi = !this.varHi;
        audio.opticZoom();
        break;
      case "ballistic":
        this.lockRange();
        break;
    }
  }

  /** BALLISTIC SMART: lock the live rangefinder distance as the scope zero */
  private lockRange() {
    if (this.optic.mode !== "ballistic" || this.aimT <= 0.35) return;
    if (this.rangeLive > 0) {
      this.rangeLocked = this.rangeLive;
      this.d.audio.rangeZero();
      this.d.say(`ZERO ${Math.round(this.rangeLocked)} m`, "ballistic drop set", "info");
    } else {
      this.d.say("NO RANGE", "aim at a surface to lock", "warn");
    }
  }

  /** throttled centre-line rangefinder raycast (ballistic optic only) */
  private updateRangefinder(dt: number) {
    const active = (this.optic.mode === "ballistic" || this.optic.mode === "thermal") && this.aimT > 0.5 && this.me.alive && !this.me.downed;
    if (!active) {
      this.rangeLive = -1;
      return;
    }
    this.rangeTickT -= dt;
    if (this.rangeTickT > 0) return;
    this.rangeTickT = 0.08;
    this.aimRay(this.rangeStart, this.rangeDir);
    const hit = this.d.world.raycastHit(this.rangeStart, this.rangeDir, 450, 0, true);
    let d = hit ? hit.t : Infinity;
    // terrain heightfield march (raycastHit only tests colliders, so open
    // hillsides/tree lines previously reported no range at all)
    const o = this.rangeStart, dir = this.rangeDir;
    let prevT = 0;
    for (let t = 2; t <= 450; t += 2) {
      const x = o.x + dir.x * t, y = o.y + dir.y * t, z = o.z + dir.z * t;
      if (y <= this.d.world.getHeight(x, z)) {
        let lo = prevT, hi = t;
        for (let i = 0; i < 7; i++) {
          const mid = (lo + hi) / 2;
          if (o.y + dir.y * mid <= this.d.world.getHeight(o.x + dir.x * mid, o.z + dir.z * mid)) hi = mid;
          else lo = mid;
        }
        if (hi < d) d = hi;
        break;
      }
      prevT = t;
    }
    for (const e of this.enemies()) {
      const h = e.intersect(this.rangeStart, this.rangeDir, d, 0.08);
      if (h) d = h.t;
    }
    for (const v of this.d.vehicles) {
      // ray-sphere against the vehicle hull (centre ~0.9 m up, r covers body)
      const cx = v.pos.x - o.x, cy = v.pos.y + 0.9 - o.y, cz = v.pos.z - o.z;
      const tca = cx * dir.x + cy * dir.y + cz * dir.z;
      if (tca <= 0 || tca >= d) continue;
      const d2 = cx * cx + cy * cy + cz * cz - tca * tca;
      const r = 2.3;
      if (d2 > r * r) continue;
      const tHit = tca - Math.sqrt(r * r - d2);
      if (tHit > 0) d = tHit;
    }
    this.rangeLive = Number.isFinite(d) ? d : -1;
    if (this.rangeLocked > 0 && this.rangeLive > 0 && Math.abs(this.rangeLocked - this.rangeLive) > 60) this.rangeLocked = -1; // re-aimed far away: drop the stale zero
  }

  /* -------------------------------------------------------------- camera */

  baseFov() {
    const wide = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(76) / 2) / this.d.camera.aspect);
    return clamp(THREE.MathUtils.radToDeg(wide), 62, 92);
  }

  updateCamera(dt: number, f: LocalFrame) {
    const me = this.me;
    const { camera, world, input } = this.d;
    const def = this.effDef(me.weapon);
    const onFoot = me.alive && me.air === GROUND && me.veh < 0 && !me.downed;
    const passenger = me.veh >= 0 && me.seat > 0;
    const atvRear = passenger && this.d.vehicles[me.veh]?.kind === "atv"; // exposed rack gunner may ADS
    const wantsAim = (onFoot || atvRear || (me.alive && (me.air === FALL || me.air === ZIP) && me.veh < 0)) && !f.blocked && f.mt >= me.gasUntil && input.aiming() && this.switchT <= 0 && this.sprintOut <= 0 && this.adsBlockT <= 0 && this.mantleT <= 0; // ADS allowed mid-reload; firing stays gated; Tear Gas forces hip fire
    // heavier weapons take longer to bring up to the eye
    this.aimT = damp(this.aimT, wantsAim ? 1 : 0, 2.6 / def.adsTime, dt);
    if (this.aimT < 0.06 && (this.cantOn || this.flipOn || this.varHi || this.thermalMode > 0 || this.rangeLocked > 0)) this.resetOpticModes();
    this.updateRangefinder(dt);
    // bolt-action: cycling the bolt drops the scope briefly (chamber kick), then it re-raises
    if (def.fireMode === "bolt" && this.boltT > this.boltDur * 0.35) this.aimT = damp(this.aimT, 0, 11, dt);
    const scoped = onFoot && this.scoped;
    const eyeAim = me.alive && (me.air === GROUND || me.air === FALL || me.air === ZIP) && me.veh < 0; // freefall + cable rides keep first-person gunplay
    // third person only while dropping in; ease back to first person after touchdown
    this.landBlend = damp(this.landBlend, eyeAim ? 0 : 1, eyeAim ? 11 : 7, dt);
    // stage-1 cargo-bay cinematic owns the camera while it runs
    const infilDrive = !!f.infilCam && me.alive && me.air === PLANE;
    if (infilDrive) this.wasInfilCam = true;
    else if (this.wasInfilCam) {
      this.wasInfilCam = false;
      this.yaw = f.planeYaw;
      this.pitch = -0.12;
    }
    this.aimBasis();
    const lean = me.alive ? me.leanT : 0;
    this.slideK = damp(this.slideK, this.slideT > 0 ? 1 : 0, 12, dt);
    // third-person pose flags for the landing camera / other viewers
    me.poseSlide = this.slideT > 0;
    me.poseTac = this.tacSprint;
    me.posePlating = this.plateT >= 0 && me.veh < 0;
    me.plateProg = me.posePlating ? this.plateAnim.progress : -1;
    const pivot = this.v1.set(me.pos.x, me.pos.y + (me.downed ? 0.58 : eyeHeight(me.stanceT)) - this.slideK * 0.32, me.pos.z);
    // subtle procedural head-bob while moving on foot (fades out in ADS)
    if (onFoot && this.grounded) {
      const bk = clamp(me.speed / 8, 0, 1) * (1 - this.aimT * 0.75);
      pivot.y += Math.sin(this.walkCycle * 2) * 0.02 * bk;
      pivot.addScaledVector(this.right, Math.cos(this.walkCycle) * 0.012 * bk);
    }
    // stair-step glide: the eye eases over tread snaps instead of stepping
    if (Math.abs(pivot.y - this.camEyeY) > 3) this.camEyeY = pivot.y;
    else this.camEyeY = damp(this.camEyeY, pivot.y, 16, dt);
    pivot.y = this.camEyeY;
    const cam = camera.position;
    let reach = 10;

    if (scoped || eyeAim) {
      // first person: the sight sits at the screen centre
      if (Math.abs(lean) > 0.01) pivot.addScaledVector(this.right, lean * 0.45);
      cam.copy(pivot).addScaledVector(this.right, 0.16).addScaledVector(this.forward, 0.05);
      // keep the eye out of walls and rocks
      const toCam = this.v2.copy(cam).sub(pivot);
      const len = toCam.length();
      if (len > 0.001) {
        toCam.divideScalar(len);
        const hit = world.raycast(pivot, toCam, len, 0.5);
        if (hit < len) cam.copy(pivot).addScaledVector(toCam, Math.max(0.05, hit - 0.05));
      }
      // just landed: pull back toward the third-person landing framing, then settle into first person
      if (!scoped && this.landBlend > 0.02) {
        cam.addScaledVector(this.forward, -7 * this.landBlend);
        cam.y += 1.15 * this.landBlend;
        cam.y = Math.max(cam.y, world.getHeight(cam.x, cam.z) + 0.2);
      }
      this.view.visible = !scoped && this.landBlend <= 0.25 && !me.downed;
      me.soldier.root.visible = !scoped && this.landBlend > 0.45;
    } else if (passenger) {
      // first person from the seat head position; me.pos already rides the
      // lean shift out to the door normal, so rig and camera move together
      const v = this.d.vehicles[me.veh];
      const sd = v.spec.seats[me.seat];
      pivot.set(me.pos.x, me.pos.y + sd.eye, me.pos.z);
      cam.copy(pivot).addScaledVector(this.right, 0.14).addScaledVector(this.forward, 0.06);
      // keep the eye out of the door frame when leaned
      const toCam = this.v2.copy(cam).sub(pivot);
      const len = toCam.length();
      if (len > 0.001) {
        toCam.divideScalar(len);
        const hit = world.raycast(pivot, toCam, len, 0.5);
        if (hit < len) cam.copy(pivot).addScaledVector(toCam, Math.max(0.05, hit - 0.05));
      }
      this.view.visible = this.leanAlpha > 0.55 || !Number.isFinite(sd.arcHalf);
      me.soldier.root.visible = false;
    } else if (infilDrive) {
      cam.copy(f.infilCam!.pos);
      this.view.visible = false;
      me.soldier.root.visible = false;
    } else {
      const offset = this.v2.copy(this.forward);
      if (!me.alive) {
        const aerial = this.d.aerialSpectate?.() ?? null;
        if (aerial) {
          // SURGE REDEPLOY: slow aerial orbit over the safe zone while the
          // 8 s countdown runs (camera handled by the lookAt override below)
          this.orbit += dt * 0.14;
          const gy = world.getHeight(aerial.x, aerial.z);
          (this.aerialLook ??= new THREE.Vector3()).set(aerial.x, gy + 2, aerial.z);
          // aim the shared rig: pivot at zone centre, offset up-and-out to
          // the aerial orbit radius (lookAt override below tracks the centre)
          pivot.set(aerial.x, gy + 2, aerial.z);
          offset.set(Math.sin(this.orbit) * 85, 103, Math.cos(this.orbit) * 85);
        } else {
          this.aerialLook = null;
          // spectate the killer / last living team-mate if one was assigned
          const spec = this.spectateId >= 0 ? this.d.actors[this.spectateId] : null;
          const sp = spec?.alive ? spec.pos : me.pos;
          this.orbit += dt * 0.35;
          const a = this.yaw + this.orbit;
          offset.set(-Math.sin(a) * 4.6, 1.3, -Math.cos(a) * 4.6);
          pivot.set(sp.x, sp.y + 1.2, sp.z);
        }
      } else if (me.air === PLANE) {
        offset.multiplyScalar(-24);
        offset.y += 4;
      } else if (me.air === FALL) {
        offset.multiplyScalar(-6.5);
        offset.y += 1.8;
      } else if (me.air === CHUTE) {
        offset.multiplyScalar(-8);
        offset.y += 1.4;
      } else {
        pivot.y = me.pos.y + 2;
        offset.multiplyScalar(-7);
        offset.y += 1.1;
      }
      let len = offset.length();
      offset.divideScalar(len);
      if (me.air !== PLANE) {
        const hit = world.raycast(pivot, offset, len + 0.25, 0.5);
        if (hit < len + 0.25) len = Math.max(0.3, hit - 0.25);
      }
      reach = len;
      cam.copy(pivot).addScaledVector(offset, len);
      cam.y = Math.max(cam.y, world.getHeight(cam.x, cam.z) + 0.2);
      this.view.visible = false;
      me.soldier.root.visible = !me.alive || reach > 2.4;
      me.chuteHide = reach <= 2.4;
    }

    if (this.shake > 0.001) {
      cam.x += rand(-1, 1) * this.shake * 0.12;
      cam.y += rand(-1, 1) * this.shake * 0.12;
      this.shake = damp(this.shake, 0, 10, dt);
    }
    if (!me.alive) {
      if (this.aerialLook) {
        camera.lookAt(this.aerialLook.x, this.aerialLook.y, this.aerialLook.z);
      } else {
        const spec = this.spectateId >= 0 ? this.d.actors[this.spectateId] : null;
        const sp = spec?.alive ? spec.pos : me.pos;
        camera.lookAt(sp.x, sp.y + 0.9, sp.z);
      }
    }
    else {
      camera.lookAt(infilDrive ? this.v2.copy(f.infilCam!.look) : this.v2.copy(cam).add(this.forward));
      if (!infilDrive) {
        // spring-settled recoil weight + directional strafe tilt (±1.1°)
        this.camPitchKick = damp(this.camPitchKick, 0, 11, dt);
        this.camRollKick = damp(this.camRollKick, 0, 12, dt);
        this.zipTilt = damp(this.zipTilt, me.air === ZIP ? this.zipTiltK : 0, 6, dt); // cable-ride pendulum lean
        const strafe = onFoot && this.grounded && !f.blocked ? this.d.input.move().x : 0;
        this.strafeTilt = damp(this.strafeTilt, -strafe * 0.0192, 8, dt);
        camera.rotateX(this.plateAnim.cameraPitchKick - this.diveK * 0.4 + this.camPitchKick); // chest-shove nod + dolphin-dive arc
        camera.rotateZ(this.plateAnim.cameraRollKick + this.camRollKick + this.strafeTilt + this.zipTilt);
      }
      if (this.ejectRollT > 0) {
        // 0.35 s roll-stabilize as you clear the ramp
        this.ejectRollT = Math.max(0, this.ejectRollT - dt);
        const ek = clamp(this.ejectRollT / 0.35, 0, 1);
        camera.rotateZ(ek * ek * 0.5 * Math.sin((1 - ek) * 7));
      }
      if (this.chuteJoltT > 0) {
        // canopy inflation throws the camera up for a beat
        this.chuteJoltT = Math.max(0, this.chuteJoltT - dt);
        const jk = clamp(this.chuteJoltT / 0.3, 0, 1);
        camera.rotateX(0.22 * jk * jk);
      }
      if (onFoot) camera.rotateZ(-lean * 0.085 - this.strafeK * 0.026 + this.slideK * 0.0785 * this.slideRollDir + this.meleeRoll);
      // scoped breathing sway; HOLD Shift while scoped >=6x to hold breath
      // (up to 4.5 s dead-steady, then a 2.5 s exhale-recovery sway)
      if (scoped && this.optic.zoomFactor >= 6) {
        this.breathCd = Math.max(0, this.breathCd - dt);
        const holding = input.sprintHeld() && this.breathCd <= 0;
        if (holding) {
          if (this.breathT <= 0) {
            this.d.audio.breathHold();
            input.sprintLocked = false; // that Shift is for breath, not sprint-lock
          }
          this.breathT += dt;
          if (this.breathT >= 4.5) { this.breathT = 0; this.breathCd = 2.5; } // lungs spent: forced exhale
        } else if (this.breathT > 0) {
          if (this.breathT >= 0.4) this.breathCd = 2.5; // meaningful hold -> brief recovery sway
          this.breathT = 0;
        }
        const sway = this.breathT > 0 ? 0.12 : this.breathCd > 0 ? 1.9 : 1;
        camera.rotateX(Math.sin(this.t * 0.9) * 0.0007 * sway);
        camera.rotateY(Math.sin(this.t * 0.7 + 1.3) * 0.0009 * sway);
      } else {
        this.breathT = 0;
        this.breathCd = Math.max(0, this.breathCd - dt);
      }
    }

    const base = this.baseFov();
    let fov = lerp(base, this.fovNow(), this.aimT); // absolute ADS FOV from the fitted optic (mode-aware)
    // locomotion FOV kicks: sprint +5, tac-sprint +6, slide +15 (ADS takes over via aimT)
    if (me.alive && me.air === GROUND) {
      const kick = this.slideT > 0 ? 15 : this.tacSprint ? 6 : this.sprinting ? 5 : 0;
      fov += (kick + (this.stimT > 0 ? 6 : 0)) * (1 - this.aimT); // stim cyan FOV surge
      if (this.silentT > 0) fov += 5 * (1 - this.aimT); // SILENT STEP speed-FOV kick
    }
    if (me.alive && me.air === FALL) fov += this.airDive * 17; // dive-speed FOV kick
    const next = damp(camera.fov, fov, 16, dt);
    if (Math.abs(next - camera.fov) > 0.01) {
      camera.fov = next;
      camera.updateProjectionMatrix();
    }
    this.updateView(dt);
    this.updateAim(dt, f);
  }

  /** Is a wall right in front of the gun? Pull the view-model back so it never clips. */
  private gunBlocked() {
    const me = this.me;
    const eye = this.v2.set(me.pos.x, me.pos.y + eyeHeight(me.stanceT), me.pos.z);
    return this.d.world.raycast(eye, this.forward, 0.7) < 0.65;
  }

  /**
   * Battle-royale-style weapon poses, blended every frame:
   * hip-fire stance, ADS sight alignment, sprint lowering, reload dip,
   * weapon-switch raise, inspect turn, melee punch, slide roll, wall pullback.
   */
  private updateView(dt: number) {
    const me = this.me;
    const ads = this.aimT;
    const speedK = clamp(me.speed / 5, 0, 1.6);
    this.walkCycle += me.speed * dt * 1.7;
    // gait phase for the arms (cadence by locomotion state)
    const moving01 = clamp(me.speed / 5.5, 0, 1);
    const cadence = this.tacSprint ? 13.5 : this.sprinting ? 10.6 : me.stanceT > 0.5 ? 6.4 : moving01 > 0.08 ? 8.2 : 1.8;
    this.armPhase += dt * cadence * (0.25 + 0.75 * moving01);
    const dyaw = this.yaw - this.lastYaw;
    const dpitch = this.pitch - this.lastPitch;
    this.lastYaw = this.yaw;
    this.lastPitch = this.pitch;
    const breathScale = this.breathT > 0 ? 0.15 : this.breathCd > 0 ? 1.8 : 1;
    this.swayX = damp(this.swayX, clamp(-dyaw * 1.8, -0.3, 0.3) * breathScale, 9, dt);
    this.swayY = damp(this.swayY, clamp(dpitch * 1.4, -0.2, 0.2) * breathScale, 9, dt);
    // scope shadow: fast flicks + recoil shove the lens shadow, then it settles
    this.shadowX = damp(this.shadowX, clamp(-dyaw * 42, -6, 6) + this.viewKick * 26, 8, dt);
    this.shadowY = damp(this.shadowY, clamp(dpitch * 34, -6, 6) - this.viewKick * 14, 8, dt);
    this.viewKick = damp(this.viewKick, 0, 12, dt);
    this.meleeK = damp(this.meleeK, this.meleeT > 0 ? 1 : 0, 14, dt);
    this.tacK = damp(this.tacK, this.tacSprint ? 1 : 0, 10, dt);
    this.landDip = damp(this.landDip, 0, 7, dt);
    this.landDip2 = damp(this.landDip2, this.landDip, 16, dt); // wrist settle lags the gun dip
    this.zipGripK = damp(this.zipGripK, me.air === ZIP ? 1 : 0, 14, dt); // glove snaps onto the pulley handle
    this.cantK = damp(this.cantK, this.cantOn ? 1 : 0, 16, dt); // ~0.18 s roll
    this.flipK = damp(this.flipK, this.flipOn ? 1 : 0, 13, dt); // ~0.22 s magnifier flip
    this.varK = damp(this.varK, this.varHi ? 1 : 0, 13, dt);
    if (this.opticFlipPivot) this.opticFlipPivot.rotation.z = -1.85 * this.flipK;
    if (this.opticHiReticle) this.opticHiReticle.visible = this.flipK > 0.5;
    if (this.opticLoReticle) this.opticLoReticle.visible = this.flipK <= 0.5;
    if (!this.view.visible) { this.armR.visible = this.armL.visible = false; return; }
    this.armR.visible = !this.binoc;
    this.armL.visible = !this.binoc && this.scannerK < 0.4; // the tablet's own glove replaces the left arm
    this.wallK = damp(this.wallK, this.gunBlocked() ? 1 : 0, 10, dt);

    const rStyle = WEAPONS[me.weapon].reloadStyle;
    const rPose = reloadPose(rStyle, this.reloadT > 0 ? this.reloadP : 0);
    // articulated parts: archetype reload travel, pump/bolt cycle after shots, pistol slide kicks
    if (this.magMesh) {
      const b = this.magMesh.userData.base as THREE.Vector3;
      this.magMesh.position.set(b.x, b.y - rPose.magDrop, b.z - rPose.magBack);
    }
    if (this.pumpMesh) {
      const b = this.pumpMesh.userData.base as THREE.Vector3;
      const ph = this.pumpT > 0 ? Math.sin((1 - this.pumpT / 0.26) * Math.PI) : 0;
      this.pumpMesh.position.set(b.x, b.y, b.z - ph * 0.075);
    }
    if (this.slideMesh) {
      const b = this.slideMesh.userData.base as THREE.Vector3;
      this.slideMesh.position.set(b.x, b.y, b.z - Math.max(this.slideKickT, rPose.slideK) * 0.045);
    }
    if (this.boltMesh) {
      const b = this.boltMesh.userData.base as THREE.Vector3;
      const ph = this.boltT > 0 ? Math.sin((1 - this.boltT / this.boltDur) * Math.PI) : rPose.boltK;
      this.boltMesh.position.set(b.x + ph * 0.018, b.y + ph * 0.012, b.z - ph * 0.05);
    }
    const inspectK = this.inspectT > 0 ? Math.sin((1 - this.inspectT / INSPECT_TIME) * Math.PI) : 0;
    const lower = 1 - this.raiseT;
    const v = this.view;

    // hip-fire stance blended into ADS sight alignment: the fitted sight's
    // anchor (front-post tip / lens centre, gun space) is driven dead-centre
    // at the optic's eye relief — every weapon/optic computed from its anchor,
    // no shared hardcoded ADS pose. (viewGun is rotY(PI) + scale 0.68, so the
    // anchor's view offset is 0.68*(-ax, ay, -az); the root pose cancels that
    // offset — rotated by the cant roll — and pushes Z to -eyeRelief.)
    const adsDef = this.optic;
    void adsDef;
    const axNow = this.hasAltAnchor ? lerp(this.adsAnchor.x, this.adsAnchorAlt.x, this.cantK) : this.adsAnchor.x;
    const ayNow = this.hasAltAnchor ? lerp(this.adsAnchor.y, this.adsAnchorAlt.y, this.cantK) : this.adsAnchor.y;
    const azNow = this.hasAltAnchor ? lerp(this.adsAnchor.z, this.adsAnchorAlt.z, this.cantK) : this.adsAnchor.z;
    const cantRoll = -this.cantK * (Math.PI / 4);
    const vxP = -0.68 * axNow, vyP = 0.68 * ayNow;
    const cosR = Math.cos(cantRoll), sinR = Math.sin(cantRoll);
    // anchor offset through the view rotation is R(cant)·(vxP, vyP), so the
    // root pose must place it at the origin: P = -R(cant)·(vxP, vyP). (Signs
    // were flipped until 2026-12-24: the sight landed at +2·offset — above
    // centre and, for tall mounts, through the camera — hence the black
    // housing mass on screen. audited by scripts/audit-scope.ts.)
    const adsX = -(vxP * cosR - vyP * sinR);
    const adsY = -(vxP * sinR + vyP * cosR);
    const adsZ = 0.68 * azNow - this.eyeNow();
    let px = lerp(0.17, adsX, ads);
    let py = lerp(-0.1, adsY, ads);
    let pz = lerp(-0.52, adsZ, ads);
    let rx = 0;
    let ry = 0;
    let rz = 0;
    // sprint: weapon lowered, can't fire until the raise finishes
    py -= lower * 0.12;
    rx += lower * 0.38;
    ry += lower * 0.49; // standard sprint: ~28° yaw across the chest
    rz += lower * 0.12;
    // tactical sprint: high-ready — barrel up ~52°, rotated inward, rhythmic bob
    px = lerp(px, px * 0.3, this.tacK);
    py += this.tacK * 0.05 + Math.sin(this.walkCycle * 2) * 0.014 * this.tacK;
    rx -= this.tacK * 1.29; // net ~52° muzzle-up over the sprint dip
    ry -= this.tacK * 0.42;
    rz -= this.tacK * 0.22;
    // archetype reload pose: cant/roll/dip per reloadStyle (front mag, rear bullpup, belt box, bolt clip, grip mag, tube rock)
    if (this.reloadT > 0) {
      py -= rPose.gunDip;
      rx += rPose.gunPitch;
      rz += rPose.gunRoll;
      ry += rPose.gunYaw;
      px -= rPose.gunDip * 0.5;
    }
    // throwable wind-up: gun dips while aiming the throw, whips forward on release
    if (this.throwHoldK > 0.001) {
      py -= this.throwHoldK * 0.14;
      rx += this.throwHoldK * 0.4;
      rz += this.throwHoldK * 0.18;
    }
    if (this.throwT > 0) {
      const whip0 = Math.sin(clamp(1 - this.throwT / this.throwDur, 0, 1) * Math.PI);
      rx -= whip0 * 0.35;
      py -= whip0 * 0.05;
    }
    // weapon swap: old gun dips down-right, new one whips up with a wrist settle
    if (this.switchT > 0) {
      const sp = clamp(1 - this.switchT / Math.max(0.01, this.switchDur), 0, 1);
      const dipCurve = Math.sin(sp * Math.PI);
      const settle = sp > 0.6 ? Math.sin(((sp - 0.6) / 0.4) * Math.PI * 2) * (1 - sp) * 0.03 : 0;
      py -= dipCurve * 0.2 - settle;
      px += dipCurve * 0.09;
      rx += dipCurve * 0.5;
      rz += dipCurve * 0.3;
    }
    // inspect: turn the gun so you can look at it
    px = lerp(px, 0.02, inspectK);
    py = lerp(py, -0.12, inspectK);
    pz = lerp(pz, -0.5, inspectK);
    ry -= inspectK * 0.9;
    rx += inspectK * 0.25;
    // flourish: a slow roll/tilt so the gun (and its skin) catches the light
    const inspP = this.inspectT > 0 ? 1 - this.inspectT / INSPECT_TIME : 0;
    rz += inspectK * 0.55 * Math.sin(inspP * Math.PI * 2);
    py += inspectK * 0.025 * Math.sin(inspP * Math.PI * 2 + 1.2);
    pz -= inspectK * 0.04;
    // wall pullback so the gun never clips into cover
    pz += this.wallK * 0.15;
    py -= this.wallK * 0.03;
    // cable ride: the gun dips stowed for a beat on attach, then rides one-handed
    if (this.zipStowT > 0) {
      const stow = clamp(this.zipStowT / 0.14, 0, 1);
      py -= stow * 0.13;
      rx += stow * 0.34;
      px -= stow * 0.05;
    }
    // walk bob, look sway, recoil kick, melee punch, slide roll, landing dip
    // in ADS the gun settles hard onto the anchor: bob/breathing nearly off,
    // recoil kick + look sway dampened 55% so the eyepiece never slams the near plane
    const stillK = 1 - 0.85 * ads;
    const kickK = 1 - 0.55 * ads;
    px += Math.cos(this.walkCycle) * 0.008 * speedK * stillK - this.meleeK * 0.12;
    py += Math.sin(this.walkCycle * 2) * 0.012 * speedK * stillK - this.meleeK * 0.05 - this.landDip * 0.06 * (1 - ads * 0.7);
    py += Math.sin(this.armPhase) * 0.0032 * (1 - speedK) * stillK; // idle breathing
    // figure-8 idle sway + a light upward float while the jump crests
    py += Math.sin(this.t * 1.35) * 0.0022 * stillK * (1 - speedK);
    px += Math.cos(this.t * 1.35) * 0.0016 * stillK * (1 - speedK);
    if (!this.grounded) py += clamp(this.vy, 0, 7) * 0.005 * stillK;
    pz += this.viewKick * 0.3 * kickK - this.meleeK * 0.25; // per-shot Z kickback (~55mm on the rifle)
    rx += (this.swayY + this.viewKick * 0.07) * kickK + this.meleeK * 0.5 + this.landDip * 0.1 * (1 - ads * 0.7);
    ry += this.swayX * kickK + this.meleeK * 0.4;
    rz += this.slideK * 0.52 + this.meleeK * 0.3;
    rz += cantRoll * ads; // canted hybrid: whole gun (+ hands, via grips) rolls onto the offset dot
    if (this.meleeT > 0) {
      const mp = clamp(1 - this.meleeT / this.meleeDur, 0, 1);
      const mwp = Math.sin(mp * Math.PI);
      const blade = this.meleeKind.startsWith("slash");
      const amp = blade ? 0.22 : 1;
      ry += this.meleeDir * mwp * 0.85 * amp;
      rz += this.meleeDir * mwp * 0.5 * amp;
      px += this.meleeDir * mwp * 0.09 * amp;
      py -= mwp * (blade ? 0.09 : 0.05);
      pz += mwp * 0.12 * amp;
    }
    // plating/stim: weapon drops down-right out of frame while the plate
    // goes in / the syringe jabs — without this the raised gun (both FP
    // hands on it) plus the stim glove read as a glitchy third hand
    const stimHide = this.stimAnimT > 0
      ? smooth(clamp((1 - this.stimAnimT / 0.65) / 0.3, 0, 1)) * smooth(clamp(this.stimAnimT / 0.12, 0, 1))
      : 0;
    const hide = Math.max(this.plateAnim.weaponHideAmount, stimHide);
    if (hide > 0.001) {
      px += 0.14 * hide;
      py -= 0.28 * hide;
      pz += 0.08 * hide;
      rx -= 0.65 * hide;
      ry -= 0.35 * hide;
      rz -= 0.25 * hide;
    }
    // stim syringe: rises from bottom-right, jabs in at ~65% of the 0.65s animation
    const stimP = this.stimAnimT > 0 ? 1 - this.stimAnimT / 0.65 : -1;
    this.stimVm.visible = stimP >= 0 || this.reviveVis;
    if (this.reviveVis && stimP < 0) {
      // left-hand injector pressed to the arm, jabbing pulses while F is held
      const jab = 0.5 + 0.5 * Math.sin(this.t * 16);
      this.stimVm.position.set(lerp(0.36, 0.1, 0.7), lerp(-0.38, -0.24, 0.7) + jab * 0.012, lerp(-0.52, -0.4, 0.7) - jab * 0.03);
      this.stimVm.rotation.set(lerp(0.9, 0.15, 0.7), lerp(-0.7, -1.15, 0.7), lerp(0.5, 0.2, 0.7));
    }
    if (stimP >= 0) {
      const raise = smooth(clamp(stimP / 0.55, 0, 1));
      const jab = stimP > 0.55 && stimP < 0.85 ? Math.sin(((stimP - 0.55) / 0.3) * Math.PI) : 0;
      this.stimVm.position.set(lerp(0.36, 0.17, raise), lerp(-0.38, -0.2, raise), lerp(-0.52, -0.42, raise) - jab * 0.06);
      this.stimVm.rotation.set(lerp(0.9, 0.35, raise), lerp(-0.7, -0.3, raise), lerp(0.5, 0.85, raise));
    }
    v.position.set(px, py, pz);
    v.rotation.set(rx, ry, rz);

    // ---- FPS arms: grips tracked in camera space with gait bob, look-sway
    // ---- lag, landing settle, and the tac-sprint off-hand pump. The left
    // ---- hand detaches at tac-sprint and snaps back within ~0.13s of
    // ---- stopping, firing (leftGripT) or aiming.
    const gripR = this.v1.copy(this.gripR).applyEuler(v.rotation).add(v.position);
    const gripL = this.v2.copy(this.gripL).applyEuler(v.rotation).add(v.position);
    // left-hand target: the forend grip, overridden by reload choreography / throwable raise
    let hx = gripL.x;
    let hy = gripL.y;
    let hz = gripL.z;
    if (this.reloadT > 0 && (rPose.handToMag > 0.01 || rPose.handToBolt > 0.01)) {
      if (rPose.handToMag > 0.01 && this.magMesh) {
        // the gloved hand physically rides the magazine out of and back into the well
        this.magMesh.getWorldPosition(this.tmpHand);
        this.d.camera.worldToLocal(this.tmpHand);
        hx = lerp(hx, this.tmpHand.x, rPose.handToMag);
        hy = lerp(hy, this.tmpHand.y, rPose.handToMag);
        hz = lerp(hz, this.tmpHand.z, rPose.handToMag);
      }
      if (rPose.handToBolt > 0.01) {
        // then slaps the charging handle / bolt at the receiver line
        hx = lerp(hx, gripL.x + 0.02, rPose.handToBolt);
        hy = lerp(hy, gripL.y + 0.1, rPose.handToBolt);
        hz = lerp(hz, gripL.z - 0.24, rPose.handToBolt);
      }
    }
    if (this.throwHold || this.throwT > 0) {
      // grenade raised in the left hand; the release whips it forward
      const throwWhip = this.throwT > 0 ? Math.sin(clamp(1 - this.throwT / this.throwDur, 0, 1) * Math.PI) : 0;
      const rk = Math.max(this.throwHoldK, throwWhip);
      hx = lerp(hx, 0.02 + throwWhip * 0.1, rk);
      hy = lerp(hy, -0.02 + throwWhip * 0.22, rk);
      hz = lerp(hz, -0.38 - throwWhip * 0.3, rk);
    }
    if (this.handNade) this.handNade.visible = this.throwHold !== null || this.throwT > 0.25;
    if (this.binocVm) {
      this.binocVm.visible = this.binoc;
      this.viewGun.visible = !this.binoc && !this.loadoutRaised;
      if (this.binoc) {
        this.binocVm.position.set(this.swayX * 0.02, -0.045 + this.swayY * 0.012, -0.4);
        this.binocVm.rotation.set(this.swayY * 0.05, this.swayX * 0.06, 0);
      }
    }
    if (this.canisterVm) {
      const showC = this.loadoutRaised || this.canisterT > 0;
      this.canisterVm.visible = showC;
      if (showC) {
        const u = this.canisterT > 0 ? 1 - this.canisterT / 0.45 : 0;
        const arc = Math.sin(clamp(u, 0, 1) * Math.PI);
        this.canisterVm.position.set(0.26 + this.swayX * 0.015, -0.22 + arc * 0.15 + this.swayY * 0.01, -0.48 - arc * 0.2);
        this.canisterVm.rotation.set(-0.4 + arc * 1.6, 0.15, -0.2);
      }
    }
    if (this.handKnife) {
      const throwing = this.throwDur < 0.3 && this.throwT > 0;
      const slashing = this.meleeT > 0 && this.meleeKind.startsWith("slash");
      this.handKnife.visible = throwing || slashing;
      if (throwing) {
        const wp = Math.sin(clamp(1 - this.throwT / this.throwDur, 0, 1) * Math.PI);
        this.handKnife.position.set(0.17, -0.19 + wp * 0.1, -0.42 - wp * 0.3);
        this.handKnife.rotation.set(-0.5 + wp * 0.9, 0.25, -0.35);
        py -= wp * 0.045; // primary dips as the knife leaves the hand
      } else if (slashing) {
        const sp = clamp(1 - this.meleeT / this.meleeDur, 0, 1);
        const sweep = this.meleeDir * (0.34 - 0.68 * sp);
        this.handKnife.position.set(sweep, -0.13 + Math.sin(sp * Math.PI) * 0.05, -0.5);
        this.handKnife.rotation.set(-0.45, this.meleeDir * (0.5 - 0.9 * sp), this.meleeDir * 0.85);
      }
    }
    this.leftGripT = Math.max(0, this.leftGripT - dt);
    const wantGrip = this.stimAnimT <= 0 && (!this.tacSprint || this.aimT >= 0.35 || this.leftGripT > 0 || this.slideT > 0 || this.throwHold !== null || this.throwT > 0 || (this.reloadT > 0 && (rPose.handToMag > 0.05 || rPose.handToBolt > 0.05)));
    this.leftGrip = damp(this.leftGrip, wantGrip ? 1 : 0, wantGrip ? 30 : 8, dt);
    const swing = Math.sin(this.armPhase);
    const drop = Math.abs(Math.cos(this.armPhase));
    const bobAmp = 0.004 + 0.015 * moving01;
    const settle = this.landDip * 0.5 + Math.max(0, this.landDip - this.landDip2) * 0.6;
    this.posHand(this.handR, this.foreR, this.upR, this.armRootR,
      gripR.x + swing * 0.005 * moving01 + this.swayX * 0.014,
      gripR.y - drop * bobAmp * 0.6 - settle * 0.05 + this.swayY * 0.01,
      gripR.z,
      rx * 0.8 - this.viewKick * 0.3, ry * 0.85, rz * 0.85 + swing * 0.05 * moving01);
    const free = 1 - this.leftGrip;
    let hlx = lerp(hx, -0.26 + Math.cos(this.armPhase) * 0.045, free);
    let hly = lerp(hy - drop * bobAmp * 0.6 - settle * 0.05, -0.34 + Math.max(0, swing) * 0.09, free);
    let hlz = lerp(hz, -0.26, free);
    if (this.zipGripK > 0.01) {
      // left glove clamped over the motorized pulley handle, high and centred
      hlx = lerp(hlx, -0.04, this.zipGripK);
      hly = lerp(hly, 0.3, this.zipGripK);
      hlz = lerp(hlz, -0.24, this.zipGripK);
    }
    this.posHand(this.handL, this.foreL, this.upL, this.armRootL, hlx, hly, hlz,
      rx * 0.85 - this.viewKick * 0.22 + free * 0.5, ry * 0.85, rz * 0.85 - swing * 0.06 * moving01);
  }

  /** Crosshair-over-enemy detection, plus gentle aim assist for touch and keyboard. */
  private updateAim(dt: number, f: LocalFrame) {
    const me = this.me;
    const { world, input, camera } = this.d;
    this.onTarget = false;
    if (!me.alive || me.air !== GROUND || me.veh >= 0 || f.blocked) return;
    this.aimBasis();
    const start = new THREE.Vector3();
    const base = new THREE.Vector3();
    this.aimRay(start, base);
    const wall = world.raycast(start, base, Math.min(WEAPONS[me.weapon].range, 140), 0, true);
    const enemies = this.enemies();
    this.onTarget = enemies.some((e) => e.intersect(start, base, wall, this.grow()) !== null);

    const source = input.lookSource;
    if (source === "mouse" || !(input.firing() || input.aiming())) return;
    let best = source === "touch" ? 0.17 : 0.14;
    let found = false;
    const target = new THREE.Vector3();
    const chest = new THREE.Vector3();
    for (const e of enemies) {
      e.point(1, chest);
      const to = this.v2.copy(chest).sub(camera.position);
      const dist = to.length();
      if (dist > 75) continue;
      const angle = to.divideScalar(dist).angleTo(base);
      if (angle < best && world.lineOfSight(camera.position, chest)) {
        best = angle;
        found = true;
        target.copy(to);
      }
    }
    if (!found) return;
    const k = Math.min(1, dt * 5);
    this.yaw += wrapAngle(Math.atan2(target.x, target.z) - this.yaw) * k;
    this.pitch += (Math.asin(clamp(target.y, -1, 1)) - this.pitch) * k;
  }
}
