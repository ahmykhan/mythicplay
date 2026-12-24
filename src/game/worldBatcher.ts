import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { isSharedGeometry } from "./geometryCache";

/**
 * Static-world batcher: folds every static, non-interactive mesh under the
 * world root into merged chunk meshes keyed by (480 m grid cell, material,
 * interior flag). Interior chunks are returned separately so the caller can
 * hide them beyond 95 m. Dynamic content (doors, elevators, glass pools,
 * the train, vehicles, pickups) is skipped via `userData.dynamic` /
 * `userData.noBatch` markers or by being an InstancedMesh already.
 */

export interface BatchResult {
  /** merged interior-detail meshes (hide beyond ~95 m) */
  interior: THREE.Mesh[];
  /** merged exterior meshes */
  exterior: THREE.Mesh[];
  /** source meshes folded away */
  merged: number;
}

interface Bucket {
  geos: THREE.BufferGeometry[];
  material: THREE.Material;
  castShadow: boolean;
  receiveShadow: boolean;
  interior: boolean;
  /** true while every source carried tier "exterior" (major shell: may cast shadows) */
  exteriorTier: boolean;
  /** world-space bounds accumulator for the merged bounding sphere */
  box: THREE.Box3;
}

function isDynamic(obj: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = obj; o; o = o.parent) {
    if (o.userData.dynamic || o.userData.noBatch) return true;
    if (!o.visible) return true;
  }
  return false;
}

/** Clone `geo` into world space with a normalized attribute set for merging. */
function normalize(geo: THREE.BufferGeometry, matrix: THREE.Matrix4, vertexColors: boolean): THREE.BufferGeometry {
  let g = geo.index ? geo.toNonIndexed() : geo.clone();
  g.applyMatrix4(matrix);
  const pos = g.getAttribute("position");
  const count = pos.count;
  if (!g.getAttribute("normal")) g.computeVertexNormals();
  if (!g.getAttribute("uv")) g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  if (vertexColors) {
    if (!g.getAttribute("color")) {
      const c = new Float32Array(count * 3).fill(1);
      g.setAttribute("color", new THREE.BufferAttribute(c, 3));
    }
  } else if (g.getAttribute("color")) {
    g.deleteAttribute("color");
  }
  // drop anything exotic so mergeGeometries sees a consistent schema
  for (const name of Object.keys(g.attributes)) {
    if (name !== "position" && name !== "normal" && name !== "uv" && name !== "color") g.deleteAttribute(name);
  }
  return g;
}

export interface BatchJob {
  readonly result: BatchResult;
  /** Run until `budgetMs` elapses; returns true when finished. */
  step(budgetMs: number): boolean;
  /** 0..1 completion for loading UI */
  fraction(): number;
}

/**
 * Steppable batcher: the map load driver calls step(12) per frame so the
 * merge work never freezes the page. batchStaticWorld() below is the
 * run-to-completion convenience wrapper used by synchronous builds.
 */
