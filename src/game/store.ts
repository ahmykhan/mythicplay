import type { Profile } from "./accounts";
import type { OpticId, WeaponId } from "./config";
import type { FriendEntry } from "./friends";
import type { Loadout } from "./loadout";
import type { StreakId } from "./killstreaks";
import type { FriendPresenceState, LethalId, LobbyPlayer, MatchMode, TacticalId, BotDifficulty } from "./types";
import type { MapId } from "./mapDef";

export type Phase = "auth" | "menu" | "lobby" | "playing" | "paused" | "results" | "loading";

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
  damage: number;
  breaks: number;
  platesUsed: number;
  loadoutName: string;
  accuracy: number;
  time: number;
  lines: [string, number][];
  total: number;
  xp: number;
  /** shop coins earned this match */
  coins: number;
  newBest: boolean;
  /** set once the whole match has finished */
  winner: string | null;
  isHost: boolean;
}

/** A friend plus their last known presence (`unknown` before the first check). */
export interface FriendView extends FriendEntry {
  status: FriendStatus;
  /** room code when the friend is in a lobby you can join */
  room: string | null;
}

export type FriendStatus = "unknown" | "offline" | FriendPresenceState;

/** An incoming friend invite waiting for Join/Decline. */
export interface FriendInviteView {
  id: string;
  fromName: string;
  fromTag: string;
  room: string;
  mode: MatchMode;
  bots: number;
  expiresAt: number;
}

export interface Settings {
  sensitivity: number;
  sound: boolean;
  autoFire: boolean;
  /** tap Shift to toggle sprint lock instead of always holding Shift */
  sprintLock: boolean;
  /** sprinting forward engages tactical sprint automatically (Battle-royale-style) */
  autoTac: boolean;
  /** voice chat: keep the mic live instead of push-to-talk (hold V) */
  openMic: boolean;
  /** voice chat default channel */
  voiceChannel: "all" | "team";
  /** render quality tier: DPR cap, shadow size, particle density (default high, medium on weak devices) */
  graphicsQuality: "high" | "medium" | "low";
  /** F3 / Settings performance readout overlay */
  perfHud: boolean;
  /** local BR format: every bot solo, or bot pairs/duos (+ friendly AI) */
  brMode: "solos" | "duos";
  /** Resurgence: eliminated fighters redeploy after 12s in the early circles */
  resurgence: boolean;
  /** match variant: BATTLE ROYALE or SURGE REDEPLOY (8s drops) */
  variant: "br" | "surge";
  /** main-menu map preference (solo BR + new rooms); the lobby can override per room */
  mapId?: MapId;
  /** master volume 0..1 */
  volMaster: number;
  /** effects (SFX bus) volume 0..1 */
  volSfx: number;
  /** vehicle bus volume 0..1 */
  volVeh: number;
  /** master-bus EQ preset */
  audioPreset: "boost_high" | "balanced";
  /** quick mute (key 0), independent of the Sound switch */
  muted: boolean;
  /** skip the cargo-bay intro and drop straight into the flight chase */
  quickDrop: boolean;
  /** Sixth Sense: amber edge pulse for off-screen aiming threats (default on) */
  sixthSense: boolean;
  /** visual preset: gritty tactical grade (default) or classic bright */
  visual: "gritty" | "bright";
  /** reticle artwork style: 0 Classic Dot · 1 Precision Cross · 2 Tactical Chevron · 3 Blue Dot */
  reticleStyle: number;
  /** micro-reflex dot colour: red / cyan / green */
  dotColor: "red" | "cyan" | "green";
  /** bot intelligence tier (Lobby selector; host syncs it into MatchSetup) */
  botDifficulty: BotDifficulty;
  /** detailed drop-in GLB models (public/models/*.glb) instead of procedural
   *  placeholder bodies; off = the original look (default on) */
  models: boolean;
}

export type PopKind = "armor" | "elim" | "head" | "long" | "multi" | "info" | "silent" | "melee" | "cash" | "downed";

export interface VoicePeerView {
  slot: number;
  name: string;
  team: number;
  speaking: boolean;
  muted: boolean;
  connected: boolean;
}

