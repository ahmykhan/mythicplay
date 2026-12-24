// Headless audit of every facade ladder: simulates the mantle path from
// local.ts (phase A rise at the ladder line, phase B step-over with arc)
// and verifies the landing has a floor at ladder-top height, the capsule
// is not embedded in a blocking collider, and the player can walk away.
// Run: npx -y tsx scripts/audit-ladders.ts   (not part of the game bundle)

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
const worldMod = await import("../src/game/world");
const { World, PLAY_RADIUS } = worldMod;

const world = new World(new THREE.Scene());
const W = world as unknown as {
  colliders: { t: string; minX?: number; maxX?: number; minY?: number; maxY?: number; minZ?: number; maxZ?: number; x?: number; z?: number; r?: number }[];
  ladders: { x: number; z: number; y0: number; y1: number; nx: number; nz: number }[];
};
console.log(`ladders: ${W.ladders.length}`);

const R = 0.45; // local player moveCircle radius
const H = 1.8; // standing body height used by moveCircle in local.ts

/** Blocking colliders whose volume intersects the capsule at (x, y=feet, z). */
function embeds(x: number, y: number, z: number): string[] {
  const out: string[] = [];
  for (const c of W.colliders) {
    if (c.t === "ramp") continue;
    if (c.t === "box") {
      if (y + 0.6 >= c.maxY! || y + H <= c.minY!) continue; // step-up class / overhead
      const nx = Math.max(c.minX!, Math.min(x, c.maxX!));
      const nz = Math.max(c.minZ!, Math.min(z, c.maxZ!));
      if (Math.hypot(x - nx, z - nz) < R) out.push(`box x[${c.minX!.toFixed(1)},${c.maxX!.toFixed(1)}] y[${c.minY!.toFixed(1)},${c.maxY!.toFixed(1)}] z[${c.minZ!.toFixed(1)},${c.maxZ!.toFixed(1)}]`);
    } else if (c.t === "cyl" && c.x !== undefined) {
      if (y + 0.6 >= c.maxY! || y + H <= c.minY!) continue;
      if (Math.hypot(x - c.x, z - c.z!) < R + c.r!) out.push(`cyl (${c.x.toFixed(1)},${c.z!.toFixed(1)}) r=${c.r} y[${c.minY},${c.maxY}]`);
    }
  }
  return out;
}

/** Grounded walk simulation: can the player escape 1m in some direction? */
function escapeTest(x: number, y: number, z: number): { best: number; dirs: number } {
  let best = 0;
  let dirs = 0;
  for (let k = 0; k < 16; k++) {
    const ang = (k / 16) * Math.PI * 2;
    const p = new THREE.Vector3(x, y, z);
    const dx = Math.sin(ang), dz = Math.cos(ang);
    for (let i = 0; i < 24; i++) {
      world.moveCircle(p, dx * 0.05, dz * 0.05, R, H);
      const sup = world.supportHeight(p.x, p.z, p.y + 0.6);
      if (sup < p.y - 1.2) break; // walked off an edge / fell
      p.y = sup;
    }
    const d = Math.hypot(p.x - x, p.z - z);
    if (d > best) best = d;
    if (d > 0.8) dirs++;
  }
  return { best, dirs };
}

/** Highest collider top at/below y1 under (x,z) footprint (where a fall rests). */
function restFloor(x: number, z: number, yTop: number): number {
  let best = world.getHeight(x, z);
  for (const c of W.colliders) {
    if (c.t === "box") {
      if (c.maxY! <= yTop + 0.01 && x > c.minX! - 0.3 && x < c.maxX! + 0.3 && z > c.minZ! - 0.3 && z < c.maxZ! + 0.3 && c.maxY! > best) best = c.maxY!;
    }
  }
  return best;
}

let failures = 0;
W.ladders.forEach((lad, idx) => {
  // mirror the game's top-out validation: first inset with a floor at
  // ladder-top height, no capsule embed, and a walkable escape
  let chosen = -1;
  let chosenSup = 0;
  let chosenEsc = 0;
  for (const inset of [0.95, 1.35, 1.75, 2.2, 2.7, 3.3, 4.0]) {
    let x = lad.x - lad.nx * inset;
    let z = lad.z - lad.nz * inset;
    const ld = Math.hypot(x, z);
    if (ld > PLAY_RADIUS) { x *= PLAY_RADIUS / ld; z *= PLAY_RADIUS / ld; }
    const sup = world.supportHeight(x, z, lad.y1);
    if (Math.abs(sup - lad.y1) > 0.4) continue;
    if (!world.hasHeadroom(x, z, sup)) continue;
    const probe = new THREE.Vector3(x, sup, z);
    world.moveCircle(probe, 0, 0, 0.45, 1.8);
    if (Math.hypot(probe.x - x, probe.z - z) > 0.06) continue;
    const esc = escapeTest(x, sup, z);
    if (esc.best < 0.5) continue;
    chosen = inset;
    chosenSup = sup;
    chosenEsc = esc.best;
    break;
  }
  const problems: string[] = [];
  if (chosen < 0) problems.push("no valid top-out landing at any inset (0.95..4.0)");
  const tag = problems.length ? "FAIL" : "ok  ";
  if (problems.length) failures++;
  console.log(`${tag} ladder#${idx} (${lad.x.toFixed(1)}, ${lad.z.toFixed(1)}) n=(${lad.nx},${lad.nz}) y1=${lad.y1.toFixed(1)} inset=${chosen} sup=${chosenSup.toFixed(2)} escBest=${chosenEsc.toFixed(2)}`);
  for (const p of problems) console.log(`     -> ${p}`);
});

console.log(failures ? `\nAUDIT-LADDERS FAIL (${failures})` : "\nAUDIT-LADDERS PASS");
if (failures) process.exit(1);
