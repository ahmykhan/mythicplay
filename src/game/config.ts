export type WeaponId =
  | "rifle" | "smg" | "shotgun" | "sniper"
  | "ak762" | "st77" | "mcx13"
  | "vx45" | "pp41" | "mp46"
  | "mk14" | "hdr50" | "m870" | "pk249" | "p9x";
export type EnemyKind = "grunt" | "rusher" | "sniper" | "heavy";

export type WeaponCategory = "ar" | "smg" | "sniper" | "marksman" | "shotgun" | "lmg" | "pistol";
export type FireMode = "auto" | "semi" | "burst3" | "bolt" | "pump";
export type ReloadStyle = "front_mag" | "bullpup_rear" | "drum" | "belt_box" | "shell_tube" | "bolt_clip" | "pistol_grip";

export interface WeaponDef {
  id: WeaponId;
  name: string;
  mode: string;
  /** close-range (per-pellet) damage; kept in sync with dmgClose for legacy callers */
  damage: number;
  pellets: number;
  interval: number;
  mag: number;
  reserve: number;
  maxReserve: number;
  ammoPickup: number;
  /** tactical reload time (mag partially full); kept in sync with tacticalReloadSec */
  reload: number;
  hipSpread: number;
  adsSpread: number;
  recoil: number;
  /** legacy falloff anchor (metres); kept in sync with rangeMidM */
  falloff: number;
  range: number;
  /** kept in sync with headshotMult */
  headMult: number;
  /** metres of wall a bullet can punch through */
  penetration: number;
  /** seconds to raise the weapon after sprinting (sprint-out) */
  sprintOut: number;
  /** seconds to fully aim down the sights */
  adsTime: number;
  /** damage multiplier for hits to arms and legs */
  limbMult: number;
  /* --- meta-balancing schema (Part 1) --- */
  category: WeaponCategory;
  /** short tactical badge shown in the loadout */
  roleTag: string;
  fireMode: FireMode;
  rpm: number;
  magSize: number;
  reserveMax: number;
  /** full reload from empty (seconds) */
  reloadSec: number;
  /** reload with rounds still in the mag (seconds) */
  tacticalReloadSec: number;
  adsMs: number;
  sprintToFireMs: number;
  swapSec: number;
  moveSpeedMult: number;
  adsStrafeMult: number;
  bulletVelocity: number;
  pelletCount: number;
  vehicleDmgMult: number;
  /** spread multiplier while slide-shooting (2.2 default; drum SMGs tighter) */
  slideSpreadMult: number;
  /* 3-tier damage falloff, calibrated vs 250 effective HP (100 HP + 150 armor) */
  dmgClose: number;
  dmgMid: number;
  dmgLong: number;
  rangeCloseM: number;
  rangeMidM: number;
  headshotMult: number;
  /** headshots one-shot a full-HP/armor target out to this range (0 = never; 999 = always) */
  oneShotHeadshotMaxM: number;
  /** pause between 3-round bursts (burst3 weapons only) */
  burstDelaySec: number;
  reloadStyle: ReloadStyle;
}

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  rifle: {
    id: "rifle", name: "M416", mode: "AUTO", damage: 32, pellets: 1, interval: 0.08,
    mag: 30, reserve: 150, maxReserve: 300, ammoPickup: 45, reload: 1.6,
    hipSpread: 0.022, adsSpread: 0.006, recoil: 0.0085, falloff: 55, range: 170,
    headMult: 1.45, penetration: 0.55, sprintOut: 0.21, adsTime: 0.24, limbMult: 0.9,
    category: "ar", roleTag: "ALL-ROUNDER", fireMode: "auto", rpm: 750,
    magSize: 30, reserveMax: 300, reloadSec: 1.9, tacticalReloadSec: 1.6, adsMs: 240,
    sprintToFireMs: 210, swapSec: 0.38, moveSpeedMult: 0.95, adsStrafeMult: 0.92,
    bulletVelocity: 720, pelletCount: 1, vehicleDmgMult: 1, slideSpreadMult: 2.2,
    dmgClose: 32, dmgMid: 27, dmgLong: 23, rangeCloseM: 32, rangeMidM: 55,
    headshotMult: 1.45, oneShotHeadshotMaxM: 0, burstDelaySec: 0, reloadStyle: "front_mag",
  },
  ak762: {
    id: "ak762", name: "AK-762", mode: "AUTO", damage: 41, pellets: 1, interval: 0.1,
    mag: 30, reserve: 150, maxReserve: 300, ammoPickup: 45, reload: 1.9,
    hipSpread: 0.024, adsSpread: 0.007, recoil: 0.012, falloff: 62, range: 175,
    headMult: 1.55, penetration: 0.6, sprintOut: 0.24, adsTime: 0.275, limbMult: 0.9,
    category: "ar", roleTag: "HEAVY HITTER", fireMode: "auto", rpm: 600,
    magSize: 30, reserveMax: 300, reloadSec: 2.2, tacticalReloadSec: 1.9, adsMs: 275,
    sprintToFireMs: 240, swapSec: 0.4, moveSpeedMult: 0.92, adsStrafeMult: 0.88,
    bulletVelocity: 720, pelletCount: 1, vehicleDmgMult: 1.1, slideSpreadMult: 2.2,
    dmgClose: 41, dmgMid: 35, dmgLong: 30, rangeCloseM: 36, rangeMidM: 62,
    headshotMult: 1.55, oneShotHeadshotMaxM: 0, burstDelaySec: 0, reloadStyle: "front_mag",
  },
  st77: {
    id: "st77", name: "ST-77", mode: "AUTO", damage: 31, pellets: 1, interval: 0.0845,
    mag: 45, reserve: 180, maxReserve: 360, ammoPickup: 45, reload: 1.8,
    hipSpread: 0.02, adsSpread: 0.005, recoil: 0.0055, falloff: 75, range: 185,
    headMult: 1.45, penetration: 0.6, sprintOut: 0.26, adsTime: 0.285, limbMult: 0.9,
    category: "ar", roleTag: "LONG-RANGE BEAM", fireMode: "auto", rpm: 710,
    magSize: 45, reserveMax: 360, reloadSec: 2.2, tacticalReloadSec: 1.8, adsMs: 285,
    sprintToFireMs: 260, swapSec: 0.42, moveSpeedMult: 0.91, adsStrafeMult: 0.85,
    bulletVelocity: 760, pelletCount: 1, vehicleDmgMult: 1, slideSpreadMult: 2.2,
    dmgClose: 31, dmgMid: 28, dmgLong: 25, rangeCloseM: 40, rangeMidM: 75,
    headshotMult: 1.45, oneShotHeadshotMaxM: 0, burstDelaySec: 0, reloadStyle: "bullpup_rear",
  },
  mcx13: {
    id: "mcx13", name: "MCX-13", mode: "AUTO", damage: 27, pellets: 1, interval: 0.0674,
    mag: 40, reserve: 150, maxReserve: 300, ammoPickup: 45, reload: 1.5,
    hipSpread: 0.02, adsSpread: 0.007, recoil: 0.007, falloff: 46, range: 150,
    headMult: 1.45, penetration: 0.55, sprintOut: 0.19, adsTime: 0.205, limbMult: 0.9,
    category: "ar", roleTag: "SNIPER SUPPORT", fireMode: "auto", rpm: 890,
    magSize: 40, reserveMax: 300, reloadSec: 1.8, tacticalReloadSec: 1.5, adsMs: 205,
    sprintToFireMs: 190, swapSec: 0.36, moveSpeedMult: 0.98, adsStrafeMult: 1.0,
    bulletVelocity: 700, pelletCount: 1, vehicleDmgMult: 1, slideSpreadMult: 2.2,
    dmgClose: 27, dmgMid: 22, dmgLong: 18, rangeCloseM: 24, rangeMidM: 46,
    headshotMult: 1.45, oneShotHeadshotMaxM: 0, burstDelaySec: 0, reloadStyle: "front_mag",
  },
  smg: {
    id: "smg", name: "UMP45", mode: "AUTO", damage: 38, pellets: 1, interval: 0.0937,
    mag: 32, reserve: 120, maxReserve: 240, ammoPickup: 40, reload: 1.4,
    hipSpread: 0.02, adsSpread: 0.01, recoil: 0.0065, falloff: 30, range: 95,
    headMult: 1.4, penetration: 0.35, sprintOut: 0.18, adsTime: 0.185, limbMult: 0.9,
    category: "smg", roleTag: "HEAVY .45", fireMode: "auto", rpm: 640,
    magSize: 32, reserveMax: 240, reloadSec: 1.7, tacticalReloadSec: 1.4, adsMs: 185,
    sprintToFireMs: 180, swapSec: 0.36, moveSpeedMult: 1.02, adsStrafeMult: 0.95,
    bulletVelocity: 420, pelletCount: 1, vehicleDmgMult: 1, slideSpreadMult: 2.2,
    dmgClose: 38, dmgMid: 29, dmgLong: 21, rangeCloseM: 16, rangeMidM: 30,
    headshotMult: 1.4, oneShotHeadshotMaxM: 0, burstDelaySec: 0, reloadStyle: "front_mag",
  },
  vx45: {
    id: "vx45", name: "VX-45", mode: "AUTO", damage: 25, pellets: 1, interval: 0.0545,
    mag: 40, reserve: 120, maxReserve: 240, ammoPickup: 40, reload: 1.3,
    hipSpread: 0.02, adsSpread: 0.011, recoil: 0.005, falloff: 21, range: 80,
    headMult: 1.35, penetration: 0.3, sprintOut: 0.11, adsTime: 0.135, limbMult: 0.85,
    category: "smg", roleTag: "CQB MELTER", fireMode: "auto", rpm: 1100,
    magSize: 40, reserveMax: 240, reloadSec: 1.6, tacticalReloadSec: 1.3, adsMs: 135,
    sprintToFireMs: 110, swapSec: 0.3, moveSpeedMult: 1.05, adsStrafeMult: 1.0,
    bulletVelocity: 420, pelletCount: 1, vehicleDmgMult: 1, slideSpreadMult: 1.8,
    dmgClose: 25, dmgMid: 17, dmgLong: 13, rangeCloseM: 11, rangeMidM: 21,
    headshotMult: 1.35, oneShotHeadshotMaxM: 0, burstDelaySec: 0, reloadStyle: "front_mag",
  },
  pp41: {
    id: "pp41", name: "PP-41", mode: "AUTO", damage: 26, pellets: 1, interval: 0.0638,
    mag: 55, reserve: 165, maxReserve: 330, ammoPickup: 55, reload: 2.4,
    hipSpread: 0.014, adsSpread: 0.012, recoil: 0.006, falloff: 24, range: 85,
    headMult: 1.35, penetration: 0.3, sprintOut: 0.17, adsTime: 0.175, limbMult: 0.85,
    category: "smg", roleTag: "DRUM RUSHER", fireMode: "auto", rpm: 940,
    magSize: 55, reserveMax: 330, reloadSec: 2.9, tacticalReloadSec: 2.4, adsMs: 175,
    sprintToFireMs: 170, swapSec: 0.44, moveSpeedMult: 1.03, adsStrafeMult: 0.98,
    bulletVelocity: 430, pelletCount: 1, vehicleDmgMult: 1, slideSpreadMult: 1.25,
    dmgClose: 26, dmgMid: 19, dmgLong: 14, rangeCloseM: 13, rangeMidM: 24,
    headshotMult: 1.35, oneShotHeadshotMaxM: 0, burstDelaySec: 0, reloadStyle: "drum",
  },
  mp46: {
    id: "mp46", name: "MP-46", mode: "AUTO", damage: 28, pellets: 1, interval: 0.0723,
    mag: 40, reserve: 120, maxReserve: 240, ammoPickup: 40, reload: 1.4,
    hipSpread: 0.016, adsSpread: 0.007, recoil: 0.0048, falloff: 34, range: 110,
    headMult: 1.4, penetration: 0.4, sprintOut: 0.16, adsTime: 0.16, limbMult: 0.9,
    category: "smg", roleTag: "SNIPER SUPPORT", fireMode: "auto", rpm: 830,
    magSize: 40, reserveMax: 240, reloadSec: 1.7, tacticalReloadSec: 1.4, adsMs: 160,
    sprintToFireMs: 160, swapSec: 0.34, moveSpeedMult: 1.06, adsStrafeMult: 1.02,
    bulletVelocity: 460, pelletCount: 1, vehicleDmgMult: 1, slideSpreadMult: 2.2,
    dmgClose: 28, dmgMid: 23, dmgLong: 17, rangeCloseM: 18, rangeMidM: 34,
    headshotMult: 1.4, oneShotHeadshotMaxM: 0, burstDelaySec: 0, reloadStyle: "pistol_grip",
  },
  sniper: {
    id: "sniper", name: "Kar98k", mode: "BOLT", damage: 118, pellets: 1, interval: 1.25,
    mag: 5, reserve: 20, maxReserve: 40, ammoPickup: 7, reload: 2.8,
    hipSpread: 0.035, adsSpread: 0.0005, recoil: 0.045, falloff: 110, range: 280,
    headMult: 2.25, penetration: 1.3, sprintOut: 0.25, adsTime: 0.34, limbMult: 1,
    category: "sniper", roleTag: "QUICKSCOPE", fireMode: "bolt", rpm: 48,
    magSize: 5, reserveMax: 40, reloadSec: 3.4, tacticalReloadSec: 2.8, adsMs: 340,
    sprintToFireMs: 250, swapSec: 0.45, moveSpeedMult: 0.92, adsStrafeMult: 0.8,
    bulletVelocity: 880, pelletCount: 1, vehicleDmgMult: 1.2, slideSpreadMult: 2.2,
    dmgClose: 118, dmgMid: 105, dmgLong: 92, rangeCloseM: 45, rangeMidM: 110,
    headshotMult: 2.25, oneShotHeadshotMaxM: 95, burstDelaySec: 0, reloadStyle: "bolt_clip",
  },
  hdr50: {
    id: "hdr50", name: "HDR-50", mode: "BOLT", damage: 138, pellets: 1, interval: 1.6667,
    mag: 5, reserve: 15, maxReserve: 30, ammoPickup: 5, reload: 3.2,
    hipSpread: 0.04, adsSpread: 0.0005, recoil: 0.06, falloff: 140, range: 320,
    headMult: 2, penetration: 1.8, sprintOut: 0.3, adsTime: 0.52, limbMult: 1,
    category: "sniper", roleTag: "HEAVY .50", fireMode: "bolt", rpm: 36,
    magSize: 5, reserveMax: 30, reloadSec: 3.8, tacticalReloadSec: 3.2, adsMs: 520,
    sprintToFireMs: 300, swapSec: 0.5, moveSpeedMult: 0.85, adsStrafeMult: 0.72,
    bulletVelocity: 1180, pelletCount: 1, vehicleDmgMult: 1.8, slideSpreadMult: 2.2,
    dmgClose: 138, dmgMid: 130, dmgLong: 122, rangeCloseM: 60, rangeMidM: 140,
    headshotMult: 2, oneShotHeadshotMaxM: 999, burstDelaySec: 0, reloadStyle: "bolt_clip",
  },
  mk14: {
    id: "mk14", name: "MK-14", mode: "SEMI", damage: 64, pellets: 1, interval: 0.1875,
    mag: 20, reserve: 60, maxReserve: 120, ammoPickup: 20, reload: 1.7,
    hipSpread: 0.024, adsSpread: 0.004, recoil: 0.02, falloff: 85, range: 240,
    headMult: 2, penetration: 0.9, sprintOut: 0.24, adsTime: 0.265, limbMult: 0.95,
    category: "marksman", roleTag: "TACTICAL DMR", fireMode: "semi", rpm: 320,
    magSize: 20, reserveMax: 120, reloadSec: 2.0, tacticalReloadSec: 1.7, adsMs: 265,
    sprintToFireMs: 240, swapSec: 0.4, moveSpeedMult: 0.94, adsStrafeMult: 0.85,
    bulletVelocity: 850, pelletCount: 1, vehicleDmgMult: 1.2, slideSpreadMult: 2.2,
    dmgClose: 64, dmgMid: 56, dmgLong: 48, rangeCloseM: 45, rangeMidM: 85,
    headshotMult: 2, oneShotHeadshotMaxM: 0, burstDelaySec: 0, reloadStyle: "front_mag",
  },
  shotgun: {
    id: "shotgun", name: "S12K", mode: "SEMI", damage: 21, pellets: 8, interval: 0.2308,
    mag: 10, reserve: 40, maxReserve: 80, ammoPickup: 16, reload: 2.2,
    hipSpread: 0.06, adsSpread: 0.04, recoil: 0.026, falloff: 13, range: 50,
    headMult: 1.5, penetration: 0.2, sprintOut: 0.24, adsTime: 0.3, limbMult: 0.85,
    category: "shotgun", roleTag: "AUTO BREACH", fireMode: "semi", rpm: 260,
    magSize: 10, reserveMax: 80, reloadSec: 2.8, tacticalReloadSec: 2.2, adsMs: 300,
    sprintToFireMs: 240, swapSec: 0.4, moveSpeedMult: 0.95, adsStrafeMult: 0.9,
    bulletVelocity: 380, pelletCount: 8, vehicleDmgMult: 1, slideSpreadMult: 2.2,
    dmgClose: 21, dmgMid: 11, dmgLong: 5, rangeCloseM: 7, rangeMidM: 13,
    headshotMult: 1.5, oneShotHeadshotMaxM: 0, burstDelaySec: 0, reloadStyle: "front_mag",
  },
  m870: {
    id: "m870", name: "M870", mode: "PUMP", damage: 34, pellets: 8, interval: 0.8333,
    mag: 6, reserve: 24, maxReserve: 48, ammoPickup: 8, reload: 2.6,
    hipSpread: 0.045, adsSpread: 0.02, recoil: 0.045, falloff: 16, range: 55,
    headMult: 1.5, penetration: 0.25, sprintOut: 0.26, adsTime: 0.24, limbMult: 0.85,
    category: "shotgun", roleTag: "TACTICAL PUMP", fireMode: "pump", rpm: 72,
    magSize: 6, reserveMax: 48, reloadSec: 3.4, tacticalReloadSec: 2.6, adsMs: 240,
    sprintToFireMs: 260, swapSec: 0.42, moveSpeedMult: 0.96, adsStrafeMult: 0.92,
    bulletVelocity: 390, pelletCount: 8, vehicleDmgMult: 1, slideSpreadMult: 2.2,
    dmgClose: 34, dmgMid: 18, dmgLong: 7, rangeCloseM: 9, rangeMidM: 16,
    headshotMult: 1.5, oneShotHeadshotMaxM: 0, burstDelaySec: 0, reloadStyle: "shell_tube",
  },
  pk249: {
    id: "pk249", name: "PK-249", mode: "AUTO", damage: 34, pellets: 1, interval: 0.0789,
    mag: 100, reserve: 200, maxReserve: 400, ammoPickup: 100, reload: 3.6,
    hipSpread: 0.03, adsSpread: 0.012, recoil: 0.011, falloff: 85, range: 200,
    headMult: 1.4, penetration: 0.7, sprintOut: 0.32, adsTime: 0.43, limbMult: 0.9,
    category: "lmg", roleTag: "SUPPRESSION", fireMode: "auto", rpm: 760,
    magSize: 100, reserveMax: 400, reloadSec: 3.9, tacticalReloadSec: 3.6, adsMs: 430,
    sprintToFireMs: 320, swapSec: 0.55, moveSpeedMult: 0.84, adsStrafeMult: 0.68,
    bulletVelocity: 700, pelletCount: 1, vehicleDmgMult: 2.1, slideSpreadMult: 2.2,
    dmgClose: 34, dmgMid: 31, dmgLong: 27, rangeCloseM: 45, rangeMidM: 85,
    headshotMult: 1.4, oneShotHeadshotMaxM: 0, burstDelaySec: 0, reloadStyle: "belt_box",
  },
  p9x: {
    id: "p9x", name: "P-9X", mode: "BURST", damage: 30, pellets: 1, interval: 0.0732,
    mag: 21, reserve: 84, maxReserve: 168, ammoPickup: 42, reload: 1.1,
    hipSpread: 0.016, adsSpread: 0.01, recoil: 0.005, falloff: 28, range: 90,
    headMult: 1.45, penetration: 0.25, sprintOut: 0.1, adsTime: 0.12, limbMult: 0.85,
    category: "pistol", roleTag: "FAST SWAP", fireMode: "burst3", rpm: 820,
    magSize: 21, reserveMax: 168, reloadSec: 1.4, tacticalReloadSec: 1.1, adsMs: 120,
    sprintToFireMs: 100, swapSec: 0.14, moveSpeedMult: 1.08, adsStrafeMult: 1.05,
    bulletVelocity: 450, pelletCount: 1, vehicleDmgMult: 1, slideSpreadMult: 2.2,
    dmgClose: 30, dmgMid: 22, dmgLong: 15, rangeCloseM: 15, rangeMidM: 28,
    headshotMult: 1.45, oneShotHeadshotMaxM: 0, burstDelaySec: 0.18, reloadStyle: "pistol_grip",
  },
};

