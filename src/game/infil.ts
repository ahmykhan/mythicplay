import * as THREE from "three";
import { CHUTE, FALL, GROUND, PLANE, type Actor } from "./actor";
import { Soldier } from "./soldier";
import { clamp } from "./utils";

/**
 * Cinematic match infil: inside-the-plane cargo-bay intro into the regular
 * flight chase. Everything here is presentation layered over the existing
 * host-authoritative air states (PLANE/FALL/CHUTE in actor.ts):
 *
 *  - Stage 1 `cargo_bay` (0–2.0 s of match time, skippable via Quick Drop):
 *    camera inside a procedural transport cargo bay; the rear hydraulic
 *    ramp lowers at t=0.5 s, cabin lights flip RED → GREEN with the jump
 *    klaxon at t=1.4 s, and the camera pulls out past the ramp to the
 *    standard chase framing by t=2.0 s (as the plane enters the island).
 *  - Stage 2 `plane_flyover`: the flyover itself (flight.ts + local.ts chase
 *    camera) — this director only keeps the ramp open and drives the
 *    interior/exterior engine beds by distance.
 *  - Stages 3–5 (freefall / parachute / touchdown) live in local.ts; the
 *    director mirrors their audio (wind ∝ sink speed, canopy flutter).
 *
 * The bay rides inside the shared plane group, so ramp state is a pure
 * function of match time — every client animates it identically with no
 * extra netcode.
 */

const RAMP_START = 0.5;
const RAMP_TRAVEL = 1.0;
const GREEN_AT = 1.4;
const STAGE1_END = 2.0;
const RAMP_MAX = (78 * Math.PI) / 180;

const ss01 = (v: number) => {
  const t = clamp(v, 0, 1);
  return t * t * (3 - 2 * t);
};

export interface InfilAudio {
  planeInterior(level: number): void;
  planeExterior(level: number): void;
  skydiveWind(level: number, cutoffHz: number): void;
  chuteFlutter(level: number): void;
  rampHydraulic(): void;
  jumpHorn(): void;
}

export interface InfilCamPose {
  pos: THREE.Vector3;
  look: THREE.Vector3;
}

interface CargoBay {
  group: THREE.Group;
  rampPivot: THREE.Group;
  lightMat: THREE.MeshBasicMaterial;
  bayLight: THREE.PointLight;
  streaks: THREE.Points;
  streakPos: Float32Array;
  crew: Soldier[];
}

