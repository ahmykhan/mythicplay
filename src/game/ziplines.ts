import * as THREE from "three";
import { clamp } from "./utils";
import type { World } from "./world";

/**
 * Exterior traversal hardware: vertical roof ascenders on multi-storey
 * facades, horizontal/sloped ziplines between rooftops, and three
 * destructible redeploy balloons with 92 m cables. All coordinates are
 * anchored to the POI builders in world.ts (wall planes, roof slabs,
 * terrain pads) so cables hang clear of walls and landings sit on real
 * walkable surfaces. Runtime balloon state (HP/ready) is host-owned in
 * match.ts and mirrored here through world.balloons.
 */

export type ZipKind = "ascender" | "zip" | "balloon";

export const ZIP_GRAB_RANGE = 3.0;
/** Crosshair acquisition: a cable the player is *looking at* this close
 *  (perpendicular miss distance, m) and this near (along-ray, m) can be
 *  grabbed even when the cable's low end hangs above reach — looking up at
 *  a tripod tower used to show no prompt at all. */
export const ZIP_RAY_MISS = 0.85;
export const ZIP_RAY_RANGE = 8;
export const ZIP_HANG = 1.55; // hands-to-feet drop under a horizontal cable
export const ASCEND_SPEED = 13.5;
export const RAPPEL_SPEED = 12;
export const ZIP_SPEED = 19;
export const BALLOON_SPEED = 22;
export const BALLOON_CABLE = 92;
export const BALLOON_HP = 300;
export const BALLOON_REDEPLOY_S = 45;

export interface ZipAnchor {
  id: number;
  kind: ZipKind;
  /** rider-feet curve endpoints (straight chord; horizontal zips sag below it) */
  a: THREE.Vector3;
  b: THREE.Vector3;
  /** visual cable endpoints, pulley to pulley */
  ca: THREE.Vector3;
  cb: THREE.Vector3;
  /** feet-curve length (m) */
  len: number;
  /** mid-span cable sag (m), horizontal zips only */
  sag: number;
  /** ride speed m/s along the curve (ascenders: upward speed) */
  speed: number;
  /** downward speed when rappelling back (ascenders) */
  downSpeed: number;
  /** outward wall normal (ascenders); the top-out vault lands inward of the cable */
  nx: number;
  nz: number;
  /** ordinal into world.balloons for balloons, -1 otherwise */
  balloon: number;
  /** surface point at the A end (tripod base / winch ground / balloon pad) */
  surfA: THREE.Vector3;
  /** surface point at the B end (roof landing for ascenders, tripod base for zips) */
  surfB: THREE.Vector3;
  /** balloon canopy+cable sway pivot (engine animates rotation + visibility) */
  sway?: THREE.Group;
  /** balloon hull axis yaw (hit tests + silhouette) */
  yaw: number;
}

export interface BalloonState {
  hp: number;
  ready: boolean;
  /** match time at which the canopy re-inflates (valid when !ready) */
  readyAt: number;
}

/** Rider-feet position at curve parameter t (0..1 along a→b, sag applied). */
export function zipPointAt(z: ZipAnchor, t: number, out: THREE.Vector3): THREE.Vector3 {
  out.lerpVectors(z.a, z.b, t);
  if (z.sag) out.y -= z.sag * 4 * t * (1 - t);
  return out;
}

/** Travel direction at t (finite difference of the feet curve). */
export function zipDirAt(z: ZipAnchor, t: number, out: THREE.Vector3): THREE.Vector3 {
  const e = 0.01;
  const t0 = clamp(t - e, 0, 1);
  const t1 = clamp(t + e, 0, 1);
  zipPointAt(z, t0, TMP0);
  zipPointAt(z, t1, out);
  out.sub(TMP0);
  const l = out.length();
  if (l > 1e-6) out.multiplyScalar(1 / l);
  return out;
}

