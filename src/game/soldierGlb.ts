import * as THREE from "three";
import { clone as cloneSkeleton } from "three/addons/utils/SkeletonUtils.js";
import { fitModel, loadModelAsset } from "./modelAssets";

/**
 * Grab3D soldier (public/models/soldier.glb, CC0) driven by the game's own
 * procedural pose. The bundled Idle/Walk/Run clips are deliberately unused:
 * soldier.ts already computes every pose (crouch, prone, slide, dive, crawl,
 * plating, reload, aiming...) from game state, so this adapter mirrors those
 * joint positions/orientations onto the GLB skeleton each frame — spine/head
 * by calibrated orientation copy, arms/legs by two-bone IK toward the
 * procedural hand/foot targets. The procedural meshes stay in the graph
 * (hidden) as the pose source and as the toggle-off fallback; the weapon
 * (gunHolder) is untouched, the GLB hands simply reach its grips.
 */

export interface SoldierJoints {
  root: THREE.Group;
  spine: THREE.Group;
  neck: THREE.Group;
  /** [left(+X), right] procedural joint meshes (limbs hang down -Y) */
  armUpper: THREE.Object3D[];
  armLower: THREE.Object3D[];
  legUpper: THREE.Object3D[];
  legLower: THREE.Object3D[];
  upperLen: number;
  foreLen: number;
  thighLen: number;
  shinLen: number;
}

/** Procedural pelvis height standing (spine origin at hipY, soldier.ts). */
const PROC_PELVIS_Y = 0.83;
/** Procedural standing height (head top) the GLB is fitted to. */
const PROC_HEIGHT = 1.76;

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _q1 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _q3 = new THREE.Quaternion();

interface LimbPair {
  upper: THREE.Object3D;
  lower: THREE.Object3D;
  end: THREE.Object3D; // Palm / Foot bone — aim reference for the lower bone
  aLen: number;
  bLen: number;
}

export class GlbSoldierAvatar {
  private readonly joints: SoldierJoints;
  private wrap: THREE.Group | null = null;
  private meshes: THREE.Mesh[] = [];
  private shadows = true;
  private ready = false;

  private readonly bones = new Map<string, THREE.Object3D>();
  private readonly bindLocal = new Map<THREE.Object3D, { pos: THREE.Vector3; quat: THREE.Quaternion }>();
  private readonly bindRootQuat = new Map<THREE.Object3D, THREE.Quaternion>();
  private readonly posedBones: THREE.Object3D[] = [];
  private hips = null as unknown as THREE.Object3D;
  private abdomen = null as unknown as THREE.Object3D;
  private torso = null as unknown as THREE.Object3D;
  private neckBone = null as unknown as THREE.Object3D;
  private headBone = null as unknown as THREE.Object3D;
  private arms: LimbPair[] = [];
  private legs: LimbPair[] = [];
  private readonly hipsOffset = new THREE.Vector3();

  // preallocated per-frame scratch (root-space quantities)
  private readonly rootQInv = new THREE.Quaternion();
  private readonly spineQ = new THREE.Quaternion();
  private readonly neckQ = new THREE.Quaternion();
  private readonly copyQ = new THREE.Quaternion();
  private readonly spinePos = new THREE.Vector3();
  private readonly jointPos = new THREE.Vector3();
  private readonly handT = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly elbowT = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly footT = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly kneeT = [new THREE.Vector3(), new THREE.Vector3()];

  constructor(joints: SoldierJoints) {
    this.joints = joints;
  }