/** Procedural heavy-transport cargo bay, sized to the fuselage in models.createPlane (r 1.8, mouth at z = −10.8). */
function buildCargoBay(): CargoBay {
  const group = new THREE.Group();
  const shellMat = new THREE.MeshLambertMaterial({ color: 0x585c50, side: THREE.BackSide });
  const ribMat = new THREE.MeshLambertMaterial({ color: 0x3a3e35 });
  const floorMat = new THREE.MeshLambertMaterial({ color: 0x2f332f });
  const steelMat = new THREE.MeshLambertMaterial({ color: 0x8a8f85 });
  const canvasMat = new THREE.MeshLambertMaterial({ color: 0x5a6444 });
  const darkMat = new THREE.MeshLambertMaterial({ color: 0x42463d });
  const crateMat = new THREE.MeshLambertMaterial({ color: 0x4a4f3a });

  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    group.add(m);
    return m;
  };

  // ribbed fuselage tube (interior skin)
  const tube = new THREE.CylinderGeometry(1.68, 1.68, 15.2, 20, 1, true);
  tube.rotateX(Math.PI / 2);
  add(tube, shellMat, 0, 0, -3.3);
  const ribGeo = new THREE.TorusGeometry(1.63, 0.045, 6, 24);
  for (let z = 3.6; z >= -10.4; z -= 1.15) add(ribGeo, ribMat, 0, 0, z);
  // forward bulkhead
  const bulk = new THREE.CircleGeometry(1.68, 20);
  add(bulk, new THREE.MeshLambertMaterial({ color: 0x45493f, side: THREE.DoubleSide }), 0, 0, 4.25);
  add(new THREE.BoxGeometry(0.8, 1.5, 0.08), darkMat, 0.3, -0.2, 4.2);

  // cargo floor with tie-down rails + crossbars
  add(new THREE.BoxGeometry(2.7, 0.1, 15.2), floorMat, 0, -1.08, -3.3);
  add(new THREE.BoxGeometry(0.09, 0.05, 15.2), steelMat, -0.55, -1.0, -3.3);
  add(new THREE.BoxGeometry(0.09, 0.05, 15.2), steelMat, 0.55, -1.0, -3.3);
  const crossGeo = new THREE.BoxGeometry(2.3, 0.04, 0.09);
  for (let z = 3.4; z >= -10.2; z -= 1.9) add(crossGeo, ribMat, 0, -1.01, z);

  // side jump benches (canvas over steel frames)
  for (const sx of [-1, 1]) {
    add(new THREE.BoxGeometry(0.5, 0.07, 6.4), canvasMat, sx * 1.28, -0.5, -4.5);
    add(new THREE.BoxGeometry(0.07, 0.55, 6.4), canvasMat, sx * 1.52, -0.18, -4.5);
    for (const lz of [-7.2, -4.5, -1.8]) add(new THREE.BoxGeometry(0.08, 0.55, 0.08), ribMat, sx * 1.28, -0.78, lz);
  }

  // strapped cargo against the forward bulkhead
  add(new THREE.BoxGeometry(0.95, 0.95, 1.7), crateMat, -1.0, -0.55, 2.9);
  add(new THREE.BoxGeometry(0.95, 0.95, 1.7), crateMat, 1.0, -0.55, 3.1);
  add(new THREE.BoxGeometry(1.0, 0.1, 0.18), canvasMat, -1.0, -0.55, 2.9);

  // ceiling tactical light strips (one shared material flipped RED → GREEN)
  const lightMat = new THREE.MeshBasicMaterial({ color: 0xff2416 });
  for (const z of [2.6, -1.4, -5.4, -9.2]) add(new THREE.BoxGeometry(0.5, 0.05, 1.1), lightMat, 0, 1.58, z);
  const bayLight = new THREE.PointLight(0xff4030, 14, 16, 2);
  bayLight.position.set(0, 1.1, -3);
  group.add(bayLight);

  // rear hydraulic ramp on its bottom hinge
  const rampPivot = new THREE.Group();
  rampPivot.position.set(0, -1.02, -10.85);
  group.add(rampPivot);
  const plate = new THREE.Mesh(new THREE.BoxGeometry(2.95, 2.6, 0.12), darkMat);
  plate.position.set(0, 1.3, 0.02);
  rampPivot.add(plate);
  const lipBar = new THREE.Mesh(new THREE.BoxGeometry(2.95, 0.18, 0.2), ribMat);
  lipBar.position.set(0, 2.52, 0.02);
  rampPivot.add(lipBar);
  const hazardMat = new THREE.MeshLambertMaterial({ color: 0x8a6d1f });
  for (let i = 0; i < 5; i++) {
    const hz = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.14, 0.14), hazardMat);
    hz.position.set(-1.15 + i * 0.58, 2.3, 0.09);
    rampPivot.add(hz);
  }
  const hinge = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 2.9, 8), steelMat);
  hinge.rotation.z = Math.PI / 2;
  rampPivot.add(hinge);

  // operator silhouettes idling by the ramp, checking rifles
  const crew: Soldier[] = [];
  const crewDefs: { kind: "grunt" | "rusher" | "sniper"; x: number; z: number; yaw: number }[] = [
    { kind: "grunt", x: -0.85, z: -8.4, yaw: 0.15 },
    { kind: "sniper", x: 0.1, z: -6.8, yaw: Math.PI },
    { kind: "rusher", x: 0.75, z: -9.3, yaw: -0.1 },
  ];
  for (const def of crewDefs) {
    const s = new Soldier(def.kind, "rifle");
    s.root.position.set(def.x, -1.03, def.z);
    s.root.rotation.y = def.yaw;
    s.setShadows(false);
    group.add(s.root);
    crew.push(s);
  }

  // wind streaks streaming past the mouth once the ramp is down
  const STREAKS = 130;
  const streakPos = new Float32Array(STREAKS * 3);
  for (let i = 0; i < STREAKS; i++) {
    streakPos[i * 3] = (Math.random() * 2 - 1) * 1.9;
    streakPos[i * 3 + 1] = -1 + Math.random() * 2.7;
    streakPos[i * 3 + 2] = -11 - Math.random() * 10;
  }
  const streakGeo = new THREE.BufferGeometry();
  streakGeo.setAttribute("position", new THREE.BufferAttribute(streakPos, 3));
  const streaks = new THREE.Points(
    streakGeo,
    new THREE.PointsMaterial({ color: 0xeaf2ff, size: 0.07, transparent: true, opacity: 0, depthWrite: false }),
  );
  group.add(streaks);

  return { group, rampPivot, lightMat, bayLight, streaks, streakPos, crew };
}

