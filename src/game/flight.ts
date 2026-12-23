import * as THREE from "three";
import type { Flight } from "./types";

export const PLANE_SPEED = 40;
export const PLANE_ALTITUDE = 128;
/** players may jump while the plane is over the island (PLAY_RADIUS circle):
 *  the window opens the moment the plane enters the island, not near centre */
const ISLAND = 255;

export function makeFlight(rng: () => number): Flight {
  const a = rng() * Math.PI * 2;
  const off = (rng() - 0.5) * 140;
  const dx = Math.cos(a);
  const dz = Math.sin(a);
  return { ax: -dz * off - dx * 335, az: dx * off - dz * 335, bx: -dz * off + dx * 335, bz: dx * off + dz * 335 };
}

export function planeAt(f: Flight, t: number, out: THREE.Vector3) {
  const len = Math.hypot(f.bx - f.ax, f.bz - f.az);
  const k = (t * PLANE_SPEED) / len;
  return out.set(f.ax + (f.bx - f.ax) * k, PLANE_ALTITUDE, f.az + (f.bz - f.az) * k);
}

export const flightYaw = (f: Flight) => Math.atan2(f.bx - f.ax, f.bz - f.az);

/** [first, last] second at which jumping is possible. */
export function jumpWindow(f: Flight): [number, number] {
  const len = Math.hypot(f.bx - f.ax, f.bz - f.az);
  const dx = (f.bx - f.ax) / len;
  const dz = (f.bz - f.az) / len;
  const mid = -(f.ax * dx + f.az * dz);
  const miss = Math.hypot(f.ax + dx * mid, f.az + dz * mid);
  const half = Math.sqrt(Math.max(100, ISLAND * ISLAND - miss * miss));
  return [(mid - half) / PLANE_SPEED, (mid + half) / PLANE_SPEED];
}

export function alongFlight(f: Flight, x: number, z: number) {
  const len = Math.hypot(f.bx - f.ax, f.bz - f.az);
  return ((x - f.ax) * (f.bx - f.ax) + (z - f.az) * (f.bz - f.az)) / len / PLANE_SPEED;
}
