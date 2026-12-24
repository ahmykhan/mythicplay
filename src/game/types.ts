import type { BuyItemId, WeaponId } from "./config";
import type { LootType, SoldierKind } from "./models";

export type V3 = [number, number, number];
/** campaign = offline levels, ffa = online every player for themselves, team = online humans vs bots */
export type MatchMode = "campaign" | "ffa" | "team";
/** Lethal slot roster (knife is instant-release, the rest are projectiles). */
export type LethalId = "frag" | "sticky" | "thermite" | "drill" | "c4" | "mine" | "molotov" | "knife";
/** Every simulated thrown projectile kind (knife lives in props.Knives). */
export type Nade = LethalId | "smoke" | "stun" | "flash" | "pulse" | "gas";
export type Perk = "fastHands" | "lightweight" | "tracker";
/** Tactical slot: throwable nades, Combat Stim, plus the Bio-Scanner device */
export type TacticalId = "smoke" | "scanner" | "stim" | "stun" | "flash" | "pulse" | "gas";
/** 3-slot perk package (slot 1 mobility/tempo, slot 2 armor/sustain, slot 3 intel/handling) */
export type Perk1 = "marathon" | "scavenger" | "flak";
export type Perk2 = "tempered" | "rapidmend" | "restock";
export type Perk3 = "phantom" | "sixthsense" | "amped";

export interface ActorSeed {
  id: number;
  name: string;
  team: number;
  kind: SoldierKind;
  bot: boolean;
  /** lobby player id, -1 for bots */
  peer: number;
  /** hidden Detention Arena reserve bot (never drops with the lobby) */
  reserve?: boolean;
  /** 3-slot perk package ids (slot1, slot2, slot3) for human fighters */
  perks?: string[];
  /** starting Field Upgrade kind: "silent" | "pod" | "crate" */
  field?: string;
}

export interface Flight {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  /** per-map plane profile (absent = Sector 04 defaults) */
  speed?: number;
  altitude?: number;
  island?: number;
}

/** Lobby bot skill tier (host-synced via MatchSetup; persisted in Settings). */
export type BotDifficulty = "casual" | "tactical" | "veteran";

export interface MatchSetup {
  /** which map the whole room loads (absent = Sector 04) */
  mapId?: import("./mapDef").MapId;
  mode: MatchMode;
  level: number;
  seed: number;
  actors: ActorSeed[];
  path: Flight;
  /** host setting at launch: 12s respawns in the early circles */
  resurgence?: boolean;
  /** campaign duos format (enables Squadmate Redeploy) */
  duos?: boolean;
  /** SURGE REDEPLOY variant: 8 s redeploys, no Detention Arena */
  surge?: boolean;
  /** bot intelligence tier chosen by the host in the lobby (default tactical) */
  botDifficulty?: BotDifficulty;
}