const TMP0 = new THREE.Vector3();
const TMP1 = new THREE.Vector3();

/** Nearest point on the (sag-corrected) feet curve: fills out.t / out.d. */
export function zipNearest(z: ZipAnchor, px: number, py: number, pz: number, out: { t: number; d: number }) {
  const abx = z.b.x - z.a.x;
  const aby = z.b.y - z.a.y;
  const abz = z.b.z - z.a.z;
  const len2 = abx * abx + aby * aby + abz * abz || 1e-6;
  let t = ((px - z.a.x) * abx + (py - z.a.y) * aby + (pz - z.a.z) * abz) / len2;
  t = clamp(t, 0, 1);
  const cx = z.a.x + abx * t;
  const cy = z.a.y + aby * t - (z.sag ? z.sag * 4 * t * (1 - t) : 0);
  const cz = z.a.z + abz * t;
  const dx = px - cx;
  const dy = py - cy;
  const dz = pz - cz;
  out.t = t;
  out.d = Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * Crosshair acquisition: closest approach between the view ray
 * (origin O, unit dir D) and the feet curve. Fills out.t (curve param of the
 * closest sample), out.d (perpendicular miss distance) and out.along
 * (distance along the ray). Samples the sag-corrected curve so mid-span
 * sagging cables still register. Returns true when within ZIP_RAY_MISS /
 * ZIP_RAY_RANGE of the ray.
 */
export function zipRayHit(
  z: ZipAnchor,
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  out: { t: number; d: number; along: number },
) {
  let bestD2 = Infinity;
  let bestT = 0;
  let bestAlong = 0;
  const STEPS = 24;
  for (let i = 0; i <= STEPS; i++) {
    const t = i / STEPS;
    zipPointAt(z, t, TMP1);
    const rx = TMP1.x - ox, ry = TMP1.y - oy, rz = TMP1.z - oz;
    const along = rx * dx + ry * dy + rz * dz;
    if (along < 0 || along > ZIP_RAY_RANGE) continue;
    const px = rx - along * dx, py = ry - along * dy, pz = rz - along * dz;
    const d2 = px * px + py * py + pz * pz;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestT = t;
      bestAlong = along;
    }
  }
  out.t = bestT;
  out.d = Math.sqrt(bestD2);
  out.along = bestAlong;
  return out.d <= ZIP_RAY_MISS;
}

/** Hull centre of a balloon canopy (sway is small; hit tests use this base point). */
export function balloonCentre(z: ZipAnchor, out: THREE.Vector3): THREE.Vector3 {
  out.set(z.a.x, z.a.y + 0.5 + BALLOON_CABLE, z.a.z);
  return out;
}

/**
 * Ray vs balloon hull (capsule along the hull axis, radius 2.7 m, half-length
 * 7.6 m). Returns the ray parameter of the closest approach when it connects,
 * else -1. Segment/segment closest points, no allocation.
 */
export function balloonRayHit(z: ZipAnchor, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxT: number): number {
  const c = balloonCentre(z, TMP0);
  const ax = Math.cos(z.yaw);
  const az = -Math.sin(z.yaw);
  // minimise |o + t d - (c + s a)|^2 over t (ray) and s (axis, clamped ±7.6)
  const rx = ox - c.x;
  const ry = oy - c.y;
  const rz = oz - c.z;
  const dd = dx * dx + dy * dy + dz * dz || 1e-9;
  const da = dx * ax + dz * az;
  const ra = rx * ax + rz * az;
  let t = -(rx * dx + ry * dy + rz * dz) / dd;
  for (let i = 0; i < 2; i++) {
    t = clamp(t, 0, maxT);
    const s = clamp(ra + t * da, -7.6, 7.6);
    // re-solve t for the clamped s: t = -(r + s a)·d / (d·d)
    t = -((rx + s * ax) * dx + ry * dy + (rz + s * az) * dz) / dd;
  }
  t = clamp(t, 0, maxT);
  const s = clamp(ra + t * da, -7.6, 7.6);
  const px = ox + dx * t - (c.x + ax * s);
  const py = oy + dy * t - c.y;
  const pz = oz + dz * t - (c.z + az * s);
  return px * px + py * py + pz * pz <= 2.7 * 2.7 ? t : -1;
}

