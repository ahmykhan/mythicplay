import * as THREE from "three";
import { Actor, CHUTE, FALL, GROUND, PLANE, bodyHeight } from "./actor";
import {
  DUEL_COUNTDOWN, DUEL_FLAG_AT, DUEL_FLAG_RING, DUEL_RING_HOLD, DUEL_TIME_LIMIT, DUEL_WEAPONS,
  arenaCenter, arenaGate, clampToArena,
} from "./detentionArena";

interface DuelState {
  humanId: number;
  botId: number;
  idx: number;
  startAt: number;
  flagAt: number;
  spawned: boolean;
  ringTime: number;
  hx: number;
  hz: number;
  gx: number;
  gz: number;
  cx: number;
  cz: number;
}
import { Bot, BOT_HEALTH, skillFor, type BotContext } from "./bot";
import {
  BLUEPRINTS, BUY_PRICES, BUY_STATIONS, MAX_ARMOR, PLATE_ARMOR, RESURGENCE_CRATE_BONUS, RESURGENCE_KILL_BONUS,
  RESURGENCE_LAST_PHASE, RESURGENCE_TIME, WEAPONS, WEAPON_ORDER, opticLegal,
  type BuyItemId, type EnemyKind, type LevelConfig, type OpticSlot, type WeaponAttachments, type WeaponId,
} from "./config";
import { defaultAttachments } from "./loadout";
import { alongFlight, flightYaw, jumpWindow, planeAt } from "./flight";
import { BALLOON_HP, BALLOON_REDEPLOY_S } from "./ziplines";
import { CRATE_BOOM_DMG, CRATE_BOOM_RADIUS, CRATE_HP, CRATE_LIFE, FIELD_KILL_CREDIT, FIELD_KINDS, FIELD_RECHARGE, SILENT_STEP_DUR, type FieldKind } from "./fieldUpgrades";
import type { LootType } from "./models";
import type { Pickups } from "./pickups";
import { BURN_TIME, DISABLED_FRAC, raycastVehicles, type Vehicle } from "./vehicles";
import type { Ev, MatchSetup, Nade, Req, Snapshot } from "./types";
import { TAU, clamp, mulberry32, rand , wrapAngle } from "./utils";
import type { World } from "./world";
import { AMMO_LOCAL, BUY_LOCAL, CAR_LENGTHS, FLATBED_CRATE_LOCAL, LEVER_BRAKE, LEVER_HORN, TrainSim, collideTrainWalls, fromCarLocal, trainCarLocal, wrapS, type RailFrame } from "./train";
import {
  AIRSPACE_CD, BINOC_RANGE, DRONE_ALT, DRONE_DUR, DRONE_HP, JET_WARN_S, LOADOUT_CRUSH_DMG,
  LOADOUT_DESCENT_S, MORTAR_DMG, MORTAR_LIFE_S, MORTAR_RADIUS, MORTAR_VEH_DMG,
  dronePosAt, mortarImpactAt, mortarImpactOffsets,
} from "./killstreaks";
import type { Zone } from "./zone";

interface Deps {
  world: World;
  zone: Zone;
  pickups: Pickups;
  vehicles: Vehicle[];
  actors: Actor[];
  cfg: LevelConfig;
  setup: MatchSetup;
  /** live frags for throw-back validation (engine/Grenades bridge), optional */
  grenadesLiveFrags?: () => { gid: number; x: number; z: number; owner: number; fuse: number }[];
  emit: (e: Ev) => void;
}

const UP_DIR = new THREE.Vector3(0, 1, 0);
const DOWN_DIR = new THREE.Vector3(0, -1, 0);

/**
 * The authoritative simulation: bots, damage, kills, loot, zone and the winner.
 * It runs on the host (and therefore in every offline game).
 */
/** Gas DPS multiplier per zone phase (0 = first circle … 4 = final r6 circle):
 *  early gas nicks, final circles kill in seconds — camping the edge stops working. */
const ZONE_DPS_MULT = [1, 2, 4, 8, 16];

export class Match {
  over = false;
  private readonly d: Deps;
  private readonly bots = new Map<number, Bot>();
  /** bot body position at the previous tick (swept glass checks) */
  private readonly botGlassPrev = new Map<number, THREE.Vector3>();
  private readonly plane = new THREE.Vector3();
  private readonly window: [number, number];
  private time = 0;
  private lootId = 0;
  /** host-owned ground weapons (crates / death drops / swap-backs), by id */
  private wepSeq = 1;
  private readonly groundWeps = new Map<number, { w: WeaponId; atts: WeaponAttachments; x: number; y: number; z: number; gold: boolean }>();
  /** last attachments a human showed us per weapon (for death-drop fidelity) */
  private readonly lastAtts = new Map<string, WeaponAttachments>();
  private airdropAt: number;
  private huntTimer = 8;
  private endTimer = 0;
  private readonly runOver = new Map<number, number>();
  /** Resurgence redeploy timers (actor id -> seconds left) */
  private readonly respawnTimers = new Map<number, number>();
  /** scheduled Precision Airstrikes (damage lands as the jets pass the centre) */
  private readonly strikes: { owner: number; x: number; y: number; z: number; yaw: number; hitAt: number }[] = [];
  /** scheduled Cluster Mortar Barrages (deterministic impact points) */
  private readonly mortars: { owner: number; x: number; y: number; z: number; at: number; next: number; offsets: { dx: number; dz: number }[] }[] = [];
  /** active Counter-Radar Drones by id (host owns HP + orbit truth) */
  private readonly drones = new Map<number, { owner: number; cx: number; cy: number; cz: number; at: number; hp: number }>();
  private droneSeq = 0;
  /** inbound Tactical Loadout Drops (crate touchdown + crush) */
  private readonly loadoutDrops: { owner: number; x: number; y: number; z: number; at: number; landed: boolean }[] = [];
  /** active Detention Arena duels, keyed by the human fighter's actor id */
  private readonly duels = new Map<number, DuelState>();
  private trophySeq = 1;
  private readonly tmpV = new THREE.Vector3();
  private readonly tmpV2 = new THREE.Vector3();
  private readonly tmpV3 = new THREE.Vector3();
  /** landed molotov burn zones (flat cylinders; damage ticks every 0.25s) */
  private readonly fireZones: { x: number; y: number; hitY: number; z: number; until: number; next: number; owner: number }[] = [];
  private readonly thermZones: { x: number; y: number; z: number; until: number; next: number; owner: number }[] = [];
  private readonly gasZones: { x: number; y: number; z: number; until: number; owner: number }[] = [];
  private readonly gasEmitAt = new Map<number, number>();
  /** Munitions Crates (host-owned hp / one-refill-per-player) */
  private readonly munCrates = new Map<number, { x: number; y: number; z: number; hp: number; owner: number; expiresAt: number; used: Set<number> }>();
  private podSeq = 1;
  private munSeq = 1;
  private finalCircleSaid = false;
  private readonly landAnnounced = new Set<number>();
  /** actors currently on a cable (motor-noise hear edge detection) */
  private readonly zipHeard = new Set<number>();
  /** host-authoritative freight train (synced to clients as track arc `ts`) */
  readonly train: TrainSim;
  private readonly trainHitCd = new Map<number, number>();
  private frameIdx = 0;
  /** train-squad roster (2 riders tasked with boarding) + retired riders */
  private readonly trainSquad = new Set<number>();
  private readonly squadDone = new Set<number>();
  private squadTimer = 0;
  private pairTimer = 0;
  private botNadeSeq = 0;
  /** previous per-car frames for the exact onboard-bot delta carry */
  private readonly ridePrev: RailFrame[] = Array.from({ length: 5 }, () => ({ x: 0, y: 0, z: 0, yaw: 0, pitch: 0 }));
  private ridePrevInit = false;
  /** anti-stuck watchdog position/time samples per bot id */
  private readonly botWatch = new Map<number, { x: number; z: number; t: number }>();
  /** match-time of the last trainTick (advanceTrain runs it strictly first) */
  private trainFrameMt = -1;
  private trainHornCd = 0;
  private lastZonePhase = 0;
  private readonly trainFrame: RailFrame = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
  private readonly trainPt = { x: 0, y: 0, z: 0 };
  private readonly trainLoc = { x: 0, y: 0, z: 0 };

  constructor(d: Deps) {
    this.d = d;
    this.train = new TrainSim(d.world.railPath);
    const { setup, world, cfg, actors } = d;
    const rng = mulberry32(setup.seed ^ 0x51ab);
    this.window = jumpWindow(setup.path);
    this.airdropAt = this.window[1] + 28 + rng() * 14;

    // multi-team spawns: each teamId gets its own POI; different teams land >=50m apart
    // (relaxing to 45m only if the POI is crowded), while team-mates drop together.
    const teamIds: number[] = [];
    for (const a of actors) if (a.bot && !teamIds.includes(a.teamId)) teamIds.push(a.teamId);
    const poiOrder = [...world.pois];
    for (let i = poiOrder.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [poiOrder[i], poiOrder[j]] = [poiOrder[j], poiOrder[i]];
    }
    const teamPoi = new Map<number, (typeof world.pois)[number]>();
    teamIds.forEach((t, i) => teamPoi.set(t, poiOrder[i % poiOrder.length]));
    const taken: { team: number; pos: THREE.Vector3 }[] = [];
    const farFromOthers = (c: THREE.Vector3, min: number, team: number) =>
      taken.every((q) => q.team === team || q.pos.distanceTo(c) >= min);
    for (const a of actors) {
      if (!a.bot) continue;
      let spot: THREE.Vector3 | null = null;
      const mateSpot = taken.find((q) => q.team === a.teamId)?.pos;
      if (mateSpot) {
        for (let t = 0; t < 40 && !spot; t++) {
          const c = world.randomOpenPoint(mateSpot.x, mateSpot.z, 3, 11, rng);
          if (c && farFromOthers(c, 45, a.teamId)) spot = c;
        }
      }
      const poi = teamPoi.get(a.teamId)!;
      for (let t = 0; t < 60 && !spot; t++) {
        const c = world.randomOpenPoint(poi.x, poi.z, 0, poi.r * 0.75, rng);
        if (c && farFromOthers(c, 50, a.teamId)) spot = c;
      }
      for (let t = 0; t < 60 && !spot; t++) {
        const c = world.randomOpenPoint(poi.x, poi.z, 0, poi.r + 10, rng);
        if (c && farFromOthers(c, 45, a.teamId)) spot = c;
      }
      spot ??= world.randomOpenPoint(0, 0, 0, 120, rng) ?? new THREE.Vector3(rand(-30, 30), 0, rand(-30, 30));
      taken.push({ team: a.teamId, pos: spot });
      const jumpAt = clamp(alongFlight(setup.path, spot.x, spot.z) - 0.4 + rng() * 0.8, this.window[0] + rng(), this.window[1]);
      const bot = new Bot(a, cfg, spot, jumpAt);
      const diff = this.d.setup.botDifficulty ?? "tactical";
      bot.skill = skillFor(diff, cfg);
      if (diff === "casual") bot.plates = Math.min(bot.plates, 2);
      this.bots.set(a.id, bot);
    }
  }

  /** Give everyone their starting health and put loot on the ground. */
  start() {
    this.fireZones.length = 0;
    this.finalCircleSaid = false;
    this.landAnnounced.clear();
    const { actors, cfg, setup, world, zone } = this.d;
    for (const a of actors) {
      if (a.bot) {
        a.hp = cfg.hp * BOT_HEALTH[a.kind as EnemyKind];
        a.armor = PLATE_ARMOR; // bots drop in with one plate on
        a.cash = 250 + Math.floor(Math.random() * 750); // a bot's wallet drops with them
      } else {
        a.hp = 100;
        a.armor = setup.mode === "campaign" ? Math.min(MAX_ARMOR, 50 + cfg.bonus.armor) : 0;
        a.cash = 500; // every fighter drops with $500
      }
    }
    zone.reset(cfg.zonePace);

    const rng = mulberry32(setup.seed ^ 0x99);
    const kinds: LootType[] = ["ammo", "medkit", "armor", "helmet", "frag", "ammo", "smoke", "plate", "medkit", "plate", "stim", "gasmask", "cash", "molotov", "flash", "knife", "sticky", "thermite", "drill", "c4", "mine", "stun", "pulse", "gas"];
    const spots = [...world.lootSpots].sort(() => rng() - 0.5);
    const humans = actors.filter((a) => !a.bot).length;
    for (let i = 0; i < 22 + humans * 6; i++) {
      const p = spots[i] ?? world.randomOpenPoint(0, 0, 6, 74, rng);
      if (p) {
        const t = kinds[i % kinds.length];
        this.dropLoot(t, p.x, p.z, false, t === "cash" ? 500 : 0);
      }
    }
  }

  private dropLoot(type: LootType, x: number, z: number, hot = false, amt = 0) {
    this.d.emit({ k: "lootAdd", items: [[this.lootId++, type, x, z, hot, amt || undefined]] });
  }

  /** Put a weapon on the floor for anyone to swap onto (crate fountain / death / swap-back). */
  private dropGroundWeapon(w: WeaponId, atts: WeaponAttachments, x: number, y: number, z: number, gold: boolean) {
    const id = this.wepSeq++;
    this.groundWeps.set(id, { w, atts, x, y, z, gold });
    this.d.emit({ k: "wepAdd", id, w, atts: [atts.optic, atts.muzzle, atts.mag], x, y, z, gold });
  }

  /** Crack a supply crate: synced lid flip, then the loot fountain arcs out of
   *  its mouth onto the floor in front (never into the wall behind it). */
  private openSupplyCrate(crate: { id: number; x: number; y: number; z: number; gold: boolean; yaw: number; open: boolean }, by: Actor) {
    if (crate.open) return;
    this.d.pickups.openCrate(crate.id);
    this.d.emit({ k: "crateOpen", id: crate.id, by: by.id });
    const fx = Math.sin(crate.yaw), fz = Math.cos(crate.yaw); // mouth direction, into the room
    const px = fz, pz = -fx;
    const slot = (dist: number, side: number) => ({
      x: crate.x + fx * dist + px * side,
      z: crate.z + fz * dist + pz * side,
    });
    const drop = (type: LootType, dist: number, side: number, amt = 0) => {
      const p = slot(dist, side);
      this.dropLoot(type, p.x, p.z, true, amt);
    };
    if (crate.gold) {
      const bp = BLUEPRINTS[Math.floor(Math.random() * BLUEPRINTS.length)];
      const wp = slot(1.7, 0);
      this.dropGroundWeapon(bp.w, { optic: bp.optic, muzzle: bp.muzzle, mag: bp.mag }, wp.x, crate.y, wp.z, true);
      for (let i = 0; i < 3; i++) drop("plate", 1.35, -0.85 + i * 0.85);
      drop("ammo", 2.15, -0.5);
      drop("cash", 1.95, 0.75, 1200);
      if (Math.random() < 0.7) {
        const roll = Math.random();
        drop(roll < 0.3 ? "selfrevive" : roll < 0.5 ? "gasmask" : roll < 0.68 ? "strike" : roll < 0.8 ? "mortar" : roll < 0.9 ? "drone" : "loadout", 2.35, 0.9);
      }
    } else {
      const w = WEAPON_ORDER[Math.floor(Math.random() * WEAPON_ORDER.length)];
      const wp = slot(1.7, 0);
      this.dropGroundWeapon(w, defaultAttachments(w), wp.x, crate.y, wp.z, false);
      drop("plate", 1.35, -0.7);
      drop("plate", 1.35, 0.7);
      drop("ammo", 2.1, 0);
      if (Math.random() < 0.5) {
        const kinds: LootType[] = ["frag", "smoke", "flash", "molotov", "sticky", "thermite", "drill", "c4", "mine", "stun", "pulse", "gas"];
        drop(kinds[Math.floor(Math.random() * kinds.length)], 2.25, -0.85);
      }
      drop("cash", 1.9, 0.85, 500 + Math.floor(Math.random() * 301));
    }
    this.reduceRespawn(by.teamId, RESURGENCE_CRATE_BONUS, by.id);
  }

