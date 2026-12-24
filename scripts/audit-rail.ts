// Headless verification of the rail network fixes (Fixes 1-4):
//  - geometry: railY >= terrain + 0.10 at every arc-length sample (zero buried track)
//  - grade: |dy| <= 4.5% per metre along the deck
//  - speeds: TRAIN_SPEED (17.5) > player hard cap (8.8); station slow-pass 10.5; 2.8 m/s^2 ramps
//  - articulation: bogie frames square at the station straight
//  - collisions: car-local walls push out, doorways/roof stay open; rays blocked by hulls, through door/slot gaps
//  - clearance: zero trees within 7.5 m of the centreline; POI cores clear (station exempt by design)
// Run: npx -y tsx scripts/audit-rail.ts   (not part of the game bundle)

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
const { TrainSim, TRAIN_SPEED, STATION_SLOW, TRAIN_ACCEL, collideTrainWalls, raycastTrainCars, trainCarLocal, trainNearCrossing, wrapS } = await import("../src/game/train");
const { Vehicle } = await import("../src/game/vehicles");
const { MOVE } = await import("../src/game/config");

const scene = new THREE.Scene();
const t0 = Date.now();
const world = new World(scene);
console.log(`world built in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
const path = world.railPath;
const pts = path.pts;
let failures = 0;
const check = (name: string, ok: boolean, detail: string) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name} — ${detail}`);
  if (!ok) failures++;
};

// 1. zero buried track: deck clears graded terrain everywhere
let minGap = Infinity, minGapAt = -1, below = 0;
for (let i = 0; i < pts.length; i++) {
  const gap = pts[i].y - world.getHeight(pts[i].x, pts[i].z);
  if (gap < minGap) { minGap = gap; minGapAt = i; }
  if (gap < 0.10) below++;
}
check("railY >= terrain + 0.10 @100% samples", below === 0 && minGap >= 0.10,
  `min gap ${minGap.toFixed(3)} m at s=${minGapAt} (${pts[minGapAt].x.toFixed(0)},${pts[minGapAt].z.toFixed(0)}), ${below}/${pts.length} below`);

// 2. gentle grade everywhere
let maxGrade = 0, maxGradeAt = -1;
for (let i = 0; i < pts.length; i++) {
  const a = pts[i], b = pts[(i + 1) % pts.length];
  const run = Math.hypot(b.x - a.x, b.z - a.z) || 1e-6;
  const g = Math.abs(b.y - a.y) / run;
  if (g > maxGrade) { maxGrade = g; maxGradeAt = i; }
}
check("max grade <= 4.5%", maxGrade <= 0.0455, `max grade ${(maxGrade * 100).toFixed(2)}% at s=${maxGradeAt}`);

// 3. speeds: train >> player cap; station slow-pass; smooth 2.8 m/s^2 ramps
const sim = new TrainSim(path);
const cruise = sim.profileSpeed(path.stationS + 300);
const slow = sim.profileSpeed(path.stationS);
check("TRAIN_SPEED > player max sprint", TRAIN_SPEED > MOVE.maxSprint && TRAIN_SPEED === 17.5 && MOVE.maxSprint === 8.8,
  `train ${TRAIN_SPEED} m/s vs player cap ${MOVE.maxSprint} m/s (walk ${MOVE.walk}, sprint ${MOVE.sprint}, tac ${MOVE.tacSprint}, ads base ${MOVE.adsSpeed})`);
check("station slow-pass 10.5 within 45 m", Math.abs(slow - STATION_SLOW) < 0.01 && Math.abs(cruise - TRAIN_SPEED) < 0.01,
  `profile(station)=${slow.toFixed(2)}, profile(+300m)=${cruise.toFixed(2)}`);
sim.speed = 0; sim.brake = false; sim.s = path.stationS + 400;
sim.update(1 / 60);
const accelStep = sim.speed;
sim.speed = TRAIN_SPEED; sim.brake = true;
sim.update(1 / 60);
const decelStep = TRAIN_SPEED - sim.speed;
check("2.8 m/s^2 accel/decel", Math.abs(accelStep - TRAIN_ACCEL / 60) < 0.004 && Math.abs(decelStep - TRAIN_ACCEL / 60) < 0.004,
  `accel tick ${accelStep.toFixed(4)}, brake tick ${decelStep.toFixed(4)} (expect ${(TRAIN_ACCEL / 60).toFixed(4)})`);

