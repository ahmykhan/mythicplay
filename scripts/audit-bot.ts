// Headless verification of the bot overhaul: difficulty reaction tiers, no
// shooting through walls/smoke, AD-strafe gunfight movement, cracked->retreat
// & plate, cracked-player finish push, sniper secondary swap, tactical
// slides, LKP suppression, assault frag flush, gas-edge rotation, turn cap.
// Run: npx -y tsx scripts/audit-bot.ts   (not part of the game bundle)

const grad = { addColorStop() {} };
class FakeCanvas {
  width = 0;
  height = 0;
  getContext() {
    const self = this;
    return new Proxy({}, {
      get(_t, k) {
        if (k === "createLinearGradient" || k === "createRadialGradient") return () => grad;
        if (k === "measureText") return () => ({ width: 10 });
        if (k === "getImageData") return () => ({ data: new Uint8ClampedArray(4) });
        if (k === "createImageData") return (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h });
        if (k === "canvas") return self;
        return () => undefined;
      },
      set: () => true,
    });
  }
  toDataURL() { return "data:,"; }
}
(globalThis as Record<string, unknown>).document = { createElement: () => new FakeCanvas() };
(globalThis as Record<string, unknown>).HTMLCanvasElement = FakeCanvas;

const THREE = await import("three");
const { World } = await import("../src/game/world");
const { Actor, GROUND } = await import("../src/game/actor");
const botMod = await import("../src/game/bot");
const { Bot, skillFor } = botMod;
type BotContext = import("../src/game/bot").BotContext;
const cfgMod = await import("../src/game/config");
const { getLevel, WEAPONS } = cfgMod;
type WeaponId = import("../src/game/config").WeaponId;

const scene = new THREE.Scene();
const world = new World(scene);
const cfg = getLevel(1);

const fail: string[] = [];
const check = (name: string, cond: boolean, detail = "") => {
  if (cond) console.log(`  ok  ${name}`);
  else { fail.push(`${name} ${detail}`); console.log(`FAIL  ${name} ${detail}`); }
};

// ---------- collider helpers ----------
const W = world as unknown as {
  colliders: { t: string; minX?: number; maxX?: number; minY?: number; maxY?: number; minZ?: number; maxZ?: number; x?: number; z?: number; r?: number }[];
};
const solidAt = (x: number, y: number, z: number) => {
  for (const c of W.colliders) {
    if (c.t === "box" && x >= c.minX! && x <= c.maxX! && y >= c.minY! && y <= c.maxY! && z >= c.minZ! && z <= c.maxZ!) return true;
    if (c.t === "cyl" && c.x !== undefined && Math.hypot(x - c.x, z - c.z!) < c.r! && (c.minY === undefined || (y >= c.minY && y <= c.maxY!))) return true;
  }
  return false;
};
interface WallInfo {
  axis: "x" | "z";
  bPos: { x: number; z: number }; pPos: { x: number; z: number };
  bY: number; pY: number;
  minX: number; maxX: number; minZ: number; maxZ: number;
  open: { x: number; z: number; y: number } | null;
}
function wallSpots(w: WallInfo): { x: number; z: number; y: number } | null {
  const eyeB = new THREE.Vector3(w.bPos.x, w.bY + 1.6, w.bPos.z);
  const cands: { x: number; z: number }[] = [];
  if (w.axis === "x") {
    for (const bx of [1.2, 2.2, 3.4, 5]) for (const bz of [1.8, 3, 4.5, 6.5]) {
      cands.push({ x: w.maxX + bx, z: w.minZ - bz }, { x: w.maxX + bx, z: w.maxZ + bz });
    }
  } else {
    for (const bz of [1.2, 2.2, 3.4, 5]) for (const bx of [1.8, 3, 4.5, 6.5]) {
      cands.push({ x: w.minX - bx, z: w.maxZ + bz }, { x: w.maxX + bx, z: w.maxZ + bz });
    }
  }
  for (const c of cands) {
    const y = world.supportHeight(c.x, c.z, 500);
    if (Math.abs(y - w.bY) > 4) continue;
    if (solidAt(c.x, y + 1.2, c.z)) continue;
    if (world.lineOfSight(eyeB, new THREE.Vector3(c.x, y + 1.4, c.z))) return { ...c, y };
  }
  return null;
}
function findWall(): WallInfo | null {
  for (const c of W.colliders) {
    if (c.t !== "box") continue;
    const dx = c.maxX! - c.minX!, dz = c.maxZ! - c.minZ!, dy = c.maxY! - c.minY!;
    const axis: "x" | "z" = dx < dz ? "x" : "z";
    const thick = axis === "x" ? dx : dz;
    const wide = axis === "x" ? dz : dx;
    if (thick < 0.12 || thick > 0.7 || wide < 3 || dy < 2.4) continue;
    const zc = (c.minZ! + c.maxZ!) / 2, xc = (c.minX! + c.maxX!) / 2;
    const y = c.minY! + Math.min(1.2, dy / 2);
    const bPos = axis === "x" ? { x: c.minX! - 2.6, z: zc } : { x: xc, z: c.minZ! - 2.6 };
    const pPos = axis === "x" ? { x: c.maxX! + 2.6, z: zc } : { x: xc, z: c.maxZ! + 2.6 };
    const bY = world.supportHeight(bPos.x, bPos.z, y + 2);
    const pY = world.supportHeight(pPos.x, pPos.z, y + 2);
    if (solidAt(bPos.x, bY + 1.2, bPos.z) || solidAt(pPos.x, pY + 1.2, pPos.z)) continue;
    if (world.lineOfSight(new THREE.Vector3(bPos.x, bY + 1.6, bPos.z), new THREE.Vector3(pPos.x, pY + 1.4, pPos.z))) continue;
    const w: WallInfo = { axis, bPos, pPos, bY, pY, minX: c.minX!, maxX: c.maxX!, minZ: c.minZ!, maxZ: c.maxZ!, open: null };
    w.open = wallSpots(w);
    if (w.open) return w;
  }
  return null;
}
const wall = findWall();
check("found a LoS-blocking wall with a peek spot", !!wall);
function wallOpenSpot(w: WallInfo): { x: number; z: number; y: number } | null {
  return w.open;
}

