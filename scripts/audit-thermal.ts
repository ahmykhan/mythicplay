/**
 * Headless FLIR audit — regression guard for the wallhack thermal bug
 * (2026-12-24): enemies were drawn as 2D projected silhouettes through
 * walls/hills. The replacement is the depth-tested two-pass render in
 * thermal.ts (cold override + layer-1 Fresnel heat, real depth buffer).
 *
 * No GL in CI, so: (a) source guards pin the architecture (pulse-only 2D
 * reveal, cold override + restore, depth-tested heat shader, smoke
 * staging, terrain rangefinder, ADS marker hygiene), and (b) a stubbed
 * renderer exercises ThermalPass.renderFrame on fake actors/vehicles to
 * verify pass order, material swap/restore, layer toggling, phantom
 * exclusion, dead-body cooling, and the Holo-Therm RT binding.
 *
 * Run: npx tsx scripts/audit-thermal.ts
 */
const failures: string[] = [];
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(name);
}
const { readFileSync } = await import("fs");
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

// ---------- source guards ----------
const thermalSrc = read("../src/game/thermal.ts");
const engineSrc = read("../src/game/engine.ts");
const localSrc = read("../src/game/local.ts");
const effectsSrc = read("../src/game/effects.ts");
const hudSrc = read("../src/components/Hud.tsx");
const drawOverlayBody = engineSrc.slice(
  engineSrc.indexOf("private drawThermalOverlay()"),
  engineSrc.indexOf("private drawTags("),
);

check("2D thermal canvas is Pulse-Scan-only (no thermalActive feeding it)",
  !drawOverlayBody.includes("thermalActive") && drawOverlayBody.includes("revealedUntil"));
check("frame routes thermal ADS through ThermalPass.renderFrame",
  engineSrc.includes("this.thermal.renderFrame(") && engineSrc.includes("this.local?.thermalActive"));
check("FLIR cold world uses scene.overrideMaterial Lambert (monochrome, no green grass)",
  thermalSrc.includes("scene.overrideMaterial") && thermalSrc.includes("MeshLambertMaterial") &&
  thermalSrc.includes("0x39414b") && thermalSrc.includes("0x2e394d"));
check("heat shader is depth-tested (never an X-ray pass)",
  thermalSrc.includes("depthTest: true") && thermalSrc.includes("LessEqualDepth") && !thermalSrc.includes("depthTest: false"));
check("override/background/fog fully restored after the pass",
  thermalSrc.includes("scene.overrideMaterial = null") && thermalSrc.includes("scene.background = prevBg"));
check("smoke hidden during both FLIR passes (thermal cuts smoke, not walls)",
  effectsSrc.includes("setThermalStage") && thermalSrc.includes("setThermalStage(1)") && thermalSrc.includes("setThermalStage(2)"));
check("Holo-Therm renders through a dedicated render target bound to the 3D screen",
  thermalSrc.includes("WebGLRenderTarget") && thermalSrc.includes("mat.map = this.rt.texture"));
check("fake HUD thermal washes deleted; FLIR telemetry present instead",
  !hudSrc.includes("rgba(255,120,30,0.30)") && !hudSrc.includes("rgba(255,255,255,0.20) 0%, rgba(210,220,240") &&
  hudSrc.includes("FLIR 6.0X"));
{
  const rfStart = localSrc.indexOf("private updateRangefinder");
  const rf = localSrc.slice(rfStart, localSrc.indexOf("/* ----", rfStart));
  check("rangefinder covers thermal optics + terrain heightfield + vehicles to 450 m",
    rf.includes('this.optic.mode === "thermal"') && rf.includes("getHeight") && rf.includes("450") && rf.includes("this.d.vehicles"));
}
check("ADS marker hygiene (pickups beacons, radios, tags, ping)",
  read("../src/game/pickups.ts").includes("setMarkersVisible") &&
  engineSrc.includes("setMarkersVisible(") &&
  engineSrc.includes('this.local?.scoped ? "0"') &&
  engineSrc.includes("local.scoped"));

// ---------- functional pass test with stubbed renderer ----------
const grad = { addColorStop() {} };
class FakeCanvas {
  width = 0; height = 0;
  getContext() {
    const self = this;
    return new Proxy({}, {
      get(_t, k) {
        if (k === "createLinearGradient" || k === "createRadialGradient") return () => grad;
        if (k === "measureText") return () => ({ width: 10 });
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
const { ThermalPass } = await import("../src/game/thermal");

type Obs = { override: boolean; layer1Only: boolean; enemyMat: string; enemyHeat: number; phantomMat: string; vehMat: string };
const observed: Obs[] = [];
const stages: number[] = [];
let rtBound: unknown = null;
let rtCleared = false;

const origMat = new THREE.MeshLambertMaterial({ color: 0x445566 });
function fakeSoldierRoot() {
  const root = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1.7, 0.3), origMat);
  const gun = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.12, 0.9), origMat);
  root.add(body, gun);
  return { root, body, gun };
}
function fakeActor(id: number, team: number, opts: { perk3?: string; alive?: boolean; deadFor?: number } = {}) {
  const s = fakeSoldierRoot();
  return {
    actor: {
      id, team, perk3: opts.perk3 ?? "",
      alive: opts.alive ?? true, deadFor: opts.deadFor ?? 0, air: 0,
      soldier: { root: s.root, gunMesh: s.gun },
    } as never,
    body: s.body, gun: s.gun,
  };
}
const me = fakeActor(1, 0);
const enemy = fakeActor(2, 1);
const phantom = fakeActor(3, 1, { perk3: "phantom" });
const corpse = fakeActor(4, 1, { alive: false, deadFor: 4 });
const mate = fakeActor(5, 0);
const vehGroup = new THREE.Group();
const vehBody = new THREE.Mesh(new THREE.BoxGeometry(4, 1.5, 1.8), origMat);
vehGroup.add(vehBody);
const veh = { exploded: false, disabled: false, speed: 3, seats: [-1], mesh: vehGroup } as never;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xbbccdd);
scene.fog = new THREE.Fog(0xbbccdd, 170, 640);
// NB: do not reparent soldier meshes into the scene — entry traversal walks soldier.root
scene.add(vehGroup);
const camera = new THREE.PerspectiveCamera(55, 1, 0.05, 2200);