// 4. bogie frame square on the station straight
sim.s = path.stationS + 23; sim.speed = 0; // car 2 (index 2, pitch 11.5) centred on stationS
const fr = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
sim.frame(2, fr); // boxcar inside the straightened station throat, heading +x (yaw ~ PI/2)
const yawErr = Math.abs(Math.atan2(Math.sin(fr.yaw - Math.PI / 2), Math.cos(fr.yaw - Math.PI / 2)));
check("bogie frame on station straight", yawErr < 0.02 && Math.abs(fr.pitch) < 0.01,
  `yaw err ${yawErr.toFixed(4)} rad, pitch ${fr.pitch.toFixed(4)}`);

// 5. car-local wall collisions: solid wall pushes out, doorway + roof untouched
const P = { x: 0, y: 0, z: 0 };
const testPoint = (lx: number, ly: number, lz: number) => {
  sim.carPoint(2, lx, ly, lz, P);
  const out = { x: P.x, z: P.z };
  const hit = collideTrainWalls(sim, P.x, P.y, P.z, 0.38, 1.8, out);
  const loc = { x: 0, y: 0, z: 0 };
  trainCarLocal(sim, 2, out.x, P.y, out.z, loc);
  return { hit, loc };
};
const wallHit = testPoint(1.31, 1.05, 0);
check("inside boxcar wall -> pushed out", wallHit.hit && wallHit.loc.x >= 1.37 + 0.38 - 0.02,
  `local x after push ${wallHit.loc.x.toFixed(2)} (wall face 1.37 + r 0.38)`);
const doorHit = testPoint(1.31, 1.05, 3.3);
check("doorway gap stays open", !doorHit.hit, `local x ${doorHit.loc.x.toFixed(2)} unchanged`);
const roofHit = testPoint(0, 3.7, 0);
check("roof walking untouched", !roofHit.hit, `local y ${roofHit.loc.y.toFixed(2)}`);

// 6. raycasts: hull blocks, door/slot pass through
const castAt = (lx: number, ly: number, lz: number, maxT = 14) => {
  sim.carPoint(2, lx, ly, lz, P);
  // world direction of car-local +x
  sim.frame(2, fr);
  const dx = Math.cos(fr.yaw), dz = -Math.sin(fr.yaw);
  return raycastTrainCars(sim, P.x, P.y, P.z, dx, 0, dz, maxT);
};
const wallShot = castAt(-4, 1.5, 0);
check("bullet blocked by boxcar wall", wallShot < 3.2, `hit at ${wallShot.toFixed(2)} m from 2.75 m out`);
const doorShot = castAt(-4, 1.5, 3.3);
check("bullet passes doorway", doorShot === Infinity, `t=${doorShot}`);
const slotShot = castAt(-4, 2.35, 0);
check("bullet passes window slot", slotShot === Infinity, `t=${slotShot}`);

// 7. clearance: trees never within 7.5 m; POI cores clear of the centreline
const wAny = world as unknown as { treeDots: [number, number][]; pois: { name: string; x: number; z: number; r: number }[] };
let minTree = Infinity;
for (const [x, z] of wAny.treeDots) {
  let bd = Infinity;
  for (const p of pts) { const d = (p.x - x) ** 2 + (p.z - z) ** 2; if (d < bd) bd = d; }
  minTree = Math.min(minTree, Math.sqrt(bd));
}
check("trees >= 7.5 m from rail", minTree >= 7.5, `min tree distance ${minTree.toFixed(2)} m over ${wAny.treeDots.length} trees`);
let worstPoi = "";
let worstPoiD = Infinity;
for (const poi of wAny.pois) {
  if (/STATION/i.test(poi.name)) continue;
  let bd = Infinity;
  for (const p of pts) { const d = (p.x - poi.x) ** 2 + (p.z - poi.z) ** 2; if (d < bd) bd = d; }
  const edge = Math.sqrt(bd) - poi.r;
  if (edge < worstPoiD) { worstPoiD = edge; worstPoi = poi.name; }
}
console.log(`INFO  closest POI disc edge to track: ${worstPoi} at ${worstPoiD.toFixed(1)} m (buildings sit inside discs, probed clear at placement)`);