// clear pad near a glass pane for open-ground tests
const pane = world.glass.find((p) => p.w > 1.5 && p.h > 1) ?? world.glass[0];
let GX = pane.x, GZ = pane.z;
outer: for (let ring = 3; ring <= 30; ring += 1.5) {
  for (let k = 0; k < 8; k++) {
    const ang = (k / 8) * Math.PI * 2;
    const x = pane.x + Math.cos(ang) * ring, z = pane.z + Math.sin(ang) * ring;
    const y = world.getHeight(x, z);
    if (!solidAt(x, y + 1, z) && !solidAt(x, y + 2.2, z)) { GX = x; GZ = z; break outer; }
  }
}
const GY = world.getHeight(GX, GZ);
/** Validated duel spot: clear ground at ~dist from (cx,cz) with true LoS both ways. */
function openSpot(cx: number, cz: number, dist: number): { x: number; z: number; y: number } {
  const cy = world.getHeight(cx, cz);
  const eyeA = new THREE.Vector3(cx, cy + 1.6, cz);
  for (let pass = 0; pass < 2; pass++) {
  for (let k = 0; k < 16; k++) {
    const ang = (k / 16) * Math.PI * 2;
    const x = cx + Math.cos(ang) * dist, z = cz + Math.sin(ang) * dist;
    const y = world.getHeight(x, z);
    if (Math.abs(world.supportHeight(x, z, y + 3) - y) > 0.6) continue;
    let bad = false;
    for (const h of [0.4, 1, 1.6, 2.4]) if (solidAt(x, y + h, z)) { bad = true; break; }
    if (bad) continue;
    if (!world.lineOfSight(eyeA, new THREE.Vector3(x, y + 1.4, z))) continue;
    if (pass === 0 && Math.abs(y - cy) > 1.6) continue; // flat duel ground preferred
    return { x, z, y };
  }
  }
  return { x: cx + dist, z: cz, y: world.getHeight(cx + dist, cz) };
}

