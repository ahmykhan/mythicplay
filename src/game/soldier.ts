import * as THREE from "three";
import { WEAPON_OPTICS, type MagSlot, type MuzzleSlot, type OpticId, type WeaponId } from "./config";
import { gunSkinGeometry } from "./cosmetics";
import { MUZZLE_Z, PALETTES, ball, box, characterMaterial, cyl, gunMaterial, headgear, headgearStyle, merge, type HeadStyle, type Palette, type SoldierKind } from "./models";
import { getSharedGeometry } from "./geometryCache";
import { GlbSoldierAvatar } from "./soldierGlb";
import { soldierModelEnabled } from "./modelAssets";
import { clamp, damp, lerp } from "./utils";

export interface Pose {
  speed: number;
  /** local movement direction: mx = to the soldier's right, mz = forward */
  mx: number;
  mz: number;
  /** 0 stand, 1 crouch, 2 prone (smoothed) */
  stance: number;
  lean: number;
  pitch: number;
  air: "ground" | "plane" | "fall" | "chute" | "drive" | "zip";
  aiming: boolean;
  /** reload progress 0..1, or -1 */
  reload: number;
  /** sprinting: the weapon is carried lowered */
  sprint: boolean;
  /** tactical slide pose (leaning back, lead leg extended) */
  slide?: boolean;
  /** tactical sprint: aggressive lean, one-handed high-ready rifle */
  tac?: boolean;
  /** inserting an armor plate: free hand pats the chest plate */
  plating?: boolean;
  plateProg?: number;
  /** knocked: low knees-and-hands crawl, weapon down */
  downed?: boolean;
}

const UPPER = 0.3;
const FORE = 0.3;
const THIGH = 0.434;
const SHIN = 0.434;
const DOWN = new THREE.Vector3(0, -1, 0);
const GRIP_Z: Record<WeaponId, number> = {
  rifle: 0.3, smg: 0.22, shotgun: 0.27, sniper: 0.32,
  ak762: 0.3, st77: 0.28, mcx13: 0.3, vx45: 0.22, pp41: 0.24, mp46: 0.2,
  mk14: 0.32, hdr50: 0.34, m870: 0.28, pk249: 0.3, p9x: 0.08,
};

type Geo = THREE.BufferGeometry;
const cached = (key: string, build: () => Geo) => getSharedGeometry(`soldier:${key}`, build);

/** Deterministic leafy shag for ghillie suits: small tufts stuck around the torso. */
function ghillieShag(p: Palette, on: boolean) {
  const parts: ReturnType<typeof box>[] = [];
  if (!on) return parts;
  const frac = (n: number) => n - Math.floor(n);
  for (let i = 0; i < 30; i++) {
    const h1 = frac(Math.sin(i * 12.9898) * 43758.5453);
    const h2 = frac(Math.sin(i * 78.233) * 12543.21);
    const y = 0.14 + h1 * 0.5;
    const side = i % 4; // 0 front, 1 back, 2 left, 3 right
    const along = (h2 - 0.5) * (side < 2 ? 0.44 : 0.3);
    const t = 0.175 + frac(h1 * 3.7) * 0.05;
    const pos: [number, number, number] = side === 0 ? [along, y, t] : side === 1 ? [along, y, -t] : side === 2 ? [-t, y, along] : [t, y, along];
    parts.push(box(0.055, 0.13 + frac(h2 * 5.1) * 0.1, 0.055, i % 3 ? p.jacket : p.accent, pos, [frac(h1 * 9.3) * 0.9 - 0.45, frac(h2 * 7.7) * 0.9 - 0.45, frac(h1 * 5.3) * 0.9 - 0.45]));
  }
  return parts;
}

