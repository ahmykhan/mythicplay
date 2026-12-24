import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { OPTICS, type EnemyKind, type MagSlot, type MuzzleSlot, type OpticId, type WeaponId } from "./config";
import { cacheSharedGeometry, getSharedGeometry, markSharedGeometry } from "./geometryCache";
import * as Tex from "./textures";

export type V3 = [number, number, number];
type Geo = THREE.BufferGeometry;

/** Converts to non-indexed geometry with a flat vertex colour so parts can be merged. */
export function paint(geo: Geo, color: number): Geo {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (g !== geo) geo.dispose();
  const c = new THREE.Color(color);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    arr[i * 3] = c.r;
    arr[i * 3 + 1] = c.g;
    arr[i * 3 + 2] = c.b;
  }
  g.setAttribute("color", new THREE.BufferAttribute(arr, 3));
  return g;
}

export function merge(parts: Geo[]): Geo {
  const merged = mergeGeometries(parts, false)!;
  parts.forEach((p) => p.dispose());
  return merged;
}

function place(g: Geo, pos: V3, rot?: V3) {
  if (rot) g.applyQuaternion(new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)));
  g.translate(...pos);
  return g;
}

export const box = (w: number, h: number, d: number, color: number, pos: V3, rot?: V3) =>
  paint(place(new THREE.BoxGeometry(w, h, d), pos, rot), color);

export const cyl = (rt: number, rb: number, h: number, color: number, pos: V3, rot?: V3, seg = 8) =>
  paint(place(new THREE.CylinderGeometry(rt, rb, h, seg), pos, rot), color);

export const ball = (r: number, color: number, pos: V3) =>
  paint(place(new THREE.SphereGeometry(r, 12, 9), pos), color);

const dome = (r: number, color: number, pos: V3, theta = Math.PI * 0.55) =>
  paint(place(new THREE.SphereGeometry(r, 14, 8, 0, Math.PI * 2, 0, theta), pos), color);

export type SoldierKind = "player" | EnemyKind;

export interface Palette {
  jacket: number; pants: number; vest: number; pack: number; helmet: number;
  skin: number; boots: number; glove: number; accent: number;
}

export const PALETTES: Record<SoldierKind, Palette> = {
  player: { jacket: 0x7d8f55, pants: 0x5d6a48, vest: 0x464d3a, pack: 0xa08252, helmet: 0x747c68, skin: 0xc8956f, boots: 0x3a2d22, glove: 0x2b2b2b, accent: 0xf2a900 },
  grunt: { jacket: 0xbd8f5c, pants: 0x55699a, vest: 0x3a3128, pack: 0x54473a, helmet: 0x6a5640, skin: 0xb98560, boots: 0x241c16, glove: 0x30261e, accent: 0xb33a2b },
  rusher: { jacket: 0xb8382a, pants: 0x2a2a2e, vest: 0x1d1d1d, pack: 0x333333, helmet: 0x1c1c1c, skin: 0xc99a7a, boots: 0x101010, glove: 0x151515, accent: 0xff5030 },
  sniper: { jacket: 0x8d9a52, pants: 0x6e7846, vest: 0x4b5532, pack: 0x657340, helmet: 0x626f3e, skin: 0xa8795a, boots: 0x2b2a1e, glove: 0x3a4028, accent: 0x8fae4e },
  heavy: { jacket: 0x646b77, pants: 0x464c55, vest: 0x1f2226, pack: 0x383c42, helmet: 0x59606a, skin: 0xb98560, boots: 0x151515, glove: 0x111111, accent: 0xd08a1c },
};

export function headgear(kind: SoldierKind, p: Palette): Geo[] {
  switch (kind) {
    case "player":
      // FAST-style helmet: shell, side rails, NVG shroud, ComTac cups, visor
      return [
        dome(0.19, p.helmet, [0, 0.82, -0.005], Math.PI * 0.56),
        box(0.06, 0.17, 0.2, p.helmet, [0.165, 0.79, 0]),
        box(0.06, 0.17, 0.2, p.helmet, [-0.165, 0.79, 0]),
        box(0.34, 0.16, 0.06, p.helmet, [0, 0.79, -0.15]),
        box(0.28, 0.1, 0.05, 0x141a20, [0, 0.8, 0.165]),
        box(0.3, 0.025, 0.07, 0x23261f, [0, 0.862, 0.165]),
        box(0.035, 0.05, 0.24, 0x2c2f33, [0.192, 0.82, 0]),
        box(0.035, 0.05, 0.24, 0x2c2f33, [-0.192, 0.82, 0]),
        box(0.07, 0.06, 0.035, 0x2c2f33, [0, 0.875, 0.175]),
        box(0.055, 0.11, 0.13, 0x1d1f22, [0.185, 0.755, 0]),
        box(0.055, 0.11, 0.13, 0x1d1f22, [-0.185, 0.755, 0]),
        box(0.13, 0.08, 0.045, 0x2c2f33, [0, 0.78, -0.185]),
      ];
    case "grunt":
      return [
        dome(0.175, p.helmet, [0, 0.83, 0], Math.PI * 0.5),
        box(0.2, 0.03, 0.09, p.helmet, [0, 0.855, 0.17]),
        box(0.19, 0.09, 0.03, p.accent, [0, 0.74, 0.13]),
      ];
    case "rusher":
      return [
        dome(0.165, p.helmet, [0, 0.82, -0.01], Math.PI * 0.55),
        box(0.24, 0.1, 0.06, p.accent, [0, 0.745, 0.11]),
        box(0.31, 0.04, 0.31, p.accent, [0, 0.87, -0.01]),
      ];
    case "sniper":
      return [
        cyl(0.27, 0.27, 0.03, p.helmet, [0, 0.89, 0], undefined, 12),
        cyl(0.13, 0.16, 0.12, p.helmet, [0, 0.95, 0], undefined, 10),
        box(0.14, 0.2, 0.08, p.accent, [0.24, 0.66, -0.08], [0.3, 0, 0.5]),
        box(0.14, 0.2, 0.08, p.accent, [-0.26, 0.64, -0.06], [0.2, 0, -0.6]),
        box(0.2, 0.14, 0.1, p.jacket, [0.05, 0.62, -0.2], [0.5, 0.2, 0.2]),
        box(0.12, 0.22, 0.09, p.pack, [-0.14, 0.2, -0.2], [-0.2, 0, 0.3]),
      ];
    case "heavy":
      return [
        dome(0.205, p.helmet, [0, 0.82, 0], Math.PI * 0.62),
        box(0.3, 0.22, 0.07, p.helmet, [0, 0.76, 0.16]),
        box(0.22, 0.04, 0.02, 0xff9d20, [0, 0.82, 0.2]),
        box(0.2, 0.12, 0.3, p.helmet, [0.36, 0.6, 0]),
        box(0.2, 0.12, 0.3, p.helmet, [-0.36, 0.6, 0]),
      ];
  }
}

export type HeadStyle = "spetsnaz" | "helmet" | "cap" | "beanie" | "boonie" | "heavy" | "bandana" | "skull";

/** Outfit headwear, worn instead of the soldier kind's own gear. */
export function headgearStyle(style: HeadStyle, p: Palette, ghillie = false): Geo[] {
  switch (style) {
    case "spetsnaz":
      // balaclava: hood, full lower-face mask, neck skirt, dark eye slit
      return [
        dome(0.168, p.helmet, [0, 0.8, 0], Math.PI * 0.78),
        box(0.16, 0.03, 0.02, 0x14100c, [0, 0.815, 0.165]),
        box(0.22, 0.045, 0.03, p.accent, [0, 0.868, 0.148]),
        box(0.05, 0.17, 0.17, p.helmet, [0.155, 0.72, 0]),
        box(0.05, 0.17, 0.17, p.helmet, [-0.155, 0.72, 0]),
        box(0.17, 0.13, 0.03, p.helmet, [0, 0.72, 0.145]),
        cyl(0.125, 0.155, 0.13, p.helmet, [0, 0.64, 0]),
      ];
    case "helmet":
      // FAST helmet: shell, accessory rails, NVG shroud, ComTac cups, goggles
      return [
        dome(0.185, p.helmet, [0, 0.815, 0], Math.PI * 0.55),
        box(0.26, 0.07, 0.03, 0x141a20, [0, 0.8, 0.175]),
        box(0.3, 0.035, 0.11, p.helmet, [0, 0.832, 0.165], [0.18, 0, 0]),
        box(0.05, 0.13, 0.18, p.helmet, [0.17, 0.75, 0]),
        box(0.05, 0.13, 0.18, p.helmet, [-0.17, 0.75, 0]),
        box(0.1, 0.04, 0.02, p.accent, [0.12, 0.79, 0.16]),
        box(0.032, 0.045, 0.22, 0x2c2f33, [0.188, 0.815, 0]),
        box(0.032, 0.045, 0.22, 0x2c2f33, [-0.188, 0.815, 0]),
        box(0.065, 0.055, 0.03, 0x2c2f33, [0, 0.868, 0.17]),
        box(0.05, 0.1, 0.12, 0x1d1f22, [0.182, 0.75, 0]),
        box(0.05, 0.1, 0.12, 0x1d1f22, [-0.182, 0.75, 0]),
        box(0.12, 0.075, 0.04, 0x2c2f33, [0, 0.775, -0.178]),
      ];
    case "skull":
      // ghost skull mask: bone shell, hollow eyes, stitched teeth, hairline crack
      return [
        dome(0.168, 0xe8e2d4, [0, 0.81, 0], Math.PI * 0.72),
        box(0.19, 0.15, 0.03, 0xe8e2d4, [0, 0.725, 0.14]),
        box(0.048, 0.052, 0.02, 0x0d0c0a, [0.056, 0.795, 0.152]),
        box(0.048, 0.052, 0.02, 0x0d0c0a, [-0.056, 0.795, 0.152]),
        box(0.03, 0.042, 0.02, 0x0d0c0a, [0, 0.752, 0.158]),
        box(0.013, 0.038, 0.015, 0x0d0c0a, [-0.032, 0.695, 0.152]),
        box(0.013, 0.038, 0.015, 0x0d0c0a, [0, 0.693, 0.155]),
        box(0.013, 0.038, 0.015, 0x0d0c0a, [0.032, 0.695, 0.152]),
        box(0.014, 0.11, 0.015, 0x0d0c0a, [0.07, 0.88, 0.13], [0, 0, 0.5]),
      ];
    case "cap":
      return [
        dome(0.17, p.jacket, [0, 0.84, 0], Math.PI * 0.52),
        cyl(0.172, 0.178, 0.055, p.accent, [0, 0.852, 0], undefined, 12),
        box(0.2, 0.025, 0.15, p.jacket, [0, 0.858, 0.2], [-0.16, 0, 0]),
        ball(0.032, p.accent, [0, 0.985, 0]),
      ];
    case "beanie":
      return [
        cyl(0.168, 0.178, 0.15, p.jacket, [0, 0.9, 0], undefined, 12),
        cyl(0.183, 0.19, 0.055, p.accent, [0, 0.832, 0], undefined, 12),
        ball(0.048, p.accent, [0, 0.99, 0]),
      ];
    case "boonie": {
      const parts: Geo[] = [
        cyl(0.152, 0.172, 0.13, p.helmet, [0, 0.882, 0], undefined, 12),
        cyl(0.175, 0.185, 0.05, p.accent, [0, 0.845, 0], undefined, 12),
        cyl(0.275, 0.292, 0.025, p.helmet, [0, 0.828, 0], undefined, 14),
      ];
      if (ghillie) {
        for (let i = 0; i < 10; i++) {
          const a = (i / 10) * Math.PI * 2;
          parts.push(box(0.07, 0.16, 0.03, i % 2 ? p.accent : p.jacket, [Math.sin(a) * 0.26, 0.755, Math.cos(a) * 0.26], [0.5, a, 0.28 * Math.sin(i * 2.3)]));
        }
      }
      return parts;
    }
    case "heavy":
      return [
        dome(0.205, p.helmet, [0, 0.82, 0], Math.PI * 0.62),
        box(0.3, 0.22, 0.07, p.helmet, [0, 0.76, 0.16]),
        box(0.22, 0.04, 0.02, p.accent, [0, 0.82, 0.2]),
        box(0.2, 0.12, 0.3, p.helmet, [0.36, 0.6, 0]),
        box(0.2, 0.12, 0.3, p.helmet, [-0.36, 0.6, 0]),
      ];
    case "bandana":
      return [
        dome(0.162, p.boots, [0, 0.83, 0], Math.PI * 0.55),
        box(0.27, 0.075, 0.05, p.accent, [0, 0.862, 0.125]),
        box(0.05, 0.17, 0.03, p.accent, [0.06, 0.715, -0.155], [0.35, 0, -0.3]),
        box(0.05, 0.17, 0.03, p.accent, [-0.06, 0.715, -0.155], [0.35, 0, 0.3]),
        ball(0.035, p.accent, [0, 0.905, -0.1]),
      ];
  }
}

const GUN_DARK = 0x222426;
const GUN_METAL = 0x3a3d40;
const GUN_WOOD = 0x74461f;
export const MUZZLE_Z: Record<WeaponId, number> = {
  rifle: 0.67, smg: 0.47, shotgun: 0.6, sniper: 0.94,
  ak762: 0.66, st77: 0.66, mcx13: 0.65, vx45: 0.44, pp41: 0.56, mp46: 0.38,
  mk14: 0.79, hdr50: 0.96, m870: 0.62, pk249: 0.75, p9x: 0.24,
};

/** Per-weapon rail height and iron-sight anchor (front-post tip) in gun space. */
export const GUN_SIGHTS: Record<WeaponId, { railY: number; iron: V3; opticZ: number }> = {
  rifle: { railY: 0.082, iron: [0, 0.117, 0.42], opticZ: 0 },
  smg: { railY: 0.084, iron: [0, 0.12, 0.3], opticZ: 0 },
  shotgun: { railY: 0.079, iron: [0, 0.116, 0.54], opticZ: 0.02 },
  sniper: { railY: 0.07, iron: [0, 0.115, 0.5], opticZ: 0.02 },
  ak762: { railY: 0.08, iron: [0, 0.118, 0.44], opticZ: 0.02 },
  st77: { railY: 0.085, iron: [0, 0.12, 0.4], opticZ: -0.02 },
  mcx13: { railY: 0.082, iron: [0, 0.116, 0.38], opticZ: 0 },
  vx45: { railY: 0.084, iron: [0, 0.12, 0.3], opticZ: 0.02 },
  pp41: { railY: 0.08, iron: [0, 0.118, 0.36], opticZ: 0.01 },
  mp46: { railY: 0.082, iron: [0, 0.115, 0.26], opticZ: 0.01 },
  mk14: { railY: 0.075, iron: [0, 0.11, 0.52], opticZ: 0.02 },
  hdr50: { railY: 0.072, iron: [0, 0.112, 0.62], opticZ: 0.02 },
  m870: { railY: 0.078, iron: [0, 0.114, 0.52], opticZ: 0.02 },
  pk249: { railY: 0.09, iron: [0, 0.128, 0.45], opticZ: 0.03 },
  p9x: { railY: 0.058, iron: [0, 0.09, 0.2], opticZ: 0.03 },
};

/** Optic dimensions per roster entry (shared by the FP hollow build and the soldier housing). */
export const OPTIC_TUBES: Record<Exclude<OpticId, "iron">, { r: number; len: number; lift: number }> = {
  micro: { r: 0.021, len: 0.035, lift: 0.072 },
  tube: { r: 0.02, len: 0.055, lift: 0.074 },
  holo: { r: 0.024, len: 0.06, lift: 0.08 },
  eagle: { r: 0.024, len: 0.11, lift: 0.084 },
  vkl: { r: 0.027, len: 0.16, lift: 0.089 },
  canted: { r: 0.026, len: 0.15, lift: 0.089 },
  flip: { r: 0.024, len: 0.06, lift: 0.08 },
  htherm: { r: 0.026, len: 0.05, lift: 0.082 },
  atherm: { r: 0.03, len: 0.17, lift: 0.091 },
  avar: { r: 0.032, len: 0.21, lift: 0.092 },
  ballistic: { r: 0.033, len: 0.2, lift: 0.094 },
};

/** Folded flip-up backup sights lying flush on the rail while an optic is fitted. */
function foldedBuis(railY: number, zRear: number, zFront: number): Geo[] {
  return [
    box(0.03, 0.014, 0.05, GUN_METAL, [0, railY + 0.006, zRear]),
    box(0.03, 0.014, 0.05, GUN_METAL, [0, railY + 0.006, zFront]),
  ];
}

/** Upright iron sights: protective rear ears on the rail + front post whose tip IS the sight anchor. */
function ironSet(sight: { railY: number; iron: V3; opticZ: number }): Geo[] {
  const postH = Math.max(0.02, sight.iron[1] - sight.railY);
  return [
    box(0.012, 0.042, 0.026, GUN_METAL, [0.026, sight.railY + 0.012, sight.opticZ - 0.03]),
    box(0.012, 0.042, 0.026, GUN_METAL, [-0.026, sight.railY + 0.012, sight.opticZ - 0.03]),
    box(0.01, postH, 0.014, GUN_METAL, [0, sight.railY + postH / 2, sight.iron[2]]),
  ];
}

