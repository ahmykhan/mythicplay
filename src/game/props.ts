import * as THREE from "three";
import { isSharedGeometry } from "./geometryCache";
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

export interface GrenadeHooks {
  /** hard surface bounce (clink feedback) */
  onBounce?: (pos: THREE.Vector3, hard: boolean) => void;
  /** sticky-charge countdown chirp (urgent 0..1 as the fuse burns down) */
  onBeep?: (pos: THREE.Vector3, owner: number, urgent: number) => void;
  /** charge stuck to a surface/vehicle/enemy (drill burrow, clicks) */
  onStick?: (kind: Nade, pos: THREE.Vector3, owner: number) => void;
  /** direct body impact (15 dmg bonk, host-applied) */
  onBonk?: (victim: number, pos: THREE.Vector3, owner: number) => void;
  /** spring mine trigger click */
  onTrigger?: (pos: THREE.Vector3, owner: number) => void;
  /** C4 remote-detonation warning chirp (0.35 s before blast) */
  onC4Warn?: (pos: THREE.Vector3, owner: number) => void;
}

interface Grenade {
  gid: number;
  kind: Nade;
  owner: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  fuse: number;
  mesh: THREE.Mesh;
  bounced: boolean;
  stuck: boolean;
  nx: number; ny: number; nz: number;
  follow: number;   // actor id this charge rides (-1 none)
  followVeh: number; // vehicle index this charge rides (-1 none)
  offX: number; offY: number; offZ: number;
  beepT: number;
  plantT: number;   // mine: -1 flying, >=0 planted/arming countdown, -2 launching
  sparkT: number;   // thermite/drill spark drip timer
  detT: number;     // c4 detonation countdown (-1 idle)
}

/** Explosive kinds a Trophy / Interceptor Pod may eat mid-flight. */
const EXPLOSIVE_KINDS = new Set<Nade>(["frag", "sticky", "thermite", "drill", "c4", "mine", "molotov", "stun", "flash"]);
/** Kinds that stick rigidly on first solid contact. */
const STICK_KINDS = new Set<Nade>(["sticky", "thermite", "drill", "c4"]);

function fuseFor(kind: Nade): number {
  switch (kind) {
    case "frag": return 3;
    case "sticky": return 3.2;   // after sticking, the 1.8 s countdown takes over
    case "thermite": return 4;   // safety only; the burn starts on stick
    case "drill": return 5;      // safety only; burrow starts on stick
    case "c4": return 999;       // remote only
    case "mine": return 30;
    case "smoke": return 2;
    case "flash": return 2.5;    // first bounce -> 1.1 s
    case "stun": return 2.5;     // first bounce -> 0.9 s
    case "pulse": return 2.5;    // first bounce -> pop
    case "gas": return 2.5;      // impact -> pop
    default: return 1.4;         // molotov impact/airburst safety
  }
}