function torso(kind: SoldierKind, p: Palette, key: string, ghillie = false) {
  return cached(`torso-${key}`, () => {
    const a = kind === "heavy" ? 1.12 : 1;
    return merge([
      // pelvis + battle belt: dump pouch, hip mag pouches, side holster
      box(0.42 * a, 0.2, 0.27 * a, p.pants, [0, 0.02, 0]),
      box(0.47 * a, 0.09, 0.3 * a, 0x1d1b17, [0, 0.14, 0]),
      box(0.07, 0.06, 0.02, p.accent, [0, 0.14, 0.16 * a]),
      box(0.13, 0.15, 0.09, p.pack, [0.26 * a, 0.05, 0.02]),
      box(0.1, 0.13, 0.07, p.pack, [-0.24 * a, 0.05, 0.09]),
      box(0.08, 0.17, 0.1, p.vest, [-0.26 * a, 0.06, -0.03]),
      // tapered V torso: narrow waist under a broad 0.5m chest/shoulder bar
      box(0.44 * a, 0.22, 0.26 * a, p.jacket, [0, 0.26, 0]),
      box(0.5 * a, 0.3, 0.29 * a, p.jacket, [0, 0.48, 0]),
      cyl(0.14, 0.14, 0.5, p.jacket, [0, 0.56, 0], [0, 0, Math.PI / 2]),
      // built-in JPC plate carrier: plates, cummerbund, 3 front mag pouches
      box(0.36 * a, 0.36, 0.07, p.vest, [0, 0.38, 0.175 * a]),
      box(0.36 * a, 0.36, 0.06, p.vest, [0, 0.38, -0.175 * a]),
      box(0.07, 0.3, 0.33 * a, p.vest, [0.19 * a, 0.4, 0]),
      box(0.07, 0.3, 0.33 * a, p.vest, [-0.19 * a, 0.4, 0]),
      ...[-0.12, 0, 0.12].map((x) => box(0.1, 0.14, 0.075, p.pack, [x * a, 0.24, 0.225 * a])),
      box(0.3, 0.07, 0.03, p.pack, [0, 0.54, 0.2 * a]),
      // deltoid pads + shoulder straps
      ball(0.098, p.jacket, [0.27 * a, 0.56, 0]),
      ball(0.098, p.jacket, [-0.27 * a, 0.56, 0]),
      box(0.1, 0.05, 0.34 * a, p.vest, [0.17 * a, 0.645, 0]),
      box(0.1, 0.05, 0.34 * a, p.vest, [-0.17 * a, 0.645, 0]),
      // radio pack + whip antenna behind the left shoulder (+x), neck gaiter
      box(0.1, 0.13, 0.06, 0x1d1b17, [0.2 * a, 0.5, -0.2 * a]),
      cyl(0.006, 0.009, 0.36, 0x1d1b17, [0.23 * a, 0.76, -0.21 * a], [0.12, 0, -0.1]),
      cyl(0.088, 0.102, 0.1, p.vest, [0, 0.66, 0]),
      // low-profile assault pack + bedroll
      box(0.4 * a, 0.42, 0.2 * a, p.pack, [0, 0.37, -0.26 * a]),
      box(0.3, 0.18, 0.09, p.pack, [0, 0.26, -0.39 * a]),
      box(0.06, 0.46, 0.02, 0x222018, [0.12 * a, 0.37, -0.37 * a]),
      box(0.06, 0.46, 0.02, 0x222018, [-0.12 * a, 0.37, -0.37 * a]),
      cyl(0.08, 0.08, 0.42, p.vest, [0, 0.63, -0.26 * a], [0, 0, Math.PI / 2]),
      ...ghillieShag(p, ghillie),
    ]);
  });
}

/** neck, face and headgear; origin at the base of the neck */
function head(kind: SoldierKind, p: Palette, key: string, style?: HeadStyle, ghillie = false) {
  return cached(`head-${key}`, () => {
    const g = merge([
      cyl(0.07, 0.08, 0.1, p.skin, [0, 0.62, 0]),
      ball(0.142, p.skin, [0, 0.79, 0]),
      box(0.17, 0.032, 0.02, 0x2a211c, [0, 0.805, 0.137]),
      ...(style ? headgearStyle(style, p, ghillie) : headgear(kind, p)),
    ]);
    g.translate(0, -0.58, 0);
    return g;
  });
}

// limb segments hang down -Y from their joint
const upperArm = (p: Palette, key: string) =>
  cached(`ua-${key}`, () => merge([
    ball(0.088, p.jacket, [0, 0, 0]),
    cyl(0.072, 0.066, UPPER, p.jacket, [0, -UPPER / 2, 0]),
    cyl(0.069, 0.069, 0.07, p.vest, [0, -0.05, 0]),
  ]));
const foreArm = (p: Palette, key: string) =>
  cached(`fa-${key}`, () =>
    merge([
      ball(0.066, p.jacket, [0, 0, 0]),
      cyl(0.062, 0.056, FORE - 0.09, p.jacket, [0, -(FORE - 0.09) / 2, 0]),
      box(0.09, 0.1, 0.05, p.vest, [0, -0.05, -0.045]),
      cyl(0.054, 0.05, 0.1, p.skin, [0, -FORE + 0.075, 0]),
      box(0.105, 0.12, 0.105, p.glove, [0, -FORE + 0.01, 0]),
    ]),
  );
