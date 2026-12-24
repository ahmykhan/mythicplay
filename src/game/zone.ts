import * as THREE from "three";
import * as Tex from "./textures";
import { TAU, lerp, rand } from "./utils";
import { PLAY_RADIUS } from "./world";
import type { ZonePhaseDef } from "./mapDef";

export interface Circle {
  x: number;
  z: number;
  r: number;
}

const PHASES = [
  { wait: 90, shrink: 45, r: 175 },
  { wait: 45, shrink: 40, r: 118 },
  { wait: 35, shrink: 35, r: 66 },
  { wait: 35, shrink: 40, r: 30 },
  { wait: 30, shrink: 35, r: 6 },
];

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.ceil(s % 60) % 60).padStart(2, "0")}`;

/**
 * Layer A — animated turbulent gas wall: open-ended cylinder with two
 * counter-scrolling FBM noise octaves. Dense mustard-olive base (#5d731b)
 * burning into a sickly chartreuse rim (#b8de36) low down, ragged rising
 * tendrils toward the top so it never reads as a hard plastic tube.
 */
export function createToxicGasWallMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
    uniforms: {
      uTime: { value: 0 },
      uBaseColor: { value: new THREE.Color(0x5d731b) },
      uEdgeColor: { value: new THREE.Color(0xb8de36) },
      uOpacity: { value: 0.72 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uBaseColor;
      uniform vec3 uEdgeColor;
      uniform float uOpacity;
      varying vec2 vUv;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = hash(i);
        float b = hash(i + vec2(1.0, 0.0));
        float c = hash(i + vec2(0.0, 1.0));
        float d = hash(i + vec2(1.0, 1.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float amp = 0.5;
        for (int i = 0; i < 4; i++) {
          v += amp * noise(p);
          p *= 2.05;
          amp *= 0.5;
        }
        return v;
      }

      void main() {
        // two counter-scrolling swirling vapor layers
        vec2 uv1 = vec2(vUv.x * 28.0 + uTime * 0.14, vUv.y * 4.5 - uTime * 0.22);
        vec2 uv2 = vec2(vUv.x * 46.0 - uTime * 0.09, vUv.y * 7.0 - uTime * 0.34);

        float n1 = fbm(uv1);
        float n2 = fbm(uv2 + vec2(n1 * 1.4, -n1 * 0.8));
        float plume = smoothstep(0.24, 0.86, n1 * 0.55 + n2 * 0.55);

        // thick billowing base, ragged wispy smoke top
        float heightFade = 1.0 - smoothstep(0.32 + plume * 0.26, 0.96, vUv.y);
        float groundDensity = smoothstep(0.0, 0.12, 1.0 - vUv.y);

        // brighter toxic highlight along the upper wispy curl edges & low border
        float edgeMask = smoothstep(0.38, 0.78, plume) * (1.0 - vUv.y * 0.65);
        vec3 col = mix(uBaseColor, uEdgeColor, edgeMask * 0.78);

        float alpha = uOpacity * (0.42 + plume * 0.58) * heightFade * groundDensity;
        if (alpha < 0.02) discard;

        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.85));
      }
    `,
  });
}

interface PuffParam {
  off: number; // radians around the camera-facing arc
  radOff: number;
  h0: number;
  riseAmp: number;
  riseSpeed: number;
  scale: number;
  phase: number;
  spin: number;
}

interface SporeSeed {
  x: number;
  y: number;
  z: number;
  drift: number;
  rise: number;
  phase: number;
}

const PUFFS = 90;
const MIST = 56;
const SPORES = 80;

/**
 * The toxic playzone: a host-simulated shrinking circle (`update`, called by
 * Match) plus a purely cosmetic 3-layer volumetric gas rendering stack driven
 * per-client from `updateVisuals` (shader wall + billowing border puffs +
 * ground mist/spores), so guests and host see the same animated border.
 */
export class Zone {
  current: Circle = { x: 0, z: 0, r: 255 };
  next: Circle = { x: 0, z: 0, r: 175 };
  shrinking = false;
  finished = false;
  private from: Circle = { x: 0, z: 0, r: 255 };
  private phase = 0;
  /** active map's circle phases (Sector 04 defaults; engine swaps per map) */
  private phases: ZonePhaseDef[] = PHASES;
  private pois: { x: number; z: number }[] = [];
  timer = 0;
  private pace = 1;
  private readonly mesh: THREE.Mesh<THREE.CylinderGeometry, THREE.ShaderMaterial>;
  private readonly puffs: THREE.InstancedMesh;
  private readonly mist: THREE.InstancedMesh;
  private readonly spores: THREE.Points;
  private readonly sporePos: Float32Array;
  private readonly puffParams: PuffParam[] = [];
  private readonly mistParams: PuffParam[] = [];
  private readonly sporeSeeds: SporeSeed[] = [];
  private readonly dummy = new THREE.Object3D();
  private time = 0;