/* ------------------------------------------------------------ hardware build */

const ORANGE = 0xd95f16;
const ORANGE_LT = 0xf07a24;
const STEEL_DK = 0x2e3438;
const STEEL = 0x6b757d;
const CABLE = 0x353b41;
const OLIVE = 0x6b7048;
const OLIVE_LT = 0x84895c;
const YELLOW = 0xf2b43a;

const MATS = new Map<number, THREE.MeshLambertMaterial>();
function mat(color: number): THREE.MeshLambertMaterial {
  let m = MATS.get(color);
  if (!m) {
    m = new THREE.MeshLambertMaterial({ color });
    MATS.set(color, m);
  }
  return m;
}

type P3 = { x: number; y: number; z: number };

function addBox(world: World, x: number, y: number, z: number, w: number, h: number, d: number, color: number, ry = 0, collide = false) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(color));
  mesh.position.set(x, y, z);
  mesh.rotation.y = ry;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  world.group.add(mesh);
  if (collide) {
    const c = Math.abs(Math.cos(ry));
    const s = Math.abs(Math.sin(ry));
    const ex = (w * c + d * s) / 2;
    const ez = (w * s + d * c) / 2;
    world.colliders.push({ t: "box", minX: x - ex, maxX: x + ex, minY: y - h / 2, maxY: y + h / 2, minZ: z - ez, maxZ: z + ez });
  }
  return mesh;
}

const UP = new THREE.Vector3(0, 1, 0);
const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();

/** Cylinder strut between two points (legs, arms, braces, cables). */
function addBeam(world: World, p1: P3, p2: P3, r: number, color: number, seg = 6) {
  tmpA.set(p2.x - p1.x, p2.y - p1.y, p2.z - p1.z);
  const len = tmpA.length();
  if (len < 1e-4) return;
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, seg), mat(color));
  mesh.position.set((p1.x + p2.x) / 2, (p1.y + p2.y) / 2, (p1.z + p2.z) / 2);
  mesh.quaternion.setFromUnitVectors(UP, tmpA.multiplyScalar(1 / len));
  mesh.castShadow = true;
  world.group.add(mesh);
  return mesh;
}

/** Pulley disc whose axle runs along the tangent dir (tx, tz). */
function addPulley(world: World, p: P3, tx: number, tz: number, r = 0.3) {
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 0.14, 14), mat(STEEL_DK));
  disc.position.set(p.x, p.y, p.z);
  tmpB.set(tx, 0, tz).normalize();
  disc.quaternion.setFromUnitVectors(UP, tmpB);
  disc.castShadow = true;
  world.group.add(disc);
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.35, r * 0.35, 0.22, 10), mat(ORANGE_LT));
  hub.position.copy(disc.position);
  hub.quaternion.copy(disc.quaternion);
  world.group.add(hub);
}

/**
 * Vertical ascender: cable hangs 0.55 m clear of the wall plane (cx,cz is the
 * cable line; nx,nz points away from the wall), winch box at the base,
 * orange parapet pulley frame at the roof. `roofY` is the roof slab top.
 */
