import * as THREE from "three";
import type { Effects } from "./effects";
import { createAirdropCrate, createLoot, createParachute, createPlane, type LootType } from "./models";
import { rand } from "./utils";
import type { World } from "./world";

export interface LootItem {
  type: LootType;
  obj: THREE.Group;
}

export interface LootCrate {
  id: number;
  x: number;
  y: number;
  z: number;
  gold: boolean;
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
  private readonly crateGroup = new THREE.Group();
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
      const lidGeo = new THREE.BoxGeometry(1.34, 0.16, 1.34);
      lidGeo.translate(0, 0, 0.67); // hinge on the back (-z) edge
      const lidMat = new THREE.MeshStandardMaterial({
        color: spot.gold ? 0x54401a : 0x1d3448, emissive: color, emissiveIntensity: 0.75, roughness: 0.45, metalness: 0.35,
      });
      const lid = new THREE.Mesh(lidGeo, lidMat);
      lid.position.set(0, 1.08, -0.67);
      lid.castShadow = true;
      const bandMat = new THREE.MeshBasicMaterial({ color });
      const band = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.12, 0.05), bandMat);
      band.position.set(0, 0.84, 0.64);
      const band2 = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.12, 0.05), bandMat);
      band2.position.set(0, 0.84, -0.64);
      const beaconMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.5, depthWrite: false, side: THREE.DoubleSide });
      const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.22, 0.85, 12, 1, true), beaconMat);
      beacon.position.y = 1.55;
      const icon = new THREE.Mesh(new THREE.OctahedronGeometry(0.19), new THREE.MeshBasicMaterial({ color }));
      icon.position.y = 2.05;
      group.add(lid, band, band2, beacon, icon);
      this.crateGroup.add(group);
      this.crates.push({
        id, x: spot.x, y: spot.y, z: spot.z, gold: spot.gold, open: false, openT: 0,
        lid, beacon, icon, lidMat, beaconMat,
      });
    });
    scene.add(this.crateGroup);
  }

  reset() {
    this.items.forEach((i) => this.scene.remove(i.obj));
    this.items.clear();
    this.airdrop = null;
    this.plane.visible = this.crate.visible = this.chute.visible = false;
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

  add(id: number, type: LootType, x: number, z: number, hot = false) {
    const obj = createLoot(type);
    const y = this.world.getHeight(x, z) + 0.02;
    obj.position.set(x, y, z);
    this.scene.add(obj);
    this.items.set(id, { type, obj });
    if (hot) {
      // eject upward in a bouncy arc, like a loot fountain
      obj.position.y = y + 2.3;
      this.arcs.set(id, { t: 0, baseY: y });
    }
    return obj;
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

  update(dt: number) {
    this.time += dt;
    this.planeObj.spin(dt);
    // supply crates: pulse the glow, spin the pickup icon, throw the lid back when opened
    for (const c of this.crates) {
      if (c.open) {
        c.openT = Math.min(1, c.openT + dt * 1.8);
        c.beacon.visible = false;
        c.icon.visible = false;
        c.lidMat.emissiveIntensity = 0.75 * (1 - c.openT) + 0.12;
      } else {
        c.lidMat.emissiveIntensity = 0.68 + Math.sin(this.time * 3 + c.id * 1.7) * 0.18;
        c.beaconMat.opacity = 0.42 + Math.sin(this.time * 2.2 + c.id) * 0.1;
      }
      c.lid.rotation.x = -1.85 * c.openT;
      c.icon.rotation.y += dt * 2;
      c.icon.position.y = 2.05 + Math.sin(this.time * 3 + c.id * 1.3) * 0.07;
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