  /** Cash bundles (<= $500 a pickup) fountained from crates and corpses. */
  private dropCash(amount: number, x: number, z: number) {
    let left = Math.max(0, Math.round(amount));
    while (left > 0) {
      const chunk = Math.min(500, left);
      left -= chunk;
      this.dropLoot("cash", x + rand(-1.4, 1.4), z + rand(-1.4, 1.4), true, chunk);
    }
  }

  /** Resurgence: shave seconds off dead team-mates' timers (kills / crates). */
  private reduceRespawn(teamId: number, amount: number, exceptId = -1) {
    for (const [id, t] of this.respawnTimers) {
      const a = this.d.actors[id];
      if (a && a.teamId === teamId && id !== exceptId) this.respawnTimers.set(id, Math.max(0, t - amount));
    }
  }

  private aliveCount() {
    return this.d.actors.reduce((n, a) => n + (a.alive ? 1 : 0), 0);
  }

  damage(target: Actor, amount: number, by: Actor | null, head: boolean, weapon: string, piercing = false) {
    if (this.over || !target.alive || target.air === PLANE || target.invulnerable) return;
    if (this.inCountdown(target) || (by && this.inCountdown(by))) return; // gates still locked
    if (by && by !== target && by.team === target.team) return;
    if (head && target.helmet) amount *= 0.65;
    // FLAK VEST: blast and fire hurt 38% less through the weave
    if (target.perk1 === "flak" && (weapon === "Frag" || weapon === "Molotov" || weapon === "Munitions Crate")) amount *= 0.62;
    // armor absorbs damage first (in full); only the overflow reaches HP
    const armorBefore = target.armor;
    const hpBefore = target.hp;
    const absorbed = piercing ? 0 : Math.min(target.armor, amount);
    target.armor -= absorbed;
    target.hp -= amount - absorbed;
    // a cracked human (armor broke, or HP fell under half) invites finish pushes
    if (by && by !== target && !target.bot && target.hp > 0 &&
      ((armorBefore > 0 && target.armor <= 0 && absorbed > 0) || (hpBefore >= 50 && target.hp < 50))) {
      for (const b of this.bots.values()) {
        if (b.actor.pos.distanceToSquared(target.pos) < 32 * 32) b.onVictimCracked(target);
      }
    }
    if (!piercing && armorBefore > 0 && target.armor <= 0 && absorbed > 0) {
      this.d.emit({ k: "armorBreak", id: target.id, x: target.pos.x, z: target.pos.z, by: by ? by.id : -1 });
    }
    if (by || !piercing) target.lastHurt = this.time;
    if (by && by !== target) {
      if (!target.bot) this.d.emit({ k: "hurt", id: target.id, x: by.pos.x, z: by.pos.z, dmg: amount });
      this.bots.get(target.id)?.hurt(by);
      // hit-reaction FX for every client: directional flinch + blood/armor sparks
      const at = target.point(head ? 2 : 1, this.tmpV);
      const inv = 1 / Math.max(0.5, Math.hypot(target.pos.x - by.pos.x, target.pos.z - by.pos.z));
      this.d.emit({
        k: "hitfx", id: target.id, by: by.id, amt: Math.round(amount),
        x: at.x, y: at.y, z: at.z,
        dx: (target.pos.x - by.pos.x) * inv, dz: (target.pos.z - by.pos.z) * inv,
        head, broke: armorBefore > 0 && target.armor <= 0,
      });
    }
    if (by && by !== target) {
      // attacker confirmation: own hitmarker feedback (the victim's hp/armor
      // ride the regular snapshot, as always)
      this.d.emit({
        k: "hitConfirm", by: by.id, id: target.id,
        armorHit: absorbed > 0,
        armorBreak: armorBefore > 0 && target.armor <= 0 && absorbed > 0,
        headshot: head, killed: target.hp <= 0,
      });
    }
    if (target.hp > 0) return;
    // Last Stand: knock down only if a living (non-downed) team-mate can revive you,
    // or you carry a self-revive — otherwise the hit eliminates straight away.
    const hasReviver = target.hasSelfRevive || this.d.actors.some(
      (o) => o !== target && o.teamId === target.teamId && o.alive && !o.downed,
    );
    // ~20% of bots knocked at close-mid range crawl for 5 s — finisher window
    const botDown =
      target.bot && by !== null && by !== target && by.pos.distanceTo(target.pos) < 25 && Math.random() < 0.35;
    if ((hasReviver || botDown) && !target.downed && !this.inArena(target)) {
      target.downed = true;
      target.downedOnce = true;
      target.lifeState = "downed";
      target.hp = 1;
      target.bleed = target.hasSelfRevive ? 18 : botDown ? 5 : 45;
      target.bleedMax = target.bleed;
      target.bleedoutTimer = target.bleed;
      target.revive = 0;
      target.veh = -1;
      this.d.emit({ k: "downed", id: target.id, by: by?.id });
      return;
    }
    this.kill(target, by, head, weapon);
  }

  private kill(target: Actor, by: Actor | null, head: boolean, weapon: string) {
    if (this.tryArenaGate(target, by)) return;
    target.alive = false;
    target.downed = false;
    target.lifeState = "eliminated";
    target.bleed = 0;
    target.bleedoutTimer = 0;
    target.hp = 0;
    target.speed = 0;
    target.veh = -1;
    if (by && by !== target) by.kills++;
    if (by?.bot) this.bots.get(by.id)?.addPlate(); // kill reward: a spare plate
    if (by && by !== target) {
      // Field Upgrade credit: -15 s recharge, Silent Step refreshes, perk payoffs
      by.fieldCdT = Math.max(0, by.fieldCdT - FIELD_KILL_CREDIT);
      if (by.silentT > 0) by.silentT = SILENT_STEP_DUR;
      if (by.perk1 === "scavenger") by.cash += 400; // SCAVENGER wallet skim
      if (by.perk2 === "rapidmend") by.lastHurt = this.time - 6; // RAPID MEND: regen starts now
      this.d.emit({ k: "fieldUp", id: by.id, kind: by.fieldKind, refresh: true });
    }
    if (by && by !== target) {
      const inv = 1 / Math.max(0.5, Math.hypot(target.pos.x - by.pos.x, target.pos.z - by.pos.z));
      target.deathDirX = (target.pos.x - by.pos.x) * inv;
      target.deathDirZ = (target.pos.z - by.pos.z) * inv;
    }
    this.d.emit({
      k: "kill", killer: by ? by.id : -1, victim: target.id, weapon, head,
      dist: by ? Math.round(by.pos.distanceTo(target.pos)) : 0, left: this.aliveCount(),
      dx: target.deathDirX, dz: target.deathDirZ,
    });
    if (this.aliveCount() === 5 && !this.over) {
      this.d.emit({ k: "say", title: "5 REMAINING", sub: "Hold a building — circle is nearly closed", tone: "warn" });
    }
    // death loot fountain: plates, ammo and supplies eject in hot arcs with rarity beams
    const px = target.pos.x;
    const pz = target.pos.z;
    this.dropLoot("plate", px + rand(-1.1, 1.1), pz + rand(-1.1, 1.1), true);
    this.dropLoot("plate", px + rand(-1.1, 1.1), pz + rand(-1.1, 1.1), true);
    this.dropLoot("ammo", px + rand(-0.9, 0.9), pz + rand(-0.9, 0.9), true);
    this.dropLoot(Math.random() < 0.5 ? "stim" : "medkit", px + rand(-1.3, 1.3), pz + rand(-1.3, 1.3), true);
    if (by && by !== target && by.perk1 === "scavenger") {
      // SCAVENGER strips the body: one extra plate and a full ammo brick
      this.dropLoot("plate", px + rand(-1.2, 1.2), pz + rand(-1.2, 1.2), true);
      this.dropLoot("ammo", px + rand(-1.2, 1.2), pz + rand(-1.2, 1.2), true);
    }
    // the victim's wallet spills onto the ground in bundles
    const cash = Math.max(800, Math.floor(target.cash * 0.5));
    target.cash = 0;
    if (cash > 0) this.dropCash(cash, px, pz);
    // the victim's active weapon hits the floor (attachments kept where known)
    const wAtts = target.bot
      ? defaultAttachments(target.weapon)
      : this.lastAtts.get(`${target.id}:${target.weapon}`) ?? defaultAttachments(target.weapon);
    this.dropGroundWeapon(target.weapon, wAtts, px + target.deathDirX * 1.3, target.pos.y, pz + target.deathDirZ * 1.3, false);
    // Resurgence: the killer's dead team-mates redeploy sooner; the victim
    // joins the queue while the match is still in its early circles
    if (by && by !== target) this.reduceRespawn(by.teamId, RESURGENCE_KILL_BONUS, by.id);
    if ((this.d.setup.resurgence || this.d.setup.surge) && !this.over && this.d.zone.phaseIndex <= RESURGENCE_LAST_PHASE) {
      this.respawnTimers.set(target.id, this.d.setup.surge ? 8 : RESURGENCE_TIME);
    }
  }

  explode(pos: THREE.Vector3, owner: number, kind: Nade = "frag", stuckId?: number) {
    const by = this.d.actors[owner] ?? null;
    const from = pos.clone().setY(pos.y + 0.4);
    const chest = new THREE.Vector3();
    const maxDmg = kind === "c4" ? 230 : kind === "sticky" ? 220 : kind === "mine" ? 210 : 210; // frag 210
    const radius = 8;
    const label = kind === "c4" ? "C4" : kind === "sticky" ? "STICKY CHARGE" : kind === "mine" ? "SPRING MINE" : "Frag";
    for (const a of this.d.actors) {
      if (!a.alive) continue;
      const dist = a.point(2, chest).distanceTo(pos);
      if (dist > radius && a.id !== stuckId) continue;
      if (a.id !== stuckId && !this.d.world.lineOfSight(from, a.point(1, chest))) continue;
      let dmg = maxDmg * clamp(1 - (dist - 1.5) / 6.5, 0, 1);
      if (a.id === stuckId) dmg = 999; // stuck charge: guaranteed lethal on the carrier
      if (a.stance === 2) dmg *= 0.6;
      // Spring Mine counterplay: crouch/slide under the airburst cuts 70%
      if (kind === "mine" && a.id !== stuckId && (a.stance === 1 || a.poseSlide)) dmg *= 0.3;
      this.damage(a, dmg, by, false, label);
      if (a.id === stuckId && by && by.id !== a.id) {
        this.d.emit({ k: "say", title: "+50 STUCK!", sub: `${label} direct`, tone: "gold" });
      }
    }
    // blast also wrecks vehicles (anti-vehicle tuned per kind)
    const vehDmg = kind === "c4" ? 420 : kind === "mine" ? 340 : kind === "sticky" ? 300 : 300;
    for (let i = 0; i < this.d.vehicles.length; i++) {
      const v = this.d.vehicles[i];
      if (v.exploded) continue;
      const c = v.pos;
      const dist = Math.hypot(c.x - pos.x, c.z - pos.z);
      if (dist > 7.5) continue;
      const dmg = vehDmg * clamp(1 - (dist - 1) / 6.5, 0, 1);
      if (dmg <= 0) continue;
      if (v.applyDamage(dmg)) this.explodeVehicle(i, by);
    }
    // the same blast wrecks shut doors in range (host authoritative)
    const world = this.d.world;
    for (let i = 0; i < world.doors.length; i++) {
      const d = world.doors[i];
      if (d.state === "broken") continue;
      const cxp = d.x, cyp = d.baseY + 1.2, czp = d.z;
      const dist = Math.hypot(pos.x - cxp, pos.y - cyp, pos.z - czp);
      if (dist > 7.5) continue;
      if (!world.lineOfSight(from, this.tmpV.set(cxp, cyp, czp))) continue;
      const dmg = maxDmg * (170 / 210) * clamp(1 - (dist - 1) / 6, 0, 1);
      if (dmg <= 0) continue;
      const inv = dist > 0.01 ? 1 / dist : 0;
      const res = world.damageDoor(i, dmg, false);
      this.d.emit({
        k: "doorHit", i, x: cxp, y: cyp, z: czp,
        dx: (cxp - pos.x) * inv, dy: (cyp - pos.y) * inv, dz: (czp - pos.z) * inv,
        frac: res.frac, broke: res.broke, lock: false,
      });
    }
  }

  /** Host registers a landed molotov: 20 shatter impact, then 44 DPS infantry (65 vehicles) ticks in a flat cylinder. */
  molotov(pos: THREE.Vector3, owner: number) {
    const by = this.d.actors[owner] ?? null;
    const zone = { x: pos.x, y: pos.y, hitY: pos.y, z: pos.z, until: this.time + 6.5, next: this.time + 0.25, owner };
    this.fireZones.push(zone);
    while (this.fireZones.length > 8) this.fireZones.shift(); // cap active burn zones
    for (const a of this.d.actors) {
      if (!a.alive || !inFireCylinder(a.pos.x, a.pos.y, a.pos.z, zone.x, zone.hitY, zone.z)) continue;
      this.damage(a, 20, by, false, "Molotov");
    }
    for (let i = 0; i < this.d.vehicles.length; i++) {
      const v = this.d.vehicles[i];
      if (v.exploded || !inFireCylinder(v.pos.x, v.pos.y, v.pos.z, zone.x, zone.hitY, zone.z)) continue;
      if (v.applyDamage(20)) this.explodeVehicle(i, by);
    }
  }

  /** Direct body bonk (15 dmg + hitmarker via the normal damage path). */
  bonk(victimId: number, owner: number, pos: THREE.Vector3) {
    const t = this.d.actors[victimId];
    const by = this.d.actors[owner] ?? null;
    if (!t || !t.alive || !by || t.id === by.id) return;
    if (t.pos.distanceTo(pos) > 4) return;
    this.damage(t, 15, by, false, "Grenade Bonk");
  }

  /** Thermite stuck burn: 28 DPS actor ticks (hitmarkers tick too), 320 total vehicle damage over 5.5 s. */
  thermite(pos: THREE.Vector3, owner: number) {
    this.thermZones.push({ x: pos.x, y: pos.y, z: pos.z, until: this.time + 5.5, next: this.time + 0.25, owner });
    while (this.thermZones.length > 6) this.thermZones.shift();
  }

  /** Concussion: heavy slow + sluggish aim for victims in 8.5 m (LOS gated). */
  stun(pos: THREE.Vector3, owner: number) {
    const by = this.d.actors[owner] ?? null;
    let marked = false;
    const eye = new THREE.Vector3();
    for (const a of this.d.actors) {
      if (!a.alive || a.id === owner) continue;
      const d = a.pos.distanceTo(pos);
      if (d > 8.5) continue;
      a.point(1, eye);
      if (!this.d.world.lineOfSight(pos, eye)) continue;
      const dur = 2.8 * clamp(1 - Math.max(0, d - 2) / 8, 0.25, 1) * (a.perk1 === "flak" ? 0.6 : 1);
      a.stunUntil = Math.max(a.stunUntil, this.time + dur);
      if (!a.bot) this.d.emit({ k: "debuff", id: a.id, stun: dur });
      if (by && a.teamId !== by.teamId && !marked) {
        marked = true;
        this.d.emit({ k: "hitConfirm", by: owner, id: a.id, armorHit: false, armorBreak: false, headshot: false, killed: false });
      }
    }
  }

