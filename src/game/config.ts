export type WeaponId = "rifle" | "smg" | "shotgun" | "sniper";
export type EnemyKind = "grunt" | "rusher" | "sniper" | "heavy";

export interface WeaponDef {
  id: WeaponId;
  name: string;
  mode: string;
  damage: number;
  pellets: number;
  interval: number;
  mag: number;
  reserve: number;
  maxReserve: number;
  ammoPickup: number;
  reload: number;
  hipSpread: number;
  adsSpread: number;
  recoil: number;
  falloff: number;
  range: number;
  headMult: number;
  /** metres of wall a bullet can punch through */
  penetration: number;
  /** seconds to raise the weapon after sprinting (sprint-out) */
  sprintOut: number;
  /** seconds to fully aim down the sights */
  adsTime: number;
  /** damage multiplier for hits to arms and legs */
  limbMult: number;
}

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  rifle: {
    id: "rifle", name: "M416", mode: "AUTO", damage: 34, pellets: 1, interval: 0.095,
    mag: 30, reserve: 150, maxReserve: 300, ammoPickup: 45, reload: 1.6,
    hipSpread: 0.022, adsSpread: 0.006, recoil: 0.0085, falloff: 45, range: 160,
    headMult: 2.2, penetration: 0.55, sprintOut: 0.21, adsTime: 0.16, limbMult: 0.9,
  },
  smg: {
    id: "smg", name: "UMP45", mode: "AUTO", damage: 28, pellets: 1, interval: 0.075,
    mag: 25, reserve: 100, maxReserve: 250, ammoPickup: 35, reload: 1.2,
    hipSpread: 0.018, adsSpread: 0.009, recoil: 0.006, falloff: 24, range: 90,
    headMult: 1.8, penetration: 0.35, sprintOut: 0.18, adsTime: 0.15, limbMult: 0.9,
  },
  shotgun: {
    id: "shotgun", name: "S12K", mode: "SEMI", damage: 14, pellets: 8, interval: 0.42,
    mag: 7, reserve: 28, maxReserve: 56, ammoPickup: 10, reload: 2.4,
    hipSpread: 0.062, adsSpread: 0.045, recoil: 0.032, falloff: 12, range: 45,
    headMult: 1.5, penetration: 0.2, sprintOut: 0.24, adsTime: 0.3, limbMult: 0.85,
  },
  sniper: {
    id: "sniper", name: "Kar98k", mode: "BOLT", damage: 105, pellets: 1, interval: 1.3,
    mag: 5, reserve: 20, maxReserve: 40, ammoPickup: 7, reload: 2.8,
    hipSpread: 0.035, adsSpread: 0.0005, recoil: 0.045, falloff: 130, range: 260,
    headMult: 2.5, penetration: 1.3, sprintOut: 0.25, adsTime: 0.38, limbMult: 1,
  },
};

export const WEAPON_ORDER: WeaponId[] = ["rifle", "smg", "shotgun", "sniper"];

/* --------------------------------------------------------------- optics */

export type OpticId = "iron" | "reddot" | "holo" | "2x" | "3x" | "4x" | "8x";

export interface OpticDef {
  name: string;
  /** absolute vertical FOV while ADS */
  fov: number;
  overlay: "none" | "dot" | "holo" | "scope";
  /** scope lens diameter in vmin (scope overlay only) */
  lens: number;
  /** hide the view-model gun once fully scoped in */
  hideGun: boolean;
  /** nominal magnification vs hip FOV */
  zoomFactor: number;
  /** metres from the eye to the sight anchor (front-post tip / lens centre) at full ADS */
  eyeRelief: number;
  /** look-sensitivity multiplier at full ADS */
  sensMultiplier: number;
  /** iron: aligned iron sights · 3d_optic: hollow look-through tube · 2d_overlay: HUD scope at full ADS */
  scopeMode: "iron" | "3d_optic" | "2d_overlay";
}