function applyYaw(px: number, py: number, pz: number, yaw: number, lx: number, ly: number, lz: number, out: THREE.Vector3) {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  out.set(px + lx * c + lz * s, py + ly, pz - lx * s + lz * c);
  return out;
}

export class InfilDirector {
  private readonly bay: CargoBay = buildCargoBay();
  private quickDrop = false;
  private rampSaid = false;
  private hornSaid = false;
  /** true while the stage-1 bay camera is driving */
  stage1 = false;
  readonly pose: InfilCamPose = { pos: new THREE.Vector3(), look: new THREE.Vector3() };
  private readonly crewYaw: number[] = [];

  constructor() {
    for (const s of this.bay.crew) this.crewYaw.push(s.root.rotation.y);
  }

  attachTo(plane: THREE.Group) {
    // the cargo bay stays visible even when a GLB plane exterior is swapped in
    this.bay.group.userData.keepOnModelSwap = true;
    plane.add(this.bay.group);
  }

  /**
   * Scale the bay to fit inside a swapped GLB fuselage slimmer than the
   * placeholder tube (bay width 3.36 m vs GLB rear fuselage ~2.9 m).
   * Crew counter-scale to keep their authored size. 1 = authored size.
   */
  setBayFit(k: number) {
    this.bay.group.scale.setScalar(k);
    const ck = k > 0 ? 1 / k : 1;
    for (const s of this.bay.crew) s.root.scale.setScalar(ck);
  }

  reset(quickDrop: boolean) {
    this.quickDrop = quickDrop;
    this.rampSaid = quickDrop;
    this.hornSaid = quickDrop;
    this.stage1 = false;
    this.bay.rampPivot.rotation.x = quickDrop ? -RAMP_MAX : 0;
  }

  private rampAngle(mt: number): number {
    if (this.quickDrop) return RAMP_MAX;
    return ss01((mt - RAMP_START) / RAMP_TRAVEL) * RAMP_MAX;
  }

