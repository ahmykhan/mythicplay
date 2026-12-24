// Headless verification of the world build: builds the real World with a
// stubbed canvas, then audits glass openings, crate placement, window-vault
// drops, stair continuity and the static draw-call census.
// Run: npx -y tsx scripts/audit-world.ts   (not part of the game bundle)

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

const scene = new THREE.Scene();
const world = new World(scene);
const W = world as unknown as {
  colliders: { t: string; minX?: number; maxX?: number; minY?: number; maxY?: number; minZ?: number; maxZ?: number; x?: number; z?: number; r?: number }[];
  group: THREE.Group;
};

const fail: string[] = [];
const note: string[] = [];
const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0);

// ---- draw-call census (static meshes; frustum culling only lowers the count) ----
let meshes = 0;
let tris = 0;
world.group.traverse((o) => {
  if (o instanceof THREE.Mesh) {
    meshes++;
    const g = o.geometry as THREE.BufferGeometry;
    tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
  }
});
note.push(`world static meshes=${meshes} (incl. ${world.glass.length} glass panes, ${world.doors.length} doors); triangles=${Math.round(tris / 1000)}k`);
note.push(`buckets merged into few meshes; colliders=${W.colliders.length}, stairNodes=${world.stairNodes.length}, ladders=${world.ladders.length}`);

// ---- 1. every glass opening is genuinely passable (no collider in the pane) ----
let paneViolations = 0;
let longPanes = 0;
for (const p of world.glass) {
  if (p.w >= 2.4) longPanes++;
  const half = Math.max(0.05, p.thick / 2 - 0.01);
  const x0 = p.axis === "x" ? p.x - p.w / 2 + 0.06 : p.x - half;
  const x1 = p.axis === "x" ? p.x + p.w / 2 - 0.06 : p.x + half;
  const z0 = p.axis === "x" ? p.z - half : p.z - p.w / 2 + 0.06;
  const z1 = p.axis === "x" ? p.z + half : p.z + p.w / 2 - 0.06;
  const y0 = p.y - p.h / 2 + 0.06;
  const y1 = p.y + p.h / 2 - 0.06;
  for (const c of W.colliders) {
    if (c.t !== "box") continue;
    const ox = overlap(x0, x1, c.minX!, c.maxX!);
    const oy = overlap(y0, y1, c.minY!, c.maxY!);
    const oz = overlap(z0, z1, c.minZ!, c.maxZ!);
    if (ox > 0.03 && oy > 0.03 && oz > 0.03) {
      paneViolations++;
      fail.push(`pane at (${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)}) ${p.w.toFixed(1)}x${p.h.toFixed(1)} blocked by box x[${c.minX!.toFixed(1)},${c.maxX!.toFixed(1)}] y[${c.minY!.toFixed(1)},${c.maxY!.toFixed(1)}] z[${c.minZ!.toFixed(1)},${c.maxZ!.toFixed(1)}]`);
      break;
    }
  }
}
note.push(`glass panes=${world.glass.length}, long (>=2.4m)=${longPanes}, blocked=${paneViolations}`);

// ---- 2. window vault: upper panes need a valid landing on the outside ----
// Outside = side away from the containing footprint's centre. A balcony at
// sill level or a >1.2m fall to the ground both count; failing means the
// outside support is above the sill (mantle-out blocked) or, with no
// footprint, neither side drops below the sill at all.
let upperPanes = 0;
let vaultFail = 0;
let fallExits = 0;
const fps = world.buildingFootprints();
for (const p of world.glass) {
  const sill = p.y - p.h / 2;
  const terrain = world.getHeight(p.x, p.z);
  if (sill - terrain < 2.6) continue;
  upperPanes++;
  const nx = p.axis === "x" ? 0 : 1.3;
  const nz = p.axis === "x" ? 1.3 : 0;
  const sA = world.supportHeight(p.x + nx, p.z + nz, sill);
  const sB = world.supportHeight(p.x - nx, p.z - nz, sill);
  let f: (typeof fps)[number] | undefined;
  for (const cand of fps) {
    if (Math.abs(p.x - cand.x) <= cand.w / 2 + 0.4 && Math.abs(p.z - cand.z) <= cand.d / 2 + 0.4)
      if (!f || cand.w * cand.d > f.w * f.d) f = cand;
  }
  let sOut: number | undefined;
  if (f) {
    const plusSide = p.axis === "x" ? p.z >= f.z : p.x >= f.x;
    sOut = plusSide ? sA : sB;
  }
  const outsideBlocked = sOut !== undefined && sOut > sill + 0.35;
  const noLanding =
    sOut === undefined &&
    ((sA > sill + 0.35 && sB > sill + 0.35) || (sA > sill - 0.4 && sB > sill - 0.4));
  if (sOut !== undefined ? sOut < sill - 1.2 : Math.min(sA, sB) < sill - 1.2) fallExits++;
  if (outsideBlocked || noLanding) {
    vaultFail++;
    fail.push(`upper pane (${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)}) bad exit (outside ${sOut?.toFixed(1) ?? "-"}, supports ${sA.toFixed(1)}/${sB.toFixed(1)} vs sill ${sill.toFixed(1)})`);
  }
}
note.push(`upper panes=${upperPanes}, bad exits=${vaultFail}, true fall exits=${fallExits}`);