/** Thrown grenades. Every client simulates the same arc; only the host applies damage. */
export class Grenades {
  private list: Grenade[] = [];
  private clouds: { kind: "smoke" | "gas"; x: number; y: number; z: number; r: number; until: number; next: number; born: number; driftX: number; driftZ: number }[] = [];
  private rings: { mesh: THREE.Mesh; t: number }[] = [];
  private nextGid = 1;
  private readonly geo = merge([ball(0.11, 0x35442a, [0, 0, 0]), cyl(0.045, 0.05, 0.05, 0x2c2f33, [0, 0.12, 0]), box(0.02, 0.07, 0.045, 0x8a8f96, [0.05, 0.08, 0])]);
  private readonly smokeGeo = merge([ball(0.11, 0x8d949c, [0, 0, 0]), cyl(0.045, 0.05, 0.05, 0x3a3f45, [0, 0.12, 0])]);
  private readonly molotovGeo = merge([
    cyl(0.05, 0.056, 0.24, 0x9a5a1e, [0, 0, 0]),
    cyl(0.02, 0.032, 0.1, 0x9a5a1e, [0, 0.16, 0]),
    box(0.03, 0.09, 0.03, 0xd8cdb4, [0.012, 0.23, 0], [0, 0, 0.3]),
  ]);
  private readonly flashGeo = merge([
    cyl(0.045, 0.045, 0.18, 0xb9bfc4, [0, 0, 0]),
    cyl(0.049, 0.049, 0.035, 0xd42b2b, [0, 0.05, 0]),
  ]);
  private readonly stunGeo = merge([
    cyl(0.045, 0.045, 0.18, 0x5a6b7a, [0, 0, 0]),
    cyl(0.05, 0.05, 0.035, 0xe8b13a, [0, 0.05, 0]),
  ]);
  private readonly pulseGeo = merge([
    ball(0.085, 0x2b7a8a, [0, 0, 0]),
    cyl(0.03, 0.035, 0.05, 0xffb13a, [0, 0.09, 0]),
  ]);
  private readonly gasGeo = merge([
    cyl(0.05, 0.055, 0.2, 0x6b6f35, [0, 0, 0]),
    cyl(0.03, 0.03, 0.04, 0x3a3f45, [0, 0.12, 0]),
  ]);
  private readonly stickyGeo = merge([
    box(0.16, 0.045, 0.1, 0x33383e, [0, 0, 0]),
    box(0.045, 0.02, 0.045, 0xff2d1e, [0.04, 0.032, 0]),
    box(0.1, 0.012, 0.06, 0x8a8f96, [-0.02, 0.028, 0]),
  ]);
  private readonly thermiteGeo = merge([
    cyl(0.016, 0.02, 0.3, 0x4a3b2a, [0, 0, 0]),
    cyl(0.024, 0.016, 0.07, 0xff7b26, [0, 0.17, 0]),
    box(0.05, 0.06, 0.05, 0x2c2f33, [0, -0.16, 0]),
  ]);
  private readonly drillGeo = merge([
    box(0.15, 0.11, 0.13, 0x6e5a1e, [0, 0, 0]),
    cyl(0.012, 0.03, 0.09, 0x9aa2ac, [0, 0, -0.1], [Math.PI / 2, 0, 0]),
    box(0.1, 0.04, 0.08, 0x2c2f33, [0, 0.075, 0]),
  ]);
  private readonly c4Geo = merge([
    box(0.2, 0.055, 0.14, 0x2e2a24, [0, 0, 0]),
    box(0.06, 0.02, 0.06, 0xff2d1e, [0.05, 0.038, 0]),
    cyl(0.004, 0.004, 0.16, 0xb9bfc4, [-0.06, 0.09, 0], [0, 0, 0.4]),
  ]);
  private readonly mineGeo = merge([
    cyl(0.16, 0.17, 0.04, 0x3d4148, [0, 0.02, 0], undefined, 14),
    ball(0.09, 0x2c2f36, [0, 0.045, 0]),
    box(0.03, 0.015, 0.03, 0xffb13a, [0.1, 0.045, 0]),
  ]);
  private readonly scene: THREE.Scene;
  private readonly world: World;
  private readonly effects: Effects;
  private readonly onBoom: (kind: Nade, pos: THREE.Vector3, owner: number, stuckId?: number) => void;
  /** Trophy Systems get first claim on an explosive in flight (engine hook) */
  private trophyHook: ((kind: Nade, pos: THREE.Vector3, owner: number) => boolean) | null = null;
  private podHook: ((kind: Nade, pos: THREE.Vector3, owner: number) => boolean) | null = null;
  private readonly onGlass?: (pos: THREE.Vector3) => void;
  private hooks: GrenadeHooks = {};
  private actorsFn: (() => Actor[]) | null = null;
  private vehiclesFn: (() => { pos: THREE.Vector3; exploded: boolean }[]) | null = null;
  private readonly burns: THREE.Vector3[] = [];

  constructor(scene: THREE.Scene, world: World, effects: Effects, onBoom: (kind: Nade, pos: THREE.Vector3, owner: number, stuckId?: number) => void, onGlass?: (pos: THREE.Vector3) => void, hooks: GrenadeHooks = {}) {
    this.scene = scene;
    this.world = world;
    this.effects = effects;
    this.onBoom = onBoom;
    this.onGlass = onGlass;
    this.hooks = hooks;
  }

  setHooks(hooks: GrenadeHooks) {
    this.hooks = hooks;
  }

  /** Live providers for body/vehicle contact + mine triggers (engine-owned arrays). */
  bindProviders(actors: () => Actor[], vehicles: () => { pos: THREE.Vector3; exploded: boolean }[]) {
    this.actorsFn = actors;
    this.vehiclesFn = vehicles;
  }

  private geoFor(kind: Nade) {
    switch (kind) {
      case "molotov": return this.molotovGeo;
      case "flash": return this.flashGeo;
      case "stun": return this.stunGeo;
      case "pulse": return this.pulseGeo;
      case "gas": return this.gasGeo;
      case "smoke": return this.smokeGeo;
      case "sticky": return this.stickyGeo;
      case "thermite": return this.thermiteGeo;
      case "drill": return this.drillGeo;
      case "c4": return this.c4Geo;
      case "mine": return this.mineGeo;
      default: return this.geo;
    }
  }

