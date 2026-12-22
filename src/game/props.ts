import * as THREE from "three";
import type { Effects } from "./effects";
import { ball, createBuggy, gunMaterial, merge } from "./models";
import type { Nade, V3 } from "./types";
import { rand } from "./utils";
import type { World } from "./world";

interface Grenade {
  kind: Nade;
  owner: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  fuse: number;
  mesh: THREE.Mesh;
}

/** Thrown grenades. Every client simulates the same arc; only the host applies damage. */
export class Grenades {
  private list: Grenade[] = [];
  private clouds: { x: number; y: number; z: number; r: number; until: number; next: number; born: number; driftX: number; driftZ: number }[] = [];
  private readonly geo = merge([ball(0.11, 0x35442a, [0, 0, 0])]);
  private readonly scene: THREE.Scene;
  private readonly world: World;
  private readonly effects: Effects;
  private readonly onBoom: (kind: Nade, pos: THREE.Vector3, owner: number) => void;
  private readonly onGlass?: (pos: THREE.Vector3) => void;

  constructor(scene: THREE.Scene, world: World, effects: Effects, onBoom: (kind: Nade, pos: THREE.Vector3, owner: number) => void, onGlass?: (pos: THREE.Vector3) => void) {
    this.scene = scene;
    this.world = world;
    this.effects = effects;
    this.onBoom = onBoom;
    this.onGlass = onGlass;
  }

  add(owner: number, kind: Nade, p: V3, v: V3) {
    const mesh = new THREE.Mesh(this.geo, gunMaterial);
    mesh.position.set(...p);
    this.scene.add(mesh);
    this.list.push({ kind, owner, pos: new THREE.Vector3(...p), vel: new THREE.Vector3(...v), fuse: kind === "frag" ? 3 : 2, mesh });
  }

  clear() {
    this.list.forEach((g) => this.scene.remove(g.mesh));
    this.list = [];
    this.clouds = [];
    this.world.smokes.length = 0;
  }

  update(dt: number, time: number) {
    const dir = new THREE.Vector3();
    for (let i = this.list.length - 1; i >= 0; i--) {
      const g = this.list[i];
      g.fuse -= dt;
      g.vel.y -= 16 * dt;
      const step = g.vel.length() * dt;
      if (step > 0.001) {
        dir.copy(g.vel).normalize();
        const gh = this.world.raycastGlass(g.pos, dir, step);
        if (gh) {
          // shatter straight through at 85% velocity
          g.pos.addScaledVector(dir, gh.t + 0.03);
          g.vel.multiplyScalar(0.85);
          const idx = this.world.glass.indexOf(gh.pane);
          if (idx >= 0 && this.world.hitGlassPane(idx, { heavy: true }) === "broken") {
            const hp = g.pos.clone().addScaledVector(dir, gh.t);
            this.effects.shardBurst(hp, dir);
            this.effects.dropGlitter(hp, gh.pane.y - gh.pane.h / 2);
            this.onGlass?.(hp);
          }
        } else if (this.world.raycast(g.pos, dir, step) < step - 0.001) {
          // slide along the wall: keep whichever axis moves are still free
          const mx = g.vel.x * dt;
          const my = g.vel.y * dt;
          const mz = g.vel.z * dt;
          const free = (dx: number, dy: number, dz: number) => {
            const len = Math.hypot(dx, dy, dz);
            if (len < 1e-6) return true;
            const d = new THREE.Vector3(dx / len, dy / len, dz / len);
            return this.world.raycast(g.pos, d, len) >= len - 0.001;
          };
          if (free(mx, 0, 0)) g.pos.x += mx;
          else g.vel.x *= -0.4;
          if (free(0, my, 0)) g.pos.y += my;
          else g.vel.y *= -0.4;
          if (free(0, 0, mz)) g.pos.z += mz;
          else g.vel.z *= -0.4;
        } else {
          g.pos.addScaledVector(g.vel, dt);
        }
      }
      const floor = this.world.getHeight(g.pos.x, g.pos.z) + 0.11;
      if (g.pos.y < floor) {
        g.pos.y = floor;
        g.vel.y = Math.abs(g.vel.y) > 2 ? -g.vel.y * 0.35 : 0;
        g.vel.x *= 0.72;
        g.vel.z *= 0.72;
      }
      g.mesh.position.copy(g.pos);
      g.mesh.rotation.x += dt * 9;
      if (g.fuse > 0) continue;
      this.scene.remove(g.mesh);
      this.list.splice(i, 1);
      if (g.kind === "frag") {
        this.effects.burst(g.pos, 0x3a3128, 40, 9, 0.16);
        this.effects.burst(g.pos, 0xffa53a, 22, 7, 0.12);
        this.effects.muzzle(g.pos, 5, true);
        for (let k = 0; k < 8; k++) {
          const at = g.pos.clone().add(new THREE.Vector3(rand(-1.5, 1.5), rand(0, 1.5), rand(-1.5, 1.5)));
          this.effects.puff(at, 0x5a5248, 1.6, rand(0.8, 1.6), 1.2, 0.7, 2);
        }
      } else {
        // tactical smoke: a cloud that bills out fast (~0.8s), keeps a dark
        // occluding core under sunlit tops, and creeps gently downwind
        const cloud = {
          x: g.pos.x, y: g.pos.y + 1.2, z: g.pos.z, r: 3.6, until: time + 14, next: 0,
          born: time, driftX: 0.35 + rand(-0.25, 0.25), driftZ: rand(-0.25, 0.25),
        };
        this.clouds.push(cloud);
        this.world.smokes.push(cloud);
      }
      this.onBoom(g.kind, g.pos, g.owner);
    }

    for (let i = this.clouds.length - 1; i >= 0; i--) {
      const c = this.clouds[i];
      if (time > c.until) {
        this.clouds.splice(i, 1);
        const k = this.world.smokes.indexOf(c);
        if (k >= 0) this.world.smokes.splice(k, 1);
        continue;
      }
      c.next -= dt;
      if (c.next <= 0) {
        c.next = 0.12;
        const age = time - c.born;
        const expand = Math.min(1, age / 2.6); // the wall builds over the first seconds
        const drift = age;
        const cxp = c.x + c.driftX * drift;
        const czp = c.z + c.driftZ * drift;
        // darken with age as the cloud thickens; sunlit puffs sit up high and
        // lighter, the core stays dark enough to genuinely occlude
        const sunlit = Math.random() < 0.4;
        const at = new THREE.Vector3(
          cxp + rand(-2.4, 2.4) * (0.35 + 0.65 * expand),
          c.y + (sunlit ? rand(0.4, 1.5) : rand(-0.9, 0.8)),
          czp + rand(-2.4, 2.4) * (0.35 + 0.65 * expand),
        );
        if (sunlit) this.effects.puff(at, 0xdfe8ee, rand(2.2, 3.2), 2.6, 0.15, 0.8, 0.7);
        else this.effects.puff(at, 0x6d7a84, rand(2.2, 3.2), 2.6, 0.15, 0.85, 0.7);
      }
    }
  }
}