// ---- 3. crates: no wall clips, floor in front, POI census + gold ratio ----
const poiCrates = new Map<string, { n: number; gold: number }>();
let crateClip = 0;
let crateVoid = 0;
for (const c of world.lootCrates) {
  const poi = world.locationName(c.x, c.z);
  const rec = poiCrates.get(poi) ?? { n: 0, gold: 0 };
  rec.n++;
  if (c.gold) rec.gold++;
  poiCrates.set(poi, rec);
  const side = Math.abs(Math.sin(c.yaw)) > 0.5;
  const w = side ? 0.95 : 1.5;
  const d = side ? 1.5 : 0.95;
  for (const col of W.colliders) {
    if (col.t !== "box") continue;
    // the crate's own body collider (lootCrate registers one) is not a clip
    const ownBody =
      Math.abs((col.minX! + col.maxX!) / 2 - c.x) < 0.03 &&
      Math.abs((col.minZ! + col.maxZ!) / 2 - c.z) < 0.03 &&
      Math.abs(col.minY! - c.y) < 0.03 &&
      Math.abs(col.maxY! - (c.y + 0.78)) < 0.03;
    if (ownBody) continue;
    if (col.maxY! - c.y <= 0.2 && col.maxY! - col.minY! <= 0.5) continue; // seated in a floor slab
    const ox = overlap(c.x - w / 2, c.x + w / 2, col.minX!, col.maxX!);
    const oz = overlap(c.z - d / 2, c.z + d / 2, col.minZ!, col.maxZ!);
    const oy = overlap(c.y + 0.03, c.y + 0.92, col.minY!, col.maxY!);
    if (ox > 0.04 && oz > 0.04 && oy > 0.05) {
      crateClip++;
      fail.push(`crate (${c.x.toFixed(1)},${c.y.toFixed(1)},${c.z.toFixed(1)}) yaw=${c.yaw.toFixed(2)} clips box x[${col.minX!.toFixed(1)},${col.maxX!.toFixed(1)}] y[${col.minY!.toFixed(1)},${col.maxY!.toFixed(1)}] z[${col.minZ!.toFixed(1)},${col.maxZ!.toFixed(1)}]`);
      break;
    }
  }
  const fx = Math.sin(c.yaw), fz = Math.cos(c.yaw);
  const sup = world.supportHeight(c.x + fx * 2.0, c.z + fz * 2.0, c.y + 1);
  if (sup < c.y - 0.35) {
    crateVoid++;
    fail.push(`crate (${c.x.toFixed(1)},${c.y.toFixed(1)},${c.z.toFixed(1)}) faces a void (support ${sup.toFixed(1)})`);
  }
}
const totalCrates = world.lootCrates.length;
const goldCrates = world.lootCrates.filter((c) => c.gold).length;
note.push(`crates=${totalCrates}, gold=${goldCrates} (${totalCrates ? Math.round((goldCrates / totalCrates) * 100) : 0}%), clips=${crateClip}, void-front=${crateVoid}`);
for (const [poi, rec] of [...poiCrates.entries()].sort((a, b) => b[1].n - a[1].n))
  note.push(`  ${poi}: ${rec.n} crates (${rec.gold} gold)`);

// ---- 4. stairs: bottom/top nodes supported, mid-flight ramp present ----
let stairFail = 0;
const nodes = world.stairNodes;
for (let i = 0; i + 1 < nodes.length; i += 2) {
  const a = nodes[i], b = nodes[i + 1];
  const sA = world.supportHeight(a.x, a.z, a.y - 0.55);
  const sB = world.supportHeight(b.x, b.z, b.y - 0.55);
  const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
  const sM = world.supportHeight(mx, mz, (a.y + b.y) / 2 - 0.55);
  if (Math.abs(sA - a.y) > 0.4 || Math.abs(sB - b.y) > 0.4 || Math.abs(sM - (a.y + b.y) / 2) > 0.45) {
    stairFail++;
    fail.push(`stair (${a.x.toFixed(1)},${a.z.toFixed(1)})->(${b.x.toFixed(1)},${b.z.toFixed(1)}): supports ${sA.toFixed(2)}/${sM.toFixed(2)}/${sB.toFixed(2)} vs ${a.y.toFixed(2)}/${((a.y + b.y) / 2).toFixed(2)}/${b.y.toFixed(2)}`);
  }
}
note.push(`stair flights=${nodes.length / 2}, broken=${stairFail}`);

