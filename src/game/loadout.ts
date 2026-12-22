import {
  ATTACHMENT_OPTIC,
  OPTIC_ATTACHMENT,
  WEAPON_OPTICS,
  WEAPON_ORDER,
  opticLegal,
  type MagSlot,
  type MuzzleSlot,
  type OpticId,
  type OpticSlot,
  type WeaponAttachments,
  type WeaponId,
} from "./config";
import { WEAPONS } from "./config";
import type { Nade, Perk } from "./types";

export type { MagSlot, MuzzleSlot, OpticSlot, WeaponAttachments };

export interface SavedLoadout {
  name: string;
  primary: WeaponId;
  secondary: WeaponId;
  lethal: Nade;
  tactical: Nade;
  perk: Perk;
  attachments: Partial<Record<WeaponId, WeaponAttachments>>;
}

export interface Loadout {
  primary: WeaponId;
  secondary: WeaponId;
  /** legacy slot optics, kept in sync from attachments (see syncLoadout) */
  primaryOptic: OpticId;
  secondaryOptic: OpticId;
  lethal: Nade;
  tactical: Nade;
  perk: Perk;
  /** per-weapon gunsmith attachments for all 15 weapons */
  attachments: Record<WeaponId, WeaponAttachments>;
  /** 3 community save slots */
  customSlots: SavedLoadout[];
}

export const PERKS: { id: Perk; name: string; desc: string }[] = [
  { id: "fastHands", name: "Fast Hands", desc: "Reload 25% faster" },
  { id: "lightweight", name: "Lightweight", desc: "Move 8% faster" },
  { id: "tracker", name: "Tracker", desc: "Hear enemy footsteps from much further away" },
];

/** Default attachments for a weapon: factory optic, plain muzzle/mag. */
export function defaultAttachments(id: WeaponId): WeaponAttachments {
  return {
    optic: OPTIC_ATTACHMENT[WEAPON_OPTICS[id]] ?? "reflex",
    muzzle: "standard",
    mag: "standard",
  };
}

export function defaultAttachmentRecord(): Record<WeaponId, WeaponAttachments> {
  const rec = {} as Record<WeaponId, WeaponAttachments>;
  for (const id of WEAPON_ORDER) rec[id] = defaultAttachments(id);
  return rec;
}

export const DEFAULT_LOADOUT: Loadout = {
  primary: "rifle",
  secondary: "smg",
  primaryOptic: WEAPON_OPTICS.rifle,
  secondaryOptic: WEAPON_OPTICS.smg,
  lethal: "frag",
  tactical: "smoke",
  perk: "lightweight",
  attachments: defaultAttachmentRecord(),
  customSlots: [],
};

const KEY = "lastzone.loadout.v1";

/** Weapon slot order for a loadout: primary, secondary, then the rest. */
export function slotOrder(l: Loadout): WeaponId[] {
  return [l.primary, l.secondary, ...WEAPON_ORDER.filter((w) => w !== l.primary && w !== l.secondary)];
}

/** In-match weapon slots: authentic 2-gun loadout, or all 15 in sandbox mode. */
export function loadoutSlots(l: Loadout, sandbox: boolean): WeaponId[] {
  return sandbox ? slotOrder(l) : [l.primary, l.secondary];
}

/** Keep the legacy primary/secondary optic fields synced from attachments. */
export function syncLoadout(l: Loadout): Loadout {
  return {
    ...l,
    primaryOptic: ATTACHMENT_OPTIC[l.attachments[l.primary].optic],
    secondaryOptic: ATTACHMENT_OPTIC[l.attachments[l.secondary].optic],
  };
}

/* ------------------------------------------------------------ meta presets */

export interface MetaPreset {
  name: string;
  primary: WeaponId;
  secondary: WeaponId;
  attachments: Partial<Record<WeaponId, WeaponAttachments>>;
}

export const META_PRESETS: MetaPreset[] = [
  {
    name: "ALL-ROUNDER",
    primary: "rifle",
    secondary: "mp46",
    attachments: {
      rifle: { optic: "optic2x", muzzle: "compensator", mag: "extended_mag" },
      mp46: { optic: "reflex", muzzle: "suppressor", mag: "fast_hands" },
    },
  },
  {
    name: "RUSHER",
    primary: "vx45",
    secondary: "st77",
    attachments: {
      vx45: { optic: "reflex", muzzle: "compensator", mag: "extended_mag" },
      st77: { optic: "optic2x", muzzle: "suppressor", mag: "extended_mag" },
    },
  },
  {
    name: "SNIPER META",
    primary: "sniper",
    secondary: "mcx13",
    attachments: {
      sniper: { optic: "sniper8x", muzzle: "suppressor", mag: "fast_hands" },
      mcx13: { optic: "reflex", muzzle: "compensator", mag: "extended_mag" },
    },
  },
  {
    name: "HEAVY BREACHER",
    primary: "ak762",
    secondary: "m870",
    attachments: {
      ak762: { optic: "optic2x", muzzle: "compensator", mag: "extended_mag" },
      m870: { optic: "iron", muzzle: "compensator", mag: "fast_hands" },
    },
  },
  {
    name: "SQUAD ANCHOR",
    primary: "pk249",
    secondary: "pp41",
    attachments: {
      pk249: { optic: "optic2x", muzzle: "suppressor", mag: "extended_mag" },
      pp41: { optic: "reflex", muzzle: "compensator", mag: "fast_hands" },
    },
  },
];

