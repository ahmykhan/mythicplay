// Headless verification of the KRASNOV VALLEY map + map switching: builds the
// real World on both maps with a stubbed canvas, audits geography (dam,
// river, broadcast hill, rim), the 4 vehicle bridges, the rail loop + station
// pad, spatial-grid/culler/instancing behaviour, zone + flight scaling, and
// clean disposal when switching back to Sector 04.
// Run: npx -y tsx scripts/audit-krasnov.ts   (not part of the game bundle)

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
const worldMod = await import("../src/game/world");
const { World, WATER_Y } = worldMod;
const { KRASNOV_DEF, SECTOR04_DEF, mapDef } = await import("../src/game/mapDef");
const kras = await import("../src/game/maps/krasnovValley");
const { SpatialGrid, ChunkCuller, EXTERIOR_CULL_DIST, INTERIOR_DETAIL_CULL_DIST } = await import("../src/game/spatialWorld");
const { makeFlight, planeAt, speedOf, jumpWindow } = await import("../src/game/flight");
const { Zone } = await import("../src/game/zone");
const { mulberry32 } = await import("../src/game/utils");
const { Actor } = await import("../src/game/actor");
const { TrainRig } = await import("../src/game/train");
const { spawnVehicle } = await import("../src/game/vehicles");

const fail: string[] = [];
const note: string[] = [];
const check = (name: string, ok: boolean, extra = "") => {
  if (ok) note.push(`ok ${name} ${extra}`);
  else fail.push(`FAIL ${name} ${extra}`);
};

// ---------------------------------------------------------------- sector 04 baseline
{
  const scene = new THREE.Scene();
  const w04 = new World(scene);
  check("sector04 pois", w04.pois.length === 10, `n=${w04.pois.length}`);
  check("sector04 play radius", worldMod.PLAY_RADIUS === 255, `r=${worldMod.PLAY_RADIUS}`);
  w04.dispose(scene);
  check("sector04 dispose empties scene", scene.children.length === 0, `children=${scene.children.length}`);
}

// ---------------------------------------------------------------- spatial engine units
{
  type B = { minX: number; maxX: number; minZ: number; maxZ: number };
  const grid = new SpatialGrid<B>(40, (b) => b);
  const a: B = { minX: 0, maxX: 10, minZ: 0, maxZ: 10 };
  const b: B = { minX: 100, maxX: 110, minZ: 100, maxZ: 110 };
  grid.insert(a);
  grid.insert(b);
  const out = new Set<B>();
  grid.queryNearby(5, 5, 10, out);
  check("spatial grid nearby hit", out.has(a) && !out.has(b));
  out.clear();
  grid.queryNearby(105, 105, 8, out);
  check("spatial grid far hit", out.has(b) && !out.has(a));
  check("spatial cell = 40m", grid.cellSize === 40);

  const culler = new ChunkCuller();
  const ext = new THREE.Object3D();
  const int = new THREE.Object3D();
  culler.register(ext, "exterior", 0, 0, 20);
  culler.register(int, "interiorDetailChunk", 0, 0, 20);
  culler.update(400, 0);
  check("exterior visible @400m", ext.visible === true);
  check("interior hidden @400m", int.visible === false);
  culler.update(60, 0);
  check("interior visible @60m", int.visible === true);
  culler.update(700, 0);
  check("exterior hidden @700m", ext.visible === false);
  check("cull distances", EXTERIOR_CULL_DIST === 550 && INTERIOR_DETAIL_CULL_DIST === 110);
}

// ---------------------------------------------------------------- krasnov world
const scene = new THREE.Scene();
const t0 = Date.now();
const world = new World(scene, "krasnov_valley");
const buildMs = Date.now() - t0;
const colCount = world.colliders.length;
const chunkCount = world.chunkCuller.size;
const worldGeometries = new Set<THREE.BufferGeometry>();
world.group.traverse((o) => { if (o instanceof THREE.Mesh) worldGeometries.add(o.geometry); });

const EXPECTED_POIS = [
  "HYDRO DAM", "GARRISON BASE", "QUARRY", "AIRFIELD", "MEGA DEPOT", "CENTRAL PLAZA",
  "BROADCAST HILL", "STADIUM", "STORAGE YARD", "GRAND STATION", "CARGO PORT", "RIVERFRONT VILLAS",
];
check("krasnov pois exact", JSON.stringify(world.pois.map((p) => p.name)) === JSON.stringify(EXPECTED_POIS),
  world.pois.map((p) => p.name).join("|"));
