import * as THREE from "three";
import { MAX_ARMOR, PLATE_ARMOR, WEAPONS, damageAt, type EnemyKind, type LevelConfig, type WeaponId } from "./config";
import type { BotDifficulty, Nade } from "./types";
import { Actor, CHUTE, FALL, GROUND, PLANE, bodyHeight, descend, eyeHeight } from "./actor";
import { clamp, pick, rand, randInt, wrapAngle } from "./utils";
import { WATER_Y, type World } from "./world";
import { CAR_COVER, CAR_DECKS, clampToDeck, fromCarLocal, trainCarLocal, trainSupport, type TrainSim, type TrainSupport } from "./train";

export interface BotContext {
  time: number;
  mt: number;
  world: World;
  actors: Actor[];
  zone: { x: number; z: number; r: number };
  zoneNext: { x: number; z: number; r: number } | null;
  frame: number;
  plane: THREE.Vector3;
  planeYaw: number;
  canAttack: (bot: Bot, target: Actor) => boolean;
  shoot: (bot: Bot, target: Actor, hit: boolean, damage: number, head?: boolean) => void;
  /** host-side throwable throw (lobbed with a ballistic arc; synced to all clients) */
  throwNade: (bot: Bot, kind: Nade, p: [number, number, number], v: [number, number, number]) => void;
  /** sprint-bash a closed door at a world point (true when a door actually burst) */
  bashDoor: (x: number, z: number) => boolean;
  /** audible armor-plate insertion at a world point (spatial, ~40 m) */
  plateSfx: (x: number, y: number, z: number) => void;
  /** veteran rooftop-camper punishment: cluster mortar on the bot's target */
  callStrike: (bot: Bot) => void;
  /** moving-consist sim (onboard riding, ground support); null in menus/tests */
  train: TrainSim | null;
}

/** Resolved bot intelligence for a difficulty tier (see skillFor). */
export interface BotSkill {
  reaction: number;       // seconds before a newly-seen target may be shot
  accuracyMult: number;   // multiplies the level accuracy curve
  headshotPct: number;    // 0..1 chance a landed hit is a headshot
  turnRate: number;       // rad/s yaw tracking cap (slide past point-blank to break aim)
  leadFactor: number;     // 0..1 velocity-lead skill vs moving targets
  coverUse: number;       // 0..1 eagerness to seek/peek real cover
  aggression: number;     // 0..1 finish-push / utility eagerness when cracked
  utility: boolean;       // throws frags/flashes/smoke at all
  thirdParty: boolean;    // rotates into nearby fights toward the wounded
  rooftopStrike: boolean; // veteran-only mortar punishment for campers
  lkpDecay: number;       // seenFor decay per second while the target is hidden
}

/** Difficulty table: the Lobby Bot Skill Selector. Level cfg still scales reaction. */
export function skillFor(diff: BotDifficulty, cfg: LevelConfig): BotSkill {
  const reactionScale = clamp(cfg.reaction / 0.5, 0.8, 1.5);
  switch (diff) {
    case "casual":
      return { reaction: 0.42 * reactionScale, accuracyMult: 0.72, headshotPct: 0.12, turnRate: 2.4, leadFactor: 0.15, coverUse: 0.35, aggression: 0.3, utility: false, thirdParty: false, rooftopStrike: false, lkpDecay: 0.9 };
    case "veteran":
      return { reaction: 0.155 * reactionScale, accuracyMult: 1.3, headshotPct: 0.32, turnRate: 4.6, leadFactor: 0.85, coverUse: 1, aggression: 1, utility: true, thirdParty: true, rooftopStrike: true, lkpDecay: 0.35 };
    default:
      return { reaction: 0.25 * reactionScale, accuracyMult: 1, headshotPct: 0.22, turnRate: 3.4, leadFactor: 0.5, coverUse: 0.75, aggression: 0.7, utility: true, thirdParty: true, rooftopStrike: false, lkpDecay: 0.6 };
  }
}

export type BotArchetype = "breacher" | "assault" | "overwatch";

export const BOT_WEAPON: Record<EnemyKind, WeaponId> = { grunt: "rifle", rusher: "shotgun", sniper: "sniper", heavy: "rifle" };

/** Role-appropriate bot arsenals: pointmen rush with SMGs/pump, riflemen run ARs,
 *  marksmen carry sniper/DMR glass, heavies handle the belt-fed LMG. */
const BOT_WEAPON_POOLS: Record<EnemyKind, WeaponId[]> = {
  grunt: ["rifle", "ak762", "st77", "mcx13", "rifle", "ak762"],
  rusher: ["vx45", "pp41", "m870", "smg", "vx45", "pp41"],
  sniper: ["sniper", "mk14", "hdr50", "mk14"],
  heavy: ["pk249", "pk249", "ak762", "rifle"],
};

export function pickBotWeapon(kind: EnemyKind): WeaponId {
  const pool = BOT_WEAPON_POOLS[kind];
  return pool[Math.floor(Math.random() * pool.length)];
}
const RANGE: Record<EnemyKind, [number, number]> = { grunt: [12, 26], rusher: [3.5, 7], sniper: [28, 60], heavy: [9, 18] };
const SPEED: Record<EnemyKind, number> = { grunt: 1, rusher: 1.4, sniper: 0.85, heavy: 0.72 };
export const BOT_HEALTH: Record<EnemyKind, number> = { grunt: 1, rusher: 0.85, sniper: 0.85, heavy: 2.1 };

/** AI brain: faction-neutral — fights the nearest visible/audible combatant on another teamId. */
export class Bot {
  readonly actor: Actor;
  readonly kind: EnemyKind;
  readonly cfg: LevelConfig;
  readonly drop: THREE.Vector3;
  readonly jumpAt: number;
  target: Actor | null = null;
  private seeing = false;
  private partial = false;
  private seenFor = 0;
  private state: "patrol" | "combat" | "search" = "patrol";
  private losTimer = rand(0, 0.3);
  private readonly lastSeen = new THREE.Vector3();
  private searchTime = 0;
  private rescueMate = false;
  private waypoint: THREE.Vector3 | null = null;
  private waitTime = rand(0, 2);
  private cooldown = rand(0.3, 1);
  private burst = 0;
  private strafe = 1;
  private strafeTime = 0;
  private duckT = 0;
  /** spare plates the bot can insert mid-fight (carries 3-5, +1 per kill) */
  plates = 3;
  /** resolved intelligence (match assigns from the lobby difficulty) */
  skill: BotSkill;
  /** combat role from the spawned loadout: rusher=sprinter breacher, sniper=overwatch, else assault */
  readonly archetype: BotArchetype;
  /** secondary weapon swapped in at close range (overwatch/assault SMGs) */
  secondary: WeaponId | null = null;
  private primaryWep: WeaponId;
  private swapBackT = 0;
  /** last-known-position memory: exact spot + velocity when the target broke LoS (8 s) */
  private lkpPos = new THREE.Vector3();
  private lkpVelX = 0;
  private lkpVelZ = 0;
  private lkpAt = -99;
  private lkpTarget: Actor | null = null;
  private exposureTarget: Actor | null = null;
  private exposureT = 0;
  /** cover hold: a sampled point that breaks LoS to coverFor, plus the peek cycle */
  private readonly coverPoint = new THREE.Vector3();
  private coverFor: Actor | null = null;
  private coverRetryAt = 0;
  private peekOut = true;
  private peekTimer = 1;
  private decisionAt = 0;
  private decisionCount = 0;
  private now = 0;
  /** magazine + reload state (duck behind cover to reload) */
  private magLeft: number;
  private reloadT = 0;
  private reloadDur = 1;
  /** overwatch: shots fired from the current angle before repositioning */
  private shotsFromAngle = 0;
  private repositionAfter = 2;
  private repositionT = 0;
  private readonly repositionPt = new THREE.Vector3();
  /** carried utility (frag/flash/smoke), spent on throws */
  private nades = { frag: 1, flash: 1, smoke: 1 };
  private nadeCdUntil = 0;
  /** cracked-target finish push */
  private pushTarget: Actor | null = null;
  private pushUntil = 0;
  /** match-assigned pair role: one suppresses the LKP, the partner flanks */
  pairRole: "none" | "suppress" | "flank" = "none";
  pairTarget: Actor | null = null;
  flankSide = 1;
  /** survival retreat: sprint to cover, then plate up crouched */
  private retreating = false;
  private retreatPhase: "move" | "plate" = "move";
  private retreatAt = 0;
  private slideCd = 1;
  private bashCdUntil = 0;
  private readonly _covEye = new THREE.Vector3();
  private readonly _covPt = new THREE.Vector3();
  private readonly _covProbe = new THREE.Vector3();
  private plateT = 0;
  private slidePoseT = 0;
  private avoidTime = 0;
  private avoidDir = 1;
  private stuck = 0;
  private route: { x: number; y: number; z: number }[] = [];
  private routeKey = "";
  private readonly routeTarget = new THREE.Vector3();
  private readonly eye = new THREE.Vector3();
  private readonly aim = new THREE.Vector3();
  /** onboard train state (match-owned boarding/carry/bail; -1 = on foot) */
  onTrainCarIndex = -1;
  rideX = 0;
  rideZ = 0;
  boardY = 1.02;
  /** match-assigned objective (station platform rendezvous for the train squad) */
  forcedGoal: THREE.Vector3 | null = null;
  /** urgent perpendicular evasion (loco corridor / anti-stuck watchdog) */
  evadeT = 0;
  evadeX = 0;
  evadeZ = 0;
  private peekT = 0;
  private ridePatrolX = 0;
  private ridePatrolZ = 0;
  private readonly rideFrame = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
  private readonly rideSup: TrainSupport = { top: 0, car: -1, ceiling: Infinity };
  private readonly rideLoc = { x: 0, y: 0, z: 0 };
  private readonly rideBack = { x: 0, y: 0, z: 0 };
  private readonly ridePt = { x: 0, y: 0, z: 0 };