/** Simple painted optic housing for third-person models (first person uses the hollow buildOptic). */
function opticHousing(railY: number, zc: number, optic: OpticId): Geo[] {
  if (optic === "iron") return [];
  const t = OPTIC_TUBES[optic];
  const x90: V3 = [Math.PI / 2, 0, 0];
  const cy = railY + t.lift;
  const mountH = Math.max(0.008, t.lift - t.r * 0.35);
  const mount = box(0.026, mountH, Math.min(0.075, t.len * 0.55), GUN_DARK, [0, railY + mountH / 2, zc]);
  const tubeGeo: Geo[] = [
    cyl(t.r, t.r * 0.96, t.len, GUN_DARK, [0, cy, zc], x90, 14),
    cyl(t.r * 0.9, t.r * 0.9, 0.005, 0x35566b, [0, cy, zc - t.len / 2 + 0.003], x90, 14),
    cyl(t.r * 0.85, t.r * 0.85, 0.005, 0x1c2229, [0, cy, zc + t.len / 2 - 0.003], x90, 14),
  ];
  switch (optic) {
    case "micro": // open arched frame: slim posts + top bar + glass pane
      return [mount,
        box(0.006, t.r * 1.7, 0.03, GUN_METAL, [t.r, cy, zc]), box(0.006, t.r * 1.7, 0.03, GUN_METAL, [-t.r, cy, zc]),
        box(t.r * 2.2, 0.006, 0.03, GUN_METAL, [0, cy + t.r * 0.85, zc]),
        box(t.r * 1.8, t.r * 1.6, 0.003, 0x35566b, [0, cy, zc])];
    case "tube": // closed cylinder + side turrets
      return [mount, ...tubeGeo,
        cyl(0.009, 0.009, 0.012, GUN_DARK, [t.r + 0.004, cy, zc], [0, 0, Math.PI / 2], 8),
        cyl(0.009, 0.009, 0.012, GUN_DARK, [0, cy + t.r + 0.003, zc], undefined, 8)];
    case "holo": case "flip": { // boxy protective shroud (flip adds the rear magnifier tube)
      const w = t.r * 2.1, h = t.r * 1.9, d = t.len;
      const frame: Geo[] = [
        box(w, 0.007, d, GUN_DARK, [0, cy + h / 2, zc]), box(w, 0.007, d, GUN_DARK, [0, cy - h / 2, zc]),
        box(0.007, h, d, GUN_DARK, [w / 2, cy, zc]), box(0.007, h, d, GUN_DARK, [-w / 2, cy, zc]),
        box(w * 0.55, 0.014, d * 0.5, GUN_METAL, [w * 0.22, cy + h / 2 + 0.008, zc]), // battery hood
        box(w * 0.86, h * 0.82, 0.003, 0x35566b, [0, cy, zc - d * 0.2]),
      ];
      if (optic === "flip") frame.push(cyl(0.021, 0.021, 0.07, GUN_DARK, [0, cy, zc + d / 2 + 0.045], x90, 12));
      return [mount, ...frame];
    }
    case "eagle": // beveled prism body over a short tube
      return [mount, ...tubeGeo,
        box(0.04, 0.02, t.len * 0.62, GUN_DARK, [0, cy + t.r * 0.62, zc + 0.01]),
        cyl(0.01, 0.01, 0.014, GUN_METAL, [0, cy + t.r + 0.004, zc - 0.02], undefined, 8)];
    case "vkl": case "canted": { // long tube + rubber eye-cup (+ canted mini on the side)
      const cup: Geo[] = [cyl(t.r * 1.18, t.r * 1.05, 0.026, 0x141519, [0, cy, zc + t.len / 2 + 0.01], x90, 14),
        cyl(0.011, 0.011, 0.014, GUN_DARK, [0, cy + t.r + 0.004, zc], undefined, 8),
        cyl(0.011, 0.011, 0.014, GUN_DARK, [t.r + 0.005, cy, zc], [0, 0, Math.PI / 2], 8)];
      if (optic === "canted") cup.push(
        box(0.005, 0.03, 0.026, GUN_METAL, [0.048, cy + 0.002, zc + 0.01]),
        box(0.03, 0.005, 0.026, GUN_METAL, [0.048, cy + 0.018, zc + 0.01]),
        box(0.032, 0.004, 0.028, GUN_DARK, [0.048, cy - 0.014, zc + 0.01]));
      return [mount, ...tubeGeo, ...cup];
    }
    case "htherm": // rectangular thermal screen housing
      return [mount,
        box(0.056, 0.052, 0.05, GUN_DARK, [0, cy, zc]),
        box(0.046, 0.042, 0.004, 0x1c2a33, [0, cy, zc + 0.026]),
        box(0.02, 0.01, 0.03, GUN_METAL, [0.02, cy + 0.03, zc])];
    case "atherm": // hooded long tube
      return [mount, ...tubeGeo,
        cyl(t.r * 1.22, t.r * 1.1, 0.035, GUN_DARK, [0, cy, zc - t.len / 2 - 0.012], x90, 14),
        cyl(t.r * 1.15, t.r * 1.02, 0.024, 0x141519, [0, cy, zc + t.len / 2 + 0.008], x90, 14)];
    case "avar": case "ballistic": { // full-length precision tube + turrets + sunshade
      const extra: Geo[] = [
        cyl(t.r * 1.16, t.r * 1.05, 0.04, GUN_DARK, [0, cy, zc - t.len / 2 - 0.014], x90, 14), // sunshade
        cyl(0.013, 0.013, 0.018, GUN_DARK, [0, cy + t.r + 0.006, zc - 0.03], undefined, 10), // elevation turret
        cyl(0.011, 0.011, 0.016, GUN_DARK, [t.r + 0.006, cy, zc - 0.03], [0, 0, Math.PI / 2], 10), // windage
        cyl(0.012, 0.012, 0.014, GUN_METAL, [-t.r - 0.005, cy, zc + 0.03], [0, 0, Math.PI / 2], 10), // parallax dial
      ];
      if (optic === "ballistic") extra.push(box(0.034, 0.026, 0.09, GUN_METAL, [0, cy + t.r + 0.014, zc - t.len * 0.28])); // rangefinder box
      return [mount, ...tubeGeo, ...extra];
    }
    default:
      return [mount, ...tubeGeo];
  }
}

const gunCache = new Map<string, Geo>();

/**
 * Painted gun body in gun space (+Z toward the muzzle), built for the fitted
 * optic: iron sights exist only with optic="iron" (otherwise folded backups
 * lie flat so nothing pokes into the lens); bare=true omits the optic
 * housing because the first-person hollow optic group replaces it.
 */
export function gunGeometry(id: WeaponId, optic: OpticId = "iron", bare = false, noParts = false, muzzleSlot: MuzzleSlot = "standard", magSlot: MagSlot = "standard"): Geo {
  const key = `${id}|${optic}|${bare ? 1 : 0}|${noParts ? 1 : 0}|${muzzleSlot}|${magSlot}`;
  let g = gunCache.get(key);
  if (g) return g;
  const x90: V3 = [Math.PI / 2, 0, 0];
  const sight = GUN_SIGHTS[id];
  const irons = optic === "iron";
  const top: Geo[] = irons ? [] : foldedBuis(sight.railY, sight.opticZ - 0.035, sight.opticZ + 0.035);
  if (!bare && !irons) {
    top.push(...opticHousing(sight.railY, sight.opticZ, optic));
  }
  if (id === "rifle") {
    g = merge([
      box(0.075, 0.11, 0.42, GUN_DARK, [0, 0, 0]),
      box(0.085, 0.085, 0.25, 0x6e6248, [0, 0.005, 0.32]),
      cyl(0.019, 0.019, 0.2, GUN_METAL, [0, 0.015, 0.52], x90),
      cyl(0.03, 0.03, 0.07, GUN_DARK, [0, 0.015, 0.635], x90),
      ...(noParts ? [] : [box(0.055, 0.2, 0.09, GUN_METAL, [0, -0.135, 0.085], [-0.28, 0, 0])]),
      box(0.05, 0.13, 0.06, GUN_DARK, [0, -0.105, -0.11], [0.3, 0, 0]),
      box(0.06, 0.085, 0.2, 0x6e6248, [0, -0.01, -0.3]),
      box(0.066, 0.15, 0.045, GUN_DARK, [0, -0.035, -0.41]),
      box(0.05, 0.028, 0.09, GUN_METAL, [0, 0.068, 0]),
      ...top,
      ...(irons
        ? [
            box(0.012, 0.042, 0.028, GUN_METAL, [0.027, 0.098, -0.01]),
            box(0.012, 0.042, 0.028, GUN_METAL, [-0.027, 0.098, -0.01]),
            box(0.01, 0.062, 0.016, GUN_METAL, [0, 0.084, 0.42]),
          ]
        : []),
    ]);
  } else if (id === "smg") {
    g = merge([
      box(0.08, 0.13, 0.34, GUN_DARK, [0, 0, 0]),
      box(0.07, 0.08, 0.14, 0x4a5058, [0, 0.005, 0.24]),
      cyl(0.022, 0.022, 0.14, GUN_METAL, [0, 0.015, 0.39], x90),
      ...(noParts ? [] : [box(0.055, 0.22, 0.07, GUN_METAL, [0, -0.15, 0.08])]),
      box(0.05, 0.13, 0.06, GUN_DARK, [0, -0.11, -0.1], [0.3, 0, 0]),
      box(0.045, 0.05, 0.2, GUN_METAL, [0, 0.01, -0.26]),
      box(0.05, 0.13, 0.04, GUN_DARK, [0, -0.02, -0.37]),
      box(0.045, 0.025, 0.07, GUN_METAL, [0, 0.072, 0]),
      ...top,
      ...(irons
        ? [
            box(0.011, 0.04, 0.024, GUN_METAL, [0.024, 0.102, -0.008]),
            box(0.011, 0.04, 0.024, GUN_METAL, [-0.024, 0.102, -0.008]),
            box(0.01, 0.055, 0.015, GUN_METAL, [0, 0.09, 0.3]),
          ]
        : []),
    ]);
  } else if (id === "shotgun") {
    g = merge([
      box(0.09, 0.12, 0.36, GUN_DARK, [0, 0, 0]),
      cyl(0.034, 0.034, 0.4, GUN_METAL, [0, 0.025, 0.38], x90),
      box(0.08, 0.07, 0.22, GUN_DARK, [0, -0.03, 0.29]),
      ...(noParts ? [] : [cyl(0.11, 0.11, 0.09, GUN_METAL, [0, -0.14, 0.07], [0, 0, Math.PI / 2], 12)]),
      box(0.05, 0.13, 0.065, GUN_DARK, [0, -0.11, -0.12], [0.3, 0, 0]),
      box(0.065, 0.11, 0.24, GUN_DARK, [0, -0.02, -0.3]),
      box(0.045, 0.025, 0.07, GUN_METAL, [0, 0.067, 0.02]),
      ...top,
      ...(irons
        ? [
            box(0.011, 0.04, 0.024, GUN_METAL, [0.024, 0.097, 0.012]),
            box(0.011, 0.04, 0.024, GUN_METAL, [-0.024, 0.097, 0.012]),
            box(0.012, 0.052, 0.014, GUN_METAL, [0, 0.089, 0.54]),
          ]
        : []),
    ]);
  } else if (id === "ak762") {
    g = merge([
      box(0.07, 0.1, 0.4, GUN_DARK, [0, 0, 0]),
      box(0.075, 0.075, 0.22, GUN_WOOD, [0, -0.005, 0.28]),
      box(0.05, 0.04, 0.24, GUN_WOOD, [0, 0.042, 0.3]),
      cyl(0.017, 0.017, 0.22, GUN_METAL, [0, 0.015, 0.51], x90),
      box(0.03, 0.045, 0.07, GUN_METAL, [0, 0.015, 0.63], [-0.35, 0, 0]),
      box(0.05, 0.055, 0.1, GUN_METAL, [0, -0.065, 0.09]),
      ...(noParts ? [] : [
        box(0.052, 0.11, 0.075, GUN_METAL, [0, -0.13, 0.105], [-0.2, 0, 0]),
        box(0.052, 0.1, 0.075, GUN_METAL, [0, -0.21, 0.135], [-0.42, 0, 0]),
      ]),
      box(0.05, 0.125, 0.065, GUN_WOOD, [0, -0.105, -0.12], [0.32, 0, 0]),
      box(0.062, 0.09, 0.22, GUN_WOOD, [0, -0.02, -0.31], [-0.1, 0, 0]),
      box(0.05, 0.028, 0.09, GUN_METAL, [0, 0.066, 0]),
      ...top,
      ...(irons ? ironSet(sight) : []),
    ]);
  } else if (id === "st77") {
    const olive = 0x4a5138;
    g = merge([
      box(0.075, 0.11, 0.5, olive, [0, 0, 0.02]),
      box(0.07, 0.08, 0.26, GUN_DARK, [0, 0, 0.3]),
      box(0.05, 0.015, 0.3, GUN_DARK, [0, -0.072, 0.26]),
      cyl(0.018, 0.018, 0.24, GUN_METAL, [0, 0.02, 0.5], x90),
      cyl(0.028, 0.028, 0.08, GUN_DARK, [0, 0.02, 0.62], x90),
      box(0.045, 0.11, 0.055, GUN_DARK, [0, -0.1, 0.38], [0.5, 0, 0]),
      box(0.05, 0.06, 0.09, olive, [0, -0.07, -0.19]),
      ...(noParts ? [] : [box(0.055, 0.17, 0.08, GUN_METAL, [0, -0.175, -0.2], [0.12, 0, 0])]),
      box(0.05, 0.13, 0.06, GUN_DARK, [0, -0.11, -0.07], [0.3, 0, 0]),
      box(0.055, 0.02, 0.12, GUN_METAL, [0, -0.075, -0.02]),
      box(0.072, 0.125, 0.045, GUN_DARK, [0, -0.01, -0.32]),
      box(0.05, 0.026, 0.34, GUN_METAL, [0, 0.068, 0.05]),
      ...top,
      ...(irons ? ironSet(sight) : []),
    ]);
  } else if (id === "mcx13") {
    g = merge([
      box(0.065, 0.095, 0.38, GUN_DARK, [0, 0, 0]),
      box(0.06, 0.07, 0.3, GUN_METAL, [0, 0.005, 0.3]),
      box(0.066, 0.02, 0.05, GUN_DARK, [0, 0.005, 0.24]),
      box(0.066, 0.02, 0.05, GUN_DARK, [0, 0.005, 0.34]),
      box(0.066, 0.02, 0.05, GUN_DARK, [0, 0.005, 0.44]),
      cyl(0.016, 0.016, 0.18, GUN_METAL, [0, 0.015, 0.51], x90),
      cyl(0.026, 0.026, 0.07, GUN_DARK, [0, 0.015, 0.62], x90),
      box(0.05, 0.05, 0.09, GUN_METAL, [0, -0.06, 0.07]),
      ...(noParts ? [] : [box(0.05, 0.155, 0.07, GUN_METAL, [0, -0.135, 0.085], [-0.18, 0, 0])]),
      box(0.045, 0.125, 0.06, GUN_DARK, [0, -0.105, -0.11], [0.3, 0, 0]),
      box(0.04, 0.018, 0.1, GUN_METAL, [0, -0.07, -0.02]),
      box(0.03, 0.025, 0.16, GUN_METAL, [0, -0.01, -0.27]),
      box(0.028, 0.025, 0.12, GUN_METAL, [0, -0.045, -0.36], [-0.2, 0, 0]),
      box(0.045, 0.11, 0.035, GUN_DARK, [0, -0.055, -0.42]),
      box(0.04, 0.024, 0.08, GUN_METAL, [0, 0.06, 0]),
      ...top,
      ...(irons ? ironSet(sight) : []),
    ]);
  } else if (id === "vx45") {
    g = merge([
      box(0.075, 0.12, 0.3, GUN_DARK, [0, 0, -0.02]),
      box(0.06, 0.22, 0.09, GUN_METAL, [0, -0.13, 0.14]),
      box(0.07, 0.09, 0.16, GUN_DARK, [0, 0.01, 0.18]),
      cyl(0.02, 0.02, 0.16, GUN_METAL, [0, 0.015, 0.3], x90),
      cyl(0.028, 0.028, 0.06, GUN_DARK, [0, 0.015, 0.41], x90),
      ...(noParts ? [] : [box(0.046, 0.2, 0.062, GUN_METAL, [0, -0.21, 0.175], [-0.28, 0, 0])]),
      box(0.05, 0.13, 0.06, GUN_DARK, [0, -0.11, -0.12], [0.3, 0, 0]),
      box(0.05, 0.02, 0.1, GUN_METAL, [0, -0.065, -0.03]),
      box(0.05, 0.07, 0.2, GUN_METAL, [0, 0.01, -0.26]),
      box(0.055, 0.12, 0.04, GUN_DARK, [0, -0.01, -0.37]),
      box(0.045, 0.025, 0.07, GUN_METAL, [0, 0.072, -0.02]),
      ...top,
      ...(irons ? ironSet(sight) : []),
    ]);
  } else if (id === "pp41") {
    g = merge([
      box(0.07, 0.1, 0.36, GUN_DARK, [0, 0, 0]),
      cyl(0.045, 0.045, 0.3, GUN_METAL, [0, 0.015, 0.33], x90, 12),
      cyl(0.049, 0.049, 0.014, GUN_DARK, [0, 0.015, 0.25], x90, 12),
      cyl(0.049, 0.049, 0.014, GUN_DARK, [0, 0.015, 0.34], x90, 12),
      cyl(0.049, 0.049, 0.014, GUN_DARK, [0, 0.015, 0.43], x90, 12),
      cyl(0.018, 0.018, 0.08, GUN_METAL, [0, 0.015, 0.52], x90),
      box(0.06, 0.07, 0.12, GUN_METAL, [0, -0.055, 0.05]),
      ...(noParts ? [] : [
        cyl(0.11, 0.11, 0.085, GUN_METAL, [0, -0.17, 0.05], [0, 0, Math.PI / 2], 16),
        cyl(0.04, 0.04, 0.1, GUN_DARK, [0, -0.17, 0.05], [0, 0, Math.PI / 2], 10),
      ]),
      box(0.05, 0.125, 0.065, GUN_WOOD, [0, -0.105, -0.12], [0.3, 0, 0]),
      box(0.065, 0.1, 0.22, GUN_WOOD, [0, -0.03, -0.3], [-0.12, 0, 0]),
      box(0.05, 0.028, 0.08, GUN_METAL, [0, 0.064, 0]),
      ...top,
      ...(irons ? ironSet(sight) : []),
    ]);
  } else if (id === "mp46") {
    g = merge([
      box(0.07, 0.11, 0.3, GUN_DARK, [0, 0, 0]),
      box(0.065, 0.07, 0.16, GUN_METAL, [0, 0, 0.17]),
      cyl(0.016, 0.016, 0.14, GUN_METAL, [0, 0.012, 0.24], x90),
      cyl(0.026, 0.026, 0.06, GUN_DARK, [0, 0.012, 0.35], x90),
      box(0.042, 0.11, 0.05, GUN_DARK, [0, -0.09, 0.2], [0.55, 0, 0]),
      ...(noParts ? [] : [box(0.05, 0.21, 0.068, GUN_DARK, [0, -0.165, -0.09], [0.25, 0, 0])]),
      box(0.045, 0.05, 0.16, GUN_METAL, [0, 0.005, -0.22]),
      box(0.05, 0.1, 0.035, GUN_DARK, [0, -0.005, -0.31]),
      box(0.04, 0.024, 0.07, GUN_METAL, [0, 0.068, 0]),
      ...top,
      ...(irons ? ironSet(sight) : []),
    ]);
  } else if (id === "hdr50") {
    g = merge([
      box(0.085, 0.13, 0.5, GUN_DARK, [0, 0, 0.02]),
      cyl(0.034, 0.034, 0.5, GUN_METAL, [0, 0.03, 0.55], x90, 12),
      cyl(0.039, 0.039, 0.02, GUN_DARK, [0, 0.03, 0.45], x90, 12),
      cyl(0.039, 0.039, 0.02, GUN_DARK, [0, 0.03, 0.6], x90, 12),
      cyl(0.039, 0.039, 0.02, GUN_DARK, [0, 0.03, 0.75], x90, 12),
      box(0.07, 0.075, 0.15, GUN_DARK, [0, 0.03, 0.88]),
      box(0.078, 0.018, 0.035, GUN_METAL, [0, 0.03, 0.85]),
      box(0.078, 0.018, 0.035, GUN_METAL, [0, 0.03, 0.92]),
      box(0.06, 0.05, 0.1, GUN_METAL, [0, -0.065, 0.12]),
      ...(noParts ? [] : [box(0.062, 0.185, 0.11, GUN_METAL, [0, -0.16, 0.12])]),
      ...(noParts ? [] : [
        cyl(0.012, 0.012, 0.07, GUN_METAL, [0.075, 0.03, -0.03], [0, 0, Math.PI / 2], 8),
        ball(0.023, GUN_DARK, [0.115, 0.03, -0.03]),
      ]),
      box(0.07, 0.05, 0.18, GUN_DARK, [0, 0.055, -0.3]),
      box(0.075, 0.11, 0.2, GUN_DARK, [0, -0.035, -0.4], [-0.08, 0, 0]),
      box(0.08, 0.14, 0.045, GUN_DARK, [0, -0.04, -0.52]),
      box(0.02, 0.09, 0.03, GUN_METAL, [0.048, -0.03, 0.48], [0.25, 0, 0.15]),
      box(0.02, 0.09, 0.03, GUN_METAL, [-0.048, -0.03, 0.48], [0.25, 0, -0.15]),
      box(0.05, 0.025, 0.3, GUN_METAL, [0, 0.072, 0.05]),
      ...top,
      ...(irons ? ironSet(sight) : []),
    ]);
  } else if (id === "mk14") {
    const chassis = 0x39402f;
    g = merge([
      box(0.07, 0.1, 0.55, chassis, [0, 0, 0.05]),
      box(0.075, 0.06, 0.24, GUN_DARK, [0, 0.03, 0.35]),
      box(0.08, 0.015, 0.04, GUN_METAL, [0, 0.065, 0.28]),
      box(0.08, 0.015, 0.04, GUN_METAL, [0, 0.065, 0.36]),
      box(0.08, 0.015, 0.04, GUN_METAL, [0, 0.065, 0.44]),
      cyl(0.019, 0.019, 0.3, GUN_METAL, [0, 0.025, 0.55], x90),
      cyl(0.03, 0.03, 0.09, GUN_DARK, [0, 0.025, 0.74], x90),
      box(0.05, 0.055, 0.1, GUN_METAL, [0, -0.065, 0.1]),
      ...(noParts ? [] : [box(0.052, 0.165, 0.075, GUN_METAL, [0, -0.145, 0.1])]),
      ...(noParts ? [] : [
        cyl(0.011, 0.011, 0.06, GUN_METAL, [0.07, 0.015, -0.04], [0, 0, Math.PI / 2], 8),
        ball(0.02, GUN_DARK, [0.105, 0.015, -0.04]),
      ]),
      box(0.048, 0.125, 0.06, GUN_DARK, [0, -0.105, -0.13], [0.3, 0, 0]),
      box(0.07, 0.1, 0.2, chassis, [0, -0.05, -0.4], [-0.12, 0, 0]),
      box(0.065, 0.035, 0.16, GUN_DARK, [0, 0.035, -0.38]),
      box(0.045, 0.024, 0.36, GUN_METAL, [0, 0.062, 0.08]),
      ...top,
      ...(irons ? ironSet(sight) : []),
    ]);
  } else if (id === "m870") {
    g = merge([
      box(0.075, 0.1, 0.34, GUN_DARK, [0, 0, -0.02]),
      cyl(0.032, 0.032, 0.42, GUN_METAL, [0, 0.03, 0.4], x90),
      cyl(0.026, 0.026, 0.4, GUN_METAL, [0, -0.015, 0.38], x90),
      box(0.06, 0.015, 0.3, GUN_DARK, [0, 0.065, 0.4]),
      ...(noParts ? [] : [cyl(0.042, 0.042, 0.17, GUN_DARK, [0, -0.015, 0.34], x90, 12)]),
      box(0.048, 0.12, 0.06, GUN_DARK, [0, -0.105, -0.15], [0.3, 0, 0]),
      box(0.065, 0.1, 0.22, GUN_DARK, [0, -0.04, -0.33], [-0.18, 0, 0]),
      box(0.045, 0.025, 0.07, GUN_METAL, [0, 0.062, -0.02]),
      ...top,
      ...(irons ? ironSet(sight) : []),
    ]);
  } else if (id === "pk249") {
    const saw = 0x454a38;
    g = merge([
      box(0.11, 0.14, 0.55, saw, [0, 0, 0.02]),
      box(0.1, 0.06, 0.3, GUN_DARK, [0, 0.095, 0.05]),
      box(0.115, 0.04, 0.12, GUN_METAL, [0.02, 0.03, 0.08]),
      cyl(0.024, 0.024, 0.3, GUN_METAL, [0, 0.02, 0.52], x90),
      cyl(0.034, 0.034, 0.09, GUN_DARK, [0, 0.02, 0.7], x90),
      box(0.13, 0.05, 0.2, GUN_METAL, [0, -0.095, 0.12]),
      ...(noParts ? [] : [
        box(0.14, 0.17, 0.24, saw, [0, -0.185, 0.12]),
        box(0.145, 0.03, 0.245, GUN_DARK, [0, -0.105, 0.12]),
      ]),
      ...(irons ? [
        box(0.02, 0.055, 0.025, GUN_METAL, [0.06, 0.155, 0.18]),
        box(0.02, 0.055, 0.025, GUN_METAL, [-0.06, 0.155, 0.18]),
        box(0.16, 0.02, 0.03, GUN_METAL, [0, 0.185, 0.18]),
      ] : []),
      box(0.018, 0.11, 0.025, GUN_METAL, [0.055, -0.13, 0.42], [0.5, 0, 0.25]),
      box(0.018, 0.11, 0.025, GUN_METAL, [-0.055, -0.13, 0.42], [0.5, 0, -0.25]),
      box(0.05, 0.13, 0.06, GUN_DARK, [0, -0.12, -0.08], [0.3, 0, 0]),
      box(0.09, 0.12, 0.2, saw, [0, -0.02, -0.38], [-0.08, 0, 0]),
      box(0.095, 0.14, 0.04, GUN_DARK, [0, -0.02, -0.49]),
      box(0.05, 0.024, 0.09, GUN_METAL, [0, 0.082, 0.03]),
      ...top,
      ...(irons ? ironSet(sight) : []),
    ]);
  } else if (id === "p9x") {
    g = merge([
      box(0.045, 0.05, 0.2, 0x2c2f33, [0, -0.03, 0.02]),
      box(0.04, 0.02, 0.1, GUN_DARK, [0, -0.065, 0.08]),
      cyl(0.014, 0.014, 0.07, GUN_METAL, [0, 0.018, 0.16], x90),
      box(0.042, 0.045, 0.06, 0x2c2f33, [0, -0.075, -0.05]),
      ...(noParts ? [] : [box(0.048, 0.045, 0.23, GUN_METAL, [0, 0.03, 0.02])]),
      ...(noParts ? [] : [box(0.046, 0.13, 0.062, 0x2c2f33, [0, -0.115, -0.055], [0.25, 0, 0])]),
      ...top,
      ...(irons
        ? [
            box(0.008, 0.032, 0.012, GUN_METAL, [0, 0.068, 0.2]),
            ball(0.006, 0x86ff9d, [0, 0.082, 0.202]),
            box(0.04, 0.026, 0.018, GUN_METAL, [0, 0.062, -0.085]),
            ball(0.006, 0x86ff9d, [0.012, 0.064, -0.096]),
            ball(0.006, 0x86ff9d, [-0.012, 0.064, -0.096]),
          ]
        : []),
    ]);
  } else {
    g = merge([
      box(0.07, 0.085, 0.62, GUN_WOOD, [0, -0.02, 0.08]),
      box(0.065, 0.13, 0.27, GUN_WOOD, [0, -0.055, -0.32], [-0.12, 0, 0]),
      box(0.06, 0.06, 0.3, GUN_METAL, [0, 0.04, 0.02]),
      cyl(0.017, 0.017, 0.58, GUN_METAL, [0, 0.03, 0.66], x90),
      cyl(0.012, 0.012, 0.1, GUN_METAL, [-0.07, 0.02, -0.04], [0, 0, Math.PI / 2]),
      ball(0.025, GUN_METAL, [-0.125, 0.02, -0.04]),
      ...top,
      ...(irons
        ? [
            box(0.012, 0.05, 0.014, GUN_METAL, [0, 0.09, 0.5]),
            box(0.032, 0.03, 0.02, GUN_METAL, [0, 0.085, -0.08]),
          ]
        : []),
    ]);
  }
  const extras: Geo[] = [];
  if (muzzleSlot !== "standard") extras.push(...muzzleDevice(id, muzzleSlot));
  if (magSlot === "extended_mag") {
    const ext = MAG_EXT[id];
    if (ext) extras.push(box(ext.size[0], ext.size[1], ext.size[2], GUN_METAL, ext.pos, ext.rot));
    if (noParts) {
      // the first-person body omits the magazine (an animated part normally supplies
      // it); bake the base mag in so the extended magazine is complete on screen
      const part = gunParts(id, optic).mag;
      if (part) {
        const g = part.geo.clone();
        const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(part.rot?.[0] ?? 0, part.rot?.[1] ?? 0, part.rot?.[2] ?? 0));
        m.setPosition(part.pos[0], part.pos[1], part.pos[2]);
        g.applyMatrix4(m);
        extras.push(g);
      }
    }
  }
  if (magSlot === "fast_hands") {
    const gp = GRIP_SLEEVE[id];
    if (gp) extras.push(box(0.056, 0.1, 0.072, 0x8a7a5c, gp, [0.3, 0, 0]));
  }
  if (extras.length) g = merge([g, ...extras]);
  markSharedGeometry(g);
  gunCache.set(key, g);
  return g;
}