export const OPTICS: Record<OpticId, OpticDef> = {
  iron: { name: "IRON SIGHTS", fov: 55, overlay: "none", lens: 0, hideGun: false, zoomFactor: 1.2, eyeRelief: 0.52, sensMultiplier: 0.83, scopeMode: "iron" },
  reddot: { name: "RED DOT", fov: 55, overlay: "dot", lens: 0, hideGun: false, zoomFactor: 1.3, eyeRelief: 0.24, sensMultiplier: 0.77, scopeMode: "3d_optic" },
  holo: { name: "HOLO", fov: 49, overlay: "holo", lens: 0, hideGun: false, zoomFactor: 1.4, eyeRelief: 0.24, sensMultiplier: 0.71, scopeMode: "3d_optic" },
  "2x": { name: "2X SCOPE", fov: 37, overlay: "none", lens: 0, hideGun: false, zoomFactor: 2.0, eyeRelief: 0.21, sensMultiplier: 0.5, scopeMode: "3d_optic" },
  "3x": { name: "3X SCOPE", fov: 25, overlay: "scope", lens: 82, hideGun: true, zoomFactor: 3.5, eyeRelief: 0.19, sensMultiplier: 0.29, scopeMode: "2d_overlay" },
  "4x": { name: "4X SCOPE", fov: 19, overlay: "scope", lens: 77, hideGun: true, zoomFactor: 4.5, eyeRelief: 0.17, sensMultiplier: 0.22, scopeMode: "2d_overlay" },
  "8x": { name: "8X SNIPER", fov: 15, overlay: "scope", lens: 70, hideGun: true, zoomFactor: 6.0, eyeRelief: 0.16, sensMultiplier: 0.17, scopeMode: "2d_overlay" },
};

export const OPTIC_ORDER: OpticId[] = ["iron", "reddot", "holo", "2x", "3x", "4x", "8x"];

/** factory optic for each weapon (loadouts can override per slot) */
export const WEAPON_OPTICS: Record<WeaponId, OpticId> = {
  rifle: "reddot",
  smg: "reddot",
  shotgun: "iron",
  sniper: "8x",
};

/** Armor is 3 plates of 50 = 150 max, on top of 100 HP. */
export const MAX_ARMOR = 150;
export const PLATE_ARMOR = 50;

/** Warzone-style movement tuning. Speeds are m/s; times are seconds. */
export const MOVE = {
  walk: 5.3,
  sprint: 8.0,
  /** tactical sprint: ~20% over sprint */
  tacSprint: 9.6,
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
  /** Warzone-style ground velocity model: linear accel/decel (m/s²) */
  groundAccel: 58,
  groundDecel: 42,
  /** gentler velocity blend while airborne (momentum mostly preserved) */
  airAccel: 18,
  crouchSpeed: 2.6,
  proneSpeed: 1.2,
  adsSpeed: 3.0,
};

/* ------------------------------------------------------------ Buy Stations */

export type BuyItemId = "plate" | "gasmask" | "selfrevive" | "uav" | "counter" | "airstrike" | "redeploy";

export const BUY_PRICES: Record<BuyItemId, number> = {
  plate: 300,
  gasmask: 2500,
  selfrevive: 4000,
  uav: 4000,
  counter: 3500,
  airstrike: 4500,
  redeploy: 4000,
};

export const BUY_MENU: { id: BuyItemId; label: string; desc: string }[] = [
  { id: "plate", label: "Armor Plate", desc: "+1 plate (press 4)" },
  { id: "gasmask", label: "Gas Mask", desc: "fresh 12s filter" },
  { id: "selfrevive", label: "Self-Revive", desc: "hold F while downed" },
  { id: "uav", label: "UAV", desc: "charge — U to launch (3 stacked = Advanced)" },
  { id: "counter", label: "Counter-UAV", desc: "scrambles enemy minimaps nearby" },
  { id: "airstrike", label: "Precision Airstrike", desc: "twin-jet strike on your aim point" },
  { id: "redeploy", label: "Squadmate Redeploy", desc: "Duos — send a dead mate back in" },
];

/** Fixed Buy Station kiosks (roadside offsets from their POI centres). */
export interface BuyStationDef { name: string; x: number; z: number }
export const BUY_STATIONS: BuyStationDef[] = [
  { name: "FUEL STOP", x: 12, z: 220 },
  { name: "CROSSROADS", x: 6, z: 8 },
  { name: "DOWNTOWN", x: -42, z: 140 },
  { name: "IRONWORKS", x: -189, z: 75 },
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
    name: "Clear Noon", skyTop: 0x3d7ccc, skyHorizon: 0xbdd6ea, fog: 0xb5cbdc, fogNear: 170, fogFar: 640,
    sunColor: 0xfff0d2, sunIntensity: 2.7, sunDir: [0.45, 0.75, 0.35],
    hemiSky: 0xcfe3ff, hemiGround: 0x8a9066, hemiIntensity: 1.7, exposure: 1.2,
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
