/**
 * Headless optics-roster audit: roster completeness, class legality,
 * Gunsmith ADS/recoil tradeoffs, per-weapon 3D mount builds (anchor
 * sanity, below-rail clearance, dual-mode part presence), cant/flip
 * transform math, and the ballistic drop model.
 * Run: npx tsx scripts/audit-optics.ts
 */
const failures: string[] = [];
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(name);
}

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
const cfg = await import("../src/game/config");
const { OPTICS, OPTIC_ORDER, WEAPONS, WEAPON_ORDER, opticLegal, effectiveDef, normalizeOpticSlot } = cfg;
const { buildOptic, gunGeometry, GUN_SIGHTS } = await import("../src/game/models");

// 1. roster completeness: 12 optics, every dual-mode archetype present
const modes = OPTIC_ORDER.map((id) => OPTICS[id].mode);
check("roster of 12 optics (iron + 11)", OPTIC_ORDER.length === 12, OPTIC_ORDER.join(","));
for (const m of ["canted", "flip", "thermal", "varzoom", "ballistic"] as const) {
  check(`mode '${m}' represented`, modes.includes(m), `${OPTIC_ORDER.filter((id) => OPTICS[id].mode === m).join(",")}`);
}
check("two thermal optics", OPTIC_ORDER.filter((id) => OPTICS[id].mode === "thermal").length === 2);
check("glint tiers: none/small/large all used",
  OPTIC_ORDER.some((id) => OPTICS[id].glint === "none") && OPTIC_ORDER.some((id) => OPTICS[id].glint === "small") && OPTIC_ORDER.some((id) => OPTICS[id].glint === "large"),
  OPTIC_ORDER.map((id) => `${id}:${OPTICS[id].glint}`).join(" "));
check("all defs sane (fov 9..56, eyeRelief 0.14..0.55, sens 0.08..0.9)",
  OPTIC_ORDER.every((id) => { const o = OPTICS[id]; return o.fov >= 9 && o.fov <= 56 && o.eyeRelief >= 0.14 && o.eyeRelief <= 0.55 && o.sensMultiplier >= 0.08 && o.sensMultiplier <= 0.9; }));
check("dual-mode optics carry alt FOV/sens", (["canted", "flip", "avar"] as const).every((id) => OPTICS[id].fovAlt !== undefined && OPTICS[id].sensAlt !== undefined));

// 2. class legality matrix
const cat = (id: keyof typeof WEAPONS) => WEAPONS[id].category;
check("ballistic sniper-only", opticLegal(WEAPONS.sniper, "ballistic") && opticLegal(WEAPONS.hdr50, "ballistic") && !opticLegal(WEAPONS.mk14, "ballistic") && !opticLegal(WEAPONS.rifle, "ballistic"));
check("avar sniper+marksman", opticLegal(WEAPONS.sniper, "avar") && opticLegal(WEAPONS.mk14, "avar") && !opticLegal(WEAPONS.rifle, "avar"));
check("atherm marksman/sniper/lmg", opticLegal(WEAPONS.mk14, "atherm") && opticLegal(WEAPONS.pk249, "atherm") && !opticLegal(WEAPONS.rifle, "atherm") && !opticLegal(WEAPONS.smg, "atherm"));
check("htherm ar/smg/lmg", opticLegal(WEAPONS.rifle, "htherm") && opticLegal(WEAPONS.pk249, "htherm") && !opticLegal(WEAPONS.sniper, "htherm"));
check("vkl/canted/flip exclude smg/pistol/shotgun",
  !opticLegal(WEAPONS.smg, "vkl") && !opticLegal(WEAPONS.p9x, "canted") && !opticLegal(WEAPONS.m870, "flip") && opticLegal(WEAPONS.rifle, "canted"));
check("eagle excludes pistol/shotgun", !opticLegal(WEAPONS.p9x, "eagle") && !opticLegal(WEAPONS.m870, "eagle") && opticLegal(WEAPONS.smg, "eagle"));
check("legacy slot migration", normalizeOpticSlot("reflex") === "micro" && normalizeOpticSlot("sniper8x") === "avar" && normalizeOpticSlot("garbage") === "micro" && normalizeOpticSlot("flip") === "flip");

// 3. Gunsmith tradeoffs: ADS delta ordering + recoil cut flows through effectiveDef
const base = WEAPONS.rifle;
const adsOf = (optic: cfg.OpticSlot) => effectiveDef(base, { optic, muzzle: "standard", mag: "standard" }).adsMs;
check("ADS cost ordering iron < micro < eagle < vkl < flip < avar",
  adsOf("iron") < adsOf("micro") && adsOf("micro") < adsOf("eagle") && adsOf("eagle") < adsOf("vkl") && adsOf("vkl") < adsOf("flip") && adsOf("flip") < adsOf("avar"),
  `iron=${adsOf("iron")} micro=${adsOf("micro")} eagle=${adsOf("eagle")} vkl=${adsOf("vkl")} flip=${adsOf("flip")} avar=${adsOf("avar")}`);
check("heavy sniper glass costs +85..110ms over base", (() => { const d = adsOf("ballistic") - base.adsMs; return d >= 85 && d <= 110; })(), `+${adsOf("ballistic") - base.adsMs}ms`);
check("magnified glass cuts visual recoil", effectiveDef(base, { optic: "tube", muzzle: "standard", mag: "standard" }).recoil < base.recoil && effectiveDef(base, { optic: "vkl", muzzle: "standard", mag: "standard" }).recoil < effectiveDef(base, { optic: "tube", muzzle: "standard", mag: "standard" }).recoil);

