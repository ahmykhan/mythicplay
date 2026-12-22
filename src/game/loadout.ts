import type { OpticId, WeaponId } from "./config";
import { OPTIC_ORDER, WEAPON_OPTICS, WEAPON_ORDER } from "./config";
import type { Nade, Perk } from "./types";

export interface Loadout {
  primary: WeaponId;
  secondary: WeaponId;
  primaryOptic: OpticId;
  secondaryOptic: OpticId;
  lethal: Nade;
  tactical: Nade;
  perk: Perk;
}

export const PERKS: { id: Perk; name: string; desc: string }[] = [
  { id: "fastHands", name: "Fast Hands", desc: "Reload 25% faster" },
  { id: "lightweight", name: "Lightweight", desc: "Move 8% faster" },
  { id: "tracker", name: "Tracker", desc: "Hear enemy footsteps from much further away" },
];

export const DEFAULT_LOADOUT: Loadout = { primary: "rifle", secondary: "smg", primaryOptic: WEAPON_OPTICS.rifle, secondaryOptic: WEAPON_OPTICS.smg, lethal: "frag", tactical: "smoke", perk: "lightweight" };

const KEY = "lastzone.loadout.v1";

/** Weapon slot order for a loadout: primary, secondary, then the rest. */
export function slotOrder(l: Loadout): WeaponId[] {
  return [l.primary, l.secondary, ...WEAPON_ORDER.filter((w) => w !== l.primary && w !== l.secondary)];
}

export function loadLoadout(): Loadout {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_LOADOUT };
    const parsed = JSON.parse(raw) as Partial<Loadout>;
    const ok = (w: unknown): w is WeaponId => WEAPON_ORDER.includes(w as WeaponId);
    const nade = (n: unknown): n is Nade => n === "frag" || n === "smoke";
    const perk = (p: unknown): p is Perk => p === "fastHands" || p === "lightweight" || p === "tracker";
    const optic = (o: unknown): o is OpticId => OPTIC_ORDER.includes(o as OpticId);
    return {
      primary: ok(parsed.primary) ? parsed.primary : DEFAULT_LOADOUT.primary,
      secondary: ok(parsed.secondary) && parsed.secondary !== parsed.primary ? parsed.secondary : DEFAULT_LOADOUT.secondary,
      lethal: nade(parsed.lethal) ? parsed.lethal : DEFAULT_LOADOUT.lethal,
      tactical: nade(parsed.tactical) ? parsed.tactical : DEFAULT_LOADOUT.tactical,
      primaryOptic: optic(parsed.primaryOptic) ? parsed.primaryOptic : DEFAULT_LOADOUT.primaryOptic,
      secondaryOptic: optic(parsed.secondaryOptic) ? parsed.secondaryOptic : DEFAULT_LOADOUT.secondaryOptic,
      perk: perk(parsed.perk) ? parsed.perk : DEFAULT_LOADOUT.perk,
    };
  } catch {
    return { ...DEFAULT_LOADOUT };
  }
}

export function saveLoadout(l: Loadout) {
  try {
    localStorage.setItem(KEY, JSON.stringify(l));
  } catch {
    /* storage unavailable */
  }
}