  constructor(scene: THREE.Scene, phases?: ZonePhaseDef[]) {
    if (phases) this.setPhases(phases);
    this.mesh = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 128, 1, true), createToxicGasWallMaterial());
    this.mesh.renderOrder = 5;
    this.mesh.visible = false;
    this.mesh.frustumCulled = false;

    const puffTex = Tex.puffTexture();
    // Layer B — billowing border puffs (yaw billboards hugging the camera-side arc)
    this.puffs = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: puffTex, transparent: true, opacity: 0.4, depthWrite: false, fog: false }),
      PUFFS,
    );
    this.puffs.renderOrder = 6;
    this.puffs.frustumCulled = false;
    this.puffs.visible = false;
    const c = new THREE.Color();
    for (let i = 0; i < PUFFS; i++) {
      this.puffParams.push({
        off: rand(-1, 1),
        radOff: rand(-2.5, 2.5),
        h0: rand(1.5, 9),
        riseAmp: rand(5, 16),
        riseSpeed: rand(0.25, 0.7),
        scale: rand(9, 20),
        phase: rand(0, TAU),
        spin: rand(-0.25, 0.25),
      });
      c.setHSL(rand(0.18, 0.24), rand(0.45, 0.7), rand(0.26, 0.42));
      this.puffs.setColorAt(i, c);
    }
    // Layer C — ground-hugging mist sheets (flat quads creeping along the border)
    const mistGeo = new THREE.PlaneGeometry(1, 1);
    mistGeo.rotateX(-Math.PI / 2);
    this.mist = new THREE.InstancedMesh(
      mistGeo,
      new THREE.MeshBasicMaterial({ map: puffTex, transparent: true, opacity: 0.26, depthWrite: false, fog: false }),
      MIST,
    );
    this.mist.renderOrder = 6;
    this.mist.frustumCulled = false;
    this.mist.visible = false;
    for (let i = 0; i < MIST; i++) {
      this.mistParams.push({
        off: rand(-1.25, 1.25),
        radOff: rand(-4, 4),
        h0: rand(0.4, 1.6),
        riseAmp: rand(1.2, 2.6),
        riseSpeed: rand(0.15, 0.4),
        scale: rand(12, 26),
        phase: rand(0, TAU),
        spin: rand(-0.12, 0.12),
      });
      c.setHSL(rand(0.19, 0.25), rand(0.4, 0.65), rand(0.3, 0.45));
      this.mist.setColorAt(i, c);
    }
    // Layer C (cont.) — drifting toxic spore motes around the player
    this.sporePos = new Float32Array(SPORES * 3);
    const sporeGeo = new THREE.BufferGeometry();
    sporeGeo.setAttribute("position", new THREE.BufferAttribute(this.sporePos, 3));
    this.spores = new THREE.Points(
      sporeGeo,
      new THREE.PointsMaterial({
        map: Tex.softDotTexture(), size: 0.16, transparent: true, opacity: 0.85,
        color: 0xc8e64c, depthWrite: false, sizeAttenuation: true,
      }),
    );
    this.spores.renderOrder = 7;
    this.spores.frustumCulled = false;
    this.spores.visible = false;
    for (let i = 0; i < SPORES; i++) {
      this.sporeSeeds.push({
        x: rand(-20, 20), y: rand(0, 3.4), z: rand(-20, 20),
        drift: rand(-0.6, 1.4), rise: rand(0.1, 0.5), phase: rand(0, TAU),
      });
    }
    scene.add(this.mesh, this.puffs, this.mist, this.spores);
  }

  reset(pace: number) {
    this.current = { x: 0, z: 0, r: PLAY_RADIUS };
    this.phase = 0;
    this.pace = pace;
    this.shrinking = false;
    this.finished = false;
    this.pickNext();
    this.timer = this.phases[0].wait * pace;
    this.mesh.visible = true;
    this.puffs.visible = true;
    this.mist.visible = true;
    this.sync();
  }

  /** Swap in a map's phase table and restore the full-size starting circle. */
  setPhases(phases: ZonePhaseDef[]) {
    this.phases = phases;
    this.current = { x: 0, z: 0, r: PLAY_RADIUS };
    this.next = { x: 0, z: 0, r: phases[0].r };
    this.from = { x: 0, z: 0, r: PLAY_RADIUS };
    this.phase = 0;
    this.finished = false;
    this.shrinking = false;
  }

  hide() {
    this.mesh.visible = false;
    this.puffs.visible = false;
    this.mist.visible = false;
    this.spores.visible = false;
  }

  /** Apply host-authoritative state on the guest side. */
  setRemote(x: number, z: number, r: number, nx: number, nz: number, nr: number, shrinking: boolean, finished: boolean, timeLeft: number) {
    this.current.x = x;
    this.current.z = z;
    this.current.r = r;
    this.next = { x: nx, z: nz, r: nr };
    this.shrinking = shrinking;
    this.finished = finished;
    this.timer = timeLeft;
    this.mesh.visible = true;
    this.puffs.visible = true;
    this.mist.visible = true;
    this.sync();
  }

  /** POI list for late-circle building rotations (wired by the engine from world.pois). */
  setPois(pois: readonly { x: number; z: number }[]) {
    this.pois = [...pois];
  }

  private pickNext() {
    const p = this.phases[this.phase];
    // Zones 4-5 rotate building-to-building: bias the centre onto a POI inside the live circle
    if (this.phase >= 3 && this.pois.length) {
      const poiC = poiTargetCircle(this.current.x, this.current.z, this.current.r, this.pois);
      if (poiC) {
        this.next = { x: poiC.x, z: poiC.z, r: p.r };
        const maxD = Math.max(0, PLAY_RADIUS - 6 - p.r);
        const cd = Math.hypot(this.next.x, this.next.z);
        if (cd > maxD && cd > 0) {
          this.next.x *= maxD / cd;
          this.next.z *= maxD / cd;
        }
        return;
      }
    }
    const slack = Math.max(0, Math.min(this.current.r, 230) - p.r) * 0.75;
    const a = rand(0, TAU);
    const d = Math.sqrt(Math.random()) * slack;
    this.next = { x: this.current.x + Math.cos(a) * d, z: this.current.z + Math.sin(a) * d, r: p.r };
    // keep the closing circle on the island: never centre it off the play area
    const maxD = Math.max(0, PLAY_RADIUS - 6 - p.r);
    const cd = Math.hypot(this.next.x, this.next.z);
    if (cd > maxD && cd > 0) {
      this.next.x *= maxD / cd;
      this.next.z *= maxD / cd;
    }
  }

  update(dt: number): "shrink" | "settled" | null {
    if (this.finished) return null;
    let event: "shrink" | "settled" | null = null;
    this.timer -= dt;
    if (!this.shrinking) {
      if (this.timer <= 0) {
        this.shrinking = true;
        this.from = { ...this.current };
        this.timer = this.phases[this.phase].shrink * this.pace;
        event = "shrink";
      }
    } else {
      const t = 1 - Math.max(0, this.timer) / (this.phases[this.phase].shrink * this.pace);
      this.current.x = lerp(this.from.x, this.next.x, t);
      this.current.z = lerp(this.from.z, this.next.z, t);
      this.current.r = lerp(this.from.r, this.next.r, t);
      if (this.timer <= 0) {
        this.shrinking = false;
        this.phase++;
        event = "settled";
        if (this.phase >= this.phases.length) this.finished = true;
        else {
          this.pickNext();
          this.timer = this.phases[this.phase].wait * this.pace;
        }
      }
      this.sync();
    }
    return event;
  }

  /** 0 = first circle … 2 = third circle, 3+ = late circles */
  get phaseIndex() {
    return this.phase;
  }

  get label() {
    if (this.finished) return "FINAL CIRCLE";
    const t = Math.max(0, this.timer);
    return this.shrinking ? `ZONE CLOSING ${clock(t)}` : `ZONE SHRINKS IN ${clock(t)}`;
  }

  contains(x: number, z: number) {
    return Math.hypot(x - this.current.x, z - this.current.z) <= this.current.r;
  }

  /** Signed distance from the border: <0 safely inside, >0 in the gas. */
  edgeDistance(x: number, z: number) {
    return Math.hypot(x - this.current.x, z - this.current.z) - this.current.r;
  }

  /**
   * Per-frame cosmetic pass (every client): advance the wall shader and
   * redistribute the billowing puffs/mist along the arc nearest the camera,
   * plus spore motes when near or inside the gas. Runs no simulation.
   */
  updateVisuals(dt: number, camX: number, camY: number, camZ: number, groundAt: (x: number, z: number) => number) {
    if (!this.mesh.visible) return;
    this.time += Math.min(dt, 0.05);
    const t = this.time;
    const u = this.mesh.material.uniforms;
    u.uTime.value = t;
    u.uOpacity.value = this.shrinking || this.phase > 0 ? 0.72 : 0.34;
    const { x: cx, z: cz, r } = this.current;
    const baseAng = Math.atan2(camZ - cz, camX - cx);
    const dummy = this.dummy;

    for (let i = 0; i < PUFFS; i++) {
      const p = this.puffParams[i];
      const ang = baseAng + p.off + Math.sin(t * 0.07 + p.phase) * 0.04;
      const rr = r + p.radOff + Math.sin(t * 0.25 + p.phase) * 1.6;
      const x = cx + Math.cos(ang) * rr;
      const z = cz + Math.sin(ang) * rr;
      const rise = 0.5 + 0.5 * Math.sin(t * p.riseSpeed + p.phase * 3.1);
      const y = groundAt(x, z) + p.h0 + rise * p.riseAmp;
      dummy.position.set(x, y, z);
      dummy.lookAt(camX, y, camZ);
      dummy.rotateZ(p.spin * t + p.phase);
      const s = p.scale * (1 + 0.13 * Math.sin(t * 0.6 + p.phase * 2));
      dummy.scale.set(s, s, 1);
      dummy.updateMatrix();
      this.puffs.setMatrixAt(i, dummy.matrix);
    }
    this.puffs.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < MIST; i++) {
      const p = this.mistParams[i];
      const ang = baseAng + p.off + Math.sin(t * 0.05 + p.phase) * 0.05;
      const rr = r + p.radOff + Math.sin(t * 0.18 + p.phase) * 2.2;
      const x = cx + Math.cos(ang) * rr;
      const z = cz + Math.sin(ang) * rr;
      const bob = 0.5 + 0.5 * Math.sin(t * p.riseSpeed + p.phase * 2.3);
      dummy.position.set(x, groundAt(x, z) + p.h0 + bob * p.riseAmp, z);
      dummy.rotation.set(0, p.spin * t + p.phase, 0);
      dummy.scale.set(p.scale, p.scale * 0.75, 1);
      dummy.updateMatrix();
      this.mist.setMatrixAt(i, dummy.matrix);
    }
    this.mist.instanceMatrix.needsUpdate = true;

    // spores only matter within 25m of the edge or inside the gas
    const edge = this.edgeDistance(camX, camZ);
    this.spores.visible = edge > -25;
    if (this.spores.visible) {
      const wrap = (v: number, m: number) => ((v % m) + m) % m;
      for (let i = 0; i < SPORES; i++) {
        const sd2 = this.sporeSeeds[i];
        const ox = wrap(sd2.x + t * sd2.drift + 20, 40) - 20;
        const oz = wrap(sd2.z + Math.sin(t * 0.3 + sd2.phase) * 2 + 20, 40) - 20;
        const wx = camX + ox;
        const wz = camZ + oz;
        const wy = groundAt(wx, wz) + 0.4 + wrap(sd2.y + t * sd2.rise + Math.sin(t * 0.8 + sd2.phase) * 0.5, 3.4);
        this.sporePos[i * 3] = wx;
        this.sporePos[i * 3 + 1] = Math.min(wy, camY + 6);
        this.sporePos[i * 3 + 2] = wz;
      }
      const attr = this.spores.geometry.getAttribute("position") as THREE.BufferAttribute;
      attr.needsUpdate = true;
    }
  }

  private sync() {
    const { x, z, r } = this.current;
    this.mesh.position.set(x, 24, z);
    this.mesh.scale.set(r, 48, r); // spans y 0..48; the shader fades the ragged top out
  }
}

/**
 * Pure helper (harness-tested): pick a late-circle centre on a POI inside the
 * current circle, preferring POIs far enough from the current centre to force
 * a building-to-building rotation. Null when no POI qualifies.
 */
export function poiTargetCircle(cx: number, cz: number, cr: number, pois: readonly { x: number; z: number }[]): { x: number; z: number } | null {
  let best: { x: number; z: number } | null = null;
  let bestScore = -1;
  for (const p of pois) {
    const d = Math.hypot(p.x - cx, p.z - cz);
    if (d > cr * 0.92) continue;
    const score = d + (cr - d) * 0.15;
    if (score > bestScore) {
      bestScore = score;
      best = p;
    }
  }
  if (!best) return null;
  return { x: best.x + rand(-3, 3), z: best.z + rand(-3, 3) };
}