// ---------- actor/bot rigs ----------
interface Rec {
  shots: { t: number; hit: boolean; head: boolean }[];
  throws: { t: number; kind: string }[];
  plates: number;
  strikes: number;
  bash: number;
}
function makeRig(kind: "grunt" | "rusher" | "sniper" | "heavy", weapon: WeaponId, speedMul = 1) {
  const botActor = new Actor({ id: 1, name: "Bot", team: 1, kind: kind as never, bot: true, peer: -1 }, weapon);
  const player = new Actor({ id: 0, name: "You", team: 0, kind: "player", bot: false, peer: 0 }, "rifle");
  for (const a of [botActor, player]) {
    a.air = GROUND;
    a.landedAt = -99;
    a.hp = 100;
    a.armor = 50;
    a.alive = true;
  }
  const rigCfg = speedMul === 1 ? cfg : { ...cfg, speed: cfg.speed * speedMul };
  const bot = new Bot(botActor, rigCfg, new THREE.Vector3(0, 0, 0), 99999);
  const rec: Rec = { shots: [], throws: [], plates: 0, strikes: 0, bash: 0 };
  let frame = 0;
  const ctx: BotContext = {
    time: 0, mt: 0, world, actors: [player, botActor],
    zone: { x: 0, z: 0, r: 400 },
    zoneNext: null, frame: 0,
    plane: new THREE.Vector3(), planeYaw: 0,
    canAttack: () => true,
    shoot: (_b, _t, hit, _d, head) => { rec.shots.push({ t: ctx.time, hit, head: !!head }); },
    train: null,
    throwNade: (_b, k) => { rec.throws.push({ t: ctx.time, kind: k }); },
    bashDoor: () => { rec.bash++; return true; },
    plateSfx: () => { rec.plates++; },
    callStrike: () => { rec.strikes++; },
  };
  const tick = (secs: number) => {
    const n = Math.max(1, Math.round(secs / 0.016));
    for (let i = 0; i < n; i++) {
      ctx.time += 0.016;
      ctx.mt = ctx.time;
      ctx.frame = frame++;
      bot.update(0.016, ctx);
    }
  };
  return { bot, botActor, player, rec, ctx, tick };
}
function place(a: Actor, x: number, z: number, y?: number) {
  a.pos.set(x, y ?? world.supportHeight(x, z, 500), z);
  a.speed = 0;
}
function faceToward(a: Actor, t: Actor) {
  a.yaw = Math.atan2(t.pos.x - a.pos.x, t.pos.z - a.pos.z);
}

// ---- 1. reaction tiers differ (casual / tactical / veteran) ----
{
  const spot = openSpot(GX, GZ, 24);
  const firstShot: Record<string, number> = {};
  for (const diff of ["casual", "tactical", "veteran"] as const) {
    const r = makeRig("grunt", "rifle");
    r.bot.skill = skillFor(diff, cfg);
    place(r.botActor, GX, GZ, GY);
    place(r.player, spot.x, spot.z, spot.y);
    faceToward(r.botActor, r.player);
    const priv = r.bot as unknown as { cooldown: number; losTimer: number };
    priv.cooldown = 0;
    priv.losTimer = 0;
    r.tick(3);
    const s = r.rec.shots[0];
    firstShot[diff] = s ? s.t : 99;
  }
  console.log(`  first-shot times: casual=${firstShot.casual.toFixed(2)}s tactical=${firstShot.tactical.toFixed(2)}s veteran=${firstShot.veteran.toFixed(2)}s`);
  check("veteran reacts fastest", firstShot.veteran < firstShot.tactical, `v=${firstShot.veteran.toFixed(2)} t=${firstShot.tactical.toFixed(2)}`);
  check("casual reacts slowest", firstShot.casual > firstShot.tactical + 0.05, `c=${firstShot.casual.toFixed(2)} t=${firstShot.tactical.toFixed(2)}`);
  check("veteran first shot is pro-quick (<0.6s)", firstShot.veteran < 0.6, `v=${firstShot.veteran.toFixed(2)}`);
}

// ---- 2. never shoots through a solid wall ----
if (wall) {
  const r = makeRig("grunt", "rifle");
  r.bot.skill = skillFor("veteran", cfg);
  place(r.botActor, wall.bPos.x, wall.bPos.z, wall.bY);
  place(r.player, wall.pPos.x, wall.pPos.z, wall.pY);
  faceToward(r.botActor, r.player);
  r.tick(2.5);
  check("zero shots through the wall (veteran)", r.rec.shots.length === 0, `shots=${r.rec.shots.length}`);
}