const thigh = (p: Palette, key: string) =>
  cached(`th-${key}`, () =>
    merge([
      box(0.2, THIGH + 0.04, 0.22, p.pants, [0, -THIGH / 2, 0]),
      box(0.045, 0.15, 0.12, p.vest, [0.118, -0.15, 0]),
      box(0.045, 0.15, 0.12, p.vest, [-0.118, -0.15, 0]),
    ]),
  );
const shin = (p: Palette, key: string) =>
  cached(`sh-${key}`, () =>
    merge([
      ball(0.09, p.pants, [0, 0, 0]),
      box(0.165, SHIN - 0.04, 0.185, p.pants, [0, -(SHIN - 0.04) / 2, 0]),
      box(0.15, 0.17, 0.05, p.vest, [0, -0.06, 0.105]),
      box(0.175, 0.13, 0.29, p.boots, [0, -SHIN + 0.03, 0.055]),
      box(0.18, 0.045, 0.3, 0x1d1b17, [0, -SHIN - 0.015, 0.055]),
    ]),
  );

/** A full appearance: palette plus optional headwear style and ghillie shag. */
export interface SoldierLook {
  palette: Palette;
  /** cache namespace distinguishing this look from other palettes */
  key: string;
  head?: HeadStyle;
  ghillie?: boolean;
}

/** Geometry cache keys for a look; the kind's own palette reuses the default entries. */
function outfitKeys(kind: SoldierKind, palette: Palette, key: string, head?: HeadStyle, ghillie?: boolean) {
  const isDefault = palette === PALETTES[kind];
  return {
    torso: `${isDefault && !ghillie ? kind : key}${ghillie ? "-gh" : ""}`,
    head: `${isDefault && !head && !ghillie ? kind : key}${head ? `-${head}` : ""}${ghillie ? "-gh" : ""}`,
    limb: isDefault ? kind : key,
  };
}

const vA = new THREE.Vector3();
const vB = new THREE.Vector3();
const vC = new THREE.Vector3();
const vD = new THREE.Vector3();

/** Two-bone inverse kinematics: places a limb from `root` to `target`, bending toward `pole`. */
function solve(root: THREE.Vector3, target: THREE.Vector3, a: number, b: number, pole: THREE.Vector3, upper: THREE.Object3D, lower: THREE.Object3D) {
  const dir = vA.copy(target).sub(root);
  const d = clamp(dir.length(), Math.abs(a - b) + 0.01, a + b - 0.001);
  dir.normalize();
  const cos = clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1);
  const bend = vB.copy(pole).addScaledVector(dir, -pole.dot(dir)).normalize();
  const joint = vC.copy(root).addScaledVector(dir, a * cos).addScaledVector(bend, a * Math.sqrt(1 - cos * cos));
  upper.position.copy(root);
  upper.quaternion.setFromUnitVectors(DOWN, vD.copy(joint).sub(root).normalize());
  lower.position.copy(joint);
  lower.quaternion.setFromUnitVectors(DOWN, vD.copy(root).addScaledVector(dir, d).sub(joint).normalize());
}

export class Soldier {
  readonly root = new THREE.Group();
  /** the held-weapon mesh (FLIR pass shades it cooler than the body) */
  get gunMesh(): THREE.Mesh { return this.gun; }
  readonly muzzle = new THREE.Object3D();
  private readonly spine = new THREE.Group();
  private readonly neck = new THREE.Group();
  private readonly gunHolder = new THREE.Group();
  private readonly gun: THREE.Mesh;
  private readonly torsoMesh: THREE.Mesh;
  private readonly headMesh: THREE.Mesh;
  private readonly meshes: THREE.Mesh[] = [];
  private readonly limbs: THREE.Mesh[] = [];
  private readonly kind: SoldierKind;
  private weapon: WeaponId = "rifle";
  private gunSkinId = "standard";
  private optic: OpticId = "micro";
  private muzzleSlot: MuzzleSlot = "standard";
  private magSlot: MagSlot = "standard";
  private phase = Math.random() * 6;
  private amp = 0;
  private kick = 0;
  private run = 0;
  private shadows = true;
  private sprintK = 0;
  private slideK = 0;
  private tacK = 0;
  private plateK = 0;
  private flinchT = 0;
  private flinchFwd = 0;
  private flinchSide = 0;
  private flinchAmp = 1;
  private fadeSaved: { mesh: THREE.Mesh; orig: THREE.Material }[] | null = null;
  private readonly bodyPlate!: THREE.Mesh;
  private glbAvatar: GlbSoldierAvatar | null = null;
  private glbReady = false;
  private glbStarted = false;