/** Events decided by the host and applied by every client (including the host). */
export type Ev =
  | { k: "shot"; id: number; w: number; m: V3; ends: V3[] }
  | { k: "hurt"; id: number; x: number; z: number; dmg: number }
  | { k: "kill"; killer: number; victim: number; weapon: string; head: boolean; dist: number; left: number; dx: number; dz: number }
  | { k: "hitfx"; id: number; by: number; amt: number; x: number; y: number; z: number; dx: number; dz: number; head: boolean; broke: boolean }
  | { k: "flashfx"; x: number; y: number; z: number; owner: number }
  | { k: "grant"; id: number; loot: LootType; amt?: number }
  | { k: "trainHorn"; x: number; y: number; z: number }
  | { k: "trainBrakeSfx"; on: boolean; x: number; y: number; z: number }
  | { k: "trainHit"; id: number; dx: number; dz: number }
  | { k: "trainAmmo"; id: number }
  | { k: "crateReset"; id: number }
  | { k: "lootAdd"; items: [number, LootType, number, number, (boolean | undefined)?, (number | undefined)?][] }
  | { k: "lootDel"; id: number }
  | { k: "wepAdd"; id: number; w: string; atts: [string, string, string]; x: number; y: number; z: number; gold?: boolean }
  | { k: "wepDel"; id: number }
  | { k: "wepGrant"; id: number; w: string; atts: [string, string, string] }
  | { k: "crateOpen"; id: number; by: number }
  | { k: "infilLand"; id: number }
  | { k: "airdrop"; x: number; z: number; a: number }
  | { k: "airdropTaken"; id: number }
  | { k: "nade"; id: number; gid: number; kind: Nade; p: V3; v: V3; fuse?: number }
  | { k: "nadeBack"; gid: number; owner: number; v: V3; fuse: number }
  | { k: "c4Boom"; owner: number }
  | { k: "pulseReveal"; ids: number[]; dur: number }
  | { k: "debuff"; id: number; stun?: number; gas?: number }
  | { k: "say"; title: string; sub: string; tone: "info" | "warn" | "good" | "gold" }
  | { k: "end"; team: number; winner: string }
  | { k: "downed"; id: number; by?: number }
  | { k: "revived"; id: number }
  | { k: "armorBreak"; id: number; x: number; z: number; by: number }
  | { k: "plateSfx"; x: number; y: number; z: number }
  | { k: "glassBreak"; i: number; x: number; y: number; z: number; stage?: "cracked" | "broken"; u?: number; v?: number; dir?: V3 }
  | { k: "vehBoom"; v: number; x: number; y: number; z: number; by?: number }
  | { k: "knock"; id: number; x: number; y: number; z: number }
  | { k: "buyGrant"; id: number; item: BuyItemId }
  | { k: "buyFail"; id: number; item: BuyItemId; reason: string }
  | { k: "airstrike"; id: number; x: number; y: number; z: number; yaw: number; at: number }
  | { k: "mortarStrike"; id: number; x: number; y: number; z: number; at: number }
  | { k: "loadoutDrop"; id: number; x: number; y: number; z: number; at: number }
  | { k: "loadoutLanded"; id: number; x: number; y: number; z: number }
  | { k: "droneLaunched"; id: number; owner: number; x: number; y: number; z: number; at: number }
  | { k: "droneDestroyed"; id: number; x: number; y: number; z: number; by: number }
  | { k: "radioBanner"; id: number; text: string }
  | { k: "flare"; x: number; y: number; z: number; yel?: boolean }
  | { k: "contractPaid"; id: number; amt: number; plates: number }
  | { k: "arenaStart"; id: number; bot: number; idx: number; weapon: WeaponId; nade: "frag" | "flash"; x: number; z: number; yaw: number; at: number }
  | { k: "arenaFlag"; x: number; z: number }
  | { k: "arenaEnd"; id: number; bot: number; win: boolean; x?: number; y?: number; z?: number }
  | { k: "fieldUp"; id: number; kind: string; refresh?: boolean }
  | { k: "podSpawn"; id: number; owner: number; x: number; y: number; z: number; veh: number }
  | { k: "podIntercept"; id: number; x: number; y: number; z: number; left: number; kind: "nade" | "knife"; owner: number }
  | { k: "podEnd"; id: number }
  | { k: "crateSpawn"; id: number; owner: number; x: number; y: number; z: number }
  | { k: "crateRefill"; id: number; crate: number }
  | { k: "crateBoom"; id: number; x: number; y: number; z: number; by?: number }
  | { k: "crateDel"; id: number }
  | { k: "fieldGrant"; id: number; kind: string }
  | { k: "trophy"; id: number; owner: number; x: number; y: number; z: number; veh: number }
  | { k: "trophyHit"; id: number; left: number }
  | { k: "respawn"; id: number; x: number; y: number; z: number }
  | { k: "doorHit"; i: number; x: number; y: number; z: number; dx: number; dy: number; dz: number; frac: number; broke: boolean; lock: boolean }
  | { k: "doorState"; i: number; angle: number; bashed: boolean; broken?: boolean }
  | { k: "tirePop"; v: number; w: number; x: number; y: number; z: number }
  | { k: "hitConfirm"; by: number; id: number; armorHit: boolean; armorBreak: boolean; headshot: boolean; killed: boolean }
  | { k: "balloonDamage"; id: number; dmg: number }
  | { k: "balloonDestroy"; id: number; readyAt: number };