check("krasnov play radius", worldMod.PLAY_RADIUS === 540, `r=${worldMod.PLAY_RADIUS}`);
check("krasnov dims", world.half === 600 && world.mapCanvas.width === 1200, `half=${world.half} canvas=${world.mapCanvas.width}`);
check("colliders big", world.colliders.length > 2500, `n=${world.colliders.length}`);
check("world geometry budget", worldGeometries.size < 250, `GEO=${worldGeometries.size}`);

// geography
const damH = world.getHeight(-90, -420);
check("dam pad elevated", damH > 24 && damH < 36, `h=${damH.toFixed(1)}`);
const resH = world.getHeight(-90, -475);
check("reservoir shelf", resH > 20 && resH < 26.5, `h=${resH.toFixed(1)}`);
const riverPt = kras.RIVER_SAMPLES[Math.floor(kras.RIVER_SAMPLES.length * 0.55)];
const riverH = world.getHeight(riverPt.x, riverPt.z);
check("riverbed below water", riverH < WATER_Y, `at (${riverPt.x.toFixed(0)},${riverPt.z.toFixed(0)}) h=${riverH.toFixed(1)}`);
const hillH = world.getHeight(-230, -210);
check("broadcast hill", hillH > 12, `h=${hillH.toFixed(1)}`);
const rimH = world.getHeight(0, 565);
const shoreH = world.getHeight(0, 598);
check("rim crest then shore fall", rimH > shoreH + 4, `rim=${rimH.toFixed(1)} shore=${shoreH.toFixed(1)}`);
const portH = world.getHeight(285, 425);
check("port pad", portH > -0.5 && portH < 3, `h=${portH.toFixed(1)}`);

// bridges: deck stands over the channel at each vehicle crossing
for (const b of KRASNOV_DEF.vehicleBridges ?? []) {
  const bed = world.getHeight(b.x, b.z);
  let sup = -Infinity;
  for (let y = bed; y < bed + 34; y += 2) sup = Math.max(sup, world.supportHeight(b.x, b.z, y));
  check(`bridge deck @(${b.x},${b.z})`, sup > bed + 1.5, `deck-support=${sup.toFixed(1)} bed=${bed.toFixed(1)}`);
}
// walkable deck surface near plaza bridge (support at foot level)
const plazaSup = world.supportHeight(42, 32, world.getHeight(42, 32) + 3);
check("plaza bridge walkable", plazaSup > world.getHeight(42, 32) + 1, `sup=${plazaSup.toFixed(1)}`);

// rail loop + station pad
const rail = world.railPath;
check("rail loop length", rail.length > 2800, `len=${rail.length.toFixed(0)}m`);
const sp = rail.stationPoint;
check("station point", Math.hypot(sp.x - 230, sp.z - 300) < 4, `at (${sp.x.toFixed(1)},${sp.z.toFixed(1)})`);
check("station pad level", Math.abs(world.getHeight(sp.x, sp.z) - (sp.y - 0.6)) < 1.2,
  `terrain=${world.getHeight(sp.x, sp.z).toFixed(1)} railY=${sp.y.toFixed(1)}`);

// chunk culler populated with interior tier entries
const cullerAny = world.chunkCuller as unknown as { entries: { tier: string }[] };
const tiers = new Set(cullerAny.entries.map((e) => e.tier));
check("chunk culler tiers", world.chunkCuller.size > 10 && tiers.has("exterior") && tiers.has("interiorDetailChunk"),
  `chunks=${world.chunkCuller.size} tiers=${[...tiers].join(",")}`);

// instancing
check("containers instanced", world.propRegistry.instanceCount("container") > 100,
  `n=${world.propRegistry.instanceCount("container")}`);
check("guard posts instanced", world.propRegistry.instanceCount("guardPost") > 800,
  `n=${world.propRegistry.instanceCount("guardPost")}`);

// traversal assets
const balloons = world.zips.filter((z) => z.kind === "balloon").length;
const ascenders = world.zips.filter((z) => z.kind === "ascender").length;
check("balloons x6", balloons === 6 && world.balloons.length === 6, `zips=${balloons} state=${world.balloons.length}`);
check("ascenders x9", ascenders === 9, `n=${ascenders}`);
check("vehicle spots", (KRASNOV_DEF.vehicleSpots ?? []).length >= 18, `n=${(KRASNOV_DEF.vehicleSpots ?? []).length}`);
check("buy stations", (KRASNOV_DEF.buyStations ?? []).length === 14, `n=${(KRASNOV_DEF.buyStations ?? []).length}`);