export interface PopItem {
  id: number;
  text: string;
  kind: PopKind;
  at: number;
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
  /* async map-build overlay (boot + map switches): current step + weighted progress */
  loadingLabel: string;
  loadingFrac: number;
  roomCode: string;
  lobby: LobbyPlayer[];
  myId: number;
  lobbyMode: MatchMode;
  botCount: number;
  /** lobby map pick (host-owned, synced to the whole room) */
  mapId: MapId;
  ping: number;
  /* voice chat */
  voiceOn: boolean;
  voiceError: string | null;
  voiceChannel: "all" | "team";
  voiceTalking: boolean;
  voicePeers: VoicePeerView[];
  /* friends */
  friends: FriendView[];
  friendsBusy: boolean;
  friendInvite: FriendInviteView | null;
  /** room code from an invite link (`?room=ABCD`), pre-filled on the menu */
  joinCode: string;
  /* match */
  mode: MatchMode;
  level: number;
  themeName: string;
  score: number;
  kills: number;
  alive: number;
  /** distinct teamIds with at least one living combatant */
  teamsAlive: number;
  health: number;
  armor: number;
  /** absolute armor 0..150 (armor field above is percent of max) */
  armorAbs: number;
  plateFlash: number;
  uavActive: boolean;
  stimActive: boolean;
  /** tac-sprint stamina 0..1 */
  stamina: number;
  /** match time of the last armor break suffered (0 = never) */
  armorBreakAt: number;
  /** standing outside the playzone circle */
  inGas: boolean;
  helmet: boolean;
  medkits: number;
  knives: number;
  knifeInv: number;
  /** flashbang whiteout 0..1 (decaying) */
  flash: number;
  /** infil stage: 0 none, 1 cargo bay, 2 plane flyover, 3 freefall, 4 under canopy */
  infilStage: number;
  /** combatants still in the plane (IN PLANE counter) */
  inPlane: number;
  fallSpeed: number;
  /** dive intensity 0..1 (wind streaks overlay) */
  airDive: number;
  lethal: LethalId;
  tactical: TacticalId;
  /** 3-slot perk package ids ("marathon" | "scavenger" | "flak" | "" etc) */
  perk1: string;
  perk2: string;
  perk3: string;
  /** held Field Upgrade: "silent" | "pod" | "crate" | "" */
  fieldKind: string;
  /** Field Upgrade charge 0..1 (1 = ready to spend) */
  fieldFrac: number;
  /** Silent Step seconds remaining (0 = inactive) */
  silentT: number;
  /** Bio-Scanner battery 0..1 */
  scannerBat: number;
  /** Munitions Crate in F-use range (prompt only) */
  nearCrate: boolean;
  /** Bio-Scanner raised right now (HUD frame accent) */
  scannerUp: boolean;
  weapon: WeaponId;
  arsenal: { id: WeaponId; mag: number; reserve: number; optic: OpticId }[];
  /** 0..1 progress, or -1 when idle */
  reload: number;
  heal: number;
  scoped: boolean;
  aiming: boolean;
  /** fitted optic on the weapon in hand */
  optic: OpticId;
  /** 0..1 scope overlay fade */
  scopeK: number;
  scopeSwayX: number;
  scopeSwayY: number;
  /** dynamic scope-shadow offset (px, recoil/flick driven) */
  scopeShadowX: number;
  scopeShadowY: number;
  /** optic toggled-mode active (canted dot / flipped magnifier / 11x / thermal on) */
  opticAlt: boolean;
  /** thermal vision currently rendering heat silhouettes */
  thermalOn: boolean;
  /** thermal palette: 0 orange-hot on indigo · 1 white-hot */
  thermalPal: number;
  /** breath-hold state: 0 none · 1 holding steady · 2 exhale recovery */
  breathState: number;
  /** seconds of breath-hold left while holding */
  breathLeft: number;
  /** ballistic rangefinder: live centre distance in m (-1 none) */
  rangeDist: number;
  /** ballistic locked distance in m (-1 none) */
  rangeLock: number;
  /** ballistic drop dot vertical offset as a fraction of lens radius (0 = centre) */
  dropK: number;
  /** frag cook progress 0..1 while holding a primed frag (4 s fuse) */
  cookK: number;
  /** live enemy frag within throw-back range */
  throwBack: boolean;
  /** directional grenade threats orbiting centre screen */
  threats: { ang: number; lethal: boolean }[];
  /** combat-stim edge flash 0..1 (first half-second after injection) */
  stimFlash: number;
  /** tear-gas vision interference 0..1 while exposed (no gas mask) */
  gasVision: number;
  /** lethal/tactical inventory counts for the equipment chips */
  lethalN: number;
  tacticalN: number;
  /** raw ADS blend 0..1 */
  aimK: number;
  stance: number;
  lean: number;
  air: number;
  altitude: number;
  canJump: boolean;
  chuteReady: boolean;
  vehicle: "enter" | "driving" | null;
  /** contextual enter prompt: "[E] DRIVE" (driver free) / "[E] DRIVE · [F] RIDE" / "[F] RIDE" (driver taken) */
  vehiclePrompt: string | null;
  speed: number;
  /** sprint is locked on by tapping Shift */
  sprintLock: boolean;
  sliding: boolean;
  buyPrompt: boolean;
  doorPrompt: string | null;
  /** "[F] OPEN SUPPLY CRATE" while standing at an unopened crate, else null */
  cratePrompt: string | null;
  /** "[F] SOUND HORN" / "[F] BRAKE TRAIN" / "[F] REFILL AMMO" while at a train lever/station */
  trainPrompt: string | null;
  /** "[F] USE ASCENDER" / "[F] RIDE ZIPLINE" / "[Space] DETACH" traversal prompt, else null */
  zipPrompt: string | null;
  /** ground-weapon card while aiming at one on the floor, else null */
  groundWep: { name: string; cls: string; gold: boolean; atts: string[] } | null;
  stateName: string;
  plates: number;
  plating: number;
  downed: number;
  /** critical-health vignette intensity 0..1 (0 = off) */
  lowHp: number;
  /** freefalling high above the ground: show the deploy-parachute prompt */
  chutePrompt: boolean;
  /** 0..1 bleed-out remaining while downed (100 HP bar) */
  bleedFrac: number;
  /** full-screen fade 0..1 (transitions) */
  fadeK: number;
  /** 0..1 hold-F self-revive progress while downed, or -1 */
  selfRevive: number;
  reviving: boolean;
  invOpen: boolean;
  /** All Guns Sandbox: quick-cycle through all 15 weapons instead of the 2-gun loadout. */
  sandboxGuns: boolean;
  team: { name: string; hp: number; alive: boolean; kills: number }[];
  zoneLabel: string;
  zoneWarn: boolean;
  outside: boolean;
  location: string;
  mapOpen: boolean;
  needsClick: boolean;
  dying: boolean;
  /** name of the combatant being spectated after death, or null */
  spectating: string | null;
  feed: FeedEntry[];
  toast: Toast | null;
  marker: { id: number; kind: "hit" | "head" | "armor" | "break" | "kill" | "veh" } | null;
  /** Sixth Sense edge intensities 0..1 (left / right / rear threats) */
  sense: { left: number; right: number; bottom: number };
  pop: PopItem[];
  stims: number;
  uavCharges: number;
  /** Precision Jet Strike: equipped charges held + airspace cooldown seconds */
  strikeHeld: number;
  /** slot-5 streak held by the local player (null = none) */
  streak: StreakId | null;
  /** binocular lock state: "none" | "range" | "locked" | "sky" */
  binocState: "none" | "range" | "locked" | "sky";
  /** active radio banner + its expiry (match time) */
  banner: { text: string; until: number } | null;
  /** Tactical Loadout Drop picker overlay open (F at a landed crate) */
  loadoutPicker: boolean;
  /** standing at a landed Tactical Loadout crate (F opens the picker) */
  nearLoadoutCrate: boolean;
  /** enemy counter-drone jamming this player's radar */
  radarJammed: boolean;
  /** counter-radar drone currently active (any owner) */
  droneActive: boolean;
  strikeCd: number;
  /** designator binoculars raised + rangefinder distance (m) */
  binoc: boolean;
  binocDist: number;
  /** active tactical contract presentation state ("" = none) */
  contractKind: string;
  contractT: number;
  contractBars: number;
  contractProg: number;
  /** Buy Station index in interact range (-1 = none) */
  buyNear: number;
  /** ground-cash wallet */
  cash: number;
  /** gas-mask filter seconds remaining (0 = none) */
  gasMask: number;
  hasSelfRevive: boolean;
  counterActive: boolean;
  advancedUav: boolean;
  /** stacked active UAVs (1 = basic, 3 = Advanced with facing triangles) */
  uavStack: number;
  /** Trophy System devices in inventory (N to deploy) */
  trophies: number;
  buyOpen: boolean;
  buyStation: string;
  duos: boolean;
  redeployReady: boolean;
  /** seconds until Resurgence redeploy while eliminated (-1 = none) */
  respawnIn: number;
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
