import * as THREE from "three";
import { MAX_ARMOR, PLATE_ARMOR, WEAPONS, damageAt, type EnemyKind, type LevelConfig, type WeaponId } from "./config";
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
  plane: THREE.Vector3;
  planeYaw: number;
  canAttack: (bot: Bot, target: Actor) => boolean;
  shoot: (bot: Bot, target: Actor, hit: boolean, damage: number) => void;
  /** moving-consist sim (onboard riding, ground support); null in menus/tests */
  train: TrainSim | null;
}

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
  private duck = 0;
  /** spare plates the bot can insert mid-fight (start with 2, +1 per kill) */
  plates = 2;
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
    actor.yaw = rand(-Math.PI, Math.PI);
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
    this.seenFor = Math.max(this.seenFor, this.cfg.reaction * 0.5);
    this.strafeTime = 0;
    if (!this.seeing) this.target = by;
  }

  update(dt: number, ctx: BotContext) {
    const a = this.actor;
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
        .map((t) => ({ t, d: t.pos.distanceToSquared(a.pos) * (t === this.target ? 0.5 : 1) }))
        .sort((p, q) => p.d - q.d)
        .slice(0, 3);
      this.seeing = false;
      for (const { t } of near) {
        const seen = this.canSee(t, ctx);
        if (!seen) continue;
        if (t !== this.target) this.seenFor = Math.min(this.seenFor, 0.1);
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
    } else {
      this.seeing = false;
      this.seenFor = Math.max(0, this.seenFor - dt * 0.7);
      if (this.state === "combat") {
        this.state = "search";
        this.searchTime = 0;
      }
    }
  }

  private think(dt: number, ctx: BotContext) {
    const { world, zone } = ctx;
    const a = this.actor;
    const t = this.target;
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
    // plating: when armor is broken after a fight, duck down and insert a plate
    if (this.plateT > 0) {
      this.plateT -= dt;
      a.posePlating = true;
      stance = 1;
      if (this.plateT <= 0) {
        this.plates = Math.max(0, this.plates - 1);
        a.armor = Math.min(MAX_ARMOR, a.armor + PLATE_ARMOR);
        a.posePlating = false;
      }
    } else if (
      a.air === GROUND && this.plates > 0 && a.armor <= PLATE_ARMOR &&
      ctx.time - a.lastHurt < 6 && Math.random() < dt * (this.kind === "rusher" ? 0.25 : 0.7)
    ) {
      this.plateT = 1.5;
    }
    const platingNow = this.plateT > 0;

    if (!platingNow && this.state === "combat" && t) {
      const dx = t.pos.x - a.pos.x;
      const dz = t.pos.z - a.pos.z;
      const dist = Math.hypot(dx, dz) || 1;
      const nx = dx / dist;
      const nz = dz / dist;
      face = Math.atan2(dx, dz);
      a.pitch = Math.atan2(t.pos.y - a.pos.y, dist);
      a.aiming = true;
      const [near, far] = RANGE[this.kind];
      const advance = dist > far ? 1 : dist < near ? -0.7 : 0;
      this.strafeTime -= dt;
      if (this.strafeTime <= 0) {
        this.strafe = pick([-1, 0, 1]);
        this.strafeTime = rand(0.6, 1.9);
        const r = Math.random();
        this.duck = r < 0.06 && dist > 20 ? 2 : r < 0.4 ? 1 : 0;
      }
      const side = this.strafe * (this.kind === "sniper" ? 0.2 : 0.75);
      mx = nx * advance - nz * side;
      mz = nz * advance + nx * side;
      speed = this.cfg.speed * SPEED[this.kind] * 0.75;
      if (this.kind === "sniper" && advance === 0) {
        mx = mz = 0;
        stance = dist > 32 ? 2 : 1;
      } else if (advance === 0 && this.duck && this.kind !== "rusher") {
        stance = this.duck;
        speed *= stance === 2 ? 0.15 : 0.4;
      }
      this.cooldown -= dt;
      const aligned = Math.abs(wrapAngle(face - a.yaw)) < 0.35;
      if (this.seeing && aligned && this.seenFor > this.cfg.reaction && this.cooldown <= 0) {
        if (this.burst > 0 || ctx.canAttack(this, t)) this.fire(ctx, t, dist);
        else this.cooldown = 0.3;
      }
    } else if (!platingNow && this.state === "search") {
      this.burst = 0;
      this.searchTime += dt;
      const aim = this.aimPoint(world, this.lastSeen.x, this.lastSeen.y, this.lastSeen.z);
      const dx = aim.x - a.pos.x;
      const dz = aim.z - a.pos.z;
      const dist = Math.hypot(this.lastSeen.x - a.pos.x, this.lastSeen.z - a.pos.z);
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
        // roam, drifting toward the middle of the playzone (harder bias as it closes)
        const k = zone.r < 80 ? rand(0.35, 0.75) : rand(0.1, 0.5);
        this.waypoint = world.randomOpenPoint(a.pos.x + (zone.x - a.pos.x) * k, a.pos.z + (zone.z - a.pos.z) * k, 3, 18);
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
    if (face !== null) a.yaw += wrapAngle(face - a.yaw) * Math.min(1, dt * 7);
    // movement direction relative to where the bot is looking, for the walk cycle
    if (a.speed > 0.1) {
      a.mz = mx * Math.sin(a.yaw) + mz * Math.cos(a.yaw);
      a.mx = -mx * Math.cos(a.yaw) + mz * Math.sin(a.yaw);
    }
  }

  private fire(ctx: BotContext, t: Actor, dist: number) {
    const { kind, cfg } = this;
    if (this.burst <= 0) this.burst = kind === "grunt" ? randInt(3, 5) : kind === "heavy" ? randInt(6, 9) : 1;
    this.burst--;
    this.cooldown =
      this.burst > 0 ? (kind === "heavy" ? 0.11 : 0.14)
      : kind === "rusher" ? rand(1.0, 1.5)
      : kind === "sniper" ? rand(2.6, 3.6)
      : kind === "heavy" ? rand(1.4, 2.2)
      : rand(0.9, 1.7);

    let chance = cfg.accuracy;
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
    if (t.speed > 5.5) chance *= 0.55;
    else if (t.speed > 1) chance *= 0.75;
    if (t.stance === 1) chance *= 0.85;
    else if (t.stance === 2) chance *= 0.6;
    if (this.partial) chance *= 0.5;
    chance *= clamp(0.45 + (this.seenFor - cfg.reaction) / 1.6, 0.45, 1);
    // bot-on-bot fights are slower so the match doesn't decide itself
    if (t.bot) {
      chance *= 0.6;
      damage *= 0.55;
    }
    ctx.shoot(this, t, Math.random() < Math.min(chance, 0.9), damage);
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
