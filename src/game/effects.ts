import * as THREE from "three";
import * as Tex from "./textures";
import { rand } from "./utils";

interface Tracer {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  from: THREE.Vector3;
  dir: THREE.Vector3;
  dist: number;
  t: number;
}

interface Chunk {
  p: THREE.Vector3;
  v: THREE.Vector3;
  life: number;
  size: number;
}

interface Puff {
  sprite: THREE.Sprite;
  life: number;
  max: number;
  vy: number;
  size: number;
  grow: number;
  opacity: number;
}

const CHUNKS = 420;
const TRACER_SPEED = 260;

export class Effects {
  private readonly light = new THREE.PointLight(0xffb45a, 0, 14, 2);
  private readonly tracers: Tracer[] = [];
  private readonly flashes: { sprite: THREE.Sprite; t: number }[] = [];
  private readonly puffs: Puff[] = [];
  private readonly chunks: Chunk[] = [];
  private readonly beams: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; t: number }[] = [];
  private readonly chunkMesh: THREE.InstancedMesh;
  private readonly dummy = new THREE.Object3D();
  private nextTracer = 0;
  private nextFlash = 0;
  private nextPuff = 0;
  private nextChunk = 0;
  private lightTime = 0;

  private readonly ground: (x: number, z: number) => number;

  constructor(scene: THREE.Scene, ground: (x: number, z: number) => number) {
    this.ground = ground;
    const tracerGeo = new THREE.BoxGeometry(0.035, 0.035, 1);
    tracerGeo.translate(0, 0, 0.5);
    for (let i = 0; i < 60; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
      const mesh = new THREE.Mesh(tracerGeo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      scene.add(mesh);
      this.tracers.push({ mesh, from: new THREE.Vector3(), dir: new THREE.Vector3(), dist: 0, t: 0 });
    }

    const flashMap = Tex.flashTexture();
    for (let i = 0; i < 16; i++) {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: flashMap, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
      sprite.visible = false;
      scene.add(sprite);
      this.flashes.push({ sprite, t: 0 });
    }

    const dot = Tex.softDotTexture();
    for (let i = 0; i < 110; i++) {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: dot, transparent: true, depthWrite: false }));
      sprite.visible = false;
      scene.add(sprite);
      this.puffs.push({ sprite, life: 0, max: 1, vy: 0, size: 1, grow: 0, opacity: 1 });
    }

    // death-loot rarity beams: tall additive light pillars, pooled
    const beamGeo = new THREE.CylinderGeometry(0.17, 0.24, 7, 10, 1, true);
    beamGeo.translate(0, 3.5, 0);
    for (let i = 0; i < 14; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false });
      const mesh = new THREE.Mesh(beamGeo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      scene.add(mesh);
      this.beams.push({ mesh, mat, t: 0 });
    }

    this.chunkMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial(), CHUNKS);
    this.chunkMesh.frustumCulled = false;
    this.dummy.scale.setScalar(0);
    this.dummy.updateMatrix();
    for (let i = 0; i < CHUNKS; i++) {
      this.chunks.push({ p: new THREE.Vector3(), v: new THREE.Vector3(), life: 0, size: 0.05 });
      this.chunkMesh.setMatrixAt(i, this.dummy.matrix);
      this.chunkMesh.setColorAt(i, new THREE.Color(1, 1, 1));
    }
    scene.add(this.chunkMesh, this.light);
  }

  tracer(from: THREE.Vector3, to: THREE.Vector3, color = 0xffd27a) {
    const tr = this.tracers[this.nextTracer++ % this.tracers.length];
    tr.from.copy(from);
    tr.dir.copy(to).sub(from);
    tr.dist = tr.dir.length();
    if (tr.dist < 0.5) return;
    tr.dir.divideScalar(tr.dist);
    tr.t = 0;
    tr.mesh.material.color.setHex(color);
    tr.mesh.position.copy(from);
    tr.mesh.lookAt(to);
    tr.mesh.scale.set(1, 1, 0.01);
    tr.mesh.visible = true;
  }

  /** Eject a brass shell casing that tumbles to the ground. */
  eject(pos: THREE.Vector3, right: THREE.Vector3, forward: THREE.Vector3) {
    const idx = this.nextChunk++ % CHUNKS;
    const ch = this.chunks[idx];
    ch.p.copy(pos);
    ch.v.copy(right).multiplyScalar(rand(1.6, 2.6));
    ch.v.y += rand(1.2, 2.1);
    ch.v.addScaledVector(forward, rand(-0.6, 0.1));
    ch.life = rand(0.45, 0.7);
    ch.size = 0.035;
    this.chunkMesh.setColorAt(idx, new THREE.Color(0xd8a928));
    if (this.chunkMesh.instanceColor) this.chunkMesh.instanceColor.needsUpdate = true;
  }

  muzzle(pos: THREE.Vector3, size: number, withLight: boolean) {
    const f = this.flashes[this.nextFlash++ % this.flashes.length];
    f.sprite.position.copy(pos);
    f.sprite.scale.setScalar(size * rand(0.8, 1.2));
    f.sprite.material.rotation = rand(0, 6.3);
    f.sprite.visible = true;
    f.t = 0.05;
    if (withLight) {
      this.light.position.copy(pos);
      this.light.intensity = 11;
      this.lightTime = 0.06;
    }
  }

  /** Vertical rarity light pillar over freshly dropped loot (~7s, fades out). */
  beam(pos: THREE.Vector3, color: number) {
    const b = this.beams.find((x) => x.t <= 0) ?? this.beams[0];
    if (!b) return;
    b.t = 7;
    b.mat.color.setHex(color);
    b.mesh.visible = true;
    b.mesh.position.set(pos.x, pos.y - 0.1, pos.z);
  }

  burst(pos: THREE.Vector3, color: number, count: number, speed: number, size: number) {
    const c = new THREE.Color(color);
    for (let i = 0; i < count; i++) {
      const idx = this.nextChunk++ % CHUNKS;
      const ch = this.chunks[idx];
      ch.p.copy(pos);
      ch.v.set(rand(-1, 1), rand(-0.3, 1.3), rand(-1, 1)).multiplyScalar(speed * rand(0.4, 1));
      ch.life = rand(0.35, 0.8);
      ch.size = size * rand(0.6, 1.4);
      this.chunkMesh.setColorAt(idx, c);
    }
    if (this.chunkMesh.instanceColor) this.chunkMesh.instanceColor.needsUpdate = true;
  }

  puff(pos: THREE.Vector3, color: number, size: number, life: number, vy = 0.5, opacity = 0.6, grow = 1.2) {
    const p = this.puffs[this.nextPuff++ % this.puffs.length];
    p.sprite.position.copy(pos);
    p.sprite.material.color.setHex(color);
    p.sprite.visible = true;
    p.life = p.max = life;
    p.vy = vy;
    p.size = size;
    p.grow = grow;
    p.opacity = opacity;
    p.sprite.scale.setScalar(size);
    p.sprite.material.opacity = opacity;
  }

  update(dt: number) {
    for (const tr of this.tracers) {
      if (!tr.mesh.visible) continue;
      tr.t += dt;
      const head = Math.min(tr.t * TRACER_SPEED, tr.dist);
      const tail = Math.max(0, tr.t * TRACER_SPEED - 7);
      if (tail >= tr.dist) {
        tr.mesh.visible = false;
        continue;
      }
      tr.mesh.position.copy(tr.from).addScaledVector(tr.dir, tail);
      tr.mesh.scale.z = Math.max(0.01, head - tail);
    }
    for (const b of this.beams) {
      if (!b.mesh.visible) continue;
      b.t -= dt;
      if (b.t <= 0) {
        b.mesh.visible = false;
        continue;
      }
      b.mat.opacity = Math.min(0.5, b.t * 0.5) * (0.85 + Math.sin(this.lightTime * 7) * 0.15);
      b.mesh.rotation.y += dt * 1.5;
    }
    for (const f of this.flashes) {
      if (!f.sprite.visible) continue;
      f.t -= dt;
      if (f.t <= 0) f.sprite.visible = false;
    }
    if (this.lightTime > 0) {
      this.lightTime -= dt;
      if (this.lightTime <= 0) this.light.intensity = 0;
    }
    for (const p of this.puffs) {
      if (!p.sprite.visible) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.sprite.visible = false;
        continue;
      }
      const k = p.life / p.max;
      p.sprite.position.y += p.vy * dt;
      p.sprite.scale.setScalar(p.size * (1 + (1 - k) * p.grow));
      p.sprite.material.opacity = p.opacity * Math.min(1, k * 1.8);
    }
    let dirty = false;
    for (let i = 0; i < CHUNKS; i++) {
      const c = this.chunks[i];
      if (c.life <= 0) continue;
      c.life -= dt;
      c.v.y -= 11 * dt;
      c.p.addScaledVector(c.v, dt);
      const floor = this.ground(c.p.x, c.p.z) + c.size / 2;
      if (c.p.y < floor) {
        c.p.y = floor;
        c.v.set(0, 0, 0);
      }
      this.dummy.position.copy(c.p);
      this.dummy.rotation.set(c.life * 9, c.life * 7, 0);
      this.dummy.scale.setScalar(c.life <= 0 ? 0 : c.size * Math.min(1, c.life * 4));
      this.dummy.updateMatrix();
      this.chunkMesh.setMatrixAt(i, this.dummy.matrix);
      dirty = true;
    }
    if (dirty) this.chunkMesh.instanceMatrix.needsUpdate = true;
  }

  clear() {
    this.tracers.forEach((t) => (t.mesh.visible = false));
    this.flashes.forEach((f) => (f.sprite.visible = false));
    this.puffs.forEach((p) => (p.sprite.visible = false));
    this.light.intensity = 0;
    this.dummy.scale.setScalar(0);
    this.dummy.updateMatrix();
    this.chunks.forEach((c, i) => {
      c.life = 0;
      this.chunkMesh.setMatrixAt(i, this.dummy.matrix);
    });
    this.chunkMesh.instanceMatrix.needsUpdate = true;
  }
}