export const WEAPON_ORDER: WeaponId[] = [
  "rifle", "smg", "shotgun", "sniper",
  "ak762", "st77", "mcx13",
  "vx45", "pp41", "mp46",
  "mk14", "hdr50", "m870", "pk249", "p9x",
];

/**
 * 3-tier damage falloff (per pellet): full dmgClose inside rangeCloseM,
 * linear fade to dmgMid at rangeMidM, then a second fade to dmgLong over
 * another rangeMidM metres, holding dmgLong beyond that.
 */
/* ------------------------------------------------------- gunsmith lite */

/** Legendary-crate blueprint weapons: pre-kitted with 3 attachments each. */
export const BLUEPRINTS: { w: WeaponId; optic: OpticSlot; muzzle: MuzzleSlot; mag: MagSlot }[] = [
  { w: "vx45", optic: "micro", muzzle: "suppressor", mag: "extended_mag" }, // Suppressed VX-45
  { w: "st77", optic: "eagle", muzzle: "compensator", mag: "extended_mag" }, // ST-77 Eagle 2.5x
  { w: "hdr50", optic: "ballistic", muzzle: "suppressor", mag: "fast_hands" }, // HDR-50 Smart Scope
  { w: "ak762", optic: "micro", muzzle: "compensator", mag: "extended_mag" }, // AK-762
  { w: "pk249", optic: "vkl", muzzle: "suppressor", mag: "extended_mag" }, // PK-249 VKL 4x
];

