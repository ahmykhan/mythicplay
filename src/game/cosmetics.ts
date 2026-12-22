import * as THREE from "three";
import type { WeaponId } from "./config";
import { gunGeometry, PALETTES, type Palette } from "./models";

/**
 * Cosmetics shop: character outfits (soldier palettes) and gun skins
 * (vertex-colour remaps of the shared gun geometry). Purely cosmetic —
 * nothing here affects stats, hitboxes or gameplay.
 */

export type Unlock =
  | { kind: "free" }
  | { kind: "coins"; price: number }
  | { kind: "wins"; count: number };

export interface OutfitDef {
  id: string;
  name: string;
  blurb: string;
  unlock: Unlock;
  palette: Palette;
}

export interface GunSkinDef {
  id: string;
  name: string;
  blurb: string;
  unlock: Unlock;
  /** replacement colours for the gun's base colour roles */
  map: { dark: number; metal: number; wood: number; grip: number };
}

const p = (o: Partial<Palette>): Palette => ({ ...PALETTES.player, ...o });

export const OUTFITS: OutfitDef[] = [
  { id: "recruit", name: "Recruit", blurb: "Standard issue fatigues", unlock: { kind: "free" }, palette: PALETTES.player },
  { id: "nightops", name: "Night Ops", blurb: "Charcoal kit, sky-blue accents", unlock: { kind: "free" }, palette: p({ jacket: 0x2e333b, pants: 0x23262c, vest: 0x17191d, pack: 0x2a2d33, helmet: 0x3a3f47, boots: 0x111214, glove: 0x111214, accent: 0x38b6ff }) },
  { id: "desert", name: "Desert Nomad", blurb: "Sand and rust for open ground", unlock: { kind: "coins", price: 300 }, palette: p({ jacket: 0xc2a878, pants: 0xa8905e, vest: 0x8a6f47, pack: 0xb08d57, helmet: 0xbfa06d, skin: 0xc8956f, boots: 0x6e5233, glove: 0x5d4630, accent: 0xb33a2b }) },
  { id: "ghillie", name: "Ghillie Suit", blurb: "Moss, leaf and mud", unlock: { kind: "coins", price: 800 }, palette: p({ jacket: 0x5c6e3e, pants: 0x4b5a34, vest: 0x3f4a2b, pack: 0x55663a, helmet: 0x66783f, skin: 0x9a7a52, boots: 0x3a3222, glove: 0x2e3323, accent: 0x8fae4e }) },
  { id: "redfury", name: "Red Fury", blurb: "Black ops, blood red trim", unlock: { kind: "coins", price: 900 }, palette: p({ jacket: 0x26262b, pants: 0x1c1c20, vest: 0x141416, pack: 0x7a1f1f, helmet: 0x2c2c31, boots: 0x101010, glove: 0x151515, accent: 0xe8402f }) },
  { id: "arctic", name: "Arctic Fox", blurb: "Snow white, ice blue boots", unlock: { kind: "coins", price: 1200 }, palette: p({ jacket: 0xe8ecee, pants: 0xd4dade, vest: 0xb9c2c8, pack: 0xe2e7ea, helmet: 0xf2f4f5, skin: 0xd8a87e, boots: 0x9db8c8, glove: 0x8d9aa3, accent: 0x38b6ff }) },
  { id: "phantom", name: "Phantom", blurb: "Violet shadows, neon edge", unlock: { kind: "coins", price: 1500 }, palette: p({ jacket: 0x342a4a, pants: 0x271f38, vest: 0x1a1426, pack: 0x3d3157, helmet: 0x41365e, boots: 0x120e1a, glove: 0x181222, accent: 0xb44dff }) },
  { id: "cyber", name: "Cyber Runner", blurb: "Teal chassis, magenta circuit", unlock: { kind: "coins", price: 2000 }, palette: p({ jacket: 0x14424a, pants: 0x102f36, vest: 0x0b1e24, pack: 0x1a5560, helmet: 0x1d5a66, boots: 0x0a1418, glove: 0x0e2a30, accent: 0xff3d9a }) },
  { id: "magma", name: "Magma", blurb: "Obsidian shell, molten core", unlock: { kind: "coins", price: 2500 }, palette: p({ jacket: 0x2a211c, pants: 0x201915, vest: 0x17110e, pack: 0x3d2b20, helmet: 0x33261d, boots: 0x120d0a, glove: 0x1a130e, accent: 0xff6a1c }) },
  { id: "goldboss", name: "Golden Boss", blurb: "24-karat everything", unlock: { kind: "coins", price: 3000 }, palette: p({ jacket: 0xd8a41c, pants: 0x2a211a, vest: 0x8a6410, pack: 0xc29214, helmet: 0xe8b62a, skin: 0xc8956f, boots: 0x1d1712, glove: 0x241a0d, accent: 0xffffff }) },
  { id: "champion", name: "Chicken Champion", blurb: "Winner winner — win 1 match to unlock", unlock: { kind: "wins", count: 1 }, palette: p({ jacket: 0xf2f2f2, pants: 0xe8e0d0, vest: 0xff9d20, pack: 0xf5f5f5, helmet: 0xe8402f, skin: 0xc8956f, boots: 0xb33a2b, glove: 0x8a2a1f, accent: 0xffd21f }) },
];

