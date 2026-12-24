// Headless verification of the throwable sim (props.Grenades): fuses, sticky
// follow, thermite burn, drill breach-eject through a real wall, C4/mine caps
// + remote detonation, mine trigger launch, pulse/gas/stun/flash bounce pops,
// throw-back snatch, directional threats, body bonk and glass shatter-through.
// Run: npx -y tsx scripts/audit-throwables.ts   (not part of the game bundle)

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
(globalThis as Record<string, unknown>).document = {
  createElement: () => new FakeCanvas(),
};
(globalThis as Record<string, unknown>).HTMLCanvasElement = FakeCanvas;

const THREE = await import("three");
const { World } = await import("../src/game/world");
const { Effects } = await import("../src/game/effects");
const { Grenades } = await import("../src/game/props");

const scene = new THREE.Scene();
const world = new World(scene);
const effects = new Effects(scene, (x, z) => world.getHeight(x, z));

interface Boom { kind: string; pos: THREE.Vector3; owner: number; stuckId?: number; t: number }
const booms: Boom[] = [];
const bonks: { victim: number; owner: number }[] = [];
const sticks: { kind: string; owner: number; t: number }[] = [];
const triggers: { owner: number; t: number }[] = [];
const c4Warns: { owner: number; t: number }[] = [];
let glassHits = 0;
let simT = 0;

const grenades = new Grenades(
  scene, world, effects,
  (kind, pos, owner, stuckId) => booms.push({ kind, pos: pos.clone(), owner, stuckId, t: simT }),
  () => { glassHits++; },
  {
    onBonk: (victim, _pos, owner) => bonks.push({ victim, owner }),
    onStick: (kind, _pos, owner) => sticks.push({ kind, owner, t: simT }),
    onTrigger: (_pos, owner) => triggers.push({ owner, t: simT }),
    onC4Warn: (_pos, owner) => c4Warns.push({ owner, t: simT }),
  },
);

interface FakeActor { id: number; alive: boolean; teamId: number; pos: THREE.Vector3; stanceT: number }
const actors: FakeActor[] = [];
function mkActor(id: number, teamId: number, x: number, y: number, z: number): FakeActor {
  for (let i = 0; i < id; i++) if (!actors[i]) actors[i] = { id: i, alive: false, teamId: 9, pos: new THREE.Vector3(0, -100, 0), stanceT: 0 };
  const a: FakeActor = { id, alive: true, teamId, pos: new THREE.Vector3(x, y, z), stanceT: 0 };
  actors[id] = a;
  return a;
}
grenades.bindProviders(() => actors as unknown as never[], () => []);

const fail: string[] = [];
const check = (name: string, cond: boolean, detail = "") => {
  if (cond) console.log(`  ok  ${name}`);
  else { fail.push(`${name} ${detail}`); console.log(`FAIL  ${name} ${detail}`); }
};
const step = (secs: number) => {
  const n = Math.max(1, Math.round(secs / 0.016));
  for (let i = 0; i < n; i++) { simT += 0.016; grenades.update(0.016, simT); }
};
const list = () => (grenades as unknown as { list: { kind: string; owner: number; fuse: number; pos: THREE.Vector3; gid: number }[] }).list;
const reset = () => { grenades.clear(); booms.length = 0; bonks.length = 0; sticks.length = 0; triggers.length = 0; c4Warns.length = 0; glassHits = 0; actors.length = 0; };

