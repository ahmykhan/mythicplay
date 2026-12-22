import type { Profile } from "./accounts";
import type { WeaponId } from "./config";
import type { Loadout } from "./loadout";
import type { LobbyPlayer, MatchMode, Nade } from "./types";

export type Phase = "auth" | "menu" | "lobby" | "playing" | "paused" | "results";

export interface FeedEntry {
  id: number;
  killer: string;
  victim: string;
  weapon: string;
  headshot: boolean;
  distance: number;
}

export interface Toast {
  id: number;
  title: string;
  sub: string;
  tone: "info" | "warn" | "good" | "gold";
}

export interface Results {
  won: boolean;
  mode: MatchMode;
  level: number;
  rank: number;
  field: number;
  kills: number;
  headshots: number;
  accuracy: number;
  time: number;
  lines: [string, number][];
  total: number;
  xp: number;
  newBest: boolean;
  /** set once the whole match has finished */
  winner: string | null;
  isHost: boolean;
}

export interface Settings {
  sensitivity: number;
  sound: boolean;
  autoFire: boolean;
  /** tap Shift to toggle sprint lock instead of always holding Shift */
  sprintLock: boolean;
  quality: "high" | "low";
}

export interface HudState {
  phase: Phase;
  loadout: Loadout;
  touch: boolean;
  settings: Settings;
  profile: Profile | null;
  persistent: boolean;
  /* rooms */
  online: "off" | "host" | "guest";
  busy: boolean;
  roomCode: string;
  lobby: LobbyPlayer[];
  myId: number;
  lobbyMode: MatchMode;
  botCount: number;
  ping: number;
  /* match */
  mode: MatchMode;
  level: number;
  themeName: string;
  score: number;
  kills: number;
  alive: number;
  health: number;
  armor: number;
  helmet: boolean;
  medkits: number;
  frags: number;
  smokes: number;
  lethal: Nade;
  tactical: Nade;
  weapon: WeaponId;
  arsenal: { id: WeaponId; mag: number; reserve: number }[];
  /** 0..1 progress, or -1 when idle */
  reload: number;
  heal: number;
  scoped: boolean;
  aiming: boolean;
  stance: number;
  lean: number;
  air: number;
  altitude: number;
  canJump: boolean;
  vehicle: "enter" | "driving" | null;
  speed: number;
  /** sprint is locked on by tapping Shift */
  sprintLock: boolean;
  sliding: boolean;
  doorPrompt: string | null;
  stateName: string;
  plates: number;
  plating: number;
  downed: number;
  reviving: boolean;
  invOpen: boolean;
  team: { name: string; hp: number; alive: boolean; kills: number }[];
  zoneLabel: string;
  zoneWarn: boolean;
  outside: boolean;
  location: string;
  mapOpen: boolean;
  needsClick: boolean;
  dying: boolean;
  feed: FeedEntry[];
  toast: Toast | null;
  marker: { id: number; kind: "hit" | "head" | "kill" } | null;
  pop: { id: number; text: string } | null;
  results: Results | null;
  /** online matches can't freeze, so their menu is an overlay */
  menuOpen: boolean;
}

export interface Store<T> {
  get: () => T;
  set: (partial: Partial<T>) => void;
  subscribe: (listener: () => void) => () => void;
}

export function createStore<T extends object>(initial: T): Store<T> {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set: (partial) => {
      state = { ...state, ...partial };
      listeners.forEach((l) => l());
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