function buildAscender(world: World, out: ZipAnchor[], cx: number, cz: number, groundY: number, roofY: number, nx: number, nz: number, postOff = 0.55) {
  const id = out.length;
  const pulleyY = roofY + 1.55;
  const pulley = { x: cx, y: pulleyY, z: cz };
  const wallX = cx - nx * postOff;
  const wallZ = cz - nz * postOff;
  const tx = -nz;
  const tz = nx; // tangent along the wall
  const ry = Math.atan2(nx, nz);
  // parapet frame: two posts against the wall, top arm out to the pulley, braces
  for (const s of [-0.55, 0.55]) {
    const px = wallX + tx * s;
    const pz = wallZ + tz * s;
    addBeam(world, { x: px, y: roofY - 0.1, z: pz }, { x: px, y: pulleyY, z: pz }, 0.065, ORANGE);
    addBox(world, px, roofY + 0.06, pz, 0.34, 0.12, 0.34, STEEL_DK, ry);
  }
  addBeam(world, { x: wallX, y: pulleyY, z: wallZ }, pulley, 0.085, ORANGE);
  for (const s of [-0.55, 0.55]) {
    addBeam(
      world,
      { x: wallX + tx * s, y: roofY + 0.45, z: wallZ + tz * s },
      { x: cx - nx * postOff * 0.35 + tx * s, y: pulleyY - 0.05, z: cz - nz * postOff * 0.35 + tz * s },
      0.045,
      ORANGE_LT,
    );
  }
  // warning chevron plate under the arm (yellow/black read at distance)
  addBox(world, cx, roofY + 1.05, cz, 0.7, 0.5, 0.08, YELLOW, ry);
  addPulley(world, pulley, tx, tz, 0.32);
  // winch at the base: dark body, orange drum, cable up to the pulley
  const wx = cx + nx * 1.18;
  const wz = cz + nz * 1.18;
  addBox(world, wx, groundY + 0.44, wz, 1.25, 0.88, 1.0, STEEL_DK, ry, true);
  addBox(world, wx, groundY + 0.95, wz, 1.05, 0.16, 0.8, ORANGE, ry);
  const drum = { x: cx + nx * 0.82, y: groundY + 0.92, z: cz + nz * 0.82 };
  const drumMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.78, 12), mat(ORANGE_LT));
  drumMesh.position.set(drum.x, drum.y, drum.z);
  tmpB.set(tx, 0, tz);
  drumMesh.quaternion.setFromUnitVectors(UP, tmpB);
  drumMesh.castShadow = true;
  world.group.add(drumMesh);
  addBeam(world, drum, { x: pulley.x, y: pulley.y - 0.3, z: pulley.z }, 0.028, CABLE, 5);
  // wall guide brackets every ~4 m so the cable reads taut against the facade
  const rise = pulleyY - groundY;
  for (let yy = groundY + 3.4; yy < roofY - 0.5; yy += 4.2) {
    addBeam(world, { x: cx - nx * 0.55, y: yy, z: cz - nz * 0.55 }, { x: cx, y: yy, z: cz }, 0.04, STEEL);
  }
  void rise;
  const a = new THREE.Vector3(cx, groundY, cz);
  const b = new THREE.Vector3(cx, roofY + 0.25, cz);
  out.push({
    id, kind: "ascender", a, b,
    ca: new THREE.Vector3(drum.x, drum.y, drum.z),
    cb: new THREE.Vector3(cx, pulleyY - 0.3, cz),
    len: b.y - a.y, sag: 0, speed: ASCEND_SPEED, downSpeed: RAPPEL_SPEED,
    nx, nz, balloon: -1,
    surfA: a.clone(),
    surfB: new THREE.Vector3(cx - nx * 1.3, roofY, cz - nz * 1.3),
    yaw: Math.atan2(nx, nz),
  });
}

