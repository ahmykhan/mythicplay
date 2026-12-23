import * as THREE from "three";

export type PlateAnimEvent = "none" | "pull" | "shove" | "plateInserted" | "finished";

/**
 * First-person Battle-royale armor-plate insertion: a gloved hand pulls a chamfered
 * SAPI plate from a chest pouch, shoves it into the carrier (camera nod +
 * micro roll), and chains straight into the next plate while the weapon
 * stays dropped. Events drive the armor grant and the synth SFX.
 */
export class PlateAnimation {
  readonly group = new THREE.Group();
  readonly handPivot = new THREE.Group();

  active = false;
  progress = 0; // 0..1 for current plate cycle
  weaponHideAmount = 0; // 0 = weapon normal, 1 = weapon dropped down-right
  cameraPitchKick = 0; // add directly to camera pitch for the chest-shove nod
  cameraRollKick = 0;

  private readonly duration = 1.32; // snappy Battle-royale timing (seconds per plate)
  private playedPull = false;
  private playedShove = false;
  private insertedThisCycle = false;

  constructor() {
    this.buildPlateAndHandMesh();
    this.group.visible = false;
  }

  private buildPlateAndHandMesh(): void {
    // Chamfered octagonal SAPI ballistic armor plate shape
    const shape = new THREE.Shape();
    const w = 0.115;
    const h = 0.145;
    const cut = 0.032;
    shape.moveTo(-w, -h);
    shape.lineTo(w, -h);
    shape.lineTo(w, h - cut);
    shape.lineTo(w - cut, h);
    shape.lineTo(-w + cut, h);
    shape.lineTo(-w, h - cut);
    shape.closePath();

    const plateGeo = new THREE.ExtrudeGeometry(shape, {
      depth: 0.014,
      bevelEnabled: true,
      bevelThickness: 0.004,
      bevelSize: 0.004,
      bevelSegments: 2,
    });
    plateGeo.center();

    const plateMat = new THREE.MeshStandardMaterial({
      color: 0x1e242c,
      roughness: 0.55,
      metalness: 0.25,
    });
    const plateMesh = new THREE.Mesh(plateGeo, plateMat);

    // Tactical blue/cyan ballistic stripe across the plate front
    const stripeMesh = new THREE.Mesh(
      new THREE.BoxGeometry(w * 1.72, 0.024, 0.024),
      new THREE.MeshStandardMaterial({
        color: 0x2ea8ff,
        emissive: 0x0a3860,
        roughness: 0.35,
      }),
    );
    stripeMesh.position.set(0, 0.025, 0.001);
    plateMesh.add(stripeMesh);

    // Gloved tactical left hand & forearm gripping the plate's side/bottom
    const sleeveMat = new THREE.MeshStandardMaterial({ color: 0x2c3029, roughness: 0.85 });
    const gloveMat = new THREE.MeshStandardMaterial({ color: 0x17181a, roughness: 0.7 });

    const glove = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.075, 0.048), gloveMat);
    glove.position.set(-w * 0.92, -0.02, 0.008);
    glove.rotation.z = 0.18;

    const thumb = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.045, 0.024), gloveMat);
    thumb.position.set(-w * 0.62, 0.015, 0.022);
    thumb.rotation.z = -0.35;

    const forearm = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.044, 0.32, 10), sleeveMat);
    forearm.position.set(-w * 1.45, -0.17, 0.04);
    forearm.rotation.set(0.25, 0, -0.42);

    this.handPivot.add(plateMesh, glove, thumb, forearm);
    this.group.add(this.handPivot);
  }

  start(isChained = false): void {
    this.active = true;
    this.progress = isChained ? 0.14 : 0; // chain skips the weapon-drop intro
    this.playedPull = false;
    this.playedShove = false;
    this.insertedThisCycle = false;
    this.group.visible = true;
  }

  cancel(): void {
    this.active = false;
    this.progress = 0;
    this.group.visible = false;
    // never leave a frozen chest-shove tilt on the camera; the dropped-gun
    // amount (weaponHideAmount) eases back to 0 in update() once inactive
    this.cameraPitchKick = 0;
    this.cameraRollKick = 0;
  }

  /**
   * Call once per frame. Pass `canChainNext` = (armor < maxArmor && sparePlates > 0)
   * — plates chain seamlessly with the weapon staying dropped until you stop.
   */
  update(
    rawDt: number,
    canChainNext: boolean,
    moveSpeedRatio: number, // 0..1 adds natural sprint bob while plating
    elapsedClock: number,
  ): PlateAnimEvent {
    const dt = Math.min(rawDt, 0.05);
    let event: PlateAnimEvent = "none";

    // Smooth decay of camera kicks
    this.cameraPitchKick *= Math.exp(-14 * dt);
    this.cameraRollKick *= Math.exp(-12 * dt);

    if (!this.active) {
      this.weaponHideAmount += (0 - this.weaponHideAmount) * (1 - Math.exp(-18 * dt));
      this.group.visible = false;
      return "none";
    }

    this.progress += dt / this.duration;
    const p = this.progress;

    // Weapon drop/raise curve (stays lowered while chaining plates)
    const targetHide = p < 0.84 || canChainNext ? 1 : Math.max(0, 1 - (p - 0.84) / 0.16);
    this.weaponHideAmount += (targetHide - this.weaponHideAmount) * (1 - Math.exp(-20 * dt));

    // Keyframe poses for the SAPI plate & left hand
    const bobX = Math.sin(elapsedClock * 9.5) * 0.012 * moveSpeedRatio;
    const bobY = Math.abs(Math.cos(elapsedClock * 9.5)) * 0.014 * moveSpeedRatio;

    if (p < 0.14) {
      // Weapon dropping; plate tucked off bottom-left
      this.handPivot.position.set(-0.42, -0.52, -0.32);
      this.handPivot.rotation.set(0.35, 0.55, 0.35);
    } else if (p < 0.44) {
      // Pull plate diagonally up into center-chest view
      if (!this.playedPull) {
        this.playedPull = true;
        event = "pull";
      }
      const t = this.easeOutCubic((p - 0.14) / 0.3);
      this.handPivot.position.set(
        THREE.MathUtils.lerp(-0.4, -0.02, t) + bobX,
        THREE.MathUtils.lerp(-0.48, -0.1, t) + bobY,
        THREE.MathUtils.lerp(-0.34, -0.4, t),
      );
      this.handPivot.rotation.set(
        THREE.MathUtils.lerp(0.35, -0.14, t),
        THREE.MathUtils.lerp(0.55, 0.08, t),
        THREE.MathUtils.lerp(0.32, -0.05, t),
      );
    } else if (p < 0.72) {
      // Shove plate firmly downward into the chest plate carrier
      if (!this.playedShove) {
        this.playedShove = true;
        this.cameraPitchKick = -0.036; // signature downward head nod
        this.cameraRollKick = 0.022;
        event = "shove";
      }
      const t = this.easeInOutQuart((p - 0.44) / 0.28);
      this.handPivot.position.set(
        THREE.MathUtils.lerp(-0.02, 0.01, t) + bobX * 0.5,
        THREE.MathUtils.lerp(-0.1, -0.34, t) + bobY * 0.5,
        THREE.MathUtils.lerp(-0.4, -0.26, t),
      );
      this.handPivot.rotation.set(
        THREE.MathUtils.lerp(-0.14, 0.28, t),
        0.05,
        THREE.MathUtils.lerp(-0.05, -0.12, t),
      );
    } else if (p < 0.86) {
      // Plate locks in -> grant the armor segment & flash the HUD bar
      if (!this.insertedThisCycle) {
        this.insertedThisCycle = true;
        this.cameraPitchKick = 0.014; // small upward snap after lock
        event = "plateInserted";
      }
      const t = (p - 0.72) / 0.14;
      this.handPivot.position.set(
        THREE.MathUtils.lerp(0.01, -0.32, t),
        THREE.MathUtils.lerp(-0.34, -0.52, t),
        -0.28,
      );
      this.handPivot.rotation.set(0.35, 0.3, 0.15);
    } else {
      // Decide: seamlessly chain the next plate or finish & raise the gun
      if (canChainNext) {
        this.start(true);
        return "none";
      }
      if (p >= 1.0) {
        this.active = false;
        this.group.visible = false;
        return "finished";
      }
    }

    return event;
  }

  private easeOutCubic(t: number): number {
    return 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);
  }

  private easeInOutQuart(t: number): number {
    const x = Math.max(0, Math.min(1, t));
    return x < 0.5 ? 8 * x * x * x * x : 1 - Math.pow(-2 * x + 2, 4) / 2;
  }
}
