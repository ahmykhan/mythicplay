import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";

/**
 * Drop-in detailed model swaps.
 *
 * Ready-made, textured GLB files placed in `public/models/` replace the
 * procedural placeholder bodies at runtime — positions, colliders, driving
 * physics and behaviour are untouched; only the visible mesh changes. A
 * missing/unreadable file is a silent no-op (the placeholder stays), so the
 * directory can be populated incrementally. See public/models/README.md for
 * the approved source models + licences and the per-slot orientation notes.
 *
 * Slots (public/models/<file>):
 *  - atv.glb         → drivable ATV body (vehicles.ts)
 *  - plane.glb       → drop-plane exterior (engine.ts; cargo-bay interior kept)
 *  - locomotive.glb  → locomotive shell (train.ts; interior/colliders kept)
 *  - pine.glb        → showcase pine accents (world.ts, Sector 04)
 *  - rock.glb        → showcase boulder accents (world.ts, Sector 04)
 *  - soldier.glb     → soldier body (soldier.ts; posed onto its skeleton by
 *                      soldierGlb.ts, procedural rig stays hidden underneath)
 */

export type ModelSlot = "atv" | "plane" | "locomotive" | "pine" | "rock" | "soldier";

const SLOT_FILES: Record<ModelSlot, string> = {
  atv: "models/atv.glb",
  plane: "models/plane.glb",
  locomotive: "models/locomotive.glb",
  pine: "models/pine.glb",
  rock: "models/rock.glb",
  soldier: "models/soldier.glb",
};

/** How a loaded GLB is normalized into its placeholder's local frame
 *  (+Z forward, ground at y=0 unless centerY). Uniform scale only — the
 *  model's own proportions and embedded PBR textures are never altered. */
export interface ModelFit {
  /** exact size along local Z after `yaw` (the model's length axis, m) */
  targetLength?: number;
  /** exact size along local Y (m) */
  targetHeight?: number;
  /** cap on local X size (m); shrinks the uniform scale if exceeded */
  maxWidth?: number;
  /** cap on local Y size (m); shrinks the uniform scale if exceeded */
  maxHeight?: number;
  /** pre-rotation so the model's nose points along parent +Z (radians) */
  yaw?: number;
  /** center vertically on parent origin instead of grounding at y=0 (plane) */
  centerY?: boolean;
  /** extra shift along local Z after fitting (m, e.g. plane length center) */
  zOffset?: number;
  /** extra shift along local Y after fitting (m, e.g. plane fuselage
   *  centerline — its bbox center is skewed by the tail fin) */
  yOffset?: number;
  castShadow?: boolean;
  receiveShadow?: boolean;
  /** polygon-offset the skin toward the camera so geometry just inside
   *  the surface (e.g. the plane's cargo bay) cannot z-fight through */
  skinBias?: boolean;
}

let swapEnabled = true;
const appliers = new Set<(on: boolean) => void>();

export function modelSwapEnabled(): boolean {
  return swapEnabled;
}

export function setModelSwapEnabled(on: boolean): void {
  swapEnabled = on;
  for (const fn of appliers) fn(on);
}

/** Soldier bodies are skinned and per-actor (~20k tris × ~46), so the
 *  engine disables just that slot on the Low quality tier even when the
 *  master swap is on; the static swaps are cheap and stay. */
let soldierAllowed = true;

export function setSoldierModelAllowed(on: boolean): void {
  soldierAllowed = on;
}

export function soldierModelEnabled(): boolean {
  return swapEnabled && soldierAllowed;
}

/** Register a toggle listener; invoked immediately with the current state. */
export function registerModelSwapApply(fn: (on: boolean) => void): void {
  appliers.add(fn);
  fn(swapEnabled);
}

let loader: GLTFLoader | null = null;
const cache = new Map<ModelSlot, Promise<THREE.Group | null>>();

/** Load (once, cached) the source scene for a slot; null when the file is
 *  absent or fails to parse — callers keep their placeholder then. */
export function loadModelAsset(slot: ModelSlot): Promise<THREE.Group | null> {
  const hit = cache.get(slot);
  if (hit) return hit;
  const p = (async (): Promise<THREE.Group | null> => {
    // headless audits/probes have no web server; placeholders stay there
    if (typeof window === "undefined") return null;
    try {
      const base = import.meta.env?.BASE_URL ?? "/";
      const root = base.endsWith("/") ? base : `${base}/`;
      loader ??= new GLTFLoader();
      loader.setMeshoptDecoder(MeshoptDecoder);
      // NOTE: no DRACOLoader — its decoder assets would be base64-inlined by
      // the single-file build (+~1.9 MB). Draco-compressed GLBs simply fail
      // to load and the placeholder stays; use uncompressed/meshopt GLBs
      // (Mint's downloads are uncompressed).
      const url = `${root}${SLOT_FILES[slot]}`;
      const gltf = await loader.loadAsync(url);
      return gltf.scene;
    } catch {
      return null;
    }
  })();
  cache.set(slot, p);
  return p;
}

/** Deep-clone a loaded scene with per-instance materials (per-vehicle char
 *  toggling must not leak between instances sharing one source scene). */
export function cloneModel(src: THREE.Object3D): THREE.Group {
  const c = src.clone(true) as THREE.Group;
  c.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      const m = o.material;
      o.material = Array.isArray(m) ? m.map((x) => x.clone()) : m.clone();
    }
  });
  return c;
}

