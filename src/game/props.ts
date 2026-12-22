import * as THREE from "three";
import type { Effects } from "./effects";
import { ball, box, cyl, gunMaterial, merge } from "./models";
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
  private readonly molotovGeo = merge([
    cyl(0.05, 0.056, 0.24, 0x9a5a1e, [0, 0, 0]),
    cyl(0.02, 0.032, 0.1, 0x9a5a1e, [0, 0.16, 0]),
    box(0.03, 0.09, 0.03, 0xd8cdb4, [0.012, 0.23, 0], [0, 0, 0.3]),
  ]);
  private readonly flashGeo = merge([
    cyl(0.045, 0.045, 0.18, 0xb9bfc4, [0, 0, 0]),
    cyl(0.049, 0.049, 0.035, 0xd42b2b, [0, 0.05, 0]),
  ]);
  private readonly scene: THREE.Scene;
  private readonly world: World;
  private readonly effects: Effects;
  private readonly onBoom: (kind: Nade, pos: THREE.Vector3, owner: number) => void;
  /** Trophy Systems get first claim on an explosive in flight (engine hook) */
  private trophyHook: ((kind: Nade, pos: THREE.Vector3, owner: number) => boolean) | null = null;
  private readonly onGlass?: (pos: THREE.Vector3) => void;

  constructor(scene: THREE.Scene, world: World, effects: Effects, onBoom: (kind: Nade, pos: THREE.Vector3, owner: number) => void, onGlass?: (pos: THREE.Vector3) => void) {
    this.scene = scene;
    this.world = world;
    this.effects = effects;
    this.onBoom = onBoom;
    this.onGlass = onGlass;
  }

  setTrophyHook(fn: ((kind: Nade, pos: THREE.Vector3, owner: number) => boolean) | null) {
    this.trophyHook = fn;
  }

  add(owner: number, kind: Nade, p: V3, v: V3) {
    const geo = kind === "molotov" ? this.molotovGeo : kind === "flash" ? this.flashGeo : this.geo;
    const mesh = new THREE.Mesh(geo, gunMaterial);
    mesh.position.set(...p);
    this.scene.add(mesh);
    const fuse = kind === "frag" ? 3 : kind === "smoke" ? 2 : 1.4; // molotov/flash: impact/airburst, fuse is only a safety
    this.list.push({ kind, owner, pos: new THREE.Vector3(...p), vel: new THREE.Vector3(...v), fuse, mesh });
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
      // a Trophy System sphere eats explosive throwables mid-flight
      if (g.kind !== "smoke" && this.trophyHook?.(g.kind, g.pos, g.owner)) {
        this.scene.remove(g.mesh);
        this.list.splice(i, 1);
        continue;
      }
      g.fuse -= dt;
      g.vel.y -= 16 * dt;
      let impacted = false; // molotov bottles shatter on first contact (ground/wall/glass)
      const step = g.vel.length() * dt;
      if (step > 0.001) {
        dir.copy(g.vel).normalize();
        const gh = this.world.raycastGlass(g.pos, dir, step);
        if (gh) {
          if (g.kind === "molotov") impacted = true;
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
          if (g.kind === "molotov") impacted = true;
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
      if (g.kind === "molotov" && g.pos.y <= floor && g.vel.y <= 0) impacted = true;
      if (impacted) g.fuse = Math.min(g.fuse, 0);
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
      } else if (g.kind === "molotov") {
        this.effects.burst(g.pos, 0xff8a2a, 30, 5, 0.15);
        this.effects.burst(g.pos, 0xffd23a, 16, 3.5, 0.18);
        this.effects.muzzle(g.pos, 2.2, true);
      } else if (g.kind === "flash") {
        this.effects.muzzle(g.pos, 3.2, true);
        this.effects.burst(g.pos, 0xffffff, 14, 4, 0.1);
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



/** Segments in the throw-aim preview arc (landing-arc polyline). */
export const ARC_SEGMENTS = 28;

/**
 * Simulates a throwable flight with the exact Grenades physics (gravity,
 * world collision, breakable glass at 85% velocity) without mutating the
 * world, sampling up to ARC_SEGMENTS+1 points for the aim preview. Returns
 * the number of points written into `points`.
 */
export function simulateArc(world: World, from: V3, vel: V3, points: THREE.Vector3[]): number {
  const p = new THREE.Vector3(...from);
  const v = new THREE.Vector3(...vel);
  const dir = new THREE.Vector3();
  points.length = 0;
  points.push(p.clone());
  const dt = 1 / 60;
  for (let i = 0; i < 180 && points.length < ARC_SEGMENTS + 1; i++) {
    v.y -= 16 * dt;
    const step = v.length() * dt;
    if (step > 0.001) {
      dir.copy(v).normalize();
      const gh = world.raycastGlass(p, dir, step);
      if (gh) {
        p.addScaledVector(dir, gh.t + 0.03);
        v.multiplyScalar(0.85);
      } else if (world.raycast(p, dir, step) < step - 0.001) {
        points.push(p.clone());
        break;
      } else {
        p.addScaledVector(v, dt);
      }
    }
    const floor = world.getHeight(p.x, p.z) + 0.11;
    if (p.y < floor) {
      p.y = floor;
      points.push(p.clone());
      break;
    }
    if (i % 6 === 5) points.push(p.clone());
  }
  return points.length;
}