// ---- 3. AD-strafe: lateral movement + direction flips while trading ----
{
  const spot = openSpot(GX, GZ, 18);
  const r = makeRig("grunt", "rifle");
  r.bot.skill = skillFor("casual", cfg);
  place(r.botActor, GX, GZ, GY);
  place(r.player, spot.x, spot.z, spot.y);
  faceToward(r.botActor, r.player);
  const start = r.botActor.pos.clone();
  const axisX = start.x - r.player.pos.x, axisZ = start.z - r.player.pos.z;
  const al = Math.hypot(axisX, axisZ) || 1;
  const ux = axisX / al, uz = axisZ / al;
  let flips = 0, maxExc = 0, path = 0, prev = start.clone();
  let velSign = 0, velRun = 0;
  for (let i = 0; i < 340; i++) {
    r.tick(0.016);
    const p = r.botActor.pos;
    path += Math.hypot(p.x - prev.x, p.z - prev.z);
    const pv = ((p.x - prev.x) * -uz + (p.z - prev.z) * ux) / 0.016;
    if (Math.abs(pv) > 0.8) {
      const s = Math.sign(pv);
      if (velSign !== 0 && s !== velSign && velRun >= 4) flips++;
      if (s !== velSign) { velSign = s; velRun = 0; }
      velRun++;
    }
    const perp = (p.x - start.x) * -uz + (p.z - start.z) * ux;
    maxExc = Math.max(maxExc, Math.abs(perp));
    prev = p.clone();
  }
  console.log(`  strafe: path=${path.toFixed(1)}m maxExcursion=${maxExc.toFixed(2)}m flips=${flips} shots=${r.rec.shots.length}`);
  check("bot fought (shots fired in the duel)", r.rec.shots.length > 0);
  check("bot keeps moving while firing (no open-ground statue)", path > 3.5, `path=${path.toFixed(1)}`);
  check("bot AD-strafes laterally", maxExc > 1.2, `exc=${maxExc.toFixed(2)}`);
  check("bot flips strafe direction", flips >= 1, `flips=${flips}`);
}

// ---- 4. cracked -> smoke/disengage -> plate behind cover ----
{
  const spot = openSpot(GX, GZ, 12);
  const r = makeRig("grunt", "rifle");
  r.bot.skill = skillFor("tactical", cfg);
  place(r.botActor, GX, GZ, GY);
  place(r.player, spot.x, spot.z, spot.y);
  faceToward(r.botActor, r.player);
  faceToward(r.player, r.botActor);
  r.botActor.armor = 0;
  r.botActor.hp = 80;
  r.bot.plates = 3;
  const startD = r.botActor.pos.distanceTo(r.player.pos);
  const crackPos = r.botActor.pos.clone();
  let maxD = startD, sawPlating = false, shotsWhilePlating = 0;
  let platedPos: THREE.Vector3 | null = null;
  let platedLosBlocked = false;
  for (let i = 0; i < 700; i++) {
    r.botActor.lastHurt = Math.max(0, r.ctx.time - 0.2); // fresh damage pressure
    const before = r.rec.shots.length;
    r.tick(0.016);
    if (r.botActor.posePlating) {
      if (!platedPos) {
        platedPos = r.botActor.pos.clone();
        const pEye = new THREE.Vector3(r.player.pos.x, r.player.pos.y + 1.1, r.player.pos.z);
        const bEye = new THREE.Vector3(r.botActor.pos.x, r.botActor.pos.y + 0.95, r.botActor.pos.z);
        platedLosBlocked = !world.lineOfSight(pEye, bEye);
      }
      sawPlating = true;
      shotsWhilePlating += r.rec.shots.length - before;
    }
    maxD = Math.max(maxD, r.botActor.pos.distanceTo(r.player.pos));
  }
  const platedMoved = platedPos ? Math.hypot(platedPos.x - crackPos.x, platedPos.z - crackPos.z) : 0;
  console.log(`  retreat: armor=${r.botActor.armor} platesLeft=${r.bot.plates} platesSfx=${r.rec.plates} throws=${r.rec.throws.map((x) => x.kind).join(",")} maxDist=${maxD.toFixed(1)} (start ${startD.toFixed(1)}) shots=${r.rec.shots.length}`);
  check("bot plates up after cracking (armor restored)", r.botActor.armor > 0, `armor=${r.botActor.armor}`);
  check("bot visibly plays the plating pose", sawPlating);
  check("plate insertion SFX event fired", r.rec.plates >= 1);
  console.log(`  plated: moved=${platedMoved.toFixed(1)}m losBlocked=${platedLosBlocked}`);
  check("bot disengaged before plating (smoke / reposition / covered)", r.rec.throws.some((x) => x.kind === "smoke") || platedMoved > 1.5 || platedLosBlocked || maxD > startD + 1.5, `moved=${platedMoved.toFixed(1)} blocked=${platedLosBlocked}`);
  check("bot never fires while plating", shotsWhilePlating === 0, `shots=${shotsWhilePlating}`);
  check("bot re-engages after plating (shots fired in window)", r.rec.shots.length > 0);
}

