import * as THREE from "three";
import type { WeaponId } from "./config";

/**
 * 1v1 Detention Arena — a compact 26 m × 18 m symmetric 3-lane concrete
 * duel pit built far off-map at (2200, 0, 2200) so it has zero lighting or
 * collision bleed with the island (terrain is clipped by the far plane and
 * every arena material ignores fog). Each simultaneous duel gets its own
 * copy offset along +X. Movement containment is analytic (bounds + a few
 * blocker AABBs) because the island collider grid does not extend here.
 */

export const ARENA_BASE_X = 2200;
export const ARENA_BASE_Z = 2200;
export const ARENA_STRIDE = 44;
/** duel loadout rotation (identical for both fighters) */
export const DUEL_WEAPONS: WeaponId[] = ["p9x", "smg", "vx45", "m870", "shotgun"];
export const DUEL_COUNTDOWN = 3;
export const DUEL_FLAG_AT = 15;
export const DUEL_TIME_LIMIT = 25;
export const DUEL_FLAG_RING = 2.5;
export const DUEL_RING_HOLD = 3;

export function arenaCenter(idx: number): { x: number; z: number } {
  return { x: ARENA_BASE_X + idx * ARENA_STRIDE, z: ARENA_BASE_Z };
}

/** gate spawn points in world space (human at -X, rival bot at +X) */
export function arenaGate(idx: number, side: "a" | "b"): { x: number; z: number; yaw: number } {
  const c = arenaCenter(idx);
  return side === "a"
    ? { x: c.x - 10, z: c.z, yaw: Math.PI / 2 }
    : { x: c.x + 10, z: c.z, yaw: -Math.PI / 2 };
}

/** local-space blocker AABBs (dividers + waist barriers), radius pre-expanded by callers */
const BLOCKERS: { x0: number; x1: number; z0: number; z1: number }[] = [
  // lane dividers at x = ±4.33 (two segments each, 4 m centre gap)
  { x0: 4.15, x1: 4.51, z0: -9, z1: -2 },
  { x0: 4.15, x1: 4.51, z0: 2, z1: 9 },
  { x0: -4.51, x1: -4.15, z0: -9, z1: -2 },
  { x0: -4.51, x1: -4.15, z0: 2, z1: 9 },
  // central waist-barrier row (4 blocks at z = 0)
  { x0: -3.88, x1: -2.72, z0: -0.25, z1: 0.25 },
  { x0: -1.68, x1: -0.52, z0: -0.25, z1: 0.25 },
  { x0: 0.52, x1: 1.68, z0: -0.25, z1: 0.25 },
  { x0: 2.72, x1: 3.88, z0: -0.25, z1: 0.25 },
];
const RADIUS = 0.45;

/** Keep a duelist inside the pit: perimeter bounds, then blocker push-out. */
export function clampToArena(pos: THREE.Vector3, idx: number) {
  const c = arenaCenter(idx);
  let lx = pos.x - c.x;
  let lz = pos.z - c.z;
  lx = Math.max(-12.4, Math.min(12.4, lx));
  lz = Math.max(-8.4, Math.min(8.4, lz));
  for (const b of BLOCKERS) {
    if (lx > b.x0 - RADIUS && lx < b.x1 + RADIUS && lz > b.z0 - RADIUS && lz < b.z1 + RADIUS) {
      const dxl = lx - (b.x0 - RADIUS);
      const dxr = b.x1 + RADIUS - lx;
      const dzl = lz - (b.z0 - RADIUS);
      const dzr = b.z1 + RADIUS - lz;
      const m = Math.min(dxl, dxr, dzl, dzr);
      if (m === dxl) lx = b.x0 - RADIUS;
      else if (m === dxr) lx = b.x1 + RADIUS;
      else if (m === dzl) lz = b.z0 - RADIUS;
      else lz = b.z1 + RADIUS;
    }
  }
  pos.x = c.x + lx;
  pos.z = c.z + lz;
}

export class DetentionArena {
  readonly idx: number;
  readonly cx: number;
  readonly cz: number;
  private readonly group = new THREE.Group();
  private readonly gateA: THREE.Group;
  private readonly gateB: THREE.Group;
  private readonly flagGroup: THREE.Group;
  private readonly ringMat: THREE.MeshBasicMaterial;
  private readonly lampMat: THREE.MeshBasicMaterial;
  private gateOpen01 = 0;
  private gateTarget = 0;