/** Tripod tower on a surface point; returns the apex (pulley point). Legs splay away from the far end. */
function buildTripod(world: World, surf: P3, apexH: number, other: P3): THREE.Vector3 {
  const apex = new THREE.Vector3(surf.x, surf.y + apexH, surf.z);
  const phi = Math.atan2(other.z - surf.z, other.x - surf.x);
  const footR = clamp(apexH * 0.32, 1.05, 2.2);
  const feet: P3[] = [];
  for (let k = 0; k < 3; k++) {
    const ang = phi + Math.PI + (k * 2 * Math.PI) / 3;
    const fx = surf.x + Math.cos(ang) * footR;
    const fz = surf.z + Math.sin(ang) * footR;
    feet.push({ x: fx, y: surf.y, z: fz });
    addBeam(world, { x: fx, y: surf.y + 0.04, z: fz }, apex, 0.08, ORANGE);
    addBox(world, fx, surf.y + 0.07, fz, 0.44, 0.14, 0.44, STEEL_DK, ang);
  }
  // ring braces at 45% height
  for (let k = 0; k < 3; k++) {
    const f1 = feet[k];
    const f2 = feet[(k + 1) % 3];
    const m1 = { x: f1.x + (apex.x - f1.x) * 0.45, y: f1.y + (apex.y - f1.y) * 0.45, z: f1.z + (apex.z - f1.z) * 0.45 };
    const m2 = { x: f2.x + (apex.x - f2.x) * 0.45, y: f2.y + (apex.y - f2.y) * 0.45, z: f2.z + (apex.z - f2.z) * 0.45 };
    addBeam(world, m1, m2, 0.035, STEEL);
  }
  addBox(world, apex.x, apex.y + 0.05, apex.z, 0.42, 0.3, 0.42, STEEL_DK, phi);
  const tx = -(other.z - surf.z);
  const tz = other.x - surf.x;
  addPulley(world, { x: apex.x, y: apex.y - 0.22, z: apex.z }, tx, tz, 0.26);
  return apex;
}

/** Horizontal/sloped zipline between two surface points (tripod towers, sagged cable). */
function buildZip(world: World, out: ZipAnchor[], surfA: P3, apexA: number, surfB: P3, apexB: number) {
  const id = out.length;
  const ca = buildTripod(world, surfA, apexA, surfB);
  const cb = buildTripod(world, surfB, apexB, surfA);
  const chord = ca.distanceTo(cb);
  const sag = clamp(chord * 0.016, 0.8, 2.4);
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    pts.push(new THREE.Vector3(lerpPt(ca.x, cb.x, t), lerpPt(ca.y, cb.y, t) - sag * 4 * t * (1 - t), lerpPt(ca.z, cb.z, t)));
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  const cable = new THREE.Mesh(new THREE.TubeGeometry(curve, 36, 0.035, 6), mat(CABLE));
  cable.castShadow = true;
  world.group.add(cable);
  const a = ca.clone(); a.y -= ZIP_HANG;
  const b = cb.clone(); b.y -= ZIP_HANG;
  out.push({
    id, kind: "zip", a, b, ca, cb,
    len: a.distanceTo(b), sag, speed: ZIP_SPEED, downSpeed: ZIP_SPEED,
    nx: 0, nz: 0, balloon: -1,
    surfA: new THREE.Vector3(surfA.x, surfA.y, surfA.z),
    surfB: new THREE.Vector3(surfB.x, surfB.y, surfB.z),
    yaw: Math.atan2(cb.x - ca.x, cb.z - ca.z),
  });
}

function lerpPt(x: number, y: number, t: number) {
  return x + (y - x) * t;
}