// ---- 5. cracked player -> aggressive finish push ----
{
  const spot = openSpot(GX, GZ, 20);
  const r = makeRig("rusher", "vx45");
  r.bot.skill = skillFor("veteran", cfg);
  place(r.botActor, GX, GZ, GY);
  place(r.player, spot.x, spot.z, spot.y);
  faceToward(r.botActor, r.player);
  r.tick(0.8); // acquire
  const d0 = r.botActor.pos.distanceTo(r.player.pos);
  r.player.armor = 0;
  r.player.hp = 40;
  r.bot.onVictimCracked(r.player);
  check("push latched on the cracked player", !!(r.bot as unknown as { pushTarget: Actor | null }).pushTarget);
  r.tick(2.2);
  const d1 = r.botActor.pos.distanceTo(r.player.pos);
  console.log(`  push: ${d0.toFixed(1)}m -> ${d1.toFixed(1)}m`);
  check("breacher closes hard on a cracked player", d1 < d0 - 5, `${d0.toFixed(1)}->${d1.toFixed(1)}`);
}

// ---- 6. overwatch swaps to secondary SMG when rushed <18m, back out at range ----
{
  const near = openSpot(GX, GZ, 12);
  const far = openSpot(GX, GZ, 45);
  const r = makeRig("sniper", "sniper");
  r.bot.skill = skillFor("tactical", cfg);
  place(r.botActor, GX, GZ, GY);
  place(r.player, near.x, near.z, near.y);
  faceToward(r.botActor, r.player);
  check("sniper bot has an SMG secondary", !!r.bot.secondary && WEAPONS[r.bot.secondary].category !== "sniper", `${r.bot.secondary}`);
  r.tick(1.5);
  check("sniper swaps to secondary inside 18m", r.botActor.weapon === r.bot.secondary, `wep=${r.botActor.weapon}`);
  place(r.player, far.x, far.z, far.y);
  faceToward(r.botActor, r.player);
  r.tick(4);
  check("sniper swaps back to primary at range", r.botActor.weapon === "sniper", `wep=${r.botActor.weapon}`);
}

// ---- 7. tactical slides happen in gunfights ----
{
  const spot = openSpot(GX, GZ, 13);
  const r = makeRig("rusher", "vx45");
  r.bot.skill = skillFor("veteran", cfg);
  place(r.botActor, GX, GZ, GY);
  place(r.player, spot.x, spot.z, spot.y);
  faceToward(r.botActor, r.player);
  let slid = false;
  for (let i = 0; i < 500 && !slid; i++) {
    r.tick(0.016);
    if (r.botActor.poseSlide) slid = true;
  }
  check("breacher produces tactical slides", slid);
}

