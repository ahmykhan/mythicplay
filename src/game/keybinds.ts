// Central remappable keybindings. Every control action resolves through
// this module (input.ts queues/held-state, HUD prompts show the bound key),
// persisted in localStorage. Codes are KeyboardEvent.code values ("KeyW",
// "ShiftLeft", "Space", ...) or mouse button ids ("mouse0" = LMB ...).

export type BindCategory = "Movement" | "Combat & Optics" | "Equipment & Survival" | "Map, Audio & System";

export interface BindDef {
  id: string;
  label: string;
  category: BindCategory;
  /** default KeyboardEvent.code or "mouseN" */
  def: string;
  /** held-state action (no queued tap) — lean/ptt read the held set */
  held?: boolean;
  hint?: string;
}

export const BIND_DEFS: BindDef[] = [
  // ------------------------------------------------------------ Movement
  { id: "forward", label: "Move Forward", category: "Movement", def: "KeyW" },
  { id: "back", label: "Move Back", category: "Movement", def: "KeyS" },
  { id: "strafeLeft", label: "Strafe Left", category: "Movement", def: "KeyA" },
  { id: "strafeRight", label: "Strafe Right", category: "Movement", def: "KeyD" },
  { id: "sprint", label: "Sprint (hold / double-tap to lock)", category: "Movement", def: "ShiftLeft" },
  { id: "jump", label: "Jump / Parachute / Handbrake", category: "Movement", def: "Space" },
  { id: "crouch", label: "Crouch (hold for dolphin dive)", category: "Movement", def: "KeyC" },
  { id: "prone", label: "Go Prone", category: "Movement", def: "ControlLeft" },
  { id: "leanLeft", label: "Lean Left (hold)", category: "Movement", def: "AltLeft", held: true },
  { id: "leanRight", label: "Lean Right (hold)", category: "Movement", def: "KeyE", held: true, hint: "Shares the vehicle key by default (tap = enter, hold = lean)" },
  // ------------------------------------------------------- Combat & Optics
  { id: "fire", label: "Fire", category: "Combat & Optics", def: "mouse0" },
  { id: "aim", label: "Aim Down Sights", category: "Combat & Optics", def: "mouse2" },
  { id: "reload", label: "Reload", category: "Combat & Optics", def: "KeyR" },
  { id: "melee", label: "Melee", category: "Combat & Optics", def: "KeyV", hint: "Side mouse buttons also melee" },
  { id: "lethal", label: "Lethal (hold to cook)", category: "Combat & Optics", def: "KeyG" },
  { id: "tactical", label: "Tactical", category: "Combat & Optics", def: "KeyQ" },
  { id: "opticToggle", label: "Optic Mode (while ADS)", category: "Combat & Optics", def: "KeyT", hint: "Middle mouse button also works" },
  { id: "inspect", label: "Inspect Weapon", category: "Combat & Optics", def: "KeyI" },
  { id: "slot1", label: "Weapon Slot 1", category: "Combat & Optics", def: "Digit1" },
  { id: "slot2", label: "Weapon Slot 2", category: "Combat & Optics", def: "Digit2" },
  { id: "slot3", label: "Weapon Slot 3", category: "Combat & Optics", def: "Digit3" },
  { id: "slot4", label: "Weapon Slot 4", category: "Combat & Optics", def: "Digit4", hint: "Slot 4 also applies armour plates" },
  // ------------------------------------------------- Equipment & Survival
  { id: "use", label: "Use / Interact / Self-Revive (hold)", category: "Equipment & Survival", def: "KeyF" },
  { id: "vehicle", label: "Enter / Exit Vehicle (tap)", category: "Equipment & Survival", def: "KeyE", hint: "Shares the lean-right key by default" },
  { id: "heal", label: "Use Medkit", category: "Equipment & Survival", def: "KeyH" },
  { id: "plate", label: "Apply Armour Plate", category: "Equipment & Survival", def: "Digit4" },
  { id: "stim", label: "Combat Stim", category: "Equipment & Survival", def: "KeyB" },
  { id: "field", label: "Field Upgrade", category: "Equipment & Survival", def: "KeyX" },
  { id: "trophy", label: "Deploy Trophy System", category: "Equipment & Survival", def: "KeyN" },
  { id: "streak", label: "Use Killstreak", category: "Equipment & Survival", def: "Digit5" },
  { id: "buy", label: "Buy Station Menu", category: "Equipment & Survival", def: "Digit6" },
  // ------------------------------------------------------ Map, Audio & System
  { id: "map", label: "Tactical Map", category: "Map, Audio & System", def: "KeyM" },
  { id: "inventory", label: "Backpack / Inventory", category: "Map, Audio & System", def: "Tab" },
  { id: "uav", label: "UAV (Intel)", category: "Map, Audio & System", def: "KeyU" },
  { id: "voiceChannel", label: "Voice Channel", category: "Map, Audio & System", def: "KeyY" },
  { id: "ptt", label: "Push-to-Talk (hold)", category: "Map, Audio & System", def: "KeyZ", held: true },
  { id: "ping", label: "Ping (middle mouse)", category: "Map, Audio & System", def: "mouse1", hint: "Middle mouse button (fixed)" },
  { id: "mute", label: "Mute Voice", category: "Map, Audio & System", def: "Digit0" },
  { id: "pause", label: "Pause Menu", category: "Map, Audio & System", def: "KeyP", hint: "ESC also pauses" },
  { id: "perf", label: "Performance Overlay", category: "Map, Audio & System", def: "F3" },
];