// ---- find a clear ground point near a glass pane (open-air test patch) ----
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
const pane = world.glass.find((p) => p.w > 1.5 && p.h > 1) ?? world.glass[0];
let GX = pane.x, GZ = pane.z;
outer: for (let ring = 3; ring <= 30; ring += 1.5) {
  for (let a = 0; a < 8; a++) {
    const ang = (a / 8) * Math.PI * 2;
    const x = pane.x + Math.cos(ang) * ring, z = pane.z + Math.sin(ang) * ring;
    const y = world.getHeight(x, z);
    if (!solidAt(x, y + 1, z) && !solidAt(x, y + 2.2, z)) { GX = x; GZ = z; break outer; }
  }
}
const GY = world.getHeight(GX, GZ);
/** Find a throw origin ~3.2 m from (cx,cz) with a clear flight lane at chest height. */
function clearLane(cx: number, cz: number, dist = 3.2) {
  for (let k = 0; k < 16; k++) {
    const ang = (k / 16) * Math.PI * 2;
    const sx = cx - Math.cos(ang) * dist, sz = cz - Math.sin(ang) * dist;
    let clear = true;
    for (let s = 0; s <= 1.01; s += 0.125) {
      const x = sx + (cx - sx) * s, z = sz + (cz - sz) * s;
      if (solidAt(x, world.getHeight(x, z) + 1.3, z)) { clear = false; break; }
    }
    if (clear) return { x: sx, z: sz, dx: Math.cos(ang), dz: Math.sin(ang) };
  }
  return { x: cx - dist, z: cz, dx: 1, dz: 0 };
}
console.log(`audit pad: glass pane at (${pane.x.toFixed(1)}, ${pane.y.toFixed(1)}, ${pane.z.toFixed(1)}) axis=${pane.axis}; ground (${GX.toFixed(1)}, ${GY.toFixed(2)}, ${GZ.toFixed(1)})`);

// ---- 1. default fuses per kind ----
reset();
const fuseExpect: [string, number][] = [
  ["frag", 3], ["sticky", 3.2], ["thermite", 4], ["drill", 5], ["c4", 999], ["mine", 30],
  ["smoke", 2], ["flash", 2.5], ["stun", 2.5], ["pulse", 2.5], ["gas", 2.5],
];
for (const [kind, fuse] of fuseExpect) {
  grenades.add(0, kind as never, [GX, GY + 1, GZ], [0, 0, 0]);
  const g = list().find((x) => x.kind === kind);
  check(`default fuse ${kind} = ${fuse}s`, !!g && Math.abs(g.fuse - fuse) < 0.01, `got ${g?.fuse}`);
}
reset();

// ---- 2. frag with a cooked-style override detonates on time ----
{
  const t0 = simT;
  grenades.add(0, "frag", [GX, GY + 1.5, GZ], [0, 0, 0], 0.3);
  step(0.6);
  const b = booms.find((x) => x.kind === "frag");
  check("frag override fuse 0.3s detonates", !!b && b.t - t0 >= 0.25 && b.t - t0 <= 0.55, `t=${b ? (b.t - t0).toFixed(2) : "none"}`);
}
reset();

// ---- 3. sticky charge sticks to a moving actor and follows ----
{
  const victim = mkActor(7, 1, GX, GY, GZ);
  mkActor(0, 0, GX - 6, GY, GZ);
  const lane = clearLane(GX, GZ);
  grenades.add(0, "sticky", [lane.x, GY + 1.35, lane.z], [lane.dx * 20, 1.2, lane.dz * 20]);
  step(0.5);
  check("sticky sticks to actor", sticks.some((s) => s.kind === "sticky" && s.owner === 0));
  const before = list()[0]?.pos.clone();
  victim.pos.x += 2.5;
  step(0.12);
  const after = list()[0]?.pos;
  check("sticky follows the carrier", !!before && !!after && Math.abs(after.x - before.x - 2.5) < 0.35, `dx=${before && after ? (after.x - before.x).toFixed(2) : "?"}`);
  step(2.2);
  const b = booms.find((x) => x.kind === "sticky");
  check("sticky detonates on carrier (stuckId)", !!b && b.stuckId === 7, `stuckId=${b?.stuckId}`);
}
reset();