// Full in-match geometry budget: world + rail consist + all vehicles + bot roster + player.
const train = new TrainRig(world.railPath, scene);
const vehicles = world.def.vehicleSpots!.map((spot) => spawnVehicle(scene, world, spot.kind, spot.x, spot.z, spot.yaw));
const botKinds = ["grunt", "rusher", "sniper", "heavy"] as const;
const bots = Array.from({ length: world.def.botDefault }, (_, i) => new Actor({
  id: i + 1, name: `Bot-${i + 1}`, team: 1, kind: botKinds[i % botKinds.length], bot: true, peer: -1,
}, "rifle"));
const player = new Actor({ id: 0, name: "Player", team: 0, kind: "player", bot: false, peer: 0 }, "rifle");
for (const actor of [...bots, player]) scene.add(actor.soldier.root, actor.chute, actor.trail);
const matchGeometries = new Set<THREE.BufferGeometry>();
scene.traverse((o) => { if (o instanceof THREE.Mesh) matchGeometries.add(o.geometry); });
check("in-match geometry budget", matchGeometries.size < 320,
  `GEO=${matchGeometries.size} bots=${bots.length} vehicles=${vehicles.length} trainCars=${train.groups.length}`);
for (const actor of [...bots, player]) scene.remove(actor.soldier.root, actor.chute, actor.trail);
for (const vehicle of vehicles) scene.remove(vehicle.mesh);
for (const group of train.groups) scene.remove(group);

// zone + flight scaling
{
  const zone = new Zone(new THREE.Scene(), KRASNOV_DEF.zonePhases);
  check("zone start radius", zone.current.r === 540, `r=${zone.current.r}`);
  check("zone phases scaled", KRASNOV_DEF.zonePhases[0].r === 365 && KRASNOV_DEF.zonePhases.at(-1)?.r === 14);
}
{
  const f = makeFlight(mulberry32(7), KRASNOV_DEF.flight);
  const pos = planeAt(f, 0, new THREE.Vector3());
  check("plane altitude 185", Math.abs(pos.y - 185) < 0.01, `y=${pos.y}`);
  check("plane speed 46", speedOf(f) === 46);
  const [w0, w1] = jumpWindow(f);
  check("jump window spans island", w1 - w0 > 20, `window=${(w1 - w0).toFixed(1)}s`);
  const f04 = makeFlight(mulberry32(7), SECTOR04_DEF.flight);
  check("sector04 flight defaults", speedOf(f04) === 40 && Math.abs(planeAt(f04, 0, new THREE.Vector3()).y - 128) < 0.01);
}
check("mapDef registry", mapDef("krasnov_valley") === KRASNOV_DEF && mapDef(undefined) === SECTOR04_DEF);
check("bot defaults", KRASNOV_DEF.botDefault === 36 && SECTOR04_DEF.botDefault === 10);

// support/collision sanity at street level (plaza pad)
{
  const sup = world.supportHeight(-10, 30, world.getHeight(-10, 30) + 2);
  check("plaza support sane", Math.abs(sup - world.getHeight(-10, 30)) < 2.5, `sup=${sup.toFixed(1)}`);
}

// doorway clearance: no prop collider intrudes on any door portal
{
  const doorProps = world.doorwayBlockers.filter((b) => !b.structural);
  check("doorway clearance", doorProps.length === 0,
    `portals=${world.doorPortals.length} propBlockers=${doorProps.length} structural=${world.doorwayStructural}` +
    (doorProps[0] ? ` first=(${doorProps[0].px.toFixed(1)},${doorProps[0].pz.toFixed(1)})` : ""));
}