/** Gunsmith optic slot = the full optic roster id (12 entries incl. iron). */
export type OpticSlot = OpticId;
export type MuzzleSlot = "standard" | "suppressor" | "compensator";
export type MagSlot = "standard" | "extended_mag" | "fast_hands";

export interface WeaponAttachments {
  optic: OpticSlot;
  muzzle: MuzzleSlot;
  mag: MagSlot;
}

/** Gunsmith optic slot -> optic id (identity: the roster IS the slot list). */
export const ATTACHMENT_OPTIC: Record<OpticSlot, OpticId> = {
  iron: "iron", micro: "micro", tube: "tube", holo: "holo", eagle: "eagle", vkl: "vkl",
  canted: "canted", flip: "flip", htherm: "htherm", atherm: "atherm", avar: "avar", ballistic: "ballistic",
};

/** Reverse map for the in-game optic cycle (identity over the full roster). */
export const OPTIC_ATTACHMENT: Partial<Record<OpticId, OpticSlot>> = { ...ATTACHMENT_OPTIC };

/** Legacy save slot names -> roster ids (pre-roster profiles migrate silently). */
const LEGACY_OPTIC_SLOT: Record<string, OpticSlot> = {
  reflex: "micro", optic2x: "eagle", scope4x: "vkl", sniper8x: "avar",
  reddot: "micro", "2x": "eagle", "3x": "vkl", "4x": "vkl", "8x": "avar",
};
export function normalizeOpticSlot(raw: unknown): OpticSlot {
  if (typeof raw === "string") {
    if (raw in ATTACHMENT_OPTIC) return raw as OpticSlot;
    const legacy = LEGACY_OPTIC_SLOT[raw];
    if (legacy) return legacy;
  }
  return "micro";
}