// ---- 4. thermite sticks to the floor and burns 5.5 s ----
{
  grenades.add(0, "thermite", [GX, GY + 1.2, GZ], [1.5, -1, 0]);
  step(0.8);
  check("thermite sticks (burn starts)", sticks.some((s) => s.kind === "thermite") && grenades.activeBurns().length > 0);
  check("thermite burn-start boom fires at stick (host zone event)", booms.some((b) => b.kind === "thermite"));
  const stickT = sticks[0]?.t ?? simT;
  step(3);
  check("thermite still burning at +3s", grenades.activeBurns().length > 0 && list().some((g) => g.kind === "thermite"));
  step(3.2);
  check("thermite rod consumed ~5.5s after stick", !list().some((g) => g.kind === "thermite") && grenades.activeBurns().length === 0, `dt=${(simT - stickT).toFixed(2)}`);
  check("no second thermite boom at burn end", booms.filter((b) => b.kind === "thermite").length === 1);
}
reset();

// ---- 5. breach drill punches through a real wall and ejects a frag behind it ----
{
  let wall: { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number; axis: "x" | "z" } | null = null;
  for (const c of W.colliders) {
    if (c.t !== "box") continue;
    const dx = c.maxX! - c.minX!, dz = c.maxZ! - c.minZ!, dy = c.maxY! - c.minY!;
    const axis: "x" | "z" = dx < dz ? "x" : "z";
    const thick = axis === "x" ? dx : dz;
    const wide = axis === "x" ? dz : dx;
    if (thick < 0.12 || thick > 0.7 || wide < 2.2 || dy < 2.2) continue;
    const zc = (c.minZ! + c.maxZ!) / 2, xc = (c.minX! + c.maxX!) / 2;
    const midY = c.minY! + Math.min(1.4, dy / 2);
    // throw from the -axis face; eject must land clear on the +axis side
    const land = axis === "x" ? { x: c.maxX! + 1.6, y: midY, z: zc } : { x: xc, y: midY, z: c.maxZ! + 1.6 };
    if (solidAt(land.x, land.y, land.z)) continue;
    wall = { minX: c.minX!, maxX: c.maxX!, minY: c.minY!, maxY: c.maxY!, minZ: c.minZ!, maxZ: c.maxZ!, axis };
    break;
  }
  check("found a thin wall for the drill test", !!wall);
  if (wall) {
    const zc = (wall.minZ + wall.maxZ) / 2, xc = (wall.minX + wall.maxX) / 2;
    const midY = wall.minY + Math.min(1.4, (wall.maxY - wall.minY) / 2);
    const from: [number, number, number] = wall.axis === "x" ? [wall.minX - 2.4, midY, zc] : [xc, midY, wall.minZ - 2.4];
    const vel: [number, number, number] = wall.axis === "x" ? [11, 0.4, 0] : [0, 0.4, 11];
    const drillGid = grenades.add(3, "drill", from, vel);
    check("drill placed", drillGid >= 0);
    step(2.2);
    check("drill stuck + burrowed (stick hook)", sticks.some((s) => s.kind === "drill"));
    const frag = list().find((g) => g.kind === "frag");
    const beyond = frag && (wall.axis === "x" ? frag.pos.x > wall.maxX + 0.5 : frag.pos.z > wall.maxZ + 0.5);
    check("ejected frag emerges on the far side", !!beyond, frag ? `at (${frag.pos.x.toFixed(1)}, ${frag.pos.z.toFixed(1)})` : "no frag");
    step(1.2);
    check("ejected frag detonates 0.8s later", booms.some((b) => b.kind === "frag" && b.owner === 3));
  }
}
reset();