/** Apply a meta preset (weapons + their attachments); lethal/tactical/perk are kept. */
export function applyPreset(l: Loadout, preset: MetaPreset): Loadout {
  const attachments = { ...l.attachments };
  for (const [w, att] of Object.entries(preset.attachments)) {
    if (att) attachments[w as WeaponId] = { ...att };
  }
  return syncLoadout({ ...l, primary: preset.primary, secondary: preset.secondary, attachments });
}

/** Save the current loadout into community slot `i` (0..2). */
export function saveCustomSlot(l: Loadout, i: number): Loadout {
  const customSlots = [...l.customSlots];
  customSlots[i] = {
    name: `CUSTOM ${i + 1}`,
    primary: l.primary,
    secondary: l.secondary,
    lethal: l.lethal,
    tactical: l.tactical,
    perk: l.perk,
    attachments: { ...l.attachments },
  };
  return { ...l, customSlots: customSlots.slice(0, 3) };
}

/** Load a saved community loadout into the working loadout. */
export function applyCustomSlot(l: Loadout, saved: SavedLoadout): Loadout {
  const attachments = { ...l.attachments };
  for (const [w, att] of Object.entries(saved.attachments)) {
    if (att) attachments[w as WeaponId] = { ...cleanAttachments(w as WeaponId, att) };
  }
  return syncLoadout({
    ...l,
    primary: saved.primary,
    secondary: saved.secondary,
    lethal: saved.lethal,
    tactical: saved.tactical,
    perk: saved.perk,
    attachments,
  });
}

/* -------------------------------------------------------------- validation */

const OPTIC_SLOTS: OpticSlot[] = ["iron", "reflex", "optic2x", "scope4x", "sniper8x"];
const MUZZLES: MuzzleSlot[] = ["standard", "suppressor", "compensator"];
const MAGS: MagSlot[] = ["standard", "extended_mag", "fast_hands"];

function cleanAttachments(id: WeaponId, raw: Partial<WeaponAttachments> | undefined): WeaponAttachments {
  const base = defaultAttachments(id);
  if (!raw) return base;
  const optic = OPTIC_SLOTS.includes(raw.optic as OpticSlot) && opticLegal(WEAPONS[id], raw.optic as OpticSlot) ? (raw.optic as OpticSlot) : base.optic;
  return {
    optic,
    muzzle: MUZZLES.includes(raw.muzzle as MuzzleSlot) ? (raw.muzzle as MuzzleSlot) : "standard",
    mag: MAGS.includes(raw.mag as MagSlot) ? (raw.mag as MagSlot) : "standard",
  };
}

export function loadLoadout(): Loadout {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_LOADOUT, attachments: defaultAttachmentRecord(), customSlots: [] };
    const parsed = JSON.parse(raw) as Partial<Loadout>;
    const ok = (w: unknown): w is WeaponId => WEAPON_ORDER.includes(w as WeaponId);
    const nade = (n: unknown): n is Nade => n === "frag" || n === "smoke" || n === "molotov" || n === "flash" || n === "knife";
    const perk = (p: unknown): p is Perk => p === "fastHands" || p === "lightweight" || p === "tracker";
    const attachments = defaultAttachmentRecord();
    if (parsed.attachments) {
      for (const id of WEAPON_ORDER) attachments[id] = cleanAttachments(id, parsed.attachments[id]);
    }
    const primary = ok(parsed.primary) ? parsed.primary : DEFAULT_LOADOUT.primary;
    const secondary = ok(parsed.secondary) && parsed.secondary !== primary ? parsed.secondary : DEFAULT_LOADOUT.secondary;
    const customSlots: SavedLoadout[] = [];
    if (Array.isArray(parsed.customSlots)) {
      parsed.customSlots.slice(0, 3).forEach((c, i) => {
        if (!c || !ok(c.primary) || !ok(c.secondary)) return;
        customSlots[i] = {
          name: typeof c.name === "string" && c.name ? c.name : "CUSTOM",
          primary: c.primary,
          secondary: c.secondary === c.primary ? (c.primary === "rifle" ? "smg" : "rifle") : c.secondary,
          lethal: nade(c.lethal) ? c.lethal : "frag",
          tactical: nade(c.tactical) ? c.tactical : "smoke",
          perk: perk(c.perk) ? c.perk : "lightweight",
          attachments: c.attachments ?? {},
        };
      });
      while (customSlots.length && !customSlots[customSlots.length - 1]) customSlots.length--;
    }
    return syncLoadout({
      primary,
      secondary,
      primaryOptic: DEFAULT_LOADOUT.primaryOptic,
      secondaryOptic: DEFAULT_LOADOUT.secondaryOptic,
      lethal: nade(parsed.lethal) ? parsed.lethal : DEFAULT_LOADOUT.lethal,
      tactical: nade(parsed.tactical) ? parsed.tactical : DEFAULT_LOADOUT.tactical,
      perk: perk(parsed.perk) ? parsed.perk : DEFAULT_LOADOUT.perk,
      attachments,
      customSlots,
    });
  } catch {
    return { ...DEFAULT_LOADOUT, attachments: defaultAttachmentRecord(), customSlots: [] };
  }
}

export function saveLoadout(l: Loadout) {
  try {
    localStorage.setItem(KEY, JSON.stringify(l));
  } catch {
    /* storage unavailable */
  }
}
