import * as THREE from "three";
import { ATTACHMENT_OPTIC, BUY_STATIONS, TROPHY_CHARGES, TROPHY_RADIUS, type MagSlot, type MuzzleSlot, type OpticSlot, type WeaponId } from "./config";
import type { Effects } from "./effects";
import { box, characterMaterial, createAirdropCrate, createLoot, createParachute, createPlane, gunGeometry, gunMaterial, merge, type LootType } from "./models";
import { rand } from "./utils";
import type { Vehicle } from "./vehicles";
import type { World } from "./world";

export interface LootItem {
  type: LootType;
  obj: THREE.Group;
  /** cash value when type === "cash" */
  amount: number;
}

export interface TrophyDevice {
  id: number;
  owner: number;
  veh: number;
  charges: number;
  group: THREE.Group;
  sphere: THREE.Mesh;
  lightMat: THREE.MeshBasicMaterial;
}

interface StrikeFx {
  owner: number;
  x: number;
  z: number;
  yaw: number;
  at: number;
  group: THREE.Group;
  mat: THREE.MeshBasicMaterial;
  jets: { group: THREE.Group; spin: (dt: number) => void; side: number }[];
  boom: number;
  trail: number;
  boomed?: boolean;
}

interface FlareFx {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  t: number;
  next: number;
}

const STRIKE_WARN = 2.4;
const STRIKE_PASS = 1.26; // 170 m run at 135 m/s
const STRIKE_HALF = 21; // 42 m impact strip (9 m wide)

export interface LootCrate {
  id: number;
  x: number;
  y: number;
  z: number;
  gold: boolean;
  yaw: number;
  open: boolean;
  openT: number;
  lid: THREE.Mesh;
  beacon: THREE.Mesh;
  icon: THREE.Mesh;
  lidMat: THREE.MeshStandardMaterial;
  beaconMat: THREE.MeshBasicMaterial;
}

export interface Airdrop {
  target: THREE.Vector3;
  heading: THREE.Vector3;
  state: "inbound" | "falling" | "landed" | "looted";
  t: number;
}

const PLANE_SPEED = 34;
const PLANE_LEAD = 130;

export interface GroundWeapon {
  id: number;
  w: WeaponId;
  atts: [string, string, string];
  x: number;
  y: number;
  z: number;
  gold: boolean;
  group: THREE.Group;
  gun: THREE.Mesh;
  stripMat: THREE.MeshBasicMaterial;
  aura: THREE.Mesh | null;
}

/** Visual side of loot and airdrops. The host decides who picks what up. */
export class Pickups {
  readonly items = new Map<number, LootItem>();
  airdrop: Airdrop | null = null;
  private readonly planeObj = createPlane();
  private readonly plane = this.planeObj.group;
  private readonly crate = createAirdropCrate();
  private readonly chute = createParachute(0xc23b2c, 0xe8e4d8, false);
  /** Glowing supply crates placed by World.lootCrates (body/collider live in World). */
  readonly crates: LootCrate[] = [];
  /** ground weapons lying in the world (host-spawned: crates, death drops, swaps) */
  readonly weapons = new Map<number, GroundWeapon>();
  private readonly crateGroup = new THREE.Group();
  /** deployed Trophy Systems (host-synced through the trophy events) */
  readonly trophies = new Map<number, TrophyDevice>();
  private readonly strikes: StrikeFx[] = [];
  private readonly flares: FlareFx[] = [];
  private readonly stationBeacons: THREE.Mesh[] = [];
  private readonly stationScreenMat = new THREE.MeshBasicMaterial({ color: 0x53ffd8, transparent: true, opacity: 0.85 });
  private smoke = 0;
  /** death-loot fountain arcs: item id -> animation state */
  private readonly arcs = new Map<number, { t: number; baseY: number }>();
  private time = 0;
  private readonly scene: THREE.Scene;
  private readonly world: World;
  private readonly effects: Effects;