// ---- 6. C4: max 2 placed, remote detonation with the 0.35 s chirp ----
{
  const a = grenades.add(0, "c4", [GX, GY + 0.6, GZ], [0.5, -0.5, 0]);
  const bId = grenades.add(0, "c4", [GX + 1, GY + 0.6, GZ], [0.5, -0.5, 0]);
  const cId = grenades.add(0, "c4", [GX + 2, GY + 0.6, GZ], [0.5, -0.5, 0]);
  step(0.7);
  check("C4 sticks to ground", grenades.countLive(0, "c4") === 2, `live=${grenades.countLive(0, "c4")}`);
  check("third C4 placement refused (cap 2)", a >= 0 && bId >= 0 && cId === -1, `ids ${a},${bId},${cId}`);
  const t0 = simT;
  grenades.detonateC4(0);
  check("detonateC4 fires the warning chirp hook", c4Warns.some((w) => w.owner === 0));
  step(0.8);
  const det = booms.filter((x) => x.kind === "c4");
  check("C4 detonates after the 0.35s chirp", det.length >= 2 && det[0].t - t0 >= 0.3 && det[0].t - t0 <= 0.6, `n=${det.length} dt=${det[0] ? (det[0].t - t0).toFixed(2) : "?"}`);
}
reset();

// ---- 7. spring mine: arms, ignores distant actors, launches + blasts up close ----
{
  mkActor(0, 0, GX, GY, GZ);
  const far = mkActor(5, 1, GX + 14, GY, GZ);
  grenades.add(0, "mine", [GX, GY + 0.5, GZ], [0.5, -0.5, 0.5]);
  step(0.8); // lands + arms (0.5 s)
  check("mine stays quiet with enemy 14 m away", triggers.length === 0);
  far.pos.set(GX + 1.2, GY, GZ);
  step(0.3);
  check("mine trigger click inside 3.0 m", triggers.some((x) => x.owner === 0));
  step(0.9);
  const b = booms.find((x) => x.kind === "mine");
  check("mine launches and detonates", !!b && b.owner === 0, b ? `at y=${b.pos.y.toFixed(2)} (ground ${GY.toFixed(2)})` : "no boom");
  check("mine blast happens above the plate (~1.1 m leap)", !!b && b.pos.y > GY + 0.6);
}
reset();

// ---- 8. pulse scan pops on first bounce; gas pops on impact ----
{
  grenades.add(0, "pulse", [GX, GY + 1.6, GZ], [2, -1, 0]);
  step(1.4);
  check("pulse pops shortly after first bounce", booms.some((b) => b.kind === "pulse"));
  reset();
  grenades.add(0, "gas", [GX, GY + 1.6, GZ], [3, -0.5, 0]);
  step(1.6);
  check("tear gas pops on impact", booms.some((b) => b.kind === "gas"));
}
reset();

// ---- 9. stun/flash: not instant — they cook until after the first bounce ----
for (const [kind, fuseAfterBounce] of [["stun", 0.9], ["flash", 1.1]] as [string, number][]) {
  const t0 = simT;
  grenades.add(0, kind as never, [GX, GY + 2.2, GZ], [4, 0, 0]);
  step(0.35);
  check(`${kind} does not pop before its bounce fuse`, !booms.some((b) => b.kind === kind));
  step(2.4);
  const b = booms.find((x) => x.kind === kind);
  check(`${kind} pops ~${fuseAfterBounce}s after bounce`, !!b && b.t - t0 > fuseAfterBounce * 0.7 && b.t - t0 < fuseAfterBounce + 1.8, `dt=${b ? (b.t - t0).toFixed(2) : "none"}`);
  reset();
}

// ---- 10. smoke regression: 2 s fuse pop still works ----
{
  grenades.add(0, "smoke", [GX, GY + 1.5, GZ], [1, 0, 0]);
  step(2.6);
  check("smoke still pops at 2s", booms.some((b) => b.kind === "smoke"));
}
reset();