// ---- 5. ziplines: anchor supports, cable clearance, balloon columns ----
{
  const { zipPointAt } = await import("../src/game/ziplines");
  const zips = world.zips;
  const asc = zips.filter((z) => z.kind === "ascender");
  const hor = zips.filter((z) => z.kind === "zip");
  const bal = zips.filter((z) => z.kind === "balloon");
  let zipFail = 0;
  const colHit = (x: number, z: number, y0: number, y1: number) =>
    W.colliders.some((c) => {
      if (!(c.maxY! > y0 && c.minY! < y1)) return false;
      if (c.t === "cyl") {
        const dx = x - c.x!;
        const dz = z - c.z!;
        return dx * dx + dz * dz < c.r! * c.r!;
      }
      return x >= c.minX! && x <= c.maxX! && z >= c.minZ! && z <= c.maxZ!;
    });
  for (const z of asc) {
    const sb = world.supportHeight(z.a.x, z.a.z, z.a.y + 0.45);
    const st = world.supportHeight(z.surfB.x, z.surfB.z, z.surfB.y + 0.45);
    if (Math.abs(sb - z.a.y) > 0.35) { zipFail++; fail.push(`ascender #${z.id} base (${z.a.x},${z.a.z}) support ${sb.toFixed(2)} vs ${z.a.y.toFixed(2)}`); }
    if (Math.abs(st - z.surfB.y) > 0.35) { zipFail++; fail.push(`ascender #${z.id} roof landing (${z.surfB.x},${z.surfB.z}) support ${st.toFixed(2)} vs ${z.surfB.y.toFixed(2)}`); }
    if (colHit(z.a.x, z.a.z, z.a.y + 0.3, z.b.y + 1.2)) { zipFail++; fail.push(`ascender #${z.id} cable column clipped at (${z.a.x},${z.a.z})`); }
  }
  const pt = new THREE.Vector3();
  for (const z of hor) {
    for (const [label, s] of [["A", z.surfA], ["B", z.surfB]] as const) {
      const sup = world.supportHeight(s.x, s.z, s.y + 0.45);
      if (Math.abs(sup - s.y) > 0.4) { zipFail++; fail.push(`zipline #${z.id} end ${label} (${s.x},${s.z}) support ${sup.toFixed(2)} vs ${s.y.toFixed(2)}`); }
    }
    for (let i = 1; i < 24; i++) {
      zipPointAt(z, i / 24, pt);
      if (world.getHeight(pt.x, pt.z) > pt.y - 0.25 || colHit(pt.x, pt.z, pt.y - 0.25, pt.y + 2.0)) {
        zipFail++;
        fail.push(`zipline #${z.id} cable clips at t=${(i / 24).toFixed(2)} (${pt.x.toFixed(1)},${pt.y.toFixed(1)},${pt.z.toFixed(1)})`);
        break;
      }
    }
  }
  for (const z of bal) {
    const sb = world.supportHeight(z.a.x + 1.55, z.a.z + 1.55, z.a.y + 0.45);
    if (Math.abs(sb - (z.a.y + 0.09)) > 0.35) { zipFail++; fail.push(`balloon @(${z.a.x},${z.a.z}) pad support ${sb.toFixed(2)} vs ${(z.a.y + 0.09).toFixed(2)}`); }
    if (colHit(z.a.x, z.a.z, z.a.y + 1.0, z.a.y + 92)) { zipFail++; fail.push(`balloon @(${z.a.x},${z.a.z}) cable column obstructed`); }
    if (!world.balloons[z.balloon]?.ready) { zipFail++; fail.push(`balloon #${z.balloon} not initialised ready`); }
  }
  note.push(`ziplines: ascenders=${asc.length}, zips=${hor.length}, balloons=${bal.length}, fails=${zipFail}`);
}

// ---- doorway clearance: no prop collider intrudes on any door portal ----
{
  const doorProps = world.doorwayBlockers.filter((b) => !b.structural);
  note.push(`doorways: portals=${world.doorPortals.length}, propBlockers=${doorProps.length}, structural=${world.doorwayStructural}`);
  for (const b of doorProps.slice(0, 12))
    fail.push(`doorway prop intrudes at (${b.px.toFixed(1)},${b.pz.toFixed(1)}) centre(${b.x.toFixed(1)},${b.y.toFixed(1)},${b.z.toFixed(1)}) size ${b.dx.toFixed(2)}x${b.dy.toFixed(2)}x${b.dz.toFixed(2)}`);
}

// ---- report ----
for (const n of note) console.log("  " + n);
if (fail.length) {
  console.log(`\nFAIL (${fail.length}):`);
  for (const f of fail) console.log("  X " + f);
  process.exit(1);
}
console.log("\nAUDIT PASS");
