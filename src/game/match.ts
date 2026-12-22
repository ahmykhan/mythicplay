import * as THREE from "three";
import { Actor, CHUTE, FALL, GROUND, PLANE, bodyHeight } from "./actor";
import { Bot, BOT_HEALTH, BOT_WEAPON, type BotContext } from "./bot";
import { MAX_ARMOR, PLATE_ARMOR, WEAPONS, WEAPON_ORDER, type EnemyKind, type LevelConfig } from "./config";
import { alongFlight, jumpWindow, planeAt } from "./flight";
import type { LootType } from "./models";
import type { Pickups } from "./pickups";
import type { Vehicle } from "./props";
import type { Ev, MatchSetup, Req, Snapshot } from "./types";
import { TAU, clamp, mulberry32, rand } from "./utils";
import type { World } from "./world";
import type { Zone } from "./zone";

interface Deps {
  world: World;
  zone: Zone;
  pickups: Pickups;
  vehicles: Vehicle[];
  actors: Actor[];
  cfg: LevelConfig;
  setup: MatchSetup;
  emit: (e: Ev) => void;
}

/**
 * The authoritative simulation: bots, damage, kills, loot, zone and the winner.
 * It runs on the host (and therefore in every offline game).
 */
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
  private airdropAt: number;
  private huntTimer = 8;
  private endTimer = 0;
  private readonly runOver = new Map<number, number>();

  constructor(d: Deps) {
    this.d = d;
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
      this.bots.set(a.id, new Bot(a, cfg, spot, jumpAt));
    }
  }

  /** Give everyone their starting health and put loot on the ground. */
  start() {
    const { actors, cfg, setup, world, zone } = this.d;
    for (const a of actors) {
      if (a.bot) {
        a.hp = cfg.hp * BOT_HEALTH[a.kind as EnemyKind];
        a.armor = PLATE_ARMOR; // bots drop in with one plate on
      } else {
        a.hp = 100;
        a.armor = setup.mode === "campaign" ? Math.min(MAX_ARMOR, 50 + cfg.bonus.armor) : 0;
      }
    }
    zone.reset(cfg.zonePace);

    const rng = mulberry32(setup.seed ^ 0x99);
    const kinds: LootType[] = ["ammo", "medkit", "armor", "helmet", "frag", "ammo", "smoke", "plate", "medkit", "plate", "stim", "gasmask"];
    const spots = [...world.lootSpots].sort(() => rng() - 0.5);
    const humans = actors.filter((a) => !a.bot).length;
    for (let i = 0; i < 22 + humans * 6; i++) {
      const p = spots[i] ?? world.randomOpenPoint(0, 0, 6, 74, rng);
      if (p) this.dropLoot(kinds[i % kinds.length], p.x, p.z);
    }
  }

  private dropLoot(type: LootType, x: number, z: number, hot = false) {
    this.d.emit({ k: "lootAdd", items: [[this.lootId++, type, x, z, hot]] });
  }

  private aliveCount() {
    return this.d.actors.reduce((n, a) => n + (a.alive ? 1 : 0), 0);
  }

  damage(target: Actor, amount: number, by: Actor | null, head: boolean, weapon: string, piercing = false) {
    if (this.over || !target.alive || target.air === PLANE) return;
    if (by && by !== target && by.team === target.team) return;
    if (head && target.helmet) amount *= 0.65;
    // armor absorbs damage first (in full); only the overflow reaches HP
    const armorBefore = target.armor;
    const absorbed = piercing ? 0 : Math.min(target.armor, amount);
    target.armor -= absorbed;
    target.hp -= amount - absorbed;
    if (!piercing && armorBefore > 0 && target.armor <= 0 && absorbed > 0) {
      this.d.emit({ k: "armorBreak", id: target.id, x: target.pos.x, z: target.pos.z, by: by ? by.id : -1 });
    }
    if (by || !piercing) target.lastHurt = this.time;
    if (by && by !== target) {
      if (!target.bot) this.d.emit({ k: "hurt", id: target.id, x: by.pos.x, z: by.pos.z, dmg: amount });
      this.bots.get(target.id)?.hurt(by);
    }
    if (target.hp > 0) return;
    // Last Stand: knock down only if a living (non-downed) team-mate can revive you,
    // or you carry a self-revive — otherwise the hit eliminates straight away.
    const hasReviver = target.hasSelfRevive || this.d.actors.some(
      (o) => o !== target && o.teamId === target.teamId && o.alive && !o.downed,
    );
    if (hasReviver && !target.downed) {
      target.downed = true;
      target.downedOnce = true;
      target.lifeState = "downed";
      target.hp = 1;
      target.bleed = 45;
      target.bleedoutTimer = 45;
      target.revive = 0;
      target.veh = -1;
      this.d.emit({ k: "downed", id: target.id });
      return;
    }
    this.kill(target, by, head, weapon);
  }

  private kill(target: Actor, by: Actor | null, head: boolean, weapon: string) {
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
    this.d.emit({
      k: "kill", killer: by ? by.id : -1, victim: target.id, weapon, head,
      dist: by ? Math.round(by.pos.distanceTo(target.pos)) : 0, left: this.aliveCount(),
    });
    // death loot fountain: plates, ammo and supplies eject in hot arcs with rarity beams
    const px = target.pos.x;
    const pz = target.pos.z;
    this.dropLoot("plate", px + rand(-1.1, 1.1), pz + rand(-1.1, 1.1), true);
    this.dropLoot("plate", px + rand(-1.1, 1.1), pz + rand(-1.1, 1.1), true);
    this.dropLoot("ammo", px + rand(-0.9, 0.9), pz + rand(-0.9, 0.9), true);
    this.dropLoot(Math.random() < 0.5 ? "stim" : "medkit", px + rand(-1.3, 1.3), pz + rand(-1.3, 1.3), true);
  }

  explode(pos: THREE.Vector3, owner: number) {
    const by = this.d.actors[owner] ?? null;
    const from = pos.clone().setY(pos.y + 0.4);
    const chest = new THREE.Vector3();
    for (const a of this.d.actors) {
      if (!a.alive) continue;
      const dist = a.point(2, chest).distanceTo(pos);
      if (dist > 8 || !this.d.world.lineOfSight(from, a.point(1, chest))) continue;
      let dmg = 170 * clamp(1 - (dist - 1.5) / 6.5, 0, 1);
      if (a.stance === 2) dmg *= 0.6;
      this.damage(a, dmg, by, false, "Frag");
    }
  }

  request(from: number, r: Req) {
    const a = this.d.actors[from];
    if (!a?.alive) return;
    if (r.k === "hit") {
      const t = this.d.actors[r.t];
      const def = WEAPONS[WEAPON_ORDER[r.w]];
      if (t && def && a.air === GROUND) this.damage(t, clamp(r.dmg, 0, 300), a, r.head, def.name);
    } else if (r.k === "shot") {
      a.lastShot = this.time;
      this.d.emit({ k: "shot", id: from, w: r.w, m: r.m, ends: r.ends });
      const range = WEAPON_ORDER[r.w] === "sniper" ? 90 : 75;
      for (const b of this.bots.values()) if (b.actor.pos.distanceTo(a.pos) < range) b.hear(a.pos, 6);
    } else if (r.k === "nade") {
      this.d.emit({ k: "nade", id: from, kind: r.kind, p: r.p, v: r.v });
    } else if (r.k === "heal") {
      a.hp = Math.min(100, a.hp + 75);
    } else if (r.k === "door") {
      if (r.loud) {
        // sprint-burst door: open it and alert bots within 22m to the noise
        this.d.world.setDoor(r.i, true);
        const d = this.d.world.doors[r.i];
        if (d) {
          const at = new THREE.Vector3(d.x, a.pos.y, d.z);
          for (const b of this.bots.values()) {
            if (b.actor.pos.distanceTo(at) < 22) b.hear(at, 3);
          }
        }
      } else this.d.world.toggleDoor(r.i);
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
    } else if (r.k === "airdrop") {
      a.wantDrop = 2;
    }
  }

  private canAttack = (bot: Bot, target: Actor) => {
    let n = 0;
    for (const o of this.bots.values()) if (o !== bot && o.target === target && o.actor.alive && this.time - o.actor.lastShot < 1.5) n++;
    return n < this.d.cfg.maxAttackers;
  };

  private botShoot = (bot: Bot, target: Actor, hit: boolean, damage: number) => {
    const a = bot.actor;
    a.lastShot = this.time;
    const weapon = BOT_WEAPON[bot.kind];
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
        const heavy = weapon === "sniper" || WEAPONS[weapon].pellets > 1;
        const stage = this.d.world.hitGlassPane(gi, { u, v, heavy });
        if (stage) {
          this.d.emit({ k: "glassBreak", i: gi, x: gh.pane.x, y: gh.pane.y, z: gh.pane.z, stage: stage === "cracked" ? "cracked" : "broken", u, v, dir: [bdir.x, bdir.y, bdir.z] });
        }
      }
    }
    // far fights skip tracer geometry entirely (>110m): cheaper frames, same fight
    const ends: [number, number, number][] = [];
    for (let i = 0; i < (weapon === "shotgun" && range <= 110 ? 4 : range <= 110 ? 1 : 0); i++) {
      const end = chest.clone();
      if (!hit || i > 0) {
        const miss = weapon === "shotgun" ? 0.8 : 1.3;
        end.x += rand(-miss, miss);
        end.y += rand(-0.5, 1.1);
        end.z += rand(-miss, miss);
        const dir = end.sub(m).normalize();
        const stop = this.d.world.raycast(m, dir, range + rand(3, 12));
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
    if (hit) this.damage(target, damage * dmgMult, a, false, WEAPONS[weapon].name);
  };

  update(dt: number, mt: number) {
    this.time = mt;
    const { world, zone, actors, cfg, pickups, emit } = this.d;
    const ctx: BotContext = {
      time: mt, mt, world, actors, zone: zone.current, plane: planeAt(this.d.setup.path, mt, this.plane),
      canAttack: this.canAttack, shoot: this.botShoot,
    };
    for (const bot of this.bots.values()) if (!this.over) bot.update(dt, ctx);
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
    this.updateVehicles();

    const landing = mt > this.window[1];
    if (landing && zone.update(dt) === "shrink") {
      emit({ k: "say", title: "THE PLAYZONE IS SHRINKING", sub: "Get inside the white circle", tone: "warn" });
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
        } else a.revive = Math.max(0, a.revive - dt);
        continue;
      }
      if (landing && (a.air === GROUND || a.air === CHUTE) && !zone.contains(a.pos.x, a.pos.z)) {
        if (a.gasMask > 0) a.gasMask = Math.max(0, a.gasMask - dt); // filter burns down instead of health
        else this.damage(a, cfg.zoneDps * dt, null, false, "Blue Zone", true);
      }
      // HP regenerates after 5s out of combat (armor never does — plate up instead)
      if (mt - a.lastHurt > 5 && a.hp < 100) a.hp = Math.min(100, a.hp + 12 * dt);
      if (a.bot) continue;
      if (a.air !== GROUND || a.veh >= 0) continue;
      // glowing supply crates pop their loot out when a fighter walks up to them
      let crateOpened = false;
      for (const crate of pickups.crates) {
        if (crate.open) continue;
        if (Math.hypot(crate.x - a.pos.x, crate.z - a.pos.z) > 2.1 || Math.abs(a.pos.y - crate.y) > 2.4) continue;
        emit({ k: "crateOpen", id: crate.id, by: a.id });
        pickups.openCrate(crate.id); // idempotent: the event handler applies it on every client too
        const kinds: LootType[] = crate.gold ? ["plate", "ammo", "armor", "gasmask"] : ["plate", "ammo", "medkit"];
        kinds.forEach((type, i) => {
          const ang = crate.id * 1.7 + i * 1.9;
          this.dropLoot(type, crate.x + Math.cos(ang) * 1.8, crate.z + Math.sin(ang) * 1.8, true);
        });
        crateOpened = true;
        break;
      }
      if (crateOpened) continue;
      for (const [id, item] of pickups.items) {
        const p = item.obj.position;
        if (Math.hypot(p.x - a.pos.x, p.z - a.pos.z) > 1.2 || Math.abs(p.y - a.pos.y) > 1.6) continue;
        if ((item.type === "armor" && a.armor >= MAX_ARMOR) || (item.type === "helmet" && a.helmet) || (item.type === "gasmask" && a.gasMask >= 12)) continue;
        if (item.type === "armor") a.armor = Math.min(MAX_ARMOR, a.armor + PLATE_ARMOR);
        if (item.type === "helmet") a.helmet = true;
        if (item.type === "gasmask") a.gasMask = 12; // auto-equip, fresh filter
        const loot = item.type;
        emit({ k: "lootDel", id });
        emit({ k: "grant", id: a.id, loot });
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
    if (teams.size <= 1 || !alive.some((a) => !a.bot)) {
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

  private updateVehicles() {
    const { vehicles, actors } = this.d;
    vehicles.forEach((v, i) => {
      const driver = actors[v.driver];
      if (driver && (!driver.alive || driver.veh !== i)) {
        v.driver = -1;
        v.speed = 0;
      }
    });
    for (const a of actors) {
      if (a.bot || !a.alive || a.veh < 0) continue;
      const v = vehicles[a.veh];
      if (!v || (v.driver >= 0 && v.driver !== a.id)) {
        a.veh = -1;
        continue;
      }
      v.driver = a.id;
      v.pos.copy(a.pos);
      v.yaw = a.yaw;
      v.speed = a.speed;
      v.sync();
      if (v.speed < 7) continue;
      for (const o of actors) {
        if (o === a || !o.alive || o.air !== GROUND || o.pos.distanceTo(a.pos) > 2) continue;
        if (this.time - (this.runOver.get(o.id) ?? -9) < 1) continue;
        this.runOver.set(o.id, this.time);
        this.damage(o, v.speed * 7, a, false, "Buggy");
      }
    }
  }

  snapshot(mt: number): Snapshot {
    const z = this.d.zone;
    return {
      mt,
      a: this.d.actors.map((a) => a.pack(mt)),
      z: [z.current.x, z.current.z, z.current.r, z.next.x, z.next.z, z.next.r, z.shrinking ? 1 : 0, z.finished ? 1 : 0, Math.max(0, z.timer)],
      v: this.d.vehicles.map((v) => [v.pos.x, v.pos.z, v.yaw, v.driver, v.speed, Math.round(v.pos.y * 100) / 100]),
      d: this.d.world.doors.map((d) => (d.open ? 1 : 0)),
    };
  }
}