export function createBatchJob(root: THREE.Object3D, chunkSize = 480): BatchJob {
  const result: BatchResult = { interior: [], exterior: [], merged: 0 };
  const buckets = new Map<string, Bucket>();
  const geoOwners = new Map<THREE.BufferGeometry, THREE.Object3D[]>();
  const candidates: THREE.Mesh[] = [];

  root.traverse((o) => {
    if (o instanceof THREE.Mesh && o.geometry) {
      const owners = geoOwners.get(o.geometry) ?? [];
      owners.push(o);
      geoOwners.set(o.geometry, owners);
    }
  });

  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh) || o instanceof THREE.InstancedMesh) return;
    if (o.userData.noBatch || o.userData.chunked) return;
    if (isDynamic(o)) return;
    const mat = o.material as THREE.Material | THREE.Material[];
    if (Array.isArray(mat) || !mat || mat.transparent) return;
    if (!o.geometry.getAttribute("position")) return;
    candidates.push(o);
  });

  let phase = 0; // 0 = folds candidates, 1 = merges buckets, 2 = dispose, 3 = done
  let candIdx = 0;
  const bucketList = () => [...buckets.values()];
  let mergeIdx = 0;
  let merges: Bucket[] = [];

  // Folding is chunked by triangles: whole-map sources (flush buckets,
  // terrain, rail) can carry 100k+ triangles and must not land in one frame.
  interface FoldState {
    mesh: THREE.Mesh;
    baked: THREE.BufferGeometry;
    posA: THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
    norA: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null;
    uvA: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null;
    colA: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null;
    split: Map<string, { p: number[]; n: number[]; u: number[]; c: number[] }>;
    v: number;
    interior: boolean;
    matKey: string;
  }
  let foldState: FoldState | null = null;
  const FOLD_TRIS = 6000;

  /** Start folding a mesh; returns null when the source is unmergeable (left as-is). */
  const foldStart = (mesh: THREE.Mesh): FoldState | null => {
    mesh.updateWorldMatrix(true, false);
    const geo = mesh.geometry!;
    let baked!: THREE.BufferGeometry;
    try {
      baked = normalize(geo, mesh.matrixWorld, !!(mesh.material as THREE.MeshStandardMaterial).vertexColors);
    } catch {
      return null;
    }
    return {
      mesh,
      baked,
      posA: baked.getAttribute("position"),
      norA: baked.getAttribute("normal"),
      uvA: baked.getAttribute("uv"),
      colA: baked.getAttribute("color"),
      split: new Map(),
      v: 0,
      interior: mesh.userData.tier === "interiorDetailChunk",
      matKey: (mesh.material as THREE.Material).uuid,
    };
  };

  /** Fold up to FOLD_TRIS triangles; returns true when the mesh is fully split. */
  const foldChunk = (st: FoldState): boolean => {
    const { posA, norA, uvA, colA, split } = st;
    const maxV = Math.min(posA.count, st.v + FOLD_TRIS * 3);
    for (; st.v < maxV; st.v += 3) {
      const v = st.v;
      const cxw = (posA.getX(v) + posA.getX(v + 1) + posA.getX(v + 2)) / 3;
      const czw = (posA.getZ(v) + posA.getZ(v + 1) + posA.getZ(v + 2)) / 3;
      const key = `${Math.floor(cxw / chunkSize)}|${Math.floor(czw / chunkSize)}`;
      let acc = split.get(key);
      if (!acc) {
        acc = { p: [], n: [], u: [], c: [] };
        split.set(key, acc);
      }
      for (let k = 0; k < 3; k++) {
        const vi = v + k;
        acc.p.push(posA.getX(vi), posA.getY(vi), posA.getZ(vi));
        if (norA) acc.n.push(norA.getX(vi), norA.getY(vi), norA.getZ(vi));
        if (uvA) acc.u.push(uvA.getX(vi), uvA.getY(vi));
        if (colA) acc.c.push(colA.getX(vi), colA.getY(vi), colA.getZ(vi));
      }
    }
    return st.v >= posA.count;
  };

  const foldFinish = (st: FoldState) => {
    const { mesh, baked, split, colA, interior, matKey } = st;
    baked.dispose();
    for (const [cell, acc] of split) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(acc.p, 3));
      if (acc.n.length) g.setAttribute("normal", new THREE.Float32BufferAttribute(acc.n, 3));
      else g.computeVertexNormals();
      if (acc.u.length) g.setAttribute("uv", new THREE.Float32BufferAttribute(acc.u, 2));
      if (colA) g.setAttribute("color", new THREE.Float32BufferAttribute(acc.c, 3));
      g.computeBoundingBox();
      const key = `${cell}|${matKey}|${interior ? 1 : 0}`;
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { geos: [], material: mesh.material as THREE.Material, castShadow: false, receiveShadow: false, interior, box: new THREE.Box3(), exteriorTier: true };
        buckets.set(key, bucket);
      }
      bucket.geos.push(g);
      bucket.castShadow = bucket.castShadow || mesh.castShadow;
      if (mesh.userData.tier !== "exterior") bucket.exteriorTier = false;
      bucket.receiveShadow = bucket.receiveShadow || mesh.receiveShadow;
      bucket.box.union(g.boundingBox!);
    }
    if (mesh.parent) mesh.parent.remove(mesh);
    result.merged++;
  };

  const addBakedMesh = (bucket: Bucket, geo: THREE.BufferGeometry) => {
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, bucket.material);
    mesh.matrixAutoUpdate = false;
    mesh.frustumCulled = true;
    mesh.castShadow = bucket.castShadow;
    mesh.receiveShadow = bucket.receiveShadow;
    mesh.userData.batchCenter = bucket.box.getCenter(new THREE.Vector3());
    mesh.userData.batchRadius = bucket.box.getSize(new THREE.Vector3()).length() / 2;
    if (bucket.interior) mesh.userData.tier = "interiorDetailChunk";
    else if (bucket.exteriorTier) mesh.userData.tier = "exterior";
    root.add(mesh);
    (bucket.interior ? result.interior : result.exterior).push(mesh);
  };

  /** Emit the final mesh(es) for a bucket from `sources`; `merged` null = schema-mismatch fallback. */
  const finishBucket = (bucket: Bucket, merged: THREE.BufferGeometry | null, sources: THREE.BufferGeometry[]) => {
    if (!merged) {
      for (const g of sources) addBakedMesh(bucket, g);
      return;
    }
    for (const g of sources) g.dispose();
    addBakedMesh(bucket, merged);
  };

  const tryMerge = (geos: THREE.BufferGeometry[]): THREE.BufferGeometry | null => {
    try {
      return mergeGeometries(geos, false);
    } catch {
      return null;
    }
  };

  const mergeOne = (bucket: Bucket) => {
    if (bucket.geos.length < 2) {
      // singleton: re-add as a world-baked mesh so removal stays correct
      addBakedMesh(bucket, bucket.geos[0]);
      return;
    }
    finishBucket(bucket, tryMerge(bucket.geos), bucket.geos);
  };

  // Large buckets merge in slices (a single whole-map bucket merge can take
  // ~1 s): fold geos into intermediate parts a chunk at a time so step()
  // can honour its millisecond budget between chunks.
  interface ChunkMerge {
    bucket: Bucket;
    idx: number;
    parts: THREE.BufferGeometry[];
  }
  let chunkMerge: ChunkMerge | null = null;
  const CHUNK_MERGE_MAX = 384;
  const CHUNK_MERGE_STEP = 96;

  /** Advance the merge phase one unit of work. Returns true when a bucket finished. */
  const mergeStep = (): boolean => {
    if (!chunkMerge) {
      const bucket = merges[mergeIdx];
      if (bucket.geos.length <= CHUNK_MERGE_MAX) {
        mergeOne(bucket);
        mergeIdx++;
        return true;
      }
      chunkMerge = { bucket, idx: 0, parts: [] };
      return false;
    }
    const cm = chunkMerge;
    const chunk = cm.bucket.geos.slice(cm.idx, cm.idx + CHUNK_MERGE_STEP);
    cm.idx += chunk.length;
    const part = tryMerge(chunk);
    if (part) {
      cm.parts.push(part);
      for (const g of chunk) g.dispose();
    } else {
      // schema mismatch inside the chunk: keep its geos as individual parts
      cm.parts.push(...chunk);
    }
    if (cm.idx < cm.bucket.geos.length) return false;
    chunkMerge = null;
    mergeIdx++;
    const merged = cm.parts.length === 1 ? cm.parts[0] : tryMerge(cm.parts);
    const sources = merged === cm.parts[0] && cm.parts.length === 1 ? [] : cm.parts;
    finishBucket(cm.bucket, merged, sources);
    return true;
  };

  const disposeOwners = () => {
    // dispose source geometries whose every owner was folded into a bucket
    const batched = new Set<THREE.Object3D>(candidates);
    root.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.InstancedMesh) batched.delete(o);
    });
    for (const [geo, owners] of geoOwners) {
      if (owners.every((o) => batched.has(o)) && !isSharedGeometry(geo)) geo.dispose();
    }
  };

  return {
    result,
    fraction() {
      if (phase >= 3) return 1;
      if (phase === 0) return candidates.length ? (candIdx / candidates.length) * 0.7 : 0;
      if (phase === 1) return 0.7 + (merges.length ? (mergeIdx / merges.length) * 0.3 : 0.3);
      return 0.98;
    },
    step(budgetMs: number) {
      const t0 = performance.now();
      for (;;) {
        if (phase === 0) {
          while (candIdx < candidates.length) {
            if (!foldState) {
              foldState = foldStart(candidates[candIdx]);
              if (!foldState) { candIdx++; continue; }
            }
            if (foldChunk(foldState)) {
              foldFinish(foldState);
              foldState = null;
              candIdx++;
            }
            if (performance.now() - t0 > budgetMs) return false;
          }
          merges = bucketList();
          mergeIdx = 0;
          phase = 1;
        } else if (phase === 1) {
          while (mergeIdx < merges.length) {
            mergeStep();
            if (performance.now() - t0 > budgetMs) return false;
          }
          phase = 2;
        } else if (phase === 2) {
          if (budgetMs > 0 && performance.now() - t0 > budgetMs) return false;
          disposeOwners();
          phase = 3;
          return true;
        } else {
          return true;
        }
      }
    },
  };
}