/** Class legality per optic archetype (see OPTICS). */
export function opticLegal(def: WeaponDef, optic: OpticSlot): boolean {
  const c = def.category;
  switch (optic) {
    case "ballistic": return c === "sniper";
    case "avar": return c === "sniper" || c === "marksman";
    case "atherm": return c === "marksman" || c === "sniper" || c === "lmg";
    case "htherm": return c === "ar" || c === "smg" || c === "lmg";
    case "canted": case "flip": case "vkl":
      return c === "ar" || c === "marksman" || c === "lmg" || c === "sniper";
    case "eagle": return c !== "pistol" && c !== "shotgun";
    default: return true;
  }
}

/**
 * Live stats for a weapon with attachments fitted. Returns a derived copy;
 * the base WEAPONS table (and bot damage) stays untouched.
 *  - suppressor: +10% velocity/range, +18 ms ADS, hides minimap blips, quiet audio
 *  - compensator: -22% recoil
 *  - extended_mag: +35% capacity, +20 ms ADS, -2% move speed
 *  - fast_hands: -22% reloads, -18 ms ADS, -18% sprint-to-fire
 *  - optics: per-optic ADS delta (iron -20 ms .. ballistic +105 ms) + visual recoil cut
 */
export function effectiveDef(def: WeaponDef, att: WeaponAttachments): WeaponDef {
  const d: WeaponDef = { ...def };
  const opt = OPTICS[ATTACHMENT_OPTIC[att.optic]];
  let adsDelta = opt.adsDelta;
  d.recoil *= opt.recoilCut; // magnified glass steadies the view (visual recoil)
  if (att.muzzle === "suppressor") {
    adsDelta += 18;
    d.bulletVelocity = Math.round(d.bulletVelocity * 1.1);
    d.range = Math.round(d.range * 1.1);
    d.rangeMidM = Math.round(d.rangeMidM * 1.1);
  }
  if (att.muzzle === "compensator") d.recoil *= 0.78;
  if (att.mag === "extended_mag") {
    d.mag = Math.floor(d.mag * 1.35);
    d.magSize = d.mag;
    adsDelta += 20;
    d.moveSpeedMult *= 0.98;
  }
  if (att.mag === "fast_hands") {
    d.reloadSec *= 0.78;
    d.tacticalReloadSec *= 0.78;
    d.reload = d.tacticalReloadSec;
    adsDelta -= 18;
    d.sprintToFireMs = Math.round(d.sprintToFireMs * 0.82);
    d.sprintOut = d.sprintToFireMs / 1000;
  }
  d.adsMs = Math.max(60, d.adsMs + adsDelta);
  d.adsTime = d.adsMs / 1000;
  return d;
}