  constructor(scene: THREE.Scene, world: World, effects: Effects) {
    this.scene = scene;
    this.world = world;
    this.effects = effects;
    this.plane.visible = this.crate.visible = this.chute.visible = false;
    scene.add(this.plane, this.crate, this.chute);
    world.lootCrates.forEach((spot, id) => {
      const color = spot.gold ? 0xffc233 : 0x35a7ff;
      const group = new THREE.Group();
      group.position.set(spot.x, spot.y, spot.z);
      group.rotation.y = spot.yaw; // hinge on the wall side, mouth faces the room
      const lidGeo = new THREE.BoxGeometry(1.56, 0.14, 1.01);
      lidGeo.translate(0, 0, 0.505); // hinge on the back (-z) edge
      const lidMat = new THREE.MeshStandardMaterial({
        color: spot.gold ? 0x6b4d16 : 0x24384e, emissive: color, emissiveIntensity: 0.75, roughness: 0.45, metalness: 0.35,
      });
      const lid = new THREE.Mesh(lidGeo, lidMat);
      lid.position.set(0, 0.92, -0.505);
      lid.castShadow = true;
      const bandMat = new THREE.MeshBasicMaterial({ color });
      const band = new THREE.Mesh(new THREE.BoxGeometry(1.58, 0.12, 0.05), bandMat);
      band.position.set(0, 0.62, 0.49);
      const band2 = new THREE.Mesh(new THREE.BoxGeometry(1.58, 0.12, 0.05), bandMat);
      band2.position.set(0, 0.62, -0.49);
      // corner bumpers + front latches (merged trim) and a glowing status strip
      const bumpC = spot.gold ? 0x3a2a0e : 0x141e28;
      const trim = new THREE.Mesh(merge([
        box(0.17, 0.84, 0.17, bumpC, [-0.72, 0.42, -0.44]), box(0.17, 0.84, 0.17, bumpC, [0.72, 0.42, -0.44]),
        box(0.17, 0.84, 0.17, bumpC, [-0.72, 0.42, 0.44]), box(0.17, 0.84, 0.17, bumpC, [0.72, 0.42, 0.44]),
        box(0.13, 0.26, 0.07, 0x8a959e, [-0.48, 0.68, 0.5]), box(0.13, 0.26, 0.07, 0x8a959e, [0.48, 0.68, 0.5]),
      ]), characterMaterial);
      const strip = new THREE.Mesh(
        new THREE.BoxGeometry(0.62, 0.07, 0.04),
        new THREE.MeshBasicMaterial({ color: spot.gold ? 0xffe2a8 : 0xd9f6ff }),
      );
      strip.position.set(0, 0.72, 0.5);
      const beaconMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.5, depthWrite: false, side: THREE.DoubleSide });
      const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.22, 0.85, 12, 1, true), beaconMat);
      beacon.position.y = 1.35;
      const icon = new THREE.Mesh(new THREE.OctahedronGeometry(0.19), new THREE.MeshBasicMaterial({ color }));
      icon.position.y = 1.9;
      group.add(lid, band, band2, trim, strip, beacon, icon);
      this.crateGroup.add(group);
      this.crates.push({
        id, x: spot.x, y: spot.y, z: spot.z, gold: spot.gold, yaw: spot.yaw, open: false, openT: 0,
        lid, beacon, icon, lidMat, beaconMat,
      });
    });
    scene.add(this.crateGroup);
    // Buy Station kiosks: teal counter + glowing screen + spinning gold marker
    const kioskBase = new THREE.MeshStandardMaterial({ color: 0x1f4a44, roughness: 0.55, metalness: 0.35 });
    const kioskDark = new THREE.MeshStandardMaterial({ color: 0x14262b, roughness: 0.7, metalness: 0.3 });
    const goldMat = new THREE.MeshBasicMaterial({ color: 0xffc233 });
    for (const st of BUY_STATIONS) {
      const g = new THREE.Group();
      g.position.set(st.x, world.getHeight(st.x, st.z), st.z);
      g.rotation.y = Math.atan2(-st.x, 8 - st.z);
      const base = new THREE.Mesh(new THREE.BoxGeometry(1.7, 1.15, 0.75), kioskBase);
      base.position.y = 0.58;
      base.castShadow = true;
      const screen = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.8, 0.07), this.stationScreenMat);
      screen.position.set(0, 1.28, 0.4);
      const roof = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.14, 1.0), kioskDark);
      roof.position.y = 1.88;
      roof.castShadow = true;
      const postL = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.75, 0.1), kioskDark);
      postL.position.set(-0.85, 1.5, 0.3);
      const postR = postL.clone();
      postR.position.x = 0.85;
      const beacon = new THREE.Mesh(new THREE.OctahedronGeometry(0.3), goldMat);
      beacon.position.set(0, 2.3, 0.15);
      this.stationBeacons.push(beacon);
      g.add(base, screen, roof, postL, postR, beacon);
      scene.add(g);
    }
  }

  reset() {
    this.items.forEach((i) => this.scene.remove(i.obj));
    this.items.clear();
    this.airdrop = null;
    for (const t of this.trophies.values()) this.scene.remove(t.group);
    this.trophies.clear();
    for (const s of this.strikes) {
      this.scene.remove(s.group);
      for (const j of s.jets) this.scene.remove(j.group);
    }
    this.strikes.length = 0;
    for (const f of this.flares) this.scene.remove(f.mesh);
    this.flares.length = 0;
    this.plane.visible = this.crate.visible = this.chute.visible = false;
    for (const gw of this.weapons.values()) {
      this.scene.remove(gw.group);
      gw.group.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry.dispose(); });
    }
    this.weapons.clear();
    for (const c of this.crates) {
      c.open = false;
      c.openT = 0;
      c.lid.rotation.x = 0;
      c.beacon.visible = true;
      c.icon.visible = true;
      c.lidMat.emissiveIntensity = 0.75;
      c.beaconMat.opacity = 0.5;
    }
  }

  add(id: number, type: LootType, x: number, z: number, hot = false, amount = 0) {
    const obj = createLoot(type);
    const y = this.world.getHeight(x, z) + 0.02;
    obj.position.set(x, y, z);
    this.scene.add(obj);
    this.items.set(id, { type, obj, amount });
    if (hot) {
      // eject upward in a bouncy arc, like a loot fountain
      obj.position.y = y + 2.3;
      this.arcs.set(id, { t: 0, baseY: y });
    }
    return obj;
  }

  /** A weapon lying on the floor: full 3D model on its side, rarity strip under
   *  it and (legendary) a pulsing gold aura ring. Geometry is unique per drop. */
  addWeapon(id: number, w: WeaponId, atts: [string, string, string], x: number, y: number, z: number, gold: boolean) {
    if (this.weapons.has(id)) return;
    const optic = ATTACHMENT_OPTIC[(atts[0] ?? "iron") as OpticSlot] ?? "iron";
    const gun = new THREE.Mesh(
      gunGeometry(w, optic, false, false, (atts[1] ?? "standard") as MuzzleSlot, (atts[2] ?? "standard") as MagSlot),
      gunMaterial,
    );
    gun.rotation.z = Math.PI / 2; // resting on its side, barrel along +z
    gun.position.y = 0.12;
    gun.castShadow = true;
    const stripMat = new THREE.MeshBasicMaterial({ color: gold ? 0xffc233 : 0x7fd4ff, transparent: true, opacity: 0.9 });
    const strip = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.025, 1.2), stripMat);
    strip.position.y = 0.035;
    let aura: THREE.Mesh | null = null;
    if (gold) {
      aura = new THREE.Mesh(
        new THREE.RingGeometry(0.62, 0.92, 24),
        new THREE.MeshBasicMaterial({ color: 0xffc233, transparent: true, opacity: 0.5, depthWrite: false, side: THREE.DoubleSide }),
      );
      aura.rotation.x = -Math.PI / 2;
      aura.position.y = 0.045;
    }
    const group = new THREE.Group();
    group.add(gun, strip);
    if (aura) group.add(aura);
    group.position.set(x, y + 0.02, z);
    group.rotation.y = (id * 1.7) % (Math.PI * 2);
    this.scene.add(group);
    this.weapons.set(id, { id, w, atts, x, y, z, gold, group, gun, stripMat, aura });
  }

  removeWeapon(id: number) {
    const gw = this.weapons.get(id);
    if (!gw) return;
    this.scene.remove(gw.group);
    gw.group.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry.dispose(); });
    this.weapons.delete(id);
  }

  remove(id: number) {
    this.arcs.delete(id);
    const item = this.items.get(id);
    if (!item) return;
    this.scene.remove(item.obj);
    this.items.delete(id);
  }

  callAirdrop(x: number, z: number, angle: number) {
    const heading = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));
    this.airdrop = { target: new THREE.Vector3(x, this.world.getHeight(x, z), z), heading, state: "inbound", t: 0 };
    this.plane.visible = true;
    this.plane.rotation.y = Math.atan2(heading.x, heading.z);
  }

  /** Open a supply crate (host-authoritative via the crateOpen event, applied on every client). */
  openCrate(id: number) {
    const c = this.crates[id];
    if (!c || c.open) return;
    c.open = true;
    c.openT = 0;
  }

  takeAirdrop() {
    if (!this.airdrop) return;
    this.airdrop.state = "looted";
    this.crate.visible = this.chute.visible = false;
    this.effects.burst(this.crate.position, 0xb3261c, 18, 4, 0.18);
  }

  /** Deploy a Trophy System device (visual only — the host owns the truth). */
  addTrophy(id: number, owner: number, x: number, y: number, z: number, veh: number) {
    if (this.trophies.has(id)) return;
    const group = new THREE.Group();
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.38, 0.34, 12), new THREE.MeshStandardMaterial({ color: 0x2c3844, roughness: 0.5, metalness: 0.5 }));
    base.position.y = 0.17;
    base.castShadow = true;
    const dome = new THREE.Mesh(new THREE.SphereGeometry(0.21, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.55), new THREE.MeshBasicMaterial({ color: 0x53d8ff, transparent: true, opacity: 0.85 }));
    dome.position.y = 0.3;
    const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.42, 6), new THREE.MeshStandardMaterial({ color: 0x8a9296, metalness: 0.7, roughness: 0.3 }));
    antenna.position.set(0.16, 0.5, 0);
    const lightMat = new THREE.MeshBasicMaterial({ color: 0x53d8ff });
    const light = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), lightMat);
    light.position.set(0.16, 0.74, 0);
    const sphere = new THREE.Mesh(
      new THREE.SphereGeometry(TROPHY_RADIUS, 20, 12),
      new THREE.MeshBasicMaterial({ color: 0x53d8ff, transparent: true, opacity: 0.055, depthWrite: false, side: THREE.DoubleSide }),
    );
    sphere.position.y = 0.7;
    sphere.renderOrder = 4;
    group.add(base, dome, antenna, light, sphere);
    group.position.set(x, y, z);
    this.scene.add(group);
    this.trophies.set(id, { id, owner, veh, charges: TROPHY_CHARGES, group, sphere, lightMat });
  }

  /** World-space centre of a Trophy sphere (what the intercept radius tests). */
  trophyCenter(t: TrophyDevice, out: THREE.Vector3) {
    return out.copy(t.group.position).setY(t.group.position.y + 0.7);
  }

  setTrophyCharges(id: number, left: number) {
    const t = this.trophies.get(id);
    if (!t) return;
    t.charges = Math.max(0, Math.round(left));
    t.lightMat.color.setHex(t.charges > 0 ? 0x53d8ff : 0x555b60);
    t.sphere.visible = t.charges > 0;
  }

  /** Roof-stuck trophies ride their hull; the sphere breathes softly. */
  updateTrophies(vehicles: Vehicle[]) {
    for (const t of this.trophies.values()) {
      if (t.veh >= 0) {
        const v = vehicles[t.veh];
        if (v) t.group.position.set(v.pos.x, v.pos.y + v.spec.hitH + 0.2, v.pos.z);
      }
      const mat = t.sphere.material as THREE.MeshBasicMaterial;
      mat.opacity = t.charges > 0 ? 0.045 + 0.018 * Math.sin(this.time * 3 + t.id * 1.7) : 0;
    }
  }

  /** Precision Airstrike: red corridor warning, then a twin-jet sweep with bursts. */
  callAirstrike(owner: number, x: number, z: number, yaw: number, at: number) {
    const group = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color: 0xff2a1e, transparent: true, opacity: 0.3, depthWrite: false, side: THREE.DoubleSide });
    const segGeo = new THREE.PlaneGeometry(7.5, 10.5);
    segGeo.rotateX(-Math.PI / 2);
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    for (let off = -STRIKE_HALF; off <= STRIKE_HALF; off += 10) {
      const px = x + fx * off;
      const pz = z + fz * off;
      const m = new THREE.Mesh(segGeo, mat);
      m.position.set(px, this.world.getHeight(px, pz) + 0.35, pz);
      m.rotation.y = yaw;
      m.renderOrder = 3;
      group.add(m);
    }
    this.scene.add(group);
    const jets = [1, -1].map((side) => {
      const p = createPlane();
      p.group.scale.setScalar(0.55);
      p.group.visible = false;
      p.group.rotation.y = yaw;
      this.scene.add(p.group);
      return { group: p.group, spin: p.spin, side };
    });
    this.strikes.push({ owner, x, z, yaw, at, group, mat, jets, boom: -85, trail: 0 });
  }

  /** Rotary-cannon audio hook, set by the engine when the jets start their pass. */
  onStrikeBoom: ((x: number, z: number) => void) | null = null;

  /** Signal flare: red for redeploys, tall yellow for intel uplinks. */
  fireFlare(x: number, y: number, z: number, yel = false) {
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.17, 10, 8), new THREE.MeshBasicMaterial({ color: yel ? 0xffd23a : 0xff3b30 }));
    mesh.position.set(x, y, z);
    this.scene.add(mesh);
    this.flares.push({ mesh, vel: new THREE.Vector3(rand(-1, 1), yel ? 36 : 27, rand(-1, 1)), t: 0, next: 0 });
  }

  private updateStrikes(dt: number, mt: number) {
    const fx = (s: StrikeFx) => Math.sin(s.yaw);
    const fz = (s: StrikeFx) => Math.cos(s.yaw);
    const rx = (s: StrikeFx) => Math.cos(s.yaw);
    const rz = (s: StrikeFx) => -Math.sin(s.yaw);
    for (let i = this.strikes.length - 1; i >= 0; i--) {
      const s = this.strikes[i];
      const el = Math.max(0, mt - s.at);
      s.mat.opacity = el < STRIKE_WARN ? 0.2 + 0.17 * Math.abs(Math.sin(this.time * 9)) : Math.max(0, 0.42 - (el - STRIKE_WARN) * 0.25);
      if (el > STRIKE_WARN) {
        if (!s.boomed) {
          s.boomed = true;
          this.onStrikeBoom?.(s.x, s.z);
        }
        const pr = Math.min(1, (el - STRIKE_WARN) / STRIKE_PASS);
        const along = -85 + 170 * pr;
        for (const jet of s.jets) {
          const px = s.x + fx(s) * along + rx(s) * jet.side * 3.4;
          const pz = s.z + fz(s) * along + rz(s) * jet.side * 3.4;
          jet.group.position.set(px, 58, pz); // low pass at 58 m
          jet.group.visible = true;
          jet.spin(dt);
        }
        while (s.boom < along && s.boom < STRIKE_HALF) {
          s.boom += 6;
          const side = Math.floor((s.boom + 85) / 6) % 2 ? 3.4 : -3.4;
          const px = s.x + fx(s) * s.boom + rx(s) * side * rand(0.4, 1);
          const pz = s.z + fz(s) * s.boom + rz(s) * side * rand(0.4, 1);
          const at = new THREE.Vector3(px, this.world.getHeight(px, pz) + 0.5, pz);
          this.effects.burst(at, 0xff8c3a, 16, 6, 0.14);
          this.effects.burst(at, 0x3a3128, 10, 4, 0.12);
          this.effects.muzzle(at, 3.2, true);
          this.effects.puff(at, 0x4a4238, 1.7, 1.8, 2.2, 0.7, 2);
        }
        s.trail -= dt;
        if (s.trail <= 0) {
          s.trail = 0.07;
          for (const jet of s.jets) this.effects.puff(jet.group.position, 0xe8ecee, 1.1, 1.1, 0.1, 0.5, 1.6);
        }
      }
      if (el > STRIKE_WARN + STRIKE_PASS + 0.5) {
        this.scene.remove(s.group);
        for (const j of s.jets) this.scene.remove(j.group);
        this.strikes.splice(i, 1);
      }
    }
  }

  private updateFlares(dt: number) {
    for (let i = this.flares.length - 1; i >= 0; i--) {
      const f = this.flares[i];
      f.t += dt;
      f.vel.y -= 6 * dt;
      f.mesh.position.addScaledVector(f.vel, dt);
      f.next -= dt;
      if (f.next <= 0) {
        f.next = 0.06;
        this.effects.puff(f.mesh.position, 0xff3b30, 0.55, 0.7, 0.6, 0.75, 1.4);
      }
      if (f.t > 4.5) {
        this.scene.remove(f.mesh);
        f.mesh.geometry.dispose();
        (f.mesh.material as THREE.Material).dispose();
        this.flares.splice(i, 1);
      }
    }
  }

  update(rawDt: number, mt = 0) {
    const dt = Math.min(rawDt, 0.05);
    this.time += dt;
    this.planeObj.spin(dt);
    this.stationScreenMat.opacity = 0.78 + Math.sin(this.time * 2.4) * 0.14;
    for (const b of this.stationBeacons) b.rotation.y += dt * 2.2;
    this.updateStrikes(dt, mt);
    this.updateFlares(dt);
    // supply crates: pulse the glow, spin the pickup icon, throw the lid back when opened
    for (const c of this.crates) {
      if (c.open) {
        c.openT = Math.min(1, c.openT + dt * 4.5); // 108-degree lid flip in ~0.22 s
        c.beacon.visible = false;
        c.icon.visible = false;
        c.lidMat.emissiveIntensity = 0.75 * (1 - c.openT) + 0.12;
      } else {
        const pulseF = c.gold ? 4.6 : 3;
        const pulseA = c.gold ? 0.32 : 0.18;
        c.lidMat.emissiveIntensity = (c.gold ? 0.95 : 0.68) + Math.sin(this.time * pulseF + c.id * 1.7) * pulseA;
        c.beaconMat.opacity = 0.42 + Math.sin(this.time * 2.2 + c.id) * 0.1;
      }
      c.lid.rotation.x = -1.885 * c.openT;
      c.icon.rotation.y += dt * 2;
      c.icon.position.y = 1.9 + Math.sin(this.time * 3 + c.id * 1.3) * 0.07;
    }
    // ground weapons: slow showroom spin + bob, rarity strip / gold aura pulse
    for (const gw of this.weapons.values()) {
      gw.group.rotation.y += dt * 0.7;
      gw.gun.position.y = 0.12 + Math.sin(this.time * 2 + gw.id * 1.3) * 0.02;
      gw.stripMat.opacity = gw.gold ? 0.75 + Math.sin(this.time * 4 + gw.id) * 0.25 : 0.85;
      if (gw.aura) (gw.aura.material as THREE.MeshBasicMaterial).opacity = 0.4 + Math.sin(this.time * 3 + gw.id * 2) * 0.22;
    }
    // fountain arcs settle with a small bounce
    for (const [id, a] of this.arcs) {
      const item = this.items.get(id);
      if (!item) {
        this.arcs.delete(id);
        continue;
      }
      a.t += dt / 0.8;
      const t = Math.min(1, a.t);
      let off = 2.3 * (1 - t) * (1 - t);
      if (t > 0.8) off += Math.sin(((t - 0.8) / 0.2) * Math.PI) * 0.22;
      item.obj.position.y = a.baseY + off;
      if (a.t >= 1) {
        item.obj.position.y = a.baseY;
        this.arcs.delete(id);
      }
    }
    let i = 0;
    for (const item of this.items.values()) {
      const mesh = item.obj.children[0];
      mesh.rotation.y += dt * 1.2;
      mesh.position.y = 0.12 + Math.sin(this.time * 2.5 + i++) * 0.07;
    }

    const d = this.airdrop;
    if (!d) return;
    d.t += dt;
    const along = d.t * PLANE_SPEED - PLANE_LEAD;
    this.plane.position.set(d.target.x + d.heading.x * along, 62, d.target.z + d.heading.z * along);
    if (along > 220) this.plane.visible = false;

    if (d.state === "inbound" && along >= 0) {
      d.state = "falling";
      this.crate.visible = this.chute.visible = true;
      this.crate.position.set(d.target.x, 58, d.target.z);
    }
    if (d.state === "falling") {
      this.crate.position.y -= 7.5 * dt;
      this.crate.rotation.y += dt * 0.25;
      this.chute.position.copy(this.crate.position);
      this.chute.rotation.z = Math.sin(d.t * 1.4) * 0.05;
      if (this.crate.position.y <= d.target.y) {
        this.crate.position.y = d.target.y;
        this.chute.visible = false;
        d.state = "landed";
        this.effects.burst(this.crate.position, 0x9c8a68, 26, 4, 0.14);
      }
    }
    if (d.state === "landed") {
      this.smoke -= dt;
      if (this.smoke <= 0) {
        this.smoke = 0.14;
        const top = this.crate.position.clone();
        top.y += 1.6;
        top.x += rand(-0.3, 0.3);
        this.effects.puff(top, 0xe23b2e, 0.9, 3.4, 3.2, 0.75, 3.5);
      }
    }
  }
}