/** Redeploy balloon: winch platform, 92 m cable, swaying dirigible canopy. */
function buildBalloon(world: World, out: ZipAnchor[], bx: number, baseY: number, bz: number, yaw: number, balloonIdx: number) {
  const id = out.length;
  const ry = Math.atan2(Math.cos(yaw), -Math.sin(yaw)); // platform/vehicle faces the hull axis
  // ground platform + winch (static, always present)
  addBox(world, bx, baseY - 0.04, bz, 3.8, 0.26, 3.8, STEEL_DK, ry, true);
  for (const [sx, sz] of [[-1.7, -1.7], [1.7, -1.7], [-1.7, 1.7], [1.7, 1.7]] as const) {
    const c = Math.cos(ry);
    const s = Math.sin(ry);
    addBox(world, bx + sx * c - sz * s, baseY + 0.16, bz + sx * s + sz * c, 0.5, 0.32, 0.5, ORANGE, ry);
  }
  addBox(world, bx, baseY + 0.5, bz, 1.5, 0.85, 1.1, STEEL_DK, ry, true);
  const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 1.3, 12), mat(ORANGE_LT));
  drum.position.set(bx, baseY + 1.05, bz);
  tmpB.set(Math.cos(yaw), 0, -Math.sin(yaw));
  drum.quaternion.setFromUnitVectors(UP, tmpB);
  drum.castShadow = true;
  world.group.add(drum);

  // sway pivot at the winch: cable + canopy swing gently from here
  const sway = new THREE.Group();
  sway.position.set(bx, baseY + 0.9, bz);
  sway.rotation.y = yaw;
  world.group.add(sway);
  const cableMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, BALLOON_CABLE - 1.2, 5), mat(CABLE));
  cableMesh.position.set(0, (BALLOON_CABLE - 1.2) / 2, 0);
  sway.add(cableMesh);
  const canopy = new THREE.Group();
  canopy.position.set(0, BALLOON_CABLE, 0);
  sway.add(canopy);
  const hull = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), mat(OLIVE));
  hull.scale.set(7.4, 2.35, 2.35);
  hull.castShadow = true;
  canopy.add(hull);
  for (const rx of [-2.7, 2.7]) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(2.24, 0.17, 8, 28), mat(ORANGE_LT));
    ring.rotation.y = Math.PI / 2;
    ring.position.set(rx, 0, 0);
    canopy.add(ring);
  }
  const nose = new THREE.Mesh(new THREE.ConeGeometry(1.45, 2.3, 14), mat(ORANGE));
  nose.rotation.z = -Math.PI / 2;
  nose.position.set(8.1, 0, 0);
  nose.castShadow = true;
  canopy.add(nose);
  const finV = new THREE.Mesh(new THREE.BoxGeometry(2.0, 3.1, 0.14), mat(OLIVE_LT));
  finV.position.set(-7.3, 0.7, 0);
  canopy.add(finV);
  const finH = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.14, 3.1), mat(OLIVE_LT));
  finH.position.set(-7.3, 0, 0);
  canopy.add(finH);
  const finTip = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), mat(ORANGE));
  finTip.position.set(-7.3, 2.15, 0);
  canopy.add(finTip);
  const gondola = new THREE.Mesh(new THREE.BoxGeometry(3.4, 1.0, 1.7), mat(STEEL_DK));
  gondola.position.set(0, -3.1, 0);
  gondola.castShadow = true;
  canopy.add(gondola);
  for (const sx of [-1.3, 1.3]) {
    for (const sz of [-0.55, 0.55]) {
      const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.5, 5), mat(STEEL));
      strut.position.set(sx, -2.25, sz);
      strut.rotation.z = sx > 0 ? 0.5 : -0.5;
      canopy.add(strut);
    }
  }
  const beaconMat = new THREE.MeshLambertMaterial({ color: 0xff7722, emissive: 0xcc4400 });
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.17, 8, 6), beaconMat);
  beacon.position.set(0, 2.42, 0);
  canopy.add(beacon);

  const a = new THREE.Vector3(bx, baseY, bz);
  const b = new THREE.Vector3(bx, baseY + BALLOON_CABLE - 1.6, bz);
  out.push({
    id, kind: "balloon", a, b,
    ca: new THREE.Vector3(bx, baseY + 1.2, bz),
    cb: new THREE.Vector3(bx, baseY + BALLOON_CABLE - 3.6, bz),
    len: b.y - a.y, sag: 0, speed: BALLOON_SPEED, downSpeed: BALLOON_SPEED,
    nx: 0, nz: 0, balloon: balloonIdx,
    surfA: a.clone(), surfB: a.clone(),
    sway, yaw,
  });
}

