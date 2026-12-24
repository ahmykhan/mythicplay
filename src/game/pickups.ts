import * as THREE from "three";
import { isSharedGeometry } from "./geometryCache";
import { ATTACHMENT_OPTIC, BUY_STATIONS, TROPHY_CHARGES, TROPHY_RADIUS, type BuyStationDef, type MagSlot, type MuzzleSlot, type OpticSlot, type WeaponId } from "./config";
import type { Effects } from "./effects";
import { box, characterMaterial, createAirdropCrate, createLoadoutCrate, createLoot, createParachute, createPlane, createRadarDrone, createStrikeJet, cyl, gunGeometry, gunMaterial, merge, type LootType } from "./models";
import {
  JET_ALT, JET_PASS_S, JET_WARN_S, LOADOUT_DESCENT_S, MORTAR_FLIGHT_S, MORTAR_LIFE_S,
  MORTAR_RADIUS, MORTAR_WARN_S, DRONE_DUR, dronePosAt, mortarImpactAt, mortarImpactOffsets,
} from "./killstreaks";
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

interface StrikeJetFx {
  group: THREE.Group;
  spin: (dt: number) => void;
  side: number;
  delay: number;
  boomN: number;
  trailT: number;
  tracerT: number;
}

interface StrikeFx {
  owner: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  at: number;
  group: THREE.Group;
  mat: THREE.MeshBasicMaterial;
  dot: THREE.Mesh;
  jets: StrikeJetFx[];
  flareT: number;
  boomed?: boolean;
}

interface MortarShell {
  idx: number;
  ix: number;
  iy: number;
  iz: number;
  it: number;
  sx: number;
  sz: number;
  mesh: THREE.Mesh;
  prev: THREE.Vector3;
  done: boolean;
}

interface MortarFx {
  owner: number;
  x: number;
  y: number;
  z: number;
  at: number;
  group: THREE.Group;
  mat: THREE.MeshBasicMaterial;
  dot: THREE.Mesh;
  offsets: { dx: number; dz: number }[];
  shells: MortarShell[];
  spawned: number;
  flareT: number;
}

/** Visual for a deployed Counter-Radar Drone (host owns orbit truth). */
export interface DroneVisual {
  id: number;
  owner: number;
  group: THREE.Group;
  spin: (dt: number) => void;
  cx: number;
  cy: number;
  cz: number;
  at: number;
}

interface FlareFx {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  t: number;
  next: number;
}