  /** Sprint-clear in a world direction for a few seconds (corridor evasion / unstick). */
  nudge(x: number, z: number, dur: number) {
    const d = Math.hypot(x, z) || 1;
    this.evadeX = x / d;
    this.evadeZ = z / d;
    this.evadeT = Math.max(this.evadeT, dur);
  }

  /** Drop any current navigation goal (watchdog/board/bail transitions). */
  clearGoal() {
    this.waypoint = null;
    this.forcedGoal = null;
  }

  addPlate() {
    this.plates = Math.min(6, this.plates + 1);
  }

  /**
   * Steer point toward (tx, ty, tz): when the target sits on another floor,
   * walk the bot through the stairwell graph instead of into the wall below it.
   */
  private aimPoint(world: World, tx: number, ty: number, tz: number) {
    const a = this.actor;
    const key = `${Math.round(tx / 10)},${Math.round(tz / 10)},${Math.round(ty / 2)}`;
    if (key !== this.routeKey) {
      this.routeKey = key;
      this.routeTarget.set(tx, ty, tz);
      this.route = world.routeViaStairs(a.pos, this.routeTarget) ?? [];
    }
    while (this.route.length) {
      const n = this.route[0];
      if (Math.hypot(n.x - a.pos.x, n.z - a.pos.z) < 1.35 && Math.abs(n.y - a.pos.y) < 1.1) this.route.shift();
      else break;
    }
    return this.route[0] ?? this.routeTarget.set(tx, ty, tz);
  }

  constructor(actor: Actor, cfg: LevelConfig, drop: THREE.Vector3, jumpAt: number) {
    this.actor = actor;
    this.kind = actor.kind as EnemyKind;
    this.cfg = cfg;
    this.drop = drop;
    this.jumpAt = jumpAt;
    this.skill = skillFor("tactical", cfg);
    this.archetype = this.kind === "rusher" ? "breacher" : this.kind === "sniper" ? "overwatch" : "assault";
    this.primaryWep = actor.weapon;
    if (this.archetype !== "breacher") this.secondary = pick(["vx45", "smg", "pp41"] as WeaponId[]);
    this.magLeft = WEAPONS[actor.weapon].mag;
    if (this.archetype === "breacher") this.nades = { frag: 1, flash: 2, smoke: 1 };
    else if (this.archetype === "assault") this.nades = { frag: 2, flash: 1, smoke: 1 };
    else this.nades = { frag: 1, flash: 0, smoke: 1 };
    this.plates = randInt(3, 5);
    actor.yaw = rand(-Math.PI, Math.PI);
  }

  /** The actor this bot is currently hunting (visible, or fresh LKP memory). */
  memoryTarget(): Actor | null {
    if (this.seeing && this.target) return this.target;
    if (this.lkpTarget && this.now - this.lkpAt < 8 && this.lkpTarget.alive) return this.lkpTarget;
    return this.target;
  }

  /** The match tells us a human victim just cracked (armor broke / <50% HP):
   *  breachers and assaults within 32 m finish the fight instead of trading. */
  onVictimCracked(victim: Actor) {
    if (victim.bot || this.archetype === "overwatch") return;
    const a = this.actor;
    if (!a.alive || a.downed || a.air !== GROUND) return;
    if (a.pos.distanceTo(victim.pos) > 32) return;
    if (Math.random() > this.skill.aggression) return;
    this.pushTarget = victim;
    this.pushUntil = this.now + 6;
    this.retreating = false;
    this.plateT = 0;
  }

  /** Investigate a noise. */
  hear(source: THREE.Vector3, spread = 4) {
    if (!this.actor.alive || this.actor.downed || this.seeing || this.actor.air !== GROUND) return;
    this.state = "search";
    this.searchTime = 0;
    this.lastSeen.set(source.x + rand(-spread, spread), source.y, source.z + rand(-spread, spread));
  }

  hurt(by: Actor) {
    this.hear(by.pos, 1);
    this.seenFor = Math.max(this.seenFor, this.skill.reaction * 0.5);
    this.strafeTime = 0;
    if (!this.seeing) this.target = by;
    this.lkpTarget = by;
    this.lkpAt = this.now;
    this.lkpPos.copy(by.pos);
  }

  update(dt: number, ctx: BotContext) {
    const a = this.actor;
    this.now = ctx.time;
    if (!a.alive) return;
    if (a.air === PLANE) {
      a.pos.copy(ctx.plane);
      if (ctx.mt >= this.jumpAt) {
        a.air = FALL;
        a.skyFall = true; // plane-exit fall: auto-chute applies (roof falls don't)
        // step out of the rear ramp mouth (plane-local z ≈ -11) with a little spread
        const lx = rand(-1.4, 1.4);
        const lz = -11 + rand(-1, 1);
        a.pos.x += lx * Math.cos(ctx.planeYaw) + lz * Math.sin(ctx.planeYaw);
        a.pos.z += -lx * Math.sin(ctx.planeYaw) + lz * Math.cos(ctx.planeYaw);
      }
      return;
    }
    if (a.downed) {
      // Last Stand crawl: prone, unarmed, slow-drag toward the nearest living team-mate
      a.stance = 2;
      a.aiming = false;
      a.reload = -1;
      a.posePlating = false;
      a.poseSlide = false;
      let moved = 0;
      const mate = ctx.actors
        .filter((o) => o !== a && o.teamId === a.teamId && o.alive && !o.downed && o.air === GROUND)
        .sort((p, q) => p.pos.distanceToSquared(a.pos) - q.pos.distanceToSquared(a.pos))[0];
      if (mate) {
        const dx = mate.pos.x - a.pos.x;
        const dz = mate.pos.z - a.pos.z;
        const d = Math.hypot(dx, dz);
        if (d > 1.8) {
          const px = a.pos.x; const pz = a.pos.z;
          ctx.world.moveCircle(a.pos, (dx / d) * 1.2 * dt, (dz / d) * 1.2 * dt, 0.45, 0.7);
          moved = Math.hypot(a.pos.x - px, a.pos.z - pz);
          a.yaw = Math.atan2(dx, dz);
          a.mx = 0; a.mz = 1;
        }
      }
      a.speed = dt > 0 ? moved / dt : 0;
      a.pos.y = Math.max(ctx.world.supportHeight(a.pos.x, a.pos.z, a.pos.y), WATER_Y - 1.15);
      if (ctx.train && trainSupport(ctx.train, a.pos.x, a.pos.y + 1, a.pos.z, this.rideSup) && this.rideSup.top > a.pos.y) a.pos.y = this.rideSup.top;
      return;
    }
    if (a.air === FALL || a.air === CHUTE) {
      const dx = this.drop.x - a.pos.x;
      const dz = this.drop.z - a.pos.z;
      const d = Math.hypot(dx, dz);
      const k = d > 3 ? 1 / d : 0;
      a.yaw = Math.atan2(dx, dz);
      if (descend(a, ctx.world, dt, dx * k, dz * k, 0, false, { autoHeight: a.skyFall ? 35 : 0 })) a.landedAt = ctx.time;
      return;
    }
    this.perceive(dt, ctx);
    this.think(dt, ctx);
  }

