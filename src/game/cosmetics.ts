import * as THREE from "three";
import type { MagSlot, MuzzleSlot, OpticId, WeaponId } from "./config";
import { gunGeometry, PALETTES, type HeadStyle, type Palette, type SoldierKind } from "./models";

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
  head: HeadStyle;
  ghillie?: boolean;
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
  { id: "recruit", name: "Recruit", blurb: "Standard issue fatigues", unlock: { kind: "free" }, palette: PALETTES.player, head: "spetsnaz" },
  { id: "nightops", name: "Night Ops", blurb: "Charcoal kit, sky-blue accents", unlock: { kind: "free" }, palette: p({ jacket: 0x3d454f, pants: 0x2f353d, vest: 0x23272d, pack: 0x2b3036, helmet: 0x3a4048, boots: 0x1c1c1c, glove: 0x1a1a1a, accent: 0x36c2ff }), head: "helmet" },
  { id: "desert", name: "Desert Nomad", blurb: "Sand and rust for open ground", unlock: { kind: "coins", price: 300 }, palette: p({ jacket: 0xcfae78, pants: 0x9c8055, vest: 0x6e5a3a, pack: 0x7a6140, helmet: 0xbfa06a, accent: 0xb5452e }), head: "bandana" },
  { id: "ghillie", name: "Ghillie Suit", blurb: "Moss, leaf and mud", unlock: { kind: "coins", price: 800 }, palette: p({ jacket: 0x7f8f48, pants: 0x6a773c, vest: 0x59662f, pack: 0x66733a, helmet: 0x76853f, glove: 0x4a5530, accent: 0x9cb052 }), head: "boonie", ghillie: true },
  { id: "redfury", name: "Red Fury", blurb: "Red jacket, night ops kit", unlock: { kind: "coins", price: 900 }, palette: p({ jacket: 0xc23a2c, pants: 0x34363c, vest: 0x25262a, pack: 0x3a3b40, helmet: 0x2a2a2e, accent: 0xffc72e }), head: "cap" },
  { id: "arctic", name: "Arctic Fox", blurb: "Snow white, ice blue trim", unlock: { kind: "coins", price: 1200 }, palette: p({ jacket: 0xdfe6ea, pants: 0xb4c0c8, vest: 0x7f8c95, pack: 0x93a1ab, helmet: 0xe8eef1, glove: 0x6b757c, accent: 0x5cb8e6 }), head: "beanie" },
  { id: "phantom", name: "Phantom", blurb: "Violet shadows, neon edge", unlock: { kind: "coins", price: 1500 }, palette: p({ jacket: 0x342a4a, pants: 0x271f38, vest: 0x1a1426, pack: 0x3d3157, helmet: 0x41365e, boots: 0x120e1a, glove: 0x181222, accent: 0xb44dff }), head: "skull" },
  { id: "cyber", name: "Cyber Runner", blurb: "Teal chassis, magenta circuit", unlock: { kind: "coins", price: 2000 }, palette: p({ jacket: 0x14424a, pants: 0x102f36, vest: 0x0b1e24, pack: 0x1a5560, helmet: 0x1d5a66, boots: 0x0a1418, glove: 0x0e2a30, accent: 0xff3d9a }), head: "cap" },
  { id: "magma", name: "Magma", blurb: "Obsidian shell, molten core", unlock: { kind: "coins", price: 2500 }, palette: p({ jacket: 0x2a211c, pants: 0x201915, vest: 0x17110e, pack: 0x3d2b20, helmet: 0x33261d, boots: 0x120d0a, glove: 0x1a130e, accent: 0xff6a1c }), head: "heavy" },
  { id: "goldboss", name: "Golden Boss", blurb: "24-karat everything", unlock: { kind: "coins", price: 3000 }, palette: p({ jacket: 0xe0ae35, pants: 0x2f2b25, vest: 0x3b3224, pack: 0x4a3d28, helmet: 0xe8bb48, glove: 0x1f1b16, accent: 0xffffff }), head: "spetsnaz" },
  { id: "champion", name: "Chicken Champion", blurb: "Winner winner — win 1 match to unlock", unlock: { kind: "wins", count: 1 }, palette: p({ jacket: 0xf2f0e6, pants: 0xd8482f, vest: 0xf2a900, pack: 0xd8482f, helmet: 0xf2f0e6, glove: 0xf2a900, accent: 0xd8482f }), head: "helmet" },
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