  /** Pulse Scan: reveal non-PHANTOM enemies within 18 m through walls (all clients render the outline). */
  pulse(pos: THREE.Vector3, owner: number) {
    const by = this.d.actors[owner] ?? null;
    const ids: number[] = [];
    for (const a of this.d.actors) {
      if (!a.alive || a.id === owner || a.perk3 === "phantom") continue;
      if (by && a.teamId === by.teamId) continue;
      if (a.pos.distanceTo(pos) <= 18) ids.push(a.id);
    }
    if (ids.length) this.d.emit({ k: "pulseReveal", ids, dur: 2.4 });
  }

  /** Tear gas registers a lingering zone; the zone tick applies the debuff. */
  gas(pos: THREE.Vector3, owner: number) {
    this.gasZones.push({ x: pos.x, y: pos.y, z: pos.z, until: this.time + 7.5, owner });
    while (this.gasZones.length > 4) this.gasZones.shift();
  }

  /** Host resolves a flashbang airburst: bots are blinded; human clients compute their own whiteout from flashfx. */
  flash(pos: THREE.Vector3, owner: number) {
    this.d.emit({ k: "flashfx", x: pos.x, y: pos.y, z: pos.z, owner });
    for (const a of this.d.actors) {
      if (!a.bot || !a.alive) continue;
      const eye = a.point(1, this.tmpV);
      const clear = this.d.world.lineOfSight(this.tmpV2.set(pos.x, pos.y, pos.z), eye);
      const dur = flashDuration(eye.x, eye.y, eye.z, a.yaw, pos.x, pos.y, pos.z, clear) * (a.perk1 === "flak" ? 0.55 : 1);
      if (dur > 0) a.blindedUntil = Math.max(a.blindedUntil, this.time + dur * 0.85);
    }
  }