  add(owner: number, kind: Nade, p: V3, v: V3, fuseOverride?: number, gid?: number): number {
    // placement caps: at most 2 Remote C4 / Spring Mines live per owner
    if ((kind === "c4" || kind === "mine") && this.countLive(owner, kind) >= 2) return -1;
    const mesh = new THREE.Mesh(this.geoFor(kind), gunMaterial);
    mesh.position.set(...p);
    this.scene.add(mesh);
    const id = gid ?? this.nextGid++;
    if (id >= this.nextGid) this.nextGid = id + 1;
    this.list.push({
      gid: id, kind, owner, pos: new THREE.Vector3(...p), vel: new THREE.Vector3(...v),
      fuse: fuseOverride !== undefined ? fuseOverride : fuseFor(kind),
      mesh, bounced: false, stuck: false, nx: 0, ny: 1, nz: 0,
      follow: -1, followVeh: -1, offX: 0, offY: 0, offZ: 0,
      beepT: 0, plantT: kind === "mine" ? -1 : -99, sparkT: 0, detT: -1,
    });
    return id;
  }

  /** Owner-scoped gid for a locally-originated throw (unique across clients). */
  allocGid(owner = 0): number {
    return owner * 1000003 + (this.nextGid++ % 99991);
  }

  clear() {
    this.list.forEach((g) => this.scene.remove(g.mesh));
    this.list = [];
    this.clouds = [];
    this.rings.forEach((r) => this.scene.remove(r.mesh));
    this.rings = [];
    this.world.smokes.length = 0;
  }

  setTrophyHook(fn: ((kind: Nade, pos: THREE.Vector3, owner: number) => boolean) | null) {
    this.trophyHook = fn;
  }

  /** Interceptor Pod hook: zaps incoming projectiles (checked before trophies). */
  setPodHook(fn: ((kind: Nade, pos: THREE.Vector3, owner: number) => boolean) | null) {
    this.podHook = fn;
  }

  /** Live charges owned by an actor (C4/mine placement caps). */
  countLive(owner: number, kind: Nade): number {
    let n = 0;
    for (const g of this.list) if (g.owner === owner && g.kind === kind) n++;
    return n;
  }

  hasPlacedC4(owner: number): boolean {
    return this.list.some((g) => g.owner === owner && g.kind === "c4" && g.stuck && g.detT < 0);
  }

  /** Positions of actively burning thermite (engine audio beds). */
  activeBurns(): THREE.Vector3[] {
    this.burns.length = 0;
    for (const g of this.list) if (g.kind === "thermite" && g.stuck) this.burns.push(g.pos);
    return this.burns;
  }

  /** Remote-detonate every placed C4 of the owner (0.35 s warning chirp first). */
  detonateC4(owner: number) {
    for (const g of this.list) {
      if (g.owner === owner && g.kind === "c4" && g.stuck && g.detT < 0) {
        g.detT = 0.35;
        this.hooks.onC4Warn?.(g.pos, owner);
      }
    }
  }

  /** Live frag snapshots (host throw-back validation). */
  liveFrags(): { gid: number; x: number; z: number; owner: number; fuse: number }[] {
    return this.list.filter((g) => g.kind === "frag").map((g) => ({ gid: g.gid, x: g.pos.x, z: g.pos.z, owner: g.owner, fuse: g.fuse }));
  }

  /** Nearest live frag within 2.4 m that is not already mine (throw-back). */
  findThrowback(pos: THREE.Vector3, selfId: number): number {
    let best = -1;
    let bestD = 2.4;
    for (const g of this.list) {
      if (g.kind !== "frag" || g.owner === selfId || g.fuse <= 0.2) continue;
      const dx = g.pos.x - pos.x, dy = g.pos.y - (pos.y + 1.0), dz = g.pos.z - pos.z;
      const d = Math.hypot(dx, dy, dz);
      if (d < bestD) { bestD = d; best = g.gid; }
    }
    return best;
  }

  /** Apply a (host-validated) throw-back: fresh ownership + minimum fuse. */
  applyThrowback(gid: number, owner: number, v: V3, fuse: number) {
    const g = this.list.find((x) => x.gid === gid);
    if (!g) return;
    g.owner = owner;
    g.vel.set(v[0], v[1], v[2]);
    g.fuse = Math.max(fuse, 0.4);
    g.bounced = false;
    g.stuck = false;
    g.follow = -1;
    g.followVeh = -1;
  }