  private canSee(t: Actor, ctx: BotContext) {
    const a = this.actor;
    if (ctx.time < a.blindedUntil) return null; // flashbanged: functionally blind
    if (ctx.time < a.stunUntil) return null; // stunned: no target lock, coins stagger/shield-face
    const dx = t.pos.x - a.pos.x;
    const dz = t.pos.z - a.pos.z;
    const dist = Math.hypot(dx, dz);
    const hidden = t.stance === 2 ? (t.speed < 0.3 ? 0.4 : 0.6) : t.stance === 1 ? 0.74 : 1;
    let range = this.cfg.viewRange * hidden * (this.kind === "sniper" ? 1.45 : 1);
    if (this.state === "combat") range *= 1.2;
    if (dist >= range) return null;
    const facing = Math.abs(wrapAngle(Math.atan2(dx, dz) - a.yaw));
    if (this.state === "patrol" && facing >= 1.3 && dist >= 8) return null;
    this.eye.set(a.pos.x, a.pos.y + eyeHeight(a.stanceT), a.pos.z);
    // smoke spheres genuinely block AI vision — bots never shoot through clouds
    if (segmentBlockedBySmoke(this.eye.x, this.eye.y, this.eye.z, t.point(1, this.aim).x, this.aim.y, this.aim.z, ctx.world.smokes)) return null;
    if (ctx.world.lineOfSight(this.eye, this.aim)) return { partial: false, dist };
    if (ctx.world.lineOfSight(this.eye, t.point(0, this.aim))) return { partial: true, dist };
    return null;
  }

  private valid(t: Actor | null, ctx: BotContext): t is Actor {
    // fresh arrivals get a few seconds to find their feet
    return !!t && t.alive && t.air === GROUND && t.teamId !== this.actor.teamId && ctx.time - t.landedAt > (t.bot ? 1 : 4);
  }

  private perceive(dt: number, ctx: BotContext) {
    this.losTimer -= dt;
    if (this.losTimer <= 0) {
      const a = this.actor;
      // distance-tiered AI budget: near combatants refresh at 15Hz, mid at 5Hz, far at 1Hz
      let nearestD = Infinity;
      for (const t of ctx.actors) {
        if (t === a || !this.valid(t, ctx)) continue;
        const d = t.pos.distanceTo(a.pos);
        if (d < nearestD) nearestD = d;
      }
      this.losTimer = nearestD < 60 ? 1 / 15 : nearestD < 120 ? 0.2 : 1;
      const near = ctx.actors
        .filter((t) => t !== a && this.valid(t, ctx))
        .map((t) => {
          let d = t.pos.distanceToSquared(a.pos) * (t === this.target ? 0.5 : 1);
          // third-party: rotate toward whoever is already bleeding in the earshot fight
          if (this.skill.thirdParty && ctx.time - t.lastHurt < 6 && t.hp / (t.bot ? 100 * BOT_HEALTH[t.kind as EnemyKind] : 100) < 0.6) d *= 0.55;
          return { t, d };
        })
        .sort((p, q) => p.d - q.d)
        .slice(0, 3);
      this.seeing = false;
      for (const { t } of near) {
        const seen = this.canSee(t, ctx);
        if (!seen) continue;
        if (t !== this.target) this.seenFor = 0;
        this.target = t;
        this.seeing = true;
        this.partial = seen.partial;
        break;
      }
    }
    // no visible foe: a downed team-mate nearby becomes the search goal (rescue)
    if (!this.seeing && this.state !== "combat") {
      const a = this.actor;
      const dm = ctx.actors
        .filter((o) => o !== a && o.teamId === a.teamId && o.alive && o.downed)
        .sort((p, q) => p.pos.distanceToSquared(a.pos) - q.pos.distanceToSquared(a.pos))[0];
      if (dm && dm.pos.distanceTo(a.pos) < 40) {
        this.state = "search";
        this.searchTime = 0;
        this.rescueMate = true;
        this.lastSeen.copy(dm.pos);
      }
    }
    if (this.seeing && this.valid(this.target, ctx)) {
      this.seenFor += dt;
      this.lastSeen.copy(this.target.pos);
      this.state = "combat";
      // LKP memory: position + smoothed velocity so search/suppression predict the break
      const tp = this.target;
      const vx = (-Math.cos(tp.yaw) * tp.mx + Math.sin(tp.yaw) * tp.mz) * tp.speed;
      const vz = (Math.sin(tp.yaw) * tp.mx + Math.cos(tp.yaw) * tp.mz) * tp.speed;
      this.lkpVelX += (vx - this.lkpVelX) * 0.4;
      this.lkpVelZ += (vz - this.lkpVelZ) * 0.4;
      this.lkpPos.copy(tp.pos);
      this.lkpAt = ctx.time;
      this.lkpTarget = tp;
      // rooftop-camper exposure clock (veteran punishment)
      if (this.exposureTarget === tp && tp.speed < 0.5) this.exposureT += dt;
      else { this.exposureTarget = tp; this.exposureT = 0; }
    } else {
      this.seeing = false;
      this.seenFor = Math.max(0, this.seenFor - dt * this.skill.lkpDecay);
      if (this.state === "combat") {
        // hold a fight posture while memory is fresh: cover-holders and
        // suppressors keep pre-aiming the corner instead of wandering off
        const holding = this.lkpTarget && ctx.time - this.lkpAt < 8 &&
          (this.coverFor === this.lkpTarget || this.pairRole === "suppress");
        if (!holding) {
          this.state = "search";
          this.searchTime = 0;
        }
      }
    }
  }