const STRIKE_HALF = 21; // 42 m impact strip (9 m wide)
const DOWN_DIR = new THREE.Vector3(0, -1, 0);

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
  group: THREE.Group;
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
  /** buy stations for the active map (sentinel index = stations.length) */
  stations: BuyStationDef[];
  private readonly stationGroups: THREE.Group[] = [];
  /** deployed Trophy Systems (host-synced through the trophy events) */
  readonly trophies = new Map<number, TrophyDevice>();
  private readonly strikes: StrikeFx[] = [];
  private readonly mortars: MortarFx[] = [];
  // designator previews (raised binoculars): jet corridor + mortar danger disc
  private readonly desigJetMat = new THREE.MeshBasicMaterial({ color: 0xff2a1e, transparent: true, opacity: 0.4, depthWrite: false, side: THREE.DoubleSide });
  private readonly desigJetSegs: THREE.Mesh[] = [];
  private desigJetRing: THREE.Mesh | null = null;
  private desigMortarRing: THREE.Mesh | null = null;
  private desigMortarDisc: THREE.Mesh | null = null;
  private desigKey = "";
  private shellGeo: THREE.BufferGeometry | null = null;
  loadoutDropState: { x: number; y: number; z: number; at: number; landed: boolean } | null = null;
  private readonly streakCrate = createLoadoutCrate();
  private readonly streakChute = createParachute(0x5a6136, 0xd98a1f, false);
  private loadoutSmokeT = 0;
  readonly drones = new Map<number, DroneVisual>();
  private readonly tmpP = new THREE.Vector3();
  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private readonly tmpD = new THREE.Vector3();
  private readonly tmpO = { x: 0, y: 0, z: 0 };
  private readonly flares: FlareFx[] = [];
  private readonly stationBeacons: THREE.Mesh[] = [];
  private readonly stationScreenMat = new THREE.MeshBasicMaterial({ color: 0x53ffd8, transparent: true, opacity: 0.85 });
  private smoke = 0;
  /** death-loot fountain arcs: item id -> animation state */
  private readonly arcs = new Map<number, { t: number; baseY: number }>();
  private time = 0;
  private readonly scene: THREE.Scene;
  private world: World;
  private readonly effects: Effects;

  constructor(scene: THREE.Scene, world: World, effects: Effects, stations: BuyStationDef[] = BUY_STATIONS) {
    this.scene = scene;
    this.world = world;
    this.effects = effects;
    this.stations = stations;
    this.plane.visible = this.crate.visible = this.chute.visible = false;
    scene.add(this.plane, this.crate, this.chute);
    this.buildStatic();
  }

  /** Loot crates + buy stations for the active map (rebuilt on map switch). */
  private buildStatic() {
    this.world.lootCrates.forEach((spot, id) => {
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
        lid, beacon, icon, lidMat, beaconMat, group,
      });
    });
    this.scene.add(this.crateGroup);
    // Buy Station kiosks: teal counter + glowing screen + spinning gold marker
    const kioskBase = new THREE.MeshStandardMaterial({ color: 0x1f4a44, roughness: 0.55, metalness: 0.35 });
    const kioskDark = new THREE.MeshStandardMaterial({ color: 0x14262b, roughness: 0.7, metalness: 0.3 });
    const goldMat = new THREE.MeshBasicMaterial({ color: 0xffc233 });
    for (const st of this.stations) {
      const g = new THREE.Group();
      g.position.set(st.x, this.world.getHeight(st.x, st.z), st.z);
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
      this.stationGroups.push(g);
      this.scene.add(g);
    }
  }

  /** Swap loot crates + buy stations to a new map's world, disposing the old GPU meshes. */
  rebuild(world: World, stations: BuyStationDef[]) {
    const disposeShared = (root: THREE.Object3D) => {
      root.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry?.dispose();
        const mat = mesh.material as THREE.Material;
        if (mat !== characterMaterial && mat !== this.stationScreenMat) mat.dispose();
      });
    };
    for (const c of this.crates) {
      this.crateGroup.remove(c.group);
      disposeShared(c.group);
    }
    this.crates.length = 0;
    this.trainCrateId = -1;
    for (const g of this.stationGroups) {
      this.scene.remove(g);
      disposeShared(g);
    }
    this.stationGroups.length = 0;
    this.stationBeacons.length = 0;
    this.world = world;
    this.stations = stations;
    this.buildStatic();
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
    for (const m of this.mortars) {
      this.scene.remove(m.group);
      for (const sh of m.shells) this.scene.remove(sh.mesh);
    }
    this.mortars.length = 0;
    for (const d of this.drones.values()) this.scene.remove(d.group);
    this.drones.clear();
    this.loadoutDropState = null;
    this.streakCrate.visible = this.streakChute.visible = false;
    this.clearDesignators();
    for (const f of this.flares) this.scene.remove(f.mesh);
    this.flares.length = 0;
    this.plane.visible = this.crate.visible = this.chute.visible = false;
    for (const gw of this.weapons.values()) {
      this.scene.remove(gw.group);
      gw.group.traverse((o) => { if (o instanceof THREE.Mesh && !isSharedGeometry(o.geometry)) o.geometry.dispose(); });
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
    gw.group.traverse((o) => { if (o instanceof THREE.Mesh && !isSharedGeometry(o.geometry)) o.geometry.dispose(); });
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

  /** The guaranteed legendary crate riding the freight train's flatbed. Its
   *  world position is re-posed every frame from the host-synced train arc. */
  trainCrateId = -1;

  addTrainCrate(): number {
    const id = this.crates.length;
    const color = 0xffc233;
    const group = new THREE.Group();
    const lidGeo = new THREE.BoxGeometry(1.56, 0.14, 1.01);
    lidGeo.translate(0, 0, 0.505);
    const lidMat = new THREE.MeshStandardMaterial({
      color: 0x6b4d16, emissive: color, emissiveIntensity: 0.75, roughness: 0.45, metalness: 0.35,
    });
    const lid = new THREE.Mesh(lidGeo, lidMat);
    lid.position.set(0, 0.92, -0.505);
    lid.castShadow = true;
    const bandMat = new THREE.MeshBasicMaterial({ color });
    const band = new THREE.Mesh(new THREE.BoxGeometry(1.58, 0.12, 0.05), bandMat);
    band.position.set(0, 0.62, 0.49);
    const band2 = new THREE.Mesh(new THREE.BoxGeometry(1.58, 0.12, 0.05), bandMat);
    band2.position.set(0, 0.62, -0.49);
    const trim = new THREE.Mesh(merge([
      box(0.17, 0.84, 0.17, 0x3a2a0e, [-0.72, 0.42, -0.44]), box(0.17, 0.84, 0.17, 0x3a2a0e, [0.72, 0.42, -0.44]),
      box(0.17, 0.84, 0.17, 0x3a2a0e, [-0.72, 0.42, 0.44]), box(0.17, 0.84, 0.17, 0x3a2a0e, [0.72, 0.42, 0.44]),
      box(0.13, 0.26, 0.07, 0x8a959e, [-0.48, 0.68, 0.5]), box(0.13, 0.26, 0.07, 0x8a959e, [0.48, 0.68, 0.5]),
    ]), characterMaterial);
    const strip = new THREE.Mesh(
      new THREE.BoxGeometry(0.62, 0.07, 0.04),
      new THREE.MeshBasicMaterial({ color: 0xffe2a8 }),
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
      id, x: 0, y: 0, z: 0, gold: true, yaw: 0, open: false, openT: 0,
      lid, beacon, icon, lidMat, beaconMat, group,
    });
    this.trainCrateId = id;
    return id;
  }

  /** Re-pose a (moving) crate: used for the flatbed legendary crate. */
  moveCrate(id: number, x: number, y: number, z: number, yaw: number) {
    const c = this.crates[id];
    if (!c) return;
    c.x = x; c.y = y; c.z = z; c.yaw = yaw;
    c.group.position.set(x, y, z);
    c.group.rotation.y = yaw;
  }

  /** Close a crate again (flatbed legendary refresh, once per circle). */
  resetCrate(id: number) {
    const c = this.crates[id];
    if (!c) return;
    c.open = false;
    c.openT = 0;
    c.beacon.visible = true;
    c.icon.visible = true;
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

  /** Top solid surface at (x,z) searched from above `nearY` (roofs, terrain, slabs). */
  surfaceY(x: number, z: number, nearY: number): number {
    const oy = nearY + 45;
    const hit = this.world.raycastHit(this.tmpP.set(x, oy, z), DOWN_DIR, 110, 0, true);
    return hit ? oy - hit.t : this.world.getHeight(x, z);
  }

  /** Precision Jet Strike: pulsing corridor + designator dot/smoke, then the
      twin-jet pass at targetY+42 with tracer torrent and staged explosions. */
  callAirstrike(owner: number, x: number, y: number, z: number, yaw: number, at: number) {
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
      m.position.set(px, this.surfaceY(px, pz, y) + 0.35, pz);
      m.rotation.y = yaw;
      m.renderOrder = 3;
      group.add(m);
    }
    // laser designator dot pulsing on the exact lock point through the countdown
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 8), new THREE.MeshBasicMaterial({ color: 0xff3b2a }));
    dot.position.set(x, this.surfaceY(x, z, y) + 0.3, z);
    group.add(dot);
    this.scene.add(group);
    const jets: StrikeJetFx[] = [1, -1].map((side, i) => {
      const p = createStrikeJet();
      p.group.scale.setScalar(1.15);
      p.group.visible = false;
      p.group.rotation.y = yaw;
      this.scene.add(p.group);
      return { group: p.group, spin: p.spin, side, delay: i * 0.65, boomN: 0, trailT: 0, tracerT: 0 };
    });
    this.strikes.push({ owner, x, y, z, yaw, at, group, mat, dot, jets, flareT: 0 });
  }

  /** Bombardment audio hook, set by the engine when the jets start their pass. */
  onStrikeBoom: ((owner: number, x: number, z: number) => void) | null = null;
  /** Mortar audio hooks (shells launch ~0.75 s before impact). */
  onMortarWhistle: ((owner: number, x: number, y: number, z: number) => void) | null = null;
  onMortarImpact: ((owner: number, x: number, y: number, z: number) => void) | null = null;

  /** Signal flare: red for redeploys, tall yellow for intel uplinks. */
  fireFlare(x: number, y: number, z: number, yel = false) {
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.17, 10, 8), new THREE.MeshBasicMaterial({ color: yel ? 0xffd23a : 0xff3b30 }));
    mesh.position.set(x, y, z);
    this.scene.add(mesh);
    this.flares.push({ mesh, vel: new THREE.Vector3(rand(-1, 1), yel ? 36 : 27, rand(-1, 1)), t: 0, next: 0 });
  }

  private updateStrikes(dt: number, mt: number) {
    for (let i = this.strikes.length - 1; i >= 0; i--) {
      const s = this.strikes[i];
      const el = Math.max(0, mt - s.at);
      const warn = el < JET_WARN_S;
      s.mat.opacity = warn ? 0.22 + 0.18 * Math.abs(Math.sin(this.time * 9)) : Math.max(0, 0.45 - (el - JET_WARN_S) * 0.22);
      // designator dot + red smoke flare burn on the lock point through the countdown
      s.dot.visible = warn;
      if (warn) {
        s.dot.scale.setScalar(1 + 0.45 * Math.sin(this.time * 16));
        s.flareT -= dt;
        if (s.flareT <= 0) {
          s.flareT = 0.09;
          this.effects.puff(s.dot.position, 0xff3b30, 0.55, 1.1, 2.6, 0.7, 2.2);
        }
      }
      if (!warn && !s.boomed) {
        s.boomed = true;
        this.onStrikeBoom?.(s.owner, s.x, s.z);
      }
      if (!warn) {
        const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw), rx = Math.cos(s.yaw), rz = -Math.sin(s.yaw);
        for (const jet of s.jets) {
          const lt = el - JET_WARN_S - jet.delay;
          if (lt < 0) continue;
          const pr = Math.min(1, lt / JET_PASS_S);
          const along = -85 + 170 * pr;
          const bx = s.x + fx * along + rx * jet.side * 3.4;
          const bz = s.z + fz * along + rz * jet.side * 3.4;
          const by = s.y + JET_ALT;
          jet.group.position.set(bx, by, bz);
          jet.group.visible = true;
          jet.group.rotation.z = jet.side * 0.06; // slight formation bank
          jet.group.rotation.x = 0.03;
          jet.spin(dt);
          // wingtip contrails
          jet.trailT -= dt;
          if (jet.trailT <= 0) {
            jet.trailT = 0.055;
            for (const wOff of [-5.1, 5.1]) {
              this.tmpP.set(bx + rx * wOff, by, bz + rz * wOff);
              this.effects.puff(this.tmpP, 0xf2f5f7, 0.85, 0.9, 0.05, 0.55, 1.8);
            }
          }
          // nose-cannon tracer torrent while over the strip
          if (Math.abs(along) <= 26) {
            jet.tracerT -= dt;
            if (jet.tracerT <= 0) {
              jet.tracerT = 0.03;
              const ahead = along + rand(6, 15);
              const gx = s.x + fx * ahead + rx * jet.side * rand(-1, 1.5);
              const gz = s.z + fz * ahead + rz * jet.side * rand(-1, 1.5);
              this.tmpA.set(bx + fx * 7, by - 0.5, bz + fz * 7);
              this.tmpB.set(gx, this.surfaceY(gx, gz, s.y) + 0.4, gz);
              this.effects.tracer(this.tmpA, this.tmpB, 0xffb84d);
            }
          }
          // 10 staggered multi-stage explosions per jet along the strip
          while (jet.boomN < 10 && along >= -STRIKE_HALF + jet.boomN * 4.2) {
            const bx2 = -STRIKE_HALF + jet.boomN * 4.2 + rand(-0.8, 0.8);
            const lat = jet.side * rand(0.2, 1.7);
            const px = s.x + fx * bx2 + rx * lat;
            const pz = s.z + fz * bx2 + rz * lat;
            const py = this.surfaceY(px, pz, s.y) + 0.5;
            this.tmpP.set(px, py, pz);
            this.effects.burst(this.tmpP, 0xff8c3a, 18, 6.5, 0.17);
            this.effects.burst(this.tmpP, 0x2e2620, 12, 4, 0.14);
            this.effects.muzzle(this.tmpP, 3.4, true);
            this.effects.puff(this.tmpP, 0x3a332c, 2.1, 2.4, 1.3, 0.65, 2.4); // rolling black smoke
            this.effects.puff(this.tmpP, 0x9c8a68, 1.4, 1.1, 0.8, 0.5, 2.2);  // dirt fan
            this.tmpD.set(fx * rand(-0.4, 0.4), 1, fz * rand(-0.4, 0.4));
            this.effects.shardBurst(this.tmpP, this.tmpD, 14);               // debris chunks
            this.effects.startFire(this.tmpP, 1.1);                          // ground scorch
            jet.boomN++;
          }
        }
      }
      if (el > JET_WARN_S + 0.65 + JET_PASS_S + 0.7) {
        this.scene.remove(s.group);
        for (const j of s.jets) this.scene.remove(j.group);
        this.strikes.splice(i, 1);
      }
    }
  }

  /* ---------------------------------------------------- Cluster Mortar FX */

  private makeShell(): THREE.Mesh {
    if (!this.shellGeo) {
      const x90: [number, number, number] = [Math.PI / 2, 0, 0];
      this.shellGeo = merge([
        cyl(0.09, 0.09, 0.55, 0x2b2f2a, [0, 0, 0], x90, 8),
        cyl(0.01, 0.09, 0.25, 0x3d4238, [0, 0, 0.4], x90, 8),
        box(0.3, 0.03, 0.22, 0x3d4238, [0, 0, -0.3]),
        box(0.03, 0.3, 0.22, 0x3d4238, [0, 0, -0.3]),
      ]);
    }
    return new THREE.Mesh(this.shellGeo, characterMaterial);
  }

  callMortar(owner: number, x: number, y: number, z: number, at: number) {
    const group = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color: 0xff2a1e, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide });
    const surfY = this.surfaceY(x, z, y);
    const discGeo = new THREE.CircleGeometry(MORTAR_RADIUS, 48);
    discGeo.rotateX(-Math.PI / 2);
    const disc = new THREE.Mesh(discGeo, mat);
    disc.position.set(x, surfY + 0.35, z);
    disc.renderOrder = 3;
    group.add(disc);
    const rimGeo = new THREE.TorusGeometry(MORTAR_RADIUS, 0.2, 8, 64);
    rimGeo.rotateX(Math.PI / 2);
    const rim = new THREE.Mesh(rimGeo, mat);
    rim.position.copy(disc.position);
    rim.renderOrder = 3;
    group.add(rim);
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.3, 10, 8), new THREE.MeshBasicMaterial({ color: 0xff3b2a }));
    dot.position.set(x, surfY + 0.4, z);
    group.add(dot);
    this.scene.add(group);
    this.mortars.push({ owner, x, y, z, at, group, mat, dot, offsets: mortarImpactOffsets(at), shells: [], spawned: 0, flareT: 0 });
  }

  private updateMortars(dt: number, mt: number) {
    for (let i = this.mortars.length - 1; i >= 0; i--) {
      const m = this.mortars[i];
      const el = mt - m.at;
      m.mat.opacity = el < MORTAR_WARN_S ? 0.13 + 0.09 * Math.abs(Math.sin(this.time * 7)) : Math.max(0, 0.17 - (el - MORTAR_WARN_S) * 0.02);
      m.dot.visible = el < MORTAR_WARN_S;
      if (el < MORTAR_WARN_S) {
        m.dot.scale.setScalar(1 + 0.4 * Math.sin(this.time * 14));
        m.flareT -= dt;
        if (m.flareT <= 0) {
          m.flareT = 0.09;
          this.effects.puff(m.dot.position, 0xff3b30, 0.55, 1.1, 2.6, 0.7, 2.2);
        }
      }
      // launch shells so each whistle starts MORTAR_FLIGHT_S before its impact
      while (m.spawned < 18 && mt >= mortarImpactAt(m.at, m.spawned) - MORTAR_FLIGHT_S) {
        const idx = m.spawned++;
        const off = m.offsets[idx];
        const ix = m.x + off.dx, iz = m.z + off.dz;
        const iy = this.surfaceY(ix, iz, m.y) + 0.3;
        const mesh = this.makeShell();
        const sx = ix + 7, sz = iz + 3, sy = iy + 98;
        mesh.position.set(sx, sy, sz);
        mesh.visible = true;
        this.scene.add(mesh);
        m.shells.push({ idx, ix, iy, iz, it: mortarImpactAt(m.at, idx), sx, sz, mesh, prev: new THREE.Vector3(sx, sy, sz), done: false });
        this.onMortarWhistle?.(m.owner, ix, iy, iz);
      }
      for (const sh of m.shells) {
        if (sh.done) continue;
        const u = Math.min(1, Math.max(0, (mt - (sh.it - MORTAR_FLIGHT_S)) / MORTAR_FLIGHT_S));
        const px = sh.sx + (sh.ix - sh.sx) * u;
        const pz = sh.sz + (sh.iz - sh.sz) * u;
        const topY = sh.iy + 98;
        const py = topY + (sh.iy - topY) * u * u;
        this.tmpP.set(px, py, pz);
        this.effects.tracer(sh.prev, this.tmpP, 0xffe9c9);
        sh.prev.copy(this.tmpP);
        sh.mesh.position.copy(this.tmpP);
        this.tmpD.set(sh.ix - px, (sh.iy - py) * 2, sh.iz - pz);
        if (this.tmpD.lengthSq() > 0.01) {
          sh.mesh.lookAt(px + this.tmpD.x, py + this.tmpD.y, pz + this.tmpD.z);
        }
        if (u >= 1 && !sh.done) {
          sh.done = true;
          sh.mesh.visible = false;
          this.tmpP.set(sh.ix, sh.iy, sh.iz);
          this.effects.burst(this.tmpP, 0xff8c3a, 16, 6, 0.16);
          this.effects.muzzle(this.tmpP, 3.0, true);
          this.effects.puff(this.tmpP, 0x9c8a68, 2.3, 1.7, 1.7, 0.6, 2.6);   // dust plume
          this.effects.puff(this.tmpP, 0x3a332c, 1.7, 2.0, 1.1, 0.55, 2.2);  // black smoke
          this.tmpD.set(rand(-0.3, 0.3), 1, rand(-0.3, 0.3));
          this.effects.shardBurst(this.tmpP, this.tmpD, 12);
          this.effects.startFire(this.tmpP, 1.0);                            // scorch
          this.onMortarImpact?.(m.owner, sh.ix, sh.iy, sh.iz);
        }
      }
      if (el > MORTAR_LIFE_S + 1.2) {
        this.scene.remove(m.group);
        for (const sh of m.shells) this.scene.remove(sh.mesh);
        this.mortars.splice(i, 1);
      }
    }
  }

  /* ------------------------------------------------- Counter-Radar Drone FX */

  addDrone(id: number, owner: number, cx: number, cy: number, cz: number, at: number) {
    if (this.drones.has(id)) return;
    const d = createRadarDrone();
    d.group.position.set(cx, cy, cz);
    this.scene.add(d.group);
    this.drones.set(id, { id, owner, group: d.group, spin: d.spin, cx, cy, cz, at });
  }

  removeDrone(id: number) {
    const d = this.drones.get(id);
    if (!d) return;
    this.scene.remove(d.group);
    this.drones.delete(id);
  }

  private updateDrones(dt: number, mt: number) {
    const expired: number[] = [];
    this.drones.forEach((d, id) => {
      if (mt - d.at > DRONE_DUR) {
        expired.push(id);
        return;
      }
      dronePosAt(d.cx, d.cy, d.cz, d.at, mt, this.tmpO);
      d.group.position.set(this.tmpO.x, this.tmpO.y, this.tmpO.z);
      const a = (mt - d.at) * 0.5;
      d.group.rotation.y = Math.atan2(-Math.sin(a), Math.cos(a));
      d.group.rotation.z = 0.16; // banked into the orbit
      d.spin(dt);
    });
    for (const id of expired) this.removeDrone(id);
  }

  /* ------------------------------------------------------- Loadout Drop FX */

  callLoadoutDrop(x: number, y: number, z: number, at: number) {
    if (!this.streakCrate.parent) this.scene.add(this.streakCrate, this.streakChute);
    this.loadoutDropState = { x, y, z, at, landed: false };
    this.streakCrate.visible = false;
    this.streakChute.visible = false;
    this.loadoutSmokeT = 0;
  }

  takeStreakCrate() {
    this.loadoutDropState = null;
    this.streakCrate.visible = this.streakChute.visible = false;
  }

  private updateLoadoutDrop(dt: number, mt: number) {
    const st = this.loadoutDropState;
    if (!st) return;
    const el = mt - st.at;
    if (st.landed && el > LOADOUT_DESCENT_S + 25) {
      this.takeStreakCrate();
      return;
    }
    // crimson smoke pillar from the landed canister (thinner once the crate is down)
    if (el >= 0.4) {
      this.loadoutSmokeT -= dt;
      if (this.loadoutSmokeT <= 0) {
        this.loadoutSmokeT = st.landed ? 0.16 : 0.07;
        this.tmpP.set(st.x + rand(-0.3, 0.3), st.y + 0.5, st.z + rand(-0.3, 0.3));
        this.effects.puff(this.tmpP, 0xd81f14, st.landed ? 0.7 : 0.95, 2.2, 3.6, 0.72, 3.0);
      }
    }
    const fallStart = 1.1;
    const fallDur = LOADOUT_DESCENT_S - fallStart; // touchdown exactly at at+3.5
    if (el >= fallStart && !st.landed) {
      const u = Math.min(1, (el - fallStart) / fallDur);
      const cy = st.y + 110 * Math.pow(1 - u, 1.25);
      this.streakCrate.visible = true;
      this.streakCrate.position.set(st.x, cy, st.z);
      this.streakCrate.rotation.y += dt * 0.5;
      this.streakChute.visible = true;
      this.streakChute.position.set(st.x, cy + 3.6, st.z);
      this.streakChute.rotation.z = Math.sin(this.time * 1.6) * 0.06;
      if (u >= 1) {
        st.landed = true;
        this.streakChute.visible = false;
        this.streakCrate.position.set(st.x, st.y, st.z);
        for (let k = 0; k < 10; k++) {
          const a = (k / 10) * Math.PI * 2;
          this.tmpP.set(st.x + Math.cos(a) * 1.6, st.y + 0.4, st.z + Math.sin(a) * 1.6);
          this.effects.puff(this.tmpP, 0x9c8a68, 1.6, 1.3, 0.9, 0.55, 2.4);
        }
        this.tmpP.set(st.x, st.y + 0.5, st.z);
        this.effects.burst(this.tmpP, 0x9c8a68, 22, 5, 0.15);
        this.tmpD.set(0, 1, 0);
        this.effects.shardBurst(this.tmpP, this.tmpD, 10);
      }
    }
  }

  /* ------------------------------------------------------- designator aids */

  private buildDesignators() {
    if (this.desigJetRing) return;
    const segGeo = new THREE.PlaneGeometry(7.5, 8.6);
    segGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < 6; i++) {
      const m = new THREE.Mesh(segGeo, this.desigJetMat);
      m.renderOrder = 4;
      m.visible = false;
      this.desigJetSegs.push(m);
      this.scene.add(m);
    }
    const ringGeo = new THREE.TorusGeometry(2.3, 0.14, 8, 40);
    ringGeo.rotateX(Math.PI / 2);
    this.desigJetRing = new THREE.Mesh(ringGeo, this.desigJetMat);
    this.desigJetRing.renderOrder = 4;
    this.desigJetRing.visible = false;
    this.scene.add(this.desigJetRing);
    const mRingGeo = new THREE.TorusGeometry(MORTAR_RADIUS, 0.22, 8, 64);
    mRingGeo.rotateX(Math.PI / 2);
    this.desigMortarRing = new THREE.Mesh(mRingGeo, this.desigJetMat);
    this.desigMortarRing.renderOrder = 4;
    this.desigMortarRing.visible = false;
    this.scene.add(this.desigMortarRing);
    const discGeo = new THREE.CircleGeometry(MORTAR_RADIUS, 48);
    discGeo.rotateX(-Math.PI / 2);
    this.desigMortarDisc = new THREE.Mesh(discGeo, this.desigJetMat);
    this.desigMortarDisc.renderOrder = 3;
    this.desigMortarDisc.visible = false;
    this.scene.add(this.desigMortarDisc);
  }

  /** Live jet-strike corridor preview on the aimed surface (binoculars). */
  showJetDesignator(x: number, y: number, z: number, yaw: number) {
    this.buildDesignators();
    if (this.desigMortarRing) this.desigMortarRing.visible = false;
    if (this.desigMortarDisc) this.desigMortarDisc.visible = false;
    const key = `j${x.toFixed(1)},${z.toFixed(1)},${yaw.toFixed(2)}`;
    if (key !== this.desigKey) {
      this.desigKey = key;
      const fx = Math.sin(yaw), fz = Math.cos(yaw);
      for (let i = 0; i < this.desigJetSegs.length; i++) {
        const off = -STRIKE_HALF + 4 + i * 7;
        const px = x + fx * off, pz = z + fz * off;
        const m = this.desigJetSegs[i];
        m.position.set(px, this.surfaceY(px, pz, y) + 0.4, pz);
        m.rotation.y = yaw;
      }
      if (this.desigJetRing) this.desigJetRing.position.set(x, this.surfaceY(x, z, y) + 0.45, z);
    }
    this.desigJetMat.opacity = 0.3 + 0.16 * Math.abs(Math.sin(this.time * 8));
    for (const m of this.desigJetSegs) m.visible = true;
    if (this.desigJetRing) this.desigJetRing.visible = true;
  }

  /** Live 16 m danger-zone preview (mortar binoculars). */
  showMortarDesignator(x: number, y: number, z: number) {
    this.buildDesignators();
    for (const m of this.desigJetSegs) m.visible = false;
    if (this.desigJetRing) this.desigJetRing.visible = false;
    const key = `m${x.toFixed(1)},${z.toFixed(1)}`;
    if (key !== this.desigKey) {
      this.desigKey = key;
      const sy = this.surfaceY(x, z, y) + 0.45;
      if (this.desigMortarRing) this.desigMortarRing.position.set(x, sy, z);
      if (this.desigMortarDisc) this.desigMortarDisc.position.set(x, sy - 0.1, z);
    }
    this.desigJetMat.opacity = 0.3 + 0.16 * Math.abs(Math.sin(this.time * 8));
    if (this.desigMortarRing) this.desigMortarRing.visible = true;
    if (this.desigMortarDisc) this.desigMortarDisc.visible = true;
  }

  clearDesignators() {
    this.desigKey = "";
    for (const m of this.desigJetSegs) m.visible = false;
    if (this.desigJetRing) this.desigJetRing.visible = false;
    if (this.desigMortarRing) this.desigMortarRing.visible = false;
    if (this.desigMortarDisc) this.desigMortarDisc.visible = false;
  }

  /** ADS marker hygiene: crate beacons/icons + buy-station beacons off while aiming. */
  setMarkersVisible(v: boolean) {
    for (const c of this.crates) {
      const on = v && !c.open;
      c.beacon.visible = on;
      c.icon.visible = on;
    }
    for (const b of this.stationBeacons) b.visible = v;
  }

  /** Live streak icons for the minimap / big map: 0 = jet, 1 = mortar, 2 = loadout crate. */
  streakMapIcons(mt: number): { kind: number; x: number; z: number; yaw: number }[] {
    const out: { kind: number; x: number; z: number; yaw: number }[] = [];
    for (const s of this.strikes) {
      const el = mt - s.at;
      if (el < JET_WARN_S) {
        out.push({ kind: 0, x: s.x, z: s.z, yaw: s.yaw });
        continue;
      }
      for (const jet of s.jets) {
        const lt = el - JET_WARN_S - jet.delay;
        if (lt < 0 || lt > JET_PASS_S) continue;
        const along = -85 + 170 * (lt / JET_PASS_S);
        out.push({
          kind: 0,
          x: s.x + Math.sin(s.yaw) * along + Math.cos(s.yaw) * jet.side * 3.4,
          z: s.z + Math.cos(s.yaw) * along - Math.sin(s.yaw) * jet.side * 3.4,
          yaw: s.yaw,
        });
      }
    }
    for (const m of this.mortars) if (mt - m.at < MORTAR_LIFE_S) out.push({ kind: 1, x: m.x, z: m.z, yaw: 0 });
    const ld = this.loadoutDropState;
    if (ld && ld.landed) out.push({ kind: 2, x: ld.x, z: ld.z, yaw: 0 });
    return out;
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
        if (!isSharedGeometry(f.mesh.geometry)) f.mesh.geometry.dispose();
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
    this.updateMortars(dt, mt);
    this.updateDrones(dt, mt);
    this.updateLoadoutDrop(dt, mt);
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