  request(from: number, r: Req) {
    const a = this.d.actors[from];
    if (!a?.alive) return;
    if (r.k === "hit") {
      const t = this.d.actors[r.t];
      const def = WEAPONS[WEAPON_ORDER[r.w]];
      if (t && def && a.air !== PLANE) this.damage(t, clamp(r.dmg, 0, 300), a, r.head, r.weapon ?? def.name);
    } else if (r.k === "knifeHit") {
      // throwing-knife impact: host-authoritative and completely silent — no
      // shot event and no lastShot stamp, so no red firing dot ever appears.
      // Head damage is 500 raw so the helmet 0.65 factor still leaves 325:
      // a one-shot kill through any armor. Body/limb is 200 (shreds a full
      // plate, instant-kills the unplated or wounded, finishes the downed).
      const t = this.d.actors[r.victim];
      if (!t || !t.alive || t === a) return;
      const dx = r.x - a.pos.x, dy = r.y - (a.pos.y + 1.4), dz = r.z - a.pos.z;
      if (dx * dx + dy * dy + dz * dz > 130 * 130) return; // sanity: plausible flight
      const head = r.part === "head";
      this.damage(t, head ? 500 : 200, a, head, "THROWING KNIFE");
    } else if (r.k === "shot") {
      a.lastShot = this.time;
      this.d.emit({ k: "shot", id: from, w: r.w, m: r.m, ends: r.ends });
      const swid = WEAPON_ORDER[r.w];
      const range = a.suppressed ? 22 : swid && WEAPONS[swid].category === "sniper" ? 90 : 75;
      for (const b of this.bots.values()) if (b.actor.pos.distanceTo(a.pos) < range) b.hear(a.pos, 6);
    } else if (r.k === "nade") {
      this.d.emit({ k: "nade", id: from, gid: (r as { gid?: number }).gid ?? 0, kind: r.kind, p: r.p, v: r.v, fuse: r.fuse });
    } else if (r.k === "nadeBack") {
      // host validates the snatch: a live cookable frag near the grabber
      const hands = this.d.grenadesLiveFrags?.() ?? [];
      const g = hands.find((x) => x.gid === r.gid);
      if (g && g.owner !== from && g.fuse > 0.2 && Math.hypot(g.x - a.pos.x, g.z - a.pos.z) < 3) {
        const sp = Math.hypot(r.v[0], r.v[1], r.v[2]);
        const s = sp > 30 ? 30 / sp : 1;
        const v: [number, number, number] = [r.v[0] * s, r.v[1] * s, r.v[2] * s];
        this.d.emit({ k: "nadeBack", gid: r.gid, owner: from, v, fuse: 1.2 });
      }
    } else if (r.k === "c4Boom") {
      this.d.emit({ k: "c4Boom", owner: from });
    } else if (r.k === "strikeCall") {
      // binocular-locked Precision Jet Strike: streak slot + shared airspace
      // cooldown gate (now >= strikeReadyAt re-opens it cleanly) + 260 m range
      if (a.streak !== "jet" || !Number.isFinite(r.x) || !Number.isFinite(r.y) || !Number.isFinite(r.z) || !Number.isFinite(r.yaw)) return;
      if (this.time < a.strikeReadyAt) {
        this.d.emit({ k: "buyFail", id: a.id, item: "airstrike", reason: "Airspace cooldown" });
        return;
      }
      const eyeY = a.pos.y + 1.6;
      if (Math.hypot(r.x - a.pos.x, r.y - eyeY, r.z - a.pos.z) > BINOC_RANGE + 2) return;
      a.streak = null;
      a.strikeHeld = false;
      a.strikeReadyAt = this.time + AIRSPACE_CD;
      const at = this.time;
      this.strikes.push({ owner: a.id, x: r.x, y: r.y, z: r.z, yaw: r.yaw, hitAt: at + JET_WARN_S });
      this.d.emit({ k: "airstrike", id: a.id, x: r.x, y: r.y, z: r.z, yaw: r.yaw, at });
      this.d.emit({ k: "radioBanner", id: a.id, text: "JET STRIKE MARKED \u2014 INBOUND" });
      // smart bots inside the warning corridor sprint out of the strip
      const fx = Math.sin(r.yaw), fz = Math.cos(r.yaw);
      const rx = Math.cos(r.yaw), rz = -Math.sin(r.yaw);
      for (const b of this.bots.values()) {
        const ba = b.actor;
        if (!ba.alive || ba.air !== GROUND) continue;
        const dx = ba.pos.x - r.x, dz = ba.pos.z - r.z;
        const along = dx * fx + dz * fz;
        const across = dx * rx + dz * rz;
        if (Math.abs(along) > 30 || Math.abs(across) > 28) continue;
        const away = Math.max(0, across) === across && across !== 0 ? 1 : -1;
        this.tmpV.set(ba.pos.x + rx * away * 34, ba.pos.y, ba.pos.z + rz * away * 34);
        b.hear(this.tmpV, 1.5);
      }
    } else if (r.k === "mortarCall") {
      // Cluster Mortar: same binocular lock, shared airspace cooldown
      if (a.streak !== "mortar" || !Number.isFinite(r.x) || !Number.isFinite(r.y) || !Number.isFinite(r.z)) return;
      if (this.time < a.strikeReadyAt) {
        this.d.emit({ k: "buyFail", id: a.id, item: "mortar", reason: "Airspace cooldown" });
        return;
      }
      const eyeY = a.pos.y + 1.6;
      if (Math.hypot(r.x - a.pos.x, r.y - eyeY, r.z - a.pos.z) > BINOC_RANGE + 2) return;
      a.streak = null;
      a.strikeReadyAt = this.time + AIRSPACE_CD;
      const at = this.time;
      this.mortars.push({ owner: a.id, x: r.x, y: r.y, z: r.z, at, next: 0, offsets: mortarImpactOffsets(at) });
      this.d.emit({ k: "mortarStrike", id: a.id, x: r.x, y: r.y, z: r.z, at });
      this.d.emit({ k: "radioBanner", id: a.id, text: "MORTAR BARRAGE ON TARGET" });
      for (const b of this.bots.values()) {
        const ba = b.actor;
        if (!ba.alive || ba.air !== GROUND) continue;
        const dx = ba.pos.x - r.x, dz = ba.pos.z - r.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > MORTAR_RADIUS * MORTAR_RADIUS * 1.7) continue;
        const d = Math.sqrt(d2) || 1;
        this.tmpV.set(ba.pos.x + (dx / d) * 22, ba.pos.y, ba.pos.z + (dz / d) * 22);
        b.hear(this.tmpV, 1.5);
      }
    } else if (r.k === "loadoutCall") {
      // Tactical Loadout Drop: canister toss point, 3.5 s to crate touchdown
      if (a.streak !== "loadout" || !Number.isFinite(r.x) || !Number.isFinite(r.z)) return;
      if (Math.hypot(r.x - a.pos.x, r.z - a.pos.z) > 70 || Math.abs(a.pos.y - r.y) > 45) return;
      a.streak = null;
      const at = this.time;
      const sy = this.surfaceYAt(r.x, r.z, r.y);
      this.loadoutDrops.push({ owner: a.id, x: r.x, y: sy, z: r.z, at, landed: false });
      this.d.emit({ k: "loadoutDrop", id: a.id, x: r.x, y: sy, z: r.z, at });
      this.d.emit({ k: "radioBanner", id: a.id, text: "LOADOUT DROP INCOMING" });
    } else if (r.k === "droneLaunch") {
      // Counter-Radar Drone: orbiting jammer at +68 m for 35 s, 160 HP
      if (a.streak !== "drone") return;
      a.streak = null;
      const at = this.time;
      const id = ++this.droneSeq;
      const cx = a.pos.x, cz = a.pos.z;
      const cy = Math.max(a.pos.y, this.d.world.getHeight(cx, cz)) + DRONE_ALT;
      this.drones.set(id, { owner: a.id, cx, cy, cz, at, hp: DRONE_HP });
      a.droneId = id;
      a.droneCx = cx;
      a.droneCy = cy;
      a.droneCz = cz;
      a.droneAt = at;
      this.d.emit({ k: "droneLaunched", id, owner: a.id, x: cx, y: cy, z: cz, at });
      this.d.emit({ k: "radioBanner", id: a.id, text: "COUNTER-RADAR ACTIVE" });
      for (const b of this.bots.values()) {
        const ba = b.actor;
        if (ba.alive && ba.pos.distanceTo(a.pos) < 60) b.hear(a.pos, 4);
      }
    } else if (r.k === "droneHit") {
      const d = this.drones.get(r.id);
      if (!d || !Number.isFinite(r.dmg)) return;
      d.hp -= r.dmg;
      if (d.hp > 0) return;
      this.drones.delete(r.id);
      const owner = this.d.actors[d.owner] ?? null;
      if (owner && owner.droneId === r.id) owner.droneId = 0;
      dronePosAt(d.cx, d.cy, d.cz, d.at, this.time, this.tmpV3);
      this.d.emit({ k: "droneDestroyed", id: r.id, x: this.tmpV3.x, y: this.tmpV3.y, z: this.tmpV3.z, by: a.id });
      a.cash += 100;
    } else if (r.k === "contractPay") {
      // tactical contract payout (host-validated wallet credit, cash rides the snapshot)
      const amt = Math.max(0, Math.min(3000, Math.round(r.amt)));
      const plates = Math.max(0, Math.min(2, Math.round(r.plates)));
      if (amt + plates * 100 > 3200) return;
      a.cash += amt;
      this.d.emit({ k: "contractPaid", id: a.id, amt, plates });
    } else if (r.k === "contractFlare") {
      // intel uplink flare: bots within 65 m investigate the signal position
      if (!Number.isFinite(r.x) || !Number.isFinite(r.z)) return;
      this.d.emit({ k: "flare", x: r.x, y: r.y, z: r.z, yel: true });
      this.tmpV.set(r.x, r.y, r.z);
      for (const b of this.bots.values()) {
        const ba = b.actor;
        if (!ba.alive || ba.air !== GROUND) continue;
        if (Math.hypot(ba.pos.x - r.x, ba.pos.z - r.z) > 65) continue;
        b.hear(this.tmpV, 5);
      }
    } else if (r.k === "land") {
      // client-reported touchdown (its own simulation owns the fall); the
      // host validates it is applying to a live actor and broadcasts infilLand
      a.landedAt = this.time;
      if (a.alive) this.d.emit({ k: "infilLand", id: from });
    } else if (r.k === "fallDmg") {
      // host-validated landing damage: only in the beat after a touchdown
      const dmg = clamp(r.dmg, 0, 150);
      if (dmg > 0 && this.time - a.landedAt < 1.2) {
        this.damage(a, dmg, null, false, "Fall Damage", true);
      }
    } else if (r.k === "heal") {
      a.hp = Math.min(100, a.hp + 75);
    } else if (r.k === "door") {
      const d = this.d.world.doors[r.i];
      if (d && d.state !== "broken" && Math.hypot(d.x - a.pos.x, d.z - a.pos.z) < 5) {
        if (r.loud) {
          // deliberate breach: fling it open and alert bots within 22m to the noise
          if (d.state === "closed" && !this.d.world.bashDoor(r.i, a.pos.x, a.pos.z)) this.d.world.setDoor(r.i, true, a.pos.x, a.pos.z);
          const at = new THREE.Vector3(d.x, a.pos.y, d.z);
          if (a.silentT <= 0) {
            for (const b of this.bots.values()) {
              if (b.actor.pos.distanceTo(at) < 40) b.hear(at, 3);
            }
          }
        } else if (r.ajar) {
          this.d.world.setDoorAjar(r.i, true);
        } else this.d.world.toggleDoor(r.i, a.pos.x, a.pos.z);
        // unified door verdict: every peer converges on this exact swing
        this.d.emit({ k: "doorState", i: r.i, angle: d.open ? d.angle : 0, bashed: !!r.loud && d.state === "open" });
      }
    } else if (r.k === "glass") {
      // host-authoritative stage transition (bullet crack/break, grenade, body crash);
      // the shooter's client predicted the same result locally
      const pane = this.d.world.glass[r.i];
      if (pane) {
        const stage = this.d.world.hitGlassPane(r.i, { u: r.u, v: r.v, heavy: r.heavy, body: r.body });
        if (stage) {
          this.d.emit({ k: "glassBreak", i: r.i, x: pane.x, y: pane.y, z: pane.z, stage: stage === "cracked" ? "cracked" : "broken", u: r.u, v: r.v, dir: r.dir });
        }
      }
    } else if (r.k === "buy") {
      this.buyItem(a, r.item, r.x, r.z, r.yaw);
    } else if (r.k === "trophy") {
      if (a.downed || !Number.isFinite(r.x) || !Number.isFinite(r.y) || !Number.isFinite(r.z)) return;
      const v = r.veh >= 0 ? this.d.vehicles[r.veh] : null;
      if (r.veh >= 0) {
        if (!v || v.exploded || a.pos.distanceTo(v.pos) > 6) return;
      } else if (Math.hypot(a.pos.x - r.x, a.pos.z - r.z) > 6) return;
      this.d.emit({ k: "trophy", id: this.trophySeq++, owner: from, x: r.x, y: r.y, z: r.z, veh: r.veh });
    } else if (r.k === "doorHit") {
      const d = this.d.world.doors[r.i];
      if (d && d.state !== "broken" && a.pos.distanceTo(this.tmpV.set(r.x, r.y, r.z)) < 160) {
        const res = this.d.world.damageDoor(r.i, clamp(r.dmg, 0, 250), !!r.lock);
        this.d.emit({ k: "doorHit", i: r.i, x: r.x, y: r.y, z: r.z, dx: r.dx, dy: r.dy, dz: r.dz, frac: res.frac, broke: res.broke, lock: res.lock });
        if (res.broke) this.d.emit({ k: "doorState", i: r.i, angle: 0, bashed: false, broken: true });
      }
    } else if (r.k === "vehHit") {
      // host owns hull HP: validate loosely (range + sane damage), then apply
      const v = this.d.vehicles[r.v];
      if (v && !v.exploded && a.pos.distanceTo(v.pos) < 320) {
        if (v.applyDamage(clamp(r.dmg, 0, 250))) this.explodeVehicle(r.v, a);
      }
    } else if (r.k === "tireHit") {
      // host owns tire health: a pop broadcasts so every peer squashes the wheel
      const v = this.d.vehicles[r.v];
      const w = Math.round(r.w);
      if (v && !v.exploded && w >= 0 && w <= 3 && a.pos.distanceTo(v.pos) < 320) {
        if (v.damageTire(w, clamp(r.dmg, 0, 250))) {
          v.tireWorld(w, this.tmpV);
          this.d.emit({ k: "tirePop", v: r.v, w, x: this.tmpV.x, y: this.tmpV.y, z: this.tmpV.z });
        }
      }
    } else if (r.k === "fieldUse") {
      this.useField(a);
    } else if (r.k === "crateHit") {
      const c = this.munCrates.get(r.id);
      if (c && a.pos.distanceTo(this.tmpV.set(c.x, c.y + 0.3, c.z)) < 90) {
        c.hp -= clamp(r.dmg, 0, 200);
        if (c.hp <= 0) this.boomCrate(r.id, a.id);
      }
    } else if (r.k === "balloonHit") {
      this.balloonDamaged(r.id, clamp(r.dmg, 0, 200));
    } else if (r.k === "openCrate") {
      const c = this.d.pickups.crates[r.id];
      if (c && !c.open && a.alive && a.air === GROUND && a.veh < 0
        && Math.hypot(a.pos.x - c.x, a.pos.z - c.z) <= 2.6 && Math.abs(a.pos.y - c.y) <= 2.2) {
        this.openSupplyCrate(c, a);
      }
    } else if (r.k === "swapWep") {
      const rec = this.groundWeps.get(r.id);
      if (rec && a.alive && a.air === GROUND && a.veh < 0
        && Math.hypot(a.pos.x - rec.x, a.pos.z - rec.z) <= 3.6 && Math.abs(a.pos.y - rec.y) <= 2.2) {
        const oldW = a.weapon;
        const oldAtts = this.lastAtts.get(`${a.id}:${oldW}`) ?? defaultAttachments(oldW);
        const optics: string[] = ["iron", "reflex", "optic2x", "scope4x", "sniper8x"];
        // the picked-up gun's attachments, sanitised against ITS weapon class
        const given: WeaponAttachments = {
          optic: optics.includes(r.atts[0]) && opticLegal(WEAPONS[rec.w], r.atts[0] as OpticSlot)
            ? (r.atts[0] as OpticSlot) : defaultAttachments(rec.w).optic,
          muzzle: r.atts[1] === "suppressor" || r.atts[1] === "compensator" ? r.atts[1] : "standard",
          mag: r.atts[2] === "extended_mag" || r.atts[2] === "fast_hands" ? r.atts[2] : "standard",
        };
        this.groundWeps.delete(r.id);
        this.d.emit({ k: "wepDel", id: r.id });
        const fx = Math.sin(a.yaw), fz = Math.cos(a.yaw);
        this.dropGroundWeapon(oldW, oldAtts, a.pos.x + fx * 1.1, a.pos.y, a.pos.z + fz * 1.1, false);
        a.weapon = rec.w;
        this.lastAtts.set(`${a.id}:${rec.w}`, given);
        this.d.emit({ k: "wepGrant", id: a.id, w: rec.w, atts: [given.optic, given.muzzle, given.mag] });
      }
    } else if (r.k === "crateUse") {
      const c = this.munCrates.get(r.id);
      if (c && !c.used.has(a.id) && Math.hypot(a.pos.x - c.x, a.pos.z - c.z) < 2.4 && Math.abs(a.pos.y - c.y) < 2.6) {
        c.used.add(a.id);
        this.d.emit({ k: "crateRefill", id: a.id, crate: r.id });
      }
    } else if (r.k === "trainHorn") {
      this.train.frame(0, this.trainFrame);
      if (this.time >= this.trainHornCd) {
        fromCarLocal(this.trainFrame, LEVER_HORN.x, LEVER_HORN.y, LEVER_HORN.z, this.trainPt);
        if (a.pos.distanceTo(this.tmpV.set(this.trainPt.x, this.trainPt.y, this.trainPt.z)) < 3.2) {
          this.trainHornCd = this.time + 1.2;
          this.d.emit({ k: "trainHorn", x: this.trainFrame.x, y: this.trainFrame.y + 3.2, z: this.trainFrame.z });
        }
      }
    } else if (r.k === "trainBrake") {
      this.train.frame(0, this.trainFrame);
      fromCarLocal(this.trainFrame, LEVER_BRAKE.x, LEVER_BRAKE.y, LEVER_BRAKE.z, this.trainPt);
      if (a.pos.distanceTo(this.tmpV.set(this.trainPt.x, this.trainPt.y, this.trainPt.z)) < 3.2) {
        this.train.brake = !this.train.brake;
        this.d.emit({ k: "trainBrakeSfx", on: this.train.brake, x: this.trainFrame.x, y: this.trainFrame.y + 2, z: this.trainFrame.z });
      }
    } else if (r.k === "trainAmmo") {
      this.train.carPoint(AMMO_LOCAL.car, AMMO_LOCAL.x, AMMO_LOCAL.y + 0.6, AMMO_LOCAL.z, this.trainPt);
      if (a.pos.distanceTo(this.tmpV.set(this.trainPt.x, this.trainPt.y, this.trainPt.z)) < 3.4) {
        this.d.emit({ k: "trainAmmo", id: a.id });
      }
    } else if (r.k === "mend") {
      if (a.perk2 === "rapidmend") a.lastHurt = this.time - 6; // plate finished: regen bypass
    } else if (r.k === "airdrop") {
      a.wantDrop = 2;
    }
  }

  /** Host-authoritative balloon canopy damage: 300 HP, smoke-pops, re-inflates after 45 s. */
  private balloonDamaged(id: number, dmg: number) {
    const b = this.d.world.balloons[id];
    if (!b || !b.ready) return;
    b.hp -= dmg;
    this.d.emit({ k: "balloonDamage", id, dmg });
    if (b.hp <= 0) {
      b.hp = BALLOON_HP;
      b.ready = false;
      b.readyAt = this.time + BALLOON_REDEPLOY_S;
      this.d.emit({ k: "balloonDestroy", id, readyAt: b.readyAt });
    }
  }

  /** Field Upgrade activation (X): host validates charge, spawns devices, starts timers. */
  private useField(a: Actor) {
    if (!a.alive || a.downed || a.fieldCdT > 0) return;
    const kind = a.fieldKind as FieldKind;
    if (kind !== "silent" && kind !== "pod" && kind !== "crate") return;
    a.fieldCdT = FIELD_RECHARGE;
    if (kind === "silent") {
      a.silentT = SILENT_STEP_DUR;
      this.d.emit({ k: "fieldUp", id: a.id, kind: "silent" });
      return;
    }
    const fx = Math.sin(a.yaw), fz = Math.cos(a.yaw);
    if (kind === "pod") {
      let x = a.pos.x + fx * 4.2, y = 0, z = a.pos.z + fz * 4.2, veh = -1;
      if (a.veh >= 0) {
        const v = this.d.vehicles[a.veh];
        veh = a.veh;
        x = v ? v.pos.x + fx * 1.6 : x;
        z = v ? v.pos.z + fz * 1.6 : z;
        y = v ? v.pos.y + 1.35 : a.pos.y;
      } else {
        y = this.d.world.getHeight(x, z);
      }
      this.d.emit({ k: "podSpawn", id: this.podSeq++, owner: a.id, x, y, z, veh });
      return;
    }
    // crate: heavy box dropped 2.6 m ahead, on the ground/roof underfoot path
    const cx = a.pos.x + fx * 2.6, cz = a.pos.z + fz * 2.6;
    const cy = a.veh >= 0
      ? (this.d.vehicles[a.veh]?.pos.y ?? a.pos.y)
      : this.d.world.getHeight(cx, cz);
    const id = this.munSeq++;
    this.munCrates.set(id, { x: cx, y: cy, z: cz, hp: CRATE_HP, owner: a.id, expiresAt: this.time + CRATE_LIFE, used: new Set() });
    this.d.emit({ k: "crateSpawn", id, owner: a.id, x: cx, y: cy, z: cz });
  }

  /** Munitions Crate cook-off: 140 splash through the host damage pipe (FLAK applies). */
  private boomCrate(id: number, byId: number) {
    const c = this.munCrates.get(id);
    if (!c) return;
    this.munCrates.delete(id);
    const by = this.d.actors[byId] ?? this.d.actors[c.owner] ?? null;
    this.d.emit({ k: "crateBoom", id, x: c.x, y: c.y + 0.3, z: c.z, by: by ? by.id : c.owner });
    const from = this.tmpV.set(c.x, c.y + 0.4, c.z);
    for (const a of this.d.actors) {
      if (!a.alive) continue;
      const d = Math.hypot(a.pos.x - c.x, a.pos.y - c.y, a.pos.z - c.z);
      if (d > CRATE_BOOM_RADIUS) continue;
      if (d > 0.8 && !this.d.world.lineOfSight(from, a.point(1, this.tmpV2))) continue;
      const dmg = Math.max(25, CRATE_BOOM_DMG * clamp(1 - (d - 1) / (CRATE_BOOM_RADIUS - 1), 0, 1));
      this.damage(a, dmg, by, false, "Munitions Crate");
    }
  }

  /** Buy Station purchase: host validates station range, wallet and conditions. */
  private buyItem(a: Actor, item: BuyItemId, _x?: number, _z?: number, _yaw?: number) {
    const fail = (reason: string) => this.d.emit({ k: "buyFail", id: a.id, item, reason });
    const nearFixed = BUY_STATIONS.some(
      (s) => Math.hypot(s.x - a.pos.x, s.z - a.pos.z) < 4.5 && Math.abs(a.pos.y - this.d.world.getHeight(s.x, s.z)) < 4,
    );
    // mobile buy station inside the moving tactical boxcar
    this.train.carPoint(BUY_LOCAL.car, BUY_LOCAL.x, BUY_LOCAL.y + 0.5, BUY_LOCAL.z, this.trainPt);
    const nearStation = nearFixed ||
      (Math.hypot(this.trainPt.x - a.pos.x, this.trainPt.z - a.pos.z) < 4.6 && Math.abs(a.pos.y - this.trainPt.y) < 4);
    if (!nearStation) return fail("No Buy Station here");
    const price = BUY_PRICES[item];
    if (a.cash < price) return fail("Not enough cash");
    switch (item) {
      case "gasmask":
        if (a.gasMask >= 11) return fail("Gas mask already fitted");
        break;
      case "selfrevive":
        if (a.hasSelfRevive) return fail("Self-revive already carried");
        break;
      case "counterdrone":
        if (a.streak) return fail("Streak slot full - use it first");
        break;
      case "airstrike":
        if (a.streak || a.strikeHeld) return fail("Streak slot full - use it first");
        break;
      case "mortar":
      case "loadout":
        if (a.streak) return fail("Streak slot full - use it first");
        break;
      default:
        break;
    }
    a.cash -= price;
    if (item === "gasmask") a.gasMask = 12;
    if (item === "selfrevive") a.hasSelfRevive = true;
    this.d.emit({ k: "buyGrant", id: a.id, item });
    if (item === "counterdrone") {
      a.streak = "drone";
      a.counterT = 0; // the retail drone replaces the old timed counter-UAV
    }
    if (item === "airstrike") {
      a.streak = "jet";
      a.strikeHeld = true;
    }
    if (item === "mortar") a.streak = "mortar";
    if (item === "loadout") a.streak = "loadout";
  }

  /* ------------------------------------------------- 1v1 Detention Arena
   * First full elimination (standard BR, before Circle 4, >=5 alive, once
   * per fighter) diverts into a mirrored duel at the off-map arena instead
   * of ending the match. The host owns the whole loop: reserve-bot rival,
   * countdown pins, overtime flag ring, win/lose resolution.
   */

  private inArena(a: Actor): boolean {
    for (const d of this.duels.values()) if (d.humanId === a.id || d.botId === a.id) return true;
    return false;
  }

  private inCountdown(a: Actor): boolean {
    for (const d of this.duels.values()) {
      if ((d.humanId === a.id || d.botId === a.id) && this.time < d.startAt) return true;
    }
    return false;
  }

  private tryArenaGate(target: Actor, by: Actor | null): boolean {
    void by;
    // a duel bot dying = the human won the duel
    for (const d of this.duels.values()) {
      if (d.botId === target.id) {
        this.winDuel(d);
        return true;
      }
    }
    // the human duelist dying = duel lost (normal kill flow continues)
    for (const d of this.duels.values()) {
      if (d.humanId === target.id) {
        this.loseDuel(d);
        return false;
      }
    }
    if (target.bot || target.arenaUsed || this.d.setup.surge || this.d.setup.mode !== "campaign") return false;
    if (this.d.zone.phaseIndex > RESURGENCE_LAST_PHASE) return false; // arena closed at Circle 4
    if (this.aliveCount() < 5) return false;
    return this.startDuel(target);
  }

  private startDuel(human: Actor): boolean {
    const usedIdx = new Set([...this.duels.values()].map((d) => d.idx));
    let idx = -1;
    for (let i = 0; i < 3; i++) if (!usedIdx.has(i)) { idx = i; break; }
    if (idx < 0) return false;
    const bot = this.d.actors.find((a) => a.bot && a.arenaReserve && !a.alive && !this.inArena(a));
    if (!bot) return false;
    const weapon = DUEL_WEAPONS[Math.floor(Math.random() * DUEL_WEAPONS.length)];
    const nade: "frag" | "flash" = Math.random() < 0.5 ? "frag" : "flash";
    const ga = arenaGate(idx, "a");
    const gb = arenaGate(idx, "b");
    const c = arenaCenter(idx);
    human.arenaUsed = true;
    human.hp = 100;
    human.armor = 0;
    human.helmet = false;
    human.downed = false;
    human.lifeState = "alive";
    human.veh = -1;
    human.seat = -1;
    human.speed = 0;
    human.weapon = weapon;
    human.air = GROUND;
    human.pos.set(ga.x, 0, ga.z);
    human.yaw = ga.yaw;
    bot.alive = true;
    bot.lifeState = "alive";
    bot.hp = 100;
    bot.armor = 0;
    bot.helmet = false;
    bot.downed = false;
    bot.gasMask = 0;
    bot.cash = 0;
    bot.weapon = weapon;
    bot.air = GROUND;
    bot.pos.set(gb.x, 0, gb.z);
    bot.yaw = gb.yaw;
    bot.deadFor = 0;
    const b = this.bots.get(bot.id);
    if (b) {
      b.target = human;
      b.hear(human.pos, 1);
    }
    const startAt = this.time + DUEL_COUNTDOWN;
    this.duels.set(human.id, {
      humanId: human.id,
      botId: bot.id,
      idx,
      startAt,
      flagAt: startAt + DUEL_FLAG_AT,
      spawned: false,
      ringTime: 0,
      hx: ga.x,
      hz: ga.z,
      gx: gb.x,
      gz: gb.z,
      cx: c.x,
      cz: c.z,
    });
    this.d.emit({
      k: "arenaStart", id: human.id, bot: bot.id, idx, weapon, nade,
      x: ga.x, z: ga.z, yaw: ga.yaw, at: this.time,
    });
    return true;
  }

  private despawnDuelBot(bot: Actor) {
    bot.alive = false;
    bot.lifeState = "eliminated";
    bot.air = PLANE;
    bot.pos.set(2200, -100, 2200);
    bot.speed = 0;
    const b = this.bots.get(bot.id);
    if (b) b.target = null;
  }

  private winDuel(d: DuelState) {
    this.duels.delete(d.humanId);
    const human = this.d.actors[d.humanId];
    const bot = this.d.actors[d.botId];
    if (bot) this.despawnDuelBot(bot);
    if (!human) return;
    human.hp = 100;
    human.armor = Math.min(MAX_ARMOR, PLATE_ARMOR * 2);
    human.cash += 1500;
    human.downed = false;
    human.lifeState = "alive";
    const { world, zone } = this.d;
    let spot = world.randomOpenPoint(zone.current.x, zone.current.z, 0, Math.max(4, zone.current.r * 0.6));
    spot ??= new THREE.Vector3(zone.current.x, world.getHeight(zone.current.x, zone.current.z), zone.current.z);
    human.pos.set(spot.x, Math.max(spot.y, world.getHeight(spot.x, spot.z)) + 112, spot.z);
    human.air = FALL;
    human.veh = -1;
    this.d.emit({ k: "arenaEnd", id: human.id, bot: bot?.id ?? -1, win: true, x: human.pos.x, y: human.pos.y, z: human.pos.z });
  }

  private loseDuel(d: DuelState) {
    this.duels.delete(d.humanId);
    const bot = this.d.actors[d.botId];
    if (bot) this.despawnDuelBot(bot);
    this.d.emit({ k: "arenaEnd", id: d.humanId, bot: d.botId, win: false });
  }

  private duelTick(dt: number) {
    if (this.duels.size === 0) return;
    for (const d of [...this.duels.values()]) {
      const human = this.d.actors[d.humanId];
      const bot = this.d.actors[d.botId];
      if (!human || !bot || !human.alive || !bot.alive) {
        this.duels.delete(d.humanId);
        continue;
      }
      if (this.time < d.startAt) {
        // countdown: both fighters pinned to their gates
        human.pos.set(d.hx, 0, d.hz);
        bot.pos.set(d.gx, 0, d.gz);
      }
      clampToArena(human.pos, d.idx);
      clampToArena(bot.pos, d.idx);
      human.pos.y = 0;
      bot.pos.y = 0;
      const b = this.bots.get(bot.id);
      if (b && this.time >= d.startAt && !b.target) b.target = human;
      if (!d.spawned && this.time >= d.flagAt) {
        d.spawned = true;
        this.d.emit({ k: "arenaFlag", x: d.cx, z: d.cz });
      }
      if (d.spawned) {
        const inRing = Math.hypot(human.pos.x - d.cx, human.pos.z - d.cz) < DUEL_FLAG_RING;
        if (inRing) {
          d.ringTime += dt;
          if (d.ringTime >= DUEL_RING_HOLD) {
            this.winDuel(d);
            continue;
          }
        } else {
          d.ringTime = Math.max(0, d.ringTime - dt * 0.5);
        }
      }
      if (this.time >= d.startAt + DUEL_TIME_LIMIT) {
        const inRing = Math.hypot(human.pos.x - d.cx, human.pos.z - d.cz) < DUEL_FLAG_RING;
        if (inRing && d.spawned) {
          this.winDuel(d);
        } else {
          this.loseDuel(d);
          this.kill(human, bot, false, "Detention Arena");
        }
      }
    }
  }

  /** Drop an eliminated fighter back in from the sky (Resurgence / Redeploy). */
  private respawnActor(a: Actor) {
    const { actors, world, zone } = this.d;
    let spot: THREE.Vector3 | null = null;
    const mate = actors.find((o) => o !== a && o.teamId === a.teamId && o.alive && o.air === GROUND);
    if (mate) spot = world.randomOpenPoint(mate.pos.x, mate.pos.z, 3, 16);
    if (!spot) spot = world.randomOpenPoint(zone.current.x, zone.current.z, 0, Math.max(4, zone.current.r * 0.7));
    spot ??= new THREE.Vector3(zone.current.x, world.getHeight(zone.current.x, zone.current.z), zone.current.z);
    a.alive = true;
    a.downed = false;
    a.downedOnce = false;
    a.lifeState = "alive";
    a.hp = 100;
    a.armor = 0;
    a.helmet = false;
    a.gasMask = 0;
    a.hasSelfRevive = false;
    a.bleed = 0;
    a.bleedoutTimer = 0;
    a.revive = 0;
    if (this.d.setup.surge) {
      a.cash = Math.max(500, a.cash); // Surge drops relaunch with at least $500
      a.weapon = "smg";
    }
    a.veh = -1;
    a.seat = -1;
    a.speed = 0;
    a.wantDrop = 0;
    a.deadFor = 0;
    a.air = FALL;
    a.yaw = rand(0, TAU);
    a.pos.set(spot.x, Math.max(spot.y, world.getHeight(spot.x, spot.z)) + 75, spot.z);
    this.respawnTimers.delete(a.id);
    this.d.emit({ k: "respawn", id: a.id, x: a.pos.x, y: a.pos.y, z: a.pos.z });
  }

  private updateRespawns(dt: number) {
    if (!this.d.setup.resurgence && !this.d.setup.surge) return;
    for (const [id, t] of [...this.respawnTimers]) {
      const a = this.d.actors[id];
      if (!a || a.alive || this.d.zone.phaseIndex > RESURGENCE_LAST_PHASE) {
        this.respawnTimers.delete(id);
        continue;
      }
      const nt = t - dt;
      if (nt <= 0) this.respawnActor(a);
      else this.respawnTimers.set(id, nt);
    }
  }

  /** Airstrike damage lands as the twin jets cross the corridor centre. */
  /** Top solid surface at (x,z) searched from above `nearY` (roofs/terrain/slabs). */
  private surfaceYAt(x: number, z: number, nearY: number): number {
    const oy = nearY + 45;
    const hit = this.d.world.raycastHit(this.tmpV3.set(x, oy, z), DOWN_DIR, 110, 0, true);
    return hit ? oy - hit.t : this.d.world.getHeight(x, z);
  }

  /** True when solid geometry blocks the sky within `maxUp` above (x,y,z). */
  private skyBlocked(x: number, y: number, z: number, maxUp: number): boolean {
    return this.d.world.raycastHit(this.tmpV3.set(x, y + 0.5, z), UP_DIR, maxUp, 0, true) !== null;
  }

  /** bot freefall tops (host-side): same >9 m rule as human fall damage */
  private readonly botFallTop = new Map<number, number>();

  private applyBotFallDamage() {
    for (const b of this.bots.values()) {
      const ba = b.actor;
      if (!ba.alive) {
        this.botFallTop.delete(ba.id);
        continue;
      }
      if (ba.air === FALL) {
        const cur = this.botFallTop.get(ba.id);
        if (cur === undefined || ba.pos.y > cur) this.botFallTop.set(ba.id, ba.pos.y);
      } else if (ba.air === GROUND) {
        const top = this.botFallTop.get(ba.id);
        if (top === undefined) continue;
        this.botFallTop.delete(ba.id);
        const fallH = top - ba.pos.y;
        if (fallH > 9) this.damage(ba, Math.min(150, Math.round((fallH - 9) * 9)), null, false, "Fall Damage", true);
      } else {
        this.botFallTop.delete(ba.id); // entering PLANE/CHUTE/ZIP: landing is exempt
      }
    }
  }

  private applyAirstrikes(mt: number) {
    for (let i = this.strikes.length - 1; i >= 0; i--) {
      const s = this.strikes[i];
      if (mt < s.hitAt) continue;
      this.strikes.splice(i, 1);
      const owner = this.d.actors[s.owner] ?? null;
      const fx = Math.sin(s.yaw);
      const fz = Math.cos(s.yaw);
      const rx = Math.cos(s.yaw);
      const rz = -Math.sin(s.yaw);
      for (const a of this.d.actors) {
        if (!a.alive || a.air === PLANE) continue;
        const dx = a.pos.x - s.x;
        const dz = a.pos.z - s.z;
        if (Math.abs(dx * fx + dz * fz) > 21 || Math.abs(dx * rx + dz * rz) > 4.5) continue;
        // upward sky raycast from the target: roofs protect anyone indoors
        if (this.skyBlocked(a.pos.x, a.pos.y, a.pos.z, Math.max(6, s.y + 42 - a.pos.y))) continue;
        this.damage(a, 170, owner, false, "Precision Jet Strike", true);
      }
      for (let vi = 0; vi < this.d.vehicles.length; vi++) {
        const v = this.d.vehicles[vi];
        if (v.exploded) continue;
        const dx = v.pos.x - s.x;
        const dz = v.pos.z - s.z;
        if (Math.abs(dx * fx + dz * fz) > 21 || Math.abs(dx * rx + dz * rz) > 4.5) continue;
        if (this.skyBlocked(v.pos.x, v.pos.y, v.pos.z, Math.max(6, s.y + 42 - v.pos.y))) continue;
        if (v.applyDamage(360)) this.explodeVehicle(vi, owner);
      }
    }
  }

  private applyMortars(mt: number) {
    for (let i = this.mortars.length - 1; i >= 0; i--) {
      const m = this.mortars[i];
      const owner = this.d.actors[m.owner] ?? null;
      while (m.next < 18 && mt >= mortarImpactAt(m.at, m.next)) {
        const off = m.offsets[m.next++];
        const ix = m.x + off.dx, iz = m.z + off.dz;
        const iy = this.surfaceYAt(ix, iz, m.y);
        for (const a of this.d.actors) {
          if (!a.alive || a.air === PLANE) continue;
          const dx = a.pos.x - ix, dz = a.pos.z - iz;
          const d = Math.hypot(dx, dz);
          if (d > 6 || Math.abs(a.pos.y - iy) > 3.5) continue;
          if (this.skyBlocked(a.pos.x, a.pos.y, a.pos.z, 10)) continue; // roof eats the shell
          const dmg = d < 2.5 ? MORTAR_DMG : MORTAR_DMG - (MORTAR_DMG - 45) * ((d - 2.5) / 3.5);
          this.damage(a, dmg, owner, false, "Cluster Mortar", true);
        }
        for (let vi = 0; vi < this.d.vehicles.length; vi++) {
          const v = this.d.vehicles[vi];
          if (v.exploded || Math.hypot(v.pos.x - ix, v.pos.z - iz) > 5 || Math.abs(v.pos.y - iy) > 3.5) continue;
          if (this.skyBlocked(v.pos.x, v.pos.y, v.pos.z, 10)) continue;
          if (v.applyDamage(MORTAR_VEH_DMG)) this.explodeVehicle(vi, owner);
        }
      }
      if (m.next >= 18 && mt > m.at + MORTAR_LIFE_S + 1) this.mortars.splice(i, 1);
    }
  }

  private applyLoadoutDrops(mt: number) {
    for (let i = this.loadoutDrops.length - 1; i >= 0; i--) {
      const d = this.loadoutDrops[i];
      if (!d.landed && mt >= d.at + LOADOUT_DESCENT_S) {
        d.landed = true;
        this.d.emit({ k: "loadoutLanded", id: d.owner, x: d.x, y: d.y, z: d.z });
        const owner = this.d.actors[d.owner] ?? null;
        for (const a of this.d.actors) {
          if (!a.alive || a.air === PLANE) continue;
          if (Math.hypot(a.pos.x - d.x, a.pos.z - d.z) < 1.7 && Math.abs(a.pos.y - d.y) < 2.5) {
            this.damage(a, LOADOUT_CRUSH_DMG, owner, false, "Loadout Drop", true);
          }
        }
      }
      if (mt > d.at + LOADOUT_DESCENT_S + 45) this.loadoutDrops.splice(i, 1);
    }
  }

  private expireDrones(mt: number) {
    for (const [id, d] of this.drones) {
      if (mt - d.at <= DRONE_DUR) continue;
      this.drones.delete(id);
      const owner = this.d.actors[d.owner] ?? null;
      if (owner && owner.droneId === id) owner.droneId = 0;
    }
  }

  private canAttack = (bot: Bot, target: Actor) => {
    let n = 0;
    for (const o of this.bots.values()) if (o !== bot && o.target === target && o.actor.alive && this.time - o.actor.lastShot < 1.5) n++;
    return n < this.d.cfg.maxAttackers;
  };

  /** Bot utility throw: same host-relayed Ev path as a player's grenade. */
  private botThrowNade = (bot: Bot, kind: Nade, p: [number, number, number], v: [number, number, number]) => {
    if (!bot.actor.alive || bot.actor.downed) return;
    const gid = bot.actor.id * 1000003 + (this.botNadeSeq++ % 99991);
    this.d.emit({ k: "nade", id: bot.actor.id, gid, kind, p, v });
  };

  /** Sprint-bash: burst the nearest shut door at a point (breachers lead). */
  private botBashDoor = (x: number, z: number): boolean => {
    const i = this.d.world.nearDoor(x, z, 1.35);
    if (i < 0) return false;
    const d = this.d.world.doors[i];
    if (!d || d.state !== "closed") return false;
    if (!this.d.world.bashDoor(i, x, z)) return false;
    this.d.emit({ k: "doorState", i, angle: d.open ? d.angle : 0, bashed: true });
    this.tmpV.set(d.x, this.d.world.getHeight(d.x, d.z), d.z);
    for (const b of this.bots.values()) if (b.actor.pos.distanceTo(this.tmpV) < 40) b.hear(this.tmpV, 3);
    return true;
  };

  /** Veteran rooftop punishment: cluster mortar on the bot's staring target. */
  private botCallStrike = (bot: Bot) => {
    const a = bot.actor;
    const t = bot.target;
    if (!t || !t.alive || this.time < a.strikeReadyAt) return;
    if (a.pos.distanceTo(t.pos) > 220) return;
    a.strikeReadyAt = this.time + AIRSPACE_CD;
    const at = this.time;
    this.mortars.push({ owner: a.id, x: t.pos.x, y: t.pos.y, z: t.pos.z, at, next: 0, offsets: mortarImpactOffsets(at) });
    this.d.emit({ k: "mortarStrike", id: a.id, x: t.pos.x, y: t.pos.y, z: t.pos.z, at });
    this.d.emit({ k: "radioBanner", id: a.id, text: "MORTAR BARRAGE INBOUND — MOVE" });
    for (const b of this.bots.values()) {
      const ba = b.actor;
      if (!ba.alive || ba.air !== GROUND || ba === a) continue;
      const dx = ba.pos.x - t.pos.x, dz = ba.pos.z - t.pos.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > MORTAR_RADIUS * MORTAR_RADIUS * 1.7) continue;
      const d = Math.sqrt(d2) || 1;
      this.tmpV.set(ba.pos.x + (dx / d) * 22, ba.pos.y, ba.pos.z + (dz / d) * 22);
      b.hear(this.tmpV, 1.5);
    }
  };

  /** 2-bot coordination on a shared target: nearest suppresses the LKP corner,
   *  the partner arcs ±55-90° around for the flank (skipped on casual). */
  private assignPairs() {
    for (const b of this.bots.values()) { b.pairRole = "none"; b.pairTarget = null; }
    const groups = new Map<number, Bot[]>();
    for (const b of this.bots.values()) {
      const t = b.memoryTarget();
      if (!t || !b.actor.alive || b.actor.downed) continue;
      const arr = groups.get(t.id) ?? [];
      arr.push(b);
      groups.set(t.id, arr);
    }
    const diff = this.d.setup.botDifficulty ?? "tactical";
    for (const [tid, arr] of groups) {
      if (arr.length < 1) continue;
      const t = this.d.actors[tid];
      if (!t) continue;
      arr.sort((p, q) => p.actor.pos.distanceToSquared(t.pos) - q.actor.pos.distanceToSquared(t.pos));
      arr[0].pairRole = "suppress";
      arr[0].pairTarget = t;
      if (arr.length > 1 && diff !== "casual") {
        const f = arr[1];
        if (f.pairTarget !== t) f.flankSide = Math.random() < 0.5 ? -1 : 1;
        f.pairRole = "flank";
        f.pairTarget = t;
      }
    }
  }

  private botShoot = (bot: Bot, target: Actor, hit: boolean, damage: number, head = false) => {
    if (this.inCountdown(bot.actor)) return; // arena gates still locked
    const a = bot.actor;
    a.lastShot = this.time;
    const weapon = bot.actor.weapon;
    a.soldier.root.updateMatrixWorld(true);
    const m = a.soldier.muzzle.getWorldPosition(new THREE.Vector3());
    const chest = target.point(1, new THREE.Vector3());
    const range = m.distanceTo(chest);
    let dmgMult = 1;
    const bdir = chest.clone().sub(m).normalize();
    const gh = this.d.world.raycastGlass(m, bdir, range);
    if (gh) {
      dmgMult = 0.85; // through the pane at 85% velocity
      const gi = this.d.world.glass.indexOf(gh.pane);
      if (gi >= 0) {
        const gp = m.clone().addScaledVector(bdir, gh.t);
        const u = clamp((gh.pane.axis === "x" ? gp.x - gh.pane.x : gp.z - gh.pane.z) / gh.pane.w + 0.5, 0, 1);
        const v = clamp(0.5 + (gp.y - gh.pane.y) / gh.pane.h, 0, 1);
        const heavy = WEAPONS[weapon].fireMode === "bolt" || WEAPONS[weapon].pellets > 1;
        const stage = this.d.world.hitGlassPane(gi, { u, v, heavy });
        if (stage) {
          this.d.emit({ k: "glassBreak", i: gi, x: gh.pane.x, y: gh.pane.y, z: gh.pane.z, stage: stage === "cracked" ? "cracked" : "broken", u, v, dir: [bdir.x, bdir.y, bdir.z] });
        }
      }
    }
    // hulls between the muzzle and the target eat the burst (cabin = cover)
    let vehStop: THREE.Vector3 | null = null;
    const vh = raycastVehicles(this.d.vehicles, m, bdir, range, a.veh);
    if (vh && vh.t < range - 0.4) {
      dmgMult = 0;
      vehStop = vh.point;
      if (this.d.vehicles[vh.i].applyDamage(damage)) this.explodeVehicle(vh.i, a);
    }
    // a shut door between the muzzle and the target eats the burst
    let doorStop: THREE.Vector3 | null = null;
    const dh = this.d.world.raycastDoor(m, bdir, range);
    if (dh.i >= 0 && dh.t < range - 0.3) {
      dmgMult = 0;
      doorStop = new THREE.Vector3(dh.x, dh.y, dh.z);
      const ddx = bdir.x, ddy = bdir.y, ddz = bdir.z, dhi = dh.i, dhx = dh.x, dhy = dh.y, dhz = dh.z, dhl = dh.lock;
      const res = this.d.world.damageDoor(dhi, damage, dhl);
      this.d.emit({ k: "doorHit", i: dhi, x: dhx, y: dhy, z: dhz, dx: ddx, dy: ddy, dz: ddz, frac: res.frac, broke: res.broke, lock: res.lock });
    }
    // far fights skip tracer geometry entirely (>110m): cheaper frames, same fight
    const ends: [number, number, number][] = [];
    for (let i = 0; i < (WEAPONS[weapon].pellets > 1 && range <= 110 ? 4 : range <= 110 ? 1 : 0); i++) {
      const end = chest.clone();
      if (vehStop && i === 0) {
        ends.push([vehStop.x, vehStop.y, vehStop.z]);
        continue;
      }
      if (doorStop && i === 0) {
        ends.push([doorStop.x, doorStop.y, doorStop.z]);
        continue;
      }
      if (!hit || i > 0) {
        const miss = WEAPONS[weapon].pellets > 1 ? 0.8 : 1.3;
        end.x += rand(-miss, miss);
        end.y += rand(-0.5, 1.1);
        end.z += rand(-miss, miss);
        const dir = end.sub(m).normalize();
        const stop = this.d.world.raycast(m, dir, range + rand(3, 12), 0, true); // bot fire passes fences
        end.copy(m).addScaledVector(dir, stop);
      }
      ends.push([end.x, end.y, end.z]);
    }
    this.d.emit({ k: "shot", id: a.id, w: WEAPON_ORDER.indexOf(weapon), m: [m.x, m.y, m.z], ends });
    // nearby bots may third-party the noise (if they're not already seeing a fight)
    for (const b of this.bots.values()) {
      if (b.actor === a) continue;
      if (b.actor.pos.distanceTo(a.pos) < 75 && Math.random() < 0.6) b.hear(a.pos, 6);
    }
    if (hit) this.damage(target, damage * dmgMult, a, head, WEAPONS[weapon].name);
  };

  /** Freight train: advance the consist, keep the flatbed legendary crate
   *  posed, refresh it once per circle, and strike anyone standing in the
   *  locomotive's path (warning horn + knockback/crush damage). */
  /**
   * Train-aware bot layer, staggered so each bot gets a full rail check every
   * 4th frame ((botId + frameIdx) % 4 === 0) — flat CPU at 60 FPS, zero
   * hot-loop allocations:
   *  - train-squad roster (2 riders) with station-platform rendezvous,
   *    rear-ramp / boxcar-doorway boarding at slow-pass speed;
   *  - onboard bail-outs (gas far away, or a strike/mortar warning on the car);
   *  - 55 m locomotive danger corridor: sprint-clear perpendicular evasion;
   *  - anti-stuck watchdog near the corridor (lateral unstick hop + new goal).
   */
  private trainBotSystems(dt: number, mt: number) {
    const tr = this.train;
    const world = this.d.world;
    const zone = this.d.zone.current;
    // --- squad roster: keep two riders tasked (replacements after bail/death) ---
    this.squadTimer -= dt;
    if (this.squadTimer <= 0) {
      this.squadTimer = 9;
      let active = 0;
      for (const id of this.trainSquad) {
        const b = this.bots.get(id);
        if (b && b.actor.alive && !this.squadDone.has(id)) active++;
      }
      if (active < 2) {
        const sx = world.railPath.stationPoint.x, sz = world.railPath.stationPoint.z;
        const cands = [...this.bots.values()]
          .filter((b) => b.actor.alive && b.onTrainCarIndex < 0 && b.actor.air === GROUND && !this.trainSquad.has(b.actor.id) && !this.squadDone.has(b.actor.id))
          .sort((p, q) =>
            (p.actor.pos.x - sx) ** 2 + (p.actor.pos.z - sz) ** 2 - ((q.actor.pos.x - sx) ** 2 + (q.actor.pos.z - sz) ** 2));
        for (const b of cands) {
          if (active >= 2) break;
          const a = b.actor;
          if (Math.hypot(a.pos.x - sx, a.pos.z - sz) > 340) break;
          this.trainSquad.add(a.id);
          b.forcedGoal = new THREE.Vector3(sx + 4, world.getHeight(sx + 4, sz + 2.6), sz + 2.6);
          active++;
        }
      }
    }
    const p = this.trainPt;
    const f = this.trainFrame;
    for (const b of this.bots.values()) {
      const a = b.actor;
      if (!a.alive) {
        if (b.onTrainCarIndex >= 0 || this.trainSquad.has(a.id)) this.squadDone.add(a.id);
        continue;
      }
      // squad seekers always hold the platform rendezvous goal (combat and
      // watchdog clearGoal() wipes it; re-assert here — combat still wins in think)
      if (b.onTrainCarIndex < 0 && this.trainSquad.has(a.id) && !this.squadDone.has(a.id) && !b.forcedGoal && a.air === GROUND && a.veh < 0) {
        const sp = world.railPath.stationPoint;
        b.forcedGoal = new THREE.Vector3(sp.x + 4, world.getHeight(sp.x + 4, sp.z + 2.6), sp.z + 2.6);
      }
      // --- boarding: squad bots grab the rear ramp / boxcar doorway at slow pass ---
      if (b.onTrainCarIndex < 0 && this.trainSquad.has(a.id) && !this.squadDone.has(a.id) && a.air === GROUND && tr.speed <= 11.5) {
        let boarded = false;
        tr.carPoint(4, 0, 1.05, -6.3, p); // rear boarding ramp foot
        if (Math.hypot(a.pos.x - p.x, a.pos.z - p.z) < 2.9 && Math.abs(a.pos.y - p.y) < 2.4) {
          this.boardBot(b, 4, 0, -4.3, 1.05);
          boarded = true;
        }
        if (!boarded) {
          outer: for (const sgn of [1, -1]) {
            for (const lz of [3.3, -3.3]) {
              tr.carPoint(2, sgn * 1.55, 1.02, lz, p); // open boxcar doorways
              if (Math.hypot(a.pos.x - p.x, a.pos.z - p.z) < 2.7 && Math.abs(a.pos.y - p.y) < 2.4) {
                this.boardBot(b, 2, sgn * -0.7, lz, 1.02);
                break outer;
              }
            }
          }
        }
      }
      // --- bail-out: safe circle far away, or a strike/mortar warning on our car ---
      if (b.onTrainCarIndex >= 0) {
        tr.frame(b.onTrainCarIndex, f);
        let danger = Math.hypot(f.x - zone.x, f.z - zone.z) > zone.r + 70;
        if (!danger) {
          for (const s of this.strikes) if (s.hitAt > mt && Math.hypot(a.pos.x - s.x, a.pos.z - s.z) < 17) { danger = true; break; }
        }
        if (!danger) {
          for (const m of this.mortars) if (Math.hypot(a.pos.x - m.x, a.pos.z - m.z) < 15) { danger = true; break; }
        }
        if (danger) this.bailBot(b, zone);
        continue;
      }
      // --- staggered danger corridor + anti-stuck watchdog (1 in 4 per frame) ---
      if ((a.id + this.frameIdx) % 4 !== 0) continue;
      if (a.air !== GROUND || a.veh >= 0 || a.downed) continue;
      const nearS = world.railPath.nearestS(a.pos.x, a.pos.z);
      const pt = world.railPath.pts[nearS];
      const latD = Math.hypot(a.pos.x - pt.x, a.pos.z - pt.z);
      if (tr.speed > 5 && latD < 5) {
        const ahead = wrapS(nearS - tr.s, world.railPath.length);
        if (ahead < 55) {
          tr.path.frameAt(nearS, f);
          const rx = Math.cos(f.yaw), rz = -Math.sin(f.yaw);
          const lat = (a.pos.x - pt.x) * rx + (a.pos.z - pt.z) * rz;
          const sgn = lat >= 0 ? 1 : -1;
          b.nudge(rx * sgn, rz * sgn, 1.25); // sprint-clear, perpendicular off the tracks
          b.clearGoal();
          continue;
        }
      }
      const rec = this.botWatch.get(a.id);
      if (!rec) { this.botWatch.set(a.id, { x: a.pos.x, z: a.pos.z, t: mt }); continue; }
      if (mt - rec.t >= 1.2) {
        const disp = Math.hypot(a.pos.x - rec.x, a.pos.z - rec.z);
        rec.x = a.pos.x; rec.z = a.pos.z; rec.t = mt;
        if (disp < 0.35 && a.speed < 0.4 && latD < 11) {
          // wedged on an embankment / pier / parked car: lateral hop + fresh goal
          const sgn = a.id % 2 ? 1 : -1;
          b.nudge(Math.cos(a.yaw) * sgn, -Math.sin(a.yaw) * sgn, 0.85);
          if (!this.trainSquad.has(a.id)) b.clearGoal();
        }
      }
    }
  }

  /** Snap a squad bot onto a car deck (entry local point) and mark it riding. */
  private boardBot(b: Bot, car: number, lx: number, lz: number, deckY: number) {
    const a = b.actor;
    b.onTrainCarIndex = car;
    b.rideX = lx;
    b.rideZ = lz;
    b.boardY = deckY;
    b.clearGoal();
    this.train.carPoint(car, lx, deckY, lz, a.pos);
    a.air = GROUND;
    this.train.frame(car, this.ridePrev[car]); // carry delta starts from HERE
    this.ridePrevInit = true;
  }

  /** Leap clear of the moving consist (side doorway / rear platform side). */
  private bailBot(b: Bot, zone: { x: number; z: number; r: number }) {
    const a = b.actor;
    const car = b.onTrainCarIndex;
    const side = b.rideX >= 0 ? 1 : -1;
    this.train.frame(car, this.trainFrame);
    this.train.carPoint(car, side * 1.9, b.boardY, b.rideZ, a.pos);
    b.onTrainCarIndex = -1;
    b.clearGoal();
    // touchdown away from the hull, biased toward the safe circle
    const rx = Math.cos(this.trainFrame.yaw), rz = -Math.sin(this.trainFrame.yaw);
    b.drop.set(
      a.pos.x + rx * side * 9 + (zone.x - a.pos.x) * 0.12,
      a.pos.y,
      a.pos.z + rz * side * 9 + (zone.z - a.pos.z) * 0.12,
    );
    a.air = FALL;
    this.squadDone.add(a.id);
  }

  private trainTick(dt: number) {
    const tr = this.train;
    tr.update(dt);
    // onboard bots ride the exact per-tick car delta (same transform as the
    // local player), applied strictly after the sim step, before bot updates
    {
      let anyRide = false;
      for (const b of this.bots.values()) if (b.onTrainCarIndex >= 0) { anyRide = true; break; }
      if (anyRide && this.ridePrevInit) {
        for (const b of this.bots.values()) {
          const car = b.onTrainCarIndex;
          if (car < 0) continue;
          const a = b.actor;
          tr.frame(car, this.trainFrame);
          const prev = this.ridePrev[car];
          const dyaw = wrapAngle(this.trainFrame.yaw - prev.yaw);
          const rx = a.pos.x - prev.x, rz = a.pos.z - prev.z;
          const ca = Math.cos(dyaw), sa = Math.sin(dyaw);
          a.pos.x = this.trainFrame.x + rx * ca + rz * sa;
          a.pos.z = this.trainFrame.z - rx * sa + rz * ca;
          a.pos.y += this.trainFrame.y - prev.y;
          a.yaw = wrapAngle(a.yaw + dyaw);
        }
      }
      // prev frames refresh EVERY tick (5 cheap interpolations) so a bot
      // boarding at any moment carries from a current, never stale, frame
      for (let car = 0; car < 5; car++) {
        tr.frame(car, this.trainFrame);
        const pf = this.ridePrev[car];
        pf.x = this.trainFrame.x; pf.y = this.trainFrame.y; pf.z = this.trainFrame.z;
        pf.yaw = this.trainFrame.yaw; pf.pitch = this.trainFrame.pitch;
      }
      this.ridePrevInit = true;
    }
    const pk = this.d.pickups;
    if (pk && pk.trainCrateId >= 0) {
      const f = tr.frame(1, this.trainFrame);
      fromCarLocal(f, FLATBED_CRATE_LOCAL.x, FLATBED_CRATE_LOCAL.y, FLATBED_CRATE_LOCAL.z, this.trainPt);
      pk.moveCrate(pk.trainCrateId, this.trainPt.x, this.trainPt.y, this.trainPt.z, f.yaw);
    }
    const phase = this.d.zone.phaseIndex;
    if (phase !== this.lastZonePhase) {
      this.lastZonePhase = phase;
      if (pk && pk.trainCrateId >= 0 && pk.crates[pk.trainCrateId]?.open) {
        pk.resetCrate(pk.trainCrateId);
        this.d.emit({ k: "crateReset", id: pk.trainCrateId });
      }
    }
    if (this.over || tr.speed <= 6) return; // bumper only bites at speed
    const f = tr.frame(0, this.trainFrame);
    fromCarLocal(f, 0, 1.1, CAR_LENGTHS[0] / 2, this.trainPt);
    const fx = Math.sin(f.yaw), fz = Math.cos(f.yaw);
    const rx = Math.cos(f.yaw), rz = -Math.sin(f.yaw);
    const loc = this.trainLoc;
    for (const a of this.d.actors) {
      if (!a.alive || a.veh >= 0 || a.air === PLANE) continue;
      // riders aboard the consist are never "in front of the loco"
      trainCarLocal(tr, 0, a.pos.x, a.pos.y, a.pos.z, loc);
      if (Math.abs(loc.x) < 1.7 && Math.abs(loc.z) < CAR_LENGTHS[0] / 2 + 0.4 && loc.y > -0.6 && loc.y < 4.4) continue;
      const relX = a.pos.x - this.trainPt.x, relZ = a.pos.z - this.trainPt.z;
      const along = relX * fx + relZ * fz;
      const lat = relX * rx + relZ * rz;
      if (along < -0.4 || along > 3.4 || Math.abs(lat) > 1.7) continue;
      if (Math.abs(a.pos.y - this.trainPt.y) > 3.2) continue;
      const cd = this.trainHitCd.get(a.id) ?? -10;
      if (this.time - cd < 3) continue;
      this.trainHitCd.set(a.id, this.time);
      if (this.time >= this.trainHornCd) {
        this.trainHornCd = this.time + 1.6;
        this.d.emit({ k: "trainHorn", x: f.x, y: f.y + 2.5, z: f.z });
      }
      this.damage(a, a.bot ? 85 : 75, null, false, "Train");
      const side = lat >= 0 ? 1 : -1;
      // knock cleanly SIDEWAYS off the tracks (slight forward bias), never
      // shoved along into the consist or trapped inside the engine mesh
      let pushX = fx * 0.35 + rx * side;
      let pushZ = fz * 0.35 + rz * side;
      const pinv = 1 / Math.max(0.5, Math.hypot(pushX, pushZ));
      pushX *= pinv; pushZ *= pinv;
      if (a.bot) {
        a.pos.x += pushX * 2.4;
        a.pos.z += pushZ * 2.4;
        a.pos.y += 0.4;
      } else {
        this.d.emit({ k: "trainHit", id: a.id, dx: pushX, dz: pushZ });
      }
    }
    // vehicles standing on the tracks in front of the loco: heavy hull
    // damage (140) and a sideways launch clear of the consist
    for (let i = 0; i < this.d.vehicles.length; i++) {
      const v = this.d.vehicles[i];
      if (v.exploded) continue;
      trainCarLocal(tr, 0, v.pos.x, v.pos.y, v.pos.z, loc);
      if (Math.abs(loc.x) > 1.6 || loc.z < CAR_LENGTHS[0] / 2 - 0.3 || loc.z > CAR_LENGTHS[0] / 2 + 3.4) continue;
      if (loc.y < -1.4 || loc.y > 2.8) continue;
      const cd = this.trainHitCd.get(-1 - i) ?? -10;
      if (this.time - cd < 3) continue;
      this.trainHitCd.set(-1 - i, this.time);
      if (this.time >= this.trainHornCd) {
        this.trainHornCd = this.time + 1.6;
        this.d.emit({ k: "trainHorn", x: f.x, y: f.y + 2.5, z: f.z });
      }
      const side = loc.x >= 0 ? 1 : -1;
      const px2 = (fx * 0.35 + rx * side) * (1 / Math.max(0.5, Math.hypot(fx * 0.35 + rx * side, fz * 0.35 + rz * side)));
      const pz2 = (fz * 0.35 + rz * side) * (1 / Math.max(0.5, Math.hypot(fx * 0.35 + rx * side, fz * 0.35 + rz * side)));
      v.velX = px2 * 12 + v.velX * 0.25;
      v.velZ = pz2 * 12 + v.velZ * 0.25;
      v.damageTire(loc.x >= 0 ? 0 : 1, 999); // front tire blown clean off by the impact
      if (v.applyDamage(150)) this.explodeVehicle(i, null);
    }
  }

  /**
   * Advance the consist (and loco-bumper resolution) STRICTLY FIRST in the
   * frame — before the local player, bots and vehicles update — so riders
   * are carried by the exact per-tick car delta with zero drift or jitter.
   * The engine calls this ahead of local.update; update() then skips
   * re-running the same frame's tick via trainFrameMt.
   */
  advanceTrain(dt: number, mt: number) {
    this.time = mt;
    this.trainTick(dt);
    this.trainFrameMt = mt;
  }

  update(dt: number, mt: number) {
    this.time = mt;
    if (this.trainFrameMt !== mt) this.trainTick(dt);
    // redeploy balloons re-inflate on the host clock
    for (const b of this.d.world.balloons) {
      if (!b.ready && this.time >= b.readyAt) {
        b.ready = true;
        b.hp = BALLOON_HP;
      }
    }
    // ascenders/ziplines/balloon winches are loud: bots within 22 m investigate a fresh attach
    for (const a of this.d.actors) {
      if (a.zipActive && !this.zipHeard.has(a.id)) {
        this.zipHeard.add(a.id);
        for (const b of this.bots.values()) if (b.actor.pos.distanceTo(a.pos) < 22) b.hear(a.pos, 3);
      } else if (!a.zipActive && this.zipHeard.has(a.id)) this.zipHeard.delete(a.id);
    }
    const { world, zone, actors, cfg, pickups, emit } = this.d;
    const ctx: BotContext = {
      time: mt, mt, world, actors, zone: zone.current, zoneNext: zone.next, frame: this.frameIdx,
      plane: planeAt(this.d.setup.path, mt, this.plane), planeYaw: flightYaw(this.d.setup.path),
      canAttack: this.canAttack, shoot: this.botShoot, train: this.train,
      throwNade: this.botThrowNade, bashDoor: this.botBashDoor, callStrike: this.botCallStrike,
      plateSfx: (x, y, z) => this.d.emit({ k: "plateSfx", x, y, z }),
    };
    this.frameIdx++;
    this.pairTimer -= dt;
    if (this.pairTimer <= 0) { this.pairTimer = 0.5; if (!this.over) this.assignPairs(); }
    if (!this.over) this.trainBotSystems(dt, mt);
    for (const bot of this.bots.values()) if (!this.over) bot.update(dt, ctx);
    // moving-train hulls are solid for bots too (walls/ends/nose push-out;
    // doorways and the rear ramp stay open). Remote humans run the same
    // test on their own client inside local.ts.
    if (!this.over) {
      const tw = this.trainPt;
      for (const bot of this.bots.values()) {
        const a = bot.actor;
        if (!a.alive || a.veh >= 0 || (a.air !== GROUND && a.air !== FALL)) continue;
        if (collideTrainWalls(this.train, a.pos.x, a.pos.y, a.pos.z, 0.4, 1.7, tw)) {
          a.pos.x = tw.x;
          a.pos.z = tw.z;
        }
      }
    }
    // host-authoritative touchdown announcements (bots here, humans via the
    // "land" request) so every client dusts + thuds remote infills alike
    for (const bot of this.bots.values()) {
      const a = bot.actor;
      if (a.air !== GROUND) this.landAnnounced.delete(a.id);
      else if (a.alive && a.landedAt < 1e8 && !this.landAnnounced.has(a.id)) {
        this.landAnnounced.add(a.id);
        emit({ k: "infilLand", id: a.id });
      }
    }
    // swept body-vs-glass for bots (host authoritative): sprinting/jumping/
    // falling through a window shatters the pane along the bot's travel dir
    for (const bot of this.bots.values()) {
      const a = bot.actor;
      let pp = this.botGlassPrev.get(a.id);
      if (!pp) {
        pp = a.pos.clone();
        this.botGlassPrev.set(a.id, pp);
        continue;
      }
      if (a.alive && a.veh < 0 && (a.air === GROUND || a.air === FALL)) {
        const hits = world.sweepBodyGlass(pp.x, pp.y, pp.z, a.pos.x, a.pos.y, a.pos.z, 0.45, bodyHeight(a.stanceT));
        if (hits.length) {
          const dx = a.pos.x - pp.x;
          const dy = a.pos.y - pp.y;
          const dz = a.pos.z - pp.z;
          const len = Math.hypot(dx, dy, dz);
          const dir: [number, number, number] = len > 1e-4
            ? [dx / len, dy / len, dz / len]
            : [Math.sin(a.yaw), 0, Math.cos(a.yaw)];
          for (const hit of hits) {
            if (world.hitGlassPane(hit.i, { u: hit.u, v: hit.v, body: true }) === "broken") {
              const pane = world.glass[hit.i];
              emit({ k: "glassBreak", i: hit.i, x: pane.x, y: pane.y, z: pane.z, stage: "broken", u: hit.u, v: hit.v, dir });
              break;
            }
          }
        }
      }
      pp.copy(a.pos);
    }
    // bots open doors they walk up to
    for (const bot of this.bots.values()) {
      const a = bot.actor;
      if (!a.alive || a.air !== GROUND) continue;
      const di = world.nearDoor(a.pos.x, a.pos.z, 2.4);
      if (di >= 0) world.setDoor(di, true);
    }
    this.separate();
    if (this.over) return;
    this.updateVehicles(dt);

    this.updateRespawns(dt);
    this.duelTick(dt);
    this.applyAirstrikes(mt);
    this.applyBotFallDamage();
    this.applyMortars(mt);
    this.applyLoadoutDrops(mt);
    this.expireDrones(mt);
    const landing = mt > this.window[1];
    if (landing && zone.update(dt) === "shrink") {
      emit({ k: "say", title: "GAS CLOSING", sub: "Get inside the white circle", tone: "warn" });
    }
    if (landing && zone.phaseIndex >= 4 && !this.finalCircleSaid) {
      this.finalCircleSaid = true;
      emit({ k: "say", title: "FINAL CIRCLE", sub: "Last buildings — rotate smart", tone: "gold" });
    }
    // molotov burn ticks (0.25s cadence, flat cylinders)
    // Munitions Crates expire quietly after 30 s (shooting one is the dangerous way out)
    for (const [id, c] of this.munCrates) {
      if (this.time >= c.expiresAt) {
        this.munCrates.delete(id);
        this.d.emit({ k: "crateDel", id });
      }
    }
    for (let i = this.fireZones.length - 1; i >= 0; i--) {
      const fz = this.fireZones[i];
      if (mt >= fz.until) {
        this.fireZones.splice(i, 1);
        continue;
      }
      if (mt < fz.next) continue;
      fz.next = mt + 0.25;
      const by = this.d.actors[fz.owner] ?? null;
      for (const a of actors) {
        if (!a.alive || a.air === PLANE) continue;
        if (!inFireCylinder(a.pos.x, a.pos.y, a.pos.z, fz.x, fz.hitY, fz.z)) continue;
        this.damage(a, 11, by, false, "Molotov");
      }
      for (let vi = 0; vi < this.d.vehicles.length; vi++) {
        const v = this.d.vehicles[vi];
        if (v.exploded || !inFireCylinder(v.pos.x, v.pos.y, v.pos.z, fz.x, fz.hitY, fz.z)) continue;
        if (v.applyDamage(16.25)) this.explodeVehicle(vi, by);
      }
    }

    for (let i = this.thermZones.length - 1; i >= 0; i--) {
      const tz = this.thermZones[i];
      if (mt >= tz.until) { this.thermZones.splice(i, 1); continue; }
      if (mt < tz.next) continue;
      tz.next = mt + 0.25;
      const by = this.d.actors[tz.owner] ?? null;
      for (const a of actors) {
        if (!a.alive || a.air === PLANE) continue;
        const d = Math.hypot(a.pos.x - tz.x, a.pos.y + 1 - tz.y, a.pos.z - tz.z);
        if (d > 2.6) continue;
        this.damage(a, 7, by, false, "THERMITE"); // 28 DPS; damage() emits the tick hitmarkers
      }
      for (let vi = 0; vi < this.d.vehicles.length; vi++) {
        const v = this.d.vehicles[vi];
        if (v.exploded) continue;
        if (Math.hypot(v.pos.x - tz.x, v.pos.z - tz.z) > 3) continue;
        if (v.applyDamage(320 / 22)) this.explodeVehicle(vi, by);
      }
    }
    for (let i = this.gasZones.length - 1; i >= 0; i--) {
      const gz = this.gasZones[i];
      if (mt >= gz.until) { this.gasZones.splice(i, 1); continue; }
      for (const a of actors) {
        if (!a.alive || a.air === PLANE || a.gasMask > 0) continue;
        if (Math.hypot(a.pos.x - gz.x, a.pos.z - gz.z) > 6.5 || Math.abs(a.pos.y - gz.y) > 3.5) continue;
        a.gasUntil = Math.max(a.gasUntil, mt + 0.6);
        if (!a.bot && mt - (this.gasEmitAt.get(a.id) ?? -9) > 1) {
          this.gasEmitAt.set(a.id, mt);
          this.d.emit({ k: "debuff", id: a.id, gas: 0.6 });
        }
      }
    }

    for (const a of actors) {
      if (!a.alive || a.air === PLANE) continue;
      if (a.downed) {
        a.lifeState = "downed";
        // no living team-mate left to revive you (and no self-revive) -> eliminated now
        if (!a.hasSelfRevive && !actors.some((o) => o !== a && o.teamId === a.teamId && o.alive && !o.downed)) {
          this.kill(a, null, false, "Eliminated");
          continue;
        }
        // bleed out over 45s, or get revived by a team-mate standing close (5.5s channel)
        a.bleed -= dt;
        a.bleedoutTimer = Math.max(0, a.bleed);
        if (a.bleed <= 0) {
          this.kill(a, null, false, "Bleed out");
          continue;
        }
        a.reviveProg = Math.min(1, Math.max(0, a.revive / 5.5));
        const mate = actors.find((o) => o !== a && o.teamId === a.teamId && o.alive && !o.downed && o.air === GROUND && o.pos.distanceTo(a.pos) < 2.5);
        if (mate) {
          a.revive += dt;
          if (a.revive >= 5.5) {
            a.downed = false;
            a.lifeState = "alive";
            a.hp = 40;
            a.bleed = 0;
            a.bleedoutTimer = 0;
            a.revive = 0;
            this.d.emit({ k: "revived", id: a.id });
          }
        } else if (a.bot && a.hasSelfRevive) {
          // looted self-revive kit: channel it alone, mate or not
          a.revive += dt;
          if (a.revive >= 5.5) {
            a.downed = false;
            a.lifeState = "alive";
            a.hp = 40;
            a.bleed = 0;
            a.bleedoutTimer = 0;
            a.revive = 0;
            a.hasSelfRevive = false;
            this.d.emit({ k: "revived", id: a.id });
          }
        } else a.revive = Math.max(0, a.revive - dt);
        continue;
      }
      if (landing && (a.air === GROUND || a.air === CHUTE) && !zone.contains(a.pos.x, a.pos.z) && !this.inArena(a)) {
        if (a.gasMask > 0) a.gasMask = Math.max(0, a.gasMask - dt); // filter burns down instead of health
        else this.damage(a, cfg.zoneDps * ZONE_DPS_MULT[Math.min(4, Math.max(0, zone.phaseIndex))] * dt, null, false, "Blue Zone", true);
      }
      a.fieldCdT = Math.max(0, a.fieldCdT - dt);
      a.silentT = Math.max(0, a.silentT - dt);
      // HP regenerates after 5s out of combat (armor never does — plate up instead)
      if (!this.inArena(a) && mt - a.lastHurt > 5 && a.hp < 100) a.hp = Math.min(100, a.hp + 12 * dt);
      if (a.bot) {
        // bots crack supply crates they walk up to; humans press F (openCrate req)
        if (a.air === GROUND && a.veh < 0) {
          for (const crate of pickups.crates) {
            if (crate.open) continue;
            if (Math.hypot(crate.x - a.pos.x, crate.z - a.pos.z) > 2.4 || Math.abs(a.pos.y - crate.y) > 2.2) continue;
            this.openSupplyCrate(crate, a);
            break;
          }
        }
        continue;
      }
      if (a.air !== GROUND || a.veh >= 0) continue;
      for (const [id, item] of pickups.items) {
        const p = item.obj.position;
        const magnet = a.speed > 6 ? 1.8 : 1.2; // sprinting magnet-pickup for back-to-back plate-ups
        if (Math.hypot(p.x - a.pos.x, p.z - a.pos.z) > magnet || Math.abs(p.y - a.pos.y) > 1.6) continue;
        if ((item.type === "armor" && a.armor >= MAX_ARMOR) || (item.type === "helmet" && a.helmet) || (item.type === "gasmask" && a.gasMask >= 12)) continue;
        if (item.type === "selfrevive" && a.hasSelfRevive) continue;
        if ((item.type === "strike" || item.type === "mortar" || item.type === "drone" || item.type === "loadout") && a.streak) continue;
        if (item.type === "armor") a.armor = Math.min(MAX_ARMOR, a.armor + PLATE_ARMOR);
        if (item.type === "helmet") a.helmet = true;
        if (item.type === "selfrevive") a.hasSelfRevive = true;
        if (item.type === "strike") {
          a.strikeHeld = true;
          a.streak = "jet";
        } else if (item.type === "mortar") a.streak = "mortar";
        else if (item.type === "drone") a.streak = "drone";
        else if (item.type === "loadout") a.streak = "loadout";
        if (item.type === "gasmask") a.gasMask = 12; // auto-equip, fresh filter
        const loot = item.type;
        if (loot === "fieldup") {
          const kind = FIELD_KINDS[Math.floor(Math.random() * FIELD_KINDS.length)];
          a.fieldKind = kind;
          a.fieldCdT = 0;
          emit({ k: "fieldGrant", id: a.id, kind });
        }
        emit({ k: "lootDel", id });
        emit({ k: "grant", id: a.id, loot, amt: item.amount || undefined });
        break;
      }
      a.wantDrop = Math.max(0, a.wantDrop - dt);
      const drop = pickups.airdrop;
      if (drop?.state === "landed" && a.wantDrop > 0 && Math.hypot(drop.target.x - a.pos.x, drop.target.z - a.pos.z) < 2.6) {
        a.hp = 100;
        a.armor = MAX_ARMOR;
        a.helmet = true;
        emit({ k: "airdropTaken", id: a.id });
      }
    }

    if (!pickups.airdrop && mt > this.airdropAt) {
      const c = zone.current;
      const p = world.randomOpenPoint(c.x, c.z, 4, Math.min(c.r * 0.6, 45)) ?? world.randomOpenPoint(0, 0, 0, 30);
      if (p) emit({ k: "airdrop", x: p.x, z: p.z, a: Math.random() * TAU });
    }

    // stragglers get drawn toward each other so matches always finish
    this.huntTimer -= dt;
    if (this.huntTimer <= 0 && landing) {
      this.huntTimer = 6;
      if (this.aliveCount() <= 4 || mt > this.window[1] + 100) {
        for (const b of this.bots.values()) {
          if (!b.actor.alive) continue;
          let near: Actor | null = null;
          for (const o of actors) {
            if (o !== b.actor && o.alive && (!near || o.pos.distanceToSquared(b.actor.pos) < near.pos.distanceToSquared(b.actor.pos))) near = o;
          }
          if (near) b.hear(near.pos, 14);
        }
      }
    }

    const alive = actors.filter((a) => a.alive);
    const teams = new Set(alive.map((a) => a.team));
    if (this.respawnTimers.size > 0) {
      this.endTimer = 0; // fighters are still inbound — nobody wins yet
    } else if (teams.size <= 1 || !alive.some((a) => !a.bot)) {
      this.endTimer += dt;
      if (this.endTimer > 1.5) {
        this.over = true;
        const team = alive[0]?.team ?? -1;
        const winners = actors.filter((a) => a.team === team && !a.bot).map((a) => a.name);
        emit({ k: "end", team, winner: winners.join(" & ") || alive[0]?.name || "Nobody" });
      }
    }
  }

  private separate() {
    const list = this.d.actors;
    for (const a of list) {
      if (!a.bot || !a.alive || a.air !== GROUND) continue;
      for (const b of list) {
        if (a === b || !b.alive || b.air !== GROUND) continue;
        const dx = b.pos.x - a.pos.x;
        const dz = b.pos.z - a.pos.z;
        const d = Math.hypot(dx, dz);
        if (d < 0.85 && d > 0.001) this.d.world.moveCircle(a.pos, (-dx / d) * (0.85 - d), (-dz / d) * (0.85 - d), 0.4, 1.8);
      }
    }
  }

  private updateVehicles(dt: number) {
    const { vehicles, actors } = this.d;
    // seats are actor claims: rebuild, void duplicate claims, and clear
    // anyone sitting in a hull whose Seat 0 is held by the other team
    const rebuild = () => {
      for (const v of vehicles) v.seats.fill(-1);
      for (const a of actors) {
        if (a.veh < 0) {
          a.seat = -1;
          continue;
        }
        const v = vehicles[a.veh];
        if (!v || a.seat < 0 || a.seat >= v.seats.length || v.exploded || !a.alive) {
          a.veh = -1;
          a.seat = -1;
          continue;
        }
        if (v.seats[a.seat] >= 0 && v.seats[a.seat] !== a.id) {
          a.veh = -1;
          a.seat = -1;
          continue;
        }
        v.seats[a.seat] = a.id;
      }
    };
    rebuild();
    for (const [i, v] of vehicles.entries()) {
      const drv = actors[v.driverId];
      if (!drv) continue;
      for (const a of actors) {
        if (a.veh === i && a.id !== drv.id && a.teamId !== drv.teamId) {
          a.veh = -1;
          a.seat = -1;
        }
      }
    }
    rebuild();

    vehicles.forEach((v, i) => {
      const drv = actors[v.driverId];
      if (drv && drv.alive && drv.veh === i) {
        v.ownerTeam = drv.teamId;
        v.lastDriver = drv.id;
        if (dt > 0) {
          // trail velocity: the coast integration needs it the moment the
          // driver hops out or gets dropped
          const cap = v.spec.maxSpeed * 1.2;
          v.velX = clamp((drv.pos.x - v.prevX) / dt, -cap, cap);
          v.velZ = clamp((drv.pos.z - v.prevZ) / dt, -cap, cap);
        }
        v.pos.copy(drv.pos);
        v.yaw = drv.yaw;
        v.speed = drv.speed;
        v.prevX = v.pos.x;
        v.prevZ = v.pos.z;
        v.sync(dt);
      } else {
        v.step(dt, 0, 0, false); // driverless hull coasts to a stop
        v.prevX = v.pos.x;
        v.prevZ = v.pos.z;
        v.sync(dt);
      }
      v.drainFuel(dt);
      // thermite hook (see vehicles.ts): burning zones set heatDps on the hull (190 DPS)
      if (!v.exploded && v.heatDps > 0 && v.applyDamage(v.heatDps * dt)) {
        this.explodeVehicle(i, null);
      }
      if (!v.exploded && v.hp > 0 && v.hpFrac <= DISABLED_FRAC) {
        v.burnT += dt;
        if (v.burnT >= BURN_TIME) this.explodeVehicle(i, null);
      }
      this.roadkill(v);
    });
  }

  /** Hull cooked off: occupants eat the fireball, neighbours are hurt and
   *  shoved, seats clear, and every client plays the explosion. */
  private explodeVehicle(i: number, by: Actor | null) {
    const v = this.d.vehicles[i];
    if (!v || v.exploded) return;
    v.explodeVisual();
    const cx = v.pos.x;
    const cz = v.pos.z;
    for (const a of this.d.actors) {
      if (!a.alive) continue;
      const occupant = a.veh === i;
      const d = Math.hypot(a.pos.x - cx, a.pos.z - cz);
      if (occupant) {
        this.damage(a, 260, by, false, "Vehicle fire", true);
      } else if (d < 6.5 && a.air !== PLANE) {
        this.damage(a, 20 + 100 * (1 - d / 6.5), by, false, "Vehicle fire");
        if (!a.bot) {
          const inv = 1 / Math.max(d, 0.5);
          const push = 3 + 6 * (1 - d / 6.5);
          this.d.emit({ k: "knock", id: a.id, x: (a.pos.x - cx) * inv * push, y: 3.2, z: (a.pos.z - cz) * inv * push });
        }
      }
      if (occupant) {
        a.veh = -1;
        a.seat = -1;
      }
    }
    v.seats.fill(-1);
    this.d.emit({ k: "vehBoom", v: i, x: cx, y: v.pos.y + 1, z: cz, by: by?.id });
    for (const b of this.bots.values()) b.hear(v.pos, 30);
  }

  /** Positional shove for bots; a velocity impulse over the wire for humans. */
  private shove(o: Actor, dxn: number, dzn: number, power: number, up: number) {
    if (o.bot) {
      this.d.world.moveCircle(o.pos, dxn * power * 0.16, dzn * power * 0.16, 0.45, 1.8);
    } else {
      this.d.emit({ k: "knock", id: o.id, x: dxn * power, y: up, z: dzn * power });
    }
  }

  /** Tiered vehicle-vs-infantry contact: nudge, maul, or lethal. */
  private roadkill(v: Vehicle) {
    if (v.exploded || v.speed < 2.2) return;
    const rad = v.spec.radius + 0.55;
    const sp = v.speed;
    const drv = this.d.actors[v.driverId] ?? this.d.actors[v.lastDriver] ?? null;
    const vlen = Math.hypot(v.velX, v.velZ) || 1;
    const dxn = v.velX / vlen;
    const dzn = v.velZ / vlen;
    for (const o of this.d.actors) {
      if (!o.alive || o.air !== GROUND) continue;
      if (o.veh >= 0 && this.d.vehicles[o.veh] === v) continue; // its own crew is never run down
      if (v.ownerTeam >= 0 && o.teamId === v.ownerTeam) continue; // friendlies are never run down
      const d = Math.hypot(o.pos.x - v.pos.x, o.pos.z - v.pos.z);
      if (d > rad) continue;
      if (this.time - (this.runOver.get(o.id) ?? -9) < 0.6) continue;
      this.runOver.set(o.id, this.time);
      if (sp < 5) {
        this.shove(o, dxn, dzn, 1.4, 0); // nudge
      } else if (sp < 11) {
        this.damage(o, 16 + (sp - 5) * 6, drv, false, "Roadkill");
        this.shove(o, dxn, dzn, 4.5 + sp * 0.45, 2.6);
      } else {
        this.damage(o, 999, drv, false, "Roadkill");
        this.shove(o, dxn, dzn, 9, 3.4);
      }
    }
  }

  snapshot(mt: number): Snapshot {
    const z = this.d.zone;
    return {
      mt,
      a: this.d.actors.map((a) => a.pack(mt)),
      z: [z.current.x, z.current.z, z.current.r, z.next.x, z.next.z, z.next.r, z.shrinking ? 1 : 0, z.finished ? 1 : 0, Math.max(0, z.timer)],
      v: this.d.vehicles.map((v) => [
        v.pos.x, v.pos.z, v.yaw, v.driverId, v.speed, Math.round(v.pos.y * 100) / 100, Math.round(v.hp), Math.round(v.fuel),
        Math.round(v.tireHp[0]), Math.round(v.tireHp[1]), Math.round(v.tireHp[2]), Math.round(v.tireHp[3]),
        (v.flat[0] ? 1 : 0) | (v.flat[1] ? 2 : 0) | (v.flat[2] ? 4 : 0) | (v.flat[3] ? 8 : 0),
      ]),
      d: this.d.world.doors.map((d) => this.d.world.doorFlag(d)),
      ts: [this.train.s, Math.round(this.train.speed * 100) / 100, this.train.brake ? 1 : 0],
    };
  }
}