  /** 300 ms tactical decision tick (also staggered by bot id in the caller cadence):
   *  retreat-to-plate triggers, cover sampling, utility throws, weapon swaps,
   *  finish-push validity and the veteran rooftop-camper strike. */
  private decisionTick(ctx: BotContext) {
    const a = this.actor;
    const skill = this.skill;
    if (ctx.time < this.decisionAt) return;
    this.decisionAt = ctx.time + 0.3;
    this.decisionCount++;
    const t = this.target;
    const mem = this.memoryTarget();
    // secondary swap: overwatch/assault trade to the SMG when rushed inside 18 m
    if (this.secondary && a.air === GROUND && !a.downed && mem) {
      const d = a.pos.distanceTo(mem.pos);
      if (d < 18 && a.weapon !== this.secondary) { this.swapWeapon(this.secondary); this.swapBackT = 0; }
      else if (d > 30 && a.weapon === this.secondary) {
        this.swapBackT += 0.3;
        if (this.swapBackT > 2) this.swapWeapon(this.primaryWep);
      } else this.swapBackT = 0;
    }
    // survival instinct: cracked armor (or <55% HP) soon after being hurt -> retreat & plate
    const hurtRecently = ctx.time - a.lastHurt < 4;
    const hpFrac = a.hp / (100 * BOT_HEALTH[this.kind]);
    if (!this.retreating && this.plateT <= 0 && this.plates > 0 && a.air === GROUND && !a.downed && hurtRecently &&
      (a.armor <= 0 || (hpFrac < 0.55 && a.armor <= PLATE_ARMOR))) {
      this.startRetreat(ctx);
    }
    // finish-push validity: stop when the victim recovered, died, or outran us
    if (this.pushTarget) {
      const pt = this.pushTarget;
      const pFrac = pt.hp / (pt.bot ? 100 * BOT_HEALTH[pt.kind as EnemyKind] : 100);
      if (!pt.alive || ctx.time > this.pushUntil || a.pos.distanceTo(pt.pos) > 44 || (pt.armor > 0 && pFrac > 0.5)) this.pushTarget = null;
    }
    // cover sampling: engage/reload/urgent-after-being-shot, eager by difficulty
    const engaged = (this.state === "combat" && mem) || this.reloadT > 0;
    if (engaged && mem && ctx.time >= this.coverRetryAt) {
      const needCover = this.coverFor !== mem;
      const urgent = ctx.time - a.lastHurt < 0.6;
      if ((needCover || urgent) && Math.random() < skill.coverUse) {
        if (this.sampleCover(ctx, mem, urgent)) { this.peekOut = true; this.peekTimer = rand(0.9, 1.8); }
        this.coverRetryAt = ctx.time + (urgent ? 0.9 : 1.6);
      }
    }
    if (this.coverFor && (!this.coverFor.alive || ctx.time - this.lkpAt > 16)) this.coverFor = null;
    // tactical utility: breacher flash before the push, assault frag flush on a camper
    if (skill.utility && ctx.time >= this.nadeCdUntil && a.air === GROUND && !a.downed && this.plateT <= 0 && !this.retreating) {
      const dMem = mem ? a.pos.distanceTo(mem.pos) : 999;
      if (this.archetype === "breacher" && mem && this.nades.flash > 0 && dMem > 5 && dMem < 26 && this.seeing && this.partial) {
        this.lobAt(ctx, mem.pos, "flash");
        this.nades.flash--;
        this.nadeCdUntil = ctx.time + 7;
      } else if (this.archetype === "assault" && this.lkpTarget && !this.seeing && this.nades.frag > 0 &&
        ctx.time - this.lkpAt > 2.5 && ctx.time - this.lkpAt < 7 && dMem < 26) {
        this._covPt.set(this.lkpPos.x + this.lkpVelX * 0.8, this.lkpPos.y, this.lkpPos.z + this.lkpVelZ * 0.8);
        this.lobAt(ctx, this._covPt, "frag");
        this.nades.frag--;
        this.nadeCdUntil = ctx.time + 8;
      }
    }
    // veteran punishment: mortar a stationary camper holding exposed high ground
    if (skill.rooftopStrike && this.seeing && t && !t.bot && this.exposureT > 12 && t.speed < 0.5 && t.pos.y > a.pos.y + 2.5) {
      ctx.callStrike(this);
      this.exposureT = -20;
    }
  }

  /** Cracked-and-hurt: smoke at the feet if caught in the open, sprint to cover, plate. */
  private startRetreat(ctx: BotContext) {
    const a = this.actor;
    this.retreating = true;
    this.retreatAt = ctx.time;
    this.retreatPhase = "move";
    this.pushTarget = null;
    const threat = this.target ?? this.lkpTarget;
    if (threat && this.skill.utility && this.nades.smoke > 0) {
      this._covEye.set(a.pos.x, a.pos.y + eyeHeight(a.stanceT), a.pos.z);
      this._covPt.set(threat.pos.x, threat.pos.y + 1.1, threat.pos.z);
      if (ctx.world.lineOfSight(this._covPt, this._covEye)) {
        this._covPt.set(a.pos.x, a.pos.y, a.pos.z);
        this.lobAt(ctx, this._covPt, "smoke", true);
        this.nades.smoke--;
      }
    }
    if (threat) {
      if (!this.sampleCover(ctx, threat, true)) {
        // no sampled cover: at least break distance from the gun
        const dx = a.pos.x - threat.pos.x, dz = a.pos.z - threat.pos.z;
        const d = Math.hypot(dx, dz) || 1;
        const p = ctx.world.randomOpenPoint(a.pos.x + (dx / d) * 8, a.pos.z + (dz / d) * 8, 2, 6);
        if (p) { this.coverPoint.set(p.x, p.y, p.z); this.coverFor = threat; }
        else { this.retreatPhase = "plate"; this.beginPlate(ctx); }
      }
    } else {
      this.retreatPhase = "plate";
      this.beginPlate(ctx);
    }
  }

  private beginPlate(ctx: BotContext) {
    this.plateT = 1.7; // 1.7 s per plate, crouched behind cover
    ctx.plateSfx(this.actor.pos.x, this.actor.pos.y + 1, this.actor.pos.z);
  }

  /** Sample nearby points that break LoS to the threat (chest-high), preferring
   *  head-glitch peeks and high ground. Writes coverPoint/coverFor on success. */
  private sampleCover(ctx: BotContext, threat: Actor, wide: boolean): boolean {
    const a = this.actor;
    const w = ctx.world;
    this._covEye.set(threat.pos.x, threat.pos.y + eyeHeight(threat.stanceT), threat.pos.z);
    const radii = wide ? [4, 7, 11] : [3.5, 6, 9];
    const baseAng = this.decisionCount * 1.7 + a.id * 0.9;
    const curDist = Math.hypot(threat.pos.x - a.pos.x, threat.pos.z - a.pos.z);
    let best = -Infinity;
    let bx = 0, by = 0, bz = 0;
    let found = false;
    for (const r of radii) {
      for (let k = 0; k < 4; k++) {
        const ang = baseAng + (k / 4) * Math.PI * 2 + rand(-0.25, 0.25);
        const x = a.pos.x + Math.cos(ang) * r;
        const z = a.pos.z + Math.sin(ang) * r;
        const y = w.supportHeight(x, z, a.pos.y + 2);
        if (Math.abs(y - a.pos.y) > 3) continue;
        this._covProbe.set(x, y, z);
        w.moveCircle(this._covProbe, 0, 0, 0.42, 1.2);
        if (Math.hypot(this._covProbe.x - x, this._covProbe.z - z) > 0.35) continue; // inside a wall
        this._covPt.set(x, y + 0.95, z);
        if (w.lineOfSight(this._covEye, this._covPt)) continue; // enemy can still see our chest
        // reachability prune: a wall between us and the spot means a long detour
        this._covProbe.set(a.pos.x, a.pos.y + 1.2, a.pos.z);
        if (!w.lineOfSight(this._covProbe, this._covPt)) continue;
        this._covPt.y = y + 1.45;
        const headOpen = w.lineOfSight(this._covEye, this._covPt);
        this._covPt.y = y + 0.95;
        const dThreat = Math.hypot(threat.pos.x - x, threat.pos.z - z);
        if (this.archetype !== "breacher" && dThreat < curDist * 0.5) continue; // don't run at the gun
        let score = -r * 0.5 + (headOpen ? 2.4 : 0) + Math.min(2, (y - a.pos.y) * 0.5);
        if (Math.hypot(x - ctx.zone.x, z - ctx.zone.z) > ctx.zone.r - 2) score -= 3;
        if (score > best) { best = score; bx = x; by = y; bz = z; found = true; }
      }
    }
    if (found) { this.coverPoint.set(bx, by, bz); this.coverFor = threat; }
    return found;
  }