/**
 * Builds all traversal hardware into the world and returns the anchor list.
 * Ascender roof heights mirror the POI builders: apartBlock roofY =
 * base+0.15+floors*3.4+0.25, twoStoryHouse base+0.15+2*3.25+0.25, school
 * fy(2)+0.25, warehouse top+0.25 where top = base+8.5.
 */
export function buildZiplines(world: World): ZipAnchor[] {
  if (world.mapId === "krasnov_valley") return buildKrasnovZiplines(world);
  const out: ZipAnchor[] = [];
  const gh = (x: number, z: number) => world.getHeight(x, z);

  /* --- vertical roof ascenders (8–10) --- */
  // DOWNTOWN 4-storey blocks (bases 1.2 m → roofY 15.2), 3-storey block C (roofY 11.8)
  buildAscender(world, out, -40, 145.55, gh(-40, 145.55), 15.2, 0, 1); // Block B south facade (west stretch, clear of balconies/canopies)
  buildAscender(world, out, -57, 132.45, gh(-57, 132.45), 15.2, 0, -1); // Block A north face
  buildAscender(world, out, -40, 169.55, gh(-40, 169.55), 11.8, 0, 1); // Block C south back wall
  buildAscender(world, out, -11.45, 139, gh(-11.45, 139), 8.1, 1, 0); // Downtown NE two-storey, east wall
  // THE ACADEMY school (base 1.8 → roofTop 9.0, 1.1 m parapet)
  buildAscender(world, out, 160.2, -49.45, gh(160.2, -49.45), 9.0, 0, 1);
  buildAscender(world, out, 160.25, -80.55, gh(160.25, -80.55), 9.0, 0, -1);
  // IRONWORKS warehouses (base 1.8 → roof slab 10.55)
  buildAscender(world, out, -218.55, 74, gh(-218.55, 74), 10.55, -1, 0); // WH1 west end wall
  buildAscender(world, out, -178, 103.05, gh(-178, 103.05), 10.55, 0, 1); // WH2 south wall
  // EAST VILLAS two-storey (base 0.54 → roofY 7.44)
  buildAscender(world, out, 234.55, 9, gh(234.55, 9), 7.44, 1, 0);
  // OVERLOOK RIDGE lookout tower east face (deck 38.0, posts stand on the deck)
  buildAscender(world, out, -146.5, -167, gh(-146.5, -167), 38.0, 1, 0, 0.8);

  /* --- horizontal / sloped ziplines (5) --- */
  buildZip(world, out, { x: -53, y: 15.2, z: 143.2 }, 4.2, { x: -36, y: 11.8, z: 167.8 }, 3.4); // DT A roof → C roof (threaded east of the shack + HVAC unit)
  buildZip(world, out, { x: -33, y: 15.2, z: 143.5 }, 2.6, { x: -25, y: 8.1, z: 162 }, 2.2); // DT B roof → SE house roof
  buildZip(world, out, { x: -192, y: 10.55, z: 80 }, 3.6, { x: -186, y: 10.55, z: 92 }, 3.2); // IRONWORKS WH1 → WH2 over the yard
  buildZip(world, out, { x: -149.3, y: 38.0, z: -165.8 }, 6.2, { x: -98, y: gh(-98, -106), z: -106 }, 6.5); // RIDGE tower → down-slope toward CROSSROADS (towers clear the shoulder knoll)
  buildZip(world, out, { x: 228, y: 7.44, z: 9 }, 3.6, { x: 234.4, y: 5.04, z: 37.2 }, 2.2); // VILLAS two-storey → watchtower deck

  /* --- redeploy balloons (3) --- */
  world.balloons = [];
  buildBalloon(world, out, 8, gh(8, 240), 240, 0.5, 0); // FUEL STOP, south of the pad
  world.balloons.push({ hp: BALLOON_HP, ready: true, readyAt: 0 });
  buildBalloon(world, out, -168, gh(-168, 170), 170, -0.8, 1); // OLD FARM yard
  world.balloons.push({ hp: BALLOON_HP, ready: true, readyAt: 0 });
  buildBalloon(world, out, 168, gh(168, 152), 152, 1.2, 2); // THE RUINS, open ground west of the tower shell
  world.balloons.push({ hp: BALLOON_HP, ready: true, readyAt: 0 });

  return out;
}