  constructor(scene: THREE.Scene, idx: number) {
    this.idx = idx;
    const c = arenaCenter(idx);
    this.cx = c.x;
    this.cz = ARENA_BASE_Z;
    const g = this.group;
    g.position.set(c.x, 0, c.z);
    scene.add(g);

    const std = (color: number, roughness = 0.92) =>
      new THREE.MeshStandardMaterial({ color, roughness, metalness: 0.05, fog: false });
    const concrete = std(0x83858a);
    const concreteDark = std(0x5c5e62);
    const floorMat = std(0x6e7073, 0.98);
    const steel = std(0x2e3033, 0.6);
    (steel as THREE.MeshStandardMaterial).metalness = 0.6;
    const amberBasic = new THREE.MeshBasicMaterial({ color: 0xcc8a2a, fog: false });

    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = g) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      parent.add(m);
      return m;
    };

    // apron + pit floor (top at y=0, the duelists' ground plane)
    const apron = add(new THREE.CircleGeometry(85, 28), new THREE.MeshBasicMaterial({ color: 0x141519, fog: false }), 0, -0.18, 0);
    apron.rotation.x = -Math.PI / 2;
    add(new THREE.BoxGeometry(27, 0.3, 19), floorMat, 0, -0.15, 0);
    // painted lane lines + centre ring marking
    for (const lx of [-8.66, 0, 8.66]) {
      const line = add(new THREE.BoxGeometry(0.14, 0.02, 17.6), amberBasic, lx, 0.01, 0);
      line.rotation.y = 0;
    }
    const startLine = add(new THREE.BoxGeometry(0.16, 0.02, 3.4), amberBasic, -10, 0.01, 0);
    void startLine;

    // perimeter walls (gate openings at ±X, 3.2 m wide, lintels above)
    add(new THREE.BoxGeometry(26.6, 4.4, 0.5), concrete, 0, 2.2, -9.1);
    add(new THREE.BoxGeometry(26.6, 4.4, 0.5), concrete, 0, 2.2, 9.1);
    for (const sx of [-1, 1]) {
      add(new THREE.BoxGeometry(0.5, 4.4, 7.3), concrete, sx * 13.05, 2.2, -5.45);
      add(new THREE.BoxGeometry(0.5, 4.4, 7.3), concrete, sx * 13.05, 2.2, 5.45);
      add(new THREE.BoxGeometry(0.5, 1.3, 3.4), concrete, sx * 13.05, 3.75, 0); // lintel
      // amber wall stripe inside
      add(new THREE.BoxGeometry(0.54, 0.22, 18.4), amberBasic, sx * 13.05, 2.75, 0);
    }
    add(new THREE.BoxGeometry(26.6, 0.22, 0.54), amberBasic, 0, 2.75, -9.1);
    add(new THREE.BoxGeometry(26.6, 0.22, 0.54), amberBasic, 0, 2.75, 9.1);
    // wall base trim
    for (const sz of [-1, 1]) add(new THREE.BoxGeometry(26.6, 0.5, 0.56), concreteDark, 0, 0.25, sz * 9.1);

    // lane dividers (half-height with a 4 m centre gap — see-over cover)
    for (const sx of [-1, 1]) {
      add(new THREE.BoxGeometry(0.36, 2.1, 7), concreteDark, sx * 4.33, 1.05, -5.5);
      add(new THREE.BoxGeometry(0.36, 2.1, 7), concreteDark, sx * 4.33, 1.05, 5.5);
      add(new THREE.BoxGeometry(0.42, 0.14, 7.1), steel, sx * 4.33, 2.17, -5.5);
      add(new THREE.BoxGeometry(0.42, 0.14, 7.1), steel, sx * 4.33, 2.17, 5.5);
    }
    // central waist-barrier row (the overtime cover cluster)
    for (const bx of [-3.3, -1.1, 1.1, 3.3]) {
      add(new THREE.BoxGeometry(1.16, 1.05, 0.5), concrete, bx, 0.52, 0);
      add(new THREE.BoxGeometry(1.24, 0.1, 0.58), amberBasic, bx, 1.08, 0);
    }

    // portcullis gates (lift vertically when the duel starts)
    const makeGate = (sx: number) => {
      const gate = new THREE.Group();
      gate.position.set(sx * 12.9, 0, 0);
      g.add(gate);
      const barGeo = new THREE.CylinderGeometry(0.035, 0.035, 3.0, 6);
      for (let bz = -1.5; bz <= 1.51; bz += 0.34) {
        const bar = new THREE.Mesh(barGeo, steel);
        bar.position.set(0, 1.55, bz);
        gate.add(bar);
      }
      const railTop = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.12, 3.3), steel);
      railTop.position.set(0, 3.05, 0);
      gate.add(railTop);
      const railBot = railTop.clone();
      railBot.position.y = 0.18;
      gate.add(railBot);
      // frame posts
      for (const pz of [-1.75, 1.75]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.34, 4.4, 0.34), concreteDark);
        post.position.set(0, 2.2, pz);
        gate.add(post);
      }
      return gate;
    };
    this.gateA = makeGate(-1);
    this.gateB = makeGate(1);

    // chain-link ceiling: rafter beams + wire grid
    for (const rz of [-7.5, -4.5, -1.5, 1.5, 4.5, 7.5]) add(new THREE.BoxGeometry(26.4, 0.16, 0.18), steel, 0, 4.35, rz);
    for (const rx of [-11, -7, -3, 1, 5, 9]) add(new THREE.BoxGeometry(0.18, 0.16, 18.4), steel, rx, 4.45, 0);
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(26.4, 18.4, 26, 18),
      new THREE.MeshBasicMaterial({ color: 0x3a3d40, wireframe: true, transparent: true, opacity: 0.55, fog: false, side: THREE.DoubleSide }),
    );
    mesh.rotation.x = Math.PI / 2;
    mesh.position.y = 4.55;
    g.add(mesh);

    // hanging cage lamps + dedicated spots (moody overhead isolation)
    this.lampMat = new THREE.MeshBasicMaterial({ color: 0xffe9c4, fog: false });
    for (const lx of [-6.5, 6.5]) {
      for (const lz of [-4, 4]) {
        add(new THREE.CylinderGeometry(0.16, 0.34, 0.3, 10, 1, true), steel, lx, 4.05, lz);
        const bulb = add(new THREE.SphereGeometry(0.11, 8, 6), this.lampMat, lx, 3.92, lz);
        bulb.castShadow = false;
        const rod = add(new THREE.CylinderGeometry(0.02, 0.02, 0.5, 5), steel, lx, 4.4, lz);
        void rod;
      }
      const spot = new THREE.SpotLight(0xfff1d6, 3.2, 0, 1.05, 0.55, 0);
      spot.position.set(lx, 4.1, 0);
      spot.target.position.set(lx * 0.4, 0, 0);
      g.add(spot, spot.target);
    }

    // overtime exfil flag (hidden until t=15 s of a duel)
    this.flagGroup = new THREE.Group();
    this.flagGroup.visible = false;
    g.add(this.flagGroup);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.05, 2.7, 8), steel);
    pole.position.y = 1.35;
    this.flagGroup.add(pole);
    const flag = new THREE.Mesh(
      new THREE.PlaneGeometry(0.95, 0.55),
      new THREE.MeshBasicMaterial({ color: 0xffb020, fog: false, side: THREE.DoubleSide }),
    );
    flag.position.set(0.52, 2.35, 0);
    this.flagGroup.add(flag);
    this.ringMat = new THREE.MeshBasicMaterial({ color: 0xffb020, transparent: true, opacity: 0.85, fog: false });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(DUEL_FLAG_RING, 0.055, 8, 40), this.ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.06;
    this.flagGroup.add(ring);
    const flagLight = new THREE.PointLight(0xffb020, 14, 13, 0);
    flagLight.position.y = 2.4;
    this.flagGroup.add(flagLight);
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.18, 0.5), concreteDark);
    base.position.y = 0.09;
    this.flagGroup.add(base);
  }

  setFlagVisible(on: boolean) {
    this.flagGroup.visible = on;
  }

  setGatesOpen(open: boolean) {
    this.gateTarget = open ? 1 : 0;
  }

  reset() {
    this.flagGroup.visible = false;
    this.gateTarget = 0;
    this.gateOpen01 = 0;
    this.gateA.position.y = 0;
    this.gateB.position.y = 0;
  }

  update(dt: number, time: number) {
    this.gateOpen01 += (this.gateTarget - this.gateOpen01) * Math.min(1, dt * 3.2);
    const lift = this.gateOpen01 * 2.55;
    this.gateA.position.y = lift;
    this.gateB.position.y = lift;
    if (this.flagGroup.visible) {
      this.ringMat.opacity = 0.62 + 0.3 * Math.sin(time * 5);
      this.flagGroup.rotation.y = Math.sin(time * 0.9) * 0.25;
    }
  }

  dispose(scene: THREE.Scene) {
    scene.remove(this.group);
  }
}
