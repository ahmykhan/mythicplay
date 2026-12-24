import * as THREE from "three";
import type { Collider } from "./world";

/**
 * Working freight/passenger elevators for tall Krasnov Valley buildings.
 *
 * An Elevator is a caged platform that ping-pongs between a list of floor
 * heights with a dwell at every stop. Its collision box lives in the world's
 * spatial grid permanently: the XZ footprint never changes (only the Y range
 * mutates as the cab moves), so the 40 m hash buckets stay correct while
 * `supportHeight` reads the live platform top — riders are carried simply by
 * standing on the moving surface, exactly like walking up stairs frame by
 * frame. The west side of the cab is open so riders step out through the
 * adjacent facade windows/doors of the host building.
 */
export interface ElevatorOpts {
  width?: number;
  depth?: number;
  /** cab travel speed in m/s */
  speed?: number;
  /** pause at each floor in seconds */
  dwell?: number;
  color?: number;
}

export class Elevator {
  readonly group = new THREE.Group();
  /** live platform collider registered in the world spatial grid */
  readonly collider: Extract<Collider, { t: "box" }>;
  /** current platform-top height */
  y: number;
  private readonly floors: number[];
  private readonly speed: number;
  private readonly dwellTime: number;
  private readonly platform = new THREE.Group();
  private targetIdx = 0;
  private dir = 1;
  private dwellT = 0;

  constructor(x: number, z: number, floorTops: number[], opts: ElevatorOpts = {}) {
    const w = opts.width ?? 2.6;
    const d = opts.depth ?? 2.6;
    this.floors = [...new Set(floorTops)].sort((a, b) => a - b);
    this.y = this.floors[0] ?? 0;
    this.speed = opts.speed ?? 2.4;
    this.dwellTime = opts.dwell ?? 1.4;
    const steel = new THREE.MeshLambertMaterial({ color: opts.color ?? 0x8a9298 });
    const deckMat = new THREE.MeshLambertMaterial({ color: 0x565e64 });
    // deck slab (top at local y=0) + under-frame skirt
    const deck = new THREE.Mesh(new THREE.BoxGeometry(w, 0.22, d), deckMat);
    deck.position.y = -0.11;
    deck.castShadow = true;
    deck.receiveShadow = true;
    const skirt = new THREE.Mesh(new THREE.BoxGeometry(w - 0.5, 0.5, d - 0.5), steel);
    skirt.position.y = -0.45;
    this.platform.add(deck, skirt);
    // corner posts + guard rails on the north/east/south sides (west open)
    const postGeo = new THREE.BoxGeometry(0.14, 1.15, 0.14);
    for (const [ox, oz] of [[-w / 2 + 0.1, -d / 2 + 0.1], [w / 2 - 0.1, -d / 2 + 0.1], [-w / 2 + 0.1, d / 2 - 0.1], [w / 2 - 0.1, d / 2 - 0.1]] as const) {
      const post = new THREE.Mesh(postGeo, steel);
      post.position.set(ox, 0.57, oz);
      this.platform.add(post);
    }
    const railH = new THREE.BoxGeometry(w, 0.09, 0.09);
    const railV = new THREE.BoxGeometry(0.09, 0.09, d);
    for (const oz of [-d / 2 + 0.1, d / 2 - 0.1]) {
      const r = new THREE.Mesh(railH, steel);
      r.position.set(0, 1.12, oz);
      this.platform.add(r);
    }
    const re = new THREE.Mesh(railV, steel);
    re.position.set(w / 2 - 0.1, 1.12, 0);
    this.platform.add(re);
    // control pedestal with a call button
    const ped = new THREE.Mesh(new THREE.BoxGeometry(0.4, 1.0, 0.3), deckMat);
    ped.position.set(w / 2 - 0.45, 0.5, -d / 2 + 0.5);
    const btn = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 0.06), new THREE.MeshBasicMaterial({ color: 0xffc233 }));
    btn.position.set(w / 2 - 0.45, 1.06, -d / 2 + 0.5);
    this.platform.add(ped, btn);
    this.platform.position.set(x, this.y, z);
    this.group.add(this.platform);
    this.collider = {
      t: "box",
      minX: x - w / 2, maxX: x + w / 2,
      minY: this.y - 0.3, maxY: this.y,
      minZ: z - d / 2, maxZ: z + d / 2,
    };
    if (this.floors.length > 1) this.targetIdx = 1;
  }

  /** Advance the cab one step (dwells at stops, then ping-pongs up/down). */
  update(dt: number): void {
    if (this.floors.length < 2) return;
    if (this.dwellT > 0) {
      this.dwellT -= dt;
      return;
    }
    const target = this.floors[this.targetIdx];
    const diff = target - this.y;
    if (Math.abs(diff) < 0.03) {
      this.y = target;
      this.targetIdx += this.dir;
      if (this.targetIdx >= this.floors.length - 1) {
        this.targetIdx = this.floors.length - 1;
        this.dir = -1;
      } else if (this.targetIdx <= 0) {
        this.targetIdx = 0;
        this.dir = 1;
      }
      this.dwellT = this.dwellTime;
    } else {
      this.y += Math.sign(diff) * Math.min(Math.abs(diff), this.speed * dt);
    }
    this.platform.position.y = this.y;
    this.collider.minY = this.y - 0.3;
    this.collider.maxY = this.y;
  }

  /** Platform-top height (for builders/AI that need the current stop). */
  topY(): number {
    return this.y;
  }
}