const enemyBody = enemy.body;
const rendererStub = {
  autoClear: true,
  render(sc: THREE.Scene, cam: THREE.Camera) {
    const heatU = (enemyBody.material as THREE.ShaderMaterial).uniforms?.uHeat?.value;
    observed.push({
      override: sc.overrideMaterial !== null,
      layer1Only: cam.layers.mask === 2,
      enemyMat: (enemyBody.material as THREE.Material).type,
      enemyHeat: typeof heatU === "number" ? heatU : -1,
      phantomMat: (phantom.body.material as THREE.Material).type,
      vehMat: (vehBody.material as THREE.Material).type,
    });
  },
  setRenderTarget(t: unknown) { rtBound = t; if (t === null) rtCleared = true; },
};
const fxStub = { setThermalStage(s: number) { stages.push(s); } };
const pass = new ThermalPass(
  rendererStub as never,
  scene,
  camera,
  fxStub as never,
);
const actors = [me.actor, enemy.actor, phantom.actor, corpse.actor, mate.actor];

// direct (APEX) pass
pass.renderFrame(me.actor, actors, [veh], 1, null);
check("two passes: cold override first, layer-1 heat second",
  observed.length === 2 && observed[0].override && !observed[0].layer1Only && observed[1].layer1Only && !observed[1].override,
  JSON.stringify(observed.map((o) => [o.override, o.layer1Only])));
check("enemy soldiers swapped to heat shader for pass B (pass A hides them under the cold override)",
  observed[1].enemyMat === "ShaderMaterial" && observed[0].override === true);
check("PHANTOM enemy never swapped (cold-blooded)",
  observed[1].phantomMat !== "ShaderMaterial");
check("moving vehicle hull swapped hot in pass B",
  observed[1].vehMat === "ShaderMaterial");
check("smoke staging order 1 -> 2 -> 0 across the frame",
  stages.join(",") === "1,2,0", stages.join(","));
check("all materials + layers restored after the frame (no leaked state)",
  enemyBody.material === origMat && phantom.body.material === origMat && vehBody.material === origMat &&
  enemyBody.layers.mask === 1 && scene.overrideMaterial === null &&
  (scene.background as THREE.Color).getHex() === 0xbbccdd && camera.layers.mask === 1);

// corpse cooling: captured during a fresh pass (deadFor=4 => uHeat 0.5)
observed.length = 0; stages.length = 0;
const corpseHeat = { v: -1 };
const origRender = rendererStub.render.bind(rendererStub);
rendererStub.render = (sc: THREE.Scene, cam: THREE.Camera) => {
  if (cam.layers.mask === 2) {
    const m = corpse.body.material as THREE.ShaderMaterial;
    corpseHeat.v = typeof m.uniforms?.uHeat?.value === "number" ? m.uniforms.uHeat.value : -1;
  }
  origRender(sc, cam);
};
pass.renderFrame(me.actor, actors, [veh], 0, null);
check("corpse heat fades to half by 4 s (8 s cooldown)",
  Math.abs(corpseHeat.v - 0.5) < 0.01, `uHeat=${corpseHeat.v}`);

// HOLO-THERM screen path: RT bound to the screen mesh, cleared on exit
const screenMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.046, 0.042),
  new THREE.MeshBasicMaterial({ color: 0x24333d, transparent: true, opacity: 0.92 }));
pass.renderFrame(me.actor, actors, [veh], 0, screenMesh);
const sm = screenMesh.material as THREE.MeshBasicMaterial;
check("Holo-Therm screen receives the FLIR render target texture",
  sm.map !== null && rtBound === null && rtCleared, `map=${sm.map ? "bound" : "null"}`);
pass.clearScreen();
check("clearScreen detaches the RT and restores the dark glass",
  sm.map === null && sm.color.getHex() === 0x24333d);

console.log(failures.length === 0 ? "\nAUDIT-THERMAL PASS" : `\nAUDIT-THERMAL FAIL (${failures.length}): ${failures.join("; ")}`);
process.exit(failures.length === 0 ? 0 : 1);
