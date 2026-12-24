import * as THREE from "three";
import { isSharedGeometry } from "./geometryCache";

/**
 * Spatial performance engine for large maps (KRASNOV VALLEY, 1200×1200 m):
 *
 * - {@link SpatialGrid}: 2D uniform spatial hash grid. Every static collider
 *   (door/window frame/floor/stair/fence/prop) is inserted once and queried
 *   in O(1)-ish nearby-cell time instead of scanning the whole collider list,
 *   which keeps movement, vehicle, bot-AI and bullet-raycast broadphases fast
 *   at 5,000+ colliders. Cell size defaults to 40 m for the large map; the
 *   compact island keeps its historical 24 m cells (identical results, the
 *   cell size only changes bucket granularity).
 * - {@link ChunkCuller}: two-tier detail culling. Per-POI merged exterior
 *   chunks stay visible out to the 550 m aerial haze line; interior
 *   micro-detail groups (`interiorDetailChunk`) switch off beyond 110 m.
 * - {@link InstancedPropRegistry}: batches repeated props (containers,
 *   guardrail posts, lane dashes…) into one InstancedMesh draw call per type.
 */

/** Default spatial-hash cell edge (metres) for large maps. */
export const SPATIAL_CELL = 40;
/** Exterior POI chunks fade out at the aerial haze line. */
export const EXTERIOR_CULL_DIST = 550;
/** Interior micro-detail chunks are culled beyond this distance. */
export const INTERIOR_DETAIL_CULL_DIST = 110;

export interface SpatialBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/**
 * Uniform 2D hash grid over items with axis-aligned XZ bounds. Items are
 * inserted into every cell their bounds cover (same broadphase semantics the
 * island world has always used); queries return the union of the buckets
 * overlapped by the query rectangle — a superset of the exact overlaps, so
 * callers keep their narrowphase checks.
 */
export class SpatialGrid<T> {
  private readonly buckets = new Map<number, T[]>();
  private readonly boundsOf: (item: T) => SpatialBounds;
  readonly cellSize: number;
  private count = 0;

  constructor(cellSize: number, boundsOf: (item: T) => SpatialBounds) {
    this.cellSize = cellSize;
    this.boundsOf = boundsOf;
  }

  get size(): number {
    return this.count;
  }

  /** number of occupied hash cells (diagnostics/reporting) */
  get bucketCount(): number {
    return this.buckets.size;
  }

  clear(): void {
    this.buckets.clear();
    this.count = 0;
  }

  private cellLo(v: number): number {
    return Math.floor(v / this.cellSize);
  }

  insert(item: T): void {
    const b = this.boundsOf(item);
    const cx0 = this.cellLo(b.minX), cx1 = this.cellLo(b.maxX);
    const cz0 = this.cellLo(b.minZ), cz1 = this.cellLo(b.maxZ);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const key = cx * 4096 + cz;
        let bucket = this.buckets.get(key);
        if (!bucket) this.buckets.set(key, (bucket = []));
        if (!bucket.includes(item)) bucket.push(item);
      }
    }
    this.count++;
  }

  /** Add every item registered in the cells overlapped by the rect to `out`. */
  queryRect(x0: number, z0: number, x1: number, z1: number, out: Set<T>): void {
    const cx0 = this.cellLo(Math.min(x0, x1)), cx1 = this.cellLo(Math.max(x0, x1));
    const cz0 = this.cellLo(Math.min(z0, z1)), cz1 = this.cellLo(Math.max(z0, z1));
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const bucket = this.buckets.get(cx * 4096 + cz);
        if (bucket) for (const item of bucket) out.add(item);
      }
    }
  }

  /** Nearby items within `radius` metres of (x, z) — the O(1) local query. */
  queryNearby(x: number, z: number, radius: number, out: Set<T>): void {
    this.queryRect(x - radius, z - radius, x + radius, z + radius, out);
  }
}

export type ChunkTier = "exterior" | "interiorDetailChunk";

interface ChunkEntry {
  obj: THREE.Object3D;
  tier: ChunkTier;
  x: number;
  z: number;
  radius: number;
}

/**
 * Distance-tiered visibility for merged map chunks. Exterior POI chunks are
 * hidden past the 550 m haze line; interior micro-detail chunks (furniture,
 * clutter) past 110 m. Toggling `visible` is free — no geometry work, and
 * three.js skips hidden subtrees entirely. A small hysteresis band stops
 * boundary flicker while flying.
 */
export class ChunkCuller {
  private readonly entries: ChunkEntry[] = [];
  private readonly exteriorDist = EXTERIOR_CULL_DIST;
  private readonly interiorDist = INTERIOR_DETAIL_CULL_DIST;

  register(obj: THREE.Object3D, tier: ChunkTier, x: number, z: number, radius: number): void {
    this.entries.push({ obj, tier, x, z, radius });
  }

  get size(): number {
    return this.entries.length;
  }

  clear(): void {
    this.entries.length = 0;
  }

  update(camX: number, camZ: number): void {
    for (const e of this.entries) {
      const d = Math.hypot(camX - e.x, camZ - e.z) - e.radius;
      const limit = e.tier === "exterior" ? this.exteriorDist : this.interiorDist;
      const band = limit * 0.08;
      const want = e.obj.visible ? d <= limit + band : d <= limit - band;
      if (want !== e.obj.visible) e.obj.visible = want;
    }
  }
}