/* Bot appearances: several looks per enemy kind (skin tone varies with the
 * look so the geometry cache stays small). Picked randomly per bot at spawn. */
export interface BotLook {
  palette: Palette;
  head: HeadStyle;
  ghillie?: boolean;
}

const BOT_SKINS = [0xc8956f, 0xb98560, 0x9a6a47, 0xddb08c];
const bl = (i: number, o: Partial<Palette>, head: HeadStyle, ghillie?: boolean): BotLook => ({
  palette: { ...PALETTES.player, ...o, skin: BOT_SKINS[i % BOT_SKINS.length] },
  head,
  ghillie,
});

export const BOT_VARIANTS: Record<Exclude<SoldierKind, "player">, BotLook[]> = {
  grunt: [
    bl(0, { jacket: 0xbd8f5c, pants: 0x55699a, vest: 0x4a3f33, pack: 0x6a5a49, helmet: 0x856c50, accent: 0xb33a2b }, "helmet"),
    bl(1, { jacket: 0x6f8fae, pants: 0x4c4f58, vest: 0x383c44, pack: 0x5a5347, helmet: 0x5f6772, accent: 0xe8e0c8 }, "cap"),
    bl(2, { jacket: 0xa9ad86, pants: 0x7b6a4c, vest: 0x5a553f, pack: 0x4f5a44, helmet: 0x8b8f70, accent: 0x3f6fa8 }, "beanie"),
    bl(3, { jacket: 0x8b6bab, pants: 0x4a4a52, vest: 0x35333c, pack: 0x5e5748, helmet: 0x4d4856, accent: 0xf0b43c }, "bandana"),
    bl(4, { jacket: 0x9c5a44, pants: 0x6a6f58, vest: 0x4b4438, pack: 0x706046, helmet: 0x7d7a68, accent: 0xdedede }, "spetsnaz"),
  ],
  rusher: [
    bl(0, { jacket: 0xc93f2f, pants: 0x35353b, vest: 0x26262b, pack: 0x3d3d42, helmet: 0x27272b, accent: 0xff5a36 }, "bandana"),
    bl(1, { jacket: 0xd97a2a, pants: 0x3a3a3f, vest: 0x2a2a2d, pack: 0x45403a, helmet: 0x303034, accent: 0xffd23c }, "skull"),
  ],
  sniper: [
    bl(0, { jacket: 0x8d9a52, pants: 0x6e7846, vest: 0x59653a, pack: 0x73804a, helmet: 0x707e46, accent: 0x9cb052, glove: 0x4a5530 }, "boonie", true),
  ],
  heavy: [
    bl(0, { jacket: 0x68707c, pants: 0x4a5059, vest: 0x2d3137, pack: 0x474d55, helmet: 0x7a838e, accent: 0xff9d20 }, "heavy"),
  ],
};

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

export function gunSkinGeometry(weapon: WeaponId, skinId: string | undefined, optic: OpticId = "iron", bare = false, noParts = false, muzzleSlot: MuzzleSlot = "standard", magSlot: MagSlot = "standard"): Geo {
  const skin = gunSkinById(skinId);
  const base = gunGeometry(weapon, optic, bare, noParts, muzzleSlot, magSlot);
  if (skin.id === "standard") return base;
  const key = `${weapon}:${skin.id}:${optic}:${bare ? 1 : 0}:${noParts ? 1 : 0}:${muzzleSlot}:${magSlot}`;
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