/** Wrap a cloned scene into the placeholder local frame per `fit`. */
export function fitModel(src: THREE.Object3D, fit: ModelFit): THREE.Group {
  const yawG = new THREE.Group();
  yawG.rotation.y = fit.yaw ?? 0;
  yawG.add(src);
  const box = new THREE.Box3().setFromObject(yawG);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  let s = Infinity;
  if (fit.targetLength && size.z > 0) s = Math.min(s, fit.targetLength / size.z);
  if (fit.targetHeight && size.y > 0) s = Math.min(s, fit.targetHeight / size.y);
  if (fit.maxWidth && size.x > 0) s = Math.min(s, fit.maxWidth / size.x);
  if (fit.maxHeight && size.y > 0) s = Math.min(s, fit.maxHeight / size.y);
  if (!Number.isFinite(s) || s <= 0) s = 1;
  const inner = new THREE.Group();
  inner.position.set(-center.x, fit.centerY ? -center.y : -box.min.y, -center.z);
  inner.add(yawG);
  const scaled = new THREE.Group();
  scaled.scale.setScalar(s);
  scaled.add(inner);
  const wrap = new THREE.Group();
  wrap.add(scaled);
  wrap.position.z = fit.zOffset ?? 0;
  wrap.position.y = fit.yOffset ?? 0;
  const cast = fit.castShadow ?? true;
  const receive = fit.receiveShadow ?? true;
  wrap.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.castShadow = cast;
      o.receiveShadow = receive;
      if (fit.skinBias) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          m.polygonOffset = true;
          m.polygonOffsetFactor = -2;
          m.polygonOffsetUnits = -2;
        }
      }
    }
  });
  return wrap;
}

/**
   * Remove static propeller-blade faces merged into a GLB mesh: triangles
   * facing along ±Z (disc plane) whose centroid sits in a thin slab at a
   * hub's z and in the blade annulus (clear of the spinner cone). Fuselage
   * and wing faces near the hubs have sideways/up normals, so they are
   * untouched. `hubs` are in raw geometry coordinates. Returns faces cut.
   */
export function removeDiscBlades(root: THREE.Object3D, hubs: { x: number; y: number; z: number }[]): number {
  let cut = 0;
  const v = new THREE.Vector3();
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const geo = o.geometry;
    const pos = geo.attributes.position;
    const nor = geo.attributes.normal;
    const idx = geo.index;
    if (!pos || !nor || !idx) return;
    const keep: number[] = [];
    for (let f = 0; f < idx.count; f += 3) {
      const a = idx.getX(f), b = idx.getX(f + 1), c = idx.getX(f + 2);
      v.fromBufferAttribute(pos, a);
      v.fromBufferAttribute(nor, a); // reuse v for first-vertex normal below via nz capture
      const nzAbs = Math.abs(v.z);
      let cx = 0, cy = 0, cz = 0;
      for (const vi of [a, b, c]) {
        v.fromBufferAttribute(pos, vi);
        cx += v.x / 3; cy += v.y / 3; cz += v.z / 3;
      }
      let drop = false;
      if (nzAbs > 0.65) {
        for (const h of hubs) {
          if (Math.abs(cz - h.z) < 0.035) {
            const r = Math.hypot(cx - h.x, cy - h.y);
            if (r > 0.05 && r < 0.14) { drop = true; break; }
          }
        }
      }
      if (drop) cut++;
      else keep.push(a, b, c);
    }
    if (keep.length !== idx.count) geo.setIndex(keep);
  });
  return cut;
}

/** Load → clone → fit a slot asset; null when the slot has no usable file. */
export async function instantiateModel(slot: ModelSlot, fit: ModelFit): Promise<THREE.Group | null> {
  const src = await loadModelAsset(slot);
  return src ? fitModel(cloneModel(src), fit) : null;
}

export interface AttachOpts {
  /** explicit placeholder objects to hide while swapped (default: none) */
  hide?: THREE.Object3D[];
  /** hide every current child of `parent` except those flagged
   *  `userData.keepOnModelSwap` (captured now, at attach time) */
  hideAll?: boolean;
}

/**
 * Attach a slot model under `parent`, hiding the placeholder visuals while
 * the swap is on. The toggle flips visibility only — transforms, colliders
 * and behaviour of the host object are never touched. Resolves silently to
 * the placeholder when the slot file is missing.
 */
export function attachModelSwap(parent: THREE.Object3D, slot: ModelSlot, fit: ModelFit, opts: AttachOpts = {}): Promise<THREE.Group | null> {
  const hideList = opts.hideAll
    ? parent.children.filter((c) => !c.userData.keepOnModelSwap)
    : [...(opts.hide ?? [])];
  const prevVis = new Map<THREE.Object3D, boolean>(hideList.map((o) => [o, o.visible]));
  let wrapper: THREE.Group | null = null;
  const apply = (on: boolean) => {
    const show = on && wrapper !== null;
    if (wrapper) wrapper.visible = show;
    for (const o of hideList) o.visible = show ? false : prevVis.get(o) ?? true;
  };
  registerModelSwapApply(apply);
  let resolveReady: (m: THREE.Group | null) => void = () => undefined;
  const ready = new Promise<THREE.Group | null>((res) => { resolveReady = res; });
  void instantiateModel(slot, fit).then((m) => {
    if (!m) {
      resolveReady(null);
      return;
    }
    wrapper = m;
    parent.add(wrapper);
    apply(swapEnabled);
    resolveReady(wrapper);
  });
  return ready;
}