/** Barrel-axis height per weapon (for muzzle-device placement). */
const MUZZLE_Y: Partial<Record<WeaponId, number>> = {
  rifle: 0.015, smg: 0.015, shotgun: 0.03, sniper: 0.03,
  ak762: 0.015, st77: 0.02, mcx13: 0.015, vx45: 0.015, pp41: 0.015, mp46: 0.012,
  mk14: 0.025, hdr50: 0.03, m870: 0.03, pk249: 0.02, p9x: 0.018,
};

/** Suppressor tube / ported compensator fitted at the muzzle tip. */
function muzzleDevice(id: WeaponId, slot: MuzzleSlot): Geo[] {
  const y = MUZZLE_Y[id] ?? 0.02;
  const z = MUZZLE_Z[id];
  const x90: V3 = [Math.PI / 2, 0, 0];
  if (slot === "suppressor") {
    return [
      cyl(0.033, 0.03, 0.24, GUN_DARK, [0, y, z + 0.08], x90, 12),
      cyl(0.037, 0.037, 0.03, GUN_METAL, [0, y, z + 0.185], x90, 12),
    ];
  }
  return [
    cyl(0.03, 0.03, 0.1, GUN_DARK, [0, y, z + 0.03], x90, 10),
    box(0.05, 0.014, 0.024, GUN_METAL, [0.032, y, z + 0.055]),
    box(0.05, 0.014, 0.024, GUN_METAL, [-0.032, y, z + 0.055]),
    box(0.014, 0.05, 0.024, GUN_METAL, [0, y + 0.032, z + 0.055]),
  ];
}

/** Static extended-magazine extension blocks (third-person / baked bodies). */
const MAG_EXT: Partial<Record<WeaponId, { pos: V3; size: [number, number, number]; rot?: V3 }>> = {
  rifle: { pos: [0, -0.245, 0.098], size: [0.057, 0.075, 0.092], rot: [-0.28, 0, 0] },
  smg: { pos: [0, -0.275, 0.08], size: [0.057, 0.075, 0.072] },
  shotgun: { pos: [0, -0.265, 0.07], size: [0.17, 0.07, 0.18] },
  ak762: { pos: [0, -0.265, 0.145], size: [0.054, 0.08, 0.078], rot: [-0.45, 0, 0] },
  st77: { pos: [0, -0.27, -0.21], size: [0.057, 0.07, 0.082], rot: [0.12, 0, 0] },
  mcx13: { pos: [0, -0.225, 0.102], size: [0.052, 0.07, 0.072], rot: [-0.18, 0, 0] },
  vx45: { pos: [0, -0.305, 0.205], size: [0.048, 0.08, 0.064], rot: [-0.28, 0, 0] },
  pp41: { pos: [0, -0.305, 0.05], size: [0.18, 0.07, 0.19] },
  mp46: { pos: [0, -0.29, -0.058], size: [0.056, 0.07, 0.08], rot: [0.25, 0, 0] },
  mk14: { pos: [0, -0.245, 0.1], size: [0.054, 0.07, 0.077] },
  hdr50: { pos: [0, -0.27, 0.12], size: [0.064, 0.07, 0.112] },
  pk249: { pos: [0, -0.295, 0.12], size: [0.145, 0.07, 0.245] },
  p9x: { pos: [0, -0.2, -0.038], size: [0.05, 0.065, 0.07], rot: [0.25, 0, 0] },
};

/** Fast-hands tape/ergo grip sleeves (skipped where the grip itself is the mag). */
const GRIP_SLEEVE: Partial<Record<WeaponId, V3>> = {
  rifle: [0, -0.105, -0.11], smg: [0, -0.11, -0.1], shotgun: [0, -0.11, -0.12],
  ak762: [0, -0.105, -0.12], st77: [0, -0.11, -0.07], mcx13: [0, -0.105, -0.11],
  vx45: [0, -0.11, -0.12], pp41: [0, -0.105, -0.12], mk14: [0, -0.105, -0.13],
  m870: [0, -0.105, -0.15], pk249: [0, -0.12, -0.08],
};

/* ------------------------------------------------------- animated parts */

export interface GunPart {
  /** merged geometry centred on the part origin */
  geo: Geo;
  /** placement in gun space */
  pos: V3;
  rot?: V3;
}

export interface WeaponParts {
  mag?: GunPart;
  bolt?: GunPart;
  pump?: GunPart;
  slide?: GunPart;
}

const partsCache = new Map<string, WeaponParts>();

/**
 * Articulated first-person parts for the new roster (older guns keep their
 * baked-in magazines). The view-model mounts these as named child meshes
 * (magMesh/boltMesh/pumpMesh/slideMesh) and animates them for reloads,
 * pump/bolt cycling and slide blowback; third-person models use the static
 * equivalents baked into gunGeometry instead.
 */
export function gunParts(id: WeaponId, optic: OpticId): WeaponParts {
  const key = `${id}|${optic}`;
  const hit = partsCache.get(key);
  if (hit) return hit;
  const x90: V3 = [Math.PI / 2, 0, 0];
  let parts: WeaponParts = {};
  switch (id) {
    case "ak762":
      parts = {
        mag: {
          geo: merge([
            box(0.052, 0.11, 0.075, GUN_METAL, [0, 0, 0], [-0.2, 0, 0]),
            box(0.052, 0.1, 0.075, GUN_METAL, [0, -0.085, 0.03], [-0.42, 0, 0]),
            box(0.056, 0.025, 0.08, GUN_DARK, [0, -0.165, 0.058], [-0.55, 0, 0]),
          ]),
          pos: [0, -0.13, 0.105],
        },
      };
      break;
    case "st77":
      parts = {
        mag: {
          geo: merge([
            box(0.055, 0.17, 0.08, GUN_METAL, [0, 0, 0]),
            box(0.06, 0.025, 0.085, GUN_DARK, [0, -0.095, 0]),
          ]),
          pos: [0, -0.175, -0.2],
          rot: [0.12, 0, 0],
        },
      };
      break;
    case "mcx13":
      parts = {
        mag: {
          geo: merge([
            box(0.05, 0.155, 0.07, GUN_METAL, [0, 0, 0], [-0.18, 0, 0]),
            box(0.054, 0.024, 0.075, GUN_DARK, [0, -0.08, 0.014], [-0.18, 0, 0]),
          ]),
          pos: [0, -0.135, 0.085],
        },
      };
      break;
    case "vx45":
      parts = {
        mag: {
          geo: merge([
            box(0.046, 0.2, 0.062, GUN_METAL, [0, 0, 0], [-0.28, 0, 0]),
            box(0.05, 0.025, 0.066, GUN_DARK, [0, -0.1, 0.028], [-0.28, 0, 0]),
          ]),
          pos: [0, -0.21, 0.175],
        },
      };
      break;
    case "pp41":
      parts = {
        mag: {
          geo: merge([
            cyl(0.11, 0.11, 0.085, GUN_METAL, [0, 0, 0], [0, 0, Math.PI / 2], 16),
            cyl(0.085, 0.085, 0.095, GUN_DARK, [0, 0, 0], [0, 0, Math.PI / 2], 16),
            cyl(0.035, 0.035, 0.11, GUN_DARK, [0, 0, 0], [0, 0, Math.PI / 2], 10),
          ]),
          pos: [0, -0.17, 0.05],
        },
      };
      break;
    case "mp46":
      parts = {
        mag: {
          geo: merge([
            box(0.05, 0.21, 0.068, GUN_DARK, [0, 0, 0], [0.25, 0, 0]),
            box(0.056, 0.028, 0.078, GUN_METAL, [0, -0.105, 0.026], [0.25, 0, 0]),
          ]),
          pos: [0, -0.165, -0.09],
        },
      };
      break;
    case "hdr50":
      parts = {
        mag: {
          geo: merge([
            box(0.062, 0.185, 0.11, GUN_METAL, [0, 0, 0]),
            box(0.068, 0.025, 0.118, GUN_DARK, [0, -0.1, 0]),
          ]),
          pos: [0, -0.16, 0.12],
        },
        bolt: {
          geo: merge([
            cyl(0.012, 0.012, 0.07, GUN_METAL, [0, 0, 0], [0, 0, Math.PI / 2], 8),
            ball(0.023, GUN_DARK, [0.04, 0, 0]),
          ]),
          pos: [0.075, 0.03, -0.03],
        },
      };
      break;
    case "mk14":
      parts = {
        mag: {
          geo: merge([
            box(0.052, 0.165, 0.075, GUN_METAL, [0, 0, 0]),
            box(0.057, 0.024, 0.082, GUN_DARK, [0, -0.09, 0]),
          ]),
          pos: [0, -0.145, 0.1],
        },
        bolt: {
          geo: merge([
            cyl(0.011, 0.011, 0.06, GUN_METAL, [0, 0, 0], [0, 0, Math.PI / 2], 8),
            ball(0.02, GUN_DARK, [0.035, 0, 0]),
          ]),
          pos: [0.07, 0.015, -0.04],
        },
      };
      break;
    case "m870":
      parts = {
        pump: {
          geo: merge([
            cyl(0.042, 0.042, 0.17, GUN_DARK, [0, 0, 0], x90, 12),
            cyl(0.045, 0.045, 0.014, GUN_METAL, [0, 0, -0.05], x90, 12),
            cyl(0.045, 0.045, 0.014, GUN_METAL, [0, 0, 0], x90, 12),
            cyl(0.045, 0.045, 0.014, GUN_METAL, [0, 0, 0.05], x90, 12),
          ]),
          pos: [0, -0.015, 0.34],
        },
      };
      break;
    case "pk249":
      parts = {
        mag: {
          geo: merge([
            box(0.14, 0.17, 0.24, 0x454a38, [0, 0, 0]),
            box(0.145, 0.03, 0.245, GUN_DARK, [0, 0.08, 0]),
            box(0.02, 0.016, 0.17, 0x8a6a2f, [0.055, 0.12, -0.1], [0.45, 0, 0]),
            box(0.02, 0.016, 0.1, 0x8a6a2f, [0.04, 0.17, -0.2], [0.2, 0, 0]),
          ]),
          pos: [0, -0.185, 0.12],
        },
      };
      break;
    case "p9x": {
      const slideParts: Geo[] = [
        box(0.048, 0.045, 0.23, GUN_METAL, [0, 0, 0]),
        box(0.052, 0.04, 0.02, GUN_DARK, [0, 0, -0.085]),
        box(0.052, 0.04, 0.016, GUN_DARK, [0, 0, -0.065]),
        box(0.052, 0.04, 0.02, GUN_DARK, [0, 0, 0.085]),
      ];
      if (optic === "iron") {
        slideParts.push(
          box(0.008, 0.032, 0.012, GUN_METAL, [0, 0.038, 0.1]),
          ball(0.006, 0x86ff9d, [0, 0.052, 0.102]),
          box(0.04, 0.026, 0.018, GUN_METAL, [0, 0.032, -0.105]),
          ball(0.006, 0x86ff9d, [0.012, 0.034, -0.116]),
          ball(0.006, 0x86ff9d, [-0.012, 0.034, -0.116]),
        );
      }
      parts = {
        slide: { geo: merge(slideParts), pos: [0, 0.03, 0.02] },
        mag: {
          geo: merge([
            box(0.046, 0.13, 0.062, 0x2c2f33, [0, 0, 0], [0.25, 0, 0]),
            box(0.056, 0.026, 0.078, GUN_DARK, [0, -0.072, 0.018], [0.25, 0, 0]),
          ]),
          pos: [0, -0.115, -0.055],
        },
      };
      break;
    }
    case "rifle":
      parts = { mag: { geo: merge([box(0.055, 0.2, 0.09, GUN_METAL, [0, 0, 0], [-0.28, 0, 0])]), pos: [0, -0.135, 0.085] } };
      break;
    case "smg":
      parts = { mag: { geo: merge([box(0.055, 0.22, 0.07, GUN_METAL, [0, 0, 0])]), pos: [0, -0.15, 0.08] } };
      break;
    case "shotgun":
      parts = { mag: { geo: merge([cyl(0.11, 0.11, 0.09, GUN_METAL, [0, 0, 0], [0, 0, Math.PI / 2], 12)]), pos: [0, -0.14, 0.07] } };
      break;
    default:
      parts = {};
  }
  for (const part of Object.values(parts)) if (part) markSharedGeometry(part.geo);
  partsCache.set(key, parts);
  return parts;
}