export function damageAt(def: WeaponDef, dist: number): number {
  const d = Math.max(0, dist);
  if (d <= def.rangeCloseM) return def.dmgClose;
  if (d <= def.rangeMidM) {
    const t = (d - def.rangeCloseM) / Math.max(1, def.rangeMidM - def.rangeCloseM);
    return def.dmgClose + (def.dmgMid - def.dmgClose) * t;
  }
  const t = Math.min(1, (d - def.rangeMidM) / Math.max(10, def.rangeMidM));
  return def.dmgMid + (def.dmgLong - def.dmgMid) * t;
}

/* --------------------------------------------------------------- optics */

export type OpticId =
  | "iron" | "micro" | "tube" | "holo" | "eagle" | "vkl"
  | "canted" | "flip" | "htherm" | "atherm" | "avar" | "ballistic";

export type OpticMode = "none" | "canted" | "flip" | "thermal" | "varzoom" | "ballistic";
export type OpticGlint = "none" | "small" | "large";
export type ReticleKind = "dot" | "holo" | "chevron" | "mil" | "tpost" | "cross";

export interface OpticDef {
  name: string;
  /** display magnification label, e.g. "2.5x" (dual-mode optics list both) */
  zoomLabel: string;
  /** absolute vertical FOV while ADS (primary mode) */
  fov: number;
  /** ADS FOV in the toggled mode (canted dot / flipped magnifier / 11x zoom) */
  fovAlt?: number;
  overlay: "none" | "dot" | "holo" | "scope";
  /** scope lens diameter in vmin (scope overlay only) */
  lens: number;
  /** lens diameter in the toggled mode */
  lensAlt?: number;
  /** hide the view-model gun once fully scoped in */
  hideGun: boolean;
  /** nominal magnification vs hip FOV */
  zoomFactor: number;
  /** metres from the eye to the sight anchor (front-post tip / lens centre) at full ADS */
  eyeRelief: number;
  /** eye relief in the toggled mode */
  eyeAlt?: number;
  /** look-sensitivity multiplier at full ADS (primary / toggled) */
  sensMultiplier: number;
  sensAlt?: number;
  /** iron: aligned iron sights · 3d_optic: hollow look-through tube · 2d_overlay: HUD scope at full ADS */
  scopeMode: "iron" | "3d_optic" | "2d_overlay";
  /** lens glint tier shown in Gunsmith (enemy-visible glint is cosmetic-only here) */
  glint: OpticGlint;
  /** ADS time delta in ms vs the bare weapon */
  adsDelta: number;
  /** visual recoil multiplier while ADS (magnified glass steadies the view) */
  recoilCut: number;
  /** T-key / middle-mouse behaviour while ADS */
  mode: OpticMode;
  /** reticle artwork for the 3D lens quad */
  retKind: ReticleKind;
}

