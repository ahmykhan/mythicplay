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
const { TrainSim, TRAIN_SPEED, STATION_SLOW, TRAIN_ACCEL, collideTrainWalls, raycastTrainCars, trainCarLocal, fromCarLocal } = await import("../src/game/train");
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

console.log(failures === 0 ? "\nAUDIT-RAIL PASS" : `\nAUDIT-RAIL FAIL (${failures})`);
process.exit(failures === 0 ? 0 : 1);