/**
 * First-person hollow optic: open-ended tube / open frame + bezel rings +
 * tinted lens + glowing reticle quad, with the sightAnchor dead-centre in
 * the lens. The group origin sits on the weapon's rail top; the returned
 * anchor (in the group's local space) is what local.ts centres on screen
 * at the optic's eye relief. Iron returns an empty group anchored at the
 * front-post tip. Dual-mode optics also return an altAnchor and/or an
 * animated part (canted mini-sight anchor, flip-magnifier pivot, thermal
 * screen mesh) for local.ts to drive.
 */
export interface BuiltOptic {
  group: THREE.Group;
  sightAnchor: THREE.Object3D;
  /** toggled-mode anchor (canted dot); absent when both modes share the axis */
  altAnchor?: THREE.Object3D;
  /** flip-magnifier pivot group (rotated by local.ts during the flip) */
  flipPivot?: THREE.Group;
  /** magnified-mode reticle quad (flip hybrid); hidden until flipped in */
  hiReticle?: THREE.Mesh;
  /** primary reticle quad (flip hybrid low mode) */
  loReticle?: THREE.Mesh;
  /** thermal screen glass (htherm); material tint swaps with thermal state */
  screenMesh?: THREE.Mesh;
}

const opticCache = new Map<string, BuiltOptic>();

/** Optic builds are cached per (weapon, optic, style, dot color); callers get a clone. */
export function buildOptic(id: WeaponId, optic: OpticId, reticleStyle = 0, dotColor = "255,64,40"): BuiltOptic {
  const key = `${id}|${optic}|${reticleStyle}|${dotColor}`;
  const hit = opticCache.get(key);
  if (hit) {
    const group = hit.group.clone(true);
    // all driven parts must resolve inside the returned clone's hierarchy
    const out: BuiltOptic = {
      group,
      sightAnchor: (group.getObjectByName("sightAnchor") ?? hit.sightAnchor.clone()) as THREE.Object3D,
    };
    const alt = group.getObjectByName("altAnchor");
    if (alt) out.altAnchor = alt;
    const pivot = group.getObjectByName("flipPivot");
    if (pivot) out.flipPivot = pivot as THREE.Group;
    const hi = group.getObjectByName("hiReticle");
    if (hi) out.hiReticle = hi as THREE.Mesh;
    const lo = group.getObjectByName("loReticle");
    if (lo) out.loReticle = lo as THREE.Mesh;
    const screen = group.getObjectByName("screenMesh");
    if (screen) out.screenMesh = screen as THREE.Mesh;
    return out;
  }
  const built = buildOpticUncached(id, optic, reticleStyle, dotColor);
  built.group.traverse((object) => {
    if (object instanceof THREE.Mesh) markSharedGeometry(object.geometry);
  });
  opticCache.set(key, built);
  return built;
}

function buildOpticUncached(id: WeaponId, optic: OpticId, reticleStyle = 0, dotColor = "255,64,40"): BuiltOptic {
  const group = new THREE.Group();
  const sight = GUN_SIGHTS[id];
  const sightAnchor = new THREE.Object3D();
  sightAnchor.name = "sightAnchor";
  if (optic === "iron") {
    sightAnchor.position.set(sight.iron[0], sight.iron[1], sight.iron[2]);
    group.add(sightAnchor);
    return { group, sightAnchor };
  }
  const t = OPTIC_TUBES[optic];
  const cy = t.lift;
  group.position.set(0, sight.railY, sight.opticZ);
  const housingMat = new THREE.MeshStandardMaterial({ color: 0x1b1e22, roughness: 0.45, metalness: 0.65 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0x2a2f36, roughness: 0.35, metalness: 0.75 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x15181c, roughness: 0.5, metalness: 0.6, side: THREE.DoubleSide });
  const rubberMat = new THREE.MeshStandardMaterial({ color: 0x101114, roughness: 0.9, metalness: 0.1 });
  const mountH = Math.max(0.008, cy - t.r * 0.35);
  const mount = new THREE.Mesh(new THREE.BoxGeometry(0.026, mountH, Math.min(0.075, t.len * 0.55)), housingMat);
  mount.position.set(0, mountH / 2, 0);
  group.add(mount);

  const out: BuiltOptic = { group, sightAnchor };
  const retKind = OPTICS[optic].retKind;
  const addBox = (w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    group.add(m);
    return m;
  };
  const addTube = (r: number, len: number, x: number, y: number, z: number, parent: THREE.Object3D = group) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 0.96, len, 12, 1, true), darkMat);
    m.rotation.x = Math.PI / 2;
    m.position.set(x, y, z);
    parent.add(m);
    return m;
  };
  const addRing = (r: number, x: number, y: number, z: number, parent: THREE.Object3D = group) => {
    const m = new THREE.Mesh(new THREE.TorusGeometry(r, 0.0032, 8, 24), rimMat);
    m.position.set(x, y, z);
    parent.add(m);
    return m;
  };
  const addLens = (r: number, z: number, tint = 0x9fd0ff, opacity = 0.1) => {
    const m = new THREE.Mesh(
      new THREE.CircleGeometry(r * 0.94, 24),
      new THREE.MeshBasicMaterial({ color: tint, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide }),
    );
    m.position.set(0, cy, z);
    m.renderOrder = 5;
    group.add(m);
    return m;
  };
  const addReticle = (kind: string, size: number, z: number, parent: THREE.Object3D = group, y = cy) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(size, size),
      new THREE.MeshBasicMaterial({
        map: Tex.reticleTexture(kind, reticleStyle, dotColor),
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }),
    );
    m.rotation.y = Math.PI;
    m.position.set(0, y, z);
    m.renderOrder = 6;
    parent.add(m);
    return m;
  };
  const addTurret = (x: number, y: number, z: number, rx: number, rz: number, r = 0.01) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 0.014, 12), housingMat);
    m.rotation.set(rx, 0, rz);
    m.position.set(x, y, z);
    group.add(m);
    return m;
  };

  switch (optic) {
    case "micro": { // open arched frame + crystal pane + crisp dot
      addBox(0.005, t.r * 1.75, t.len, housingMat, t.r, cy, 0);
      addBox(0.005, t.r * 1.75, t.len, housingMat, -t.r, cy, 0);
      addBox(t.r * 2.1, 0.006, t.len, housingMat, 0, cy + t.r * 0.88, 0);
      addBox(t.r * 2.1, 0.007, t.len * 0.8, housingMat, 0, cy - t.r * 0.8, 0);
      addLens(t.r * 0.92, -t.len * 0.1, 0xbfe0ff, 0.07);
      addReticle(retKind, t.r * 1.85, -t.len * 0.05);
      break;
    }
    case "tube": { // closed cylinder + turrets, tinted lens
      addTube(t.r, t.len, 0, cy, 0);
      addRing(t.r, 0, cy, t.len / 2);
      addRing(t.r * 0.96, 0, cy, -t.len / 2);
      addTurret(t.r + 0.005, cy, 0, 0, Math.PI / 2);
      addTurret(0, cy + t.r + 0.004, 0, 0, 0);
      addLens(t.r * 0.94, -t.len * 0.16, 0x8fb8d8, 0.13);
      addReticle(retKind, t.r * 1.85, -t.len * 0.1);
      break;
    }
    case "holo": case "flip": { // rugged box shroud; flip adds rear magnifier on a side pivot
      const w = t.r * 2.1, h = t.r * 1.9;
      addBox(w, 0.007, t.len, housingMat, 0, cy + h / 2, 0);
      addBox(w, 0.007, t.len, housingMat, 0, cy - h / 2, 0);
      addBox(0.007, h, t.len, housingMat, w / 2, cy, 0);
      addBox(0.007, h, t.len, housingMat, -w / 2, cy, 0);
      addBox(w * 0.55, 0.013, t.len * 0.5, rimMat, w * 0.22, cy + h / 2 + 0.008, 0); // battery hood
      addLens(t.r * 0.95, -t.len * 0.18, 0xa8d4ff, 0.08);
      const lo = addReticle(retKind, t.r * 1.9, -t.len * 0.08);
      if (optic === "flip") {
        lo.name = "loReticle";
        out.loReticle = lo;
        const pivot = new THREE.Group();
        pivot.position.set(-0.052, cy, t.len / 2 + 0.012); // screen-right rear hinge (gun -X)
        group.add(pivot);
        pivot.name = "flipPivot";
        out.flipPivot = pivot;
        const magTube = addTube(0.021, 0.07, 0.052, 0, 0.035, pivot);
        magTube.position.set(0.052, 0, 0.035);
        const magLens = new THREE.Mesh(
          new THREE.CircleGeometry(0.019, 20),
          new THREE.MeshBasicMaterial({ color: 0x9fd0ff, transparent: true, opacity: 0.1, depthWrite: false, side: THREE.DoubleSide }),
        );
        magLens.position.set(0.052, 0, 0.012);
        magLens.renderOrder = 5;
        pivot.add(magLens);
        const hi = new THREE.Mesh(
          new THREE.PlaneGeometry(0.04, 0.04),
          new THREE.MeshBasicMaterial({ map: Tex.reticleTexture("mil", reticleStyle, dotColor), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }),
        );
        hi.rotation.y = Math.PI;
        hi.position.set(0.052, 0, 0.02);
        hi.renderOrder = 6;
        hi.visible = false;
        pivot.add(hi);
        hi.name = "hiReticle";
        out.hiReticle = hi;
      }
      break;
    }
    case "eagle": { // prism scope: beveled hood over a hollow tube, chevron reticle
      addTube(t.r, t.len, 0, cy, 0);
      addRing(t.r, 0, cy, t.len / 2);
      addRing(t.r * 0.96, 0, cy, -t.len / 2);
      addBox(0.042, 0.02, t.len * 0.62, housingMat, 0, cy + t.r * 0.62, 0.01);
      addTurret(0, cy + t.r + 0.005, -0.02, 0, 0, 0.011);
      addTurret(t.r + 0.005, cy, -0.02, 0, Math.PI / 2, 0.011);
      addLens(t.r * 0.94, -t.len * 0.16);
      addReticle(retKind, t.r * 1.85, -t.len * 0.1);
      break;
    }
    case "vkl": case "canted": { // long tube, rubber eye-cup, turrets (+ canted mini dot)
      addTube(t.r, t.len, 0, cy, 0);
      addRing(t.r, 0, cy, -t.len / 2);
      const cup = new THREE.Mesh(new THREE.CylinderGeometry(t.r * 1.18, t.r * 1.02, 0.028, 20, 1, true), rubberMat);
      cup.rotation.x = Math.PI / 2;
      cup.position.set(0, cy, t.len / 2 + 0.012);
      group.add(cup);
      addTurret(0, cy + t.r + 0.005, -0.01, 0, 0, 0.012);
      addTurret(t.r + 0.006, cy, -0.01, 0, Math.PI / 2, 0.012);
      addLens(t.r * 0.94, -t.len * 0.18, 0x9fc4e8, 0.12);
      addReticle(retKind, t.r * 1.85, -t.len * 0.12);
      if (optic === "canted") {
        // 45° rail mini-reflex on the gun's right flank (+X gun space)
        const mx = 0.048, my = cy - 0.002, mz = 0.01;
        addBox(0.006, 0.034, 0.03, housingMat, mx + 0.016, my, mz);
        addBox(0.006, 0.03, 0.03, housingMat, mx - 0.002, my - 0.002, mz);
        addBox(0.036, 0.006, 0.03, housingMat, mx + 0.007, my + 0.017, mz);
        addBox(0.04, 0.005, 0.034, rimMat, mx + 0.007, my - 0.016, mz);
        addBox(0.03, 0.02, 0.01, housingMat, mx + 0.007, my - 0.028, mz); // 45° riser foot on the rail cheek
        const dot = new THREE.Mesh(
          new THREE.PlaneGeometry(0.034, 0.034),
          new THREE.MeshBasicMaterial({ map: Tex.reticleTexture("dot", reticleStyle, dotColor), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }),
        );
        dot.rotation.y = Math.PI;
        dot.position.set(mx + 0.007, my, mz - 0.004);
        dot.renderOrder = 6;
        group.add(dot);
        const alt = new THREE.Object3D();
        alt.position.set(mx + 0.007, my, mz);
        group.add(alt);
        alt.name = "altAnchor";
        out.altAnchor = alt;
      }
      break;
    }
    case "htherm": { // rectangular thermal screen housing with a live glass pane
      addBox(0.056, 0.052, 0.05, housingMat, 0, cy, 0);
      addBox(0.06, 0.056, 0.008, rimMat, 0, cy, 0.024); // rear bezel
      const screen = new THREE.Mesh(
        new THREE.PlaneGeometry(0.046, 0.042),
        new THREE.MeshBasicMaterial({ color: 0x24333d, transparent: true, opacity: 0.92, side: THREE.DoubleSide }),
      );
      screen.position.set(0, cy, 0.029);
      screen.renderOrder = 5;
      group.add(screen);
      screen.name = "screenMesh";
      out.screenMesh = screen;
      addBox(0.02, 0.01, 0.03, rimMat, 0.02, cy + 0.031, 0); // top control pod
      addTurret(0.031, cy, 0, 0, Math.PI / 2, 0.009);
      addReticle(retKind, 0.05, 0.0315);
      break;
    }
    case "atherm": { // hooded long-range thermal tube
      addTube(t.r, t.len, 0, cy, 0);
      addRing(t.r, 0, cy, -t.len / 2);
      const hood = new THREE.Mesh(new THREE.CylinderGeometry(t.r * 1.22, t.r * 1.1, 0.04, 20, 1, true), darkMat);
      hood.rotation.x = Math.PI / 2;
      hood.position.set(0, cy, -t.len / 2 - 0.014);
      group.add(hood);
      const cup = new THREE.Mesh(new THREE.CylinderGeometry(t.r * 1.15, t.r * 1.02, 0.026, 20, 1, true), rubberMat);
      cup.rotation.x = Math.PI / 2;
      cup.position.set(0, cy, t.len / 2 + 0.01);
      group.add(cup);
      addTurret(0, cy + t.r + 0.006, -0.02, 0, 0, 0.013);
      addLens(t.r * 0.94, -t.len * 0.18, 0xffc98a, 0.1);
      addReticle(retKind, t.r * 1.85, -t.len * 0.12);
      break;
    }
    case "avar": case "ballistic": { // full-length precision tube, turrets, sunshade (+ rangefinder box)
      addTube(t.r, t.len, 0, cy, 0);
      addRing(t.r, 0, cy, -t.len / 2);
      const shade = new THREE.Mesh(new THREE.CylinderGeometry(t.r * 1.16, t.r * 1.05, 0.045, 20, 1, true), darkMat);
      shade.rotation.x = Math.PI / 2;
      shade.position.set(0, cy, -t.len / 2 - 0.016);
      group.add(shade);
      const cup = new THREE.Mesh(new THREE.CylinderGeometry(t.r * 1.12, t.r * 1.0, 0.024, 20, 1, true), rubberMat);
      cup.rotation.x = Math.PI / 2;
      cup.position.set(0, cy, t.len / 2 + 0.009);
      group.add(cup);
      addTurret(0, cy + t.r + 0.007, -0.03, 0, 0, 0.014);
      addTurret(t.r + 0.007, cy, -0.03, 0, Math.PI / 2, 0.012);
      addTurret(-t.r - 0.006, cy, 0.03, 0, Math.PI / 2, 0.013); // parallax dial
      if (optic === "ballistic") {
        addBox(0.034, 0.026, 0.09, rimMat, 0, cy + t.r + 0.015, -t.len * 0.28); // laser rangefinder crown box
        addLens(t.r * 0.94, -t.len * 0.18, 0xbfe3c8, 0.1);
      } else {
        addLens(t.r * 0.94, -t.len * 0.18, 0x9fd0ff, 0.1);
      }
      addReticle(retKind, t.r * 1.85, -t.len * 0.12);
      break;
    }
    default: { // generic hollow tube fallback
      addTube(t.r, t.len, 0, cy, 0);
      addRing(t.r, 0, cy, t.len / 2);
      addRing(t.r * 0.96, 0, cy, -t.len / 2);
      addLens(t.r * 0.94, -t.len * 0.16);
      addReticle(retKind, t.r * 1.85, -t.len * 0.1);
    }
  }
  sightAnchor.position.set(0, cy, 0);
  group.add(sightAnchor);
  return out;
}

export const characterMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0.05 });
export const gunMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.35 });

const chuteMaterial = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
const chuteLineMaterial = new THREE.LineBasicMaterial({ color: 0x222222 });
const chuteCache = new Map<string, { canopy: Geo; lines: Geo }>();

/** Paints whole faces one of two colours, chosen by a per-face cell index. */
function colorCells(geo: Geo, colors: [number, number], cellOf: (x: number, z: number) => number) {
  const pos = geo.attributes.position;
  const palette = colors.map((c) => new THREE.Color(c));
  const out = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i += 3) {
    const x = (pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2)) / 3;
    const z = (pos.getZ(i) + pos.getZ(i + 1) + pos.getZ(i + 2)) / 3;
    const c = palette[Math.abs(cellOf(x, z)) % 2];
    for (let k = 0; k < 3; k++) out.set([c.r, c.g, c.b], (i + k) * 3);
  }
  geo.setAttribute("color", new THREE.BufferAttribute(out, 3));
}

/**
 * Parachute for a jumper: a steerable ram-air wing with lines running down to
 * the pilot's hands (pass wing=false for the round cargo canopy).
 */
export function createParachute(color = 0x77804f, alt = 0x3c4a32, wing = true) {
  const key = `${wing ? "wing" : "round"}-${color}-${alt}`;
  let parts = chuteCache.get(key);
  if (!parts) {
    if (wing) {
      const CELLS = 9;
      const R = 3.6;
      const SPAN = 1.02;
      const TOP = 5.3;
      const canopy = new THREE.BoxGeometry(2, 1, 2.3, CELLS * 2, 1, 5).toNonIndexed();
      colorCells(canopy, [color, alt], (x) => Math.floor(((x + 1) / 2) * CELLS));
      const pos = canopy.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const u = pos.getX(i);
        const upper = pos.getY(i) > 0;
        const z = pos.getZ(i);
        const bulge = Math.abs(Math.sin(((u + 1) / 2) * CELLS * Math.PI));
        const thick = 0.05 + 0.3 * Math.max(0, 1 - ((z - 0.25) / 1.45) ** 2);
        const r = R + (upper ? thick + bulge * 0.09 : 0);
        pos.setXYZ(i, Math.sin(u * SPAN) * r, Math.cos(u * SPAN) * r - R + TOP, z + 0.1);
      }
      canopy.computeVertexNormals();
      canopy.deleteAttribute("uv");
      const pts: THREE.Vector3[] = [];
      for (let k = 0; k <= CELLS; k++) {
        const a = (-1 + (2 * k) / CELLS) * SPAN;
        for (const z of [-0.85, 1.0]) {
          pts.push(new THREE.Vector3(Math.sin(a) * R, Math.cos(a) * R - R + TOP, z), new THREE.Vector3(a < 0 ? -0.24 : 0.24, 1.98, 0.1));
        }
      }
      parts = { canopy, lines: new THREE.BufferGeometry().setFromPoints(pts) };
    } else {
      const canopy = new THREE.SphereGeometry(2.6, 24, 6, 0, Math.PI * 2, 0, Math.PI * 0.38).toNonIndexed();
      colorCells(canopy, [color, alt], (x, z) => Math.floor(((Math.atan2(z, x) + Math.PI) / (Math.PI * 2)) * 8));
      canopy.scale(1, 0.65, 1);
      canopy.translate(0, 3.6, 0);
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i < 8; i++) {
        const ang = (i / 8) * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(ang) * 2.4, 4.22, Math.sin(ang) * 2.4), new THREE.Vector3(Math.cos(ang) * 0.14, 1.6, Math.sin(ang) * 0.1));
      }
      parts = { canopy, lines: new THREE.BufferGeometry().setFromPoints(pts) };
    }
    markSharedGeometry(parts.canopy);
    markSharedGeometry(parts.lines);
    chuteCache.set(key, parts);
  }
  const group = new THREE.Group();
  const canopy = new THREE.Mesh(parts.canopy, chuteMaterial);
  canopy.castShadow = true;
  group.add(canopy, new THREE.LineSegments(parts.lines, chuteLineMaterial));
  return group;
}