  /** Directional threat readouts for the HUD (enemy explosives near the viewer). */
  threatsFor(pos: THREE.Vector3, yaw: number, selfId: number): { ang: number; lethal: boolean }[] {
    const out: { ang: number; lethal: boolean }[] = [];
    const actors = this.actorsFn?.() ?? [];
    const self = actors[selfId];
    for (const g of this.list) {
      if (g.kind !== "frag" && g.kind !== "sticky" && g.kind !== "c4" && g.kind !== "drill" && g.kind !== "mine") continue;
      const owner = actors[g.owner];
      if (owner && self && owner.teamId === self.teamId) continue;
      if (!owner && g.owner === selfId) continue;
      const dx = g.pos.x - pos.x, dz = g.pos.z - pos.z;
      const dist = Math.hypot(dx, dz, (g.pos.y - pos.y) * 0.7);
      const lethalR = g.kind === "c4" ? 5.5 : g.kind === "sticky" ? 5 : 4.5;
      if (dist > lethalR + 4.5) continue;
      out.push({ ang: wrapAngleLocal(Math.atan2(dx, dz) - yaw), lethal: dist <= lethalR });
    }
    out.sort((a, b) => Number(b.lethal) - Number(a.lethal));
    return out.slice(0, 3);
  }

  private removeAt(i: number) {
    this.scene.remove(this.list[i].mesh);
    this.list.splice(i, 1);
  }