export function batchStaticWorld(root: THREE.Object3D, chunkSize = 480): BatchResult {
  const job = createBatchJob(root, chunkSize);
  job.step(Infinity);
  return job.result;
}

/** Toggle merged interior chunks by camera distance (call every ~10 frames). */
export function tickInteriorChunks(chunks: THREE.Mesh[], camX: number, camY: number, camZ: number, range = 95): void {
  for (const m of chunks) {
    const c = m.userData.batchCenter as THREE.Vector3 | undefined;
    if (!c) continue;
    const r = (m.userData.batchRadius as number) ?? 0;
    const d = Math.hypot(camX - c.x, camY - c.y, camZ - c.z) - r;
    m.visible = d <= range;
  }
}

/** Post-build diagnostic: the ten heaviest draw/triangle sources + totals. */
export function logPerfAudit(root: THREE.Object3D): void {
  const geos = new Set<object>();
  const texs = new Set<object>();
  let meshes = 0, instanced = 0, points = 0, casters = 0, tris = 0;
  const bySource = new Map<string, { calls: number; tris: number }>();
  const triOf = (g: THREE.BufferGeometry) => (g.index ? g.index.count : g.getAttribute("position").count) / 3;
  root.traverse((o) => {
    if (o instanceof THREE.InstancedMesh) {
      instanced++;
      geos.add(o.geometry);
      const t = triOf(o.geometry) * (o.count || 1);
      tris += t;
      const k = `InstancedMesh:${o.geometry.type}`;
      const e = bySource.get(k) ?? { calls: 0, tris: 0 };
      e.calls++; e.tris += t; bySource.set(k, e);
    } else if (o instanceof THREE.Mesh) {
      meshes++;
      geos.add(o.geometry);
      if (o.castShadow) casters++;
      const t = triOf(o.geometry);
      tris += t;
      const m = o.material as THREE.Material;
      const k = `Mesh:${o.geometry.type}:${m?.type ?? "?"}`;
      const e = bySource.get(k) ?? { calls: 0, tris: 0 };
      e.calls++; e.tris += t; bySource.set(k, e);
    } else if (o instanceof THREE.Points) {
      points++;
    }
    const m = (o as THREE.Mesh).material as THREE.Material | undefined;
    if (m) for (const x of Array.isArray(m) ? m : [m]) if (x?.map) texs.add(x.map);
  });
  const top = [...bySource.entries()].sort((a, b) => b[1].tris - a[1].tris).slice(0, 10);
  console.log(
    `[PERF AUDIT] meshes=${meshes} instanced=${instanced} points=${points} casters=${casters} tris=${Math.round(tris)} GEO=${geos.size} TEX=${texs.size}`,
  );
  for (const [k, v] of top) console.log(`[PERF AUDIT]   ${k} calls=${v.calls} tris=${Math.round(v.tris)}`);
}

