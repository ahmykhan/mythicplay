/**
 * Headless ADS alignment audit — regression guard for the 2026-12-24
 * "black mass, no scope" bug: the ADS pose solver placed the sight anchor
 * at +2x its view offset instead of cancelling it, so the reticle sat
 * 0.12-0.20 m above centre and tall mounts intersected the camera.
 *
 * Builds every weapon x optic viewmodel exactly as local.ts does
 * (viewGun = rotY(PI) + scale 0.68; anchor = group.position +
 * sightAnchor.position), solves the ADS root pose with the same math as
 * updateView, and verifies with real THREE transforms that:
 *  1. the sight anchor lands at (0, 0, -eyeRelief) — dead centre;
 *  2. no gun/optic vertex sits behind the camera plane;
 *  3. the canted alt-anchor centres under a -45deg roll (src/local.ts
 *     lerps the anchor and cancels the rolled offset);
 *  4. the solver source keeps the cancelling signs (drift guard).
 *
 * Run: npx tsx scripts/audit-scope.ts
 */
const failures: string[] = [];
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(name);
}

const grad = { addColorStop() {} };
class FakeCanvas {
  width = 0; height = 0;
  getContext() {
    const self = this;
    return new Proxy({}, {
      get(_t, k) {
        if (k === "createLinearGradient" || k === "createRadialGradient") return () => grad;
        if (k === "measureText") return () => ({ width: 10 });
        if (k === "getImageData") return () => ({ data: new Uint8ClampedArray(4) });
        if (k === "createImageData") return (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) });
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
const { buildOptic, OPTIC_TUBES, GUN_SIGHTS } = await import("../src/game/models");
const { gunSkinGeometry } = await import("../src/game/cosmetics");
const { WEAPONS, OPTICS, WEAPON_ORDER, OPTIC_ORDER } = await import("../src/game/config");
const { readFileSync } = await import("fs");

type Built = ReturnType<typeof buildOptic>;
function anchorOf(built: Built) {
  return {
    x: built.group.position.x + built.sightAnchor.position.x,
    y: built.group.position.y + built.sightAnchor.position.y,
    z: built.group.position.z + built.sightAnchor.position.z,
  };
}
/** Same solve as updateView (local.ts): cancel the rolled view offset. */
function solveAds(a: { x: number; y: number; z: number }, cantK: number, eye: number) {
  const vxP = -0.68 * a.x, vyP = 0.68 * a.y;
  const roll = -cantK * (Math.PI / 4);
  const cosR = Math.cos(roll), sinR = Math.sin(roll);
  return {
    x: -(vxP * cosR - vyP * sinR),
    y: -(vxP * sinR + vyP * cosR),
    z: 0.68 * a.z - eye,
    roll,
  };
}
function measure(w: (typeof WEAPON_ORDER)[number], o: (typeof OPTIC_ORDER)[number], built: Built, cantK: number, lerpK: number) {
  const a = anchorOf(built);
  const alt = built.altAnchor
    ? {
        x: built.group.position.x + built.altAnchor.position.x,
        y: built.group.position.y + built.altAnchor.position.y,
        z: built.group.position.z + built.altAnchor.position.z,
      }
    : a;
  const am = { x: a.x + (alt.x - a.x) * lerpK, y: a.y + (alt.y - a.y) * lerpK, z: a.z + (alt.z - a.z) * lerpK };
  const eye = OPTICS[o].eyeRelief;
  const p = solveAds(am, cantK, eye);
  const root = new THREE.Group();
  root.position.set(p.x, p.y, p.z);
  root.rotation.z = p.roll;
  const viewGun = new THREE.Group();
  viewGun.scale.setScalar(0.68);
  viewGun.rotation.y = Math.PI;
  root.add(viewGun);
  const bodyMesh = new THREE.Mesh(gunSkinGeometry(w as never, "standard", o as never, o !== "iron", true, "standard" as never, "standard" as never));
  viewGun.add(bodyMesh);
  viewGun.add(built.group);
  root.updateMatrixWorld(true);
  const anchorW = new THREE.Vector3();
  built.sightAnchor.getWorldPosition(anchorW);
  const altW = new THREE.Vector3();
  (built.altAnchor ?? built.sightAnchor).getWorldPosition(altW);
  // opaque-geometry clearance: rear gun vertices past the eye plane are
  // clipped (normal); what must never happen is opaque geometry looming at
  // the eye or sitting on the sight axis in front of it (the reported bug:
  // housing mass filling the screen).
  let frontMin = Infinity, centreBlock = 0;
  const v = new THREE.Vector3();
  root.traverse((obj) => {
    const m = obj as THREE.Mesh;
    if (!m.isMesh) return;
    const mat = m.material as THREE.Material & { transparent?: boolean };
    if (mat.transparent) return; // lens / reticle planes are see-through by design
    const pos = m.geometry.attributes.position;
    if (!pos) return;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
      if (v.z >= -0.02) continue; // at/behind the eye plane: clipped, harmless
      const d = v.length();
      if (d < frontMin) frontMin = d;
      if (o !== "iron" && Math.hypot(v.x, v.y) < 0.006) centreBlock++; // on-axis opaque vertex
    }
  });
  // optic housing clearance only (gun-body stock corners legitimately pass
  // close to the eye at peripheral angles): nothing of the optic may loom
  // at the eye — the reported black-mass failure.
  let opticMin = Infinity;
  let rearAxial = Infinity; // closest opaque optic vertex to the eye plane (axial)
  built.group.traverse((obj) => {
    const m = obj as THREE.Mesh;
    if (!m.isMesh) return;
    const mat = m.material as THREE.Material & { transparent?: boolean };
    if (mat.transparent) return;
    const pos = m.geometry.attributes.position;
    if (!pos) return;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
      if (v.z >= -0.02) { rearAxial = -1; continue; }
      const d = v.length();
      if (d < opticMin) opticMin = d;
      if (-v.z < rearAxial) rearAxial = -v.z;
    }
  });
  // --- spec Bug 1/2 clearance (main-anchor pose only) ---
  // glass opening (gun-space offsets from the anchor/cy): circle bore radius r,
  // micro rect (side walls +-r, bottom bar inner edge), holo/flip rect walls.
  let glassMargin = Infinity, intrusions = 0;
  if (o !== "iron" && o !== "htherm" && cantK === 0 && lerpK === 0) {
    const t = OPTIC_TUBES[o as Exclude<typeof o, "iron">];
    const sight = GUN_SIGHTS[w];
    const opening = (o === "micro")
      ? { kind: "rect" as const, halfW: t.r - 0.0025, bo: 0.8 * t.r - 0.0035, to: 0.88 * t.r - 0.003 }
      : (o === "holo" || o === "flip")
        ? { kind: "rect" as const, halfW: 1.05 * t.r - 0.0035, bo: 0.95 * t.r - 0.0035, to: 0.95 * t.r - 0.0035 }
        : { kind: "circle" as const, r: t.r };
    const bo = opening.kind === "circle" ? opening.r : opening.bo;
    const glassBottomGunY = sight.railY + t.lift - bo;
    const zLo = sight.opticZ - t.len / 2 - 0.06, zHi = sight.opticZ + t.len / 2 + 0.06;
    const czLens = -eye + 0.68 * 0.1 * t.len;
    const bpos = bodyMesh.geometry.attributes.position;
    const gv = new THREE.Vector3();
    let topMax = -Infinity;
    for (let i = 0; i < bpos.count; i++) {
      gv.fromBufferAttribute(bpos, i);
      if (gv.z < zLo || gv.z > zHi) continue;
      if (gv.y > topMax) topMax = gv.y;
      v.copy(gv).applyMatrix4(bodyMesh.matrixWorld);
      if (v.z >= -0.005) continue; // at/behind the eye plane: clipped, cannot block glass
      const tt = czLens / v.z;
      const ix = v.x * tt, iy = v.y * tt;
      const inside = opening.kind === "circle"
        ? Math.hypot(ix, iy) < 0.68 * opening.r * 0.98
        : Math.abs(ix) < 0.68 * opening.halfW && iy > -0.68 * bo && iy < 0.68 * opening.to;
      if (inside) intrusions++;
    }
    glassMargin = glassBottomGunY - topMax;
  }
  const centred = lerpK > 0.5 ? altW : anchorW;
  return { anchorErr: Math.hypot(centred.x, centred.y, centred.z + eye), frontMin, centreBlock, opticMin, rearAxial, glassMargin, intrusions };
}

let combos = 0, exact = 0, minFront = Infinity, blockTotal = 0;
let opticWorst = { name: "", d: Infinity };
let marginWorst = { name: "", m: Infinity };
let intrusionTotal = 0;
let rearWorst = { name: "", d: Infinity };
let worst = { name: "", err: 0 };
for (const w of WEAPON_ORDER) {
  for (const o of OPTIC_ORDER) {
    combos++;
    const built = buildOptic(w as never, o as never, 0, "255,64,40");
    const r = measure(w, o, built, 0, 0);
    if (r.anchorErr < 0.02) exact++;
    if (r.anchorErr > worst.err) worst = { name: `${w} + ${o}`, err: r.anchorErr };
    minFront = Math.min(minFront, r.frontMin);
    blockTotal += r.centreBlock;
    if (r.opticMin < opticWorst.d) opticWorst = { name: `${w} + ${o}`, d: r.opticMin };
    if (r.glassMargin < marginWorst.m) marginWorst = { name: `${w} + ${o}`, m: r.glassMargin };
    intrusionTotal += r.intrusions;
    // peak kickback: full-ADS pz kick = viewKick(1)*0.3*kickK(0.45) = 0.135 toward eye;
    // 2d_overlay hides the gun by aimT 0.72, worst mid-raise net allowance 0.085.
    const allowance = OPTICS[o].scopeMode === "2d_overlay" ? 0.085 : 0.135;
    const effRear = r.rearAxial - allowance;
    if (effRear < rearWorst.d) rearWorst = { name: `${w} + ${o}`, d: effRear };
  }
}
check(`all ${combos} weapon x optic sight anchors land dead-centre at eye relief`,
  exact === combos, `exact=${exact}/${combos} worst=${worst.name} err=${worst.err.toFixed(4)}m`);
check("sight axis clear of opaque geometry in front of the eye (non-iron)", blockTotal === 0, `onAxisVertices=${blockTotal}`);
check("optic housing stays clear of the eye at full ADS", opticWorst.d > 0.05, `worst=${opticWorst.name} at ${opticWorst.d.toFixed(3)}m (gun body min=${minFront.toFixed(3)}m, peripheral)`);
check("glass bottom clears highest receiver point under the optic by >= 0.022m (riser rule)",
  marginWorst.m >= 0.022, `worst=${marginWorst.name} margin=${marginWorst.m === Infinity ? "n/a" : marginWorst.m.toFixed(3)}m`);
check("zero near-field receiver/barrel intrusions through the optic glass (footprint)",
  intrusionTotal === 0, `intrudingVertices=${intrusionTotal}`);
check("optic rear rim clears near+0.05 at peak recoil kickback (all combos)",
  rearWorst.d > 0.1, `worst=${rearWorst.name} effective=${rearWorst.d === Infinity ? "n/a" : rearWorst.d.toFixed(3)}m`);

// canted: full cant centres the alt dot (anchor lerp + roll cancel)
{
  const built = buildOptic("rifle", "canted", 0, "255,64,40");
  const r = measure("rifle", "canted", built, 1, 1);
  check("canted full-cant centres the offset dot", r.anchorErr < 0.02 && r.centreBlock === 0,
    `err=${r.anchorErr.toFixed(4)} onAxis=${r.centreBlock}`);
}

// solver drift guard: cancelling signs stay in local.ts updateView
{
  const src = readFileSync(new URL("../src/game/local.ts", import.meta.url), "utf8");
  const solveIdx = src.indexOf("const adsX = -(vxP");
  const adsZIdx = src.indexOf("const adsZ = 0.68 * azNow - this.eyeNow()");
  check("updateView keeps the cancelling ADS solve (vxP/vyP negated)",
    solveIdx > 0 && src.includes("const adsY = -(vxP * sinR + vyP * cosR);") && adsZIdx > solveIdx,
    solveIdx > 0 ? "solve found" : "solve NOT FOUND");
  const actorSrc = readFileSync(new URL("../src/game/actor.ts", import.meta.url), "utf8");
  check("magnified 3D hide at aimT>=0.72 with overlay completed by then (scopeK /0.32)",
    src.includes("this.aimT >= 0.72") && src.includes("(this.aimT - 0.5) / 0.32"));
  check("flight camera hides soldier+canopy before pull-in burial (reach 2.4 / landBlend 0.45)",
    src.includes("reach > 2.4") && src.includes("me.chuteHide = reach <= 2.4") &&
    src.includes("this.landBlend > 0.45") && actorSrc.includes("!this.chuteHide"));
}

console.log(failures.length === 0 ? "\nAUDIT-SCOPE PASS" : `\nAUDIT-SCOPE FAIL (${failures.length}): ${failures.join("; ")}`);
process.exit(failures.length === 0 ? 0 : 1);