  private readonly shoulder = new THREE.Vector3();
  private readonly hip = new THREE.Vector3();
  private readonly hand = new THREE.Vector3();
  private readonly foot = new THREE.Vector3();
  private readonly pole = new THREE.Vector3();

  constructor(kind: SoldierKind, weapon: WeaponId, look?: SoldierLook) {
    const add = (parent: THREE.Object3D, geo: Geo, mat: THREE.Material = characterMaterial) => {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      parent.add(mesh);
      this.meshes.push(mesh);
      return mesh;
    };
    this.kind = kind;
    const pal = look?.palette ?? PALETTES[kind];
    const keys = outfitKeys(kind, pal, look?.key ?? kind, look?.head, look?.ghillie);
    this.torsoMesh = add(this.spine, torso(kind, pal, keys.torso, look?.ghillie));
    this.headMesh = add(this.neck, head(kind, pal, keys.head, look?.head, look?.ghillie));
    this.neck.position.y = 0.58;
    this.gun = add(this.gunHolder, gunSkinGeometry(weapon, this.gunSkinId), gunMaterial);
    // visible SAPI plate the left hand shoves into the vest while plating (third person)
    const pGeo = getSharedGeometry("soldier:body-plate", () => {
      const shape = new THREE.Shape();
      shape.moveTo(-0.115, -0.145); shape.lineTo(0.115, -0.145);
      shape.lineTo(0.115, 0.113); shape.lineTo(0.083, 0.145);
      shape.lineTo(-0.083, 0.145); shape.lineTo(-0.115, 0.113);
      shape.closePath();
      const geometry = new THREE.ExtrudeGeometry(shape, { depth: 0.014, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 2 });
      geometry.center();
      return geometry;
    });
    const pStripe = new THREE.Mesh(getSharedGeometry("soldier:body-plate-stripe", () => new THREE.BoxGeometry(0.19, 0.02, 0.02)), new THREE.MeshStandardMaterial({ color: 0x2ea8ff, emissive: 0x0a3860, roughness: 0.35 }));
    pStripe.position.set(0, 0.02, 0.003);
    this.bodyPlate = new THREE.Mesh(pGeo, new THREE.MeshStandardMaterial({ color: 0x1e242c, roughness: 0.55, metalness: 0.25 }));
    this.bodyPlate.add(pStripe);
    this.bodyPlate.visible = false;
    this.spine.add(this.bodyPlate);
    this.spine.add(this.neck, this.gunHolder);
    // order: left arm, right arm, left leg, right leg (upper then lower)
    for (let i = 0; i < 2; i++) this.limbs.push(add(this.spine, upperArm(pal, keys.limb)), add(this.spine, foreArm(pal, keys.limb)));
    for (let i = 0; i < 2; i++) this.limbs.push(add(this.root, thigh(pal, keys.limb)), add(this.root, shin(pal, keys.limb)));
    this.root.add(this.spine);
    this.root.rotation.order = "YXZ";
    if (kind === "heavy") this.root.scale.setScalar(1.1);
    this.setWeapon(weapon);
    this.animate(0, { speed: 0, mx: 0, mz: 1, stance: 0, lean: 0, pitch: 0, air: "ground", aiming: false, reload: -1, sprint: false });
  }

  setWeapon(id: WeaponId) {
    this.weapon = id;
    this.optic = WEAPON_OPTICS[id];
    this.refreshGun();
    this.placeMuzzle();
  }

  /** Gunsmith muzzle/mag fittings (visible on the third-person gun). */
  setAttachments(muzzle: MuzzleSlot, mag: MagSlot) {
    if (this.muzzleSlot === muzzle && this.magSlot === mag) return;
    this.muzzleSlot = muzzle;
    this.magSlot = mag;
    this.refreshGun();
    this.placeMuzzle();
  }

  private placeMuzzle() {
    const ext = this.muzzleSlot === "suppressor" ? 0.2 : this.muzzleSlot === "compensator" ? 0.05 : 0;
    this.muzzle.position.set(0, 0.015, MUZZLE_Z[this.weapon] + ext);
  }

  /** Fitted optic housing on the third-person gun. */
  setOptic(optic: OpticId) {
    this.optic = optic;
    this.refreshGun();
  }