// ---- 8. LKP: suppressor keeps firing at the corner after target breaks LoS ----
if (wall) {
  const open = wallOpenSpot(wall);
  check("found a peek spot past the wall end", !!open);
  if (open) {
    const r = makeRig("grunt", "rifle", 0.12);
    r.bot.skill = skillFor("tactical", cfg);
    place(r.botActor, wall.bPos.x, wall.bPos.z, wall.bY);
    place(r.player, open.x, open.z, open.y);
    faceToward(r.botActor, r.player);
    const priv = r.bot as unknown as { cooldown: number; losTimer: number };
    priv.cooldown = 0;
    priv.losTimer = 0;
    r.tick(1.6);
    const seenShots = r.rec.shots.length;
    place(r.player, wall.pPos.x, wall.pPos.z, wall.pY); // vanish behind the wall
    (r.bot as unknown as { pairRole: string }).pairRole = "suppress";
    (r.bot as unknown as { pairTarget: Actor }).pairTarget = r.player;
    const hiddenStart = r.rec.shots.length;
    r.tick(2.2);
    console.log(`  suppression: visibleShots=${seenShots} shotsWhileHidden=${r.rec.shots.length - hiddenStart}`);
    check("bot acquired and shot the visible target", seenShots > 0);
    check("suppressor fires blind bursts at the LKP corner", r.rec.shots.length - hiddenStart >= 1);
  }
}

// ---- 9. assault frag-flushes a camper hiding >2.5s behind cover ----
if (wall) {
  const open = wallOpenSpot(wall);
  if (open) {
    const r = makeRig("grunt", "rifle", 0.08);
    r.bot.skill = skillFor("tactical", cfg);
    place(r.botActor, wall.bPos.x, wall.bPos.z, wall.bY);
    place(r.player, open.x, open.z, open.y);
    faceToward(r.botActor, r.player);
    const priv = r.bot as unknown as { cooldown: number; losTimer: number };
    priv.cooldown = 0;
    priv.losTimer = 0;
    r.tick(1.2); // spot the player, lay down LKP
    place(r.player, wall.pPos.x, wall.pPos.z, wall.pY); // duck behind the wall >2.5s
    r.tick(4.5);
    const frags = r.rec.throws.filter((x) => x.kind === "frag");
    console.log(`  frag flush throws=${JSON.stringify(r.rec.throws)}`);
    check("assault lobs a frag at the LKP after 2.5s hidden", frags.length >= 1);
  }
}

// ---- 10. gas-edge rotation picks waypoints inside the next circle ----
{
  const r = makeRig("grunt", "rifle");
  r.bot.skill = skillFor("tactical", cfg);
  place(r.botActor, GX, GZ, GY);
  r.ctx.zone = { x: GX, z: GZ, r: 160 };
  r.ctx.zoneNext = { x: GX + 90, z: GZ, r: 60 };
  (r.bot as unknown as { waitTime: number }).waitTime = 0;
  r.tick(0.8);
  const wp = (r.bot as unknown as { waypoint: THREE.Vector3 | null }).waypoint;
  const inside = wp ? Math.hypot(wp.x - (GX + 90), wp.z - GZ) < 60 : false;
  console.log(`  gas-edge waypoint=${wp ? `(${wp.x.toFixed(0)}, ${wp.z.toFixed(0)})` : "null"}`);
  check("patrol waypoint rotates into the next circle", !!wp && inside);
}

// ---- 11. turn cap: aim does not snap 180 degrees ----
{
  const spot = openSpot(GX, GZ, 10);
  const r = makeRig("grunt", "rifle");
  r.bot.skill = skillFor("tactical", cfg);
  place(r.botActor, GX, GZ, GY);
  place(r.player, spot.x, spot.z, spot.y);
  r.botActor.yaw = Math.atan2(r.player.pos.x - r.botActor.pos.x, r.player.pos.z - r.botActor.pos.z) + Math.PI;
  r.tick(0.3);
  const want = Math.atan2(r.player.pos.x - r.botActor.pos.x, r.player.pos.z - r.botActor.pos.z);
  let err = Math.abs(want - r.botActor.yaw) % (Math.PI * 2);
  if (err > Math.PI) err = Math.PI * 2 - err;
  console.log(`  turn cap: remaining error after 0.3s = ${err.toFixed(2)} rad`);
  check("yaw tracking is capped, not instant", err > 1.2, `err=${err.toFixed(2)}`);
}

console.log(fail.length ? `\nAUDIT-BOT FAIL (${fail.length})` : "\nAUDIT-BOT PASS");
if (fail.length) process.exit(1);