/**
 * The full optic roster. All names are original, public-release-safe
 * designations — no third-party trademarks. FOVs are absolute vertical
 * degrees; eye relief is measured from the camera to the sight anchor.
 */
export const OPTICS: Record<OpticId, OpticDef> = {
  iron: { name: "IRON SIGHTS", zoomLabel: "1.0x", fov: 55, overlay: "none", lens: 0, hideGun: false, zoomFactor: 1.2, eyeRelief: 0.52, sensMultiplier: 0.83, scopeMode: "iron", glint: "none", adsDelta: -20, recoilCut: 1, mode: "none", retKind: "cross" },
  micro: { name: "MICRO REFLEX", zoomLabel: "1.0x", fov: 55, overlay: "dot", lens: 0, hideGun: false, zoomFactor: 1.3, eyeRelief: 0.25, sensMultiplier: 0.8, scopeMode: "3d_optic", glint: "none", adsDelta: 0, recoilCut: 1, mode: "none", retKind: "dot" },
  tube: { name: "TUBE DOT V4", zoomLabel: "1.3x", fov: 52, overlay: "dot", lens: 0, hideGun: false, zoomFactor: 1.45, eyeRelief: 0.26, sensMultiplier: 0.75, scopeMode: "3d_optic", glint: "none", adsDelta: 5, recoilCut: 0.92, mode: "none", retKind: "dot" },
  holo: { name: "HOLO-BOX E1", zoomLabel: "1.5x", fov: 48, overlay: "holo", lens: 0, hideGun: false, zoomFactor: 1.55, eyeRelief: 0.26, sensMultiplier: 0.7, scopeMode: "3d_optic", glint: "none", adsDelta: 10, recoilCut: 0.97, mode: "none", retKind: "holo" },
  eagle: { name: "EAGLE 2.5x", zoomLabel: "2.5x", fov: 34, overlay: "scope", lens: 72, hideGun: true, zoomFactor: 2.5, eyeRelief: 0.28, sensMultiplier: 0.45, scopeMode: "2d_overlay", glint: "none", adsDelta: 25, recoilCut: 0.9, mode: "none", retKind: "chevron" },
  vkl: { name: "VKL 4.0x", zoomLabel: "4.0x", fov: 21, overlay: "scope", lens: 72, hideGun: true, zoomFactor: 4.2, eyeRelief: 0.26, sensMultiplier: 0.25, scopeMode: "2d_overlay", glint: "small", adsDelta: 40, recoilCut: 0.85, mode: "none", retKind: "tpost" },
  canted: { name: "CANTED HYBRID 1x/4x", zoomLabel: "1x/4x", fov: 21, fovAlt: 55, overlay: "dot", lens: 72, hideGun: false, zoomFactor: 4.2, eyeRelief: 0.31, eyeAlt: 0.31, sensMultiplier: 0.25, sensAlt: 0.8, scopeMode: "3d_optic", glint: "none", adsDelta: 65, recoilCut: 0.88, mode: "canted", retKind: "mil" },
  flip: { name: "FLIP HYBRID 1.5x/4.5x", zoomLabel: "1.5x/4.5x", fov: 48, fovAlt: 20, overlay: "holo", lens: 0, lensAlt: 72, hideGun: false, zoomFactor: 1.55, eyeRelief: 0.32, eyeAlt: 0.32, sensMultiplier: 0.7, sensAlt: 0.24, scopeMode: "3d_optic", glint: "none", adsDelta: 60, recoilCut: 0.9, mode: "flip", retKind: "holo" },
  htherm: { name: "HOLO-THERM 1.5x", zoomLabel: "1.5x", fov: 48, overlay: "holo", lens: 0, hideGun: false, zoomFactor: 1.55, eyeRelief: 0.26, sensMultiplier: 0.7, scopeMode: "3d_optic", glint: "none", adsDelta: 60, recoilCut: 0.95, mode: "thermal", retKind: "holo" },
  atherm: { name: "APEX THERMAL 6.0x", zoomLabel: "6.0x", fov: 16, overlay: "scope", lens: 88, hideGun: true, zoomFactor: 6, eyeRelief: 0.28, sensMultiplier: 0.18, scopeMode: "2d_overlay", glint: "small", adsDelta: 70, recoilCut: 0.85, mode: "thermal", retKind: "mil" },
  avar: { name: "APEX VARIABLE 6x/11x", zoomLabel: "6x/11x", fov: 17, fovAlt: 9.5, overlay: "scope", lens: 88, lensAlt: 88, hideGun: true, zoomFactor: 6, eyeRelief: 0.3, eyeAlt: 0.3, sensMultiplier: 0.18, sensAlt: 0.1, scopeMode: "2d_overlay", glint: "large", adsDelta: 95, recoilCut: 0.8, mode: "varzoom", retKind: "mil" },
  ballistic: { name: "BALLISTIC SMART 8x/12x", zoomLabel: "8x", fov: 14, overlay: "scope", lens: 88, hideGun: true, zoomFactor: 8, eyeRelief: 0.29, sensMultiplier: 0.13, scopeMode: "2d_overlay", glint: "large", adsDelta: 105, recoilCut: 0.8, mode: "ballistic", retKind: "mil" },
};

