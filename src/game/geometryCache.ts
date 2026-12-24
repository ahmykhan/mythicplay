import * as THREE from "three";

const geometries = new Map<string, THREE.BufferGeometry>();
const shared = new WeakSet<THREE.BufferGeometry>();

export function getSharedGeometry(key: string, create: () => THREE.BufferGeometry): THREE.BufferGeometry {
  let geometry = geometries.get(key);
  if (!geometry) {
    geometry = create();
    geometries.set(key, geometry);
    shared.add(geometry);
  }
  return geometry;
}

export function cacheSharedGeometry(key: string, geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const cached = geometries.get(key);
  if (cached) {
    geometry.dispose();
    return cached;
  }
  geometries.set(key, geometry);
  shared.add(geometry);
  return geometry;
}

export function markSharedGeometry<T extends THREE.BufferGeometry>(geometry: T): T {
  shared.add(geometry);
  return geometry;
}

export function isSharedGeometry(geometry: THREE.BufferGeometry): boolean {
  return shared.has(geometry);
}