  private refreshGun() {
    this.gun.geometry = gunSkinGeometry(this.weapon, this.gunSkinId, this.optic, false, false, this.muzzleSlot, this.magSlot);
  }

  /** Swap this soldier's outfit (palette, headwear, ghillie shag); cached per outfit, so switching back is free. */
  setOutfit(palette: Palette, key: string, headStyle?: HeadStyle, ghillie?: boolean) {
    const keys = outfitKeys(this.kind, palette, key, headStyle, ghillie);
    this.torsoMesh.geometry = torso(this.kind, palette, keys.torso, ghillie);
    this.headMesh.geometry = head(this.kind, palette, keys.head, headStyle, ghillie);
    // limbs order: upperArmL, foreArmL, upperArmR, foreArmR, thighL, shinL, thighR, shinR
    this.limbs[0].geometry = upperArm(palette, keys.limb);
    this.limbs[1].geometry = foreArm(palette, keys.limb);
    this.limbs[2].geometry = upperArm(palette, keys.limb);
    this.limbs[3].geometry = foreArm(palette, keys.limb);
    this.limbs[4].geometry = thigh(palette, keys.limb);
    this.limbs[5].geometry = shin(palette, keys.limb);
    this.limbs[6].geometry = thigh(palette, keys.limb);
    this.limbs[7].geometry = shin(palette, keys.limb);
  }

  /** Apply a gun skin; future weapon switches keep it. */
  applyGunSkin(skinId: string) {
    this.gunSkinId = skinId;
    this.refreshGun();
  }

  setShadows(on: boolean) {
    if (on === this.shadows) return;
    this.shadows = on;
    for (const m of this.meshes) m.castShadow = on;
    this.glbAvatar?.setShadows(on);
  }

  /** Show the GLB soldier (posed by soldierGlb.ts from this rig) when the
   *  model swap is on; the procedural meshes stay hidden underneath as the
   *  pose source + toggle-off fallback. The gun and body plate stay visible. */
  private syncGlbAvatar() {
    if (!this.glbAvatar) {
      this.glbAvatar = new GlbSoldierAvatar({
        root: this.root,
        spine: this.spine,
        neck: this.neck,
        armUpper: [this.limbs[0], this.limbs[2]],
        armLower: [this.limbs[1], this.limbs[3]],
        legUpper: [this.limbs[4], this.limbs[6]],
        legLower: [this.limbs[5], this.limbs[7]],
        upperLen: UPPER,
        foreLen: FORE,
        thighLen: THIGH,
        shinLen: SHIN,
      });
    }
    const on = soldierModelEnabled();
    if (on && !this.glbStarted) {
      this.glbStarted = true;
      void this.glbAvatar.attach().then((ok) => {
        if (!ok) return;
        this.glbReady = true;
        this.glbAvatar?.setShadows(this.shadows);
        // thermal.ts caches the root's mesh list; the stamp forces a rebuild
        // that includes the GLB mesh
        this.root.userData.glbStamp = ((this.root.userData.glbStamp as number) ?? 0) + 1;
      });
    }
    const show = on && this.glbReady;
    this.torsoMesh.visible = !show;
    this.headMesh.visible = !show;
    for (const m of this.limbs) m.visible = !show;
    this.glbAvatar.setVisible(show);
    if (show) this.glbAvatar.applyPose();
  }

  recoil() {
    this.kick = 1;
  }

  /** Bullet-impact flinch: a 0.12s directional upper-torso/head impulse along the shot vector (amplified on headshots/armor breaks). */
  flinch(pushX: number, pushZ: number, yaw: number, amp = 1) {
    this.flinchFwd = clamp(pushX * Math.sin(yaw) + pushZ * Math.cos(yaw), -1, 1);
    this.flinchSide = clamp(pushX * -Math.cos(yaw) + pushZ * Math.sin(yaw), -1, 1);
    this.flinchAmp = clamp(amp, 0.4, 2);
    this.flinchT = 0.12;
  }

  /** Weighted directional collapse, t = 0 standing .. 1 flat on the ground. Falls along the killing blow's push vector. */
  die(t: number, stance: number, pushX = 0, pushZ = -1, yaw = 0) {
    const e = t * t;
    const fwd = pushX * Math.sin(yaw) + pushZ * Math.cos(yaw);
    const side = clamp(pushX * -Math.cos(yaw) + pushZ * Math.sin(yaw), -1, 1);
    const k = stance > 1.5 ? 0.3 : 1;
    this.root.rotation.x = -e * (Math.PI / 2) * k * clamp(-fwd, -1, 1) + e * 1.15 * k * Math.max(0, fwd);
    this.root.rotation.z = e * 1.25 * k * side;
  }