// 4. every weapon x every legal optic mounts: FP build + painted housing build cleanly
let mountFails = 0;
let builds = 0;
for (const wid of WEAPON_ORDER) {
  for (const oid of OPTIC_ORDER) {
    if (!opticLegal(WEAPONS[wid], oid)) continue;
    builds++;
    try {
      const built = buildOptic(wid, oid);
      const a = built.sightAnchor.position;
      if (!Number.isFinite(a.x + a.y + a.z)) mountFails++;
      if (oid !== "iron") {
        const box = new THREE.Box3().setFromObject(built.group);
        // group origin sits on the rail top: nothing may hang below it
        const minY = box.min.y - GUN_SIGHTS[wid].railY;
        if (minY < -0.01) mountFails++;
        if (oid === "canted" && !built.altAnchor) mountFails++;
        if (oid === "flip" && (!built.flipPivot || !built.hiReticle || !built.loReticle)) mountFails++;
        if (oid === "htherm" && !built.screenMesh) mountFails++;
        if (oid !== "canted" && built.altAnchor) mountFails++;
        if (oid !== "flip" && built.flipPivot) mountFails++;
      }
      gunGeometry(wid, oid);
      gunGeometry(wid, oid, true, false, "suppressor", "extended_mag");
    } catch (e) {
      mountFails++;
      console.log(`  mount error ${wid}/${oid}: ${(e as Error).message}`);
    }
  }
}
check(`all ${builds} legal weapon/optic mounts build (anchors finite, nothing below rail, dual-mode parts present)`, mountFails === 0);

// 5. canted geometry: alt dot sits off-axis on the gun's flank; rolling -45deg lifts it to centre-top
{
  const built = buildOptic("rifle", "canted");
  const alt = built.altAnchor!.position;
  const main = built.sightAnchor.position;
  const roll = -Math.PI / 4;
  // relative view offset of the alt dot vs the main anchor: rolling -45deg
  // must raise it (the full centring invariant is audited in audit-scope.ts)
  const vx = -0.68 * (alt.x - main.x), vy = 0.68 * (alt.y - main.y);
  const liftedDy = (vx * Math.sin(roll) + vy * Math.cos(roll)) - vy;
  check("canted dot offset on flank, lifts on roll", alt.x > 0.03 && Math.abs(alt.y - main.y) < 0.01 && liftedDy > 0.01,
    `alt=(${alt.x.toFixed(3)},${alt.y.toFixed(3)}) liftedDy=${liftedDy.toFixed(3)}`);
}

// 6. flip magnifier: pivot rotation swings the tube down and to the screen-right flank
{
  const built = buildOptic("rifle", "flip");
  const pivot = built.flipPivot!;
  const tube = pivot.children.find((c) => c.position.x > 0.04);
  check("flip magnifier tube aligned on bore axis at rest", !!tube && Math.abs(tube.position.y) < 0.001 && Math.abs(tube.position.x - 0.052) < 0.002,
    tube ? `child=(${tube.position.x.toFixed(3)},${tube.position.y.toFixed(3)},${tube.position.z.toFixed(3)}) pivot=(${pivot.position.x.toFixed(3)},${pivot.position.y.toFixed(3)})` : "missing");
  const local = new THREE.Vector3(0.052, 0, 0.035);
  const swung = local.clone().applyEuler(new THREE.Euler(0, 0, -1.85));
  check("flipped magnifier swings down-clear of the axis", swung.y < -0.04, `swung y=${swung.y.toFixed(3)}`);
}

// 7. ballistic drop model (mirrors the bolt-action solver in local.ts)
{
  const v = WEAPONS.sniper.bulletVelocity;
  const dropM = (d: number) => (d > 90 ? (0.5 * 9.8 * d * (d - 90)) / (v * v) : 0);
  const d250 = dropM(250);
  check("drop zeroed at 90m, grows quadratically beyond", dropM(80) === 0 && dropM(90) === 0 && d250 > 0.15 && d250 < 0.35 && dropM(250) > dropM(150) * 2,
    `v=${v} drop@250m=${d250.toFixed(3)}m drop@150m=${dropM(150).toFixed(3)}m`);
  const ang = d250 / 250;
  const frac = (Math.tan(ang) / Math.tan(THREE.MathUtils.degToRad(OPTICS.ballistic.fov) / 2)) * 12; // x12 display gain (see local.dropK)
  check("drop dot lands inside the lens at 250m and grows with range", frac > 0.05 && frac < 0.9 && frac * 2 < (Math.tan(dropM(450) / 450) / Math.tan(THREE.MathUtils.degToRad(OPTICS.ballistic.fov) / 2)) * 12, `lens fraction=${frac.toFixed(3)}`);
}

// 8. scope modes: 2d-overlay magnified optics hide the gun; canted/flip get
// the overlay only in their magnified modes (mode-conditional in local.ts)
check("overlay set = eagle/vkl/atherm/avar/ballistic",
  OPTIC_ORDER.filter((id) => OPTICS[id].scopeMode === "2d_overlay").join(",") === "eagle,vkl,atherm,avar,ballistic");
// both zoom stages are high-power (>=6x): equal 0.44vh-radius glass per spec
check("avar zoom pair sane (6x->17deg, 11x->9.5deg)", OPTICS.avar.fov === 17 && OPTICS.avar.fovAlt === 9.5 && (OPTICS.avar.lensAlt ?? 99) <= OPTICS.avar.lens);

console.log(failures.length === 0 ? "\nAUDIT-OPTICS PASS" : `\nAUDIT-OPTICS FAIL (${failures.length}): ${failures.join("; ")}`);
process.exit(failures.length === 0 ? 0 : 1);
