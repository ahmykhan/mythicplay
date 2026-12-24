import type { Actor } from "./actor";

/**
 * Tactical Contracts (mid-game objectives): amber Contract Radios scattered
 * across the POIs offer one of two jobs at a time — a BOUNTY hunt on a rival
 * bot, or an INTEL RECON uplink that reveals the next safe circle early.
 * Payouts are host-authoritative (contractPay -> contractPaid); the search
 * circle, threat meter and uplink progress are presented from this state.
 */

export type ContractKind = "bounty" | "intel";

export interface ContractState {
  kind: ContractKind;
  /** seconds remaining (120 s bounty / 150 s intel) */
  endsAt: number;
  /** bounty: actor id of the marked rival */
  targetId: number;
  /** intel: uplink terminal position (x/z) */
  tx: number;
  tz: number;
  /** intel: 0..1 upload progress (1 = complete) */
  progress: number;
  /** intel: flare already sent for this upload */
  flared: boolean;
}

export const BOUNTY_TIME = 120;
export const BOUNTY_REWARD = 3000;
export const BOUNTY_POACH = 1000;
export const INTEL_TIME = 150;
export const INTEL_REWARD = 2000;
export const INTEL_UPLOAD_TIME = 14;

export interface PoiLike {
  name: string;
  x: number;
  z: number;
  r: number;
}

/**
 * Contract radio spots near POIs (the summit pad is skipped). The default
 * Sector 04 layout uses the first 8 POIs; larger maps pass a higher count to
 * ring every POI (later laps sit a little further out).
 */
export function contractRadioSpots(pois: PoiLike[], count = 8): { x: number; z: number }[] {
  const usable = pois.filter((p) => p.name !== "OVERLOOK RIDGE");
  if (count === 8) {
    return usable.slice(0, 8).map((p, i) => {
      const a = i * 2.39996 + 0.7; // golden-angle-ish scatter so radios ring each POI differently
      const d = Math.min(18, p.r * 0.55 + 6);
      return { x: p.x + Math.cos(a) * d, z: p.z + Math.sin(a) * d };
    });
  }
  const out: { x: number; z: number }[] = [];
  for (let i = 0; i < count; i++) {
    const p = usable[i % usable.length];
    const lap = Math.floor(i / usable.length);
    const a = i * 2.39996 + 0.7;
    const d = Math.min(18, p.r * 0.55 + 6) + lap * 7;
    out.push({ x: p.x + Math.cos(a) * d, z: p.z + Math.sin(a) * d });
  }
  return out;
}

/**
 * Bounty target: the nearest living rival bot 45–160 m out (perfect hunting
 * distance with a search to run). Falls back to the nearest rival bot within
 * 220 m, then to any living rival bot.
 */
export function pickBountyTarget(actors: Actor[], me: Actor): Actor | null {
  let best: Actor | null = null;
  let bestD = Infinity;
  let fallback: Actor | null = null;
  let fallbackD = Infinity;
  for (const a of actors) {
    if (a === me || !a.bot || !a.alive || a.downed || a.teamId === me.teamId) continue;
    const d = Math.hypot(a.pos.x - me.pos.x, a.pos.z - me.pos.z);
    if (d >= 45 && d <= 160 && d < bestD) {
      best = a;
      bestD = d;
    } else if (d < 220 && d < fallbackD) {
      fallback = a;
      fallbackD = d;
    }
  }
  return best ?? fallback;
}

/**
 * Intel uplink position: inside a nearby POI 45–95 m away; if every POI is
 * out of band, a point 70 m toward the nearest POI.
 */
export function pickUplinkPos(pois: PoiLike[], me: Actor): { x: number; z: number } {
  let nearest: PoiLike | null = null;
  let nearestD = Infinity;
  for (const p of pois) {
    const d = Math.hypot(p.x - me.pos.x, p.z - me.pos.z);
    if (d >= 45 && d <= 95) return { x: p.x, z: p.z };
    if (d < nearestD) {
      nearest = p;
      nearestD = d;
    }
  }
  if (!nearest || nearestD < 1) return { x: me.pos.x + 70, z: me.pos.z };
  const ux = (nearest.x - me.pos.x) / nearestD;
  const uz = (nearest.z - me.pos.z) / nearestD;
  return { x: me.pos.x + ux * 70, z: me.pos.z + uz * 70 };
}

/** 3-bar threat proximity for the bounty HUD meter. */
export function threatBars(dist: number): number {
  return dist <= 45 ? 3 : dist <= 90 ? 2 : 1;
}
