/**
 * Field Upgrades — three tactical devices on the X key with a 90 s recharge
 * (-15 s per elimination). Host owns activation validation, pod intercepts,
 * crate state and silent-step timers; clients mirror visuals/interactions.
 */

export type FieldKind = "silent" | "pod" | "crate";

export const FIELD_RECHARGE = 90;
export const FIELD_KILL_CREDIT = 15;
export const SILENT_STEP_DUR = 12;
export const POD_LIFE = 45;
export const POD_CHARGES = 3;
export const POD_RADIUS = 6.5;
export const CRATE_LIFE = 30;
export const CRATE_HP = 80;
export const CRATE_BOOM_DMG = 140;
export const CRATE_BOOM_RADIUS = 7;

export const FIELD_KINDS: FieldKind[] = ["silent", "pod", "crate"];

export const FIELD_INFO: Record<FieldKind, { name: string; desc: string }> = {
  silent: {
    name: "SILENT STEP",
    desc: "12s: silent footsteps & doors, +12% sprint, refreshes on elimination",
  },
  pod: {
    name: "INTERCEPTOR POD",
    desc: "Deployable disc zaps 3 incoming projectiles within 6.5m (45s)",
  },
  crate: {
    name: "MUNITIONS CRATE",
    desc: "Ammo/equipment box (30s): F to refill both weapons +1 lethal/tactical",
  },
};

export function cleanField(v: unknown): FieldKind {
  return v === "pod" || v === "crate" || v === "silent" ? v : "silent";
}