  /** Corpse fade: clones this soldier's materials once, then drives opacity (restored by setFade(1) on respawn). */
  setFade(k: number) {
    if (k >= 1) {
      if (!this.fadeSaved) return;
      for (const s of this.fadeSaved) {
        const cur = s.mesh.material as THREE.Material;
        s.mesh.material = s.orig;
        cur.dispose();
      }
      this.fadeSaved = null;
      return;
    }
    if (!this.fadeSaved) {
      this.fadeSaved = [];
      this.root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const mat = m.material as THREE.Material;
        this.fadeSaved!.push({ mesh: m, orig: mat });
        const clone = mat.clone();
        clone.transparent = true;
        clone.depthWrite = false;
        m.material = clone;
      });
    }
    if (k <= 0) return;
    for (const s of this.fadeSaved) (s.mesh.material as THREE.Material).opacity = k;
  }

  animate(dt: number, o: Pose) {
    this.root.rotation.x = this.root.rotation.z = 0;
    const ground = o.air === "ground";
    const fall = o.air === "fall";
    const chute = o.air === "chute";
    const zip = o.air === "zip";
    const drive = o.air === "drive";
    const prone = ground ? clamp(o.stance - 1, 0, 1) : 0;
    const crouch = ground ? clamp(o.stance, 0, 1) - prone : 0;
    const crawl = o.downed ? 1 : 0;
    this.amp = damp(this.amp, ground ? clamp(o.speed / 4.6, 0, 1.2) : 0, 10, dt);
    this.run = damp(this.run, ground && o.speed > 5.8 && !o.aiming ? 1 : 0, 9, dt);
    this.phase += dt * (prone > 0.5 ? o.speed * 5 : o.speed > 0.2 ? 3 + o.speed * 1.35 : 1.4);
    this.kick = damp(this.kick, 0, 18, dt);
    this.flinchT = Math.max(0, this.flinchT - dt);
    const fk = this.flinchT > 0 ? Math.sin((1 - this.flinchT / 0.12) * Math.PI) : 0;
    this.sprintK = damp(this.sprintK, o.sprint && ground && !o.aiming ? 1 : 0, 10, dt);
    this.slideK = damp(this.slideK, o.slide && ground ? 1 : 0, 14, dt);
    this.tacK = damp(this.tacK, o.tac && ground && !o.aiming ? 1 : 0, 10, dt);
    this.plateK = damp(this.plateK, o.plating && ground ? 1 : 0, 12, dt);
    // the plate: drops from the chest pouch, rises, then shoves into the vest front
    const bp = this.bodyPlate;
    bp.visible = o.plating === true && ground;
    if (bp.visible) {
      const prog = o.plateProg ?? -1;
      const pull = prog < 0 ? 0 : prog < 0.14 ? prog / 0.14 : prog < 0.44 ? (prog - 0.14) / 0.3 : prog < 0.72 ? 1 : 0;
      bp.position.set(lerp(-0.16, 0, pull), lerp(0.1, 0.42, pull), lerp(0.3, 0.2, pull));
      bp.rotation.set(-0.3 + pull * 0.25, pull * 0.2, 0);
      bp.scale.setScalar(1.35);
    }
    const stride = Math.min(0.36, o.speed * 0.08) * (1 - crouch * 0.25);
    const bob = Math.abs(Math.cos(this.phase)) * 0.06 * this.amp + Math.sin(this.phase * 0.5) * 0.006;

    // hips + spine
    let hipY = lerp(0.83 - this.amp * 0.07, 0.55, crouch) + bob;
    hipY = lerp(hipY, 0.2, prone);
    hipY = lerp(hipY, 0.38, crawl); // downed: knees under, hips half-raised
    if (ground) hipY = lerp(hipY, 0.55, this.slideK);
    if (drive) hipY = 0.92;
    if (fall || chute) hipY = 0.84;
    if (zip) hipY = 0.8;
    let spineX = -o.pitch * 0.55 + crouch * 0.28 + this.run * 0.22 + (o.mz > 0.5 ? this.amp * 0.06 : 0);
    spineX = lerp(spineX, -0.52, this.slideK) + this.tacK * 0.18; // slide leans back, tac-sprint drives forward
    spineX = lerp(spineX, Math.PI / 2 - 0.04, prone);
    spineX = lerp(spineX, 0.95, crawl); // torso half-raised, weight on the arms
    if (fall) spineX = 1.35;
    if (chute) spineX = 0.05;
    if (zip) spineX = 0.22;
    if (drive) spineX = -0.08;
    this.spine.position.set(0, hipY, -crouch * 0.08);
    this.spine.rotation.set(spineX, Math.sin(this.phase) * 0.09 * this.amp * (1 - prone), o.lean * 0.34 * (1 - prone) - o.mx * 0.09 * this.amp * (1 - prone) + this.slideK * 0.28 + Math.sin(this.phase * 2.2) * 0.01 * (1 - this.amp) * (1 - prone));
    this.neck.rotation.x = lerp(-o.pitch * 0.35 - crouch * 0.2, -1.35, prone) - (fall ? 1.1 : 0) + this.plateK * 0.3;
    this.neck.rotation.x = lerp(this.neck.rotation.x, -0.55, crawl); // head up, scanning for cover
    this.neck.rotation.z = -o.lean * 0.12;
    // bullet-impact flinch rides the torso/head away from the shot vector
    if (fk > 0) {
      this.spine.rotation.x += this.flinchFwd * 0.34 * fk * this.flinchAmp;
      this.spine.rotation.z += this.flinchSide * 0.3 * fk * this.flinchAmp;
      this.neck.rotation.x += this.flinchFwd * 0.26 * fk * this.flinchAmp;
      this.neck.rotation.z += this.flinchSide * 0.22 * fk * this.flinchAmp;
    }

    // weapon
    const armed = (ground || fall || chute || (drive && o.aiming)) && !o.downed; // leaned-out passengers hold their gun up; knocked = weapon down
    this.gunHolder.visible = armed;
    const aim = o.aiming ? 1 : 0;
    const dip = o.reload >= 0 ? Math.sin(Math.min(1, o.reload) * Math.PI) : 0;
    const g = this.gunHolder;
    g.position.set(lerp(-0.12, -0.09, aim), lerp(0.4, 0.57, aim), 0.3 - this.kick * 0.06);
    g.position.x = lerp(g.position.x, -0.02, this.run);
    g.position.y = lerp(g.position.y, 0.34, this.run);
    g.position.y = lerp(g.position.y, 0.8, prone);
    g.position.z = lerp(g.position.z, -0.1, prone);
    // sprinting carries the weapon lowered
    g.position.y -= this.sprintK * 0.14;
    g.rotation.set(
      -o.pitch - spineX - this.kick * 0.07 + this.run * 0.35 + this.sprintK * 0.7 + this.tacK * 0.5,
      this.run * 0.75 + this.sprintK * 0.35,
      dip * 0.55,
    );
    // tac-sprint: centered one-handed high-ready; slide: canted low; plating: dipped out of the way
    g.rotation.y = lerp(g.rotation.y, 0.12, this.tacK);
    g.position.x = lerp(g.position.x, -0.03, this.tacK);
    g.position.y -= this.slideK * 0.12 + this.plateK * 0.08;
    g.rotation.z += this.slideK * 0.55 + this.plateK * 0.3;
    // idle breathing through the weapon arm
    g.position.y += Math.sin(this.phase * 2.2) * 0.008 * (1 - this.amp) * (1 - this.slideK);

    // skydive + parachute: gun held up in the right hand
    if (fall || chute) {
      g.position.set(-0.55, chute ? 0.72 : 0.6, 0.2);
      g.rotation.set(-spineX - 0.7, -0.6, 0);
    }

    // arms
    const gripZ = GRIP_Z[this.weapon];
    for (let side = 0; side < 2; side++) {
      const s = side === 0 ? 1 : -1; // +X is the soldier's left
      this.shoulder.set(0.3 * s, 0.57, 0);
      this.pole.set(s, -0.7, -0.4);
      if (prone > 0.5) this.pole.set(s, -0.2, 1);
      if (crawl > 0) {
        // downed crawl: one hand planted bracing, the other dragging forward
        if (s > 0) this.hand.set(0.3, 0.04, 0.52 + Math.sin(this.phase * 2) * 0.16 * this.amp);
        else this.hand.set(-0.36, 0.05, 0.08 + Math.sin(this.phase * 2 + Math.PI) * 0.05 * this.amp);
        this.pole.set(s, -0.5, -0.4);
      } else if (armed && !(s > 0 && (fall || chute))) { // left hand stays free in the air
        if (s < 0) this.hand.set(0, -0.08, -0.1);
        else this.hand.set(0.02, -0.04, gripZ);
        this.hand.applyEuler(g.rotation).add(g.position);
        if (s > 0 && dip > 0) this.hand.lerp(vA.set(0.12, 0.08, 0.2), dip);
        // support hand leaves the gun: free swing on tac-sprint, braced back on a slide, patting a fresh plate
        if (s < 0 && this.tacK > 0.01) this.hand.lerp(vA.set(-0.34, 0.16 + Math.sin(this.phase) * 0.18 * this.amp, 0.08), this.tacK);
        if (s < 0 && this.slideK > 0.01) this.hand.lerp(vA.set(-0.48, -0.08, 0.3), this.slideK);
        if (s < 0 && this.plateK > 0.01) this.hand.lerp(vA.set(-0.1, 0.3 + Math.sin(this.phase * 3) * 0.025, 0.3), this.plateK);
      } else if (fall) {
        this.hand.set(0.68 * s, 0.75 + Math.sin(this.phase * 9 + s) * 0.02, 0.05);
        this.pole.set(0, -1, -0.3);
      } else if (chute) {
        this.hand.set(0.3 * s, 1.08, 0.08);
        this.pole.set(s, 0, -0.2);
      } else if (zip) {
        // both gloves up on the pulley handle, elbows bent, legs trailing
        this.hand.set(0.13 * s, 1.3, 0.04);
        this.pole.set(s, 0.35, -0.25);
      } else {
        this.hand.set(0.17 * s, 0.34, 0.5);
      }
      solve(this.shoulder, this.hand, UPPER, FORE, this.pole, this.limbs[side * 2], this.limbs[side * 2 + 1]);
    }

    // legs
    for (let side = 0; side < 2; side++) {
      const s = side === 0 ? 1 : -1;
      const ph = this.phase + (side === 0 ? 0 : Math.PI);
      const swing = Math.sin(ph);
      const lift = Math.max(0, Math.cos(ph));
      this.hip.set(0.12 * s, hipY, -crouch * 0.08);
      this.foot.set(
        0.14 * s + crouch * 0.05 * s - o.mx * swing * stride,
        0.06 + lift * (0.14 + this.run * 0.2) * this.amp,
        o.mz * swing * stride + crouch * (s > 0 ? 0.24 : -0.26) + (s > 0 ? 0.05 : -0.03) * (1 - this.amp) * (1 - prone),
      );
      this.pole.set(0.12 * s, 0, 1);
      if (crouch > 0.5 && s < 0) this.pole.set(-0.1, -0.6, 1);
      if (prone > 0) {
        vA.set(0.26 * s, 0.11, -1.05 + swing * 0.16 * this.amp);
        this.foot.lerp(vA, prone);
        this.pole.lerp(vB.set(s, 0.1, 0), prone);
      }
      if (crawl > 0) {
        // knees tucked under the hips, shins dragging — a crawl, not a plank
        vA.set(0.22 * s, 0.07, -0.62 + swing * 0.1 * this.amp);
        this.foot.lerp(vA, crawl);
        this.pole.lerp(vB.set(0.3 * s, -0.4, 0.8), crawl);
      }
      if (this.slideK > 0.01) {
        // lead leg straight out front, trail leg tucked underneath
        if (s > 0) vA.set(0.18 * s, 0.1, 0.78);
        else vA.set(0.24 * s, 0.34, -0.12);
        this.foot.lerp(vA, this.slideK);
        if (s < 0) this.pole.lerp(vB.set(-0.35, -0.15, 0.55), this.slideK);
      }
      if (fall) {
        this.foot.set(0.32 * s, 0.95 + swing * 0.02, -0.82);
        this.pole.set(0.2 * s, -1, 0);
      } else if (zip) {
        this.foot.set(0.17 * s, 0.34, -0.22 + swing * 0.015);
        this.pole.set(0.18 * s, -0.3, 1);
      } else if (chute) {
        this.foot.set(0.15 * s, 0.08 + (s > 0 ? 0.05 : 0), 0.1 + Math.sin(this.phase + s) * 0.05);
      } else if (drive) {
        this.foot.set(0.18 * s, 0.6, 0.72);
        this.pole.set(0.1 * s, 1, 0.3);
      }
      solve(this.hip, this.foot, THIGH, SHIN, this.pole, this.limbs[4 + side * 2], this.limbs[5 + side * 2]);
    }

    this.syncGlbAvatar();
  }
}