/** Flat-cylinder fire test: floors below the burn (hitY-0.2) and air above it (hitY+1.85) are safe. */
export function inFireCylinder(x: number, y: number, z: number, cx: number, hitY: number, cz: number): boolean {
  const dx = x - cx;
  const dz = z - cz;
  return dx * dx + dz * dz <= 3.4 * 3.4 && y >= hitY - 0.2 && y <= hitY + 1.85;
}

/**
 * Flashbang whiteout seconds for one combatant: line-of-sight gated, facing
 * factor 0.35 (looking away) .. 1.0 (staring at it), distance falloff to 28m.
 * Duration maps the factor onto 2.4–3.0s.
 */
export function flashDuration(ex: number, ey: number, ez: number, yaw: number, fx: number, fy: number, fz: number, losClear: boolean): number {
  if (!losClear) return 0;
  const dx = fx - ex;
  const dy = fy - ey;
  const dz = fz - ez;
  const dist = Math.hypot(dx, dy, dz);
  if (dist > 28) return 0;
  const falloff = clamp(1 - Math.max(0, dist - 6) / 22, 0, 1);
  if (falloff <= 0) return 0;
  const inv = dist > 0.001 ? 1 / dist : 0;
  const dot = dx * inv * Math.sin(yaw) + dz * inv * Math.cos(yaw);
  const f = 0.35 + 0.65 * Math.max(0, dot);
  return (2.4 + 0.6 * f) * falloff;
}