export function createPlane() {
  const x90: V3 = [Math.PI / 2, 0, 0];
  const body = 0x5c6358;
  const dark = 0x3f443c;
  const geo = merge([
    cyl(1.8, 1.8, 15, body, [0, 0, 0], x90, 12),
    cyl(0.5, 1.8, 3, body, [0, 0, 9], x90, 12),
    // tail upsweep ending in the open ramp mouth (radius 1.72 at z = -10.8)
    cyl(1.8, 1.35, 2.2, body, [0, 0.1, -8.6], x90, 12),
    cyl(1.35, 1.72, 1.1, body, [0, 0.05, -10.25], x90, 12),
    // cockpit hump + windshield
    box(1.5, 0.55, 2.4, body, [0, 1.62, 7.1]),
    box(1.5, 0.5, 0.6, 0x1b2733, [0, 1.45, 8.35], [0.5, 0, 0]),
    // swept high wings
    box(11.5, 0.32, 2.9, body, [-6.2, 1.55, 0.2], [0, -0.22, 0]),
    box(11.5, 0.32, 2.9, body, [6.2, 1.55, 0.2], [0, 0.22, 0]),
    // horizontal stabilizer + twin canted fins
    box(8.6, 0.25, 1.7, body, [0, 1.15, -11.2]),
    box(0.26, 3.4, 2.3, body, [-1.55, 2.3, -10.9], [0, 0, 0.42]),
    box(0.26, 3.4, 2.3, body, [1.55, 2.3, -10.9], [0, 0, -0.42]),
    ...[-8, -4.5, 4.5, 8].map((x) => cyl(0.6, 0.6, 2.4, dark, [x, 1.1, 1.6], x90, 10)),
  ]);
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const group = new THREE.Group();
  group.add(new THREE.Mesh(geo, mat));
  // ramp-mouth lip ring
  const lip = new THREE.Mesh(new THREE.TorusGeometry(1.72, 0.09, 6, 28), new THREE.MeshLambertMaterial({ color: 0x2c2f2a }));
  lip.position.set(0, 0.05, -10.8);
  group.add(lip);
  // spinning props with translucent blur discs
  const propGeo = merge([
    box(2.4, 0.16, 0.06, 0x222222, [0, 0, 0]),
    box(0.16, 2.4, 0.06, 0x222222, [0, 0, 0]),
    cyl(0.1, 0.1, 0.24, 0xf2a900, [0, 0, 0.03], x90, 8),
  ]);
  const discGeo = new THREE.CircleGeometry(1.42, 24);
  const discMat = new THREE.MeshBasicMaterial({ color: 0x141414, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false });
  const props = [-8, -4.5, 4.5, 8].map((x) => {
    const p = new THREE.Mesh(propGeo, mat);
    p.position.set(x, 1.1, 2.95);
    p.add(new THREE.Mesh(discGeo, discMat));
    group.add(p);
    return p;
  });
  // wingtip strobes (red port / green starboard, double-flash) + steady tail light
  const strobe = (color: number, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 6), new THREE.MeshBasicMaterial({ color }));
    m.position.set(x, y, z);
    group.add(m);
    return m;
  };
  const stL = strobe(0xff2a22, -11.85, 1.62, -1.0);
  const stR = strobe(0x2aff66, 11.85, 1.62, -1.0);
  strobe(0xf4f6ff, 0, 1.35, -12.1);
  // faint engine contrails streaming aft
  const trailMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.09, depthWrite: false, side: THREE.DoubleSide });
  const trailGeo = new THREE.CylinderGeometry(0.12, 0.5, 13, 6, 1, true);
  for (const x of [-8, -4.5, 4.5, 8]) {
    const t = new THREE.Mesh(trailGeo, trailMat);
    t.rotation.x = Math.PI / 2;
    t.position.set(x, 1.1, -6.0);
    group.add(t);
  }
  let tAcc = 0;
  return {
    group,
    spin: (dt: number) => {
      tAcc += dt;
      props.forEach((p, i) => (p.rotation.z += dt * (i % 2 ? 36 : -36)));
      const bl = tAcc % 1.3;
      const on = bl < 0.06 || (bl > 0.17 && bl < 0.23);
      stL.visible = on;
      stR.visible = on;
    },
  };
}

export function createAirdropCrate() {
  const geo = merge([
    box(1.7, 1.15, 1.7, 0xb3261c, [0, 0.575, 0]),
    box(1.84, 0.34, 1.84, 0x2158ad, [0, 1.28, 0]),
    box(0.14, 1.2, 1.76, 0x2a2420, [0.55, 0.6, 0]),
    box(0.14, 1.2, 1.76, 0x2a2420, [-0.55, 0.6, 0]),
    box(1.76, 0.14, 1.76, 0x2a2420, [0, 0.07, 0]),
    box(0.4, 0.3, 0.02, 0xf2a900, [0, 0.65, 0.86]),
  ]);
  const mesh = new THREE.Mesh(geo, characterMaterial);
  mesh.castShadow = true;
  return mesh;
}

/** Twin-engine strike jet (Precision Jet Strike): sleek fuselage, swept
 *  wings, twin tails, twin nacelles with flickering afterburner cones. */
export function createStrikeJet() {
  const x90: V3 = [Math.PI / 2, 0, 0];
  const body = 0x6a7168;
  const dark = 0x40463f;
  const geo = merge([
    cyl(1.05, 1.05, 9, body, [0, 0, 0.8], x90, 12),            // main fuselage
    cyl(0.12, 1.05, 3.4, body, [0, 0, 6.9], x90, 12),          // nose cone
    cyl(1.05, 0.72, 2.6, dark, [0, 0.05, -4.9], x90, 12),      // tapered rear
    box(0.95, 0.5, 2.1, 0x18222e, [0, 0.92, 3.6], [0.14, 0, 0]), // canopy glass
    box(0.7, 0.3, 0.9, body, [0, 0.95, 2.2]),                  // spine hump
    box(4.8, 0.2, 2.3, body, [-2.75, -0.15, -0.7], [0, 0.52, 0]), // port swept wing
    box(4.8, 0.2, 2.3, body, [2.75, -0.15, -0.7], [0, -0.52, 0]),  // starboard swept wing
    cyl(0.42, 0.28, 2.3, dark, [-5.15, -0.05, 0.35], x90, 8),  // port wingtip tank
    cyl(0.42, 0.28, 2.3, dark, [5.15, -0.05, 0.35], x90, 8),   // starboard wingtip tank
    box(0.16, 2.3, 1.5, body, [-0.95, 1.35, -5.3], [0, 0, 0.4]),  // twin tail fins (canted)
    box(0.16, 2.3, 1.5, body, [0.95, 1.35, -5.3], [0, 0, -0.4]),
    box(3.6, 0.16, 1.15, body, [0, 0.35, -5.9]),               // horizontal stabilizer
    cyl(0.55, 0.5, 3.6, dark, [-1.2, -0.1, -1.3], x90, 10),    // engine nacelles
    cyl(0.55, 0.5, 3.6, dark, [1.2, -0.1, -1.3], x90, 10),
    box(1.5, 0.5, 1.6, dark, [0, -0.75, -0.4]),                // belly stores pylon
  ]);
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const group = new THREE.Group();
  group.add(new THREE.Mesh(geo, mat));
  // afterburner flames (flickered by spin)
  const flameMat = new THREE.MeshBasicMaterial({ color: 0xff8b2a, transparent: true, opacity: 0.85, depthWrite: false });
  const flameGeo = new THREE.ConeGeometry(0.42, 3.4, 10);
  flameGeo.rotateX(-Math.PI / 2);
  const flames = [-1.2, 1.2].map((x) => {
    const f = new THREE.Mesh(flameGeo, flameMat);
    f.position.set(x, -0.1, -4.9);
    group.add(f);
    return f;
  });
  // wingtip strobes (red port / green starboard) + tail light
  const strobe = (color: number, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.13, 8, 6), new THREE.MeshBasicMaterial({ color }));
    m.position.set(x, y, z);
    group.add(m);
    return m;
  };
  const stL = strobe(0xff2a22, -5.5, -0.05, 0.4);
  const stR = strobe(0x2aff66, 5.5, -0.05, 0.4);
  strobe(0xf4f6ff, 0, 0.5, -6.4);
  let t = 0;
  const spin = (dt: number) => {
    t += dt;
    const flicker = 0.85 + 0.3 * Math.sin(t * 47) * Math.sin(t * 31 + 1.7);
    for (const f of flames) f.scale.set(1, 1, flicker);
    // double-flash strobe pattern
    const ph = t % 1.4;
    const on = ph < 0.06 || (ph > 0.16 && ph < 0.22);
    stL.visible = stR.visible = on;
  };
  return { group, spin };
}

/** Counter-radar drone: armored twin-rotor body, red strobe, antenna mast. */
export function createRadarDrone() {
  const x90: V3 = [Math.PI / 2, 0, 0];
  const geo = merge([
    box(1.5, 0.55, 2.1, 0x39424a, [0, 0, 0]),                  // hull
    box(1.1, 0.35, 1.1, 0x232a30, [0, 0.42, 0.2]),             // sensor turret
    cyl(0.16, 0.2, 0.5, 0x14181c, [0, 0.42, 0.85], x90, 8),    // camera barrel
    box(0.18, 0.3, 1.7, 0x2c343b, [-1.35, 0.05, 0]),           // rotor arms
    box(0.18, 0.3, 1.7, 0x2c343b, [1.35, 0.05, 0]),
    box(0.5, 0.18, 1.5, 0x596066, [0, -0.35, -0.6]),           // fin
    cyl(0.03, 0.03, 0.9, 0x9aa2a8, [0.45, 0.75, -0.7], [0, 0, -0.25], 6), // antenna
  ]);
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const group = new THREE.Group();
  const bodyMesh = new THREE.Mesh(geo, mat);
  bodyMesh.castShadow = true;
  group.add(bodyMesh);
  // spinning rotor discs on both arms
  const rotorGeo = merge([
    box(2.9, 0.04, 0.3, 0x15181b, [0, 0, 0]),
    box(0.3, 0.04, 2.9, 0x15181b, [0, 0, 0]),
    cyl(0.16, 0.16, 0.22, 0xb33a26, [0, -0.05, 0], undefined, 8),
  ]);
  const rotorMat = new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.8 });
  const rotors = [-1.45, 1.45].map((x) => {
    const m = new THREE.Mesh(rotorGeo, rotorMat);
    m.position.set(x, 0.42, 0);
    group.add(m);
    return m;
  });
  const strobeMat = new THREE.MeshBasicMaterial({ color: 0xff2418 });
  const strobe = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 6), strobeMat);
  strobe.position.set(0, 0.72, -0.5);
  group.add(strobe);
  let t = 0;
  const spin = (dt: number) => {
    t += dt;
    rotors[0].rotation.y -= dt * 38;
    rotors[1].rotation.y += dt * 38;
    const blink = (t % 0.9) < 0.12;
    strobeMat.color.setHex(blink ? 0xff5a3a : 0x7a1408);
  };
  return { group, spin };
}

/** Tactical Loadout Drop crate: olive armored box, amber lid band, teal beacon. */
export function createLoadoutCrate() {
  const geo = merge([
    box(1.9, 1.25, 1.9, 0x5a6136, [0, 0.625, 0]),
    box(2.04, 0.4, 2.04, 0xd98a1f, [0, 1.32, 0]),
    box(0.16, 1.3, 2.0, 0x2e331f, [0.72, 0.65, 0]),
    box(0.16, 1.3, 2.0, 0x2e331f, [-0.72, 0.65, 0]),
    box(2.0, 0.16, 2.0, 0x2e331f, [0, 0.08, 0]),
    box(0.55, 0.3, 0.04, 0x35e8c8, [0, 0.8, 0.97]),
  ]);
  const mesh = new THREE.Mesh(geo, characterMaterial);
  mesh.castShadow = true;
  return mesh;
}

/** Red signal canister (Loadout Drop marker in hand / on the ground). */
export function createSignalCanister() {
  const geo = merge([
    cyl(0.07, 0.075, 0.24, 0xc22418, [0, 0.12, 0], undefined, 10),
    cyl(0.045, 0.055, 0.07, 0xb8bcc0, [0, 0.27, 0], undefined, 8),
    cyl(0.078, 0.078, 0.03, 0x7a150c, [0, 0.03, 0], undefined, 10),
  ]);
  return new THREE.Mesh(geo, characterMaterial);
}

export type LootType = "ammo" | "medkit" | "armor" | "helmet" | "frag" | "smoke" | "molotov" | "flash" | "plate" | "stim" | "gasmask" | "cash" | "trophy" | "knife" | "fieldup" | "scanner" | "selfrevive" | "strike" | "mortar" | "drone" | "loadout" | "sticky" | "thermite" | "drill" | "c4" | "mine" | "stun" | "pulse" | "gas";
export const LOOT_COLORS: Record<LootType, number> = { ammo: 0xf2b41e, medkit: 0xff4a4a, armor: 0x48a8ff, helmet: 0x8fe06a, frag: 0xff8a1f, smoke: 0xd8d8d8, molotov: 0xff7a2a, flash: 0xf2f2f2, plate: 0x6fb7ff, stim: 0x35e0ff, gasmask: 0xb8e62e, cash: 0x7dff6a, trophy: 0x53d8ff, knife: 0xffc23d, fieldup: 0x35d8f2, scanner: 0x35f2a0, selfrevive: 0x8fe06a, strike: 0xffb52e, mortar: 0xff7a2a, drone: 0x53d8ff, loadout: 0x35e8c8, sticky: 0xff8a2a, thermite: 0xffb52e, drill: 0xff5240, c4: 0x7dff6a, mine: 0xffb020, stun: 0x6fb7ff, pulse: 0xff7a2a, gas: 0xc8e62e };

const lootCache = new Map<LootType, Geo>();
const ringGeometry = new THREE.RingGeometry(0.46, 0.6, 28);
markSharedGeometry(ringGeometry);
const ringMaterials = new Map<LootType, THREE.MeshBasicMaterial>();
/** First-person stim syringe (right-hand viewmodel jab animation), parented to the camera. */
export function createStimViewmodel() {
  const g = new THREE.Group();
  const steel = new THREE.MeshStandardMaterial({ color: 0xb9c6cc, roughness: 0.3, metalness: 0.7 });
  const barrel = new THREE.Mesh(
    new THREE.CylinderGeometry(0.016, 0.016, 0.105, 14),
    new THREE.MeshStandardMaterial({ color: 0xd7e6ec, roughness: 0.2, metalness: 0.05, transparent: true, opacity: 0.8 }),
  );
  const fluid = new THREE.Mesh(
    new THREE.CylinderGeometry(0.011, 0.011, 0.055, 10),
    new THREE.MeshStandardMaterial({ color: 0x35e0ff, emissive: 0x0a4a5a, roughness: 0.3 }),
  );
  fluid.position.y = -0.02;
  const plunger = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.005, 0.045, 8), steel);
  plunger.position.y = 0.075;
  const thumbPad = new THREE.Mesh(new THREE.CylinderGeometry(0.019, 0.019, 0.008, 12), new THREE.MeshStandardMaterial({ color: 0x2b2f33, roughness: 0.6 }));
  thumbPad.position.y = 0.1;
  const needle = new THREE.Mesh(new THREE.CylinderGeometry(0.0016, 0.0006, 0.045, 6), steel);
  needle.position.y = -0.075;
  const glove = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.06, 0.07), new THREE.MeshStandardMaterial({ color: 0x17181a, roughness: 0.75 }));
  glove.position.set(0.01, -0.045, 0.035);
  g.add(barrel, fluid, plunger, thumbPad, needle, glove);
  g.visible = false;
  return g;
}

/**
 * Throwing knife geometry, built along +Z (tip forward, pommel ring aft):
 * matte dark double-edged blade with a fuller groove, cord-wrapped grip and
 * a pommel ring. One merged vertex-coloured mesh for the world projectile,
 * the stuck-in-surface prop and the loot pickup.
 */
let knifeGeoCache: Geo | null = null;
export function knifeGeometry(): Geo {
  if (knifeGeoCache) return knifeGeoCache;
  const steel = 0x707a84, dark = 0x2e3338, cord = 0x3b2d1e, ringMetal = 0x8a929a;
  const blade = box(0.042, 0.007, 0.235, steel, [0, 0, 0.175]);
  // tapered point: a flattened 4-sided cone finishing the blade
  const tip = paint(place(new THREE.CylinderGeometry(0.002, 0.021, 0.075, 4), [0, 0, 0.33], [Math.PI / 2, 0, Math.PI / 4]), steel);
  tip.scale(1, 1, 0.22);
  // fuller groove: a dark inset strip along the blade's spine
  const fuller = box(0.05, 0.0085, 0.19, dark, [0, 0, 0.16]);
  fuller.scale(0.32, 1, 1); // narrower than the blade face, reads as a machined groove
  const guard = box(0.062, 0.016, 0.018, dark, [0, 0, 0.045]);
  const grip = cyl(0.0155, 0.0175, 0.115, cord, [0, 0, -0.02], [Math.PI / 2, 0, 0], 10);
  const wraps: Geo[] = [];
  for (let i = 0; i < 5; i++) {
    wraps.push(paint(place(new THREE.TorusGeometry(0.0175, 0.0028, 6, 12), [0, 0, -0.062 + i * 0.021]), 0x241a10));
  }
  const pommel = paint(place(new THREE.TorusGeometry(0.019, 0.0042, 6, 14), [0, 0, -0.095], [0, Math.PI / 2, 0]), ringMetal);
  knifeGeoCache = markSharedGeometry(merge([blade, tip, fuller, guard, grip, ...wraps, pommel]));
  return knifeGeoCache;
}

/** World-space throwing knife (spinning projectile / stuck prop / dropped pickup). */
export function createThrowingKnife() {
  const m = new THREE.Mesh(knifeGeometry(), characterMaterial);
  m.castShadow = true;
  return m;
}

/**
 * First-person gloved-hand viewmodel gripping a throwing knife (throw snap
 * and combat-blade slash). Built in camera space: blade toward -Z.
 */
export function createKnifeHandViewmodel() {
  const glove = 0x2a2723, gloveDark = 0x1b1916;
  const knife = knifeGeometry().clone();
  knife.applyQuaternion(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.PI, 0)));
  knife.translate(0, 0.012, -0.10);
  const geo = merge([
    knife,
    box(0.075, 0.07, 0.11, glove, [0, -0.045, 0.015]),          // fist core around the grip
    box(0.08, 0.03, 0.05, gloveDark, [0, -0.085, 0.045]),       // palm heel
    box(0.07, 0.026, 0.045, gloveDark, [0, -0.012, -0.055]),    // curled fingers over the top
    box(0.026, 0.045, 0.07, glove, [0.045, -0.03, 0.01]),       // thumb side
  ]);
  const m = new THREE.Mesh(geo, characterMaterial);
  return m;
}

/**
 * Precision-strike designator binoculars (first-person viewmodel, camera
 * space: barrels toward -Z). Twin milled tubes with green objective lenses.
 */