export const OPTIC_ORDER: OpticId[] = ["iron", "micro", "tube", "holo", "eagle", "vkl", "canted", "flip", "htherm", "atherm", "avar", "ballistic"];

/** factory optic for each weapon (loadouts can override per slot) */
export const WEAPON_OPTICS: Record<WeaponId, OpticId> = {
  rifle: "micro",
  smg: "micro",
  shotgun: "iron",
  sniper: "avar",
  ak762: "iron",
  st77: "eagle",
  mcx13: "tube",
  vx45: "micro",
  pp41: "iron",
  mp46: "micro",
  mk14: "vkl",
  hdr50: "ballistic",
  m870: "iron",
  pk249: "eagle",
  p9x: "iron",
};

/** Armor is 3 plates of 50 = 150 max, on top of 100 HP. */
export const MAX_ARMOR = 150;
export const PLATE_ARMOR = 50;

/** Battle-royale-style movement tuning. Speeds are m/s; times are seconds. */
export const MOVE = {
  walk: 4.8,
  sprint: 6.6,
  /** tactical sprint: ~20% over sprint */
  tacSprint: 7.9,
  /** HARD CAP on total sprint pace (after SILENT STEP / MARATHON / stim
   *  multipliers): the freight cruises at 17.5 m/s, so no foot speed may
   *  ever approach it — the train must be intercepted, not outrun. */
  maxSprint: 8.8,
  /** seconds of sprinting before tac-sprint engages on its own (double-tap Shift engages instantly) */
  tacEngageTime: 0.65,
  /** seconds of tac-sprint a full stamina bar provides */
  tacDuration: 3.5,
  /** delay after draining before stamina starts to refill */
  staminaRegenDelay: 1.2,
  /** seconds to refill a full stamina bar */
  staminaRegenTime: 2.2,
  /** stamina fraction that must recover before tac-sprint is available again after emptying */
  tacResumeAt: 0.4,
  jumpVel: 7.0,
  gravityUp: 20,
  /** snappier, heavier fall than rise */
  gravityDown: 27,
  slideHopVel: 6.2,
  /** fraction of ground control kept while airborne */
  airControl: 0.5,
  slideDuration: 0.8,
  slideStartSpeed: 12.2,
  slideEndSpeed: 4.3,
  /** exponential friction decay rate for the slide */
  slideFriction: 1.35,
  /** Battle-royale-style ground velocity model: linear accel/decel (m/s²) */
  groundAccel: 58,
  groundDecel: 42,
  /** gentler velocity blend while airborne (momentum mostly preserved) */
  airAccel: 18,
  crouchSpeed: 2.6,
  proneSpeed: 1.2,
  /** base ADS strafe pace; the local controller clamps the weapon-scaled
   *  result into the 3.0–3.5 m/s band */
  adsSpeed: 3.3,
};

/* ------------------------------------------------------------ Buy Stations */

export type BuyItemId = "plate" | "refill" | "gasmask" | "counterdrone" | "airstrike" | "mortar" | "uav" | "selfrevive" | "loadout";

export const BUY_PRICES: Record<BuyItemId, number> = {
  plate: 1500,
  refill: 2000,
  gasmask: 3000,
  selfrevive: 4000,
  loadout: 6000,
  uav: 4000,
  counterdrone: 3000,
  airstrike: 3500,
  mortar: 3500,
};

export const BUY_MENU: { id: BuyItemId; label: string; desc: string }[] = [
  { id: "plate", label: "Armor Plate Bundle (×3)", desc: "refills plates to max (press 4)" },
  { id: "refill", label: "Munitions Refill", desc: "max ammo + lethals/tacticals restocked" },
  { id: "gasmask", label: "Gas Mask", desc: "fresh 12s filter, auto-equips in gas" },
  { id: "counterdrone", label: "Counter-Radar Drone", desc: "35 s jammer drone - rivals go dark (press 5)" },
  { id: "airstrike", label: "Precision Jet Strike", desc: "equip twin-jet strike — press 5 + LMB to lock" },
  { id: "mortar", label: "Cluster Mortar Barrage", desc: "18 shells in a 16 m zone (press 5)" },
  { id: "uav", label: "Recon UAV", desc: "charge — U to launch (3 stacked = Advanced)" },
  { id: "selfrevive", label: "Self-Revive Kit", desc: "Get up once on your own" },
  { id: "loadout", label: "Tactical Loadout Drop", desc: "Full kit drop - any saved loadout (press 5)" },
];

/** Fixed Buy Station kiosks (roadside offsets from their POI centres). */
export interface BuyStationDef { name: string; x: number; z: number }
export const BUY_STATIONS: BuyStationDef[] = [
  { name: "FUEL STOP", x: 12, z: 220 },
  { name: "CROSSROADS", x: 6, z: 8 },
  { name: "DOWNTOWN", x: -42, z: 140 },
  { name: "IRONWORKS", x: -189, z: 75 },
  { name: "THE ACADEMY", x: 150, z: -52 },
  { name: "OLD FARM", x: -166, z: 152 },
  { name: "EAST VILLAS", x: 210, z: 20 },
];

/** Trophy System: protection sphere radius and intercept charges per device. */
export const TROPHY_RADIUS = 4.1;
export const TROPHY_CHARGES = 5;

/** Resurgence: 12s redeploy in the first three circles, -6s per squad kill, -2s per crate. */
export const RESURGENCE_TIME = 12;
export const RESURGENCE_KILL_BONUS = 6;
export const RESURGENCE_CRATE_BONUS = 2;
export const RESURGENCE_LAST_PHASE = 2; // zone phase index of the 3rd circle

export interface Theme {
  name: string;
  skyTop: number;
  skyHorizon: number;
  fog: number;
  fogNear: number;
  fogFar: number;
  sunColor: number;
  sunIntensity: number;
  sunDir: [number, number, number];
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  exposure: number;
}