  private spawnRing(pos: THREE.Vector3) {
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(1, 18, 12),
      new THREE.MeshBasicMaterial({ color: 0x35e0ff, wireframe: true, transparent: true, opacity: 0.75, depthWrite: false }),
    );
    mesh.position.copy(pos);
    this.scene.add(mesh);
    this.rings.push({ mesh, t: 0 });
  }

  private boomAt(i: number) {
    const g = this.list[i];
    const stuckId = g.follow >= 0 ? g.follow : undefined;
    switch (g.kind) {
      case "frag":
      case "sticky":
      case "c4":
      case "mine":
        this.effects.burst(g.pos, 0x3a3128, 40, 9, 0.16);
        this.effects.burst(g.pos, 0xffa53a, 22, 7, 0.12);
        this.effects.muzzle(g.pos, 5, true);
        for (let k = 0; k < 8; k++) {
          const at = _spuff.copy(g.pos).add(_gdir.set(rand(-1.5, 1.5), rand(0, 1.5), rand(-1.5, 1.5)));
          this.effects.puff(at, 0x5a5248, 1.6, rand(0.8, 1.6), 1.2, 0.7, 2);
        }
        break;
      case "drill":
        // the ejected frag carries the blast; the entry hole just bursts dust
        this.effects.burst(g.pos, 0x9a8a72, 16, 4, 0.12);
        this.effects.muzzle(g.pos, 1.6, true);
        break;
      case "thermite":
        this.effects.burst(g.pos, 0xffc23d, 14, 4, 0.1);
        break;
      case "molotov":
        this.effects.burst(g.pos, 0xff8a2a, 30, 5, 0.15);
        this.effects.burst(g.pos, 0xffd23a, 16, 3.5, 0.18);
        this.effects.muzzle(g.pos, 2.2, true);
        break;
      case "flash":
        this.effects.muzzle(g.pos, 3.2, true);
        this.effects.burst(g.pos, 0xffffff, 14, 4, 0.1);
        break;
      case "stun":
        this.effects.muzzle(g.pos, 2.4, true);
        this.effects.burst(g.pos, 0xffd23a, 18, 5, 0.1);
        break;
      case "pulse":
        this.spawnRing(g.pos);
        this.effects.burst(g.pos, 0x35e0ff, 20, 6, 0.1);
        break;
      case "gas": {
        const cloud = { kind: "gas" as const, x: g.pos.x, y: g.pos.y + 1.0, z: g.pos.z, r: 6.5, until: 0, next: 0, born: 0, driftX: rand(-0.15, 0.15), driftZ: rand(-0.15, 0.15) };
        this.pendingClouds.push(cloud);
        break;
      }
      case "smoke": {
        const cloud = { kind: "smoke" as const, x: g.pos.x, y: g.pos.y + 1.2, z: g.pos.z, r: 3.6, until: 0, next: 0, born: 0, driftX: 0.35 + rand(-0.25, 0.25), driftZ: rand(-0.25, 0.25) };
        this.pendingClouds.push(cloud);
        break;
      }
      default:
        break;
    }
    const kind = g.kind;
    const pos = g.pos;
    const owner = g.owner;
    this.removeAt(i);
    this.onBoom(kind, pos, owner, stuckId);
  }

  private pendingClouds: { kind: "smoke" | "gas"; x: number; y: number; z: number; r: number; until: number; next: number; born: number; driftX: number; driftZ: number }[] = [];

  /** Solid probe: is this point inside world geometry? */
  private solidAt(p: THREE.Vector3): boolean {
    const t = 0.14;
    return this.world.raycast(p, _gdir.set(1, 0, 0), t) < t || this.world.raycast(p, _gdir.set(-1, 0, 0), t) < t ||
      this.world.raycast(p, _gdir.set(0, 1, 0), t) < t || this.world.raycast(p, _gdir.set(0, -1, 0), t) < t ||
      this.world.raycast(p, _gdir.set(0, 0, 1), t) < t || this.world.raycast(p, _gdir.set(0, 0, -1), t) < t;
  }

  /** Breach drill payoff: punch through along -normal (<=2.2 m) and eject a live frag. */
  private drillEject(g: Grenade) {
    const ix = -g.nx, iy = -g.ny, iz = -g.nz;
    let ex = g.pos.x + ix * 1.8, ey = g.pos.y + iy * 1.8, ez = g.pos.z + iz * 1.8;
    _spuff.set(ix, iy, iz);
    for (let d = 0.3; d <= 2.2; d += 0.15) {
      const px = g.pos.x + ix * d, py = g.pos.y + iy * d, pz = g.pos.z + iz * d;
      _gdir.set(px, py, pz);
      if (!this.solidAt(_gdir)) { ex = px + ix * 0.2; ey = py + iy * 0.2; ez = pz + iz * 0.2; break; }
    }
    const floorY = this.world.getHeight(ex, ez) + 0.35;
    if (ey < floorY) ey = floorY;
    const mesh = new THREE.Mesh(this.geoFor("frag"), gunMaterial);
    mesh.position.set(ex, ey, ez);
    this.scene.add(mesh);
    this.list.push({
      gid: this.nextGid++, kind: "frag", owner: g.owner,
      pos: new THREE.Vector3(ex, ey, ez),
      vel: new THREE.Vector3(ix * 2.2, Math.max(1.2, iy * 2 + 1.4), iz * 2.2),
      fuse: 0.8, mesh, bounced: false, stuck: false, nx: 0, ny: 1, nz: 0,
      follow: -1, followVeh: -1, offX: 0, offY: 0, offZ: 0, beepT: 0, plantT: -99, sparkT: 0, detT: -1,
    });
    this.effects.burst(_gdir.set(ex, ey, ez), 0xffa53a, 12, 4, 0.12);
  }

  private stick(g: Grenade, nx: number, ny: number, nz: number, follow: number, followVeh: number) {
    g.stuck = true;
    g.vel.set(0, 0, 0);
    g.nx = nx; g.ny = ny; g.nz = nz;
    g.follow = follow;
    g.followVeh = followVeh;
    g.mesh.lookAt(_gdir.set(g.pos.x + nx, g.pos.y + ny, g.pos.z + nz));
    if (g.kind === "sticky") g.fuse = 1.8;
    if (g.kind === "drill") g.fuse = 1.4;
    if (g.kind === "thermite") g.fuse = 5.5;
    this.hooks.onStick?.(g.kind, g.pos, g.owner);
    if (g.kind === "thermite") this.onBoom("thermite", g.pos, g.owner);
    this.effects.burst(g.pos, 0xffc23d, 6, 2.5, 0.06);
  }

  /** Enemy/vehicle body contact test for a flying charge (bonk + sticky kinds). */
  private bodyContact(g: Grenade, prev: THREE.Vector3): { actorId: number; veh: number } | null {
    const actors = this.actorsFn?.() ?? [];
    for (const a of actors) {
      if (!a.alive || a.id === g.owner) continue;
      const cx = a.pos.x, cy = a.pos.y + 1.0, cz = a.pos.z;
      const dx = g.pos.x - prev.x, dy = g.pos.y - prev.y, dz = g.pos.z - prev.z;
      const len2 = dx * dx + dy * dy + dz * dz;
      let t = 0;
      if (len2 > 1e-8) t = clamp01(((cx - prev.x) * dx + (cy - prev.y) * dy + (cz - prev.z) * dz) / len2);
      const px = prev.x + dx * t - cx, py = prev.y + dy * t - cy, pz = prev.z + dz * t - cz;
      if (px * px + py * py + pz * pz < 0.42) return { actorId: a.id, veh: -1 };
    }
    const vehicles = this.vehiclesFn?.() ?? [];
    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i];
      if (v.exploded) continue;
      const dx = g.pos.x - v.pos.x, dz = g.pos.z - v.pos.z;
      if (Math.abs(dx) < 2.3 && Math.abs(dz) < 2.3 && Math.abs(g.pos.y - (v.pos.y + 0.8)) < 1.7) return { actorId: -1, veh: i };
    }
    return null;
  }

  update(rawDt: number, time: number) {
    const dt = Math.min(rawDt, 0.05); // frame-spike guard: never tunnel through walls
    // land pending smoke/gas clouds with their real birth time
    for (const c of this.pendingClouds) {
      c.until = time + (c.kind === "gas" ? 7.5 : 14);
      c.born = time;
      this.clouds.push(c);
      if (c.kind === "smoke") {
        this.world.smokes.push(c);
        while (this.clouds.filter((x) => x.kind === "smoke").length > MAX_SMOKE_CLOUDS) {
          const old = this.clouds.find((x) => x.kind === "smoke")!;
          const k = this.world.smokes.indexOf(old);
          if (k >= 0) this.world.smokes.splice(k, 1);
          this.clouds.splice(this.clouds.indexOf(old), 1);
        }
      } else {
        while (this.clouds.filter((x) => x.kind === "gas").length > 4) {
          const old = this.clouds.find((x) => x.kind === "gas")!;
          this.clouds.splice(this.clouds.indexOf(old), 1);
        }
      }
    }
    this.pendingClouds.length = 0;

    const dir = _gdir;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const g = this.list[i];
      const explosive = EXPLOSIVE_KINDS.has(g.kind);

      // --- stuck charges tick down in place ---
      if (g.stuck) {
        if (g.follow >= 0) {
          const a = (this.actorsFn?.() ?? [])[g.follow];
          if (a) g.pos.set(a.pos.x + g.offX, a.pos.y + g.offY, a.pos.z + g.offZ);
        } else if (g.followVeh >= 0) {
          const v = (this.vehiclesFn?.() ?? [])[g.followVeh];
          if (v) g.pos.set(v.pos.x + g.offX, v.pos.y + g.offY, v.pos.z + g.offZ);
        }
        g.mesh.position.copy(g.pos);
        if (g.kind === "sticky") {
          g.beepT -= dt;
          if (g.beepT <= 0 && g.fuse > 0.02) {
            g.beepT = 0.1 + 0.45 * (g.fuse / 1.8);
            this.hooks.onBeep?.(g.pos, g.owner, 1 - g.fuse / 1.8);
            this.effects.burst(g.pos, 0xff2d1e, 2, 0.7, 0.05);
          }
        } else if (g.kind === "thermite") {
          g.sparkT -= dt;
          if (g.sparkT <= 0) {
            g.sparkT = 0.09;
            this.effects.burst(g.pos, 0xfff2c8, 7, 3.2, 0.07);
            this.effects.burst(g.pos, 0xff7b26, 4, 2.2, 0.09);
          }
        } else if (g.kind === "drill") {
          g.sparkT -= dt;
          if (g.sparkT <= 0) {
            g.sparkT = 0.12;
            this.effects.burst(g.pos, 0xffd23a, 5, 2.6, 0.06);
          }
        }
        if (g.kind === "c4" && g.detT >= 0) {
          g.detT -= dt;
          if (g.detT <= 0) { this.boomAt(i); continue; }
        }
        if (g.kind !== "c4") {
          g.fuse -= dt;
          if (g.fuse <= 0) {
            if (g.kind === "drill") {
              this.drillEject(g);
              this.boomAt(i); // entry burst only; the ejected frag carries the blast
            } else if (g.kind === "thermite") {
              this.removeAt(i); // burn complete (zone damage already ticking host-side)
              this.effects.puff(g.pos, 0x5a5248, 1.2, 1.4, 0.8, 0.6, 2);
            } else {
              this.boomAt(i);
            }
            continue;
          }
        }
        continue;
      }

      // --- planted spring mine (arming, then trigger scan; launch phase) ---
      if (g.kind === "mine" && g.plantT === -2) {
        // spring-launch: 1.1 m up over 0.45 s, then blast
        g.fuse -= dt;
        g.pos.y += (1.1 / 0.45) * dt;
        g.mesh.position.copy(g.pos);
        g.mesh.rotation.y += dt * 6;
        if (g.fuse <= 0) this.boomAt(i);
        continue;
      }
      if (g.kind === "mine" && g.plantT >= 0) {
        g.plantT -= dt;
        g.sparkT -= dt;
        if (g.sparkT <= 0) { g.sparkT = 0.5; this.effects.burst(g.pos, 0xffb13a, 1, 0.3, 0.04); }
        if (g.plantT <= 0) {
          g.plantT = 0; // stay armed, rescan every tick
          let trig = false;
          const actors = this.actorsFn?.() ?? [];
          const ownerA = actors[g.owner];
          for (const a of actors) {
            if (!a.alive || a.id === g.owner) continue;
            if (ownerA && a.teamId === ownerA.teamId) continue;
            if (Math.hypot(a.pos.x - g.pos.x, a.pos.z - g.pos.z) < 3.0 && Math.abs(a.pos.y - g.pos.y) < 2.2) { trig = true; break; }
          }
          if (!trig) {
            for (const v of this.vehiclesFn?.() ?? []) {
              if (v.exploded) continue;
              if (Math.hypot(v.pos.x - g.pos.x, v.pos.z - g.pos.z) < 3.0) { trig = true; break; }
            }
          }
          if (trig) {
            g.plantT = -2;
            g.fuse = 0.45;
            this.hooks.onTrigger?.(g.pos, g.owner);
          }
        }
        g.mesh.position.copy(g.pos);
        continue;
      }

      // --- free flight ---
      if (explosive && this.podHook?.(g.kind, g.pos, g.owner)) {
        this.scene.remove(g.mesh);
        this.list.splice(i, 1);
        continue;
      }
      if (explosive && this.trophyHook?.(g.kind, g.pos, g.owner)) {
        this.scene.remove(g.mesh);
        this.list.splice(i, 1);
        continue;
      }
      g.fuse -= dt;
      g.sparkT -= dt;
      g.vel.y -= 16 * dt;
      let impacted = false; // molotov bottles shatter on first contact (ground/wall/glass)
      let stuckNow = false;
      const prevX = g.pos.x, prevY = g.pos.y, prevZ = g.pos.z;
      const step = g.vel.length() * dt;
      const speed = g.vel.length();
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
          if (STICK_KINDS.has(g.kind) && speed > 2.2) {
            // stick face-on to the wall: keep the free axes, freeze on the blocked one
            const mx = g.vel.x * dt, my = g.vel.y * dt, mz = g.vel.z * dt;
            const free = (dx: number, dy: number, dz: number) => {
              const len = Math.hypot(dx, dy, dz);
              if (len < 1e-6) return true;
              const d = _gdir.set(dx / len, dy / len, dz / len);
              return this.world.raycast(g.pos, d, len, 0, true) >= len - 0.001;
            };
            const fx = free(mx, 0, 0), fy = free(0, my, 0), fz = free(0, 0, mz);
            if (fx) g.pos.x += mx;
            if (fy) g.pos.y += my;
            if (fz) g.pos.z += mz;
            if (!fx) { this.stick(g, -Math.sign(dir.x) || 1, 0, 0, -1, -1); stuckNow = true; }
            else if (!fy) { this.stick(g, 0, -Math.sign(dir.y) || 1, 0, -1, -1); stuckNow = true; }
            else if (!fz) { this.stick(g, 0, 0, -Math.sign(dir.z) || 1, -1, -1); stuckNow = true; }
            if (!g.bounced) { g.bounced = true; this.hooks.onBounce?.(g.pos, speed > 6); }
          } else {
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
            const hitX = !free(mx, 0, 0), hitY = !free(0, my, 0), hitZ = !free(0, 0, mz);
            if (!hitX) g.pos.x += mx; else g.vel.x *= -0.4;
            if (!hitY) g.pos.y += my; else g.vel.y *= -0.4;
            if (!hitZ) g.pos.z += mz; else g.vel.z *= -0.4;
            if (!g.bounced && speed > 3) { g.bounced = true; this.firstBounce(g); }
            if ((hitX || hitY || hitZ) && speed > 3 && g.sparkT <= 0) { g.sparkT = 0.14; this.hooks.onBounce?.(g.pos, speed > 6); }
          }
        } else {
          g.pos.addScaledVector(g.vel, dt);
        }
      }
      // body contact (bonk / stick to enemy or vehicle)
      if (!stuckNow && !impacted) {
        if (g.kind !== "mine" && g.kind !== "smoke" && g.kind !== "gas" && g.kind !== "pulse") {
          _spuff.set(prevX, prevY, prevZ);
          const hit = this.bodyContact(g, _spuff);
          if (hit && hit.actorId >= 0) {
            this.hooks.onBonk?.(hit.actorId, g.pos, g.owner);
            if (STICK_KINDS.has(g.kind) && speed > 2.5) {
              const a = (this.actorsFn?.() ?? [])[hit.actorId];
              if (a) g.offX = g.pos.x - a.pos.x, g.offY = g.pos.y - a.pos.y, g.offZ = g.pos.z - a.pos.z;
              this.stick(g, 0, 1, 0, hit.actorId, -1);
              stuckNow = true;
            } else {
              g.vel.multiplyScalar(-0.35);
            }
          } else if (hit && hit.veh >= 0 && STICK_KINDS.has(g.kind) && speed > 2.5) {
            const v = (this.vehiclesFn?.() ?? [])[hit.veh];
            if (v) g.offX = g.pos.x - v.pos.x, g.offY = g.pos.y - v.pos.y, g.offZ = g.pos.z - v.pos.z;
            const dx = v.pos.x - g.pos.x || 0.1, dz = v.pos.z - g.pos.z || 0.1;
            const dl = Math.hypot(dx, dz);
            this.stick(g, dx / dl, 0, dz / dl, -1, hit.veh);
            stuckNow = true;
          }
        }
      }
      const floor = this.world.getHeight(g.pos.x, g.pos.z) + 0.11;
      if (g.kind === "molotov" && g.pos.y <= floor && g.vel.y <= 0) impacted = true;
      if (g.kind === "mine" && !g.stuck && g.plantT < 0 && g.pos.y <= floor + 0.06 && Math.abs(g.vel.y) < 1.4 && speed < 9) {
        // settle flat and arm
        g.plantT = 0.5;
        g.bounced = true;
        g.pos.y = floor - 0.05;
        g.vel.set(0, 0, 0);
        g.mesh.rotation.set(0, g.mesh.rotation.y, 0);
      }
      if (impacted) g.fuse = Math.min(g.fuse, 0);
      if (!stuckNow && g.plantT < 0) {
        if (g.kind === "gas" && g.pos.y <= floor + 0.12 && speed > 1.2 && !g.bounced) {
          g.bounced = true;
          g.fuse = Math.min(g.fuse, 0.02);
        }
        if (g.pos.y < floor) {
          g.pos.y = floor;
          const hard = Math.abs(g.vel.y) > 2;
          g.vel.y = hard ? -g.vel.y * 0.35 : 0;
          g.vel.x *= 0.72;
          g.vel.z *= 0.72;
          if (hard && speed > 3 && g.sparkT <= 0) {
            g.sparkT = 0.14;
            this.hooks.onBounce?.(g.pos, true);
            if (!g.bounced) { g.bounced = true; this.firstBounce(g); }
          }
        }
      } else if (STICK_KINDS.has(g.kind) && !g.stuck && g.pos.y <= floor + 0.08 && speed > 2.2) {
        // hit the ground stick-first
        this.stick(g, 0, 1, 0, -1, -1);
        stuckNow = true;
      }
      g.mesh.position.copy(g.pos);
      if (!g.stuck && g.plantT < 0) g.mesh.rotation.x += dt * 9;
      if (g.fuse > 0) continue;
      if (g.kind === "mine" && g.plantT >= 0) continue; // planted mines wait for a trigger, not the safety fuse
      this.boomAt(i);
    }

    // pulse rings expand + fade
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.t += dt;
      const k = r.t / 0.7;
      if (k >= 1) {
        this.scene.remove(r.mesh);
        if (!isSharedGeometry(r.mesh.geometry)) r.mesh.geometry.dispose();
        (r.mesh.material as THREE.Material).dispose();
        this.rings.splice(i, 1);
        continue;
      }
      const s = 0.5 + 17.5 * k;
      r.mesh.scale.set(s, s, s);
      (r.mesh.material as THREE.MeshBasicMaterial).opacity = 0.75 * (1 - k);
    }

    for (let i = this.clouds.length - 1; i >= 0; i--) {
      const c = this.clouds[i];
      if (time > c.until) {
        this.clouds.splice(i, 1);
        if (c.kind === "smoke") {
          const k = this.world.smokes.indexOf(c);
          if (k >= 0) this.world.smokes.splice(k, 1);
        }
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
        const isGas = c.kind === "gas";
        const sunlit = !isGas && Math.random() < 0.4;
        const at = _spuff.set(
          cxp + rand(-2.4, 2.4) * (0.35 + 0.65 * expand) * (isGas ? 1.6 : 1),
          c.y + (sunlit ? rand(0.4, 1.5) : rand(-0.9, 0.8)),
          czp + rand(-2.4, 2.4) * (0.35 + 0.65 * expand) * (isGas ? 1.6 : 1),
        );
        if (isGas) this.effects.puff(at, Math.random() < 0.5 ? 0xa8b545 : 0x8a9440, rand(1.8, 2.6), 2.2, 0.15, 0.5, 0.7);
        else if (sunlit) this.effects.puff(at, 0xdfe8ee, rand(2.2, 3.2), 2.6, 0.15, 0.8, 0.7);
        else this.effects.puff(at, 0x6d7a84, rand(2.2, 3.2), 2.6, 0.15, 0.85, 0.7);
      }
    }
  }

  /** First-bounce fuse arming for stun/flash/pulse (bounce-started timers). */
  private firstBounce(g: Grenade) {
    if (g.kind === "stun") g.fuse = Math.min(g.fuse, 0.9);
    else if (g.kind === "flash") g.fuse = Math.min(g.fuse, 1.1);
    else if (g.kind === "pulse") g.fuse = Math.min(g.fuse, 0.05);
  }
}

function clamp01(v: number) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function wrapAngleLocal(a: number) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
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