export function createBinoculars() {
  const body = 0x22262b, ring = 0x3940489;
  void ring;
  const dark = 0x17191c, lens = 0x2fae5e;
  const parts: Geo[] = [];
  for (const sx of [-1, 1]) {
    parts.push(cyl(0.031, 0.035, 0.21, body, [sx * 0.052, 0, -0.06], [Math.PI / 2, 0, 0], 14)); // barrel
    parts.push(cyl(0.037, 0.037, 0.022, dark, [sx * 0.052, 0, -0.165], [Math.PI / 2, 0, 0], 14)); // objective ring
    parts.push(cyl(0.029, 0.029, 0.004, lens, [sx * 0.052, 0, -0.176], [Math.PI / 2, 0, 0], 14)); // green lens
    parts.push(cyl(0.024, 0.024, 0.03, dark, [sx * 0.052, 0, 0.05], [Math.PI / 2, 0, 0], 12));    // eyecup
    parts.push(box(0.05, 0.045, 0.09, dark, [sx * 0.082, -0.045, -0.03]));                          // grip cheek
  }
  parts.push(box(0.07, 0.028, 0.06, body, [0, 0.012, -0.05]));            // bridge
  parts.push(cyl(0.013, 0.013, 0.03, 0x8a929a, [0, 0.032, -0.05], [0, 0, Math.PI / 2], 10)); // focus wheel
  parts.push(box(0.018, 0.012, 0.05, 0xff5533, [0, 0.028, -0.135]));       // laser emitter nub
  const m = new THREE.Mesh(merge(parts), gunMaterial);
  return m;
}

export interface BioScanner {
  /** root group (held in the off hand while raised) */
  view: THREE.Group;
  /** 20 Hz radar canvas (the caller owns the draw) */
  canvas: HTMLCanvasElement;
  texture: THREE.CanvasTexture;
  screenMat: THREE.MeshBasicMaterial;
  strength: number;
}

/**
 * Handheld Bio-Scanner: rugged matte-black tablet with rubber corner bumpers,
 * canvas OLED showing the 36 m forward radar. Drawn by the caller at 20 Hz.
 */
export function createBioScanner(sleeve = 0x7d8f55): BioScanner {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 192;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const screenMat = new THREE.MeshBasicMaterial({ map: texture, toneMapped: false });
  const view = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.40, 0.045), new THREE.MeshLambertMaterial({ color: 0x181a1c }));
  view.add(body);
  const bezel = new THREE.Mesh(new THREE.BoxGeometry(0.27, 0.37, 0.005), new THREE.MeshLambertMaterial({ color: 0x2c2f33 }));
  bezel.position.z = 0.026;
  view.add(bezel);
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.33), screenMat);
  screen.position.set(0, 0.005, 0.029);
  view.add(screen);
  for (const [cx, cy] of [[-0.145, 0.195], [0.145, 0.195], [-0.145, -0.195], [0.145, -0.195]] as const) {
    const corner = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.055, 0.06), new THREE.MeshLambertMaterial({ color: 0x33373b }));
    corner.position.set(cx, cy, 0);
    view.add(corner);
  }
  const grip = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.12, 0.06), new THREE.MeshLambertMaterial({ color: 0x222528 }));
  grip.position.set(-0.10, -0.16, 0.005);
  view.add(grip);
  const stub = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.011, 0.07, 6), new THREE.MeshLambertMaterial({ color: 0x3a3e42 }));
  stub.position.set(0.13, 0.23, 0);
  view.add(stub);
  const led = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.014, 0.008), new THREE.MeshBasicMaterial({ color: 0x35f2a0, toneMapped: false }));
  led.position.set(0, 0.205, 0.028);
  view.add(led);
  const gloveMat = new THREE.MeshLambertMaterial({ color: 0x454b42 });
  const palm = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.14, 0.075), gloveMat);
  palm.position.set(-0.055, -0.21, 0.01);
  palm.rotation.x = -0.35;
  view.add(palm);
  for (let i = 0; i < 4; i++) {
    const f = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.11, 0.04), gloveMat);
    f.position.set(-0.10 + i * 0.032, -0.10, 0.045);
    f.rotation.x = 0.25;
    view.add(f);
  }
  const thumb = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.12, 0.045), gloveMat);
  thumb.position.set(0.09, -0.12, 0.05);
  thumb.rotation.z = 0.25;
  view.add(thumb);
  const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.075, 0.34, 8), new THREE.MeshLambertMaterial({ color: sleeve }));
  arm.position.set(-0.075, -0.44, -0.05);
  arm.rotation.x = 1.15;
  view.add(arm);
  return { view, canvas, texture, screenMat, strength: 0 };
}

export interface PodDevice {
  group: THREE.Group;
  led: THREE.Mesh;
  rotor: THREE.Group;
  dome: THREE.Mesh;
}

/** Interceptor Pod: spinning three-legged disc with a cyan core LED. */
export function createPod(): PodDevice {
  const group = new THREE.Group();
  const metal = new THREE.MeshLambertMaterial({ color: 0x3c4148 });
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.30, 0.34, 0.09, 24), metal);
  disc.position.y = 0.24;
  group.add(disc);
  const dome = new THREE.Mesh(new THREE.SphereGeometry(0.17, 18, 12), new THREE.MeshLambertMaterial({ color: 0x2a2e33 }));
  dome.position.y = 0.30;
  dome.scale.y = 0.65;
  group.add(dome);
  const led = new THREE.Mesh(new THREE.SphereGeometry(0.055, 12, 10), new THREE.MeshBasicMaterial({ color: 0x35d8f2, toneMapped: false }));
  led.position.y = 0.40;
  group.add(led);
  const rotor = new THREE.Group();
  rotor.position.y = 0.29;
  for (let i = 0; i < 3; i++) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.025, 0.05), metal);
    const a = (i / 3) * Math.PI * 2;
    leg.position.set(Math.cos(a) * 0.22, 0, Math.sin(a) * 0.22);
    leg.rotation.y = -a;
    rotor.add(leg);
  }
  group.add(rotor);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.5;
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.22, 0.09), new THREE.MeshLambertMaterial({ color: 0x222528 }));
    foot.position.set(Math.cos(a) * 0.30, 0.10, Math.sin(a) * 0.30);
    foot.rotation.z = Math.cos(a) * 0.3;
    foot.rotation.x = -Math.sin(a) * 0.3;
    group.add(foot);
  }
  const spikes = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.035, 0.18, 6), new THREE.MeshBasicMaterial({ color: 0x35d8f2, toneMapped: false }));
  spikes.position.y = 0.50;
  group.add(spikes);
  return { group, led, rotor, dome };
}

export interface MunitionsCrate {
  group: THREE.Group;
  lid: THREE.Mesh;
  stripe: THREE.Mesh;
}

/** Olive Munitions Crate: stencilled ammo box, lid pops when cook-off nears. */
export function createMunitionsCrate(): MunitionsCrate {
  const group = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.48, 0.62), new THREE.MeshLambertMaterial({ color: 0x4a5240 }));
  body.position.y = 0.24;
  group.add(body);
  const lid = new THREE.Mesh(new THREE.BoxGeometry(0.99, 0.10, 0.66), new THREE.MeshLambertMaterial({ color: 0x3d4436 }));
  lid.position.y = 0.52;
  group.add(lid);
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.97, 0.06, 0.64), new THREE.MeshBasicMaterial({ color: 0xc9852a, toneMapped: false }));
  stripe.position.y = 0.40;
  group.add(stripe);
  for (const sx of [-0.30, 0.30]) {
    const latch = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.14, 0.03), new THREE.MeshLambertMaterial({ color: 0x2e332a }));
    latch.position.set(sx, 0.50, 0.34);
    group.add(latch);
  }
  for (const sx of [-0.51, 0.51]) {
    const handle = new THREE.Mesh(new THREE.TorusGeometry(0.08, 0.018, 6, 12, Math.PI), new THREE.MeshLambertMaterial({ color: 0x2b2f2a }));
    handle.position.set(sx, 0.30, 0);
    handle.rotation.z = Math.PI / 2;
    group.add(handle);
  }
  for (let i = 0; i < 3; i++) {
    const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.09, 8), new THREE.MeshLambertMaterial({ color: 0xc9a227 }));
    tip.position.set(-0.2 + i * 0.2, 0.58, 0);
    tip.visible = false;
    group.add(tip);
  }
  return { group, lid, stripe };
}

/**
 * Amber Contract Radio kiosk prop: rugged case, glowing amber status
 * screen, whip antenna and a pulsing beacon lamp (returned separately so
 * the caller can pulse it).
 */
export function createContractRadio() {
  const g = new THREE.Group();
  const bodyGeo = merge([
    box(0.62, 0.85, 0.42, 0x2b2f2b, [0, 0.48, 0]),
    box(0.66, 0.07, 0.46, 0x1d201d, [0, 0.93, 0]),
    box(0.66, 0.09, 0.46, 0x1d201d, [0, 0.05, 0]),
    box(0.44, 0.26, 0.03, 0xffb020, [0, 0.62, 0.215]),   // amber status screen
    box(0.34, 0.05, 0.03, 0x3a2c08, [0, 0.62, 0.22]),
    cyl(0.008, 0.012, 1.15, 0x9aa0a4, [0.24, 1.5, -0.1], [0, 0, -0.1], 6), // whip antenna
    box(0.05, 0.05, 0.05, 0xffb020, [0.24, 2.08, -0.16]),
  ]);
  const body = new THREE.Mesh(bodyGeo, characterMaterial);
  body.castShadow = true;
  const beacon = new THREE.Mesh(
    new THREE.SphereGeometry(0.055, 10, 8),
    new THREE.MeshBasicMaterial({ color: 0xffc23d, transparent: true, opacity: 0.9 }),
  );
  beacon.position.set(-0.22, 1.02, 0.12);
  g.add(body, beacon);
  return { group: g, beacon };
}

/** Glowing yellow Recon Uplink Terminal spawned per INTEL RECON contract. */
export function createUplinkTerminal() {
  const g = new THREE.Group();
  const bodyGeo = merge([
    box(1.15, 0.95, 0.7, 0x33302a, [0, 0.55, 0]),
    box(1.22, 0.07, 0.77, 0x1d1c18, [0, 1.05, 0]),
    box(0.7, 0.42, 0.03, 0xffd23a, [0, 0.68, 0.36]),     // yellow uplink screen
    box(0.5, 0.06, 0.03, 0x4a3a08, [0, 0.68, 0.37]),
    cyl(0.03, 0.045, 1.5, 0x6b7075, [-0.42, 1.8, -0.15], [0, 0, 0.16], 8), // mast
    cyl(0.008, 0.012, 0.9, 0x9aa0a4, [-0.55, 2.9, -0.15], [0, 0, 0.22], 6),
  ]);
  const body = new THREE.Mesh(bodyGeo, characterMaterial);
  body.castShadow = true;
  // dish: flattened cone aimed upward
  const dish = new THREE.Mesh(paint(new THREE.CylinderGeometry(0.02, 0.42, 0.16, 14, 1, true), 0x8d949c), characterMaterial);
  dish.position.set(0.38, 1.38, -0.1);
  dish.rotation.x = -0.7;
  const lamp = new THREE.Mesh(
    new THREE.SphereGeometry(0.06, 10, 8),
    new THREE.MeshBasicMaterial({ color: 0xffd23a, transparent: true, opacity: 0.95 }),
  );
  lamp.position.set(-0.55, 2.55, -0.15);
  g.add(body, dish, lamp);
  return { group: g, lamp };
}

export function createLoot(type: LootType) {
  let geo = lootCache.get(type);
  if (!geo) {
    if (type === "ammo") {
      geo = merge([
        box(0.55, 0.3, 0.34, 0x5e7030, [0, 0.15, 0]),
        box(0.57, 0.07, 0.36, 0xf2c230, [0, 0.21, 0]),
        box(0.22, 0.05, 0.08, 0x222222, [0, 0.33, 0]),
      ]);
    } else if (type === "medkit") {
      geo = merge([
        box(0.52, 0.3, 0.38, 0xeeeeea, [0, 0.15, 0]),
        box(0.26, 0.02, 0.08, 0xd12b2b, [0, 0.31, 0]),
        box(0.08, 0.02, 0.26, 0xd12b2b, [0, 0.311, 0]),
        box(0.54, 0.05, 0.4, 0xc62626, [0, 0.08, 0]),
      ]);
    } else if (type === "helmet") {
      geo = merge([
        paint(new THREE.SphereGeometry(0.26, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.55).translate(0, 0.22, 0), 0x56604a),
        box(0.4, 0.09, 0.06, 0x141a20, [0, 0.24, 0.24]),
      ]);
    } else if (type === "stim") {
      geo = merge([
        cyl(0.085, 0.085, 0.3, 0xd8dcda, [0, 0.22, 0]),
        cyl(0.095, 0.095, 0.07, 0x35e0ff, [0, 0.27, 0]),
        cyl(0.05, 0.05, 0.06, 0x8a9296, [0, 0.4, 0]),
        cyl(0.012, 0.004, 0.16, 0xb9c6cc, [0, 0.0, 0]),
      ]);
    } else if (type === "gasmask") {
      geo = merge([
        box(0.46, 0.3, 0.26, 0x2e4a3a, [0, 0.22, 0]),
        box(0.34, 0.16, 0.05, 0x9fd4e8, [0, 0.26, 0.14]),
        cyl(0.09, 0.09, 0.14, 0x8a9296, [-0.16, 0.14, 0.1]),
        cyl(0.09, 0.09, 0.14, 0x8a9296, [0.16, 0.14, 0.1]),
      ]);
    } else if (type === "cash") {
      geo = merge([
        box(0.5, 0.09, 0.26, 0x3f9e4d, [0, 0.1, 0]),
        box(0.48, 0.08, 0.24, 0x57b964, [0.02, 0.18, 0]),
        box(0.46, 0.08, 0.22, 0x3f9e4d, [-0.02, 0.26, 0.01]),
        cyl(0.09, 0.09, 0.05, 0xf2c230, [0.18, 0.33, 0.02]),
      ]);
    } else if (type === "trophy") {
      geo = merge([
        cyl(0.24, 0.3, 0.22, 0x2c3844, [0, 0.11, 0]),
        paint(new THREE.SphereGeometry(0.2, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.55).translate(0, 0.2, 0), 0x53d8ff),
        cyl(0.02, 0.02, 0.34, 0x8a9296, [0.14, 0.42, 0]),
      ]);
    } else if (type === "plate") {
      geo = merge([
        box(0.34, 0.4, 0.08, 0x3f5a78, [0, 0.22, 0]),
        box(0.2, 0.1, 0.09, 0x2a3a4e, [0, 0.3, 0]),
      ]);
    } else if (type === "molotov") {
      geo = merge([
        cyl(0.09, 0.11, 0.34, 0x8a4a1a, [-0.12, 0.17, 0]),
        cyl(0.045, 0.06, 0.16, 0x8a4a1a, [-0.12, 0.42, 0]),
        box(0.05, 0.12, 0.05, 0xd8cdb4, [-0.12, 0.52, 0], [0.3, 0, 0.2]),
        cyl(0.09, 0.11, 0.34, 0x7a3f16, [0.15, 0.17, 0.05]),
        cyl(0.045, 0.06, 0.16, 0x7a3f16, [0.15, 0.42, 0.05]),
        box(0.05, 0.12, 0.05, 0xd8cdb4, [0.15, 0.52, 0.05], [0.3, 0, -0.2]),
      ]);
    } else if (type === "flash") {
      geo = merge([
        cyl(0.07, 0.07, 0.32, 0xb9bfc4, [-0.12, 0.16, 0]),
        cyl(0.075, 0.075, 0.05, 0xd42b2b, [-0.12, 0.3, 0]),
        cyl(0.07, 0.07, 0.32, 0xaab0b6, [0.15, 0.16, 0.05]),
        cyl(0.075, 0.075, 0.05, 0xd42b2b, [0.15, 0.3, 0.05]),
      ]);
    } else if (type === "knife") {
      const k = knifeGeometry().clone();
      k.applyQuaternion(new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0.35)));
      k.scale(1.35, 1.35, 1.35);
      k.translate(0, 0.30, 0);
      geo = merge([
        k,
        box(0.20, 0.12, 0.14, 0x33302a, [0, 0.06, 0]),
        box(0.22, 0.03, 0.16, 0x1d1c18, [0, 0.015, 0]),
      ]);
    } else if (type === "fieldup") {
      geo = merge([
        box(0.34, 0.20, 0.26, 0x20505e, [0, 0.10, 0]),
        box(0.36, 0.05, 0.28, 0x35d8f2, [0, 0.21, 0]),
        box(0.10, 0.08, 0.10, 0x0d2b33, [0, 0.26, 0]),
      ]);
    } else if (type === "scanner") {
      geo = merge([
        box(0.30, 0.08, 0.38, 0x181a1c, [0, 0.20, 0], [0.5, 0, 0]),
        box(0.24, 0.02, 0.31, 0x35f2a0, [0, 0.215, -0.01], [0.5, 0, 0]),
        box(0.28, 0.06, 0.06, 0x33373b, [0, 0.05, 0.16]),
      ]);
    } else if (type === "selfrevive") {
      // injector case: white shell, green cross, cyan charge band
      geo = merge([
        box(0.5, 0.34, 0.36, 0xe8e6da, [0, 0.17, 0]),
        box(0.52, 0.07, 0.38, 0x8fe06a, [0, 0.3, 0]),
        box(0.24, 0.03, 0.08, 0x35b85a, [0, 0.345, 0]),
        box(0.08, 0.03, 0.24, 0x35b85a, [0, 0.346, 0]),
        box(0.52, 0.09, 0.38, 0x35543e, [0, 0.05, 0]),
      ]);
    } else if (type === "strike") {
      // jet-strike marker: gold chevron wings over a dark base
      geo = merge([
        cyl(0.2, 0.26, 0.16, 0x2c2c30, [0, 0.08, 0]),
        box(0.52, 0.06, 0.16, 0xffb52e, [-0.2, 0.3, 0], [0, 0, 0.5]),
        box(0.52, 0.06, 0.16, 0xffb52e, [0.2, 0.3, 0], [0, 0, -0.5]),
        box(0.1, 0.18, 0.1, 0xd98a1e, [0, 0.24, 0]),
      ]);
    } else if (type === "mortar") {
      // mortar marker: bipod tube + two shells
      geo = merge([
        cyl(0.09, 0.11, 0.55, 0x39424a, [0, 0.24, 0], [0.5, 0, 0.35]),
        cyl(0.05, 0.05, 0.34, 0x8a5a1e, [-0.18, 0.1, 0.12], [0.4, 0, 0.2]),
        cyl(0.05, 0.05, 0.34, 0x8a5a1e, [0.18, 0.1, 0.12], [0.4, 0, -0.2]),
        cyl(0.16, 0.18, 0.08, 0x2c2c30, [0, 0.04, 0]),
      ]);
    } else if (type === "drone") {
      // counter-radar drone pickup: mini twin-rotor hull
      geo = merge([
        box(0.34, 0.14, 0.5, 0x39424a, [0, 0.2, 0]),
        cyl(0.26, 0.26, 0.03, 0x15181b, [-0.32, 0.3, 0]),
        cyl(0.26, 0.26, 0.03, 0x15181b, [0.32, 0.3, 0]),
        ball(0.06, 0xff2418, [0, 0.32, -0.15]),
      ]);
    } else if (type === "loadout") {
      // loadout drop pickup: mini olive crate with amber lid
      geo = merge([
        box(0.52, 0.34, 0.52, 0x5a6136, [0, 0.17, 0]),
        box(0.56, 0.12, 0.56, 0xd98a1f, [0, 0.4, 0]),
        box(0.14, 0.12, 0.02, 0x35e8c8, [0, 0.2, 0.27]),
      ]);
    } else if (type === "frag" || type === "smoke") {
      const body = type === "frag" ? 0x3d4a2a : 0x8d949c;
      geo = merge([
        ball(0.14, body, [-0.12, 0.16, 0]),
        ball(0.14, body, [0.15, 0.16, 0.05]),
        box(0.06, 0.08, 0.06, 0x222222, [-0.12, 0.33, 0]),
        box(0.06, 0.08, 0.06, 0x222222, [0.15, 0.33, 0.05]),
      ]);
    } else if (type === "sticky") {
      geo = merge([
        box(0.24, 0.24, 0.09, 0xc96a1e, [-0.13, 0.18, 0]), box(0.25, 0.05, 0.1, 0x8a4a12, [-0.13, 0.3, 0]),
        box(0.24, 0.24, 0.09, 0xc96a1e, [0.16, 0.18, 0.05]), box(0.25, 0.05, 0.1, 0x8a4a12, [0.16, 0.3, 0.05]),
      ]);
    } else if (type === "thermite") {
      geo = merge([
        cyl(0.045, 0.045, 0.44, 0x8a8f96, [-0.1, 0.14, 0], [0, 0, Math.PI / 2]),
        cyl(0.055, 0.055, 0.08, 0xd8d8d8, [-0.3, 0.14, 0], [0, 0, Math.PI / 2]),
        cyl(0.045, 0.045, 0.44, 0x7a7f86, [0.14, 0.2, 0.06], [0, 0, Math.PI / 2]),
        cyl(0.055, 0.055, 0.08, 0xd8d8d8, [-0.06, 0.2, 0.06], [0, 0, Math.PI / 2]),
      ]);
    } else if (type === "drill") {
      geo = merge([
        cyl(0.075, 0.09, 0.26, 0x2e3138, [-0.13, 0.16, 0]), cyl(0.09, 0.09, 0.05, 0xc22e20, [-0.13, 0.05, 0]),
        cyl(0.075, 0.09, 0.26, 0x2e3138, [0.16, 0.16, 0.05]), cyl(0.09, 0.09, 0.05, 0xc22e20, [0.16, 0.05, 0.05]),
      ]);
    } else if (type === "c4") {
      geo = merge([
        box(0.34, 0.12, 0.22, 0x3a3f36, [-0.14, 0.08, 0]), box(0.35, 0.03, 0.23, 0x2a2e26, [-0.14, 0.15, 0]),
        box(0.34, 0.12, 0.22, 0x3a3f36, [0.18, 0.08, 0.06]), box(0.35, 0.03, 0.23, 0x2a2e26, [0.18, 0.15, 0.06]),
        cyl(0.008, 0.008, 0.3, 0x222222, [-0.26, 0.3, -0.05], [0, 0, 0.3]),
      ]);
    } else if (type === "mine") {
      geo = merge([
        cyl(0.16, 0.18, 0.07, 0x33382c, [-0.15, 0.04, 0]), cyl(0.06, 0.06, 0.03, 0xffb020, [-0.15, 0.09, 0]),
        cyl(0.16, 0.18, 0.07, 0x33382c, [0.18, 0.04, 0.06]), cyl(0.06, 0.06, 0.03, 0xffb020, [0.18, 0.09, 0.06]),
      ]);
    } else if (type === "stun") {
      geo = merge([
        cyl(0.08, 0.08, 0.34, 0x4a5560, [-0.12, 0.17, 0]), cyl(0.09, 0.09, 0.05, 0x22282e, [-0.12, 0.24, 0]),
        cyl(0.08, 0.08, 0.34, 0x4a5560, [0.15, 0.17, 0.05]), cyl(0.09, 0.09, 0.05, 0x22282e, [0.15, 0.24, 0.05]),
      ]);
    } else if (type === "pulse") {
      geo = merge([
        box(0.22, 0.3, 0.1, 0x2c3438, [-0.13, 0.18, 0]), box(0.17, 0.22, 0.02, 0xff7a2a, [-0.13, 0.19, 0.06]),
        box(0.22, 0.3, 0.1, 0x2c3438, [0.16, 0.18, 0.05]), box(0.17, 0.22, 0.02, 0xff7a2a, [0.16, 0.19, 0.11]),
        cyl(0.008, 0.008, 0.24, 0x222222, [-0.04, 0.42, 0], [0, 0, -0.3]),
      ]);
    } else if (type === "gas") {
      geo = merge([
        cyl(0.085, 0.085, 0.32, 0xa8b545, [-0.12, 0.16, 0]), cyl(0.04, 0.04, 0.07, 0x2a2d30, [-0.12, 0.36, 0]),
        cyl(0.085, 0.085, 0.32, 0xa8b545, [0.15, 0.16, 0.05]), cyl(0.04, 0.04, 0.07, 0x2a2d30, [0.15, 0.36, 0.05]),
      ]);
    } else {
      geo = merge([
        box(0.48, 0.44, 0.2, 0x3f5a78, [0, 0.36, 0]),
        box(0.12, 0.18, 0.2, 0x3f5a78, [-0.17, 0.66, 0]),
        box(0.12, 0.18, 0.2, 0x3f5a78, [0.17, 0.66, 0]),
        box(0.14, 0.14, 0.08, 0x2a3a4e, [-0.1, 0.26, 0.13]),
        box(0.14, 0.14, 0.08, 0x2a3a4e, [0.1, 0.26, 0.13]),
      ]);
    }
    markSharedGeometry(geo);
    lootCache.set(type, geo);
  }
  const group = new THREE.Group();
  const item = new THREE.Mesh(geo, characterMaterial);
  item.castShadow = true;
  let ringMaterial = ringMaterials.get(type);
  if (!ringMaterial) {
    ringMaterial = new THREE.MeshBasicMaterial({ color: LOOT_COLORS[type], transparent: true, opacity: 0.75, depthWrite: false });
    ringMaterials.set(type, ringMaterial);
  }
  const ring = new THREE.Mesh(ringGeometry, ringMaterial);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.06;
  group.add(item, ring);
  return group;
}