  /** Ballistic lob toward a point (gravity 16 m/s^2, like the player preview). */
  private lobAt(ctx: BotContext, targetPos: THREE.Vector3, kind: Nade, atFeet = false) {
    const a = this.actor;
    const dx = targetPos.x - a.pos.x;
    const dz = targetPos.z - a.pos.z;
    const dist = Math.hypot(dx, dz);
    const T = atFeet ? 0.7 : clamp(dist / 13, 0.65, 1.7);
    const vy = atFeet ? 4.2 : ((targetPos.y + 0.3) - (a.pos.y + 1.45) + 0.5 * 16 * T * T) / T;
    ctx.throwNade(this, kind, [a.pos.x, a.pos.y + 1.45, a.pos.z], [dx / T, vy, dz / T]);
  }

  private swapWeapon(id: WeaponId) {
    const a = this.actor;
    if (a.weapon === id) return;
    a.weapon = id;
    this.magLeft = WEAPONS[id].mag;
    this.burst = 0;
    this.reloadT = 0;
    a.reload = -1;
    this.cooldown = Math.max(this.cooldown, 0.4);
  }

  /** BR scavenging: a looted ground weapon becomes the bot's primary. */
  adoptWeapon(id: WeaponId) {
    this.primaryWep = id;
    this.secondary = null;
    this.swapWeapon(id);
    if (this.actor.weapon !== id) { // resync in case the weapon was already held
      this.actor.weapon = id;
      this.magLeft = WEAPONS[id].mag;
    }
  }

  private startReload() {
    if (this.reloadT > 0) return;
    const def = WEAPONS[this.actor.weapon];
    this.reloadDur = Math.max(0.8, def.reload) * rand(0.92, 1.12);
    this.reloadT = this.reloadDur;
    this.burst = 0;
  }

  /** Overwatch: after 2-3 shots from one angle, shift to a new window/line. */
  private startReposition(ctx: BotContext) {
    const t = this.target;
    if (!t) return;
    const a = this.actor;
    const baseAng = Math.atan2(a.pos.x - t.pos.x, a.pos.z - t.pos.z);
    const side = (Math.random() < 0.5 ? -1 : 1) * rand(0.5, 0.95);
    const r = clamp(Math.hypot(t.pos.x - a.pos.x, t.pos.z - a.pos.z), 24, 60);
    let bx = a.pos.x, by = a.pos.y, bz = a.pos.z;
    let bestY = a.pos.y - 1;
    for (let k = 0; k < 3; k++) {
      const ang = baseAng + side * (k === 0 ? 1 : rand(0.8, 1.3));
      const x = t.pos.x + Math.sin(ang) * r;
      const z = t.pos.z + Math.cos(ang) * r;
      const y = ctx.world.supportHeight(x, z, t.pos.y + 3);
      this._covProbe.set(x, y, z);
      ctx.world.moveCircle(this._covProbe, 0, 0, 0.42, 1.2);
      if (Math.hypot(this._covProbe.x - x, this._covProbe.z - z) > 0.4) continue;
      if (y >= bestY) { bestY = y; bx = x; by = y; bz = z; }
    }
    this.repositionPt.set(bx, by, bz);
    this.repositionT = 2.4;
    this.shotsFromAngle = 0;
    this.repositionAfter = randInt(2, 3);
    this.coverFor = null;
  }

  /** ±55-90° flanking arc point around a target (writes into out). */
  private flankPt(tx: number, tz: number, out: THREE.Vector3) {
    const a = this.actor;
    const baseAng = Math.atan2(a.pos.x - tx, a.pos.z - tz);
    const r = clamp(Math.hypot(a.pos.x - tx, a.pos.z - tz) * 0.55, 7, 16);
    const ang = baseAng + this.flankSide * 1.25;
    out.set(tx + Math.sin(ang) * r, 0, tz + Math.cos(ang) * r);
  }