// ---- 11. throw-back: enemy frag in reach, ownership + fuse reset ----
{
  const me = mkActor(0, 0, GX, GY, GZ);
  mkActor(1, 1, GX + 8, GY, GZ);
  const gid = grenades.add(1, "frag", [GX + 1.5, GY + 0.8, GZ], [0, 0, 0], 2.5);
  check("enemy frag within 2.4 m is throwable-back", grenades.findThrowback(me.pos, 0) === gid);
  const ownGid = grenades.add(0, "frag", [GX - 1, GY + 0.8, GZ], [0, 0, 0], 3);
  check("own frag is not a throw-back target", grenades.findThrowback(me.pos, 0) === gid);
  grenades.applyThrowback(gid, 0, [6, 3, 0], 1.2);
  const back = grenades.liveFrags().find((f) => f.gid === gid);
  check("throw-back resets owner + >=1.2s fuse", !!back && back.owner === 0 && back.fuse >= 1.19, `owner=${back?.owner} fuse=${back?.fuse?.toFixed(2)}`);
  void ownGid;
}
reset();

// ---- 12. directional threats: enemy-only, range-gated, lethal flag by distance ----
{
  const me = mkActor(0, 0, GX, GY, GZ);
  mkActor(1, 1, GX + 8, GY, GZ);
  mkActor(2, 0, GX - 8, GY, GZ);
  grenades.add(1, "frag", [GX, GY + 0.8, GZ + 3], [0, 0, 0], 3); // 3 m ahead of yaw 0 (+Z): lethal range
  grenades.add(2, "frag", [GX, GY + 0.8, GZ - 2], [0, 0, 0], 3); // friendly behind: excluded
  grenades.add(1, "frag", [GX + 15, GY + 0.8, GZ], [0, 0, 0], 3); // too far: excluded
  const threats = grenades.threatsFor(me.pos, 0, 0);
  check("threat orbit lists the close enemy frag as lethal", threats.length === 1 && threats[0].lethal, JSON.stringify(threats));
  check("threat dead ahead (ang ~ 0)", threats.length === 1 && Math.abs(threats[0].ang) < 0.2, `ang=${threats[0]?.ang?.toFixed(2)}`);
}
reset();

// ---- 13. direct body impact bonks (15 dmg path) without sticking a frag ----
{
  mkActor(9, 1, GX, GY, GZ);
  const lane = clearLane(GX, GZ, 4);
  grenades.add(0, "frag", [lane.x, GY + 1.3, lane.z], [lane.dx * 18, 1.6, lane.dz * 18]);
  step(0.5);
  check("frag body impact fires bonk hook", bonks.some((b) => b.victim === 9 && b.owner === 0), JSON.stringify(bonks));
}
reset();

// ---- 14. glass shatters and the frag continues through ----
{
  const p = pane;
  const along = p.axis === "x" ? ([0, 0, 1] as const) : ([1, 0, 0] as const);
  const from: [number, number, number] = [p.x - along[0] * 3, p.y, p.z - along[2] * 3];
  const vel: [number, number, number] = [along[0] * 16, 0.4, along[2] * 16];
  grenades.add(0, "frag", from, vel, 2.5);
  step(0.7);
  check("frag shatters the pane (onGlass)", glassHits > 0, `hits=${glassHits}`);
  const g = list()[0];
  const beyond = g && (along[0] ? g.pos.x > p.x + 0.4 : g.pos.z > p.z + 0.4);
  check("frag carries through the window", !!beyond, g ? `at (${g.pos.x.toFixed(1)}, ${g.pos.z.toFixed(1)}) pane (${p.x.toFixed(1)}, ${p.z.toFixed(1)})` : "gone");
}
reset();

// ---- 15. owner-scoped gids never collide across throwers ----
{
  const g1 = grenades.allocGid(1), g2 = grenades.allocGid(2), g1b = grenades.allocGid(1);
  check("allocGid owner-scoped + unique", g1 !== g2 && g1 !== g1b && g1 > 0 && g2 > 2000000, `${g1},${g2},${g1b}`);
}

console.log(fail.length ? `\nAUDIT-THROWABLES FAIL (${fail.length})` : "\nAUDIT-THROWABLES PASS");
if (fail.length) process.exit(1);
