import * as THREE from "three";
import type { Flight } from "./types";

export const PLANE_SPEED = 40;
export const PLANE_ALTITUDE = 128;
/** players may jump while the plane is over the island (PLAY_RADIUS circle):
 *  the window opens the moment the plane enters the island, not near centre */
const ISLAND = 255;

export interface FlightOpts {
  speed?: number;
  altitude?: number;
  island?: number;
  span?: number;
}

/** Per-map flight profile (Sector 04 defaults; Krasnov flies higher/faster). */
export const speedOf = (f: Flight) => f.speed ?? PLANE_SPEED;
export const altitudeOf = (f: Flight) => f.altitude ?? PLANE_ALTITUDE;
export const islandOf = (f: Flight) => f.island ?? ISLAND;

export function makeFlight(rng: () => number, opts?: FlightOpts): Flight {
  const a = rng() * Math.PI * 2;
  const off = (rng() - 0.5) * (opts?.span ? 300 : 140);
  const span = opts?.span ?? 335;
  const dx = Math.cos(a);
  const dz = Math.sin(a);
  return {
    ax: -dz * off - dx * span, az: dx * off - dz * span, bx: -dz * off + dx * span, bz: dx * off + dz * span,
    speed: opts?.speed, altitude: opts?.altitude, island: opts?.island,
  };
}

export function planeAt(f: Flight, t: number, out: THREE.Vector3) {
  const len = Math.hypot(f.bx - f.ax, f.bz - f.az);
  const k = (t * speedOf(f)) / len;
  return out.set(f.ax + (f.bx - f.ax) * k, altitudeOf(f), f.az + (f.bz - f.az) * k);
}

export const flightYaw = (f: Flight) => Math.atan2(f.bx - f.ax, f.bz - f.az);

/** [first, last] second at which jumping is possible. */
export function jumpWindow(f: Flight): [number, number] {
  const len = Math.hypot(f.bx - f.ax, f.bz - f.az);
  const dx = (f.bx - f.ax) / len;
  const dz = (f.bz - f.az) / len;
  const mid = -(f.ax * dx + f.az * dz);
  const miss = Math.hypot(f.ax + dx * mid, f.az + dz * mid);
  const isl = islandOf(f);
  const half = Math.sqrt(Math.max(100, isl * isl - miss * miss));
  return [(mid - half) / speedOf(f), (mid + half) / speedOf(f)];
}

export function alongFlight(f: Flight, x: number, z: number) {
  const len = Math.hypot(f.bx - f.ax, f.bz - f.az);
  return ((x - f.ax) * (f.bx - f.ax) + (z - f.az) * (f.bz - f.az)) / len / speedOf(f);
}