const _perfProjection = new THREE.Matrix4();
const _perfFrustum = new THREE.Frustum();
const _perfSphere = new THREE.Sphere();

/** One-shot live scene report for the ten largest visible draw/triangle sources. */
export function logLivePerfAudit(scene: THREE.Scene, camera: THREE.Camera, renderer: THREE.WebGLRenderer): void {
  scene.updateMatrixWorld(true);
  camera.updateMatrixWorld(true);
  _perfProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  _perfFrustum.setFromProjectionMatrix(_perfProjection);

  const geometries = new Set<THREE.BufferGeometry>();
  const textures = new Set<THREE.Texture>();
  const offenders: { name: string; calls: number; triangles: number }[] = [];
  let meshes = 0, instanced = 0, casters = 0;

  const addMaterialTextures = (material: THREE.Material | THREE.Material[]) => {
    for (const mat of Array.isArray(material) ? material : [material]) {
      for (const value of Object.values(mat)) if (value instanceof THREE.Texture) textures.add(value);
    }
  };
  const visit = (object: THREE.Object3D, parentVisible: boolean) => {
    if (!parentVisible || !object.visible) return;
    if (object instanceof THREE.Mesh) {
      meshes++;
      if (object instanceof THREE.InstancedMesh) instanced++;
      if (object.castShadow) casters++;
      geometries.add(object.geometry);
      addMaterialTextures(object.material);

      const geometry = object.geometry;
      const position = geometry.getAttribute("position");
      const total = geometry.index?.count ?? position?.count ?? 0;
      const drawStart = Math.max(0, geometry.drawRange.start);
      const drawEnd = Math.min(total, Number.isFinite(geometry.drawRange.count) ? drawStart + geometry.drawRange.count : total);
      let triangles = 0;
      let calls = 0;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      if (Array.isArray(object.material)) {
        for (const group of geometry.groups) {
          const material = materials[group.materialIndex];
          const start = Math.max(drawStart, group.start);
          const end = Math.min(drawEnd, group.start + group.count);
          if (material?.visible && end > start) {
            calls++;
            triangles += Math.floor((end - start) / 3);
          }
        }
      } else if (object.material.visible && drawEnd > drawStart) {
        calls = 1;
        triangles = Math.floor((drawEnd - drawStart) / 3);
      }
      if (object instanceof THREE.InstancedMesh) triangles *= object.count;

      let inFrustum = !object.frustumCulled;
      if (!inFrustum) {
        if (object instanceof THREE.InstancedMesh) {
          object.computeBoundingSphere();
          if (object.boundingSphere) _perfSphere.copy(object.boundingSphere).applyMatrix4(object.matrixWorld);
          else inFrustum = true;
        } else {
          if (!geometry.boundingSphere) geometry.computeBoundingSphere();
          if (geometry.boundingSphere) _perfSphere.copy(geometry.boundingSphere).applyMatrix4(object.matrixWorld);
          else inFrustum = true;
        }
        if (!inFrustum) inFrustum = _perfFrustum.intersectsSphere(_perfSphere);
      }
      if (inFrustum && calls > 0) {
        offenders.push({
          name: object.name || `${object.type}:${geometry.type}:${object.uuid.slice(0, 8)}`,
          calls,
          triangles,
        });
      }
    }
    for (const child of object.children) visit(child, true);
  };
  visit(scene, true);

  offenders.sort((a, b) => b.calls - a.calls || b.triangles - a.triangles);
  const gpu = renderer.info.memory;
  console.log(
    `[PERF] Mesh=${meshes} InstancedMesh=${instanced} castShadow=${casters} ` +
    `GEO=${geometries.size} (GPU ${gpu.geometries}) TEX=${textures.size} (GPU ${gpu.textures})`,
  );
  console.log("[PERF] Top 10 objects in camera frustum (draw calls, triangles):");
  for (const item of offenders.slice(0, 10)) {
    console.log(`[PERF] ${item.name} calls=${item.calls} tris=${Math.round(item.triangles)}`);
  }
}
