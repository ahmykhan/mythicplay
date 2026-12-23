import * as THREE from "three";
import type { Effects } from "./effects";
import { ball, box, cyl, createThrowingKnife, gunMaterial, merge } from "./models";
import type { Actor } from "./actor";
import type { Nade, V3 } from "./types";
import { rand } from "./utils";
import type { World } from "./world";

/** module scratch vectors (grenade sim is single-threaded; zero per-frame allocs) */
const _gdir = new THREE.Vector3();
const _spuff = new THREE.Vector3();
const MAX_SMOKE_CLOUDS = 10;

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
  private podHook: ((kind: Nade, pos: THREE.Vector3, owner: number) => boolean) | null = null;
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

  /** Interceptor Pod hook: zaps incoming projectiles (checked before trophies). */
  setPodHook(fn: ((kind: Nade, pos: THREE.Vector3, owner: number) => boolean) | null) {
    this.podHook = fn;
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

  update(rawDt: number, time: number) {
    const dt = Math.min(rawDt, 0.05); // frame-spike guard: never tunnel through walls
    const dir = _gdir;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const g = this.list[i];
      // an Interceptor Pod sphere zaps enemy projectiles mid-flight first
      if (g.kind !== "smoke" && this.podHook?.(g.kind, g.pos, g.owner)) {
        this.scene.remove(g.mesh);
        this.list.splice(i, 1);
        continue;
      }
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
        } else if (this.world.raycast(g.pos, dir, step, 0, true) < step - 0.001) {
          if (g.kind === "molotov") impacted = true;
          // slide along the wall: keep whichever axis moves are still free
          const mx = g.vel.x * dt;
          const my = g.vel.y * dt;
          const mz = g.vel.z * dt;
          const free = (dx: number, dy: number, dz: number) => {
            const len = Math.hypot(dx, dy, dz);
            if (len < 1e-6) return true;
            const d = _gdir.set(dx / len, dy / len, dz / len);
            return this.world.raycast(g.pos, d, len, 0, true) >= len - 0.001;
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
          const at = _spuff.copy(g.pos).add(_gdir.set(rand(-1.5, 1.5), rand(0, 1.5), rand(-1.5, 1.5)));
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
        while (this.clouds.length > MAX_SMOKE_CLOUDS) {
          const old = this.clouds.shift()!;
          const k = this.world.smokes.indexOf(old);
          if (k >= 0) this.world.smokes.splice(k, 1);
        }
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
        const at = _spuff.set(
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
      } else if (world.raycast(p, dir, step, 0, true) < step - 0.001) {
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

/* ---------------------------------------------------------- throwing knives
 * Silent lethal: fast 42 m/s launch, 13 m/s² gravity, end-over-end spin.
 * Swept segment collision every tick (no tunnelling through enemies, doors
 * or glass). Glass shatters straight through at 92% velocity via the same
 * host-authoritative glassBreak pattern as grenades. Enemy hits report to
 * the host (knifeHit) and never broadcast a shot event — completely silent.
 * One grazing ricochet at 0.68x speed, otherwise the blade embeds; spent
 * knives drop at the body's feet for silent recovery (cap 12, FIFO).
 */
type KnifeState = "fly" | "fall" | "stuck" | "door" | "drop";

interface Knife {
  owner: number;
  pos: THREE.Vector3;
  prev: THREE.Vector3;
  vel: THREE.Vector3;
  spin: number;
  bounces: number;
  state: KnifeState;
  mesh: THREE.Mesh;
  ring: THREE.Mesh;
  recover: THREE.Vector3;
  doorIdx: number;
  doorState: string;
  phase: number;
}

export interface KnifeHooks {
  /** glass shattered (host-authoritative break, like grenades) */
  onGlass?: (pos: THREE.Vector3) => void;
  /** hard-surface impact: spark/ting feedback (ricochet = true) */
  onHard?: (pos: THREE.Vector3, ricochet: boolean) => void;
  /** flesh impact feedback at the hit point */
  onFlesh?: (pos: THREE.Vector3) => void;
  /** owner-local: report the hit to the host (silent knifeHit request) */
  sendHit?: (victim: number, part: "head" | "chest" | "limb", x: number, y: number, z: number) => void;
}

const _dir = new THREE.Vector3();
const _hit = new THREE.Vector3();
const _nrm = new THREE.Vector3();
const _tmp = new THREE.Vector3();
const _tmp2 = new THREE.Vector3();

export class Knives {
  private list: Knife[] = [];
  private readonly scene: THREE.Scene;
  private readonly world: World;
  private readonly effects: Effects;
  private readonly actors: Actor[];
  private readonly hooks: KnifeHooks;
  private readonly localId: () => number;
  private viewer: THREE.Vector3 | null = null;
  private readonly ringGeo = new THREE.RingGeometry(0.3, 0.38, 24);
  private knifePodHook: ((pos: THREE.Vector3, owner: number) => boolean) | null = null;

  constructor(scene: THREE.Scene, world: World, effects: Effects, actors: Actor[], localId: () => number, hooks: KnifeHooks = {}) {
    this.scene = scene;
    this.world = world;
    this.effects = effects;
    this.actors = actors;
    this.localId = localId;
    this.hooks = hooks;
  }

  /** Interceptor Pod hook for flying knives (host-authoritative charge logic lives in the caller). */
  setPodHook(fn: ((pos: THREE.Vector3, owner: number) => boolean) | null) {
    this.knifePodHook = fn;
  }

  setViewer(pos: THREE.Vector3) {
    this.viewer = pos;
  }

  add(owner: number, p: V3, v: V3) {
    // FIFO pool cap: drop the oldest recoverable knife (or the oldest overall)
    if (this.list.length >= 12) {
      let idx = this.list.findIndex((k) => k.state !== "fly");
      if (idx < 0) idx = 0;
      this.removeAt(idx);
    }
    const mesh = createThrowingKnife();
    mesh.position.set(...p);
    this.scene.add(mesh);
    const ring = new THREE.Mesh(this.ringGeo, new THREE.MeshBasicMaterial({
      color: 0xffc23d, transparent: true, opacity: 0.5, depthWrite: false, side: THREE.DoubleSide,
    }));
    ring.rotation.x = -Math.PI / 2;
    ring.visible = false;
    this.scene.add(ring);
    this.list.push({
      owner,
      pos: new THREE.Vector3(...p),
      prev: new THREE.Vector3(...p),
      vel: new THREE.Vector3(...v),
      spin: Math.random() * Math.PI * 2,
      bounces: 0,
      state: "fly",
      mesh,
      ring,
      recover: new THREE.Vector3(...p),
      doorIdx: -1,
      doorState: "",
      phase: Math.random() * Math.PI * 2,
    });
  }

  clear() {
    for (const k of this.list) {
      this.scene.remove(k.mesh);
      this.scene.remove(k.ring);
    }
    this.list = [];
  }

  /** Silent walk-over recovery: remove the nearest stuck/dropped knife within 1.8 m. */
  tryRecover(x: number, y: number, z: number): boolean {
    for (let i = 0; i < this.list.length; i++) {
      const k = this.list[i];
      if (k.state === "fly" || k.state === "fall") continue;
      const dx = k.recover.x - x, dy = k.recover.y - y, dz = k.recover.z - z;
      if (dx * dx + dy * dy + dz * dz <= 1.8 * 1.8) {
        this.removeAt(i);
        return true;
      }
    }
    return false;
  }

  private removeAt(i: number) {
    const k = this.list[i];
    this.scene.remove(k.mesh);
    this.scene.remove(k.ring);
    this.list.splice(i, 1);
  }

  /** Surface normal at a point, probed axis-by-axis (world.raycast gives no normal). */
  private probeNormal(p: THREE.Vector3, out: THREE.Vector3) {
    out.set(0, 0, 0);
    const t = 0.09;
    if (this.world.raycast(p, _tmp.set(1, 0, 0), t) < t) out.x -= 1;
    if (this.world.raycast(p, _tmp.set(-1, 0, 0), t) < t) out.x += 1;
    if (this.world.raycast(p, _tmp.set(0, 1, 0), t) < t) out.y -= 1;
    if (this.world.raycast(p, _tmp.set(0, -1, 0), t) < t) out.y += 1;
    if (this.world.raycast(p, _tmp.set(0, 0, 1), t) < t) out.z -= 1;
    if (this.world.raycast(p, _tmp.set(0, 0, -1), t) < t) out.z += 1;
    if (out.lengthSq() < 0.01) out.set(0, 1, 0);
    out.normalize();
  }

  /** Swept enemy test: previous -> current segment vs the actor hit spheres. */
  private enemyHit(k: Knife, curr: THREE.Vector3): { victim: Actor; part: "head" | "chest" | "limb"; at: THREE.Vector3 } | null {
    _dir.subVectors(curr, k.prev);
    const len = _dir.length();
    if (len < 1e-6) return null;
    _dir.multiplyScalar(1 / len);
    for (const a of this.actors) {
      if (!a.alive || a.id === k.owner) continue;
      const mx = (k.prev.x + curr.x) / 2 - a.pos.x;
      const mz = (k.prev.z + curr.z) / 2 - a.pos.z;
      if (mx * mx + mz * mz > 6.25) continue;
      const hit = a.intersect(k.prev, _dir, len + 0.18, 0.04);
      if (!hit) continue;
      _hit.copy(k.prev).addScaledVector(_dir, Math.min(hit.t, len));
      return { victim: a, part: hit.head ? "head" : hit.limb ? "limb" : "chest", at: _hit.clone() };
    }
    return null;
  }

  private embed(k: Knife, at: THREE.Vector3, dir: THREE.Vector3) {
    k.state = "stuck";
    k.recover.copy(at);
    k.pos.copy(at).addScaledVector(dir, -0.26);
    k.mesh.position.copy(k.pos);
    _tmp.copy(k.pos).add(dir);
    k.mesh.lookAt(_tmp);
    k.ring.visible = false;
  }

  private toDrop(k: Knife) {
    k.state = "drop";
    const floorY = this.world.getHeight(k.pos.x, k.pos.z);
    k.pos.y = floorY + 0.03;
    k.recover.set(k.pos.x, floorY + 0.25, k.pos.z);
    k.mesh.position.copy(k.pos);
    _tmp.set(k.pos.x + Math.cos(k.phase), k.pos.y, k.pos.z + Math.sin(k.phase));
    k.mesh.lookAt(_tmp);
    k.mesh.rotateZ(Math.PI / 2); // lay the flat of the blade on the ground
    k.ring.position.set(k.pos.x, floorY + 0.04, k.pos.z);
    k.ring.visible = true;
  }

  update(rawDt: number, time: number) {
    const dt = Math.min(rawDt, 0.05);
    const viewer = this.viewer;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const k = this.list[i];
      // glint ring pulse for recoverable knives near the viewer (14 m)
      if (k.state === "stuck" || k.state === "door" || k.state === "drop") {
        const near = viewer !== null && k.recover.distanceToSquared(viewer) < 196;
        if (k.state === "drop") {
          k.ring.visible = near;
          if (near) (k.ring.material as THREE.MeshBasicMaterial).opacity = 0.38 + 0.22 * Math.sin(time * 3.2 + k.phase);
        } else {
          k.ring.visible = near;
          if (near) {
            k.ring.position.set(k.recover.x, this.world.getHeight(k.recover.x, k.recover.z) + 0.04, k.recover.z);
            (k.ring.material as THREE.MeshBasicMaterial).opacity = 0.3 + 0.18 * Math.sin(time * 3.2 + k.phase);
          }
        }
        // a knife embedded in a door drops cleanly when the door swings or breaks
        if (k.state === "door") {
          const d = this.world.doors[k.doorIdx];
          if (!d || d.state !== k.doorState) {
            k.state = "fall";
            k.vel.set(0, -0.5, 0);
          } else {
            continue;
          }
        } else {
          continue;
        }
      }
      if (k.state === "fall") {
        k.vel.y -= 13 * dt;
        k.pos.addScaledVector(k.vel, dt);
        k.spin += dt * 6;
        k.mesh.position.copy(k.pos);
        _tmp.copy(k.pos).add(k.vel);
        if (_tmp.distanceToSquared(k.pos) > 1e-6) k.mesh.lookAt(_tmp);
        k.mesh.rotateX(k.spin);
        if (k.pos.y <= this.world.getHeight(k.pos.x, k.pos.z) + 0.04) this.toDrop(k);
        continue;
      }
      if (k.state !== "fly") continue;

      // an Interceptor Pod zaps blades mid-flight before they can connect
      if (this.knifePodHook?.(k.pos, k.owner)) {
        this.removeAt(i);
        continue;
      }
      k.prev.copy(k.pos);
      k.vel.y -= 13 * dt;
      const speed = k.vel.length();
      if (speed < 0.01) { this.toDrop(k); continue; }
      _dir.copy(k.vel).multiplyScalar(1 / speed);
      k.spin += dt * (7 + speed * 0.16);
      const step = speed * dt;
      _tmp2.copy(k.pos).addScaledVector(k.vel, dt); // swept end point (tip leads via reach below)

      // ── glass: shatter straight through, keep 92% velocity ──
      const gh = this.world.raycastGlass(k.pos, _dir, step + 0.32);
      if (gh) {
        k.pos.addScaledVector(_dir, gh.t + 0.02);
        k.vel.multiplyScalar(0.92);
        const idx = this.world.glass.indexOf(gh.pane);
        if (idx >= 0 && this.world.hitGlassPane(idx, { heavy: true }) === "broken") {
          const hp = k.pos.clone().addScaledVector(_dir, -0.05);
          this.effects.shardBurst(hp, _dir);
          this.effects.dropGlitter(hp, gh.pane.y - gh.pane.h / 2);
          this.hooks.onGlass?.(hp);
        }
        k.prev.copy(k.pos);
        k.mesh.position.copy(k.pos);
        _tmp.copy(k.pos).add(k.vel);
        k.mesh.lookAt(_tmp);
        k.mesh.rotateX(k.spin);
        continue;
      }

      // ── enemies: swept segment test prev -> curr (never tunnels) ──
      const hitE = this.enemyHit(k, _tmp2);
      if (hitE) {
        k.pos.copy(hitE.at);
        this.effects.burst(hitE.at, 0x9e1b1b, 10, 2.2, 0.09);
        this.hooks.onFlesh?.(hitE.at);
        if (k.owner === this.localId()) {
          this.hooks.sendHit?.(hitE.victim.id, hitE.part, hitE.at.x, hitE.at.y, hitE.at.z);
        }
        // spent knife drops cleanly at the body's feet for recovery
        k.state = "fall";
        k.vel.set(hitE.victim.pos.x - k.pos.x, 0, hitE.victim.pos.z - k.pos.z).multiplyScalar(0.4);
        k.vel.y = -0.5;
        k.ring.visible = false;
        continue;
      }

      // ── hard surfaces: ricochet once on a graze, otherwise embed ──
      const reach = step + 0.3;
      const dist = this.world.raycast(k.pos, _dir, reach, 0, true); // knives slip through chain-link
      if (dist < reach - 0.001) {
        _hit.copy(k.pos).addScaledVector(_dir, dist);
        // closed/ajar door? the blade embeds in the leaf instead of the wall
        let doorIdx = -1;
        for (let di = 0; di < this.world.doors.length; di++) {
          const d = this.world.doors[di];
          if (d.state !== "closed" && d.state !== "ajar") continue;
          const dx = _hit.x - d.x, dz = _hit.z - d.z;
          if (dx * dx + dz * dz > 1.21) continue;
          const base = this.world.getHeight(d.x, d.z);
          if (_hit.y > base - 0.2 && _hit.y < base + 2.35) { doorIdx = di; break; }
        }
        this.probeNormal(_hit, _nrm);
        const facing = _dir.dot(_nrm);
        this.effects.burst(_hit, 0xffc46b, 8, 2.6, 0.07);
        if (doorIdx >= 0) {
          this.embed(k, _hit, _dir);
          k.state = "door";
          k.doorIdx = doorIdx;
          k.doorState = this.world.doors[doorIdx].state;
          this.hooks.onHard?.(_hit, false);
        } else if (facing > -0.45 && k.bounces === 0) {
          // grazing bank shot: reflect, keep 68% speed, sparks + metallic ting
          k.bounces = 1;
          k.vel.addScaledVector(_nrm, -2 * k.vel.dot(_nrm)).multiplyScalar(0.68);
          k.pos.copy(_hit).addScaledVector(_nrm, 0.07);
          k.prev.copy(k.pos);
          this.hooks.onHard?.(_hit, true);
        } else {
          this.embed(k, _hit, _dir);
          this.hooks.onHard?.(_hit, false);
        }
        continue;
      }

      // floor contact while descending onto it
      const floorY = this.world.getHeight(_tmp2.x, _tmp2.z) + 0.03;
      if (_tmp2.y <= floorY && k.vel.y < 0) {
        _hit.set(_tmp2.x, floorY, _tmp2.z);
        this.probeNormal(_tmp2, _nrm);
        if (_dir.dot(_nrm) > -0.45 && k.bounces === 0) {
          k.bounces = 1;
          k.vel.addScaledVector(_nrm, -2 * k.vel.dot(_nrm)).multiplyScalar(0.68);
          if (k.vel.y < 1.2) k.vel.y = 1.2;
          k.pos.copy(_hit).addScaledVector(_nrm, 0.05);
          k.prev.copy(k.pos);
          this.effects.burst(_hit, 0xffc46b, 6, 2, 0.06);
          this.hooks.onHard?.(_hit, true);
          continue;
        }
        this.embed(k, _hit, _dir);
        this.hooks.onHard?.(_hit, false);
        continue;
      }

      k.pos.copy(_tmp2);
      k.mesh.position.copy(k.pos);
      _tmp.copy(k.pos).add(k.vel);
      k.mesh.lookAt(_tmp);
      k.mesh.rotateX(k.spin);
    }
  }
}