/** One spinnable wheel: a Group whose rotation.x rolls it, tyre + hub merged. */

/* ------------------------------------------------- environmental dressing
 * Merged, vertex-coloured prop geometries for the InstancedPropRegistry.
 * Every builder returns ONE BufferGeometry with its origin at ground centre
 * (length along Z unless noted) so the world can instance thousands of props
 * at one draw call per type. Colours are near-white where per-instance tint
 * multiplies (barrels, wrecks); literal paint elsewhere.
 */

const wheelAt = (x: number, y: number, z: number, r: number, w: number, color = 0x1d1f22) =>
  cyl(r, r, w, color, [x, y, z], [0, 0, Math.PI / 2], 10);

/** Burned-out sedan husk: sagging shell, dark glass band, rust scabs, one door ajar. */
export function wreckSedanGeo(): Geo {
  const body = 0xffffff;
  return merge([
    box(1.8, 0.52, 4.4, body, [0, 0.5, 0]),
    box(1.7, 0.34, 1.1, body, [0, 0.72, 1.55], [0.16, 0, 0]), // hood
    box(1.62, 0.5, 2.0, 0x232830, [0, 1.0, -0.25]), // glasshouse band
    box(1.66, 0.09, 1.7, body, [0, 1.28, -0.3]), // roof
    box(1.84, 0.16, 0.3, 0x3a3d40, [0, 0.42, 2.2]),
    box(1.84, 0.16, 0.3, 0x3a3d40, [0, 0.42, -2.2]),
    box(0.5, 0.3, 0.04, 0x6e4a30, [0.4, 0.55, 2.21], [0, 0.2, 0.3]), // rust scab
    box(0.4, 0.26, 0.04, 0x7a5636, [-0.6, 0.48, -1.4], [0.1, -0.15, -0.2]),
    box(0.06, 0.52, 1.0, body, [1.15, 0.55, 0.35], [0, 0.65, 0]), // door swung open
    wheelAt(-0.82, 0.33, 1.45, 0.33, 0.2), wheelAt(0.82, 0.33, 1.45, 0.33, 0.2),
    wheelAt(-0.82, 0.33, -1.45, 0.33, 0.2), wheelAt(0.82, 0.28, -1.45, 0.28, 0.2, 0x2c2c2c), // one flat
  ]);
}

/** Abandoned military supply truck with canvas back. */
export function wreckTruckGeo(): Geo {
  const cab = 0xffffff;
  return merge([
    box(2.3, 1.5, 1.7, cab, [0, 1.25, 2.6]), // cab
    box(2.1, 0.55, 0.06, 0x22282e, [0, 1.62, 3.46]), // windshield
    box(2.2, 0.8, 1.1, cab, [0, 0.85, 4.0], [0.1, 0, 0]), // hood slope
    box(2.5, 2.5, 4.6, 0xd8d2c2, [0, 1.85, -1.4]), // canvas cargo box (separate tint band below)
    box(2.54, 0.5, 4.64, cab, [0, 0.85, -1.4]), // chassis skirt
    box(0.5, 0.4, 0.05, 0x6e4a30, [0.8, 1.1, 3.47]),
    wheelAt(-1.05, 0.5, 3.2, 0.5, 0.35), wheelAt(1.05, 0.5, 3.2, 0.5, 0.35),
    wheelAt(-1.05, 0.5, -0.6, 0.5, 0.35), wheelAt(1.05, 0.5, -0.6, 0.5, 0.35),
    wheelAt(-1.05, 0.5, -2.2, 0.5, 0.35), wheelAt(1.05, 0.5, -2.2, 0.5, 0.35),
  ]);
}

/** Delivery van, rear doors sprung open. */
export function wreckVanGeo(): Geo {
  const body = 0xffffff;
  return merge([
    box(1.95, 1.55, 4.5, body, [0, 1.12, 0]),
    box(1.85, 0.5, 0.05, 0x22282e, [0, 1.5, 2.26], [-0.18, 0, 0]), // windshield
    box(1.9, 0.5, 0.7, body, [0, 0.62, 2.45], [-0.35, 0, 0]), // snub nose
    box(0.06, 1.3, 0.85, body, [-1.25, 1.15, -2.5], [0, -0.5, 0]), // rear door open
    box(0.06, 1.3, 0.85, body, [1.25, 1.15, -2.5], [0, 0.35, 0]),
    box(0.7, 0.5, 0.04, 0x7a4a28, [0.3, 0.8, 2.26]),
    wheelAt(-0.9, 0.36, 1.5, 0.36, 0.22), wheelAt(0.9, 0.36, 1.5, 0.36, 0.22),
    wheelAt(-0.9, 0.36, -1.5, 0.36, 0.22), wheelAt(0.9, 0.36, -1.5, 0.36, 0.22),
  ]);
}

/** Yellow warehouse forklift (mast forward +Z, forks low). */
export function forkliftGeo(): Geo {
  const yel = 0xd8a41e;
  return merge([
    box(1.15, 0.75, 2.0, yel, [0, 0.62, -0.2]),
    box(1.05, 0.5, 0.7, yel, [0, 0.85, -1.35]), // counterweight
    box(0.5, 0.18, 0.5, 0x2c2c30, [0, 1.05, -0.5]), // seat
    box(0.09, 1.15, 0.09, 0x3a3d40, [-0.5, 1.55, -1.05]), box(0.09, 1.15, 0.09, 0x3a3d40, [0.5, 1.55, -1.05]),
    box(0.09, 1.15, 0.09, 0x3a3d40, [-0.5, 1.55, 0.35]), box(0.09, 1.15, 0.09, 0x3a3d40, [0.5, 1.55, 0.35]),
    box(1.1, 0.08, 1.6, 0x3a3d40, [0, 2.14, -0.35]), // overhead guard roof
    box(0.12, 2.5, 0.14, 0x2c2f33, [-0.45, 1.25, 1.05]), box(0.12, 2.5, 0.14, 0x2c2f33, [0.45, 1.25, 1.05]), // mast rails
    box(1.0, 0.12, 0.1, 0x2c2f33, [0, 2.35, 1.05]),
    box(0.95, 0.5, 0.06, 0x44484c, [0, 0.55, 1.13]), // carriage
    box(0.14, 0.05, 1.1, 0x565a5e, [-0.3, 0.06, 1.7]), box(0.14, 0.05, 1.1, 0x565a5e, [0.3, 0.06, 1.7]), // forks
    wheelAt(-0.52, 0.34, 0.75, 0.34, 0.22), wheelAt(0.52, 0.34, 0.75, 0.34, 0.22),
    wheelAt(-0.52, 0.26, -1.15, 0.26, 0.18), wheelAt(0.52, 0.26, -1.15, 0.26, 0.18),
  ]);
}

/** Dark green steel dumpster; top at 1.42 m reads as a throwable ledge. */
export function dumpsterGeo(): Geo {
  const g = 0xffffff;
  const parts: Geo[] = [
    box(2.15, 1.28, 1.18, g, [0, 0.78, 0]),
    box(2.15, 0.09, 1.18, 0x22261f, [0, 1.46, 0.02], [0.045, 0, 0]), // lid
    box(1.9, 0.18, 0.05, 0x1e241e, [0, 1.25, 0.6]), // front lip shadow line
  ];
  for (const rx of [-0.85, -0.43, 0, 0.43, 0.85]) parts.push(box(0.09, 1.1, 0.04, 0xe8e8e8, [rx, 0.8, 0.6]));
  for (const [cx2, cz2] of [[-0.9, -0.45], [0.9, -0.45], [-0.9, 0.45], [0.9, 0.45]] as const) {
    parts.push(cyl(0.09, 0.09, 0.08, 0x1c1e20, [cx2, 0.09, cz2], [0, 0, Math.PI / 2], 8));
  }
  return merge(parts);
}

/** Timber shipping pallet (1.2 × 1.0 m). */
export function palletGeo(): Geo {
  const parts: Geo[] = [];
  for (let i = 0; i < 5; i++) parts.push(box(1.2, 0.025, 0.14, 0x9a7a52, [0, 0.14, -0.44 + i * 0.22]));
  for (const sx of [-0.5, 0, 0.5]) parts.push(box(0.12, 0.1, 1.0, 0x7d6240, [sx, 0.065, 0]));
  for (let i = 0; i < 3; i++) parts.push(box(1.2, 0.02, 0.14, 0x8a6c46, [0, 0.015, -0.4 + i * 0.4]));
  return merge(parts);
}

/** Wooden cable spool (axis along X). */
export function spoolGeo(): Geo {
  return merge([
    cyl(0.78, 0.78, 0.08, 0x8a6a44, [-0.55, 0.78, 0], [0, 0, Math.PI / 2], 14),
    cyl(0.78, 0.78, 0.08, 0x8a6a44, [0.55, 0.78, 0], [0, 0, Math.PI / 2], 14),
    cyl(0.4, 0.4, 1.05, 0x6e5136, [0, 0.78, 0], [0, 0, Math.PI / 2], 10),
    cyl(0.56, 0.56, 0.7, 0x24262a, [0, 0.78, 0], [0, 0, Math.PI / 2], 12), // wound cable drum
  ]);
}

/** Pad-mounted electrical transformer box. */
export function transformerGeo(): Geo {
  const parts: Geo[] = [
    box(1.7, 1.35, 1.15, 0x5f6d62, [0, 0.68, 0]),
    box(1.8, 0.1, 1.25, 0x4c584e, [0, 1.4, 0]),
    box(0.4, 0.3, 0.03, 0xd8b23a, [0.3, 0.9, 0.59]), // warning plate
  ];
  for (let i = 0; i < 5; i++) parts.push(box(0.06, 1.1, 0.16, 0x49544a, [-0.6 + i * 0.3, 0.68, 0.63]));
  for (const bx of [-0.45, 0, 0.45]) {
    parts.push(cyl(0.05, 0.08, 0.34, 0xd8d4c8, [bx, 1.62, -0.2], [0, 0, 0], 8));
    parts.push(cyl(0.09, 0.09, 0.05, 0x8a8a86, [bx, 1.47, -0.2], [0, 0, 0], 8));
  }
  return merge(parts);
}

/** Gooseneck streetlight; arm reaches +X, head at the tip. */
export function streetlightGeo(): Geo {
  return merge([
    cyl(0.16, 0.22, 0.7, 0x596066, [0, 0.35, 0], [0, 0, 0], 8),
    cyl(0.07, 0.1, 6.4, 0x6d767e, [0, 3.6, 0], [0, 0, 0], 8),
    box(2.4, 0.09, 0.09, 0x6d767e, [1.15, 6.85, 0], [0, 0, 0.1]),
    box(0.78, 0.13, 0.3, 0x3c4148, [2.25, 6.95, 0]),
    box(0.62, 0.05, 0.2, 0xe8e0b8, [2.25, 6.87, 0]), // lamp lens
  ]);
}

/** Wooden utility power pole with twin crossarms (cables span between +X/-X tips). */
export function powerPoleGeo(): Geo {
  const parts: Geo[] = [
    cyl(0.13, 0.18, 9.4, 0x5d4630, [0, 4.7, 0], [0, 0, 0], 8),
    box(2.7, 0.16, 0.16, 0x6e5136, [0, 8.9, 0]),
    box(2.1, 0.14, 0.14, 0x6e5136, [0, 8.05, 0]),
  ];
  for (const ix of [-1.2, -0.4, 0.4, 1.2]) parts.push(cyl(0.045, 0.045, 0.16, 0xd8d4c8, [ix, 9.04, 0], [0, 0, 0], 6));
  for (const ix of [-0.95, 0.95]) parts.push(cyl(0.045, 0.045, 0.16, 0xd8d4c8, [ix, 8.19, 0], [0, 0, 0], 6));
  return merge(parts);
}

/** Traffic signal on a mast arm; heads face +Z (rotate the instance to aim). */
export function trafficLightGeo(): Geo {
  const parts: Geo[] = [
    cyl(0.08, 0.12, 4.8, 0x4c5258, [0, 2.4, 0], [0, 0, 0], 8),
    box(2.6, 0.1, 0.1, 0x4c5258, [1.25, 4.75, 0]),
    box(0.34, 1.0, 0.3, 0x22252a, [2.4, 4.2, 0]),
  ];
  const lampCols = [0xd83a2e, 0xe8a81e, 0x3ec85e];
  lampCols.forEach((c, i) => parts.push(cyl(0.11, 0.11, 0.05, c, [2.4, 4.52 - i * 0.32, 0.16], [Math.PI / 2, 0, 0], 10)));
  return merge(parts);
}

/** Yellow fire hydrant. */
export function hydrantGeo(): Geo {
  return merge([
    cyl(0.17, 0.2, 0.5, 0xd8a41e, [0, 0.28, 0], [0, 0, 0], 10),
    ball(0.16, 0xd8a41e, [0, 0.56, 0]),
    cyl(0.07, 0.07, 0.1, 0xb8881a, [0, 0.72, 0], [0, 0, 0], 6),
    cyl(0.07, 0.07, 0.16, 0xc4961e, [0.2, 0.38, 0], [0, 0, Math.PI / 2], 8),
    cyl(0.07, 0.07, 0.16, 0xc4961e, [-0.2, 0.38, 0], [0, 0, Math.PI / 2], 8),
    cyl(0.24, 0.26, 0.08, 0xb8881a, [0, 0.04, 0], [0, 0, 0], 10),
  ]);
}

/** Orange traffic cone with reflective band. */
export function coneGeo(): Geo {
  return merge([
    box(0.38, 0.045, 0.38, 0xc4521e, [0, 0.025, 0]),
    cyl(0.03, 0.17, 0.58, 0xe8641e, [0, 0.33, 0], [0, 0, 0], 10),
    cyl(0.095, 0.125, 0.18, 0xe8e4da, [0, 0.36, 0], [0, 0, 0], 10),
  ]);
}

/** Oil drum shell (white vertex colours — instance colour tints it red/blue/rust). */
export function barrelGeo(): Geo {
  return merge([
    cyl(0.3, 0.3, 0.9, 0xffffff, [0, 0.45, 0], [0, 0, 0], 12),
    cyl(0.325, 0.325, 0.06, 0xcfcfcf, [0, 0.28, 0], [0, 0, 0], 12),
    cyl(0.325, 0.325, 0.06, 0xcfcfcf, [0, 0.62, 0], [0, 0, 0], 12),
    cyl(0.29, 0.29, 0.03, 0x9a9a9a, [0, 0.91, 0], [0, 0, 0], 12),
  ]);
}