interface PropType {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  matrices: THREE.Matrix4[];
  colors: THREE.Color[];
  mesh: THREE.InstancedMesh | null;
  /** per-instance (chunk mesh, local slot) built by build(), for zeroInstance after chunking */
  loc: { mesh: THREE.InstancedMesh; idx: number }[];
}

/**
 * Batching registry for repeated props: register a geometry/material pair
 * once per prop kind ("container", "guardPost", "dash"…), then add instances
 * with `addInstancedProp`. `build` emits exactly one InstancedMesh (one draw
 * call) per type.
 */
export class InstancedPropRegistry {
  private readonly types = new Map<string, PropType>();

  registerType(name: string, geometry: THREE.BufferGeometry, material: THREE.Material): void {
    if (this.types.has(name)) return;
    this.types.set(name, { geometry, material, matrices: [], colors: [], mesh: null, loc: [] });
  }

  /** Returns the new instance index (for later per-instance edits, e.g. hiding a blown barrel). */
  addInstancedProp(type: string, matrix: THREE.Matrix4, color?: THREE.Color): number {
    const t = this.types.get(type);
    if (!t) throw new Error(`InstancedPropRegistry: unregistered prop type "${type}"`);
    t.matrices.push(matrix.clone());
    if (color) t.colors.push(color.clone());
    return t.matrices.length - 1;
  }

  /** Zero-scale one instance (exploded barrel, wreck husk swap): it vanishes from the draw. */
  zeroInstance(type: string, idx: number): void {
    const t = this.types.get(type);
    if (!t || idx < 0 || idx >= t.matrices.length) return;
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    t.matrices[idx] = zero;
    const at = t.loc[idx];
    if (at) {
      at.mesh.setMatrixAt(at.idx, zero);
      at.mesh.instanceMatrix.needsUpdate = true;
    } else if (t.mesh) {
      t.mesh.setMatrixAt(idx, zero);
      t.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  /** The built mesh for a type (null before build() or when unused). */
  meshOf(type: string): THREE.InstancedMesh | null {
    return this.types.get(type)?.mesh ?? null;
  }

  hasType(type: string): boolean {
    return this.types.has(type);
  }

  instanceCount(type: string): number {
    return this.types.get(type)?.matrices.length ?? 0;
  }

  get typeCount(): number {
    return this.types.size;
  }

  build(parent: THREE.Object3D, chunkSize = 180): void {
    for (const t of this.types.values()) {
      if (t.mesh || t.matrices.length === 0) continue;
      // One InstancedMesh per 180 m cell so frustum culling applies per chunk
      // (a single whole-map pool is submitted every frame regardless of view).
      const cells = new Map<string, number[]>();
      t.matrices.forEach((m, i) => {
        const key = `${Math.floor(m.elements[12] / chunkSize)}|${Math.floor(m.elements[14] / chunkSize)}`;
        const list = cells.get(key) ?? [];
        list.push(i);
        cells.set(key, list);
      });
      t.loc = new Array(t.matrices.length);
      let first: THREE.InstancedMesh | null = null;
      for (const idxs of cells.values()) {
        const mesh = new THREE.InstancedMesh(t.geometry, t.material, idxs.length);
        idxs.forEach((gi, li) => {
          mesh.setMatrixAt(li, t.matrices[gi]);
          t.loc[gi] = { mesh, idx: li };
          if (t.colors.length === t.matrices.length && t.colors[gi]) mesh.setColorAt(li, t.colors[gi]);
        });
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.instanceMatrix.needsUpdate = true;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.frustumCulled = true;
        mesh.computeBoundingSphere();
        parent.add(mesh);
        first ??= mesh;
      }
      t.mesh = first;
    }
  }

  /** Release the registry-owned geometries/materials (meshes live in the world group). */
  dispose(): void {
    for (const t of this.types.values()) {
      if (!isSharedGeometry(t.geometry)) t.geometry.dispose();
      t.material.dispose();
      t.mesh = null;
      t.loc = [];
    }
    this.types.clear();
  }
}

/**
 * Dispose every geometry/material under `root` (used when a map is unloaded
 * so switching maps leaks no GPU resources). Shared, cached textures are
 * deliberately kept: `material.dispose()` never touches its maps, and the
 * texture cache serves the next map.
 */
export function disposeObject(root: THREE.Object3D): void {
  root.traverse((o) => {
    if (o instanceof THREE.InstancedMesh) {
      if (o.geometry && !isSharedGeometry(o.geometry)) o.geometry.dispose();
      const mat = o.material as THREE.Material | THREE.Material[];
      if (Array.isArray(mat)) for (const m of mat) m.dispose();
      else mat?.dispose();
      o.dispose();
    } else if (o instanceof THREE.Mesh) {
      if (o.geometry && !isSharedGeometry(o.geometry)) o.geometry.dispose();
      const mat = o.material as THREE.Material | THREE.Material[];
      if (Array.isArray(mat)) for (const m of mat) m.dispose();
      else mat?.dispose();
    } else if (o instanceof THREE.Points) {
      o.geometry?.dispose();
      (o.material as THREE.Material)?.dispose();
    }
  });
}

