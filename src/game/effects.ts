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
  ang: THREE.Vector3;
  spin: THREE.Vector3;
  life: number;
  size: number;
  /** debris that bounces off the floor instead of stopping dead */
  bounce: boolean;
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

interface Shard {
  p: THREE.Vector3;
  v: THREE.Vector3;
  ang: THREE.Vector3;
  spin: THREE.Vector3;
  life: number;
  size: number;
}

const CHUNKS = 420;
const SHARDS = 160;
const GLITTER = 240;
const TRACER_SPEED = 260;

export class Effects {
  /** particle density scale from the graphics quality tier (1 / 0.65 / 0.4) */
  density = 1;
  private readonly tmpColor = new THREE.Color();
  private readonly tmpVel = new THREE.Vector3();
  private readonly light = new THREE.PointLight(0xffb45a, 0, 14, 2);
  private readonly tracers: Tracer[] = [];
  private readonly flashes: { sprite: THREE.Sprite; t: number }[] = [];
  private readonly puffs: Puff[] = [];
  private readonly chunks: Chunk[] = [];
  private readonly shards: Shard[] = [];
  private readonly beams: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; t: number }[] = [];
  private readonly flames: THREE.Sprite[] = [];
  /** pooled magnified-optic glint sprites (engine-driven, slot-assigned per scan) */
  private readonly glints: { sprite: THREE.Sprite; mat: THREE.SpriteMaterial }[] = [];
  private readonly scorches: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; fadeAt: number }[] = [];
  private nextScorch = 0;
  /**
   * Thermal render-pass staging: 0 = normal, 1 = cold pass (smoke, flashes,
   * flames and glints hidden so nothing sprite-based occludes or breaks
   * under the override material), 2 = heat pass (smoke stays hidden so
   * thermal cuts through it; flashes/flames join layer 1 and render hot).
   */
  setThermalStage(stage: 0 | 1 | 2) {
    for (const p of this.puffs) p.sprite.visible = stage === 0;
    for (const g of this.glints) g.sprite.visible = stage === 0;
    for (const f of this.flashes) {
      f.sprite.visible = stage !== 1;
      if (stage === 2) f.sprite.layers.enable(1);
    }
    for (const f of this.flames) {
      f.visible = stage !== 1;
      if (stage === 2) f.layers.enable(1);
    }
  }

  /** live molotov fire zones (read by the audio fire-loop driver) */
  readonly fires: { x: number; y: number; z: number; until: number; born: number }[] = [];
  private readonly fireTimers: { nextSmoke: number }[] = [];
  private readonly tmpV = new THREE.Vector3();
  private readonly chunkMesh: THREE.InstancedMesh;
  private readonly shardMesh: THREE.InstancedMesh;
  private readonly glitterMesh: THREE.InstancedMesh;
  private readonly glitterMat: THREE.MeshBasicMaterial;
  private nextShard = 0;
  private nextGlitter = 0;
  private time = 0;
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

    // molotov flame beds: pooled additive sprites (5 zones x 10 tongues)
    for (let i = 0; i < 50; i++) {
      const mat = new THREE.SpriteMaterial({ map: flashMap, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
      mat.color.setHex(i % 3 === 0 ? 0xffb03a : i % 3 === 1 ? 0xff7a1e : 0xff4d00);
      const sp = new THREE.Sprite(mat);
      sp.visible = false;
      scene.add(sp);
      this.flames.push(sp);
    }

    // scope glints: additive star sprites, depth-tested so walls/terrain occlude
    const glintMap = Tex.glintTexture();
    for (let i = 0; i < 20; i++) {
      const mat = new THREE.SpriteMaterial({
        map: glintMap, transparent: true, depthWrite: false, depthTest: true,
        blending: THREE.AdditiveBlending, fog: false,
      });
      mat.rotation = (i * 1.37) % Math.PI;
      const sp = new THREE.Sprite(mat);
      sp.visible = false;
      sp.frustumCulled = false;
      scene.add(sp);
      this.glints.push({ sprite: sp, mat });
    }

    // molotov scorch decals: pooled flat discs hugging the ground
    const scorchGeo = new THREE.CircleGeometry(3.4, 24);
    scorchGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < 6; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0x0a0a0a, transparent: true, opacity: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
      const mesh = new THREE.Mesh(scorchGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 2;
      scene.add(mesh);
      this.scorches.push({ mesh, mat, fadeAt: 0 });
    }

    this.chunkMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial(), CHUNKS);
    this.chunkMesh.frustumCulled = false;
    this.dummy.scale.setScalar(0);
    this.dummy.updateMatrix();
    for (let i = 0; i < CHUNKS; i++) {
      this.chunks.push({ p: new THREE.Vector3(), v: new THREE.Vector3(), ang: new THREE.Vector3(), spin: new THREE.Vector3(), life: 0, size: 0.05, bounce: false });
      this.chunkMesh.setMatrixAt(i, this.dummy.matrix);
      this.chunkMesh.setColorAt(i, new THREE.Color(1, 1, 1));
    }
    scene.add(this.chunkMesh, this.light);

    // glass shards: pooled tumbling triangles for stage-2 pane bursts (zero
    // per-frame allocation — a ring buffer the burst() API writes into)
    const tri = new THREE.BufferGeometry();
    tri.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0.35, 1, 0], 3));
    this.shardMesh = new THREE.InstancedMesh(
      tri,
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.92, side: THREE.DoubleSide }),
      SHARDS,
    );
    this.shardMesh.frustumCulled = false;
    this.shardMesh.renderOrder = 4;
    this.glitterMat = new THREE.MeshBasicMaterial({ color: 0xcfe4ff, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false });
    this.glitterMesh = new THREE.InstancedMesh(tri, this.glitterMat, GLITTER);
    this.glitterMesh.frustumCulled = false;
    this.glitterMesh.renderOrder = 2;
    this.dummy.scale.setScalar(0);
    this.dummy.updateMatrix();
    for (let i = 0; i < SHARDS; i++) {
      this.shards.push({
        p: new THREE.Vector3(), v: new THREE.Vector3(),
        ang: new THREE.Vector3(), spin: new THREE.Vector3(), life: 0, size: 0.1,
      });
      this.shardMesh.setMatrixAt(i, this.dummy.matrix);
      this.shardMesh.setColorAt(i, new THREE.Color(0.85, 0.93, 1));
    }
    for (let i = 0; i < GLITTER; i++) this.glitterMesh.setMatrixAt(i, this.dummy.matrix);
    scene.add(this.shardMesh, this.glitterMesh);
  }

  /** Live shard count (tests/diagnostics). */
  get activeShards() {
    let n = 0;
    for (const s of this.shards) if (s.life > 0) n++;
    return n;
  }

  /**
   * Burst 20-28 tumbling shards outward along an impact direction (bullet,
   * body crash, grenade). Shards glint, fall under gravity, and bounce
   * damped on the terrain.
   */
  shardBurst(pos: THREE.Vector3, dir: THREE.Vector3, count = 24) {
    const d = this.tmpVel.copy(dir);
    if (d.lengthSq() < 1e-6) d.set(0, 0, 1);
    d.normalize();
    const c = this.tmpColor;
    const n = Math.max(4, Math.round(count * this.density));
    for (let i = 0; i < n; i++) {
      const idx = this.nextShard++ % SHARDS;
      const sh = this.shards[idx];
      sh.p.set(pos.x + rand(-0.3, 0.3), pos.y + rand(-0.3, 0.3), pos.z + rand(-0.3, 0.3));
      sh.v.copy(d).multiplyScalar(rand(2.2, 5.4));
      sh.v.x += rand(-1.7, 1.7);
      sh.v.z += rand(-1.7, 1.7);
      sh.v.y += rand(-0.6, 2.3);
      sh.ang.set(rand(0, 6.3), rand(0, 6.3), rand(0, 6.3));
      sh.spin.set(rand(-13, 13), rand(-13, 13), rand(-13, 13));
      sh.life = rand(0.7, 1.35);
      sh.size = rand(0.05, 0.17);
      if (Math.random() < 0.18) c.setRGB(1.5, 1.65, 1.8); // sunlit glint flash
      else c.setHSL(0.55, rand(0.18, 0.4), rand(0.72, 0.94));
      this.shardMesh.setColorAt(idx, c);
    }
    if (this.shardMesh.instanceColor) this.shardMesh.instanceColor.needsUpdate = true;
  }

  /** Scatter leftover glass flakes on the floor below a shattered pane (+ a few on the sill). */
  dropGlitter(center: THREE.Vector3, sillY?: number, count = 26) {
    for (let i = 0; i < count; i++) {
      const idx = this.nextGlitter++ % GLITTER;
      const a = rand(0, Math.PI * 2);
      const r = Math.pow(Math.random(), 1.5) * 1.6;
      const x = center.x + Math.cos(a) * r;
      const z = center.z + Math.sin(a) * r;
      const onSill = sillY !== undefined && Math.random() < 0.3;
      this.dummy.position.set(onSill ? center.x + rand(-0.7, 0.7) : x, onSill ? sillY + 0.02 : this.ground(x, z) + 0.02, onSill ? center.z + rand(-0.25, 0.25) : z);
      this.dummy.rotation.set(-Math.PI / 2, 0, rand(0, Math.PI * 2));
      this.dummy.scale.setScalar(rand(0.06, 0.17));
      this.dummy.updateMatrix();
      this.glitterMesh.setMatrixAt(idx, this.dummy.matrix);
    }
    this.glitterMesh.instanceMatrix.needsUpdate = true;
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

  /** Show one scope-glint sprite in a scan slot (engine assigns slots per scan). */
  setGlint(slot: number, x: number, y: number, z: number, scale: number, opacity: number, color: number) {
    const g = this.glints[slot];
    if (!g) return;
    g.sprite.visible = true;
    g.sprite.position.set(x, y, z);
    g.sprite.scale.set(scale, scale, 1);
    g.mat.opacity = opacity;
    g.mat.color.setHex(color);
  }

  /** Hide glint slots [from, end) — call after each scan with the live count. */
  hideGlints(from: number) {
    for (let i = from; i < this.glints.length; i++) this.glints[i].sprite.visible = false;
  }

  clearGlints() {
    this.hideGlints(0);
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
    const c = this.tmpColor.setHex(color);
    const n = Math.max(1, Math.round(count * this.density));
    for (let i = 0; i < n; i++) {
      const idx = this.nextChunk++ % CHUNKS;
      const ch = this.chunks[idx];
      ch.p.copy(pos);
      ch.v.set(rand(-1, 1), rand(-0.3, 1.3), rand(-1, 1)).multiplyScalar(speed * rand(0.4, 1));
      ch.ang.set(rand(0, 6.28), rand(0, 6.28), rand(0, 6.28));
      ch.spin.set(rand(-7, 7), rand(-7, 7), rand(-7, 7));
      ch.bounce = false;
      ch.life = rand(0.35, 0.8);
      ch.size = size * rand(0.6, 1.4);
      this.chunkMesh.setColorAt(idx, c);
    }
    if (this.chunkMesh.instanceColor) this.chunkMesh.instanceColor.needsUpdate = true;
  }

  /** One chunk with an exact velocity (door debris flies along the shot/blast vector). */
  launch(pos: THREE.Vector3, vel: THREE.Vector3, color: number, size: number, life: number) {
    const idx = this.nextChunk++ % CHUNKS;
    const ch = this.chunks[idx];
    ch.p.copy(pos);
    ch.v.copy(vel);
    ch.ang.set(rand(0, 6.28), rand(0, 6.28), rand(0, 6.28));
    ch.spin.set(rand(-9, 9), rand(-9, 9), rand(-9, 9));
    ch.bounce = true;
    ch.life = life;
    ch.size = size;
    this.chunkMesh.setColorAt(idx, this.tmpColor.setHex(color));
    if (this.chunkMesh.instanceColor) this.chunkMesh.instanceColor.needsUpdate = true;
  }

  /** Splinters kicked off a bullet-struck door (small, directional, short-lived). */
  splinters(pos: THREE.Vector3, dir: THREE.Vector3, steel: boolean) {
    const shades = steel ? [0x6e767e, 0x474e55, 0x8a959e] : [0x8a6844, 0xa3805c, 0x74563a, 0xb08a5a];
    const vel = this.tmpVel;
    const n = Math.max(2, Math.round((steel ? 5 : 8) * this.density));
    for (let i = 0; i < n; i++) {
      vel.copy(dir).multiplyScalar(rand(1.2, 3.2));
      vel.x += rand(-1.1, 1.1);
      vel.y += rand(0.4, 2.2);
      vel.z += rand(-1.1, 1.1);
      this.launch(pos, vel, shades[(i + (Math.random() * shades.length) | 0) % shades.length], steel ? 0.045 : 0.06, rand(0.5, 0.9));
    }
  }

  /** A door blown off its hinges: 10-14 tumbling chunks along the blast vector. */
  doorDebris(pos: THREE.Vector3, dir: THREE.Vector3, steel: boolean) {
    const shades = steel ? [0x5a6268, 0x474e55, 0x6e767e, 0x394048] : [0x8a6844, 0x74563a, 0xa3805c, 0x5f4630, 0x9c7a52];
    const vel = new THREE.Vector3();
    const n = 10 + ((Math.random() * 5) | 0);
    for (let i = 0; i < n; i++) {
      vel.copy(dir).multiplyScalar(rand(2.2, 4.6));
      vel.x += rand(-1.4, 1.4);
      vel.y += rand(1.2, 3.6);
      vel.z += rand(-1.4, 1.4);
      this.launch(pos, vel, shades[(i + (Math.random() * shades.length) | 0) % shades.length], rand(0.09, 0.2), rand(1.1, 1.9));
    }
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

  /** Ignite a molotov fire zone: pooled flame tongues, dark smoke wisps and a ground scorch (default 6.5s burn). */
  /** Big fuel-barrel fireball: twin bursts + flash + smoke wall + lingering fire bed. */
  fireball(pos: THREE.Vector3) {
    this.burst(pos, 0xff7a2a, 30, 8.5, 0.22);
    this.burst(pos, 0xffd23a, 16, 5, 0.15);
    this.burst(pos, 0x8a4a26, 18, 6, 0.14);
    this.muzzle(pos, 4.6, true);
    for (let k = 0; k < 7; k++) {
      const at = this.tmpV.set(pos.x + (Math.random() - 0.5) * 3, pos.y + Math.random() * 1.6, pos.z + (Math.random() - 0.5) * 3);
      this.puff(at, 0x4a423c, 2.2, 1.6, 1.5, 0.75, 2.6);
    }
    this.startFire(pos, 5);
  }

  startFire(pos: THREE.Vector3, dur = 6.5) {
    const scorch = this.scorches[this.nextScorch++ % this.scorches.length];
    scorch.mesh.position.set(pos.x, this.ground(pos.x, pos.z) + 0.04, pos.z);
    scorch.mat.opacity = 0.55;
    scorch.mesh.visible = true;
    scorch.fadeAt = this.time + dur + 16;
    this.fires.push({ x: pos.x, y: pos.y, z: pos.z, until: this.time + dur, born: this.time });
    this.fireTimers.push({ nextSmoke: 0 });
    if (this.fires.length > 5) {
      this.fires.shift();
      this.fireTimers.shift();
    }
  }

  update(rawDt: number, camPos?: THREE.Vector3) {
    const dt = Math.min(rawDt, 0.05);
    this.time += dt;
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
      // camera-clip softening: a puff the camera is inside (<1.5m) fades a
      // little so near-plane slicing never pops, while distance stays opaque
      let clip = 1;
      if (camPos) {
        const d = p.sprite.position.distanceTo(camPos);
        if (d < 1.5) clip = 0.55 + 0.45 * Math.max(0, Math.min(1, (d - 0.3) / 1.2));
      }
      p.sprite.material.opacity = p.opacity * Math.min(1, k * 1.8) * clip;
    }
    // molotov fire zones: flame tongues + rising dark smoke + flickering light
    let nearFire = -1;
    let nearFireD = Infinity;
    if (camPos) {
      for (let i = 0; i < this.fires.length; i++) {
        const fz = this.fires[i];
        const d = (fz.x - camPos.x) * (fz.x - camPos.x) + (fz.z - camPos.z) * (fz.z - camPos.z);
        if (d < nearFireD) { nearFireD = d; nearFire = i; }
      }
    }
    for (let zi = this.fires.length - 1; zi >= 0; zi--) {
      const fz = this.fires[zi];
      const remain = fz.until - this.time;
      if (remain <= 0) {
        this.fires.splice(zi, 1);
        this.fireTimers.splice(zi, 1);
        continue;
      }
      const ent = Math.min(1, remain / 1.2) * Math.min(1, (this.time - fz.born) / 0.25 + 0.15);
      const ft = this.fireTimers[zi];
      ft.nextSmoke -= dt;
      if (ft.nextSmoke <= 0) {
        ft.nextSmoke = 0.22;
        this.tmpV.set(fz.x + Math.sin(this.time * 7.3 + zi * 9.1) * 1.6, fz.y + 0.5, fz.z + Math.cos(this.time * 6.1 + zi * 5.7) * 1.6);
        this.puff(this.tmpV, 0x232323, 1.5, 1.9, 1.5, 0.5, 1.7);
      }
      for (let k = 0; k < 10; k++) {
        const sp = this.flames[zi * 10 + k];
        if (!sp) continue;
        const seed = zi * 37.7 + k * 13.13;
        const wob = Math.sin(this.time * 9 + seed) * 0.5 + Math.sin(this.time * 23 + seed * 2) * 0.3;
        const ang = seed + Math.sin(this.time * 0.9 + seed) * 0.8;
        const rad = 0.4 + 2.4 * Math.abs(Math.sin(seed * 3.3));
        sp.position.set(fz.x + Math.cos(ang) * rad, fz.y + 0.55 + Math.abs(wob) * 0.5, fz.z + Math.sin(ang) * rad);
        sp.scale.set(1.3 + Math.abs(wob) * 0.5, (1.5 + Math.abs(wob) * 1.3) * ent, 1);
        (sp.material as THREE.SpriteMaterial).opacity = 0.75 * ent;
        sp.visible = ent > 0.02;
      }
      if (zi === nearFire || (!camPos && zi === 0)) {
        this.light.position.set(fz.x, fz.y + 1.2, fz.z);
        this.light.intensity = (10 + Math.sin(this.time * 31 + zi) * 2.5 + Math.sin(this.time * 47) * 1.8) * ent;
        this.lightTime = Math.max(this.lightTime, 0.1);
      }
    }
    for (let i = this.fires.length * 10; i < this.flames.length; i++) this.flames[i].visible = false;
    for (const sc of this.scorches) {
      if (!sc.mesh.visible) continue;
      const left = sc.fadeAt - this.time;
      if (left <= 0) {
        sc.mesh.visible = false;
        sc.mat.opacity = 0;
      } else if (left < 6) {
        sc.mat.opacity = 0.55 * (left / 6);
      }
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
        if (c.bounce && Math.abs(c.v.y) > 1.1) {
          c.v.y = -c.v.y * 0.38;
          c.v.x *= 0.6;
          c.v.z *= 0.6;
          c.spin.multiplyScalar(0.55);
        } else {
          c.v.set(0, 0, 0);
          c.spin.multiplyScalar(0.8);
        }
      }
      c.ang.addScaledVector(c.spin, dt);
      this.dummy.position.copy(c.p);
      this.dummy.rotation.set(c.ang.x, c.ang.y, c.ang.z);
      this.dummy.scale.setScalar(c.life <= 0 ? 0 : c.size * Math.min(1, c.life * 4));
      this.dummy.updateMatrix();
      this.chunkMesh.setMatrixAt(i, this.dummy.matrix);
      dirty = true;
    }
    if (dirty) this.chunkMesh.instanceMatrix.needsUpdate = true;
    // tumbling glass shards with gravity + damped floor bounce
    let shardDirty = false;
    for (let i = 0; i < SHARDS; i++) {
      const sh = this.shards[i];
      if (sh.life <= 0) continue;
      sh.life -= dt;
      sh.v.y -= 8.6 * dt;
      sh.p.addScaledVector(sh.v, dt);
      const floor = this.ground(sh.p.x, sh.p.z) + 0.02;
      if (sh.p.y < floor) {
        sh.p.y = floor;
        sh.v.y = Math.abs(sh.v.y) > 0.5 ? -sh.v.y * 0.38 : 0;
        sh.v.x *= 0.55;
        sh.v.z *= 0.55;
        sh.spin.multiplyScalar(0.5);
      }
      sh.ang.addScaledVector(sh.spin, dt);
      this.dummy.position.copy(sh.p);
      this.dummy.rotation.set(sh.ang.x, sh.ang.y, sh.ang.z);
      this.dummy.scale.setScalar(sh.life <= 0 ? 0 : sh.size * Math.min(1, sh.life * 5));
      this.dummy.updateMatrix();
      this.shardMesh.setMatrixAt(i, this.dummy.matrix);
      shardDirty = true;
    }
    if (shardDirty) this.shardMesh.instanceMatrix.needsUpdate = true;
    // floor glitter shimmers in place until the match clears it
    this.glitterMat.opacity = 0.62 + 0.28 * Math.sin(this.time * 2.7);
  }

  clear() {
    this.fires.length = 0;
    this.fireTimers.length = 0;
    this.flames.forEach((f) => (f.visible = false));
    this.scorches.forEach((s) => {
      s.mesh.visible = false;
      s.mat.opacity = 0;
      s.fadeAt = 0;
    });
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
    this.dummy.scale.setScalar(0);
    this.dummy.updateMatrix();
    this.shards.forEach((s, i) => {
      s.life = 0;
      this.shardMesh.setMatrixAt(i, this.dummy.matrix);
    });
    this.shardMesh.instanceMatrix.needsUpdate = true;
    this.nextGlitter = 0;
    for (let i = 0; i < GLITTER; i++) this.glitterMesh.setMatrixAt(i, this.dummy.matrix);
    this.glitterMesh.instanceMatrix.needsUpdate = true;
  }
}