/** Requests a player sends to the host. */
export type Req =
  | { k: "hit"; t: number; dmg: number; head: boolean; w: number; weapon?: string }
  | { k: "knifeHit"; victim: number; part: "head" | "chest" | "limb"; x: number; y: number; z: number }
  | { k: "shot"; w: number; m: V3; ends: V3[] }
  | { k: "nade"; kind: Nade; p: V3; v: V3; fuse?: number; gid?: number }
  | { k: "nadeBack"; gid: number; v: V3; fuse: number }
  | { k: "c4Boom" }
  | { k: "heal" }
  | { k: "land" }
  | { k: "door"; i: number; loud?: boolean; ajar?: boolean }
  | { k: "doorHit"; i: number; dmg: number; x: number; y: number; z: number; dx: number; dy: number; dz: number; lock?: boolean }
  | { k: "glass"; i: number; u?: number; v?: number; heavy?: boolean; body?: boolean; dir?: V3 }
  | { k: "airdrop" }
  | { k: "vehHit"; v: number; dmg: number; x: number; y: number; z: number }
  | { k: "fieldUse" }
  | { k: "crateHit"; id: number; dmg: number }
  | { k: "crateUse"; id: number }
  | { k: "mend" }
  | { k: "buy"; item: BuyItemId; x?: number; z?: number; yaw?: number }
  | { k: "strikeCall"; x: number; y: number; z: number; yaw: number }
  | { k: "mortarCall"; x: number; y: number; z: number }
  | { k: "loadoutCall"; x: number; y: number; z: number }
  | { k: "droneLaunch" }
  | { k: "droneHit"; id: number; dmg: number }
  | { k: "contractPay"; amt: number; plates: number }
  | { k: "contractFlare"; x: number; y: number; z: number }
  | { k: "trophy"; x: number; y: number; z: number; veh: number }
  | { k: "tireHit"; v: number; w: number; dmg: number; x: number; y: number; z: number }
  | { k: "fallDmg"; dmg: number }
  | { k: "openCrate"; id: number }
  | { k: "swapWep"; id: number; atts: [string, string, string] }
  | { k: "balloonHit"; id: number; dmg: number }
  | { k: "trainHorn" }
  | { k: "trainBrake" }
  | { k: "trainAmmo" };

export interface Snapshot {
  mt: number;
  a: number[][];
  z: number[];
  v: number[][];
  /** door state flags, in world order: 0 closed, 1 ajar, 2 open, 3 broken, 4 bashed-open (outward) */
  d: number[];
  /** freight train state: [track arc s, speed m/s, brake 0/1] (host-authoritative) */
  ts: number[];
}

export interface LobbyPlayer {
  id: number;
  name: string;
  /** 3-slot perk ids + starting Field Upgrade (host-validated into seeds) */
  perks?: string[];
  field?: string;
  /** PeerJS peer id, shared via the lobby broadcast so voice calls can mesh */
  pid?: string;
}

/** Where a friend currently is, as reported by their presence peer. */
export type FriendPresenceState = "menu" | "lobby" | "playing";

/** A room invite sent friend-to-friend, outside the room connection itself. */
export interface FriendInviteData {
  fromName: string;
  fromTag: string;
  room: string;
  mode: MatchMode;
  bots: number;
}

/** Friend presence / invite messages, carried over their own PeerJS connections. */
export type FriendMsg =
  | { t: "f-ping"; name: string; tag: string }
  | { t: "f-status"; name: string; tag: string; state: FriendPresenceState; room: string | null }
  | { t: "f-invite"; id: string; invite: FriendInviteData }
  | { t: "f-invite-reply"; id: string; name: string; tag: string; accepted: boolean };

export type NetMsg =
  | { t: "hello"; name: string; perks?: string[]; field?: string }
  | { t: "welcome"; id: number }
  | { t: "full"; reason: string }
  | { t: "lobby"; players: LobbyPlayer[]; mode: MatchMode; bots: number; mapId?: import("./mapDef").MapId }
  | { t: "start"; setup: MatchSetup }
  | { t: "tolobby" }
  | { t: "pose"; s: number[] }
  | { t: "req"; r: Req }
  | { t: "snap"; s: Snapshot }
  | { t: "ev"; e: Ev }
  | { t: "ping"; ts: number }
  | { t: "pong"; ts: number };