export const GUN_SKINS: GunSkinDef[] = [
  { id: "standard", name: "Standard", blurb: "Factory finish", unlock: { kind: "free" }, map: { dark: 0x222426, metal: 0x3a3d40, wood: 0x74461f, grip: 0x6e6248 } },
  { id: "desertstorm", name: "Desert Storm", blurb: "Baked sand camo tones", unlock: { kind: "coins", price: 250 }, map: { dark: 0x8a7350, metal: 0xa8905e, wood: 0xbfa06d, grip: 0xc2a878 } },
  { id: "crimson", name: "Crimson Fang", blurb: "Blood red receiver", unlock: { kind: "coins", price: 500 }, map: { dark: 0x5e1414, metal: 0x8a1f1f, wood: 0x2a2a2e, grip: 0xb33a2b } },
  { id: "toxic", name: "Toxic Waste", blurb: "Radioactive green", unlock: { kind: "coins", price: 800 }, map: { dark: 0x1e3311, metal: 0x8fe06a, wood: 0x2e4a1a, grip: 0x5da83a } },
  { id: "arcticwolf", name: "Arctic Wolf", blurb: "Snow receiver, ice accents", unlock: { kind: "coins", price: 700 }, map: { dark: 0xdfe5e8, metal: 0x9db8c8, wood: 0xeef2f4, grip: 0xb9c2c8 } },
  { id: "phantomviolet", name: "Phantom Violet", blurb: "Ultraviolet night finish", unlock: { kind: "coins", price: 1000 }, map: { dark: 0x2a1a4a, metal: 0x6a3df0, wood: 0x1a1030, grip: 0x8a5cff } },
  { id: "magmacore", name: "Magma Core", blurb: "Black shell, molten trim", unlock: { kind: "coins", price: 1200 }, map: { dark: 0x1a100c, metal: 0xff6a1c, wood: 0x2e1c12, grip: 0xd84a10 } },
  { id: "goldboss", name: "24K Gold Boss", blurb: "Solid gold. Loud and proud", unlock: { kind: "coins", price: 1500 }, map: { dark: 0x8a6410, metal: 0xffd21f, wood: 0xc29214, grip: 0xe8b62a } },
  { id: "prism", name: "Prism", blurb: "Every colour Bard could want", unlock: { kind: "coins", price: 2000 }, map: { dark: 0xd83df0, metal: 0x38e8d8, wood: 0xff8a1c, grip: 0x8fe06a } },
];

export const outfitById = (id: string | undefined): OutfitDef => OUTFITS.find((o) => o.id === id) ?? OUTFITS[0];
export const gunSkinById = (id: string | undefined): GunSkinDef => GUN_SKINS.find((g) => g.id === id) ?? GUN_SKINS[0];

export interface CosmeticOwnership {
  outfitsOwned: string[];
  gunSkinsOwned: string[];
  wins: number;
}

export function isOutfitOwned(def: OutfitDef, p: CosmeticOwnership) {
  return def.unlock.kind === "free" || p.outfitsOwned.includes(def.id) || (def.unlock.kind === "wins" && p.wins >= def.unlock.count);
}

export function isGunSkinOwned(def: GunSkinDef, p: CosmeticOwnership) {
  return def.unlock.kind === "free" || p.gunSkinsOwned.includes(def.id) || (def.unlock.kind === "wins" && p.wins >= def.unlock.count);
}

export function unlockLabel(unlock: Unlock): string {
  return unlock.kind === "free" ? "Owned" : unlock.kind === "coins" ? `${unlock.price} coins` : `Win ${unlock.count} match${unlock.count > 1 ? "es" : ""}`;
}

/* Gun skins: clone the shared gun geometry and remap its baked vertex colours
 * by base-colour role. Results are cached per weapon+skin and never disposed. */
type Geo = THREE.BufferGeometry;

const BASE_ROLES: { key: keyof GunSkinDef["map"]; bases: number[] }[] = [
  { key: "dark", bases: [0x222426] },
  { key: "metal", bases: [0x3a3d40] },
  { key: "wood", bases: [0x74461f] },
  { key: "grip", bases: [0x6e6248, 0x4a5058] },
];

const skinCache = new Map<string, Geo>();

export function gunSkinGeometry(weapon: WeaponId, skinId: string | undefined): Geo {
  const skin = gunSkinById(skinId);
  const base = gunGeometry(weapon);
  if (skin.id === "standard") return base;
  const key = `${weapon}:${skin.id}`;
  let g = skinCache.get(key);
  if (g) return g;
  g = base.clone();
  const attr = g.getAttribute("color");
  if (!attr) {
    skinCache.set(key, g);
    return g;
  }
  const roles = BASE_ROLES.map(({ key: role, bases }) => ({
    out: new THREE.Color(skin.map[role]),
    tests: bases.map((b) => new THREE.Color(b)),
  }));
  const c = new THREE.Color();
  for (let i = 0; i < attr.count; i++) {
    c.setRGB(attr.getX(i), attr.getY(i), attr.getZ(i));
    let best: THREE.Color | null = null;
    let bestD = Infinity;
    for (const role of roles) {
      for (const t of role.tests) {
        const d = c.getHexString() === t.getHexString() ? 0 : (c.r - t.r) ** 2 + (c.g - t.g) ** 2 + (c.b - t.b) ** 2;
        if (d < bestD) {
          bestD = d;
          best = role.out;
        }
      }
    }
    if (best && bestD < 0.01) attr.setXYZ(i, best.r, best.g, best.b);
  }
  attr.needsUpdate = true;
  skinCache.set(key, g);
  return g;
}
