import * as THREE from "three";
import { PLANE, type Actor } from "./actor";
import type { Vehicle } from "./vehicles";
import type { Effects } from "./effects";

/**
 * Genuine depth-tested FLIR rendering for the thermal optics.
 *
 * Two-pass render, active only while ADS through a live thermal optic:
 *  pass A draws the whole scene with a cold-world override material
 *  (charcoal / slate Lambert), which also writes the real depth buffer;
 *  pass B draws ONLY layer-1 objects (hot soldiers / vehicles / flashes /
 *  flames) with additive Fresnel heat shaders, depth-tested against that
 *  buffer (`depthTest: true`, `LessEqualDepth` for coincident silhouettes).
 * Walls, hills and cover therefore occlude heat signatures exactly like
 * real FLIR. Smoke sprites are hidden for both passes (thermal cuts
 * through smoke, never through solid geometry).
 *
 * The APEX THERMAL 6.0x renders straight to the canvas (the DOM scope
 * overlay blacks out everything outside the lens). The HOLO-THERM renders
 * the same two passes into a small render target whose texture feeds the
 * 3D screen mesh, so only the little glass pane shows thermal.
 *
 * All materials/targets are pre-allocated once; per-frame work is uniform
 * updates and material swaps on the (few) hot actors. Pod/gun meshes get a
 * cooler shade of the same shader so figures read as armed soldiers.
 * PHANTOM-perk enemies are never swapped: they stay cold in pass A.
 * Dead bodies cool from hot to cold over 8 s (`uHeat` fade).
 */