/** Rooftop HVAC unit with fan deck and grille face. */
export function hvacGeo(): Geo {
  return merge([
    box(2.2, 1.05, 1.6, 0x9aa0a4, [0, 0.53, 0]),
    box(2.3, 0.08, 1.7, 0x7d848a, [0, 1.1, 0]),
    cyl(0.46, 0.46, 0.1, 0x3c4046, [-0.45, 1.16, 0], [0, 0, 0], 14),
    cyl(0.16, 0.16, 0.16, 0x596066, [-0.45, 1.18, 0], [0, 0, 0], 10),
    cyl(0.46, 0.46, 0.1, 0x3c4046, [0.55, 1.16, 0.25], [0, 0, 0], 14),
    box(1.7, 0.75, 0.05, 0x2e3236, [0, 0.52, 0.82]), // grille
    box(0.18, 0.7, 0.18, 0x70787e, [1.0, 0.35, -0.6]),
  ]);
}

/** Vertical exhaust duct with rain cap. */
export function ductGeo(): Geo {
  return merge([
    cyl(0.34, 0.38, 1.7, 0xa8b0b4, [0, 0.85, 0], [0, 0, 0], 10),
    cyl(0.4, 0.4, 0.14, 0x70787e, [0, 1.15, 0], [0, 0, 0], 10),
    cyl(0.06, 0.55, 0.32, 0x596066, [0, 1.86, 0], [0, 0, 0], 10),
  ]);
}

/** Rooftop water tank on a low curb ring. */
export function waterTankGeo(): Geo {
  return merge([
    cyl(1.45, 1.5, 0.35, 0x6e6a62, [0, 0.18, 0], [0, 0, 0], 12),
    cyl(1.3, 1.3, 2.1, 0x8a7a62, [0, 1.4, 0], [0, 0, 0], 12),
    cyl(1.34, 1.34, 0.09, 0x596066, [0, 0.85, 0], [0, 0, 0], 12),
    cyl(1.34, 1.34, 0.09, 0x596066, [0, 1.95, 0], [0, 0, 0], 12),
    cyl(0.08, 1.5, 0.75, 0x4c4f52, [0, 2.8, 0], [0, 0, 0], 12),
    box(0.3, 2.2, 0.08, 0x3c4046, [1.32, 1.35, 0]), // ladder strip
  ]);
}

/** Satellite dish on a stub mast, tilted skyward. */
export function dishGeo(): Geo {
  const dish = new THREE.SphereGeometry(1.15, 14, 7, 0, Math.PI * 2, 0, 0.82);
  dish.rotateX(Math.PI + 0.85);
  dish.translate(0, 1.45, 0.25);
  return merge([
    cyl(0.09, 0.13, 1.0, 0x596066, [0, 0.5, 0], [0, 0, 0], 8),
    box(0.5, 0.12, 0.5, 0x70787e, [0, 0.06, 0]),
    paint(dish, 0xd8d8d2),
    cyl(0.025, 0.025, 1.0, 0x3c4046, [0, 1.45, 0.55], [0.9, 0, 0], 6),
    ball(0.07, 0x3c4046, [0, 1.62, 0.82]),
  ]);
}

/** Stacked sandbag firing wall (3 staggered rows of squashed sacks). */
export function sandbagGeo(): Geo {
  const parts: Geo[] = [];
  const tones = [0xa08c62, 0x96835a, 0xab976c];
  let k = 0;
  for (let row = 0; row < 3; row++) {
    const n = 4;
    for (let i = 0; i < n; i++) {
      const g = new THREE.SphereGeometry(0.5, 8, 6);
      g.scale(1.5, 0.42, 0.85);
      g.rotateY((k % 3) * 0.09 - 0.09);
      g.translate(-1.15 + i * 0.77 + (row % 2) * 0.22, 0.21 + row * 0.34, (k % 2 ? 0.03 : -0.03));
      parts.push(paint(g, tones[k++ % 3]));
    }
  }
  return merge(parts);
}

/** Concrete Jersey barrier (2.6 m) with a painted stripe. */
export function jerseyGeo(): Geo {
  return merge([
    box(2.6, 0.32, 0.58, 0xa8a294, [0, 0.16, 0]),
    box(2.6, 0.42, 0.4, 0xb0aa9c, [0, 0.52, 0]),
    box(2.6, 0.3, 0.24, 0xb8b2a2, [0, 0.87, 0]),
    box(2.6, 0.14, 0.02, 0xd8b23a, [0, 0.55, 0.21]),
    box(2.6, 0.14, 0.02, 0xd8b23a, [0, 0.55, -0.21]),
  ]);
}

/** Checkpoint boom gate: striped arm along +X from the pivot (instance tilts it up). */
export function boomGateGeo(): Geo {
  const parts: Geo[] = [
    box(0.55, 1.05, 0.5, 0xd8d3c3, [0, 0.53, 0]),
    box(0.57, 0.3, 0.52, 0xc43a26, [0, 0.85, 0]),
    cyl(0.09, 0.09, 0.56, 0x3c4046, [0, 1.05, 0], [Math.PI / 2, 0, 0], 8),
    box(0.7, 0.35, 0.4, 0x596066, [-0.55, 0.95, 0]), // counterweight
  ];
  for (let i = 0; i < 8; i++) {
    parts.push(box(0.55, 0.2, 0.07, i % 2 ? 0xd83a2e : 0xf0ece2, [0.55 + i * 0.55, 1.05, 0]));
  }
  return merge(parts);
}

/** Unit-height drainpipe (scale Y per instance), elbow at the top. */
export function drainpipeGeo(): Geo {
  return merge([
    cyl(0.06, 0.06, 1, 0x70787e, [0, 0.5, 0], [0, 0, 0], 7),
    cyl(0.06, 0.06, 0.4, 0x70787e, [0.16, 1.0, 0], [0, 0, Math.PI / 2], 7),
  ]);
}

/** Birch: pale banded trunk + light canopy blobs. */
export function birchGeo(): Geo {
  const parts: Geo[] = [
    cyl(0.1, 0.16, 4.4, 0xd8d8ce, [0, 2.2, 0], [0, 0, 0], 8),
    box(0.26, 0.07, 0.26, 0x3a3a36, [0, 1.1, 0]),
    box(0.24, 0.06, 0.24, 0x3a3a36, [0, 2.3, 0]),
    box(0.22, 0.06, 0.22, 0x3a3a36, [0, 3.4, 0]),
  ];
  const blob = (x: number, y: number, z: number, r: number, c: number) => {
    const g = new THREE.SphereGeometry(r, 9, 7);
    g.scale(1, 0.82, 1);
    g.translate(x, y, z);
    parts.push(paint(g, c));
  };
  blob(0, 5.1, 0, 1.7, 0x6d8a4e);
  blob(1.1, 4.3, 0.4, 1.15, 0x7a9a58);
  blob(-1.0, 4.5, -0.5, 1.05, 0x637f46);
  return merge(parts);
}

/** Low scrub bush (concealment blob pair). */
export function bushGeo(): Geo {
  const parts: Geo[] = [];
  const blob = (x: number, y: number, z: number, r: number, c: number) => {
    const g = new THREE.IcosahedronGeometry(r, 1);
    g.scale(1, 0.62, 1);
    g.translate(x, y, z);
    parts.push(paint(g, c));
  };
  blob(0, 0.5, 0, 0.95, 0x46543a);
  blob(0.55, 0.42, 0.3, 0.65, 0x51633f);
  blob(-0.5, 0.4, -0.25, 0.6, 0x3e4f34);
  return merge(parts);
}

/** Mossy boulder: jittered icosahedron with a green cap tint. */
export function rockGeo(): Geo {
  const g = new THREE.IcosahedronGeometry(1, 1);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const seen = new Map<string, number>();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const key = `${x.toFixed(2)}|${y.toFixed(2)}|${z.toFixed(2)}`;
    let s = seen.get(key);
    if (s === undefined) {
      const h = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453;
      s = 0.82 + (h - Math.floor(h)) * 0.42;
      seen.set(key, s);
    }
    pos.setXYZ(i, x * s, y * s * 0.78, z * s);
  }
  g.computeVertexNormals();
  return paint(g, 0x7d7a72);
}

/** Tall grass tuft: fanned blade triangles (vertex-coloured, DoubleSide material). */
export function tuftGeo(): Geo {
  const verts: number[] = [];
  const cols: number[] = [];
  const cA = new THREE.Color(0x5d7040), cB = new THREE.Color(0x8a9a58);
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + (i % 3) * 0.4;
    const lean = 0.22 + (i % 4) * 0.09;
    const hgt = 0.55 + ((i * 37) % 10) / 22;
    const bx = Math.cos(a) * 0.05, bz = Math.sin(a) * 0.05;
    const tx = Math.cos(a) * lean, tz = Math.sin(a) * lean;
    const px = -Math.sin(a) * 0.045, pz = Math.cos(a) * 0.045;
    verts.push(bx - px, 0, bz - pz, bx + px, 0, bz + pz, tx, hgt, tz);
    const c = i % 2 ? cA : cB;
    cols.push(c.r, c.g, c.b, c.r, c.g, c.b, c.r * 1.15, c.g * 1.15, c.b * 1.15);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(cols, 3));
  g.computeVertexNormals();
  return g;
}

function vehicleWheel(r: number, w: number) {
  const spin = new THREE.Group();
  const geometry = getSharedGeometry(`models:vehicle-wheel:${r}:${w}`, () => {
    const tyre = paint(new THREE.CylinderGeometry(r, r, w, 14).rotateZ(Math.PI / 2), 0x171717);
    const hub = paint(new THREE.CylinderGeometry(r * 0.45, r * 0.45, w + 0.03, 8).rotateZ(Math.PI / 2), 0x8f8f8a);
    return merge([tyre, hub]);
  });
  const mesh = new THREE.Mesh(geometry, characterMaterial);
  mesh.castShadow = true;
  spin.add(mesh);
  return spin;
}

function vehicleFinish(group: THREE.Group, spin: THREE.Group[], steer: THREE.Group[], squash: THREE.Group[] = [], bars: THREE.Group[] = []) {
  group.rotation.order = "YXZ";
  group.userData.spin = spin;
  group.userData.steer = steer;
  group.userData.squash = squash;
  group.userData.bars = bars;
  group.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });
  return group;
}

/** Quad bike: rider up front, exposed standing gunner on the rear rack. */
export function createATV() {
  const paintJob = 0x9a8548; // desert tan
  const dark = 0x2c2c28;
  const mat = characterMaterial.clone();
  const bodyGeo = cacheSharedGeometry("models:vehicle:atv-body", merge([
      box(1.02, 0.09, 1.35, dark, [0, 0.4, 0]), // floorboards
      box(0.8, 0.4, 0.75, paintJob, [0, 0.72, 0.6], [-0.15, 0, 0]), // front cowl
      box(0.72, 0.05, 0.42, dark, [0, 0.94, 0.92]), // front rack
      box(0.44, 0.2, 0.5, paintJob, [0, 0.86, 0.18]), // tank
      box(0.48, 0.18, 0.95, 0x37302a, [0, 0.88, -0.28]), // saddle
      box(0.7, 0.35, 0.5, paintJob, [0, 0.62, -0.85]), // rear body
      box(0.88, 0.06, 0.6, dark, [0, 0.82, -0.95]), // rear rack (gunner stands here)
      box(0.26, 0.07, 0.8, paintJob, [-0.52, 0.66, 0.72]),
      box(0.26, 0.07, 0.8, paintJob, [0.52, 0.66, 0.72]),
      box(0.26, 0.07, 0.8, paintJob, [-0.52, 0.66, -0.72]),
      box(0.26, 0.07, 0.8, paintJob, [0.52, 0.66, -0.72]),
      box(0.3, 0.14, 0.05, 0xfff2b0, [0, 0.82, 1.0], [-0.15, 0, 0]), // headlight
      box(0.7, 0.08, 0.08, dark, [0, 0.52, 1.14]), // bullbar
      box(0.08, 0.3, 0.08, dark, [-0.3, 0.62, 1.1]),
      box(0.08, 0.3, 0.08, dark, [0.3, 0.62, 1.1]),
      cyl(0.04, 0.05, 0.45, 0x8a8a8a, [0.3, 0.55, -1.05], [Math.PI / 2, 0, 0], 8), // exhaust
    ]));
  const body = new THREE.Mesh(bodyGeo, mat);
  const group = new THREE.Group();
  group.add(body);
  const spin: THREE.Group[] = [];
  const steer: THREE.Group[] = [];
  const squash: THREE.Group[] = [];
  for (const [x, z, front] of [[0.52, 0.72, true], [-0.52, 0.72, true], [0.52, -0.72, false], [-0.52, -0.72, false]] as const) {
    const w = vehicleWheel(0.34, 0.24);
    // wheels share the charrable material
    (w.children[0] as THREE.Mesh).material = mat;
    // squash wrapper (never spins): scale.y here flattens a burst tire
    const sq = new THREE.Group();
    sq.position.set(x, 0.34, z);
    sq.add(w);
    squash.push(sq);
    if (front) {
      const pivot = new THREE.Group();
      pivot.position.copy(sq.position);
      sq.position.set(0, 0, 0);
      pivot.add(sq);
      group.add(pivot);
      steer.push(pivot);
    } else {
      group.add(sq);
    }
    spin.push(w);
  }
  // handlebar yaws with the steering, like the front wheels
  const bars = new THREE.Group();
  bars.position.set(0, 0.98, 0.5);
  const stem = new THREE.Mesh(cacheSharedGeometry("models:vehicle:atv-stem", paint(new THREE.CylinderGeometry(0.035, 0.035, 0.42, 8), dark)), mat);
  stem.position.set(0, 0.05, 0.02);
  stem.rotation.x = 0.3;
  const bar = new THREE.Mesh(cacheSharedGeometry("models:vehicle:atv-bar", paint(new THREE.BoxGeometry(0.66, 0.05, 0.05), dark)), mat);
  bar.position.set(0, 0.2, -0.05);
  bars.add(stem, bar);
  for (const sx of [-0.33, 0.33] as const) {
    const grip = new THREE.Mesh(cacheSharedGeometry("models:vehicle:atv-grip", paint(new THREE.BoxGeometry(0.14, 0.06, 0.06), 0x171717)), mat);
    grip.position.set(sx, 0.2, -0.05);
    bars.add(grip);
  }
  group.add(bars);
  return vehicleFinish(group, spin, steer, squash, [bars]);
}

/** 4-seat soft-top SUV: open window apertures between pillars for lean-outs. */
export function createSUV() {
  const paintJob = 0x5d6a58; // sage green-grey
  const dark = 0x23261f;
  const seatC = 0x3d3a30;
  const mat = characterMaterial.clone();
  const parts = [
    box(1.9, 0.55, 4.3, paintJob, [0, 0.68, 0]), // lower body
    box(1.84, 0.18, 1.15, paintJob, [0, 1.0, 1.6], [-0.06, 0, 0]), // hood
    box(1.95, 0.28, 0.18, dark, [0, 0.5, 2.2]), // bumpers
    box(1.95, 0.28, 0.18, dark, [0, 0.52, -2.2]),
    box(1.2, 0.3, 0.06, 0x1e2120, [0, 0.82, 2.16]), // grille
    box(0.34, 0.16, 0.05, 0xfff2b0, [-0.68, 0.84, 2.16]), // headlights
    box(0.34, 0.16, 0.05, 0xfff2b0, [0.68, 0.84, 2.16]),
    box(0.3, 0.14, 0.05, 0xb03a30, [-0.72, 0.85, -2.16]), // taillights
    box(0.3, 0.14, 0.05, 0xb03a30, [0.72, 0.85, -2.16]),
    box(0.06, 0.2, 2.6, dark, [-0.97, 0.42, 0]), // rocker steps
    box(0.06, 0.2, 2.6, dark, [0.97, 0.42, 0]),
    // cabin pillars (open apertures between them = the lean-out windows)
    box(0.09, 0.95, 0.09, paintJob, [-0.86, 1.42, 1.18], [0.38, 0, 0]), // A-pillars
    box(0.09, 0.95, 0.09, paintJob, [0.86, 1.42, 1.18], [0.38, 0, 0]),
    box(0.08, 0.82, 0.08, paintJob, [-0.9, 1.4, -0.05]), // B-pillars
    box(0.08, 0.82, 0.08, paintJob, [0.9, 1.4, -0.05]),
    box(0.1, 0.85, 0.16, paintJob, [-0.88, 1.4, -1.62]), // C-pillars
    box(0.1, 0.85, 0.16, paintJob, [0.88, 1.4, -1.62]),
    box(1.84, 0.09, 2.85, paintJob, [0, 1.82, -0.22]), // roof
    box(0.05, 0.05, 2.2, dark, [-0.7, 1.9, -0.22]), // roof rails
    box(0.05, 0.05, 2.2, dark, [0.7, 1.9, -0.22]),
    box(1.7, 0.22, 0.4, dark, [0, 1.05, 1.22]), // dash
    cyl(0.19, 0.19, 0.04, 0x1c1c1c, [0.48, 1.12, 1.02], [1.1, 0, 0], 12), // steering wheel
    box(0.3, 0.3, 0.9, dark, [0, 0.85, 0.55]), // console
    // front seats (cushion + backrest)
    box(0.56, 0.16, 0.55, seatC, [-0.48, 0.78, 0.8]),
    box(0.56, 0.62, 0.14, seatC, [-0.48, 1.08, 0.52], [-0.12, 0, 0]),
    box(0.56, 0.16, 0.55, seatC, [0.48, 0.78, 0.8]),
    box(0.56, 0.62, 0.14, seatC, [0.48, 1.08, 0.52], [-0.12, 0, 0]),
    // rear bench
    box(1.5, 0.18, 0.55, seatC, [0, 0.78, -0.8]),
    box(1.5, 0.6, 0.14, seatC, [0, 1.08, -1.08], [-0.12, 0, 0]),
    box(0.16, 0.1, 0.04, dark, [-1.02, 1.32, 1.15]), // mirrors
    box(0.16, 0.1, 0.04, dark, [1.02, 1.32, 1.15]),
    cyl(0.045, 0.045, 0.3, 0x8a8a8a, [-0.7, 0.32, -2.25], [Math.PI / 2, 0, 0], 8), // exhaust
  ];
  const body = new THREE.Mesh(cacheSharedGeometry("models:vehicle:suv-body", merge(parts)), mat);
  const group = new THREE.Group();
  group.add(body);
  const spin: THREE.Group[] = [];
  const steer: THREE.Group[] = [];
  const squash: THREE.Group[] = [];
  for (const [x, z, front] of [[0.82, 1.42, true], [-0.82, 1.42, true], [0.82, -1.42, false], [-0.82, -1.42, false]] as const) {
    const w = vehicleWheel(0.42, 0.3);
    (w.children[0] as THREE.Mesh).material = mat;
    const sq = new THREE.Group();
    sq.position.set(x, 0.42, z);
    sq.add(w);
    squash.push(sq);
    if (front) {
      const pivot = new THREE.Group();
      pivot.position.copy(sq.position);
      sq.position.set(0, 0, 0);
      pivot.add(sq);
      group.add(pivot);
      steer.push(pivot);
    } else {
      group.add(sq);
    }
    spin.push(w);
  }
  // rear-mounted spare
  const spare = new THREE.Mesh(cacheSharedGeometry("models:vehicle:suv-spare", paint(new THREE.CylinderGeometry(0.4, 0.4, 0.24, 14).rotateX(Math.PI / 2), 0x171717)), mat);
  spare.position.set(0, 0.95, -2.32);
  group.add(spare);
  return vehicleFinish(group, spin, steer, squash);
}