  private think(dt: number, ctx: BotContext) {
    const { world, zone } = ctx;
    const a = this.actor;
    const t = this.target;
    const skill = this.skill;
    let mx = 0;
    let mz = 0;
    let speed = 0;
    let face: number | null = null;
    let stance = 0;
    a.pitch = 0;
    const riding = this.onTrainCarIndex >= 0 && !!ctx.train;
    a.aiming = false;
    a.poseTac = false;
    a.posePlating = false;
    if (this.slidePoseT > 0) {
      this.slidePoseT -= dt;
      a.poseSlide = true;
    } else a.poseSlide = false;
    this.slideCd = Math.max(0, this.slideCd - dt);
    this.decisionTick(ctx);

    // --- armor plating: crouched, 1.7 s per plate, chains while still cracked ---
    const platingNow = this.plateT > 0;
    if (platingNow) {
      this.plateT -= dt;
      a.posePlating = true;
      a.plateProg = clamp(1 - this.plateT / 1.7, 0, 1);
      stance = 1;
      if (this.plateT <= 0) {
        this.plateT = 0;
        this.plates = Math.max(0, this.plates - 1);
        a.armor = Math.min(MAX_ARMOR, a.armor + PLATE_ARMOR);
        a.plateProg = -1;
        const threatNear = this.seeing && t && a.pos.distanceTo(t.pos) < 14;
        if (this.retreating && this.plates > 0 && a.armor < MAX_ARMOR && !threatNear) this.beginPlate(ctx);
        else this.retreating = false;
      }
    } else a.plateProg = -1;
    // --- reload: magazine empty -> duck & top up (cover logic below seeks shelter) ---
    if (this.reloadT > 0) {
      this.reloadT -= dt;
      a.reload = clamp(1 - this.reloadT / this.reloadDur, 0, 1);
      if (this.reloadT <= 0) {
        this.magLeft = WEAPONS[a.weapon].mag;
        a.reload = -1;
      }
    } else a.reload = -1;

    if (!platingNow && this.retreating && this.retreatPhase === "move") {
      // cracked: sprint/slide to the sampled cover point, then plate crouched
      const cp = this.coverPoint;
      const threat = t ?? this.lkpTarget;
      if (threat) face = Math.atan2(threat.pos.x - a.pos.x, threat.pos.z - a.pos.z);
      const dx = cp.x - a.pos.x;
      const dz = cp.z - a.pos.z;
      const d = Math.hypot(dx, dz);
      let coveredHere = false;
      if (threat) {
        this._covEye.set(a.pos.x, a.pos.y + eyeHeight(a.stanceT), a.pos.z);
        this._covPt.set(threat.pos.x, threat.pos.y + 1.1, threat.pos.z);
        coveredHere = !world.lineOfSight(this._covPt, this._covEye);
      }
      if (d < 1.1 || coveredHere || !threat) {
        this.retreatPhase = "plate";
        this.beginPlate(ctx);
        stance = 1;
      } else if (ctx.time - this.retreatAt > 2.4) {
        // sampled cover unreachable/stale: re-scout (fresh smoke if still exposed)
        this.startRetreat(ctx); // fallback inside may plate in place
      } else {
        // steer via the stair graph so sampled cover across a floor still works
        const aim = this.aimPoint(world, cp.x, cp.y, cp.z);
        const ax = aim.x - a.pos.x;
        const az = aim.z - a.pos.z;
        const ad = Math.hypot(ax, az) || 1;
        mx = ax / ad;
        mz = az / ad;
        speed = this.cfg.speed * SPEED[this.kind] * 1.15;
        if (d < 3.5 && this.slideCd <= 0) { this.slidePoseT = 0.4; this.slideCd = 2.5; }
      }
    } else if (!platingNow && this.pushTarget && this.pushTarget.alive) {
      // cracked victim: sprint the finish, flank angle if paired, bash doors en route
      const pt = this.pushTarget;
      let gx = pt.pos.x, gz = pt.pos.z;
      if (this.pairRole === "flank" && this.pairTarget === pt) {
        this.flankPt(pt.pos.x, pt.pos.z, this._covPt);
        gx = this._covPt.x; gz = this._covPt.z;
      }
      const aim = this.aimPoint(world, gx, pt.pos.y, gz);
      const dx = aim.x - a.pos.x;
      const dz = aim.z - a.pos.z;
      const dist = Math.hypot(dx, dz) || 1;
      mx = dx / dist;
      mz = dz / dist;
      speed = this.cfg.speed * SPEED[this.kind] * 1.12;
      if (this.seeing && t === pt) {
        face = Math.atan2(pt.pos.x - a.pos.x, pt.pos.z - a.pos.z);
        a.pitch = Math.atan2(pt.pos.y - a.pos.y, Math.hypot(pt.pos.x - a.pos.x, pt.pos.z - a.pos.z) || 1);
        a.aiming = true;
        if (dist < 14 && this.slideCd <= 0) { this.slidePoseT = 0.45; this.slideCd = rand(2.2, 4); }
        this.cooldown -= dt;
        const aligned = Math.abs(wrapAngle(face - a.yaw)) < 0.35;
        if (aligned && this.seenFor > skill.reaction && this.cooldown <= 0 && this.reloadT <= 0) {
          if (this.burst > 0 || ctx.canAttack(this, pt)) this.fire(ctx, pt, a.pos.distanceTo(pt.pos));
          else this.cooldown = 0.3;
        }
      }
    } else if (!platingNow && this.state === "combat" && t) {
      const seenT = this.seeing && t.alive;
      const px = seenT ? t.pos.x : this.lkpPos.x;
      const pz = seenT ? t.pos.z : this.lkpPos.z;
      const dx = px - a.pos.x;
      const dz = pz - a.pos.z;
      const dist = Math.hypot(dx, dz) || 1;
      face = Math.atan2(dx, dz);
      a.pitch = seenT ? Math.atan2(t.pos.y - a.pos.y, dist) : 0;
      const coverEngaged = this.coverFor === t && skill.coverUse > 0.1;
      a.aiming = seenT && (!coverEngaged || this.peekOut);
      const [near, far] = RANGE[this.kind];
      if (this.repositionT > 0) {
        // overwatch angle change: relocate at a sprint, weapon up only on arrival
        this.repositionT -= dt;
        const aim = this.aimPoint(world, this.repositionPt.x, this.repositionPt.y, this.repositionPt.z);
        const ax = aim.x - a.pos.x;
        const az = aim.z - a.pos.z;
        const ad = Math.hypot(ax, az) || 1;
        mx = ax / ad;
        mz = az / ad;
        speed = this.cfg.speed * SPEED[this.kind] * 1.1;
        face = null;
        a.aiming = false;
        if (ad < 1.6) this.repositionT = 0;
      } else if (this.pairRole === "flank" && this.pairTarget === t && !seenT) {
        // pair coordination: arc ±55-90° around the target while the partner suppresses
        this.flankPt(t.pos.x, t.pos.z, this._covPt);
        const aim = this.aimPoint(world, this._covPt.x, t.pos.y, this._covPt.z);
        const ax = aim.x - a.pos.x;
        const az = aim.z - a.pos.z;
        const ad = Math.hypot(ax, az) || 1;
        mx = ax / ad;
        mz = az / ad;
        speed = this.cfg.speed * SPEED[this.kind] * 1.05;
        face = null;
        a.aiming = false;
      } else if (coverEngaged) {
        // cover hold: duck behind the sampled point, lean out for 0.9-1.8 s bursts
        const cp = this.coverPoint;
        const ux0 = px - cp.x, uz0 = pz - cp.z;
        const ul = Math.hypot(ux0, uz0) || 1;
        const ux = ux0 / ul, uz = uz0 / ul;
        this.peekTimer -= dt;
        if (this.peekTimer <= 0) {
          this.peekOut = !this.peekOut;
          this.peekTimer = this.peekOut ? rand(0.9, 1.8) : rand(0.5, 1.1);
          // slide out of the peek so the angle is harder to pre-aim (breachers always)
          const slideP = this.archetype === "breacher" ? 1 : this.archetype === "assault" ? 0.55 : 0.25;
          if (this.peekOut && this.slideCd <= 0 && dist < 22 && (seenT || this.lkpTarget === t) && Math.random() < slideP) {
            this.slidePoseT = 0.4;
            this.slideCd = rand(2.2, 4);
          }
        }
        const gx = cp.x + (this.peekOut ? ux * 0.55 : 0);
        const gz = cp.z + (this.peekOut ? uz * 0.55 : 0);
        const gxdx = gx - a.pos.x, gzdz = gz - a.pos.z;
        const gd = Math.hypot(gxdx, gzdz);
        if (gd > 0.3) {
          mx = gxdx / gd;
          mz = gzdz / gd;
          const urgent = this.reloadT > 0 || ctx.time - a.lastHurt < 0.8;
          speed = this.cfg.speed * SPEED[this.kind] * (urgent ? 1.05 : 0.8);
        }
        stance = this.peekOut ? (this.archetype === "overwatch" && dist > 32 ? 2 : 0) : 1;
        a.aiming = this.peekOut && seenT;
      } else {
        // free gunfight movement: AD-strafe with fast randomized flips, crouch-dips,
        // tactical slides; never plant in the open while trading shots
        const advance = dist > far ? 1 : dist < near ? -0.7 : 0;
        this.strafeTime -= dt;
        if (this.duckT > 0) this.duckT -= dt;
        if (this.strafeTime <= 0) {
          this.strafe = pick([-1, 1]);
          this.strafeTime = rand(0.35, 0.75);
          this.duckT = Math.random() < (this.archetype === "assault" ? 0.3 : 0.12) ? rand(0.35, 0.7) : 0;
        }
        const nx = dx / dist;
        const nz = dz / dist;
        const side = this.strafe * (this.archetype === "overwatch" ? 0.25 : 0.75);
        mx = nx * advance - nz * side;
        mz = nz * advance + nx * side;
        speed = this.cfg.speed * SPEED[this.kind] * (this.archetype === "breacher" ? 0.95 : 0.75);
        if (this.archetype === "overwatch" && advance === 0) {
          mx = mz = 0;
          stance = dist > 32 ? 2 : 1;
        } else if (advance === 0 && this.duckT > 0) {
          stance = 1; // crouch-dip mid-strafe
          speed *= 0.55;
        }
        // tactical slide: crossing the open, breaking LoS, or rushing a cracked player
        const slideWanted = this.slideCd <= 0 && seenT &&
          ((this.archetype === "breacher" && dist < 16 && dist > 5) ||
            (this.pushTarget === t && dist < 15) ||
            (!this.coverFor && Math.random() < dt * 0.6));
        if (slideWanted) {
          this.slidePoseT = 0.45;
          this.slideCd = rand(2.2, 4.5);
        }
      }
      this.cooldown -= dt;
      const aligned = face !== null && Math.abs(wrapAngle(face - a.yaw)) < 0.35;
      const coverGate = !coverEngaged || this.peekOut;
      if (seenT && aligned && coverGate && this.seenFor > skill.reaction * (this.pairRole === "suppress" ? 0.6 : 1) && this.cooldown <= 0 && this.reloadT <= 0) {
        if (this.burst > 0 || ctx.canAttack(this, t)) this.fire(ctx, t, dist);
        else this.cooldown = 0.3;
      } else if (!seenT && this.pairRole === "suppress" && this.lkpTarget === t && this.cooldown <= 0 && this.reloadT <= 0 && ctx.time - this.lkpAt < 4) {
        // brief blind suppression at the corner/smoke the target vanished into
        if (this.burst > 0 || ctx.canAttack(this, t)) this.fire(ctx, t, dist, true);
        else this.cooldown = 0.4;
      }
    } else if (!platingNow && this.state === "search") {
      this.burst = 0;
      this.searchTime += dt;
      // hunt the predicted LKP (position + velocity-smeared), not the stale spot
      const lead = this.lkpTarget ? Math.min(2.5, ctx.time - this.lkpAt) * 0.75 : 0;
      const tx = this.lkpTarget ? this.lkpPos.x + this.lkpVelX * lead : this.lastSeen.x;
      const ty = this.lkpTarget ? this.lkpPos.y : this.lastSeen.y;
      const tz = this.lkpTarget ? this.lkpPos.z + this.lkpVelZ * lead : this.lastSeen.z;
      const aim = this.aimPoint(world, tx, ty, tz);
      const dx = aim.x - a.pos.x;
      const dz = aim.z - a.pos.z;
      const dist = Math.hypot(tx - a.pos.x, tz - a.pos.z);
      face = Math.atan2(dx, dz);
      // rescuers push right up to revive range (2.5m); ordinary searches stop at 3m
      if (dist > (this.rescueMate ? 1.2 : 3)) {
        mx = dx / dist;
        mz = dz / dist;
        speed = this.cfg.speed * SPEED[this.kind] * 0.85;
        if (this.kind === "sniper" && this.searchTime < 3.5) speed = 0;
      } else face = a.yaw + Math.sin(this.searchTime * 1.6) * 0.8;
      if (this.searchTime > 12) {
        this.state = "patrol";
        this.waypoint = null;
        this.rescueMate = false;
      }
    } else if (!platingNow && this.forcedGoal && !riding) {
      // match-assigned objective (train-squad platform rendezvous)
      const dx = this.forcedGoal.x - a.pos.x;
      const dz = this.forcedGoal.z - a.pos.z;
      const dist = Math.hypot(dx, dz);
      face = Math.atan2(dx, dz);
      if (dist > 1.4) {
        mx = dx / dist;
        mz = dz / dist;
        speed = this.cfg.speed * SPEED[this.kind];
      } else this.forcedGoal = null; // arrived — the match grabs the passing ramp/door
    } else if (!platingNow && riding) {
      // onboard movement is overridden below (deck-local steering)
      speed = 0;
    } else if (!platingNow && !this.waypoint) {
      this.waitTime -= dt;
      if (this.waitTime <= 0) {
        if (ctx.zoneNext && zone.r < 240) {
          // gas-edge rotation: drift ahead of the wall into the next circle,
          // preferring the high-ground sample (late circles feel like endgame)
          const nz = ctx.zoneNext;
          let cx = a.pos.x + (nz.x - a.pos.x) * rand(0.55, 0.9);
          let cz = a.pos.z + (nz.z - a.pos.z) * rand(0.55, 0.9);
          const ddx = cx - nz.x, ddz = cz - nz.z;
          const dd = Math.hypot(ddx, ddz);
          const maxR = Math.max(4, nz.r * 0.8);
          if (dd > maxR) { cx = nz.x + (ddx / dd) * maxR; cz = nz.z + (ddz / dd) * maxR; }
          let best = world.randomOpenPoint(cx, cz, 3, 18) ?? new THREE.Vector3(cx, world.getHeight(cx, cz), cz);
          let bestY = world.getHeight(best.x, best.z);
          for (let i = 0; i < 2; i++) {
            const p = world.randomOpenPoint(cx, cz, 3, 18);
            if (!p) continue;
            const y = world.getHeight(p.x, p.z);
            if (y > bestY) { bestY = y; best = p; }
          }
          this.waypoint = best;
        } else {
          // roam, drifting toward the middle of the playzone (harder bias as it closes)
          const k = zone.r < 80 ? rand(0.35, 0.75) : rand(0.1, 0.5);
          this.waypoint = world.randomOpenPoint(a.pos.x + (zone.x - a.pos.x) * k, a.pos.z + (zone.z - a.pos.z) * k, 3, 18);
        }
        this.waitTime = rand(0.5, 2.5);
      }
    } else if (!platingNow) {
      const aim = this.aimPoint(world, this.waypoint!.x, this.waypoint!.y, this.waypoint!.z);
      const dx = aim.x - a.pos.x;
      const dz = aim.z - a.pos.z;
      const dist = Math.hypot(this.waypoint!.x - a.pos.x, this.waypoint!.z - a.pos.z);
      if (dist < 1.3) this.waypoint = null;
      else {
        mx = dx / dist;
        mz = dz / dist;
        speed = this.cfg.speed * 0.42;
      }
    }

    // onboard: deck-local steering overrides world goal steering — cover
    // points in combat (with a crouch/peek cycle), deck patrol otherwise.
    // Carried by the exact car delta in match.ts before this update.
    if (riding && ctx.train && !platingNow) {
      const car = this.onTrainCarIndex;
      let gx: number, gz: number;
      const inCombat = this.state === "combat" && !!t;
      if (inCombat) {
        let bd = Infinity;
        gx = this.rideX; gz = this.rideZ;
        for (const s of CAR_COVER[car]) {
          if (Math.abs(s.y - this.boardY) > 0.4) continue;
          const dd = (s.x - this.rideX) ** 2 + (s.z - this.rideZ) ** 2;
          if (dd < bd) { bd = dd; gx = s.x; gz = s.z; }
        }
      } else {
        if (Math.hypot(this.ridePatrolX - this.rideX, this.ridePatrolZ - this.rideZ) < 0.6) {
          const decks = CAR_DECKS[car];
          let rect = decks[0], rd = Infinity;
          for (const d of decks) { const dd = Math.abs(d.y - this.boardY); if (dd < rd) { rd = dd; rect = d; } }
          this.ridePatrolX = rand(rect.x0 + 0.5, rect.x1 - 0.5);
          this.ridePatrolZ = rand(rect.z0 + 0.5, rect.z1 - 0.5);
        }
        gx = this.ridePatrolX; gz = this.ridePatrolZ;
      }
      ctx.train.frame(car, this.rideFrame);
      fromCarLocal(this.rideFrame, gx, this.boardY, gz, this.rideBack);
      const dx = this.rideBack.x - a.pos.x, dz = this.rideBack.z - a.pos.z;
      const dist = Math.hypot(dx, dz);
      if (inCombat && dist < 0.55) {
        // holding cover: peek cycle — crouch behind crate/wall, stand for volleys
        mx = mz = 0;
        speed = 0;
        this.peekT += dt;
        stance = (this.peekT % 2.8) < 1.5 ? 1 : 0;
      } else {
        mx = dx / (dist || 1);
        mz = dz / (dist || 1);
        speed = this.cfg.speed * SPEED[this.kind] * (inCombat ? 0.85 : 0.5);
        stance = 0;
        face = null;
      }
    }

    // never linger outside the playzone
    const zx = zone.x - a.pos.x;
    const zz = zone.z - a.pos.z;
    const zd = Math.hypot(zx, zz);
    if (!riding && !platingNow && zd > Math.max(1, zone.r - 2.5)) {
      const zaim = this.aimPoint(world, zone.x, world.getHeight(zone.x, zone.z), zone.z);
      const zax = zaim.x - a.pos.x;
      const zaz = zaim.z - a.pos.z;
      const zad = Math.hypot(zax, zaz) || 1;
      mx = zax / zad;
      mz = zaz / zad;
      speed = this.cfg.speed * SPEED[this.kind];
      stance = 0;
      if (this.state !== "combat") face = null;
      this.waypoint = null;
    }

    if (stance === 2) speed = Math.min(speed, 1);
    // wading drag (river/pool/stream), mirrors the local player
    if (ctx.world.wadeDepth(a.pos.x, a.pos.z, a.pos.y) > 0.12) speed *= 0.62;
    // throwable debuffs (host-mirrored): Stun drags, Tear Gas chokes the pace
    if (ctx.time < a.stunUntil) speed *= 0.45;
    if (ctx.time < a.gasUntil) speed *= 0.65;
    if (this.slidePoseT > 0) speed *= 1.25; // tactical slide carries momentum
    // urgent evasion (loco corridor / anti-stuck): full sprint perpendicular
    if (this.evadeT > 0) {
      this.evadeT -= dt;
      if (!riding) {
        mx = this.evadeX;
        mz = this.evadeZ;
        speed = this.cfg.speed * SPEED[this.kind] * 1.35;
        stance = 0;
        face = null;
      }
    }
    let moved = 0;
    const len = Math.hypot(mx, mz);
    if (speed > 0 && len > 0.01) {
      mx /= len;
      mz /= len;
      if (this.avoidTime > 0) {
        this.avoidTime -= dt;
        const angle = this.avoidDir * 1.35;
        const c = Math.cos(angle);
        const s = Math.sin(angle);
        [mx, mz] = [mx * c - mz * s, mx * s + mz * c];
      }
      const px = a.pos.x;
      const pz = a.pos.z;
      if (riding && ctx.train) {
        // onboard: step freely, then clamp strictly into the deck rectangle
        // in car-local space — never through walls, never off the rear
        a.pos.x += mx * speed * dt;
        a.pos.z += mz * speed * dt;
        trainCarLocal(ctx.train, this.onTrainCarIndex, a.pos.x, a.pos.y, a.pos.z, this.rideLoc);
        clampToDeck(this.onTrainCarIndex, this.rideLoc.x, this.boardY, this.rideLoc.z, 0.42, this.ridePt);
        this.rideX = this.ridePt.x;
        this.rideZ = this.ridePt.z;
        ctx.train.frame(this.onTrainCarIndex, this.rideFrame);
        fromCarLocal(this.rideFrame, this.ridePt.x, this.ridePt.y, this.ridePt.z, this.rideBack);
        a.pos.x = this.rideBack.x;
        a.pos.z = this.rideBack.z;
      } else {
        world.moveCircle(a.pos, mx * speed * dt, mz * speed * dt, 0.42, bodyHeight(a.stance));
      }
      moved = Math.hypot(a.pos.x - px, a.pos.z - pz);
      if (moved < speed * dt * 0.45) {
        this.stuck += dt;
        if (this.stuck > 0.22) {
          this.stuck = 0;
          this.avoidTime = rand(0.45, 1.1);
          this.avoidDir = Math.random() < 0.5 ? 1 : -1;
          if (Math.random() < 0.3) this.waypoint = null;
          // sprinting into a shut door breaches it (breachers lead the way)
          if (ctx.time >= this.bashCdUntil && speed > 3.5 && ctx.bashDoor(a.pos.x + mx * 1.35, a.pos.z + mz * 1.35)) {
            this.bashCdUntil = ctx.time + 1.2;
          }
        }
      } else this.stuck = Math.max(0, this.stuck - dt * 0.5);
      if (face === null) face = Math.atan2(mx, mz);
    }
    // follow floors/stairs/ramps, not just terrain, so bots can fight across
    // levels; stepping off an edge starts a fall instead of teleporting down
    let sup = Math.max(world.supportHeight(a.pos.x, a.pos.z, a.pos.y), WATER_Y - 1.15);
    // moving-train surfaces carry onboard bots exactly like the player
    if (ctx.train && trainSupport(ctx.train, a.pos.x, a.pos.y, a.pos.z, this.rideSup) && this.rideSup.top > sup) sup = this.rideSup.top;
    if (sup >= a.pos.y - 1.2) a.pos.y = sup;
    else a.pos.y = Math.max(sup, a.pos.y - 16 * dt);
    a.speed = dt > 0 ? moved / dt : 0;
    a.poseTac = a.speed > 5.2 && !a.aiming && a.air === GROUND;
    if (a.speed > 5 && this.slidePoseT <= 0 && Math.random() < dt * 0.12) this.slidePoseT = 0.4; // occasional combat slide
    a.stance = stance;
    // human turn cap: tracking is smooth and capped, so a point-blank slide past
    // the muzzle genuinely breaks a bot's camera before it can re-acquire
    if (face !== null) {
      const dY = wrapAngle(face - a.yaw);
      const maxT = this.skill.turnRate * dt;
      a.yaw += clamp(dY, -maxT, maxT);
    }
    // movement direction relative to where the bot is looking, for the walk cycle
    if (a.speed > 0.1) {
      a.mz = mx * Math.sin(a.yaw) + mz * Math.cos(a.yaw);
      a.mx = -mx * Math.cos(a.yaw) + mz * Math.sin(a.yaw);
    }
  }