/** Krasnov Valley traversal: tower/dam/stadium ascenders, crane + roof ziplines
 *  ziplines and five redeploy balloons for the long crossings. */
function buildKrasnovZiplines(world: World): ZipAnchor[] {
  const out: ZipAnchor[] = [];
  const gh = (x: number, z: number) => world.getHeight(x, z);

  /* --- vertical roof ascenders --- */
  // Central Plaza towers (facades face +z; roofs at base+0.15+floors*3.4)
  const tower = (x: number, floors: number) => gh(x, -6) + 0.15 + floors * 3.4;
  buildAscender(world, out, -44, 3.55, gh(-44, 3.55), tower(-44, 8), 0, 1); // T1 (8f) south face
  buildAscender(world, out, -12, 3.55, gh(-12, 3.55), tower(-12, 7), 0, 1); // T2 (7f) south face
  buildAscender(world, out, 20, 3.55, gh(20, 3.55), tower(20, 8), 0, 1); // T3 (8f) south face
  // Hydro Dam: plunge basin -> crest road, up the east pier south face
  buildAscender(world, out, 30, -422.95, gh(30, -422.95), 34.1, 0, 1);
  // Stadium rim ascenders (south + east outer walls up to the rim walkway)
  const stadBase = gh(210, -150);
  buildAscender(world, out, 204, -182.6, gh(204, -182.6), stadBase + 7.0, 0, -1);
  buildAscender(world, out, 242.6, -156, gh(242.6, -156), stadBase + 7.0, 1, 0);
  // Mega Depot megastore roof (north wall), Garrison HQ roof, Promenade shop roof
  buildAscender(world, out, 370, 20.45, gh(370, 20.45), gh(366, 42) + 9.2, 0, -1);
  buildAscender(world, out, -359, -322.95, gh(-359, -322.95), gh(-359, -329) + 6.75, 0, 1);
  buildAscender(world, out, 229, 334.95, gh(229, 334.95), gh(229, 340) + 10.4, 0, -1);

  /* --- horizontal / sloped ziplines --- */
  buildZip(world, out, { x: -8, y: tower(-12, 7), z: 0 }, 3.0, { x: -8, y: gh(-8, 34), z: 34 }, 3.2); // Plaza T2 roof -> fountain square
  buildZip(world, out, { x: -70, y: 34.1, z: -428 }, 2.4, { x: -38, y: gh(-38, -392), z: -392 }, 3.0); // Dam crest -> east terrace
  buildZip(world, out, { x: 210, y: stadBase + 7.0, z: -181 }, 2.6, { x: 292, y: gh(292, -72), z: -72 }, 3.4); // Stadium rim -> east meadow
  buildZip(world, out, { x: 255, y: gh(255, 445) + 23, z: 453 }, 2.2, { x: 285, y: gh(285, 449) + 23, z: 457 }, 2.2); // Port crane 1 -> 2
  buildZip(world, out, { x: 285, y: gh(285, 449) + 23, z: 457 }, 2.2, { x: 315, y: gh(315, 445) + 23, z: 453 }, 2.2); // Port crane 2 -> 3

  /* --- redeploy balloons (6 pads from the map def) --- */
  world.balloons = [];
  for (const spot of world.def.balloonSpots ?? []) {
    buildBalloon(world, out, spot.x, gh(spot.x, spot.z), spot.z, spot.yaw, world.balloons.length);
    world.balloons.push({ hp: BALLOON_HP, ready: true, readyAt: 0 });
  }
  return out;
}