const HEAT_VERT = /* glsl */ `
varying vec3 vN;
varying vec3 vV;
void main() {
  vN = normalize(normalMatrix * normal);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vV = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

const HEAT_FRAG = /* glsl */ `
uniform vec3 uCore;
uniform vec3 uEdge;
uniform vec3 uCold;
uniform float uHeat;
varying vec3 vN;
varying vec3 vV;
void main() {
  float fr = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 1.6);
  vec3 hot = mix(uCore, uEdge, fr);
  gl_FragColor = vec4(mix(uCold, hot, uHeat), 1.0);
}`;

interface HotEntry {
  meshes: THREE.Mesh[];
  orig: THREE.Material[];
  heat: THREE.ShaderMaterial;
  gunHeat: THREE.ShaderMaterial | null;
  gunMesh: THREE.Mesh | null;
  /** soldier.root.userData.glbStamp at cache time (GLB avatar arrival bumps it) */
  stamp: number;
}

function makeHeatMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: HEAT_VERT,
    fragmentShader: HEAT_FRAG,
    uniforms: {
      uCore: { value: new THREE.Color(0xffffff) },
      uEdge: { value: new THREE.Color(0xc8d2dc) },
      uCold: { value: new THREE.Color(0x39414b) },
      uHeat: { value: 1 },
    },
    depthTest: true,
    depthFunc: THREE.LessEqualDepth,
  });
}

interface Pal {
  coldWorld: number; fog: number;
  core: THREE.Color; edge: THREE.Color; coldBody: THREE.Color;
  gunCore: THREE.Color; gunEdge: THREE.Color;
}

const PAL: Record<"white" | "orange", Pal> = {
  white: {
    coldWorld: 0x39414b, fog: 0x14181d,
    core: new THREE.Color(0xffffff), edge: new THREE.Color(0xc8d2dc), coldBody: new THREE.Color(0x39414b),
    gunCore: new THREE.Color(0x9aa6b2), gunEdge: new THREE.Color(0x5d6874),
  },
  orange: {
    coldWorld: 0x2e394d, fog: 0x0e141f,
    core: new THREE.Color(0xfff2b2), edge: new THREE.Color(0xff6a00), coldBody: new THREE.Color(0x2e394d),
    gunCore: new THREE.Color(0xb08a4a), gunEdge: new THREE.Color(0x7a4a1e),
  },
} ;

export class ThermalPass {
  private readonly coldWhite = new THREE.MeshLambertMaterial({ color: PAL.white.coldWorld });
  private readonly coldOrange = new THREE.MeshLambertMaterial({ color: PAL.orange.coldWorld });
  private readonly bgWhite = new THREE.Color(PAL.white.fog);
  private readonly bgOrange = new THREE.Color(PAL.orange.fog);
  private readonly rt = new THREE.WebGLRenderTarget(512, 512);
  private readonly cam2 = new THREE.PerspectiveCamera(55, 1, 0.05, 2200);
  private readonly actorEntries = new WeakMap<Actor, HotEntry>();
  private readonly vehicleEntries = new WeakMap<Vehicle, HotEntry>();
  private boundScreen: THREE.Mesh | null = null;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.PerspectiveCamera,
    private readonly fx: Effects,
  ) {}

  /** Detach the render-target texture from the Holo-Therm screen (if bound). */
  clearScreen() {
    if (!this.boundScreen) return;
    const mat = this.boundScreen.material as THREE.MeshBasicMaterial;
    mat.map = null;
    mat.color.setHex(0x24333d);
    mat.needsUpdate = true;
    this.boundScreen = null;
  }

  private actorEntry(a: Actor): HotEntry {
    const stamp = (a.soldier.root.userData.glbStamp as number) ?? 0;
    const hit = this.actorEntries.get(a);
    if (hit && hit.stamp === stamp) return hit;
    const meshes: THREE.Mesh[] = [];
    a.soldier.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) meshes.push(m);
    });
    const e: HotEntry = {
      meshes,
      orig: meshes.map((m) => m.material as THREE.Material),
      heat: hit?.heat ?? makeHeatMaterial(),
      gunHeat: hit?.gunHeat ?? makeHeatMaterial(),
      gunMesh: a.soldier.gunMesh,
      stamp,
    };
    this.actorEntries.set(a, e);
    return e;
  }

  private vehicleEntry(v: Vehicle): HotEntry {
    const hit = this.vehicleEntries.get(v);
    if (hit) return hit;
    const meshes: THREE.Mesh[] = [];
    v.mesh.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) meshes.push(m);
    });
    const e: HotEntry = {
      meshes,
      orig: meshes.map((m) => m.material as THREE.Material),
      heat: makeHeatMaterial(),
      gunHeat: null,
      gunMesh: null,
      stamp: 0,
    };
    this.vehicleEntries.set(v, e);
    return e;
  }

  private setUniforms(mat: THREE.ShaderMaterial, pal: Pal, heat: number, gun: boolean) {
    const u = mat.uniforms;
    (u.uCore.value as THREE.Color).copy(gun ? pal.gunCore : pal.core);
    (u.uEdge.value as THREE.Color).copy(gun ? pal.gunEdge : pal.edge);
    u.uCold.value.copy(pal.coldBody);
    u.uHeat.value = heat;
  }

  /**
   * Render one thermal frame. `screenMesh` non-null (HOLO-THERM) routes the
   * passes through the render target and binds it to the 3D screen;
   * null renders straight to the canvas (APEX scope lens).
   */
  renderFrame(me: Actor, actors: Actor[], vehicles: Vehicle[], palIndex: number, screenMesh: THREE.Mesh | null) {
    const pal = palIndex === 1 ? PAL.white : PAL.orange;
    const swapped: HotEntry[] = [];
    const apply = (e: HotEntry) => {
      for (const m of e.meshes) {
        m.material = e.gunHeat && m === e.gunMesh ? e.gunHeat : e.heat;
        m.layers.enable(1);
      }
      swapped.push(e);
    };

    for (const a of actors) {
      if (a.id === me.id || a.air === PLANE) continue;
      const phantom = a.team !== me.team && a.perk3 === "phantom";
      if (phantom) continue; // cold-blooded: stays in the cold pass, blends with the world
      const heat = a.alive ? 1 : Math.max(0, 1 - a.deadFor / 8);
      if (heat < 0.03) continue;
      const e = this.actorEntry(a);
      this.setUniforms(e.heat, pal, heat, false);
      if (e.gunHeat) this.setUniforms(e.gunHeat, pal, heat * 0.85, true);
      apply(e);
    }
    for (const v of vehicles) {
      if (v.exploded) continue;
      const burning = v.disabled;
      const hot = burning ? 1 : v.speed > 0.5 || v.seats.some((s) => s >= 0) ? 0.75 : 0;
      if (hot <= 0) continue;
      const e = this.vehicleEntry(v);
      this.setUniforms(e.heat, pal, hot, false);
      apply(e);
    }

    const scene = this.scene;
    const prevBg = scene.background;
    const prevFogColor = scene.fog ? scene.fog.color.getHex() : null;
    this.fx.setThermalStage(1);
    scene.overrideMaterial = palIndex === 1 ? this.coldWhite : this.coldOrange;
    const bg = palIndex === 1 ? this.bgWhite : this.bgOrange;
    scene.background = bg;
    if (scene.fog) scene.fog.color.copy(bg);

    const renderPasses = (cam: THREE.Camera) => {
      cam.layers.set(0);
      this.renderer.autoClear = true;
      this.renderer.render(scene, cam);
      this.fx.setThermalStage(2);
      scene.overrideMaterial = null;
      cam.layers.set(1);
      this.renderer.autoClear = false;
      this.renderer.render(scene, cam);
      cam.layers.set(0);
      this.renderer.autoClear = true;
    };

    if (screenMesh) {
      this.cam2.fov = this.camera.fov;
      this.cam2.aspect = 1;
      this.cam2.position.copy(this.camera.position);
      this.cam2.quaternion.copy(this.camera.quaternion);
      this.cam2.updateProjectionMatrix();
      this.cam2.updateMatrixWorld(true);
      this.renderer.setRenderTarget(this.rt);
      renderPasses(this.cam2);
      this.renderer.setRenderTarget(null);
      const mat = screenMesh.material as THREE.MeshBasicMaterial;
      if (this.boundScreen !== screenMesh || !mat.map) {
        mat.map = this.rt.texture;
        mat.color.setHex(0xffffff);
        mat.needsUpdate = true;
        this.boundScreen = screenMesh;
      }
    } else {
      this.clearScreen();
      renderPasses(this.camera);
    }

    // ---- restore everything: zero leaked state
    scene.overrideMaterial = null;
    scene.background = prevBg;
    if (scene.fog && prevFogColor !== null) scene.fog.color.setHex(prevFogColor);
    this.fx.setThermalStage(0);
    for (const e of swapped) {
      for (let i = 0; i < e.meshes.length; i++) {
        const m = e.meshes[i];
        if (m.material === e.heat || m.material === e.gunHeat) m.material = e.orig[i];
        m.layers.disable(1);
      }
    }
  }
}