  /** Load (shared template) + clone + bind-capture. Resolves false when the
   *  slot file is missing/unreadable — the procedural soldier then stays. */
  async attach(): Promise<boolean> {
    try {
      const src = await loadModelAsset("soldier");
      if (!src) return false;
      const clone = cloneSkeleton(src);
      const wrap = fitModel(clone, { targetHeight: PROC_HEIGHT });
      this.wrap = wrap;
      this.joints.root.add(wrap);
      wrap.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.castShadow = this.shadows;
          o.receiveShadow = true;
          o.frustumCulled = false; // bind-pose bounds would cull posed limbs
          this.meshes.push(o);
        }
      });
      wrap.visible = false;
      this.captureBind();
      this.ready = true;
      return true;
    } catch {
      return false;
    }
  }

  setVisible(on: boolean) {
    if (this.wrap) this.wrap.visible = on && this.ready;
  }

  setShadows(on: boolean) {
    this.shadows = on;
    for (const m of this.meshes) m.castShadow = on;
  }

  private captureBind() {
    const { root } = this.joints;
    root.updateMatrixWorld(true);
    const rootQInv = root.getWorldQuaternion(new THREE.Quaternion()).invert();
    const bone = (name: string): THREE.Object3D => {
      const b = this.wrap!.getObjectByName(name);
      if (!b) throw new Error(`soldier.glb bone ${name} missing`);
      this.bones.set(name, b);
      return b;
    };
    const rootPos = (o: THREE.Object3D) => root.worldToLocal(o.getWorldPosition(new THREE.Vector3()));
    const rootQuat = (o: THREE.Object3D) => o.getWorldQuaternion(new THREE.Quaternion()).premultiply(rootQInv);

    this.hips = bone("Hips");
    this.abdomen = bone("Abdomen");
    this.torso = bone("Torso");
    this.neckBone = bone("Neck");
    this.headBone = bone("Head");
    // Pair GLB sides to procedural sides (±X in root space) by bind position,
    // so the model's own left/right naming and facing never matter.
    const mkPairs = (names: [string, string, string]): LimbPair[] => {
      const [upName, loName, enName] = names;
      const upL = bone(upName.replace("S", "L"));
      const upR = bone(upName.replace("S", "R"));
      const leftIsL = rootPos(upL).x >= rootPos(upR).x;
      const pairs: LimbPair[] = [];
      for (let side = 0; side < 2; side++) {
        const s = side === 0 === leftIsL ? "L" : "R";
        const up = bone(upName.replace("S", s));
        const lo = bone(loName.replace("S", s));
        const en = bone(enName.replace("S", s));
        pairs.push({
          upper: up,
          lower: lo,
          end: en,
          aLen: rootPos(up).distanceTo(rootPos(lo)),
          bLen: rootPos(lo).distanceTo(rootPos(en)),
        });
      }
      return pairs;
    };
    this.arms = mkPairs(["UpperArmS", "LowerArmS", "PalmS"]);
    this.legs = mkPairs(["UpperLegS", "LowerLegS", "FootS"]);

    const posed = [this.hips, this.abdomen, this.torso, this.neckBone, this.headBone];
    for (const p of [...this.arms, ...this.legs]) posed.push(p.upper, p.lower);
    for (const b of posed) {
      this.bindLocal.set(b, { pos: b.position.clone(), quat: b.quaternion.clone() });
      this.bindRootQuat.set(b, rootQuat(b));
      this.posedBones.push(b);
    }
    // Pelvis anchor: GLB hips joint relative to the procedural pelvis point.
    this.hipsOffset.copy(rootPos(this.hips)).sub(_v1.set(0, PROC_PELVIS_Y, 0));
  }

  // --- root-space helpers (root = soldier root group; invariant to its world transform) ---

  private rootPosOf(o: THREE.Object3D, out: THREE.Vector3): THREE.Vector3 {
    o.getWorldPosition(out);
    return this.joints.root.worldToLocal(out);
  }

  private rootQuatOf(o: THREE.Object3D, out: THREE.Quaternion): THREE.Quaternion {
    o.getWorldQuaternion(out);
    return out.premultiply(this.rootQInv);
  }

  /** Set a bone's local transform from desired root-space pos/quat. */
  private setBone(bone: THREE.Object3D, rootPos: THREE.Vector3 | null, rootQuat: THREE.Quaternion | null) {
    const parent = bone.parent!;
    if (rootPos) {
      _v3.copy(rootPos);
      this.joints.root.localToWorld(_v3);
      parent.worldToLocal(_v3);
      bone.position.copy(_v3);
    }
    if (rootQuat) {
      parent.getWorldQuaternion(_q1).premultiply(this.rootQInv); // parent orientation in root space
      bone.quaternion.copy(_q1.invert()).multiply(rootQuat);
    }
  }

  /** Desired root-space quat for an orientation-copied bone: the procedural
   *  joint's rotation applied over the bone's bind orientation, blended by k
   *  (k distributes one procedural joint across a multi-bone GLB chain). For
   *  large bends (prone/dive ≈ 90°) the distribution fades to 1 everywhere so
   *  the chain lies straight instead of arcing; small bends (crouch) keep the
   *  pelvis level with the bend at the waist. */
  private copyQuat(bone: THREE.Object3D, procRootQuat: THREE.Quaternion, k: number): THREE.Quaternion {
    const bind = this.bindRootQuat.get(bone)!;
    _q2.copy(bind).premultiply(procRootQuat); // full copy
    const angle = 2 * Math.acos(THREE.MathUtils.clamp(Math.abs(procRootQuat.w), 0, 1));
    const t = THREE.MathUtils.smoothstep(angle, 0.6, 1.2);
    const ke = k + (1 - k) * t;
    this.copyQ.copy(bind);
    if (ke < 1) this.copyQ.slerp(_q2, ke);
    else this.copyQ.copy(_q2);
    return this.copyQ;
  }

  /** Rotate `bone` (root space) so its child joint aims at `target`. */
  private aimBone(bone: THREE.Object3D, child: THREE.Object3D, target: THREE.Vector3) {
    const bonePos = this.rootPosOf(bone, _v1);
    const childPos = this.rootPosOf(child, _v2);
    const cur = childPos.sub(bonePos);
    if (cur.lengthSq() < 1e-8) return;
    cur.normalize();
    const want = _v3.copy(target).sub(bonePos);
    if (want.lengthSq() < 1e-8) return;
    want.normalize();
    const aim = new THREE.Quaternion().setFromUnitVectors(cur, want);
    const boneQ = this.rootQuatOf(bone, _q3);
    this.setBone(bone, null, aim.multiply(boneQ));
  }

  /** Elbow/knee root position from two-bone IK (mirrors soldier.ts solve());
   *  `procJoint` is the procedural joint's position (bending-plane pole). */
  private ikJoint(rootP: THREE.Vector3, target: THREE.Vector3, a: number, b: number, procJoint: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    const dir = _v1.copy(target).sub(rootP);
    const d = THREE.MathUtils.clamp(dir.length(), Math.abs(a - b) + 0.01, a + b - 0.001);
    dir.normalize();
    const cos = THREE.MathUtils.clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1);
    const bend = _v2.copy(procJoint).sub(rootP).addScaledVector(dir, -_v2.dot(dir));
    if (bend.lengthSq() < 1e-8) bend.copy(procJoint).sub(rootP);
    bend.normalize();
    return out.copy(rootP).addScaledVector(dir, a * cos).addScaledVector(bend, a * Math.sqrt(Math.max(0, 1 - cos * cos)));
  }

  /** Replay the procedural pose onto the GLB skeleton. Call at the end of
   *  Soldier.animate(), after every procedural transform is set. */
  applyPose() {
    if (!this.ready || !this.wrap) return;
    const J = this.joints;
    J.root.updateMatrixWorld(true);
    this.rootQInv.copy(this.rootQuatOf(J.root, _q3) as THREE.Quaternion).invert();
    // rootQuatOf premultiplied by the stale rootQInv — recompute directly:
    J.root.getWorldQuaternion(this.rootQInv).invert();

    // Procedural joint targets in root space (read before bones move).
    this.rootPosOf(J.spine, this.spinePos);
    this.rootQuatOf(J.spine, this.spineQ);
    this.rootQuatOf(J.neck, this.neckQ);
    for (let s = 0; s < 2; s++) {
      this.handT[s].copy(J.armLower[s].localToWorld(_v1.set(0, -J.foreLen, 0)));
      J.root.worldToLocal(this.handT[s]);
      this.rootPosOf(J.armLower[s], this.elbowT[s]);
      this.footT[s].copy(J.legLower[s].localToWorld(_v1.set(0, -J.shinLen, 0)));
      J.root.worldToLocal(this.footT[s]);
      this.rootPosOf(J.legLower[s], this.kneeT[s]);
    }

    // Reset posed bones to bind, then re-pose top-down.
    for (const b of this.posedBones) {
      const bind = this.bindLocal.get(b)!;
      b.position.copy(bind.pos);
      b.quaternion.copy(bind.quat);
    }
    const update = () => this.wrap!.updateMatrixWorld(true);
    update();

    // Pelvis + spine chain (bend distributed hips → abdomen → torso).
    _v1.copy(this.hipsOffset).applyQuaternion(this.spineQ).add(this.spinePos);
    this.setBone(this.hips, _v1, this.copyQuat(this.hips, this.spineQ, 0.35));
    update();
    this.setBone(this.abdomen, null, this.copyQuat(this.abdomen, this.spineQ, 0.7));
    update();
    this.setBone(this.torso, null, this.copyQuat(this.torso, this.spineQ, 1));
    update();
    // Neck/head follow the procedural neck joint (head carries the aim).
    this.setBone(this.neckBone, null, this.copyQuat(this.neckBone, this.neckQ, 0.65));
    update();
    this.setBone(this.headBone, null, this.copyQuat(this.headBone, this.neckQ, 1));
    update();

    // Arms: IK shoulder→elbow→hand toward the procedural grips.
    for (let s = 0; s < 2; s++) {
      const p = this.arms[s];
      this.rootPosOf(p.upper, this.jointPos);
      const elbow = this.ikJoint(this.jointPos, this.handT[s], p.aLen, p.bLen, this.elbowT[s], _v3);
      const elbowTarget = elbow.clone();
      this.aimBone(p.upper, p.lower, elbowTarget);
      update();
      this.aimBone(p.lower, p.end, this.handT[s]);
      update();
    }
    // Legs: IK hip→knee→foot toward the procedural foot placements.
    for (let s = 0; s < 2; s++) {
      const p = this.legs[s];
      this.rootPosOf(p.upper, this.jointPos);
      this.ikJoint(this.jointPos, this.footT[s], p.aLen, p.bLen, this.kneeT[s], _v3);
      this.aimBone(p.upper, p.lower, _v3);
      update();
      this.aimBone(p.lower, p.end, this.footT[s]);
      update();
    }
  }

  /** Test/debug: bone lookup + readiness (probes only). */
  boneForTest(name: string): THREE.Object3D | undefined {
    return this.bones.get(name);
  }
  get isReady(): boolean {
    return this.ready;
  }
}