  update(
    dt: number,
    mt: number,
    me: Actor | null,
    planePos: THREE.Vector3,
    planeYaw: number,
    audio: InfilAudio,
    sink: number,
    planeVisible: boolean,
  ) {
    const bay = this.bay;
    const angle = this.rampAngle(mt);
    bay.rampPivot.rotation.x = -angle;

    // cabin lights: pulsing RED → steady GREEN at the jump light
    const green = this.quickDrop || mt >= GREEN_AT;
    const pulse = green ? 1 : 0.72 + 0.28 * Math.sin(mt * 2.4);
    if (green) bay.lightMat.color.setRGB(0.3 * pulse, 1.0 * pulse, 0.42 * pulse);
    else bay.lightMat.color.setRGB(1.0 * pulse, 0.14 * pulse, 0.1 * pulse);
    bay.bayLight.color.setRGB(green ? 0.45 : 1.0, green ? 1.0 : 0.25, green ? 0.55 : 0.18);
    bay.bayLight.intensity = (green ? 30 : 15) * pulse;

    // one-shot cues on the deterministic timeline
    if (!this.rampSaid && mt >= RAMP_START) {
      this.rampSaid = true;
      audio.rampHydraulic();
    }
    if (!this.hornSaid && mt >= GREEN_AT) {
      this.hornSaid = true;
      audio.jumpHorn();
    }

    // crew idle sway + wind streaks (only while the transport is on screen)
    if (planeVisible) {
      bay.crew.forEach((s, i) => {
        s.animate(dt, {
          speed: 0, mx: 0, mz: 1, stance: 0, lean: 0, pitch: 0.06,
          air: "ground", aiming: false, reload: -1, sprint: false, slide: false, tac: false, plating: false,
        });
        s.root.rotation.y = this.crewYaw[i] + Math.sin(mt * 0.3 + i * 1.7) * 0.035;
        s.root.rotation.z = Math.sin(mt * 0.55 + i * 2.1) * 0.02;
      });
      const frac = angle / RAMP_MAX;
      if (frac > 0.03) {
        const pos = bay.streakPos;
        for (let i = 0; i < pos.length; i += 3) {
          pos[i + 2] -= dt * 30;
          if (pos[i + 2] < -21) pos[i + 2] += 10;
        }
        bay.streaks.geometry.attributes.position.needsUpdate = true;
      }
      (bay.streaks.material as THREE.PointsMaterial).opacity = frac * 0.55;
    }

    // ---- stage-1 camera: inside the bay, then out past the ramp ----
    this.stage1 = !this.quickDrop && !!me && me.alive && me.air === PLANE && mt >= 0 && mt < STAGE1_END;
    if (this.stage1) {
      const k1 = ss01((mt - RAMP_START) / RAMP_TRAVEL); // drift aft as the ramp opens
      const k2 = ss01((mt - GREEN_AT) / (STAGE1_END - GREEN_AT)); // pullout past the mouth
      // interior drift (plane-local)
      let lx = 0.55 + (0.3 - 0.55) * k1;
      let ly = 0.35 + (0.15 - 0.35) * k1;
      let lz = 2.4 + (-3.5 - 2.4) * k1;
      let tx = -0.4 * k1;
      let ty = -0.2 + (-1.3 + 0.2) * k1;
      let tz = -13 + (-18 + 13) * k1;
      if (k2 > 0) {
        // quadratic bezier out of the bay, rising behind the tail
        const q = (a: number, c: number, b: number) => (1 - k2) * (1 - k2) * a + 2 * (1 - k2) * k2 * c + k2 * k2 * b;
        lx = q(lx, 0, 0);
        ly = q(ly, 0.9, 3.4);
        lz = q(lz, -13, -27);
        tx += (0 - tx) * k2;
        ty += (0.6 - ty) * k2;
        tz += (8 - tz) * k2;
      }
      // airframe vibration + micro-sway, easing off as the camera exits
      const vib = 1 - k2 * 0.75;
      lx += (Math.sin(mt * 37 + 0.6) * 0.005 + Math.sin(mt * 0.9) * 0.01 * (1 - k2)) * vib;
      ly += (Math.sin(mt * 43) * 0.006 + Math.sin(mt * 29 + 1.7) * 0.004) * vib;
      applyYaw(planePos.x, planePos.y, planePos.z, planeYaw, lx, ly, lz, this.pose.pos);
      applyYaw(planePos.x, planePos.y, planePos.z, planeYaw, tx, ty, tz, this.pose.look);
    }

    // ---- audio beds across all five stages ----
    const inPlane = !!me && me.air === PLANE;
    audio.planeInterior(this.stage1 ? 0.9 * (mt < GREEN_AT ? 1 : 1 - (mt - GREEN_AT) / (STAGE1_END - GREEN_AT)) : 0);
    let ext = 0;
    if (planeVisible && me) {
      if (inPlane) ext = this.stage1 && mt < GREEN_AT ? 0.3 : 0.85;
      else ext = clamp(1 - me.pos.distanceTo(planePos) / 190, 0, 1) * 0.85;
      if (me.air === GROUND) ext *= 0.55; // wash over the drop zone after touchdown
    }
    audio.planeExterior(ext);
    if (me && me.air === FALL) {
      audio.skydiveWind(clamp(0.3 + sink / 40, 0, 1), 380 + sink * 36);
      audio.chuteFlutter(0);
    } else if (me && me.air === CHUTE) {
      audio.skydiveWind(0.16, 520);
      audio.chuteFlutter(0.8);
    } else {
      audio.skydiveWind(0, 420);
      audio.chuteFlutter(0);
    }
  }
}