  private fire(ctx: BotContext, t: Actor, dist: number, blind = false) {
    const { kind, cfg } = this;
    const skill = this.skill;
    if (this.burst <= 0) this.burst = kind === "grunt" ? randInt(3, 5) : kind === "heavy" ? randInt(6, 9) : 1;
    this.burst--;
    this.cooldown =
      (this.burst > 0 ? (kind === "heavy" ? 0.11 : 0.14)
      : kind === "rusher" ? rand(1.0, 1.5)
      : kind === "sniper" ? rand(2.6, 3.6)
      : kind === "heavy" ? rand(1.4, 2.2)
      : rand(0.9, 1.7)) * (skill.aggression > 0.85 ? 0.88 : 1);
    // magazine: the last round empties the mag — think() ducks to cover & reloads
    this.magLeft--;
    if (this.magLeft <= 0) this.startReload();
    // overwatch marksmen change angle after 2-3 shots so counter-sniping works
    if (this.archetype === "overwatch" && this.seeing && !blind) {
      this.shotsFromAngle++;
      if (this.shotsFromAngle >= this.repositionAfter && dist > 20) this.startReposition(ctx);
    }

    let chance = cfg.accuracy * skill.accuracyMult;
    // Damage follows the bot's actual weapon through the 3-tier falloff,
    // scaled down so bot guns stay readable next to tuned player TTKs.
    const wdef = WEAPONS[this.actor.weapon];
    let damage = damageAt(wdef, dist) * (wdef.pellets > 1 ? wdef.pellets * 0.5 : 1) * 0.3;
    if (kind === "sniper") {
      chance = (chance * 1.5 + 0.2) * clamp(1.15 - dist / 180, 0.5, 1);
    } else if (kind === "rusher") {
      chance = (chance * 1.5 + 0.25) * clamp(1.3 - dist / 16, 0.05, 1);
      damage *= 1.4 * clamp(1.35 - dist / 14, 0.25, 1);
    } else chance *= clamp(1.35 - dist / 48, 0.2, 1.2);
    // velocity lead: skilled bots aim where a mover will be, casual bots eat the penalty
    const movePen = t.speed > 5.5 ? 0.55 : t.speed > 1 ? 0.75 : 1;
    chance *= 1 - (1 - movePen) * (1 - skill.leadFactor * 0.7);
    if (t.stance === 1) chance *= 0.85;
    else if (t.stance === 2) chance *= 0.6;
    if (this.partial) chance *= 0.5;
    // progressive dial-in: first rounds loose, locked after ~0.45 s of exposure —
    // punishes standing in the open, rewards fast cover breaks and re-peeks elsewhere
    const exposure = clamp((this.seenFor - skill.reaction) / 0.45, 0, 1);
    chance *= 0.55 + 0.62 * exposure;
    if (blind) chance *= 0.15; // suppressive fire through smoke at the LKP: mostly noise
    // bot-on-bot fights are slower so the match doesn't decide itself
    if (t.bot) {
      chance *= 0.6;
      damage *= 0.55;
    }
    const hit = Math.random() < Math.min(chance, 0.92);
    const head = hit && !blind && Math.random() < skill.headshotPct;
    ctx.shoot(this, t, hit, damage, head);
  }
}
/** True when the eye→target segment passes through any live smoke sphere (shrunk 8% for a readable edge). */
export function segmentBlockedBySmoke(ax: number, ay: number, az: number, bx: number, by: number, bz: number, smokes: readonly { x: number; y: number; z: number; r: number }[]): boolean {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const len2 = abx * abx + aby * aby + abz * abz;
  for (const s of smokes) {
    const r = s.r * 0.92;
    const t = len2 > 0 ? clamp(((s.x - ax) * abx + (s.y - ay) * aby + (s.z - az) * abz) / len2, 0, 1) : 0;
    const px = ax + abx * t - s.x;
    const py = ay + aby * t - s.y;
    const pz = az + abz * t - s.z;
    if (px * px + py * py + pz * pz < r * r) return true;
  }
  return false;
}
