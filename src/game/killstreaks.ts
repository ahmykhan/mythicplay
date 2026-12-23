/**
 * Tactical streak roster (slot 5): Precision Jet Strike, Cluster Mortar
 * Barrage, Tactical Loadout Drop, Counter-Radar Drone. One streak can be
 * held at a time (bought at Buy Stations or granted by legendary crates);
 * the host owns validation, cooldowns and damage — clients mirror the
 * deterministic visuals from the broadcast events. Naming is homegrown
 * and public-release safe.
 */

export type StreakId = "jet" | "mortar" | "loadout" | "drone";

export const STREAK_IDS: StreakId[] = ["jet", "mortar", "loadout", "drone"];

export interface StreakInfo {
  name: string;
  short: string;
  desc: string;
}

export const STREAK_INFO: Record<StreakId, StreakInfo> = {
  jet: {
    name: "PRECISION JET STRIKE",
    short: "JET STRIKE",
    desc: "Twin jets rake a 42 m corridor — press 5, aim, click to lock",
  },
  mortar: {
    name: "CLUSTER MORTAR BARRAGE",
    short: "MORTAR BARRAGE",
    desc: "18 shells over 9 s in a 16 m zone — press 5, aim, click to mark",
  },
  loadout: {
    name: "TACTICAL LOADOUT DROP",
    short: "LOADOUT DROP",
    desc: "Press 5, click to toss the red canister — F at the crate to swap loadout",
  },
  drone: {
    name: "COUNTER-RADAR DRONE",
    short: "COUNTER-RADAR",
    desc: "35 s orbiting jammer — press 5 to launch; rivals go dark",
  },
};

export function cleanStreak(v: unknown): StreakId | null {
  return v === "jet" || v === "mortar" || v === "loadout" || v === "drone" ? v : null;
}

/** Shared airspace cooldown (jet strike + mortar launches), seconds. */
export const AIRSPACE_CD = 12;
/** Designator binocular lock range (m). */
export const BINOC_RANGE = 260;

/* ------------------------------------------------------- jet strike timings */
export const JET_WARN_S = 2.2;
export const JET_PASS_S = 170 / 110; // 170 m run at 110 m/s
export const JET_ALT = 42; // metres above the marked surface

/* ------------------------------------------------------------ mortar timings */
export const MORTAR_WARN_S = 2.6;
export const MORTAR_WAVE_T = 1.07; // 6 waves
export const MORTAR_WAVES = 6;
export const MORTAR_PER_WAVE = 3;
export const MORTAR_FLIGHT_S = 0.75; // shell fall time (whistle length)
export const MORTAR_RADIUS = 16;
export const MORTAR_DMG = 115;
export const MORTAR_VEH_DMG = 220;
/** total visible lifetime of a mortar warning (warn + barrage) */
export const MORTAR_LIFE_S = MORTAR_WARN_S + (MORTAR_WAVES - 1) * MORTAR_WAVE_T + MORTAR_FLIGHT_S;

/* ------------------------------------------------------------------- drone */
export const DRONE_HP = 160;
export const DRONE_DUR = 35;
export const DRONE_ORBIT_R = 26;
export const DRONE_OMEGA = 0.5; // rad/s around the activation point
export const DRONE_ALT = 68; // metres above the activation ground

/** Deterministic drone position (same on host and every client from the launch event). */
export function dronePosAt(cx: number, cy: number, cz: number, at: number, mt: number, out: { x: number; y: number; z: number }) {
  const a = (mt - at) * DRONE_OMEGA;
  out.x = cx + Math.cos(a) * DRONE_ORBIT_R;
  out.y = cy;
  out.z = cz + Math.sin(a) * DRONE_ORBIT_R;
  return out;
}

/* --------------------------------------------------------------- loadout drop */
export const LOADOUT_DESCENT_S = 3.5;
export const LOADOUT_SPAWN_ALT = 110;
export const LOADOUT_CRUSH_DMG = 55;

/* ------------------------------------------------- deterministic mortar fall */
/**
 * All 18 impact offsets (dx, dz) for a barrage launched at match time `at`,
 * generated from a seeded RNG so the host's damage and every client's
 * visuals land on identical points. Uniform in the MORTAR_RADIUS disc.
 */
export function mortarImpactOffsets(at: number): { dx: number; dz: number }[] {
  let seed = (Math.floor(at * 1000) ^ 0x9e3779b9) >>> 0;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out: { dx: number; dz: number }[] = [];
  for (let i = 0; i < MORTAR_WAVES * MORTAR_PER_WAVE; i++) {
    const r = MORTAR_RADIUS * Math.sqrt(rnd());
    const a = rnd() * Math.PI * 2;
    out.push({ dx: Math.cos(a) * r, dz: Math.sin(a) * r });
  }
  return out;
}

/** Match-time offset at which barrage shell `i` (0..17) impacts. */
export function mortarImpactAt(at: number, i: number): number {
  const wave = Math.floor(i / MORTAR_PER_WAVE);
  const idx = i % MORTAR_PER_WAVE;
  return at + MORTAR_WARN_S + wave * MORTAR_WAVE_T + idx * 0.18;
}