const cornerV = new THREE.Vector3();
const WHEEL_CORNERS: [number, number][] = [
  [-0.98, -1.05],
  [0.98, -1.05],
  [-0.98, 1.1],
  [0.98, 1.1],
];

export class Vehicle {
  readonly mesh = createBuggy();
  readonly pos = new THREE.Vector3();
  yaw: number;
  speed = 0;
  driver = -1;
  private readonly world: World;

  constructor(scene: THREE.Scene, world: World, x: number, z: number, yaw: number) {
    this.world = world;
    this.pos.set(x, world.getHeight(x, z), z);
    this.yaw = yaw;
    scene.add(this.mesh);
    this.sync();
  }

  reset(x: number, z: number, yaw: number) {
    this.pos.set(x, this.world.getHeight(x, z), z);
    this.yaw = yaw;
    this.speed = 0;
    this.driver = -1;
    this.sync();
  }

  /** Place the mesh, tilted to follow the terrain, lifted so no wheel
   *  corner sinks into the ground on uneven slopes (half-buried car bug). */
  sync() {
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const h = (f: number, s: number) => this.world.getHeight(this.pos.x + fx * f - fz * s, this.pos.z + fz * f + fx * s);
    this.mesh.position.copy(this.pos);
    this.mesh.rotation.set(-Math.atan2(h(1.2, 0) - h(-1.2, 0), 2.4), this.yaw, Math.atan2(h(0, -1) - h(0, 1), 2));
    let lift = 0;
    for (const [lx, lz] of WHEEL_CORNERS) {
      cornerV.set(lx, 0, lz).applyEuler(this.mesh.rotation);
      const wy = this.pos.y + cornerV.y;
      const gy = this.world.supportHeight(this.pos.x + cornerV.x, this.pos.z + cornerV.z, wy);
      lift = Math.max(lift, gy - wy);
    }
    if (lift > 0) this.mesh.position.y += lift;
  }
}

export const VEHICLE_SPOTS: [number, number, number][] = [
  [6, 14, -0.6], // Crossroads
  [-43, 153, 1.57], // Downtown street
  [150, -84, 0.1], // Academy front path
  [-188, 86, 2.2], // Ironworks yard
  [4, 224, -0.4], // Fuel Stop forecourt
  [172, 146, 1.0], // Ruins clearing
  [-156, -144, 2.8], // Overlook Ridge summit
  [214, 38, -1.2], // East Villas lane
];