// ---------------------------------------------------------------- stadium walkability
{
  const W = world as unknown as { queryColliders(x0: number, z0: number, x1: number, z1: number): Set<Record<string, unknown>> };
  const sp = world.pois.find((p) => p.name === "STADIUM")!;
  const sbase = world.getHeight(sp.x, sp.z);
  const atS = (r: number, phi: number) => ({ x: sp.x + Math.cos(phi) * r, z: sp.z + Math.sin(phi) * r });
  type SC = { t: string; minX?: number; maxX?: number; minY?: number; maxY?: number; minZ?: number; maxZ?: number; x?: number; z?: number; r?: number };
  // player capsule (r=0.42) overlap test; cyl lips ≤0.35 above feet count as floor (step-up)
  const blockedAt = (x: number, z: number, feet: number): string[] => {
    const hits: string[] = [];
    for (const c of W.queryColliders(x - 1.4, z - 1.4, x + 1.4, z + 1.4) as unknown as Set<SC>) {
      if (c.maxY! <= feet + 0.05 || c.minY! >= feet + 1.7) continue;
      if (c.t === "box") {
        const dx = Math.max(c.minX!, Math.min(c.maxX!, x)), dz = Math.max(c.minZ!, Math.min(c.maxZ!, z));
        if (Math.hypot(x - dx, z - dz) < 0.42) hits.push(`box rel(${(((c.minX! + c.maxX!) / 2 - sp.x)).toFixed(1)},${(((c.minZ! + c.maxZ!) / 2 - sp.z)).toFixed(1)})`);
      } else if (c.t === "cyl") {
        if (c.maxY! - feet < 0.35) continue;
        if (Math.hypot(x - c.x!, z - c.z!) < c.r! + 0.42) hits.push(`cyl r${c.r}`);
      }
    }
    return hits;
  };
  const faceDist = (deg: number) => 32.05 / Math.cos((((deg + 22.5) % 45) - 22.5) * Math.PI / 180);

  // 1. exterior hug: ring at 0.9 m surface distance from the visible face, 360°
  {
    let feet = sbase + 0.2; let bad: string[] = [];
    for (let deg = 0; deg < 360; deg++) {
      const { x, z } = atS(faceDist(deg) + 0.42 + 0.9, (deg * Math.PI) / 180);
      feet = world.supportHeight(x, z, feet + 1);
      const b = blockedAt(x, z, feet);
      if (b.length) bad.push(`@${deg}° ${b[0]}`);
    }
    check("stadium exterior hug ring clear", bad.length === 0, `${bad.length} blocked ${bad.slice(0, 3).join("; ")}`);
  }
  // 2. tunnel pass-through: outside apron -> concourse -> pitch along each axis
  for (const [nm, dx, dz] of [["+X", 1, 0], ["-X", -1, 0], ["+Z", 0, 1], ["-Z", 0, -1]] as const) {
    let feet = sbase + 0.2; const bad: string[] = [];
    for (let r = 40; r >= 17.6; r -= 0.5) {
      const x = sp.x + dx * r, z = sp.z + dz * r;
      feet = world.sampleFloorAndCeiling(x, z, feet).floor;
      const b = blockedAt(x, z, feet);
      if (b.length) bad.push(`r=${r.toFixed(1)} ${b[0]}`);
    }
    check(`stadium tunnel ${nm} walkthrough`, bad.length === 0, `${bad.length} blocked ${bad.slice(0, 3).join("; ")}`);
  }
  // 3. interior concourse ring (r=28.8): full 360° at ground level, steps ≤0.65
  {
    let feet = sbase + 0.2; let prev: number | null = null; let maxStep = 0; const bad: string[] = [];
    for (let deg = 0; deg < 360; deg++) {
      const { x, z } = atS(28.8, (deg * Math.PI) / 180);
      const fl = world.sampleFloorAndCeiling(x, z, feet).floor;
      if (prev !== null) maxStep = Math.max(maxStep, Math.abs(fl - prev));
      prev = fl; feet = fl;
      const b = blockedAt(x, z, feet);
      if (b.length) bad.push(`@${deg}° ${b[0]}`);
    }
    check("stadium concourse ring walkable", bad.length === 0 && maxStep <= 0.65,
      `${bad.length} blocked (maxStep=${maxStep.toFixed(2)}) ${bad.slice(0, 3).join("; ")}`);
  }
  // 3b. kiosk counters: vaultable rise + headroom, collider top == visual top (1.2 m)
  {
    const bad: string[] = [];
    for (let k = 0; k < 8; k++) {
      const phi = (k * Math.PI) / 4 + Math.PI / 8;
      const sx = sp.x + Math.cos(phi) * 29.3, sz = sp.z + Math.sin(phi) * 29.3;
      const hit = world.raycastHit(new THREE.Vector3(sx, sbase + 0.55, sz), new THREE.Vector3(Math.cos(phi), 0, Math.sin(phi)), 1.8);
      const rise = hit ? hit.top - sbase : -1;
      const head = hit ? world.hasHeadroom(sx + Math.cos(phi) * (hit.t + 0.35), sz + Math.sin(phi) * (hit.t + 0.35), sbase + rise) : false;
      if (!hit || rise < 0.35 || rise > 1.55 || !head) bad.push(`k${k} rise=${rise.toFixed(2)} head=${head}`);
      // ground-started collider top over the counter centre must not exceed
      // the visual top (the rim slab overhead is a separate structure)
      const kx = sp.x + Math.cos(phi) * 30.5, kz = sp.z + Math.sin(phi) * 30.5;
      let top = -Infinity;
      for (const c of W.queryColliders(kx - 0.3, kz - 0.3, kx + 0.3, kz + 0.3) as unknown as Set<SC>) {
        if (c.t === "box" && c.minY! < sbase + 0.5 && kx > c.minX! && kx < c.maxX! && kz > c.minZ! && kz < c.maxZ!) top = Math.max(top, c.maxY!);
      }
      if (top > sbase + 1.3) bad.push(`k${k} colliderTop=${(top - sbase).toFixed(2)}`);
    }
    check("stadium kiosks vaultable, tops tight", bad.length === 0, bad.slice(0, 3).join("; "));
  }
  // 3c. rim walkway + canyon climb
  {
    let rimOk = true;
    for (let k = 0; k < 16; k++) {
      const { x, z } = atS(29.15, ((11.25 + k * 22.5) * Math.PI) / 180);
      if (world.supportHeight(x, z, sbase + 7.6) < sbase + 6.8) rimOk = false;
    }
    let feet = sbase + 0.2;
    for (let r = 17.8; r <= 30.5; r += 0.5) feet = world.sampleFloorAndCeiling(sp.x + r, sp.z, feet).floor;
    check("stadium rim slab + canyon climb", rimOk && feet >= sbase + 6.8, `rimOk=${rimOk} endFeet=${(feet - sbase).toFixed(2)}`);
  }
  // 4. road approach: outside the shell, smoothed profile has no jumps/jerk,
  //    and never dips below the terrain it rides on
  {
    const line = kras.KRASNOV_ROAD_LINES.find((l) => l.some(([x, z]) => x === 225 && z === -60))!;
    const hs: number[] = []; let minR = Infinity;
    for (let i = 0; i < line.length - 1; i++) {
      const [ax, az] = line[i], [bx, bz] = line[i + 1];
      const len = Math.hypot(bx - ax, bz - az);
      for (let d = i === 0 ? 0 : 2; d <= len; d += 2) {
        const x = ax + ((bx - ax) * d) / len, z = az + ((bz - az) * d) / len;
        hs.push(world.getHeight(x, z));
        minR = Math.min(minR, Math.hypot(x - sp.x, z - sp.z));
      }
    }
    const lift = 0.17;
    let prof = hs.map((h) => h + lift);
    for (let pass = 0; pass < 2; pass++) {
      prof = prof.map((y, i) => 0.25 * prof[Math.max(0, i - 1)] + 0.5 * y + 0.25 * prof[Math.min(prof.length - 1, i + 1)]);
    }
    prof = prof.map((y, i) => Math.max(y, hs[i] + lift - 0.04));
    let maxStep = 0, maxJerk = 0, minAbove = Infinity;
    for (let i = 1; i < prof.length; i++) {
      maxStep = Math.max(maxStep, Math.abs(prof[i] - prof[i - 1]));
      if (i > 1) maxJerk = Math.max(maxJerk, Math.abs(prof[i] - 2 * prof[i - 1] + prof[i - 2]));
      minAbove = Math.min(minAbove, prof[i] - hs[i]);
    }
    check("stadium road outside shell", minR >= 36, `minR=${minR.toFixed(1)}`);
    check("stadium road profile smooth + above terrain",
      maxStep <= 0.45 && maxJerk <= 0.18 && minAbove >= lift - 0.04 - 0.001,
      `maxStep=${maxStep.toFixed(2)} maxJerk=${maxJerk.toFixed(2)} minAbove=${minAbove.toFixed(2)}`);
  }
}

// dispose + switch back to sector 04 (module constants must restore)
const beforeChildren = scene.children.length;
world.dispose(scene);
check("krasnov dispose empties scene", scene.children.length === 0, `before=${beforeChildren}`);
{
  const scene2 = new THREE.Scene();
  const w2 = new World(scene2);
  check("sector04 restored after switch", w2.pois.length === 10 && worldMod.PLAY_RADIUS === 255 && w2.half === 300,
    `pois=${w2.pois.length} r=${worldMod.PLAY_RADIUS} half=${w2.half}`);
  w2.dispose(scene2);
}

note.push(`krasnov build ${buildMs}ms, colliders=${colCount}, chunks=${chunkCount}`);
if (fail.length) {
  console.error([...note, ...fail].join("\n"));
  console.error(`\nAUDIT-KRASNOV FAIL (${fail.length})`);
  process.exit(1);
}
console.log([...note].join("\n"));
console.log("\nAUDIT-KRASNOV PASS");
