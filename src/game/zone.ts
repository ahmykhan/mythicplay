import * as THREE from "three";
import * as Tex from "./textures";
import { TAU, lerp, rand } from "./utils";
import { PLAY_RADIUS } from "./world";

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

/** The blue "playzone" wall that shrinks over time. */
export class Zone {
  current: Circle = { x: 0, z: 0, r: 255 };
  next: Circle = { x: 0, z: 0, r: 175 };
  shrinking = false;
  finished = false;
  private from: Circle = { x: 0, z: 0, r: 255 };
  private phase = 0;
  timer = 0;
  private pace = 1;
  private readonly mesh: THREE.Mesh;
  private readonly map: THREE.Texture;

  constructor(scene: THREE.Scene) {
    this.map = Tex.zoneTexture();
    const material = new THREE.MeshBasicMaterial({
      map: this.map, color: 0x3d80ff, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false, fog: false,
    });
    this.mesh = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 128, 1, true), material);
    this.mesh.renderOrder = 5;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  reset(pace: number) {
    this.current = { x: 0, z: 0, r: 255 };
    this.phase = 0;
    this.pace = pace;
    this.shrinking = false;
    this.finished = false;
    this.pickNext();
    this.timer = PHASES[0].wait * pace;
    this.mesh.visible = true;
    this.sync();
  }

  hide() {
    this.mesh.visible = false;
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
    this.sync();
  }

  private pickNext() {
    const p = PHASES[this.phase];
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
    this.map.offset.x = (this.map.offset.x + dt * 0.04) % 1;
    // stays subtle until it starts to matter
    (this.mesh.material as THREE.MeshBasicMaterial).opacity = this.shrinking || this.phase > 0 ? 0.5 : 0.14;
    if (this.finished) return null;
    let event: "shrink" | "settled" | null = null;
    this.timer -= dt;
    if (!this.shrinking) {
      if (this.timer <= 0) {
        this.shrinking = true;
        this.from = { ...this.current };
        this.timer = PHASES[this.phase].shrink * this.pace;
        event = "shrink";
      }
    } else {
      const t = 1 - Math.max(0, this.timer) / (PHASES[this.phase].shrink * this.pace);
      this.current.x = lerp(this.from.x, this.next.x, t);
      this.current.z = lerp(this.from.z, this.next.z, t);
      this.current.r = lerp(this.from.r, this.next.r, t);
      if (this.timer <= 0) {
        this.shrinking = false;
        this.phase++;
        event = "settled";
        if (this.phase >= PHASES.length) this.finished = true;
        else {
          this.pickNext();
          this.timer = PHASES[this.phase].wait * this.pace;
        }
      }
      this.sync();
    }
    return event;
  }

  get label() {
    if (this.finished) return "FINAL CIRCLE";
    const t = Math.max(0, this.timer);
    return this.shrinking ? `ZONE CLOSING ${clock(t)}` : `ZONE SHRINKS IN ${clock(t)}`;
  }

  contains(x: number, z: number) {
    return Math.hypot(x - this.current.x, z - this.current.z) <= this.current.r;
  }

  private sync() {
    const { x, z, r } = this.current;
    this.mesh.position.set(x, 16, z);
    this.mesh.scale.set(r, 84, r); // spans y -26..58 so the wall clears the summit ridge
    this.map.repeat.set(Math.max(10, Math.round(r * 0.7)), 1);
  }
}