export const BIND_CATEGORIES: BindCategory[] = ["Movement", "Combat & Optics", "Equipment & Survival", "Map, Audio & System"];

const STORAGE_KEY = "lastzone.keybinds.v1";

const defaults = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const d of BIND_DEFS) out[d.id] = d.def;
  return out;
};

let current: Record<string, string> = defaults();
try {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw) {
    const parsed = JSON.parse(raw) as Record<string, string>;
    for (const d of BIND_DEFS) if (typeof parsed[d.id] === "string") current[d.id] = parsed[d.id];
  }
} catch { /* storage unavailable: defaults */ }

const listeners = new Set<() => void>();

export function getBindings(): Record<string, string> {
  return current;
}

export function getBinding(id: string): string {
  return current[id] ?? defaults()[id] ?? "";
}

/** All action ids currently bound to a code (usually zero or one). */
export function actionsForCode(code: string): string[] {
  return BIND_DEFS.filter((d) => current[d.id] === code).map((d) => d.id);
}

/** The other action already using this code, or null. Vehicle + lean-right
 *  are a sanctioned dual-use pair (tap vs hold on the same key). */
export function findBindingConflict(id: string, code: string): string | null {
  for (const other of actionsForCode(code)) {
    if (other === id) continue;
    const pair = [id, other].sort().join("+");
    if (pair === "leanRight+vehicle") continue;
    return other;
  }
  return null;
}

export function setBinding(id: string, code: string): void {
  current[id] = code;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch { /* private mode: keep in-memory */ }
  for (const fn of listeners) fn();
}

export function resetBindings(): void {
  current = defaults();
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch { /* ignore */ }
  for (const fn of listeners) fn();
}

export function onBindingsChanged(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const CODE_LABELS: Record<string, string> = {
  Space: "SPACE",
  ShiftLeft: "L SHIFT",
  ShiftRight: "R SHIFT",
  ControlLeft: "L CTRL",
  ControlRight: "R CTRL",
  AltLeft: "L ALT",
  AltRight: "R ALT",
  Tab: "TAB",
  Escape: "ESC",
  Enter: "ENTER",
  NumpadEnter: "NUM ENTER",
  Backspace: "BACKSPACE",
  mouse0: "LMB",
  mouse1: "MMB",
  mouse2: "RMB",
  mouse3: "MOUSE 4",
  mouse4: "MOUSE 5",
};

/** Human label for a bound code: "KeyW" -> "W", "Digit4" -> "4", "mouse0" -> "LMB". */
export function bindingLabel(code: string): string {
  if (!code) return "—";
  const known = CODE_LABELS[code];
  if (known) return known;
  if (code.startsWith("mouse")) return code.toUpperCase();
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  if (code.startsWith("Numpad")) return `NUM ${code.slice(6)}`;
  return code.toUpperCase();
}

/** Label for an action's current binding. */
export function bindLabel(id: string): string {
  return bindingLabel(getBinding(id));
}

/** Prompt fragment: "[F]" style for the *use* key (the common interact key). */
export function usePrompt(): string {
  return `[${bindLabel("use")}]`;
}