export const THEMES: Theme[] = [
  {
    name: "Clear Noon", skyTop: 0x4e5f70, skyHorizon: 0xc7bca8, fog: 0xa7a093, fogNear: 55, fogFar: 430,
    sunColor: 0xffd7a3, sunIntensity: 3.0, sunDir: [0.62, 0.4, 0.34],
    hemiSky: 0xb4bdc6, hemiGround: 0x5a5242, hemiIntensity: 2.0, exposure: 1.22,
  },
  {
    name: "Golden Hour", skyTop: 0x4a6cae, skyHorizon: 0xf4bd74, fog: 0xdcae80, fogNear: 130, fogFar: 560,
    sunColor: 0xffc070, sunIntensity: 3.1, sunDir: [-0.68, 0.5, 0.3],
    hemiSky: 0xffd9ab, hemiGround: 0x8a7652, hemiIntensity: 1.75, exposure: 1.2,
  },
  {
    name: "Foggy Marsh", skyTop: 0x8797a2, skyHorizon: 0xbfc6c3, fog: 0xaeb8b5, fogNear: 36, fogFar: 270,
    sunColor: 0xe8eef0, sunIntensity: 1.4, sunDir: [0.2, 0.62, -0.6],
    hemiSky: 0xdde6ea, hemiGround: 0x4c5340, hemiIntensity: 1.8, exposure: 1.12,
  },
  {
    name: "Crimson Dusk", skyTop: 0x2b2f66, skyHorizon: 0xe4744c, fog: 0x9c5c58, fogNear: 105, fogFar: 500,
    sunColor: 0xff9a66, sunIntensity: 3.0, sunDir: [0.7, 0.45, -0.35],
    hemiSky: 0xe8b4c4, hemiGround: 0x7d5e50, hemiIntensity: 2.15, exposure: 1.28,
  },
  {
    name: "Night Raid", skyTop: 0x060c20, skyHorizon: 0x23345a, fog: 0x172238, fogNear: 65, fogFar: 390,
    sunColor: 0xa9c0ff, sunIntensity: 1.35, sunDir: [-0.3, 0.7, -0.45],
    hemiSky: 0x6a86c4, hemiGround: 0x1b241c, hemiIntensity: 2.1, exposure: 1.45,
  },
];

export interface LevelBonus {
  armor: number;
  medkits: number;
  reserve: number;
  loot: number;
}

export interface LevelConfig {
  level: number;
  theme: Theme;
  roster: EnemyKind[];
  bonus: LevelBonus;
  hp: number;
  accuracy: number;
  damage: number;
  reaction: number;
  speed: number;
  viewRange: number;
  maxAttackers: number;
  zoneDps: number;
  zonePace: number;
  briefing: string;
}

const BRIEFINGS = [
  "Land, loot and eliminate every enemy",
  "RUSHER SQUAD — shotgunners hunt in packs",
  "New threat: SNIPERS — watch for the red glint",
  "New threat: armoured HEAVIES",
  "Night falls. Enemies are sharper",
];

/** Build a roster of `total` enemies for a level. Level 2 and up swap grunts for rushers. */
function buildRoster(level: number): EnemyKind[] {
  const total = Math.min(Math.round(4.4 + level * 1.6), 24);
  // level 2 is the "shotgun ambush" lobby — rushers flood in early
  const rushers = level >= 2 ? Math.min(1 + Math.floor(level / 2), 8) : 0;
  const snipers = level >= 3 ? Math.min(Math.floor((level - 1) / 2), 4) : 0;
  const heavies = level >= 4 ? Math.min(Math.floor((level - 2) / 2), 5) : 0;
  const roster: EnemyKind[] = [
    ...Array<EnemyKind>(rushers).fill("rusher"),
    ...Array<EnemyKind>(snipers).fill("sniper"),
    ...Array<EnemyKind>(heavies).fill("heavy"),
  ];
  while (roster.length < total) roster.push("grunt");
  return roster.slice(0, Math.max(total, roster.length));
}

/** Campaign level whose bot stats online rooms borrow for their HARD bots. */
export const ONLINE_HARD_LEVEL = 8;

/**
 * Online matches run HARD bots: late-campaign bot stats (health, accuracy,
 * damage, reaction, speed, vision, and how many may attack at once) while
 * keeping the level-2 theme and zone pacing, so the challenge comes from the
 * bots themselves rather than fog or a faster circle. Those fields are only
 * ever read for bots, so humans keep their usual health, armor and loot.
 */
export function getOnlineConfig(): LevelConfig {
  const base = getLevel(2);
  const hard = getLevel(ONLINE_HARD_LEVEL);
  return {
    ...base,
    hp: hard.hp,
    accuracy: hard.accuracy,
    damage: hard.damage,
    reaction: hard.reaction,
    speed: hard.speed,
    viewRange: hard.viewRange,
    maxAttackers: hard.maxAttackers,
    briefing: "Online match — bots are on HARD difficulty",
  };
}

export function getLevel(level: number): LevelConfig {
  const i = level - 1;
  const roster = buildRoster(level);

  return {
    level,
    theme: THEMES[i % THEMES.length],
    roster,
    bonus: {
      armor: Math.min(50, i * 25),
      medkits: Math.min(4, 2 + (level >= 2 ? 1 : 0) + Math.floor(level / 4)),
      reserve: Math.min(150, i * 30),
      loot: 16 + level,
    },
    hp: Math.min(75 + i * 7, 150),
    accuracy: Math.min(0.13 + i * 0.027, 0.45),
    damage: Math.min(5.5 + i * 0.55, 11.5),
    reaction: Math.max(1.15 - i * 0.1, 0.35),
    speed: Math.min(3.1 + i * 0.18, 4.9),
    viewRange: 42 + Math.min(i * 5, 32),
    maxAttackers: Math.min(2 + Math.floor(i / 3), 5),
    zoneDps: 1.5 + i * 0.7,
    zonePace: Math.max(1 - i * 0.05, 0.65),
    briefing: BRIEFINGS[i] ?? "Elite lobby: faster, tougher, deadlier",
  };
}