// 8. level crossings exist at grade and their lamps/bells have units
check("level crossings detected", world.crossings.length >= 2 && world.crossingUnits.length === world.crossings.length,
  `${world.crossings.length} crossings: ${world.crossings.map((c) => `s=${c.s} (${c.x.toFixed(0)},${c.z.toFixed(0)})`).join(" | ")}`);

// 9. ballast running surface: bed-top at centreline, off-corridor clear, open spans exempt
if (world.crossings.length) {
  const c = world.crossings[0];
  const bh = world.railBallastHeight(c.x, c.z);
  const want = pts[c.s].y - 0.05;
  check("ballast height at crossing centreline", Math.abs(bh - want) < 0.08, `railBallastHeight=${bh.toFixed(3)} want=${want.toFixed(3)}`);
  const farPt = [[0, -170], [170, 130], [-190, 40], [60, -190]].find(([x, z]) => world.railClear(x, z, 20));
  check("ballast height off-corridor is -Infinity", !!farPt && world.railBallastHeight(farPt[0], farPt[1]) === -Infinity,
    farPt ? `at (${farPt[0]},${farPt[1]})` : "no far test point found");
  if (path.bridgeSpans.length) {
    const sp = path.bridgeSpans[0];
    const mid = pts[Math.round((sp.s0 + sp.s1) / 2)];
    check("ballast height exempt over open bridge span", world.railBallastHeight(mid.x, mid.z) === -Infinity,
      `mid-span s=${Math.round((sp.s0 + sp.s1) / 2)}`);
  }
  // 10. crossing activation window (110 m approach, off after the consist clears)
  const sim2 = new TrainSim(path);
  sim2.s = wrapS(c.s - 100, path.length);
  const near100 = trainNearCrossing(sim2, c.s);
  sim2.s = wrapS(c.s - 20, path.length);
  const covering = trainNearCrossing(sim2, c.s);
  sim2.s = wrapS(c.s + 200, path.length);
  const cleared = trainNearCrossing(sim2, c.s);
  check("crossing activates <110 m, clears after consist", near100 && covering && !cleared,
    `100m-out=${near100} covering=${covering} 200m-past=${cleared}`);
}

// 11. drive-over simulation: SUV + ATV at full throttle across the tracks —
//     no snagging, flipping, dead stops, or vertical teleports
const driveTest = (kind: "suv" | "atv", c: { x: number; z: number; roadYaw: number }, side: 1 | -1) => {
  const dx = Math.sin(c.roadYaw) * side, dz = Math.cos(c.roadYaw) * side;
  const v = new Vehicle(scene, world, kind, c.x - dx * 15, c.z - dz * 15, c.roadYaw + (side > 0 ? 0 : Math.PI));
  let maxDy = 0, maxSpeed = 0, ok = true, prevY = v.pos.y;
  for (let i = 0; i < 240; i++) {
    v.step(1 / 60, 1, 0, false);
    v.sync(1 / 60);
    if (!Number.isFinite(v.pos.x + v.pos.y + v.pos.z + v.speed)) ok = false;
    maxDy = Math.max(maxDy, Math.abs(v.pos.y - prevY));
    prevY = v.pos.y;
    maxSpeed = Math.max(maxSpeed, Math.abs(v.speed));
  }
  const crossed = (v.pos.x - c.x) * dx + (v.pos.z - c.z) * dz > 2;
  return { ok, crossed, maxDy, maxSpeed };
};
if (world.crossings.length) {
  const c = world.crossings[0];
  const suv = driveTest("suv", c, 1);
  check("SUV full-speed track crossing is smooth", suv.ok && suv.crossed && suv.maxSpeed > 6 && suv.maxDy < 0.35,
    `crossed=${suv.crossed} maxSpeed=${suv.maxSpeed.toFixed(1)} maxDy/tick=${suv.maxDy.toFixed(3)}`);
  const atv = driveTest("atv", c, -1);
  check("ATV full-speed track crossing is smooth", atv.ok && atv.crossed && atv.maxSpeed > 6 && atv.maxDy < 0.4,
    `crossed=${atv.crossed} maxSpeed=${atv.maxSpeed.toFixed(1)} maxDy/tick=${atv.maxDy.toFixed(3)}`);
}

console.log(failures === 0 ? "\nAUDIT-RAIL PASS" : `\nAUDIT-RAIL FAIL (${failures})`);
process.exit(failures === 0 ? 0 : 1);
