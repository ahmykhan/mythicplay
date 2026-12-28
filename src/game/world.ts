import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Theme } from "./config";
import {
  box, merge, paint,
  wreckSedanGeo, wreckTruckGeo, wreckVanGeo, forkliftGeo, dumpsterGeo, palletGeo, spoolGeo,
  transformerGeo, streetlightGeo, powerPoleGeo, trafficLightGeo, hydrantGeo, coneGeo, barrelGeo,
  hvacGeo, ductGeo, waterTankGeo, dishGeo, sandbagGeo, jerseyGeo, boomGateGeo, drainpipeGeo,
  birchGeo, bushGeo, rockGeo, tuftGeo,
} from "./models";
import * as Tex from "./textures";
import { cacheSharedGeometry, getSharedGeometry } from "./geometryCache";
import { buildZiplines, type BalloonState, type ZipAnchor } from "./ziplines";
import { buildRailWorld, railMapPoints, raycastTrainCars, RailPath, STATION_POS, type TrainSim } from "./train";
import { TAU, clamp, damp, fbm, hash2, lerp, mulberry32, pick, smoothstep } from "./utils";
import { mapDef, type MapDef, type MapId } from "./mapDef";
import { krasnovRawHeight, riverInfo, RIVER_SAMPLES, KRASNOV_ROAD_LINES, type BridgeDef } from "./maps/krasnovValley";
import { ChunkCuller, InstancedPropRegistry, SpatialGrid, disposeObject, type ChunkTier } from "./spatialWorld";
import { createBatchJob, logPerfAudit, tickInteriorChunks, type BatchJob, type BatchResult } from "./worldBatcher";
import { Elevator, type ElevatorOpts } from "./elevators";
import { instantiateModel, registerModelSwapApply } from "./modelAssets";

// Per-map dimensions: the World constructor rewrites these from its MapDef
// before building anything (Sector 04 values are the defaults below). Only
// one World is ever live at a time — the engine disposes the old map before
// constructing the new one — so module-level lets are safe here, and every
// importer of PLAY_RADIUS/WATER_Y observes the active map via live bindings.
export let HALF = 300;
let CELL = 2;
let N = (HALF * 2) / CELL;
export let PLAY_RADIUS = 255;
export let WATER_Y = -1.35;
let MASK = HALF * 2;
export const SHOWCASE = { x: -14, z: -30 };

/** One schedulable chunk of the map build (async loader yields between steps). */
export interface WorldBuildStep {
  label: string;
  /** relative share of total build weight, for loading progress */
  weight: number;
  run: () => void;
}

export type Collider =
  | { t: "box"; minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number; bullet?: boolean }
  | { t: "cyl"; x: number; z: number; r: number; minY: number; maxY: number; bullet?: boolean }
  | RampCollider;

/** Sloped solid (stairs, ramps, canal banks): height lerps y0->y1 along `along` from min to max. */
export interface RampCollider {
  t: "ramp";
  minX: number; maxX: number; minZ: number; maxZ: number;
  minY: number; maxY: number;
  y0: number; y1: number;
  along: "x" | "z";
  bullet?: boolean;
}

export function rampHeight(c: RampCollider, x: number, z: number) {
  const lo = c.along === "x" ? c.minX : c.minZ;
  const hi = c.along === "x" ? c.maxX : c.maxZ;
  const a = c.along === "x" ? x : z;
  const t = clamp((a - lo) / Math.max(1e-6, hi - lo), 0, 1);
  return c.y0 + (c.y1 - c.y0) * t;
}

/** Spatial hash cell size (metres) for collider broadphase queries. */
let GRID_CELL = 24;

/** A rectangular hole punched through a wall run: centre offset `at`, width `w`, sill/head heights. */
export interface WallOp {
  at: number; w: number; y0: number; y1: number;
  /** hinged steel slab instead of tactical wood */
  steel?: boolean;
  /** two leaves meeting at the centre (grand entrances) */
  double?: boolean;
  /** leave the opening bare (workshop / garage bays) */
  noDoor?: boolean;
}
/** Exterior/interior doorway: 1.6m wide, 2.45m tall, from the floor up. */
const doorOp = (at: number, y: number, steel = false): WallOp => ({ at, w: 1.6, y0: y, y1: y + 2.45, steel });
/** Long horizontal framed window: 2.6m wide, sill 0.95m, head 2.30m (1.35m tall), vaultable. */
const winOp = (at: number, y: number): WallOp => ({ at, w: 1.4, y0: y + 0.75, y1: y + 2.45 });

export type DoorState = "closed" | "ajar" | "open" | "broken";

export interface Door {
  /** opening centre on the wall line */
  x: number;
  z: number;
  open: boolean;
  amount: number;
  /** full-open swing (signed); inward sign stored in inAngle */
  angle: number;
  inAngle: number;
  /** hinge pivot group; rotation.y = baseYaw + ang */
  group: THREE.Group;
  baseYaw: number;
  collider: Extract<Collider, { t: "box" }>;
  mesh: THREE.Mesh;
  steel: boolean;
  hp: number;
  maxHp: number;
  cracked: boolean;
  state: DoorState;
  ang: number;
  angVel: number;
  bashT: number;
  /** hinge shudder impulse 0..1 from bullet/blast hits */
  shake: number;
  /** paired leaf index for double doors, else -1 */
  partner: number;
  baseY: number;
  along: "x" | "z";
  leafW: number;
  leafH: number;
  /** bullet-hole scorch decals parented to the slab (ring of last 3) */
  scorch: THREE.Mesh[];
  scorchIdx: number;
}

export interface Ladder {
  x: number; z: number; y0: number; y1: number;
  /** outward normal from the wall face */
  nx: number; nz: number;
}

const DOOR_OPEN_ANG = 1.658; // 95°: full F-press swing
const DOOR_BASH_ANG = 2.007; // 115°: sprint-bash fling
const DOOR_COLLIDER_OFF = 0.4363; // 25°: a leaf stops blocking past this swing
const DOOR_WOOD_HP = 110;
const DOOR_STEEL_HP = 240;
const doorMat = new THREE.MeshLambertMaterial({ vertexColors: true });
const mullionMat = new THREE.MeshStandardMaterial({ color: 0x2c2c30, roughness: 0.55, metalness: 0.35 });
const scorchGeo = new THREE.PlaneGeometry(0.14, 0.14);
const scorchMat = new THREE.MeshBasicMaterial({
  color: 0x100c08, transparent: true, opacity: 0.85, depthWrite: false,
  polygonOffset: true, polygonOffsetFactor: -2,
});
const doorGeoCache = new Map<string, THREE.BufferGeometry>();

/**
 * Door leaf geometry in hinge space: hinge at the origin, slab extends +X,
 * rises 0..h, thickness centred on z=0. Recessed panels, kick plates, lever
 * handles, latch and hinge barrels are baked in as vertex-coloured boxes.
 * The cracked variant adds fracture streaks, an impact blotch and splinters.
 */
function doorSlabGeometry(steel: boolean, cracked: boolean, w: number, h: number) {
  const key = `${steel ? "s" : "w"}${cracked ? "c" : "i"}:${w.toFixed(2)}x${h.toFixed(2)}`;
  let g = doorGeoCache.get(key);
  if (g) return g;
  const slabC = steel ? 0x5f686f : 0x8a6844;
  const panelC = steel ? 0x495057 : 0x75573a;
  const kickC = steel ? 0x394048 : 0x4a3a28;
  const dark = 0x23252a;
  const parts = [
    box(w, h, 0.08, slabC, [w / 2, h / 2, 0]),
    box(w * 0.06, h * 0.86, 0.02, panelC, [w / 2, h / 2, 0.048]),
    box(w * 0.06, h * 0.86, 0.02, panelC, [w / 2, h / 2, -0.048]),
    box(w * 0.62, h * 0.3, 0.018, panelC, [w / 2, h * 0.28, 0.048]),
    box(w * 0.62, h * 0.3, 0.018, panelC, [w / 2, h * 0.28, -0.048]),
    box(w * 0.62, h * 0.3, 0.018, panelC, [w / 2, h * 0.68, 0.048]),
    box(w * 0.62, h * 0.3, 0.018, panelC, [w / 2, h * 0.68, -0.048]),
    box(w * 0.9, 0.2, 0.02, kickC, [w / 2, 0.15, 0.048]),
    box(w * 0.9, 0.2, 0.02, kickC, [w / 2, 0.15, -0.048]),
    // lever handles both faces + latch edge
    box(0.05, 0.19, 0.02, dark, [w - 0.14, 1.02, 0.05]),
    box(0.05, 0.19, 0.02, dark, [w - 0.14, 1.02, -0.05]),
    box(0.035, 0.035, 0.06, dark, [w - 0.14, 1.04, 0.07]),
    box(0.035, 0.035, 0.06, dark, [w - 0.14, 1.04, -0.07]),
    box(0.17, 0.035, 0.035, dark, [w - 0.21, 1.06, 0.095], [0, 0, 0.18]),
    box(0.17, 0.035, 0.035, dark, [w - 0.21, 1.06, -0.095], [0, 0, 0.18]),
    box(0.03, 0.13, 0.09, 0x2c2e33, [w - 0.015, 1.02, 0]),
    // hinge barrels on the pivot edge
    box(0.07, 0.17, 0.11, dark, [0.03, h * 0.22, 0]),
    box(0.07, 0.17, 0.11, dark, [0.03, h * 0.8, 0]),
  ];
  if (cracked) {
    const crackC = steel ? 0x22262c : 0x2a1f14;
    const blotchC = steel ? 0x3d434b : 0x66492c;
    parts.push(
      box(w * 0.34, h * 0.22, 0.012, blotchC, [w * 0.55, h * 0.46, 0.052], [0, 0, 0.4]),
      box(w * 0.34, h * 0.22, 0.012, blotchC, [w * 0.55, h * 0.46, -0.052], [0, 0, 0.4]),
      box(0.028, h * 0.42, 0.012, crackC, [w * 0.42, h * 0.52, 0.054], [0, 0, 0.5]),
      box(0.028, h * 0.34, 0.012, crackC, [w * 0.42, h * 0.52, -0.054], [0, 0, 0.5]),
      box(0.022, h * 0.3, 0.012, crackC, [w * 0.66, h * 0.34, 0.054], [0, 0, -0.65]),
      box(0.022, h * 0.26, 0.012, crackC, [w * 0.3, h * 0.68, 0.054], [0, 0, 0.9]),
      // the leaf has shifted on its hinges: top corner dropped and split
      box(w * 0.3, h * 0.16, 0.084, slabC, [w * 0.84, h * 0.93, 0], [0, 0, -0.07]),
    );
    if (steel) {
      parts.push(box(0.2, 0.26, 0.03, 0x495057, [w * 0.82, 0.14, 0.05], [0.55, 0, 0.2]));
    } else {
      parts.push(
        box(0.035, 0.26, 0.035, 0xa3805c, [w * 0.45, 0.04, 0], [0, 0, 0.85]),
        box(0.03, 0.2, 0.03, 0x8a6844, [w * 0.62, 0.03, 0.01], [0, 0, -0.7]),
        box(0.03, 0.17, 0.03, 0x75573a, [w * 0.78, 0.05, -0.01], [0, 0, 1.1]),
      );
    }
  }
  g = cacheSharedGeometry(`world:door:${key}`, merge(parts));
  doorGeoCache.set(key, g);
  return g;
}

export type GlassStage = "intact" | "cracked" | "broken";

/** A breakable glass pane set into a window opening. `axis` is the wall run direction. */
export interface GlassPane {
  x: number; y: number; z: number; w: number; h: number; axis: "x" | "z";
  /** thickness of the wall the pane is set into */
  thick: number;
  /** intact → cracked (spiderweb, still blocks at 85%) → broken (jagged teeth rim only) */
  stage: GlassStage;
  /** skylight panes tilt flat around X; 0 = vertical window pane */
  rx: number;
  /** 180 m cell key ("cx|cz") selecting which glass pools own this pane */
  cell: string;
  /** local slot inside its cell's glass pools */
  slot: number;
}

/** tinted fog colour deep inside the gas (kept readable to ~15m by the near/far squeeze) */
const GAS_FOG_COLOR = new THREE.Color(0x6d7a22);
const glassTmpM = new THREE.Matrix4();

export interface Poi {
  name: string;
  x: number;
  z: number;
  r: number;
  h: number;
}

export interface Footprint {
  x: number;
  z: number;
  w: number;
  d: number;
  color: number;
  house: boolean;
}

/** A glowing supply crate placed by the POI builders; Pickups renders and opens it. */
export interface LootCrateSpot {
  x: number;
  y: number;
  z: number;
  gold: boolean;
  /** facing yaw (0/+z, PI/-z, +/-PI/2 sides): the lid hinge sits opposite, loot arcs toward it */
  yaw: number;
}

type Side = "N" | "S" | "E" | "W";

/** `h` overrides the flattened pad height (mountain summit) */
const POI_DEFS: { name: string; x: number; z: number; r: number; h?: number }[] = [
  { name: "OVERLOOK RIDGE", x: -165, z: -158, r: 46, h: 31 },
  { name: "IRONWORKS", x: -198, z: 78, r: 44 },
  { name: "THE ACADEMY", x: 155, z: -65, r: 40 },
  { name: "DOWNTOWN", x: -45, z: 150, r: 42 },
  { name: "THE RUINS", x: 175, z: 138, r: 40 },
  { name: "FUEL STOP", x: 12, z: 228, r: 20 },
  { name: "OLD FARM", x: -172, z: 162, r: 24 },
  { name: "EAST VILLAS", x: 218, z: 28, r: 24 },
  { name: "CROSSROADS", x: 0, z: 8, r: 16 },
  { name: "TRAIN STATION", x: -52, z: -50, r: 28, h: 1.2 },
];

/** Ring road through every POI (angular order) plus spokes into Crossroads. */
function sector04Roads(): [number, number, number, number][] {
  const hub = POI_DEFS.find((p) => p.name === "CROSSROADS")!;
  const ring = POI_DEFS.filter((p) => p !== hub).sort(
    (a, b) => Math.atan2(a.z - hub.z, a.x - hub.x) - Math.atan2(b.z - hub.z, b.x - hub.x),
  );
  const segs: [number, number, number, number][] = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    segs.push([a.x, a.z, b.x, b.z], [a.x, a.z, hub.x, hub.z]);
  }
  return segs;
}

/** Active map's road segments (hero routes for distance tests, crossings, minimap). */
let ROADS: [number, number, number, number][] = sector04Roads();

function roadDistance(x: number, z: number) {
  let best = 1e9;
  for (const [ax, az, bx, bz] of ROADS) {
    const dx = bx - ax;
    const dz = bz - az;
    const t = clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz), 0, 1);
    const px = ax + dx * t - x;
    const pz = az + dz * t - z;
    const d = px * px + pz * pz;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

/**
 * Mountain massifs built from ridged multifractal noise (1-|noise| crests) so the
 * slopes break into rocky spurs and gullies instead of one smooth dome: the NW
 * summit massif, a SW shoulder, and a lower eastern highland.
 */
const ridgeHeight = (x: number, z: number) => {
  const dx = x + 165;
  const dz = z + 158;
  const run = dx + dz < 0 ? 105 : 165;
  const d = Math.hypot(dx, dz);
  const d2 = Math.hypot(x + 222, z + 98);
  const d3 = Math.hypot(x - 235, z + 150);
  const fall = 1 - smoothstep(38, run, d);
  const sh = 1 - smoothstep(18, 88, d2);
  const eh = 1 - smoothstep(15, 95, d3);
  if (fall <= 0 && sh <= 0 && eh <= 0) return 0;
  const rn = clamp(1 - Math.abs(2 * fbm(x * 0.011 + 3.1, z * 0.011 + 8.4, 4) - 1), 0, 1);
  const rn2 = fbm(x * 0.03 + 1.7, z * 0.03 + 5.2, 3);
  const crest = Math.pow(rn, 1.7) * 0.8 + rn2 * 0.35;
  return 31 * fall * (0.42 + 0.9 * crest) + 13 * sh * (0.45 + 0.75 * crest) + 15 * eh * (0.4 + 0.8 * crest);
};

/** Dry canal running north-south at x=20, filled to causeways at the five bridge crossings. */
export const CANAL_X = 20;
const BRIDGE_Z = [-95, -40, 10, 95, 175];
const canalCut = (x: number, z: number) => {
  const depth = 4.2 * (1 - smoothstep(4.5, 11, Math.abs(x - CANAL_X)));
  if (depth <= 0) return 0;
  let bd = 1e9;
  for (const bz of BRIDGE_Z) bd = Math.min(bd, Math.hypot(x - CANAL_X, z - bz));
  return depth * smoothstep(9, 20, bd);
};

/** Cliff waterfall chute on the Ridge SE slope: lip -> plunge pool -> stream. */
export const FALLS_LIP = { x: -97, y: 22.6, z: -89 };
export const FALLS_POOL = { x: -80, y: 6.35, z: -73 }; // y = water surface
export const FALLS_STREAM_Y = 6.35;
const FALLS_SEG = [
  { x: FALLS_LIP.x, y: FALLS_LIP.y, z: FALLS_LIP.z },
  { x: -80, y: 5.6, z: -73 },
  { x: -70, y: 3.4, z: -64 },
  { x: -61, y: 1.3, z: -55 },
];
/** Nearest point on the falls polyline: carved-bed height + distance to it. */
function fallsProfile(x: number, z: number) {
  let bestD = 1e9;
  let bestY = 0;
  let bestSeg = 0;
  for (let i = 0; i < FALLS_SEG.length - 1; i++) {
    const a = FALLS_SEG[i];
    const b = FALLS_SEG[i + 1];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len2 = dx * dx + dz * dz || 1e-6;
    let t = ((x - a.x) * dx + (z - a.z) * dz) / len2;
    t = clamp(t, 0, 1);
    const px = a.x + dx * t;
    const pz = a.z + dz * t;
    const d = Math.hypot(x - px, z - pz);
    if (d < bestD) {
      bestD = d;
      // first leg is the cliff face: near-vertical drop just below the lip
      const shaped = i === 0 ? smoothstep(0.03, 0.42, t) : t;
      bestY = a.y + (b.y - a.y) * shaped;
      bestSeg = i;
    }
  }
  return { y: bestY, d: bestD, seg: bestSeg };
}

/** Bank height at a bridge crossing (natural terrain just west of the cut), cached. */
const bridgeBankCache = new Map<number, number>();
const bridgeBankH = (zb: number) => {
  let v = bridgeBankCache.get(zb);
  if (v === undefined) bridgeBankCache.set(zb, (v = (fbm((CANAL_X - 13) * 0.026 + 11.3, zb * 0.026 + 4.7, 4) - 0.5) * 9 + 0.9 + ridgeHeight(CANAL_X - 13, zb)));
  return v;
};

const baseHeight = (x: number, z: number) =>
  (fbm(x * 0.026 + 11.3, z * 0.026 + 4.7, 4) - 0.5) * 9 + 0.9 + ridgeHeight(x, z);

const tmpColor = new THREE.Color();
const TMP_Y = new THREE.Vector3(0, 1, 0);

export class World {
  readonly group = new THREE.Group();
  readonly mapId: MapId;
  private modelAccents: THREE.Group | null = null;
  readonly def: MapDef;
  /** world half-extent (mirrors the module HALF the builders read) */
  readonly half: number;
  /** 2-tier chunk visibility: exterior to 550 m, interior detail to 110 m (Krasnov) */
  readonly chunkCuller = new ChunkCuller();
  private batches: BatchResult = { interior: [], exterior: [], merged: 0 };
  /** async-build state: the constructor either runs every step at once
   *  (audits/tests) or stops after metadata and lets the engine drive
   *  stepBuild() slices from the rAF loop (boot + map switches). */
  private built = false;
  private heightsDone = false;
  private sceneRef: THREE.Scene | null = null;
  private buildCache: WorldBuildStep[] | null = null;
  private buildIdx = 0;
  private buildDoneWeight = 0;
  private buildWeightTotal = 1;
  private batchJob: BatchJob | null = null;
  private frameNo = 0;
  /** repeated-prop instancing (containers, guardrail posts, lane dashes) */
  readonly propRegistry = new InstancedPropRegistry();
  /** Explosive red fuel barrels (world-space centres; index = networked barrel id). */
  readonly explosiveBarrels: { x: number; y: number; z: number; alive: boolean; type: string; idx: number }[] = [];
  /** Per-type instanced dressing counts (perf audit / F3 reporting). */
  readonly dressingCounts: Record<string, number> = {};
  private dust: THREE.Points | null = null;
  private dustOff: Float32Array | null = null;
  private kvStencilN = 0;
  /** working elevators (Krasnov tall buildings; empty on Sector 04) */
  readonly elevators: Elevator[] = [];
  /** meshes toggled by the aviation-beacon blink in update() */
  private readonly blinkers: THREE.Object3D[] = [];
  private supplyN = 0;
  private kvBuildingCount = 0;
  private curChunk = "";
  private curTier: ChunkTier = "exterior";
  private readonly extraScrollTexs: { tex: THREE.Texture; speed: number }[] = [];
  /** bridge deck-top heights keyed "x,z" — the road-ribbon builder lifts onto decks */
  private readonly bridgeDecks = new Map<string, number>();
  readonly colliders: Collider[] = [];
  /** Live-mutated colliders (door leaves, elevator cabs): kept out of the static
   *  merged set and its census, but inserted into the same spatial grid. */
  readonly dynColliders: Collider[] = [];
  /** traversal anchors (ascenders/ziplines/balloons) built after the POI structures */
  zips: ZipAnchor[] = [];
  /** live balloon HP/redeploy state, indexed by balloon ordinal (host-owned, mirrored to clients) */
  balloons: BalloonState[] = [];
  readonly doors: Door[] = [];
  /** Doorway keep-clear portals (registered by spawnDoorOpening): no static
   *  collider may intrude on the zone — opening width + 1.0 m, 2.6 m deep
   *  (front and behind the leaf line), 2.8 m tall. The wall band ±0.26 m
   *  around the portal plane is exempt so jambs and wall runs never flag. */
  readonly doorPortals: { x: number; z: number; along: "x" | "z"; w: number; y0: number; thick: number }[] = [];
  /** Authoritative pre-merge audit (finalizeColliders): static colliders found
   *  inside a portal keep-clear zone, with the portal they block. Must be
   *  empty on both maps — audits assert this. */
  readonly doorwayBlockers: { x: number; y: number; z: number; px: number; pz: number; along: "x" | "z"; py0: number; dx: number; dy: number; dz: number; structural: boolean }[] = [];
  /** Build-time guard hits (block/addRamp placed inside a registered portal). */
  doorwayWarns = 0;
  /** Portal intrusions by load-bearing shell pieces (walls, partitions, stair
   *  ramps) — architecture, not props; counted for visibility, never removed. */
  doorwayStructural = 0;
  /** breakable window panes: no movement collider (body/bullet/throwable checks shatter them) */
  readonly glass: GlassPane[] = [];
  /** Climbable facade ladders (mantle onto the roof from the ground). */
  readonly ladders: Ladder[] = [];
  /** stair endpoints for bot floor routing: bottom and top of every flight, in build order */
  readonly stairNodes: { x: number; y: number; z: number }[] = [];
  private grid!: SpatialGrid<Collider>;
  private gridReady = false;
  private indexedStatic = 0;
  private indexedDyn = 0;

  /** Insert not-yet-indexed colliders into the spatial grid (build-time scatter
   *  checks like isBlocked then query neighbours instead of scanning every
   *  collider). finalizeColliders() re-indexes from scratch after merging. */
  private indexCollidersSoFar() {
    for (let i = this.indexedStatic; i < this.colliders.length; i++) this.grid.insert(this.colliders[i]);
    for (let i = this.indexedDyn; i < this.dynColliders.length; i++) this.grid.insert(this.dynColliders[i]);
    this.indexedStatic = this.colliders.length;
    this.indexedDyn = this.dynColliders.length;
    this.gridReady = true;
  }
  private readonly querySet = new Set<Collider>();
  readonly pois: Poi[];
  /** rail loop spline + smoothed grades (built by train.ts during construction) */
  railPath!: RailPath;
  /** true once railPath exists (async builds: set by the rail step) */
  railReady = false;
  /** live moving-consist sim consulted by raycastHit (set by the engine) */
  trainSimRef: TrainSim | null = null;
  /** road×rail level crossings at grade (s = arc index along the loop) */
  readonly crossings: { x: number; y: number; z: number; s: number; yaw: number; roadYaw: number }[] = [];
  /** flashing-lamp material pairs per crossing (animated by the engine) */
  readonly crossingUnits: { x: number; y: number; z: number; s: number; a: THREE.MeshBasicMaterial; b: THREE.MeshBasicMaterial }[] = [];
  /** per-sample flags: deck rides >2.2 m over natural ground (open bridge spans) */
  private railOpenSpan = new Uint8Array(0);
  /** spatial buckets of rail samples for ballast-height queries */
  private readonly railBuckets = new Map<number, number[]>();
  readonly lootSpots: THREE.Vector3[] = [];
  readonly lootCrates: LootCrateSpot[] = [];
  mapCanvas!: HTMLCanvasElement;
  private readonly heights: Float32Array;
  private readonly mask: Uint8Array;
  private readonly buckets = new Map<string, THREE.BufferGeometry[]>();
  private readonly poiFlushBuckets = new Map<string, { geos: THREE.BufferGeometry[]; materials: THREE.Material[] }>();
  private readonly glassGeo = new THREE.PlaneGeometry(1, 1);
  private glassCellPools = new Map<string, {
    intact: THREE.InstancedMesh;
    cracks: THREE.InstancedMesh[];
    teeth: THREE.InstancedMesh;
    cross: THREE.InstancedMesh[];
  }>();
  private readonly glassIntactTex = Tex.glassIntactTexture();
  private readonly glassTeethTex = Tex.glassTeethTexture();
  private readonly glassCrackTexs: THREE.Texture[] = [
    Tex.glassCrackTexture(0.5, 0.5, 1337),
    Tex.glassCrackTexture(0.5, 0.5, 4242),
    Tex.glassCrackTexture(0.3, 0.75, 777),
    Tex.glassCrackTexture(0.7, 0.3, 31337),
    Tex.glassCrackTexture(0.25, 0.5, 2026),
    Tex.glassCrackTexture(0.75, 0.5, 555),
  ];
  private readonly footprints: Footprint[] = [];
  private readonly treeDots: [number, number][] = [];
  private grass!: THREE.InstancedMesh;
  /** animated scenic water: falls sheets, pool, stream, fountain jets/mist */
  private fallsTexA?: THREE.CanvasTexture;
  private fallsTexB?: THREE.CanvasTexture;
  private streamTex?: THREE.CanvasTexture;
  private poolTex?: THREE.CanvasTexture;
  private poolMesh?: THREE.Mesh;
  private readonly fallsMist: { s: THREE.Sprite; x: number; y: number; z: number; p: number }[] = [];
  private readonly fountainMist: { s: THREE.Sprite; x: number; y: number; z: number; p: number }[] = [];
  private fountainTex?: THREE.CanvasTexture;
  private fountainJets?: { pts: THREE.Points; vel: Float32Array; org: Float32Array; seed: Float32Array; life: Float32Array; count: number };
  readonly fountainPos = new THREE.Vector3();
  private grassRadius = 28;
  private grassKey = "";
  private sky!: THREE.Mesh;
  private water!: THREE.Mesh;
  // planar water reflection (HalfFloat target + mirrored virtual camera)
  private waterTier: "high" | "medium" | "low" = "high";
  private reflRT: THREE.WebGLRenderTarget | null = null;
  private readonly reflCamera = new THREE.PerspectiveCamera();
  private readonly reflMatrix = new THREE.Matrix4();
  private reflFrame = 0;
  private readonly _reflSize = new THREE.Vector2();
  private readonly _rwPos = new THREE.Vector3();
  private readonly _rwLook = new THREE.Vector3();
  private readonly _rwUp = new THREE.Vector3();
  private readonly _rwFwd = new THREE.Vector3();
  private readonly _rwPlane = new THREE.Plane();
  private readonly _rwQ = new THREE.Vector4();
  private readonly _rwProjInv = new THREE.Matrix4();
  private readonly _rwN = new THREE.Vector3();
  private readonly _rwP = new THREE.Vector3();
  private readonly clouds: THREE.Sprite[] = [];
  private readonly smoke: { s: THREE.Sprite; x: number; y: number; z: number; p: number }[] = [];
  private readonly sun = new THREE.DirectionalLight(0xffffff, 2.5);
  private readonly hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1);
  private readonly sunDir = new THREE.Vector3(0.4, 0.8, 0.3).normalize();
  private readonly fog = new THREE.Fog(0xbbccdd, 170, 640);
  private readonly fogColorBase = new THREE.Color(0xbbccdd);
  private gasFogTarget = 0;
  private gasFogCur = 0;
  private readonly skyUniforms = {
    top: { value: new THREE.Color(0x3d7ccc) },
    horizon: { value: new THREE.Color(0xbdd6ea) },
    sunColor: { value: new THREE.Color(0xfff0d2) },
    sunDir: { value: new THREE.Vector3(0, 1, 0) },
  };
  private time = 0;
  private fogNear = 170;
  private fogFar = 230;
  /** active smoke clouds: they block line of sight */
  readonly smokes: { x: number; y: number; z: number; r: number; until: number }[] = [];

  constructor(scene: THREE.Scene, mapId: MapId = "sector04", opts: { deferred?: boolean } = {}) {
    this.mapId = mapId;
    this.def = mapDef(mapId);
    // rewrite the module dimensions for this map BEFORE any allocation/build
    HALF = this.def.half;
    CELL = this.def.cell;
    N = (HALF * 2) / CELL;
    PLAY_RADIUS = this.def.playRadius;
    WATER_Y = this.def.waterY;
    MASK = HALF * 2;
    GRID_CELL = this.def.gridCell;
    ROADS = this.mapId === "krasnov_valley" ? [...this.def.roadSegs!] : sector04Roads();
    this.half = HALF;
    this.heights = new Float32Array((N + 1) * (N + 1));
    this.mask = new Uint8Array(MASK * MASK);
    this.grid = new SpatialGrid<Collider>(GRID_CELL, (c) => {
      const [x0, z0, x1, z1] = this.colliderBounds(c);
      return { minX: x0, minZ: z0, maxX: x1, maxZ: z1 };
    });
    this.fogNear = this.def.fogNear;
    this.fogFar = this.def.fogFar;
    this.fogColorBase.setHex(this.def.fogColor);
    this.fog.color.setHex(this.def.fogColor);
    this.pois =
      this.mapId === "krasnov_valley"
        ? this.def.pois!.map((p) => ({ ...p }))
        : POI_DEFS.map((p) => ({ ...p, h: p.h ?? clamp(baseHeight(p.x, p.z), 0.4, 1.8) }));
    this.sceneRef = scene;
    scene.fog = this.fog;
    if (opts.deferred) {
      // metadata only (POIs, fog, grid): getHeight() falls back to the
      // analytic field until the height bands land. The engine drives the
      // remaining steps with stepBuild() slices so boot never blocks.
      this.buildSteps();
      return;
    }
    this.stepBuild(Infinity);
  }

  /** True once every build step (incl. the static batch) has run and the
   *  group is attached to the scene. Gameplay systems must wait for this. */
  isBuilt(): boolean {
    return this.built;
  }

  private static readonly BATCH_WEIGHT = 500;

  /** The full build as an ordered step list (shared by sync + async paths). */
  private buildSteps(): WorldBuildStep[] {
    if (this.buildCache) return this.buildCache;
    const steps: WorldBuildStep[] = [];
    // heightfield bands first: the rail path grades against the full field,
    // and terrain/structures/vegetation all sample it afterwards
    const rows = N + 1;
    const bands = 10;
    for (let b = 0; b < bands; b++) {
      const j0 = Math.floor((b * rows) / bands);
      const j1 = Math.floor(((b + 1) * rows) / bands);
      steps.push({ label: "SURVEYING TERRAIN", weight: 40, run: () => this.buildHeightsRange(j0, j1) });
    }
    steps.push({
      label: "GRADING THE RAIL LOOP",
      weight: 120,
      run: () => {
        const stCtrl = this.def.railStationCtrl;
        const stAnchor: [number, number] =
          stCtrl !== undefined ? this.def.railCtrl![stCtrl] : [STATION_POS.x, STATION_POS.z];
        this.railPath = new RailPath(
          (x, z) => this.getHeight(x, z),
          this.getHeight(stAnchor[0], stAnchor[1]) + 0.42,
          this.def.railCtrl,
          this.def.railStationCtrl,
        );
        this.buildRailIndex();
        this.gradeRailCorridor();
        this.buildCrossings();
        this.railReady = true;
      },
    });
    steps.push({ label: "RAISING THE ISLAND", weight: 180, run: () => this.buildTerrain() });
    steps.push(...this.structureSteps());
    steps.push({
      label: "LAYING TRACK & ZIPLINES",
      weight: 200,
      run: () => {
        buildRailWorld(this, this.railPath);
        this.zips = buildZiplines(this);
        this.indexCollidersSoFar();
      },
    });
    steps.push(...this.flushSteps());
    for (const vs of this.vegetationSteps()) {
      steps.push({ label: vs.label, weight: vs.weight, run: vs.run });
    }
    steps.push({ label: "SCATTERING GROUND COVER", weight: 120, run: () => { this.buildMask(); this.buildGrass(); } });
    steps.push({ label: "RAISING SKY & LIGHTS", weight: 120, run: () => { this.buildBackdrop(); this.buildLights(); } });
    steps.push({ label: "KINDLING SIGNAL FIRES", weight: 60, run: () => { this.buildSmoke(); this.buildDust(); } });
    steps.push({ label: "LOCKING COLLIDERS", weight: 120, run: () => this.finalizeColliders() });
    steps.push({ label: "PLANTING MODEL ACCENTS", weight: 8, run: () => this.buildModelAccents() });
    steps.push({ label: "GLAZING WINDOWS", weight: 160, run: () => this.buildGlassInstances() });
    {
      const S = HALF * 2;
      const stepPx = this.mapId === "krasnov_valley" ? 3 : 2;
      const mapBands = 24;
      for (let b = 0; b < mapBands; b++) {
        const v0 = Math.floor((Math.floor((b * S) / mapBands) / stepPx)) * stepPx;
        const v1 = b === mapBands - 1 ? S : Math.floor((Math.floor(((b + 1) * S) / mapBands) / stepPx)) * stepPx;
        steps.push({
          label: "PAINTING THE STRATEGIC MAP",
          weight: 32,
          run: () => { this.mapBandV0 = v0; this.mapBandV1 = v1; this.mapCanvas = this.buildMap(); },
        });
      }
    }
    this.buildWeightTotal = steps.reduce((a, st) => a + st.weight, 0) + World.BATCH_WEIGHT;
    this.buildCache = steps;
    return steps;
  }

  /**
   * Run build steps until `budgetMs` elapses (steps are atomic; the batch
   * phase is sliced internally). Returns true when the world is complete.
   * `onProgress` receives the current step label + weighted fraction.
   */
  stepBuild(budgetMs: number, onProgress?: (label: string, fraction: number) => void): boolean {
    if (this.built) return true;
    const steps = this.buildSteps();
    const t0 = performance.now();
    while (this.buildIdx < steps.length) {
      const step = steps[this.buildIdx];
      onProgress?.(step.label, this.buildDoneWeight / this.buildWeightTotal);
      step.run();
      this.buildDoneWeight += step.weight;
      this.buildIdx++;
      this.indexCollidersSoFar();
      if (performance.now() - t0 > budgetMs) {
        const next = steps[this.buildIdx];
        onProgress?.(next ? next.label : "MERGING STATIC GEOMETRY", this.buildDoneWeight / this.buildWeightTotal);
        return false;
      }
    }
    this.batchJob ??= createBatchJob(this.group);
    const remaining = Math.max(0, budgetMs - (performance.now() - t0));
    const done = this.batchJob.step(remaining);
    onProgress?.(
      "MERGING STATIC GEOMETRY",
      Math.min(1, (this.buildDoneWeight + World.BATCH_WEIGHT * this.batchJob.fraction()) / this.buildWeightTotal),
    );
    if (!done) return false;
    this.batches = this.batchJob.result;
    this.finishBuild();
    return true;
  }

  private finishBuild() {
    if (this.built) return;
    this.trimShadowCasters();
    logPerfAudit(this.group);
    this.sceneRef?.add(this.group);
    if (this.sceneRef) this.sceneRef.fog = this.fog;
    this.built = true;
  }

  /**
   * Unload this map: detach the whole world group and release every GPU
   * geometry/material it owns (shared cached textures survive for the next
   * map). The engine calls this before constructing the replacement map so
   * switching maps leaks nothing.
   */
  dispose(scene: THREE.Scene) {
    scene.remove(this.group);
    disposeObject(this.group);
    this.propRegistry.dispose();
    this.chunkCuller.clear();
    this.grid.clear();
    this.colliders.length = 0;
    this.dynColliders.length = 0;
  }

  /* ------------------------------------------------------------------ terrain */

  private rawHeight(x: number, z: number) {
    if (this.mapId === "krasnov_valley") return krasnovRawHeight(x, z, this.def.pois!);
    let h = baseHeight(x, z);
    // canal profile: sunken bed with raised levee banks, faded out at crossings
    const cdx = Math.abs(x - CANAL_X);
    if (cdx < 16) {
      let bd = 1e9;
      for (const bz of BRIDGE_Z) bd = Math.min(bd, Math.abs(z - bz));
      const fade = smoothstep(9, 18, bd);
      if (fade > 0) {
        const bed = -5.4 * (1 - smoothstep(4.5, 7.5, cdx));
        const levee = 1.9 * Math.exp(-((cdx - 8) * (cdx - 8)) / 8) * smoothstep(3.5, 6, cdx);
        h += (bed + levee) * fade;
      }
    }
    for (const p of this.pois) {
      const w = 1 - smoothstep(p.r * 0.92, p.r + 11, Math.hypot(x - p.x, z - p.z));
      if (w > 0) h = lerp(h, p.h, w);
    }
    const s = 1 - smoothstep(4, 14, Math.hypot(x - SHOWCASE.x, z - SHOWCASE.z));
    if (s > 0) h = lerp(h, this.pois.find((p) => p.name === "CROSSROADS")!.h, s);
    // waterfall chute: carved rocky slot from the ridge lip to the plunge
    // pool, then a shallow stream bed easing toward the station basin
    {
      const fp = fallsProfile(x, z);
      if (fp.d < 9) {
        const w = 1 - smoothstep(3.1, 8.2, fp.d);
        if (w > 0) h = lerp(h, fp.y, w);
      }
    }
    // bridge causeways: a level shelf at bank height carries each road/deck
    // across the canal, so approaches and decks always meet flush
    for (const bz of BRIDGE_Z) {
      const dzb = Math.abs(z - bz);
      if (dzb < 10) {
        const w = (1 - smoothstep(5, 11, dzb)) * (1 - smoothstep(12, 22, Math.abs(x - CANAL_X)));
        if (w > 0) h = lerp(h, bridgeBankH(bz), w);
      }
    }
    const r0 = Math.hypot(x, z);
    const shoreT = smoothstep(PLAY_RADIUS + 14, HALF - 6, r0);
    // keep the playable island dry: soft-clamp terrain above the water plane
    // (the canal bed sits BELOW it, so the channel carries real river water)
    const cut = canalCut(x, z);
    const floorY = lerp(lerp(-0.72, -2.15, clamp(cut / 4.2, 0, 1)), -6, shoreT);
    h = floorY + 0.4 * Math.log1p(Math.exp((h - floorY) / 0.4));
    // beach ring stays dry to just past the play radius, then drops to the seabed
    return lerp(h, -4.5, smoothstep(PLAY_RADIUS + 16, HALF - 6, r0));
  }

  /** Heightfield fill for rows [j0, j1) — split into band steps for async builds. */
  private buildHeightsRange(j0: number, j1: number) {
    for (let j = j0; j < j1; j++) {
      for (let i = 0; i <= N; i++) {
        this.heights[j * (N + 1) + i] = this.rawHeight(-HALF + i * CELL, -HALF + j * CELL);
      }
    }
    if (j1 === N + 1) this.heightsDone = true; // last band (or full-range call) landed
  }

  /**
   * Rail-corridor terrain grading (single source of truth, shared by the
   * terrain mesh and ground collision because both read this grid): within
   * 5 m of the centreline the earth locks to railY − 0.18 — flush under the
   * gravel ballast, so no hill or slope can ever poke through the track or
   * the train; 5–14 m smoothstep-blends back into natural terrain. Open
   * bridge spans (river/ravine) are exempt: there the deck rides above on
   * truss spans and piers with the ravine left open below.
   */
  private gradeRailCorridor() {
    const pts = this.railPath.pts;
    const CELLB = 14;
    const buckets = new Map<number, number[]>();
    const bkey = (cx: number, cz: number) => (cx + 64) * 128 + (cz + 64);
    for (let i = 0; i < pts.length; i++) {
      const k = bkey(Math.floor(pts[i].x / CELLB), Math.floor(pts[i].z / CELLB));
      let arr = buckets.get(k);
      if (!arr) { arr = []; buckets.set(k, arr); }
      arr.push(i);
    }
    // exemption is per-sample: only where the deck genuinely rides >2.2 m
    // over natural ground (open ravine/river spans) does the earth stay open
    // below; everywhere else (incl. levee crests the smoothed deck cuts
    // through) the corridor still grades flush under the ballast
    const openSpan = this.railOpenSpan;
    for (let j = 0; j <= N; j++) {
      for (let i = 0; i <= N; i++) {
        const x = -HALF + i * CELL, z = -HALF + j * CELL;
        const cx = Math.floor(x / CELLB), cz = Math.floor(z / CELLB);
        let best = Infinity, bestIdx = -1;
        for (let bx = cx - 1; bx <= cx + 1; bx++) {
          for (let bz = cz - 1; bz <= cz + 1; bz++) {
            const arr = buckets.get(bkey(bx, bz));
            if (!arr) continue;
            for (const idx of arr) {
              const dx = pts[idx].x - x, dz = pts[idx].z - z;
              const d2 = dx * dx + dz * dz;
              if (d2 < best) { best = d2; bestIdx = idx; }
            }
          }
        }
        if (bestIdx < 0 || best > 196) continue;
        if (openSpan[bestIdx]) continue;
        const target = pts[bestIdx].y - 0.18;
        const k = j * (N + 1) + i;
        const d = Math.sqrt(best);
        if (d <= 5) this.heights[k] = target;
        else this.heights[k] = lerp(target, this.heights[k], smoothstep(5, 14, d));
      }
    }
  }

  /** Per-sample open-span flags + spatial buckets for ballast queries. */
  private buildRailIndex() {
    const pts = this.railPath.pts;
    this.railOpenSpan = new Uint8Array(pts.length);
    for (let i = 0; i < pts.length; i++) {
      if (pts[i].y - this.rawHeight(pts[i].x, pts[i].z) > 2.2) this.railOpenSpan[i] = 1;
      const k = (Math.floor(pts[i].x / 14) + 64) * 128 + (Math.floor(pts[i].z / 14) + 64);
      let arr = this.railBuckets.get(k);
      if (!arr) { arr = []; this.railBuckets.set(k, arr); }
      arr.push(i);
    }
  }

  /**
   * Ballast running-surface height at (x,z) for vehicle wheel probes: the
   * gravel bed top (railY − 0.05) inside the corridor, blending down to the
   * graded terrain across the shoulder (3.2–6.5 m). −Infinity off-corridor
   * and over open bridge spans (vehicles pass freely underneath there).
   * Decorative rails/ties carry no colliders — tracks are pure drivable
   * terrain height through this blend, so crossings never snag a chassis.
   */
  railBallastHeight(x: number, z: number): number {
    const pts = this.railPath.pts;
    const cx = Math.floor(x / 14), cz = Math.floor(z / 14);
    let best = Infinity, bestIdx = -1;
    for (let bx = cx - 1; bx <= cx + 1; bx++) {
      for (let bz = cz - 1; bz <= cz + 1; bz++) {
        const arr = this.railBuckets.get((bx + 64) * 128 + (bz + 64));
        if (!arr) continue;
        for (const idx of arr) {
          if (this.railOpenSpan[idx]) continue;
          const dx = pts[idx].x - x, dz = pts[idx].z - z;
          const d2 = dx * dx + dz * dz;
          if (d2 < best) { best = d2; bestIdx = idx; }
        }
      }
    }
    if (bestIdx < 0) return -Infinity;
    const d = Math.sqrt(best);
    if (d > 6.5) return -Infinity;
    const top = pts[bestIdx].y - 0.05;
    if (d <= 3.2) return top;
    return lerp(top, this.getHeight(x, z), smoothstep(3.2, 6.5, d));
  }

  /** Road×rail intersections at grade: rail samples within road width whose
   *  deck is not on an open bridge span, clustered into crossings. */
  private buildCrossings() {
    const pts = this.railPath.pts;
    let run: number[] = [];
    const flush = () => {
      if (!run.length) return;
      const mid = run[run.length >> 1];
      const p = pts[mid];
      let best = Infinity, ryaw = 0;
      for (const [ax, az, bx, bz] of ROADS) {
        const dx = bx - ax, dz = bz - az;
        const t = clamp(((p.x - ax) * dx + (p.z - az) * dz) / (dx * dx + dz * dz), 0, 1);
        const px = ax + dx * t - p.x, pz = az + dz * t - p.z;
        const d = px * px + pz * pz;
        if (d < best) { best = d; ryaw = Math.atan2(dx, dz); }
      }
      const f: { x: number; y: number; z: number; yaw: number; pitch: number } = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
      this.railPath.frameAt(mid, f);
      this.crossings.push({ x: p.x, y: p.y, z: p.z, s: mid, yaw: f.yaw, roadYaw: ryaw });
      run = [];
    };
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (!this.railOpenSpan[i] && roadDistance(p.x, p.z) < 3.4) run.push(i);
      else if (run.length && i - run[run.length - 1] > 6) flush();
    }
    flush();
  }

  /** Exact height of the rendered terrain mesh at (x, z). */
  getHeight(x: number, z: number) {
    // async builds: until the height bands land, sample the analytic field
    // directly (menu/showcase placement only; builders run after the bands)
    if (!this.heightsDone) return this.rawHeight(x, z);
    const gx = clamp((x + HALF) / CELL, 0, N - 0.001);
    const gz = clamp((z + HALF) / CELL, 0, N - 0.001);
    const i = gx | 0;
    const j = gz | 0;
    const u = gx - i;
    const v = gz - j;
    const row = j * (N + 1) + i;
    const h10 = this.heights[row + 1];
    const h01 = this.heights[row + N + 1];
    if (u + v <= 1) {
      const h00 = this.heights[row];
      return h00 + u * (h10 - h00) + v * (h01 - h00);
    }
    const h11 = this.heights[row + N + 2];
    return h11 + (1 - u) * (h01 - h11) + (1 - v) * (h10 - h11);
  }

  /**
   * Water depth at (x,z) for a body whose feet are at feetY: the global sea
   * plane, the falls plunge pool, or the stream ribbon — whichever surface
   * is local. 0 on dry land. Drives wading speed dips + splash steps.
   */
  wadeDepth(x: number, z: number, feetY: number) {
    let depth = WATER_Y - feetY;
    if (this.mapId === "krasnov_valley") return Math.max(0, depth);
    const dp = Math.hypot(x - FALLS_POOL.x, z - FALLS_POOL.z);
    if (dp < 6.4) depth = Math.max(depth, FALLS_POOL.y - feetY);
    else {
      const fp = fallsProfile(x, z);
      if (fp.d < 2.6 && fp.seg >= 1) depth = Math.max(depth, fp.y + 0.42 - feetY);
    }
    return Math.max(0, depth);
  }

  private groundColor(x: number, z: number, h: number, out: THREE.Color, slope = 0) {
    const n1 = fbm(x * 0.07, z * 0.07, 3);
    const n2 = fbm(x * 0.018 + 31, z * 0.018 - 12, 3);
    out.setHex(0x546d2e).lerp(tmpColor.setHex(0x7c9142), smoothstep(0.35, 0.65, n1));
    out.lerp(tmpColor.setHex(0xab9856), smoothstep(0.5, 0.68, n2));
    for (const p of this.pois) {
      const d = Math.hypot(x - p.x, z - p.z);
      if (d < p.r) out.lerp(tmpColor.setHex(0x8f8257), (1 - smoothstep(p.r * 0.35, p.r, d)) * n1);
    }
    const rd = roadDistance(x, z) + (n1 - 0.5) * 2.8;
    const roadW = this.mapId === "krasnov_valley" ? [5.2, 8.4] : [1.4, 3.0];
    out.lerp(tmpColor.setHex(0x9c805c), 1 - smoothstep(roadW[0], roadW[1], rd));
    out.lerp(tmpColor.setHex(0xc6b17c), 1 - smoothstep(-1.0, -0.35, h));
    // exposed rock on steep faces (ridge spurs, canal walls) and high scree
    const rockAmt = clamp(smoothstep(0.4, 0.95, slope) + smoothstep(23, 38, h) * 0.5, 0, 1);
    if (rockAmt > 0) out.lerp(tmpColor.setHex(0x7e7668), rockAmt * 0.85);
    // concrete canal bed and walls, darkening to wet mud below the waterline
    let cut = canalCut(x, z);
    if (this.mapId === "krasnov_valley") {
      const [rd2] = riverInfo(x, z);
      cut = rd2 < 9 ? (1 - smoothstep(4, 9, rd2)) * 3 : 0;
    }
    if (cut > 0.3) out.lerp(tmpColor.setHex(0x8f8b82), clamp(cut / 3, 0, 1) * 0.8);
    if (h < WATER_Y + 0.3) out.lerp(tmpColor.setHex(0x4e5a44), clamp((WATER_Y + 0.3 - h) / 0.9, 0, 0.85));
    return out;
  }

  private buildTerrain() {
    // mesh resolution is visual only; getHeight() samples the full analytic
    // heightfield, so lowering this never changes gameplay underfoot
    const M = this.mapId === "sector04" ? 128 : 160;
    const step = (HALF * 2) / M;
    const count = (M + 1) * (M + 1);
    const pos = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    const uv = new Float32Array(count * 2);
    const c = new THREE.Color();
    for (let j = 0; j <= M; j++) {
      for (let i = 0; i <= M; i++) {
        const k = j * (M + 1) + i;
        const x = -HALF + i * step;
        const z = -HALF + j * step;
        const h = this.getHeight(x, z);
        pos.set([x, h, z], k * 3);
        uv.set([x / 7, z / 7], k * 2);
        const slope = Math.hypot(
          (this.getHeight(x + step, z) - this.getHeight(x - step, z)) / (step * 2),
          (this.getHeight(x, z + step) - this.getHeight(x, z - step)) / (step * 2),
        );
        this.groundColor(x, z, h, c, slope).multiplyScalar(0.92 + hash2(i, j) * 0.18);
        col.set([c.r, c.g, c.b], k * 3);
      }
    }
    const index: number[] = [];
    for (let j = 0; j < M; j++) {
      for (let i = 0; i < M; i++) {
        const a = j * (M + 1) + i;
        const d = a + M + 1;
        index.push(a, d, a + 1, a + 1, d, d + 1);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    geo.setIndex(index);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true, map: Tex.groundTexture() }));
    mesh.receiveShadow = true;
    mesh.userData.noBatch = true;
    this.group.add(mesh);
  }

  /* --------------------------------------------------------------- structures */

  /**
   * Merge-bucket key. Sector 04 merges by material only; Krasnov additionally
   * splits by the POI chunk + detail tier currently being built so each POI's
   * exterior merges into its own cullable chunk (interior micro-detail gets
   * the 110 m tier).
   */
  private bucketKey(bucket: string): string {
    return this.mapId === "krasnov_valley" ? `${bucket}|${this.curChunk}|${this.curTier}` : bucket;
  }

  private add(bucket: string, geo: THREE.BufferGeometry) {
    const key = this.bucketKey(bucket);
    let list = this.buckets.get(key);
    if (!list) this.buckets.set(key, (list = []));
    list.push(geo);
  }

  private boxGeo(w: number, h: number, d: number, uvScale: number) {
    const g = new THREE.BoxGeometry(w, h, d);
    const uv = g.attributes.uv as THREE.BufferAttribute;
    const dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
    for (let f = 0; f < 6; f++) {
      for (let k = 0; k < 4; k++) {
        const i = f * 4 + k;
        uv.setXY(i, (uv.getX(i) * dims[f][0]) / uvScale, (uv.getY(i) * dims[f][1]) / uvScale);
      }
    }
    return g;
  }

  /** First registered door portal whose keep-clear zone the AABB intrudes on. */
  private portalHit(minX: number, maxX: number, minY: number, maxY: number, minZ: number, maxZ: number) {
    for (const p of this.doorPortals) {
      // floor/landing tolerance (colliders topping out at the threshold) and
      // overhead exemption (lintels / ceilings wholly above the door head
      // cannot obstruct the passage; player capsule is 1.8 m)
      if (maxY <= p.y0 + 0.2 || minY >= p.y0 + 2.4) continue;
      const hw = p.w / 2 + 0.5 - 0.02; // 2 cm shrink: boundary-touching counts as clear
      const band = p.thick / 2 + 0.12; // wall + trim band stays exempt
      const reach = 1.28;
      if (p.along === "x") {
        if (maxX <= p.x - hw || minX >= p.x + hw) continue;
        if ((minZ < p.z + reach && maxZ > p.z + band) || (maxZ > p.z - reach && minZ < p.z - band)) return p;
      } else {
        if (maxZ <= p.z - hw || minZ >= p.z + hw) continue;
        if ((minX < p.x + reach && maxX > p.x + band) || (maxX > p.x - reach && minX < p.x - band)) return p;
      }
    }
    return null;
  }

  /** Cylinder-aware portal test: circle vs the two keep-clear lobes either
   *  side of the wall band (mirrors portalHit's zones and y exemptions). */
  private portalHitCyl(cx: number, cz: number, r: number, minY: number, maxY: number) {
    for (const p of this.doorPortals) {
      if (maxY <= p.y0 + 0.2 || minY >= p.y0 + 2.4) continue;
      const hw = p.w / 2 + 0.5 - 0.02;
      const band = p.thick / 2 + 0.12;
      const reach = 1.28;
      const lobes: [number, number, number, number][] = p.along === "x"
        ? [[p.x - hw, p.x + hw, p.z + band, p.z + reach], [p.x - hw, p.x + hw, p.z - reach, p.z - band]]
        : [[p.x + band, p.x + reach, p.z - hw, p.z + hw], [p.x - reach, p.x - band, p.z - hw, p.z + hw]];
      for (const [x0, x1, z0, z1] of lobes) {
        const qx = Math.max(x0, Math.min(x1, cx));
        const qz = Math.max(z0, Math.min(z1, cz));
        if ((qx - cx) ** 2 + (qz - cz) ** 2 < r * r) return p;
      }
    }
    return null;
  }

  /** Load-bearing shell piece vs a movable prop: walls, partitions, lintels,
   *  railings, floor/roof plates and whole building masses may sit inside a
   *  portal side margin without obstructing the passage; crates, dumpsters,
   *  platforms (< 8 m plates), pillars and barriers may not. */
  private wallLike(dx: number, dy: number, dz: number) {
    const lo = Math.min(dx, dz), hi = Math.max(dx, dz);
    if (lo <= 0.2 && hi >= 0.9) return true; // wall / partition / lintel / railing runs
    if (lo <= 0.5 && hi >= 0.9 && dy >= 1.6) return true; // full-height wall stacks
    if (dy <= 0.35 && dx >= 8 && dz >= 8) return true; // floor / roof plates
    if (dx >= 10 && dz >= 10) return true; // whole building masses
    return false;
  }

  private portalWarn(kind: string, cx: number, cy: number, cz: number, p: { x: number; z: number }) {
    this.doorwayWarns++;
    if (this.doorwayWarns <= 40) {
      console.warn(`[doorway] ${kind} at (${cx.toFixed(1)}, ${cy.toFixed(1)}, ${cz.toFixed(1)}) blocks door portal (${p.x.toFixed(1)}, ${p.z.toFixed(1)}) - move the prop or the door`);
    }
  }

  /**
   * Doorway clearance guard: a prop-classified block that intrudes on a door
   * portal keep-clear zone is slid along the wall (or away from the doorway)
   * to the nearest spot clear of every portal — the mesh and its collider
   * move together, deterministically, so all peers agree. Returns the new
   * centre, or null when the spot is boxed in (finalize audit then flags it
   * for a manual fix). Structural shell pieces never reach here.
   */
  /** True when an AABB would interpenetrate an already-placed static
   *  collider (2 cm shrink so flush contact — crates against walls, stacked
   *  crates — still counts as clear). Used to keep portal nudges from
   *  sliding props into neighbouring geometry. */
  private spotOverlapsColliders(minX: number, maxX: number, minY: number, maxY: number, minZ: number, maxZ: number) {
    const S = 0.02;
    for (const c of this.colliders) {
      if (c.t === "cyl") {
        if (maxY <= c.minY + S || minY >= c.maxY - S) continue;
        const qx = Math.max(minX, Math.min(maxX, c.x));
        const qz = Math.max(minZ, Math.min(maxZ, c.z));
        if ((qx - c.x) ** 2 + (qz - c.z) ** 2 < (c.r - S) * (c.r - S)) return true;
      } else {
        if (maxX <= c.minX + S || minX >= c.maxX - S) continue;
        if (maxY <= c.minY + S || minY >= c.maxY - S) continue;
        if (maxZ <= c.minZ + S || minZ >= c.maxZ - S) continue;
        return true;
      }
    }
    return false;
  }

  private nudgeOutOfPortals(cx: number, cy: number, cz: number, w: number, h: number, d: number): [number, number] | null {
    const p0 = this.portalHit(cx - w / 2, cx + w / 2, cy - h / 2, cy + h / 2, cz - d / 2, cz + d / 2);
    if (!p0) return null;
    const hw = p0.w / 2 + 0.5 - 0.02;
    const reach = 1.28;
    const cands: [number, number][] = p0.along === "x"
      ? [
          [(p0.x + hw) - (cx - w / 2), 0], [(p0.x - hw) - (cx + w / 2), 0],
          [0, (p0.z + reach) - (cz - d / 2)], [0, (p0.z - reach) - (cz + d / 2)],
        ]
      : [
          [0, (p0.z + hw) - (cz - d / 2)], [0, (p0.z - hw) - (cz + d / 2)],
          [(p0.x + reach) - (cx - w / 2), 0], [(p0.x - reach) - (cx + w / 2), 0],
        ];
    for (const extra of [2.2, 4.4]) {
      for (const [dx, dz] of [...cands]) cands.push([dx + Math.sign(dx) * extra, dz + Math.sign(dz) * extra]);
    }
    cands.sort((a, b) => Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]));
    for (const [dx, dz] of cands) {
      const nx = cx + dx, nz = cz + dz;
      if (!this.portalHit(nx - w / 2, nx + w / 2, cy - h / 2, cy + h / 2, nz - d / 2, nz + d / 2)
        && !this.spotOverlapsColliders(nx - w / 2, nx + w / 2, cy - h / 2, cy + h / 2, nz - d / 2, nz + d / 2)) {
        this.portalWarn("nudged prop", cx, cy, cz, p0);
        return [nx, nz];
      }
    }
    this.portalWarn("BLOCKED prop (no clear spot)", cx, cy, cz, p0);
    return null;
  }

  private block(
    bucket: string, cx: number, cy: number, cz: number, w: number, h: number, d: number,
    color: number, collide = true, uvScale = 2.5,
  ) {
    if (collide && !this.wallLike(w, h, d)) {
      const n = this.nudgeOutOfPortals(cx, cy, cz, w, h, d);
      if (n) { cx = n[0]; cz = n[1]; }
    }
    const g = this.boxGeo(w, h, d, uvScale);
    g.translate(cx, cy, cz);
    this.add(bucket, paint(g, color));
    if (collide) {
      this.colliders.push({
        t: "box", minX: cx - w / 2, maxX: cx + w / 2, minY: cy - h / 2, maxY: cy + h / 2, minZ: cz - d / 2, maxZ: cz + d / 2,
      });
    }
  }

  /** Register a sloped walkable solid (stairs, gangplanks); mesh comes from buildStairs/block calls. */
  private addRamp(minX: number, maxX: number, minZ: number, maxZ: number, y0: number, y1: number, along: "x" | "z") {
    this.colliders.push({ t: "ramp", minX, maxX, minZ, maxZ, minY: Math.min(y0, y1) - 0.4, maxY: Math.max(y0, y1) + 0.05, y0, y1, along });
  }

  /* ---- public builder facades for train.ts (rail network / station) ---- */
  railBlock(bucket: string, cx: number, cy: number, cz: number, w: number, h: number, d: number, color: number, collide = true) {
    this.block(bucket, cx, cy, cz, w, h, d, color, collide);
  }

  railBeam(ax: number, ay: number, az: number, bx: number, by: number, bz: number, thick: number, bucket: string, color: number) {
    this.beam(ax, ay, az, bx, by, bz, thick, bucket, color);
  }

  railRamp(minX: number, maxX: number, minZ: number, maxZ: number, y0: number, y1: number, along: "x" | "z") {
    this.addRamp(minX, maxX, minZ, maxZ, y0, y1, along);
  }

  railCrate(x: number, z: number, gold: boolean, floorY: number, yaw = 0) {
    this.lootCrate(x, z, gold, floorY, yaw);
  }

  railLootSpot(x: number, y: number, z: number) {
    this.lootSpots.push(new THREE.Vector3(x, y, z));
  }

  railFootprint(x: number, z: number, w: number, d: number, color: number) {
    this.footprints.push({ x, z, w, d, color, house: false });
  }

  /** True when (x,z) keeps the given clearance from the rail loop centreline. */
  railClear(x: number, z: number, r: number) {
    const pts = this.railPath.pts;
    const r2 = r * r;
    for (let i = 0; i < pts.length; i++) {
      const dx = pts[i].x - x, dz = pts[i].z - z;
      if (dx * dx + dz * dz < r2) return false;
    }
    return true;
  }

  /**
   * Straight staircase: stacked tread boxes (visual + step colliders that only bite
   * below foot level) over one smooth ramp collider, so feet follow a clean slope
   * and bullets see the flight. Endpoints register in stairNodes for bot routing.
   * (x, z) is the bottom-centre of the flight; it climbs along `along` in `sign`.
   */
  buildStairs(x: number, z: number, width: number, along: "x" | "z", sign: 1 | -1, yBottom: number, yTop: number, mat: string, color: number) {
    const rise = yTop - yBottom;
    if (rise <= 0.05) return;
    const run = rise * 1.45; // ~34.5 degree slope, walkable
    const n = Math.max(2, Math.round(rise / 0.19));
    const tread = run / n;
    const stepH = rise / n;
    for (let i = 0; i < n; i++) {
      const top = yBottom + stepH * (i + 1);
      const off = sign * tread * (i + 0.5);
      // treads are visual only: the single ramp collider below covers feet and bullets
      if (along === "x") this.block(mat, x + off, top - stepH / 2, z, tread + 0.02, stepH, width, color, false);
      else this.block(mat, x, top - stepH / 2, z + off, width, stepH, tread + 0.02, color, false);
    }
    const endX = along === "x" ? x + sign * run : x;
    const endZ = along === "z" ? z + sign * run : z;
    const lo = along === "x" ? Math.min(x, endX) : Math.min(z, endZ);
    const hi = along === "x" ? Math.max(x, endX) : Math.max(z, endZ);
    const yLo = sign > 0 ? yBottom : yTop;
    const yHi = sign > 0 ? yTop : yBottom;
    if (along === "x") this.addRamp(lo, hi, z - width / 2, z + width / 2, yLo, yHi, "x");
    else this.addRamp(x - width / 2, x + width / 2, lo, hi, yLo, yHi, "z");
    // handrails: balusters + sloped top rail along both edges of the flight
    for (const sideOff of [-1, 1]) {
      const off = (sideOff * width) / 2 - sideOff * 0.07;
      const pt = (t: number) => (along === "x"
        ? [x + sign * run * t, lerp(yBottom, yTop, t), z + off] as [number, number, number]
        : [x + off, lerp(yBottom, yTop, t), z + sign * run * t] as [number, number, number]);
      const [ax, ay, az] = pt(0);
      const [bx, by, bz] = pt(1);
      this.beam(ax, ay + 0.95, az, bx, by + 0.95, bz, 0.055, mat, color);
      for (const t of [0, 0.33, 0.66, 1]) {
        const [px, py, pz] = pt(t);
        this.block(mat, px, py + 0.47, pz, 0.055, 0.95, 0.055, color, false);
      }
    }
    this.stairNodes.push({ x, y: yBottom, z }, { x: endX, y: yTop, z: endZ });
  }

  private stencilMatCache: THREE.MeshLambertMaterial | null = null;
  private highwayMatCache: THREE.MeshLambertMaterial | null = null;

  /** Painted stencil plate: shared atlas material + UVs remapped into the text cell. */
  private stencilPlate(w: number, h: number, text: string): THREE.Mesh {
    const geo = new THREE.PlaneGeometry(w, h);
    const [u0, v0, u1, v1] = Tex.stencilAtlasUV(text);
    const uv = geo.getAttribute("uv");
    for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
    if (!this.stencilMatCache) {
      this.stencilMatCache = new THREE.MeshLambertMaterial({ map: Tex.stencilAtlasTexture(), alphaTest: 0.08 });
    }
    return new THREE.Mesh(geo, this.stencilMatCache);
  }

  /** Register a window pane: translucent plane in the opening, tracked for breakage. */
  private addGlass(cx: number, cy: number, cz: number, w: number, h: number, along: "x" | "z", thick = 0.3) {
    // rendering is handled by shared InstancedMesh pools (buildGlassInstances);
    // this only registers the breakable record
    this.glass.push({ x: cx, y: cy, z: cz, w, h, axis: along, thick, stage: "intact", rx: 0, cell: `${Math.floor(cx / 180)}|${Math.floor(cz / 180)}`, slot: -1 });
  }

  /**
   * Straight wall run with real punched openings: every solid piece gets a mesh
   * and its exact collider from the same block() call — doorways/windows are
   * genuinely open for movement and bullets, never painted on.
   * Runs along X (side walls S/N) or Z (E/W); openings are offset from centre.
   */
  private wallRun(cx: number, cz: number, yB: number, yT: number, along: "x" | "z", length: number, thick: number, mat: string, color: number, openings: WallOp[] = [], inDir = 1) {
    const ops = [...openings].sort((a, b) => a.at - b.at);
    const piece = (a: number, b: number, ya: number, yb: number) => {
      if (b - a < 0.02 || yb - ya < 0.02) return;
      const mid = (a + b) / 2;
      const my = (ya + yb) / 2;
      if (along === "x") this.block(mat, cx + mid, my, cz, b - a, yb - ya, thick, color);
      else this.block(mat, cx, my, cz + mid, thick, yb - ya, b - a, color);
    };
    // Solid pieces via elementary x-columns: split the run at every opening
    // edge, then fill each column's y-complement. Correct for stacked
    // openings (two floors on one wall) and x-overlapping openings, where
    // naive sill/header spans would fill the neighbouring opening. Pillar
    // columns are full-height, so mergeColliders fuses identical per-floor
    // stacks in towers into single tall boxes.
    const edges = new Set<number>([-length / 2, length / 2]);
    for (const o of ops) {
      edges.add(clamp(o.at - o.w / 2, -length / 2, length / 2));
      edges.add(clamp(o.at + o.w / 2, -length / 2, length / 2));
    }
    const cols = [...edges].sort((a, b) => a - b);
    for (let ci = 0; ci + 1 < cols.length; ci++) {
      const a = cols[ci], b = cols[ci + 1];
      if (b - a < 0.02) continue;
      const mid = (a + b) / 2;
      const covering = ops.filter((o) => mid >= o.at - o.w / 2 && mid <= o.at + o.w / 2).sort((x, y) => x.y0 - y.y0);
      let curY = yB;
      for (const o of covering) {
        if (o.y0 > curY) piece(a, b, curY, Math.min(o.y0, yT));
        curY = Math.max(curY, o.y1);
      }
      if (curY < yT) piece(a, b, curY, yT);
    }
    for (const o of ops) {
      // window openings (raised sill) get a breakable pane; doorways get a hinged leaf
      if (o.y0 > yB + 0.5 && o.y1 - o.y0 > 0.5) {
        const midY = (o.y0 + o.y1) / 2;
        if (along === "x") this.addGlass(cx + o.at, midY, cz, o.w, o.y1 - o.y0, "x", thick);
        else this.addGlass(cx, midY, cz + o.at, o.w, o.y1 - o.y0, "z", thick);
        // dressed opening: protruding sill ledge + header lintel (mullion cross rides on the pane)
        if (along === "x") {
          this.block("concrete", cx + o.at, o.y0 - 0.04, cz, o.w + 0.2, 0.08, thick + 0.18, 0x9a958a, false);
          this.block("concrete", cx + o.at, o.y1 + 0.05, cz, o.w + 0.2, 0.14, thick + 0.1, 0x77694f, false);
        } else {
          this.block("concrete", cx, o.y0 - 0.04, cz + o.at, thick + 0.18, 0.08, o.w + 0.2, 0x9a958a, false);
          this.block("concrete", cx, o.y1 + 0.05, cz + o.at, thick + 0.1, 0.14, o.w + 0.2, 0x77694f, false);
        }
      } else if (o.y0 <= yB + 0.5 && o.y1 - o.y0 > 1.2 && !o.noDoor && (o.double || o.w <= 2.3)) {
        // real doorway: framed jamb + hinged slab (wide garage bays stay open)
        this.spawnDoorOpening(
          along === "x" ? cx + o.at : cx, along === "x" ? cz : cz + o.at,
          along, o.w, o.y0, o.y1, inDir, !!o.steel, !!o.double, thick,
        );
      }
    }
  }

  /** Four-sided building shell with flush outer faces; S/N walls span the full width. */
  private outerWalls(cx: number, cz: number, yB: number, yT: number, W: number, D: number, T: number, mat: string, color: number, sides: Partial<Record<Side, WallOp[]>> = {}) {
    // doors swing toward the interior: S wall -> +z, N wall -> -z, W wall -> +x, E wall -> -x
    this.wallRun(cx, cz - (D / 2 - T / 2), yB, yT, "x", W, T, mat, color, sides.S, 1);
    this.wallRun(cx, cz + (D / 2 - T / 2), yB, yT, "x", W, T, mat, color, sides.N, -1);
    this.wallRun(cx - (W / 2 - T / 2), cz, yB, yT, "z", D - 2 * T, T, mat, color, sides.W, 1);
    this.wallRun(cx + (W / 2 - T / 2), cz, yB, yT, "z", D - 2 * T, T, mat, color, sides.E, -1);
  }

  /**
   * One hinged door leaf in a doorway. (ocx,ocz) is the opening centre on the
   * wall line; [a0,a1] is the leaf's span measured along the wall from that
   * centre. `hingeLow` puts the pivot at the a0 end (the panel then extends
   * toward a1); the swing sign is derived from the wall axis so the leaf
   * always opens toward the interior side the caller asked for.
   */
  private spawnDoorLeaf(o: {
    ocx: number; ocz: number; along: "x" | "z"; a0: number; a1: number;
    y0: number; y1: number; thick: number; steel: boolean; hingeLow: boolean;
  }): number {
    const leafW = Math.max(0.3, o.a1 - o.a0 - 0.03);
    const leafH = Math.max(0.5, o.y1 - o.y0 - 0.06);
    const angle = (o.along === "x" ? -1 : 1) * DOOR_OPEN_ANG;
    const baseYaw = o.along === "x" ? (o.hingeLow ? 0 : Math.PI) : o.hingeLow ? -Math.PI / 2 : Math.PI / 2;
    const hedge = o.hingeLow ? o.a0 : o.a1;
    const hx = o.along === "x" ? o.ocx + hedge : o.ocx;
    const hz = o.along === "x" ? o.ocz : o.ocz + hedge;
    const group = new THREE.Group();
    group.userData.dynamic = true;
    group.position.set(hx, o.y0, hz);
    group.rotation.y = baseYaw;
    const mesh = new THREE.Mesh(doorSlabGeometry(o.steel, false, leafW, leafH), doorMat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    this.group.add(group);
    const half = o.thick / 2 + 0.05;
    // bullet:false — bullet raycasts skip this movement collider and stop on
    // the slab itself via raycastDoor; sight queries check the slab too
    const collider: Extract<Collider, { t: "box" }> = o.along === "x"
      ? { t: "box", minX: o.ocx + o.a0 + 0.03, maxX: o.ocx + o.a1 - 0.03, minY: o.y0 - 0.2, maxY: o.y0 + leafH + 0.25, minZ: o.ocz - half, maxZ: o.ocz + half, bullet: false }
      : { t: "box", minX: o.ocx - half, maxX: o.ocx + half, minY: o.y0 - 0.2, maxY: o.y0 + leafH + 0.25, minZ: o.ocz + o.a0 + 0.03, maxZ: o.ocz + o.a1 - 0.03, bullet: false };
    this.dynColliders.push(collider);
    const maxHp = o.steel ? DOOR_STEEL_HP : DOOR_WOOD_HP;
    this.doors.push({
      x: o.ocx, z: o.ocz, open: false, amount: 0, angle, inAngle: angle,
      group, baseYaw, collider, mesh, steel: o.steel, hp: maxHp, maxHp, cracked: false,
      state: "closed", ang: 0, angVel: 0, bashT: 0, shake: 0, partner: -1,
      baseY: o.y0, along: o.along, leafW, leafH, scorch: [], scorchIdx: 0,
    });
    return this.doors.length - 1;
  }

  /**
   * Fill a doorway with framed jamb trim and one leaf (or a paired double).
   * `inDir` is the sign of the interior normal the leaves swing toward
   * (+z for x-walls, +x for z-walls).
   */
  private spawnDoorOpening(
    ocx: number, ocz: number, along: "x" | "z", w: number, y0: number, y1: number,
    inDir: number, steel: boolean, double: boolean, thick = 0.3,
  ) {
    this.doorPortals.push({ x: ocx, z: ocz, along, w, y0, thick });
    const bucket = steel ? "metal" : "wood";
    const trimC = steel ? 0x3c4046 : 0x5f4630;
    const midY = (y0 + y1) / 2;
    if (along === "x") {
      this.block(bucket, ocx - w / 2 - 0.03, midY, ocz, 0.16, y1 - y0 + 0.12, thick + 0.14, trimC, false);
      this.block(bucket, ocx + w / 2 + 0.03, midY, ocz, 0.16, y1 - y0 + 0.12, thick + 0.14, trimC, false);
      this.block(bucket, ocx, y1 + 0.03, ocz, w + 0.38, 0.18, thick + 0.14, trimC, false);
      this.block("metal", ocx, y0 + 0.02, ocz, w + 0.05, 0.05, thick + 0.16, 0x3a3d42, false);
    } else {
      this.block(bucket, ocx, midY, ocz - w / 2 - 0.03, thick + 0.14, y1 - y0 + 0.12, 0.16, trimC, false);
      this.block(bucket, ocx, midY, ocz + w / 2 + 0.03, thick + 0.14, y1 - y0 + 0.12, 0.16, trimC, false);
      this.block(bucket, ocx, y1 + 0.03, ocz, thick + 0.14, 0.18, w + 0.38, trimC, false);
      this.block("metal", ocx, y0 + 0.02, ocz, thick + 0.16, 0.05, w + 0.05, 0x3a3d42, false);
    }
    const hingeLow = inDir > 0;
    if (double) {
      const i0 = this.spawnDoorLeaf({ ocx, ocz, along, a0: -w / 2, a1: -0.035, y0, y1, thick, steel, hingeLow });
      const i1 = this.spawnDoorLeaf({ ocx, ocz, along, a0: 0.035, a1: w / 2, y0, y1, thick, steel, hingeLow: !hingeLow });
      this.doors[i0].partner = i1;
      this.doors[i1].partner = i0;
    } else {
      this.spawnDoorLeaf({ ocx, ocz, along, a0: -w / 2, a1: w / 2, y0, y1, thick, steel, hingeLow });
    }
  }

  /** Floor/roof slab (0.25m thick) with rectangular stairwell cutouts. */
  private slab(cx: number, cz: number, topY: number, W: number, D: number, mat: string, color: number, holes: { x0: number; x1: number; z0: number; z1: number }[] = []) {
    let rects = [{ x0: -W / 2, x1: W / 2, z0: -D / 2, z1: D / 2 }];
    for (const h of holes) {
      const out: typeof rects = [];
      for (const r of rects) {
        if (h.x1 <= r.x0 || h.x0 >= r.x1 || h.z1 <= r.z0 || h.z0 >= r.z1) { out.push(r); continue; }
        if (h.x0 > r.x0) out.push({ x0: r.x0, x1: h.x0, z0: r.z0, z1: r.z1 });
        if (h.x1 < r.x1) out.push({ x0: h.x1, x1: r.x1, z0: r.z0, z1: r.z1 });
        if (h.z0 > r.z0) out.push({ x0: Math.max(r.x0, h.x0), x1: Math.min(r.x1, h.x1), z0: r.z0, z1: h.z0 });
        if (h.z1 < r.z1) out.push({ x0: Math.max(r.x0, h.x0), x1: Math.min(r.x1, h.x1), z0: h.z1, z1: r.z1 });
      }
      rects = out;
    }
    for (const r of rects) {
      const sw = r.x1 - r.x0;
      const sd = r.z1 - r.z0;
      if (sw < 0.02 || sd < 0.02) continue;
      this.block(mat, cx + (r.x0 + r.x1) / 2, topY - 0.125, cz + (r.z0 + r.z1) / 2, sw, 0.25, sd, color);
    }
  }

  /** Low perimeter wall on a slab edge: rooftop parapet / balcony rail base (half cover). */
  private parapet(cx: number, cz: number, topY: number, W: number, D: number, h: number, mat: string, color: number) {
    const t = 0.25;
    const y = topY + h / 2;
    this.block(mat, cx, y, cz - D / 2 + t / 2, W, h, t, color);
    this.block(mat, cx, y, cz + D / 2 - t / 2, W, h, t, color);
    this.block(mat, cx - W / 2 + t / 2, y, cz, t, h, D - 2 * t, color);
    this.block(mat, cx + W / 2 - t / 2, y, cz, t, h, D - 2 * t, color);
    // darker coping cap stones overhanging the parapet top
    const cap = new THREE.Color(color).multiplyScalar(0.68).getHex();
    const cy = topY + h + 0.04;
    this.block(mat, cx, cy, cz - D / 2 + t / 2, W + 0.08, 0.09, t + 0.14, cap, false);
    this.block(mat, cx, cy, cz + D / 2 - t / 2, W + 0.08, 0.09, t + 0.14, cap, false);
    this.block(mat, cx - W / 2 + t / 2, cy, cz, t + 0.14, 0.09, D + 0.08, cap, false);
    this.block(mat, cx + W / 2 - t / 2, cy, cz, t + 0.14, 0.09, D + 0.08, cap, false);
  }

  /** Straight railing / half-cover wall segment. */
  private railing(cx: number, cz: number, y: number, along: "x" | "z", length: number, mat: string, color: number, h = 1.05) {
    // solid lower panel stays the cover collider; posts + a top rail proud of
    // both faces give it a built railing read without changing the hitbox
    const n = Math.max(2, Math.round(length / 1.1));
    if (along === "x") {
      this.block(mat, cx, y + h / 2, cz, length, h, 0.12, color);
      this.block(mat, cx, y + h + 0.035, cz, length, 0.07, 0.2, color, false);
      for (let i = 0; i <= n; i++) this.block(mat, cx - length / 2 + (length * i) / n, y + h / 2, cz, 0.1, h, 0.2, color, false);
    } else {
      this.block(mat, cx, y + h / 2, cz, 0.12, h, length, color);
      this.block(mat, cx, y + h + 0.035, cz, 0.2, 0.07, length, color, false);
      for (let i = 0; i <= n; i++) this.block(mat, cx, y + h / 2, cz - length / 2 + (length * i) / n, 0.2, h, 0.1, color, false);
    }
  }

  /** Loot socket on a floor: exactly floorY + 0.15 per the loot spec. */
  private dropLoot(x: number, floorY: number, z: number) {
    this.lootSpots.push(new THREE.Vector3(x, floorY + 0.15, z));
  }

  /** Building footprints for the dynamic minimap overlay (read-only to callers). */
  buildingFootprints(): readonly Footprint[] {
    return this.footprints;
  }

  /** Glowing supply crate: static body + collider here, animated lid/beacon in Pickups. */
  private lootCrate(x: number, z: number, gold?: boolean, floorY?: number, yaw = 0) {
    // keep supply crates out of door portal keep-clear zones: slide along the
    // portal axis (then perpendicular) to the first clear spot within 3.2 m.
    // Pure function of build order, so every peer nudges identically.
    {
      const side0 = Math.abs(Math.sin(yaw)) > 0.5;
      const cw = side0 ? 0.95 : 1.5, cd = side0 ? 1.5 : 0.95;
      const y0of = (cx2: number, cz2: number) => floorY ?? Math.max(this.getHeight(cx2, cz2), this.supportHeight(cx2, cz2, this.getHeight(cx2, cz2) + 1.5));
      const hitAt = (cx2: number, cz2: number) => {
        const yy = y0of(cx2, cz2);
        return this.portalHit(cx2 - cw / 2, cx2 + cw / 2, yy, yy + 0.9, cz2 - cd / 2, cz2 + cd / 2);
      };
      let hit = hitAt(x, z);
      if (hit) {
        const clearAt = (nx: number, nz: number) => {
          if (hitAt(nx, nz)) return false;
          const yy = y0of(nx, nz);
          return !this.spotOverlapsColliders(nx - cw / 2, nx + cw / 2, yy, yy + 0.9, nz - cd / 2, nz + cd / 2);
        };
        const cands: [number, number][] = [];
        for (const s of [1.5, -1.5, 2.4, -2.4, 3.2, -3.2]) {
          cands.push(hit.along === "x" ? [x + s, z] : [x, z + s]);
          cands.push(hit.along === "x" ? [x, z + s] : [x + s, z]);
        }
        for (const [nx, nz] of cands) {
          if (clearAt(nx, nz)) { x = nx; z = nz; break; }
        }
      }
    }
    const gy0 = this.getHeight(x, z);
    const y = floorY ?? Math.max(gy0, this.supportHeight(x, z, gy0 + 1.5));
    if (gold === undefined) {
      // unmarked placements roll their tier (~20% legendary); coordinate-seeded
      // so every peer builds the identical crate map
      const rng = mulberry32((((x * 73856093) | 0) ^ ((z * 19349663) | 0) ^ 0x51ab7) >>> 0);
      gold = rng() < 0.07;
    }
    this.lootCrates.push({ x, y, z, gold, yaw });
    const side = Math.abs(Math.sin(yaw)) > 0.5; // long axis runs along z when facing +/-x
    const w = side ? 0.95 : 1.5;
    const d = side ? 1.5 : 0.95;
    this.block("metal", x, y + 0.39, z, w, 0.78, d, gold ? 0x8a6420 : 0x2b4a67);
    this.block("metal", x, y + 0.83, z, w + 0.08, 0.1, d + 0.08, gold ? 0xd9a441 : 0x3f8fc4, false);
    // corner bumpers (merged trim; the body collider above stays the hitbox)
    const bc = gold ? 0x4a360f : 0x1f2a36;
    for (const sx of [-1, 1]) for (const sz of [-1, 1])
      this.block("metal", x + sx * (w / 2 - 0.02), y + 0.42, z + sz * (d / 2 - 0.02), 0.16, 0.84, 0.16, bc, false);
    this.footprints.push({ x, z, w: w + 0.15, d: d + 0.15, color: gold ? 0xffc233 : 0x35a7ff, house: false });
  }

  /** Low crouch-peek ruined wall with matching collider and minimap footprint. */
  private coverWall(x: number, z: number, along: "x" | "z", len: number, h: number, mat = "concrete", color = 0xa8a294) {
    const y = this.getHeight(x, z);
    this.wallRun(x, z, y, y + h, along, len, 0.28, mat, color);
    this.footprints.push({ x, z, w: along === "x" ? len : 0.35, d: along === "x" ? 0.35 : len, color, house: false });
  }

  /** Small roofed shed/bunker with a real doorway, window, slab roof and footprint. */
  private shed(x: number, z: number, w: number, d: number, door: Side, mat: string, tint: number, roof = 0x6e6a62) {
    const base = this.getHeight(x, z);
    const floor = base + 0.15;
    const top = base + 2.75;
    this.slab(x, z, floor, w + 0.4, d + 0.4, "concrete", 0x9a958a);
    const backMap: Record<Side, Side> = { S: "N", N: "S", E: "W", W: "E" };
    const back: Side = backMap[door];
    const sides: Partial<Record<Side, WallOp[]>> = {};
    sides[door] = [doorOp(0, floor, mat === "metal")];
    sides[back] = [winOp(0, floor)];
    this.outerWalls(x, z, floor, top, w, d, 0.25, mat, tint, sides);
    this.slab(x, z, top + 0.25, w + 0.5, d + 0.5, "roof", roof);
    this.parapet(x, z, top + 0.25, w + 0.5, d + 0.5, 0.35, mat, tint);
    this.block("wood", x - w / 4, floor + 0.45, z + d / 4, 1.5, 0.9, 0.5, 0x8a6a48, false);
    // chunky corner boards + a drainpipe on the door face
    for (const sx of [-1, 1]) for (const sz of [-1, 1])
      this.block("wood", x + (sx * w) / 2, base + 1.45, z + (sz * d) / 2, 0.18, 2.9, 0.18, 0x5f4a34, false);
    const dOutX = door === "E" ? 1 : door === "W" ? -1 : 0;
    const dOutZ = door === "S" ? -1 : door === "N" ? 1 : 0;
    const dAlong = dOutZ !== 0 ? w / 2 : d / 2;
    this.drainpipe(
      x + dOutX * (dOutX ? w / 2 + 0.2 : dAlong - 0.45) + (dOutZ ? dAlong - 0.45 : 0) * (door === "S" ? 1 : door === "N" ? 1 : 0),
      z + dOutZ * (dOutZ ? d / 2 + 0.2 : dAlong - 0.45) + (dOutX ? dAlong - 0.45 : 0),
      base + 0.15, top - 0.35,
    );
    // bigger sheds get a side-wall supply crate in the back corner
    if (w >= 4.5 && d >= 4.2) {
      const bx2 = door === "E" ? x - w / 2 + 1.05 : door === "W" ? x + w / 2 - 1.05 : x + w * 0.22;
      const bz2 = door === "S" ? z + d / 2 - 1.05 : door === "N" ? z - d / 2 + 1.05 : z - d * 0.18;
      const yaw2 = door === "E" ? Math.PI / 2 : door === "W" ? -Math.PI / 2 : door === "S" ? Math.PI : 0;
      this.lootCrate(bx2, bz2, undefined, floor, yaw2);
    }
    this.footprints.push({ x, z, w, d, color: roof, house: true });
  }

  /** Open-sided canopy: four posts and a slab roof (visual + colliders match). */
  private canopy(x: number, z: number, w: number, d: number, h = 2.7) {
    const base = this.getHeight(x, z);
    for (const sx of [-1, 1]) for (const sz of [-1, 1])
      this.block("steel", x + (sx * w) / 2, base + h / 2, z + (sz * d) / 2, 0.18, h, 0.18, 0x8a959e);
    this.slab(x, z, base + h + 0.22, w + 1.0, d + 1.0, "metal", 0x7d8894);
    this.block("metal", x, base + h + 0.12, z - d / 2 - 0.42, w + 1.0, 0.3, 0.08, 0x9c4a34, false);
    this.footprints.push({ x, z, w: w + 0.4, d: d + 0.4, color: 0x7d8894, house: false });
  }

  private polygon(points: [number, number, number][], color: number) {
    const pos: number[] = [];
    const uv: number[] = [];
    const push = (p: [number, number, number]) => {
      pos.push(...p);
      uv.push((p[0] + p[2]) / 2.5, p[1] / 2.5);
    };
    for (let i = 1; i < points.length - 1; i++) {
      [points[0], points[i], points[i + 1]].forEach(push);
      [points[0], points[i + 1], points[i]].forEach(push);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    g.computeVertexNormals();
    return paint(g, color);
  }

  /** Sloped/crossing beam between two points (handrails, awning struts), merged static trim. */
  private beam(ax: number, ay: number, az: number, bx: number, by: number, bz: number, thick: number, bucket: string, color: number) {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    if (len < 0.01) return;
    const g = new THREE.BoxGeometry(thick, len, thick);
    const dir = new THREE.Vector3(dx / len, dy / len, dz / len);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir));
    g.translate((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
    this.add(bucket, paint(g, color));
  }

  /** Exterior drainpipe with a shoe at the bottom. */
  private drainpipe(x: number, z: number, y0: number, y1: number) {
    this.block("metal", x, (y0 + y1) / 2, z, 0.09, y1 - y0, 0.09, 0x4a4d52, false);
    this.block("metal", x, y0 + 0.12, z, 0.13, 0.24, 0.13, 0x3c4046, false);
  }

  /**
   * Facade ladder: rails + rungs on the wall face (outward normal nx,nz) and a
   * climbable registered in `ladders` — jumping at it mantles to the top.
   */
  private ladder(x: number, z: number, y0: number, y1: number, nx: number, nz: number) {
    const ox = nx * 0.26, oz = nz * 0.26;
    for (const sgn of [-1, 1])
      this.block("metal", x + ox - nz * sgn * 0.26, (y0 + y1) / 2, z + oz + nx * sgn * 0.26, 0.06, y1 - y0, 0.06, 0x707880, false);
    const n = Math.floor((y1 - y0) / 0.32);
    for (let i = 0; i <= n; i++) {
      const ry = y0 + 0.3 + i * 0.32;
      if (ry > y1 - 0.15) break;
      if (nx !== 0) this.block("metal", x + ox, ry, z + oz, 0.05, 0.05, 0.56, 0x8a959e, false);
      else this.block("metal", x + ox, ry, z + oz, 0.56, 0.05, 0.05, 0x8a959e, false);
    }
    this.ladders.push({ x, z, y0, y1, nx, nz });
  }

  /**
   * Rooftop dressing: HVAC unit with fan grille, capped vent pipes, a
   * penthouse bulkhead with a steel access door, and a satellite dish.
   * Positions avoid the given rects (stairwell holes, existing blocks/loot).
   */
  private roofProps(cx: number, cz: number, roofY: number, w: number, d: number, tint: number, avoid: { x0: number; x1: number; z0: number; z1: number }[] = []) {
    const rng = mulberry32((((cx * 73856093) | 0) ^ ((cz * 19349663) | 0) ^ 0x5f3759df) >>> 0);
    // ladder top-out zones stay clear: a prop parked in the landing slot
    // (inset < ~4 m from the ladder line) wedges the climbing player
    const inLadderTop = (x: number, z: number) => {
      for (const l of this.ladders) {
        const dx = x - l.x, dz = z - l.z;
        const inw = -(dx * l.nx + dz * l.nz);
        const lat = Math.abs(dx * l.nz - dz * l.nx);
        if (inw > -0.8 && inw < 5.3 && lat < 2.4) return true;
      }
      return false;
    };
    const spot = (margin: number): [number, number] => {
      for (let k = 0; k < 24; k++) {
        const x = cx + (rng() - 0.5) * (w - 5);
        const z = cz + (rng() - 0.5) * (d - 5);
        if (inLadderTop(x, z)) continue;
        if (!avoid.some((r) => x > r.x0 - margin && x < r.x1 + margin && z > r.z0 - margin && z < r.z1 + margin)) return [x, z];
      }
      return [cx, cz];
    };
    // HVAC box with a dark fan disc on top
    const [hx, hz] = spot(1.6);
    this.block("metal", hx, roofY + 0.45, hz, 2.1, 0.9, 1.4, 0x8a959e);
    const fan = new THREE.CylinderGeometry(0.46, 0.46, 0.08, 14);
    fan.translate(hx, roofY + 0.93, hz);
    this.add("metal", paint(fan, 0x23262a));
    const hub = new THREE.CylinderGeometry(0.12, 0.12, 0.1, 8);
    hub.translate(hx, roofY + 0.95, hz);
    this.add("metal", paint(hub, 0x394048));
    this.block("metal", hx, roofY + 0.48, hz + 0.72, 1.7, 0.42, 0.05, 0x394048, false);
    // vent pipes with rain caps (colliders match)
    for (let i = 0; i < 3; i++) {
      const [vx, vz] = spot(0.5);
      const vh = 0.7 + rng() * 0.5;
      const pipe = new THREE.CylinderGeometry(0.09, 0.11, vh, 8);
      pipe.translate(vx, roofY + vh / 2, vz);
      this.add("metal", paint(pipe, 0x9aa3ab));
      const cap = new THREE.CylinderGeometry(0.18, 0.18, 0.06, 8);
      cap.translate(vx, roofY + vh + 0.13, vz);
      this.add("metal", paint(cap, 0x6a737c));
      this.colliders.push({ t: "cyl", x: vx, z: vz, r: 0.13, minY: roofY, maxY: roofY + vh + 0.16 });
    }
    // penthouse bulkhead + steel door on its south face
    const [bx, bz] = spot(1.8);
    this.block("plaster", bx, roofY + 1.15, bz, 2.4, 2.3, 2.1, tint);
    this.block("concrete", bx, roofY + 2.36, bz, 2.62, 0.12, 2.32, 0x6e6a62);
    const pdoor = new THREE.Mesh(doorSlabGeometry(true, false, 0.95, 2.05), doorMat);
    pdoor.position.set(bx - 0.475, roofY + 0.06, bz - 1.06);
    pdoor.rotation.y = Math.PI;
    pdoor.castShadow = true;
    this.group.add(pdoor);
    // satellite dish on a short post
    const [dx, dz] = spot(0.6);
    const post = new THREE.CylinderGeometry(0.05, 0.06, 1.0, 8);
    post.translate(dx, roofY + 0.5, dz);
    this.add("metal", paint(post, 0x707880));
    const dish = new THREE.CylinderGeometry(0.58, 0.18, 0.2, 14);
    dish.rotateX(-0.85);
    dish.translate(dx, roofY + 1.15, dz);
    this.add("metal", paint(dish, 0xb9bfc4));
    this.colliders.push({ t: "cyl", x: dx, z: dz, r: 0.1, minY: roofY, maxY: roofY + 1.0 });
  }

  private house(cx: number, cz: number, w: number, d: number, door: Side, wall: number, roof: number, mat = "plaster") {
    const base = this.getHeight(cx, cz);
    const H = 3.2;
    const T = 0.3;
    const trim = 0x6b4a2c;
    const rear: Side = door === "S" ? "N" : door === "N" ? "S" : door === "E" ? "W" : "E";
    const rearHalf = rear === "S" || rear === "N" ? w / 2 + T / 2 : d / 2 - T / 2;
    const hasRear = rearHalf >= 2.6; // wide enough for a back door opposite the entrance
    // concrete plinth skirt: 0.12m proud of the walls all round, grime-catching
    this.block("concrete", cx, base + 0.02, cz, w + 0.24, 0.55, d + 0.24, 0x7d7668, false);

    const piece = (s: Side, a: number, b: number, y0: number, y1: number, m: string, color: number, thick: number, solid: boolean) => {
      const mid = (a + b) / 2;
      const y = base + (y0 + y1) / 2;
      if (s === "S" || s === "N") this.block(m, cx + mid, y, cz + (s === "S" ? -d / 2 : d / 2), b - a, y1 - y0, thick, color, solid);
      else this.block(m, cx + (s === "W" ? -w / 2 : w / 2), y, cz + mid, thick, y1 - y0, b - a, color, solid);
    };

    for (const s of ["S", "N", "W", "E"] as Side[]) {
      const half = s === "S" || s === "N" ? w / 2 + T / 2 : d / 2 - T / 2;
      if (s === door || (hasRear && s === rear)) {
        piece(s, -half, -1.15, 0, H, mat, wall, T, true);
        piece(s, 1.15, half, 0, H, mat, wall, T, true);
        piece(s, -1.15, 1.15, 2.4, H, mat, wall, T, true);
      } else if (half >= 2.2) {
        // long horizontal framed window (sill 0.95 -> head 2.3, vaultable)
        const wh = half >= 3.3 ? 1.7 : half >= 2.45 ? 1.25 : 0.85;
        piece(s, -half, -wh, 0, H, mat, wall, T, true);
        piece(s, wh, half, 0, H, mat, wall, T, true);
        piece(s, -wh, wh, 0, 0.95, mat, wall, T, true);
        piece(s, -wh, wh, 2.3, H, mat, wall, T, true);
        piece(s, -wh - 0.1, wh + 0.1, 0.93, 1.02, "wood", trim, T + 0.14, false);
        piece(s, -wh - 0.1, wh + 0.1, 2.28, 2.37, "wood", trim, T + 0.08, false);
        piece(s, -wh - 0.05, -wh + 0.03, 0.95, 2.3, "wood", trim, T + 0.06, false);
        piece(s, wh - 0.03, wh + 0.05, 0.95, 2.3, "wood", trim, T + 0.06, false);
        if (s === "S") this.addGlass(cx, base + 1.625, cz - d / 2, wh * 2, 1.35, "x");
        else if (s === "N") this.addGlass(cx, base + 1.625, cz + d / 2, wh * 2, 1.35, "x");
        else if (s === "W") this.addGlass(cx - w / 2, base + 1.625, cz, wh * 2, 1.35, "z");
        else this.addGlass(cx + w / 2, base + 1.625, cz, wh * 2, 1.35, "z");
      } else {
        piece(s, -half, half, 0, H, mat, wall, T, true);
      }
    }

    // gable roof
    const rise = 1.6;
    const alongX = w >= d;
    const inner = (alongX ? d : w) / 2;
    const span = inner + 0.45;
    const length = (alongX ? w : d) + 0.7;
    const ang = Math.atan2(rise, span);
    const slope = Math.hypot(span, rise) + 0.08;
    for (const dir of [-1, 1]) {
      const g = this.boxGeo(alongX ? length : slope, 0.14, alongX ? slope : length, 2.2);
      if (alongX) {
        g.rotateX(dir * ang);
        g.translate(cx, base + H + rise / 2, cz + (dir * span) / 2);
      } else {
        g.rotateZ(-dir * ang);
        g.translate(cx + (dir * span) / 2, base + H + rise / 2, cz);
      }
      this.add("roof", paint(g, roof));
    }
    this.block("roof", cx, base + H + rise + 0.05, cz, alongX ? length : 0.25, 0.16, alongX ? 0.25 : length, roof, false);
    const eave = base + H + rise * (1 - inner / span);
    for (const dir of [-1, 1]) {
      const pt = (o: number, y: number): [number, number, number] =>
        alongX ? [cx + (dir * w) / 2, y, cz + o] : [cx + o, y, cz + (dir * d) / 2];
      this.add(mat, this.polygon(
        [pt(-inner, base + H), pt(inner, base + H), pt(inner, eave), pt(0, base + H + rise), pt(-inner, eave)],
        wall,
      ));
    }
    // ceiling stops bullets and the camera
    this.colliders.push({ t: "box", minX: cx - w / 2, maxX: cx + w / 2, minY: base + H, maxY: base + H + 0.3, minZ: cz - d / 2, maxZ: cz + d / 2 });
    // paired hinged leaves fill the 2.3m entrance (brick houses get steel slabs)
    const doorSteel = mat === "brick";
    if (door === "S") this.spawnDoorOpening(cx, cz - d / 2, "x", 2.3, base, base + 2.4, 1, doorSteel, true, T);
    else if (door === "N") this.spawnDoorOpening(cx, cz + d / 2, "x", 2.3, base, base + 2.4, -1, doorSteel, true, T);
    else if (door === "W") this.spawnDoorOpening(cx - w / 2, cz, "z", 2.3, base, base + 2.4, 1, doorSteel, true, T);
    else this.spawnDoorOpening(cx + w / 2, cz, "z", 2.3, base, base + 2.4, -1, doorSteel, true, T);
    if (hasRear) {
      if (rear === "S") this.spawnDoorOpening(cx, cz - d / 2, "x", 2.3, base, base + 2.4, 1, doorSteel, true, T);
      else if (rear === "N") this.spawnDoorOpening(cx, cz + d / 2, "x", 2.3, base, base + 2.4, -1, doorSteel, true, T);
      else if (rear === "W") this.spawnDoorOpening(cx - w / 2, cz, "z", 2.3, base, base + 2.4, 1, doorSteel, true, T);
      else this.spawnDoorOpening(cx + w / 2, cz, "z", 2.3, base, base + 2.4, -1, doorSteel, true, T);
    }
    // interior dividing wall with a hallway door on larger houses: the front
    // room takes the entrance, the back room holds the rear door + furniture
    if ((door === "S" || door === "N" ? d : w) >= 6.5) {
      // offset toward the rear wall so the ends meet the side walls beside
      // their windows, not across the centres
      const toward = door === "S" ? 1 : door === "N" ? -1 : door === "W" ? 1 : -1;
      if (door === "S" || door === "N") this.wallRun(cx, cz + toward * d * 0.16, base, base + H, "x", w - 2 * T, 0.15, "plaster", 0xd8d0c0, [doorOp(w * 0.22, base)]);
      else this.wallRun(cx + toward * w * 0.16, cz, base, base + H, "z", d - 2 * T, 0.15, "plaster", 0xd8d0c0, [doorOp(d * 0.22, base)]);
    }

    // ---- entrance dressing: cornice band, corner boards, drainpipes, step,
    // ---- awning, street number, electrical box (all merged static trim)
    const outX = door === "E" ? 1 : door === "W" ? -1 : 0;
    const outZ = door === "S" ? -1 : door === "N" ? 1 : 0;
    const doorAlongX = outZ !== 0;
    const doorCx = cx + outX * (w / 2);
    const doorCz = cz + outZ * (d / 2);
    const alongHalf = doorAlongX ? w / 2 : d / 2;
    const rng = mulberry32((((cx * 73856093) | 0) ^ ((cz * 19349663) | 0)) >>> 0);
    // eave cornice: protruding band just under the roof line
    this.block("concrete", cx, base + H - 0.09, cz - d / 2 - 0.05, w + 0.4, 0.17, 0.38, 0x6b5a48, false);
    this.block("concrete", cx, base + H - 0.09, cz + d / 2 + 0.05, w + 0.4, 0.17, 0.38, 0x6b5a48, false);
    this.block("concrete", cx - w / 2 - 0.05, base + H - 0.09, cz, 0.38, 0.17, d + 0.4, 0x6b5a48, false);
    this.block("concrete", cx + w / 2 + 0.05, base + H - 0.09, cz, 0.38, 0.17, d + 0.4, 0x6b5a48, false);
    // chunky corner boards
    for (const sx of [-1, 1]) for (const sz of [-1, 1])
      this.block("wood", cx + (sx * w) / 2, base + H / 2, cz + (sz * d) / 2, 0.22, H, 0.22, 0x5f4a34, false);
    // drainpipes flanking the entrance
    for (const sgn of [-1, 1]) {
      const px = doorCx + (doorAlongX ? sgn * (alongHalf - 0.45) : 0) + outX * 0.24;
      const pz = doorCz + (doorAlongX ? 0 : sgn * (alongHalf - 0.45)) + outZ * 0.24;
      this.drainpipe(px, pz, base + 0.12, base + H - 0.3);
    }
    // entrance step + tilted canopy awning on struts
    this.block("concrete", doorCx + outX * 0.72, base - 0.02, doorCz + outZ * 0.72,
      doorAlongX ? 3.0 : 1.15, 0.14, doorAlongX ? 1.15 : 3.0, 0x8d8579);
    const awn = this.boxGeo(doorAlongX ? 3.0 : 1.1, 0.07, doorAlongX ? 1.1 : 3.0, 2.5);
    if (doorAlongX) awn.rotateX(0.42 * outZ); else awn.rotateZ(-0.42 * outX);
    awn.translate(doorCx + outX * 0.55, base + 2.6, doorCz + outZ * 0.55);
    this.add("metal", paint(awn, 0x7a4a3a));
    for (const sgn of [-1, 1]) {
      const ax = doorCx + (doorAlongX ? sgn * 1.35 : 0);
      const az = doorCz + (doorAlongX ? 0 : sgn * 1.35);
      this.beam(ax + outX * 0.16, base + 2.95, az + outZ * 0.16, ax + outX * 1.02, base + 2.4, az + outZ * 1.02, 0.05, "metal", 0x3c4046);
    }
    // painted street number beside the door
    const num = 3 + (Math.abs(((cx * 31 + cz * 17) | 0)) % 87);
    const plate = this.stencilPlate(0.62, 0.34, String(num));
    plate.position.set(doorCx + (doorAlongX ? 1.85 : 0) + outX * 0.19, base + 1.82, doorCz + (doorAlongX ? 0 : 1.85) + outZ * 0.19);
    plate.rotation.y = Math.atan2(outX, outZ);
    this.group.add(plate);
    // electrical meter box + conduit beside the door
    const ex = doorCx - (doorAlongX ? 1.85 : 0) + outX * 0.24;
    const ez = doorCz - (doorAlongX ? 0 : 1.85) + outZ * 0.24;
    this.block("metal", ex, base + 1.42, ez, doorAlongX ? 0.36 : 0.14, 0.5, doorAlongX ? 0.14 : 0.36, 0x707880, false);
    this.block("metal", ex - outX * 0.06, base + 2.32, ez - outZ * 0.06, 0.06, 1.35, 0.06, 0x4a4d52, false);
    // ---- interior trim: baseboards, ceiling beams, corner pillars, furniture
    const bb = (x0: number, z0: number, x1: number, z1: number) => {
      const len = Math.hypot(x1 - x0, z1 - z0);
      if (len < 0.1) return;
      this.block("wood", (x0 + x1) / 2, base + 0.07, (z0 + z1) / 2, Math.abs(x1 - x0) || 0.03, 0.14, Math.abs(z1 - z0) || 0.03, trim, false);
    };
    const inX = w / 2 - T / 2, inZ = d / 2 - T / 2;
    // door-side baseboard splits around the doorway
    if (door === "S") { bb(cx - inX, cz - inZ + 0.02, cx - 1.25, cz - inZ + 0.02); bb(cx + 1.25, cz - inZ + 0.02, cx + inX, cz - inZ + 0.02); }
    else if (door === "N") { bb(cx - inX, cz + inZ - 0.02, cx - 1.25, cz + inZ - 0.02); bb(cx + 1.25, cz + inZ - 0.02, cx + inX, cz + inZ - 0.02); }
    else if (door === "W") { bb(cx - inX + 0.02, cz - inZ, cx - inX + 0.02, cz - 1.25); bb(cx - inX + 0.02, cz + 1.25, cx - inX + 0.02, cz + inZ); }
    else { bb(cx + inX - 0.02, cz - inZ, cx + inX - 0.02, cz - 1.25); bb(cx + inX - 0.02, cz + 1.25, cx + inX - 0.02, cz + inZ); }
    if (door !== "S") bb(cx - inX, cz - inZ + 0.02, cx + inX, cz - inZ + 0.02);
    if (door !== "N") bb(cx - inX, cz + inZ - 0.02, cx + inX, cz + inZ - 0.02);
    if (door !== "W") bb(cx - inX + 0.02, cz - inZ, cx - inX + 0.02, cz + inZ);
    if (door !== "E") bb(cx + inX - 0.02, cz - inZ, cx + inX - 0.02, cz + inZ);
    // exposed ceiling beams under the roof deck
    if (w >= d) for (const bx of [-w / 4, 0, w / 4]) this.block("wood", cx + bx, base + H - 0.14, cz, 0.17, 0.24, d - 0.6, trim, false);
    else for (const bz of [-d / 4, 0, d / 4]) this.block("wood", cx, base + H - 0.14, cz + bz, w - 0.6, 0.24, 0.17, trim, false);
    // interior corner pillars
    for (const sx of [-1, 1]) for (const sz of [-1, 1])
      this.block(mat, cx + sx * (w / 2 - 0.42), base + H / 2, cz + sz * (d / 2 - 0.42), 0.24, H, 0.24, wall);
    // grounded cover furniture along the back wall (clear of the door swing,
    // the loot spot and the corner crate): locker, shelving, table
    {
      const backDist = (doorAlongX ? d / 2 : w / 2) - T / 2 - 0.32;
      const at = (alongOff: number, dist: number): [number, number] =>
        doorAlongX ? [cx + alongOff, cz - outZ * dist] : [cx - outX * dist, cz + alongOff];
      // crate parking spot along the back wall: clear of the back wall face,
      // the side wall, and (where it fits) the locker beside it
      const crateOff = Math.max(-alongHalf * 0.45 - 1.35, -(alongHalf - 1.37));
      if (alongHalf > 4.0) {
        const [lx, lz] = at(Math.max(-alongHalf * 0.45, crateOff + 1.35), backDist);
        this.block("metal", lx, base + 0.95, lz, doorAlongX ? 0.95 : 0.5, 1.9, doorAlongX ? 0.5 : 0.95, 0x5a6068);
      }
      if (alongHalf > 3.1) {
        const [shx, shz] = at(0, backDist + 0.05);
        this.block("wood", shx, base + 0.75, shz, doorAlongX ? 1.4 : 0.45, 1.5, doorAlongX ? 0.45 : 1.4, 0x8a6a48);
      }
      if (alongHalf > 3.4) {
        const [tx, tz] = at(alongHalf * 0.48, backDist + 0.15);
        this.block("wood", tx, base + 0.77, tz, doorAlongX ? 1.7 : 0.85, 0.07, doorAlongX ? 0.85 : 1.7, 0xa87f52);
        for (const ox of [-0.7, 0.7]) for (const oz of [-0.3, 0.3])
          this.block("wood", tx + (doorAlongX ? ox : oz), base + 0.37, tz + (doorAlongX ? oz : ox), 0.07, 0.74, 0.07, 0x74563a, false);
      }
      // side-wall supply crate parked against the back wall, facing the room
      if (alongHalf > 3.1) {
        const [crx, crz] = at(crateOff, backDist - 0.36);
        this.lootCrate(crx, crz, undefined, base, Math.atan2(outX, outZ));
      }
    }
    // chimney stack + TV aerial on the ridge
    const chimOff = (rng() - 0.5) * (doorAlongX ? w : d) * 0.45;
    const chimX = doorAlongX ? cx + chimOff : cx;
    const chimZ = doorAlongX ? cz : cz + chimOff;
    this.block("brick", chimX, base + H + rise * 0.55, chimZ, 0.52, 1.3, 0.52, 0x9a5a48, false);
    this.block("concrete", chimX, base + H + rise * 0.55 + 0.68, chimZ, 0.68, 0.1, 0.68, 0x6e6a62, false);
    if (rng() < 0.6) {
      const aOff = -chimOff * 0.7;
      const ax = doorAlongX ? cx + aOff : cx;
      const az = doorAlongX ? cz : cz + aOff;
      const rod = new THREE.CylinderGeometry(0.018, 0.018, 1.5, 6);
      rod.translate(ax, base + H + rise + 0.7, az);
      this.add("metal", paint(rod, 0x3c4046));
      this.block("metal", ax, base + H + rise + 1.3, az, doorAlongX ? 0.85 : 0.04, 0.04, doorAlongX ? 0.04 : 0.85, 0x3c4046, false);
      this.block("metal", ax, base + H + rise + 1.05, az, doorAlongX ? 0.5 : 0.04, 0.04, doorAlongX ? 0.04 : 0.5, 0x3c4046, false);
    }
    this.footprints.push({ x: cx, z: cz, w, d, color: roof, house: true });
    this.lootSpots.push(new THREE.Vector3(cx - w * 0.2, base, cz - d * 0.18));
    this.crate(cx + w / 2 - 0.75, cz + d / 2 - 0.75, 0.85);
  }

  private crate(x: number, z: number, s = 1.15, lift = 0) {
    const y = this.getHeight(x, z) + lift + s / 2;
    this.block("wood", x, y, z, s, s, s, 0xe8d8c0, true, s);
    this.block("wood", x, y + s / 2 - 0.05, z, s + 0.05, 0.1, s + 0.05, 0x8a6a48, false);
    this.block("wood", x, y - s / 2 + 0.05, z, s + 0.05, 0.1, s + 0.05, 0x8a6a48, false);
  }

  /** Two-high crate stack plus a neighbour — classic peek-and-shoot cover. */
  private crateStack(x: number, z: number) {
    this.crate(x, z);
    this.crate(x + 0.15, z + 0.1, 0.95, 1.15);
    this.crate(x + 1.25, z + 0.7, 0.85);
  }

  private container(x: number, z: number, turned: boolean, color: number, level = 0) {
    const L = 6.1;
    const H = 2.6;
    const W = 2.44;
    const w = turned ? W : L;
    const d = turned ? L : W;
    const base = this.getHeight(x, z) - 0.05;
    const y = base + H / 2 + level * H;
    this.block("metal", x, y, z, w, H, d, color, true, 2.6);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        this.block("concrete", x + (sx * w) / 2, y, z + (sz * d) / 2, 0.16, H + 0.04, 0.16, 0x2c2c2c, false);
      }
    }
    this.block("concrete", x, y + H / 2, z, w + 0.06, 0.08, d + 0.06, 0x55524c, false);
    if (level === 0) this.footprints.push({ x, z, w, d, color, house: false });
  }

  /** Open-ended shipping container: two long walls, one closed end, roof — walk through and fight from inside. */
  private openContainer(x: number, z: number, turned: boolean, color: number) {
    const L = 6.1;
    const W = 2.44;
    const H = 2.6;
    const T = 0.14;
    const base = this.getHeight(x, z) - 0.05;
    const cy = base + H / 2;
    const w = turned ? W : L;
    const d = turned ? L : W;
    if (!turned) {
      this.block("metal", x, cy, z - W / 2 + T / 2, w, H, T, color);
      this.block("metal", x, cy, z + W / 2 - T / 2, w, H, T, color);
      this.block("metal", x - w / 2 + T / 2, cy, z, T, H, W, color);
    } else {
      this.block("metal", x - W / 2 + T / 2, cy, z, T, H, d, color);
      this.block("metal", x + W / 2 - T / 2, cy, z, T, H, d, color);
      this.block("metal", x, cy, z - d / 2 + T / 2, w, H, T, color);
    }
    this.block("metal", x, base + H + 0.06, z, w, 0.12, d, color);
    this.footprints.push({ x, z, w, d, color, house: false });
  }

  /** Parked rusted hulk: body + cabin colliders match the visible boxes. */
  private wreckProp(x: number, z: number, turned: boolean, col: number) {
    const y = this.getHeight(x, z);
    const w = turned ? 1.8 : 4.2;
    const d = turned ? 4.2 : 1.8;
    this.block("metal", x, y + 0.62, z, w, 0.85, d, col);
    this.block("metal", x - (turned ? 0 : 0.3), y + 1.28, z + (turned ? -0.3 : 0), turned ? 1.6 : 2.1, 0.6, turned ? 2.1 : 1.6, 0x394048);
    for (const sx of [-1, 1]) for (const sz of [-1, 1])
      this.block("metal", x + sx * (turned ? 0.8 : 1.5), y + 0.35, z + sz * (turned ? 1.5 : 0.8), 0.55, 0.7, 0.55, 0x22242a, false);
    this.footprints.push({ x, z, w, d, color: col, house: false });
  }

  private sandbags(x: number, z: number, alongX: boolean, len: number) {
    // doorway clearance: slide the whole bag line (visuals + collider) clear
    const n = this.nudgeOutOfPortals(x, this.getHeight(x, z) + 0.26, z, alongX ? len : 0.55, 1.52, alongX ? 0.55 : len);
    if (n) { x = n[0]; z = n[1]; }
    const base = this.getHeight(x, z);
    for (let layer = 0; layer < 4; layer++) {
      const n = Math.floor(len / 0.62) - (layer % 2);
      for (let i = 0; i < n; i++) {
        const off = -len / 2 + 0.31 + i * 0.62 + (layer % 2) * 0.31;
        const g = new THREE.CapsuleGeometry(0.17, 0.3, 2, 8);
        g.rotateZ(Math.PI / 2);
        g.scale(1, 0.8, 1.5);
        if (!alongX) g.rotateY(Math.PI / 2);
        g.translate(alongX ? x + off : x, base + 0.13 + layer * 0.25, alongX ? z : z + off);
        this.add("concrete", paint(g, hash2(i + layer * 7, Math.round(x)) > 0.5 ? 0xa8966b : 0x94835c));
      }
    }
    const w = alongX ? len : 0.55;
    const d = alongX ? 0.55 : len;
    this.colliders.push({ t: "box", minX: x - w / 2, maxX: x + w / 2, minY: base - 0.5, maxY: base + 1.02, minZ: z - d / 2, maxZ: z + d / 2 });
    this.footprints.push({ x, z, w, d, color: 0x94835c, house: false });
  }

  private hayBale(x: number, z: number, turned = false, lift = 0) {
    const base = this.getHeight(x, z) + lift;
    const g = new THREE.CylinderGeometry(0.65, 0.65, 1.35, 14);
    g.rotateZ(Math.PI / 2);
    if (turned) g.rotateY(Math.PI / 2);
    g.translate(x, base + 0.62, z);
    this.add("concrete", paint(g, 0xd2b14e));
    this.colliders.push({ t: "cyl", x, z, r: 0.66, minY: base, maxY: base + 1.2 });
  }

  /** chain-link runs queued for one merged alpha-tested mesh at finalize */
  private readonly chainlinkGeos: THREE.BufferGeometry[] = [];
  private chainlinkMat?: THREE.MeshStandardMaterial;

  /**
   * Chain-link fence run: galvanized posts + top rail, diamond-mesh panel
   * (merged into one draw call), and a MOVEMENT-solid collider tagged
   * `bullet: false` — players, bots and vehicles are stopped dead, but
   * bullets, tracers, knives and line-of-sight pass straight through.
   * `torn` runs are low (1.15 m): jumpable, with the mesh sagging to match.
   */
  private chainlinkRun(x0: number, z0: number, x1: number, z1: number, h = 2.4, torn = false, baseY?: number) {
    const len = Math.hypot(x1 - x0, z1 - z0);
    if (len < 0.3) return;
    const base = baseY ?? Math.min(this.getHeight(x0, z0), this.getHeight(x1, z1), this.getHeight((x0 + x1) / 2, (z0 + z1) / 2)) - 0.15;
    const meshH = torn ? h * 0.55 : h;
    const n = Math.max(1, Math.round(len / 3));
    for (let i = 0; i <= n; i++) {
      const x = lerp(x0, x1, i / n);
      const z = lerp(z0, z1, i / n);
      this.block("steel", x, base + h / 2, z, 0.12, h, 0.12, 0x6d767e, false);
    }
    // top rail
    const alongX = Math.abs(x1 - x0) > Math.abs(z1 - z0);
    const mx = (x0 + x1) / 2;
    const mz = (z0 + z1) / 2;
    this.block("steel", mx, base + h + 0.03, mz, alongX ? len : 0.09, 0.07, alongX ? 0.09 : len, 0x59616a, false);
    if (torn) {
      // sagging torn flap: short angled panel dropping from the rail
      const flap = new THREE.PlaneGeometry(len * 0.5, 0.7);
      flap.translate(-len * 0.2, 0, 0);
      flap.rotateZ(0.5);
      flap.rotateY(-Math.atan2(z1 - z0, x1 - x0));
      flap.translate(mx, base + h - 0.25, mz);
      this.chainlinkGeos.push(flap);
    }
    const g = new THREE.PlaneGeometry(len, meshH);
    const uv = g.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (len / 1.05), uv.getY(i) * (meshH / 1.05));
    g.rotateY(-Math.atan2(z1 - z0, x1 - x0));
    g.translate(mx, base + meshH / 2 + 0.1, mz);
    this.chainlinkGeos.push(g);
    const colH = torn ? 1.15 : h;
    this.colliders.push({
      t: "box",
      minX: Math.min(x0, x1) - 0.07, maxX: Math.max(x0, x1) + 0.07,
      minY: base - 0.4, maxY: base + colH + 0.1,
      minZ: Math.min(z0, z1) - 0.07, maxZ: Math.max(z0, z1) + 0.07,
      bullet: false,
    });
  }

  /** Merge all queued chain-link panels into a single alpha-tested mesh. */
  private finalizeChainlink() {
    if (!this.chainlinkGeos.length) return;
    this.chainlinkMat ??= new THREE.MeshStandardMaterial({
      map: Tex.chainlinkTexture(), alphaTest: 0.45, side: THREE.DoubleSide,
      metalness: 0.55, roughness: 0.5, color: 0xd6dde2,
    });
    const mesh = new THREE.Mesh(merge(this.chainlinkGeos), this.chainlinkMat);
    mesh.castShadow = false;
    this.group.add(mesh);
    this.chainlinkGeos.length = 0;
  }

  private fence(x0: number, z0: number, x1: number, z1: number) {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const alongX = Math.abs(x1 - x0) > Math.abs(z1 - z0);
    const mx = (x0 + x1) / 2;
    const mz = (z0 + z1) / 2;
    const base = this.getHeight(mx, mz);
    const n = Math.max(1, Math.round(len / 2));
    for (let i = 0; i <= n; i++) {
      const x = lerp(x0, x1, i / n);
      const z = lerp(z0, z1, i / n);
      this.block("wood", x, this.getHeight(x, z) + 0.55, z, 0.17, 1.15, 0.17, 0xb8a080, false);
    }
    for (const y of [0.55, 0.95]) {
      {
        const g = this.boxGeo(alongX ? len : 0.08, 0.13, alongX ? 0.08 : len, 2.5);
        g.translate(mx, base + y, mz);
        this.add("wood", paint(g, 0xc9b290));
        this.colliders.push({ t: "box", minX: mx - (alongX ? len : 0.08) / 2, maxX: mx + (alongX ? len : 0.08) / 2, minY: base + y - 0.07, maxY: base + y + 0.07, minZ: mz - (alongX ? 0.08 : len) / 2, maxZ: mz + (alongX ? 0.08 : len) / 2, bullet: false });
      }
    }
    const w = alongX ? len : 0.18;
    const d = alongX ? 0.18 : len;
    this.colliders.push({ t: "box", minX: mx - w / 2, maxX: mx + w / 2, minY: base - 0.5, maxY: base + 1.02, minZ: mz - d / 2, maxZ: mz + d / 2 });
  }

  private watchtower(x: number, z: number) {
    const base = this.getHeight(x, z);
    const wood = 0xb59a72;
    for (const sx of [-1.4, 1.4]) {
      for (const sz of [-1.4, 1.4]) {
        this.block("wood", x + sx, base + 3.6, z + sz, 0.24, 7.2, 0.24, wood);
      }
    }
    this.block("wood", x, base + 4.4, z, 3.4, 0.2, 3.4, wood);
    // solid rails, with a gap on the +x side where the stair flight arrives
    this.railing(x, z - 1.6, base + 4.5, "x", 3.3, "wood", wood, 0.9);
    this.railing(x, z + 1.6, base + 4.5, "x", 3.3, "wood", wood, 0.9);
    this.railing(x - 1.6, z, base + 4.5, "z", 3.3, "wood", wood, 0.9);
    this.railing(x + 1.6, z - 1.2, base + 4.5, "z", 0.9, "wood", wood, 0.9);
    this.railing(x + 1.6, z + 1.2, base + 4.5, "z", 0.9, "wood", wood, 0.9);
    this.buildStairs(x + 1.7 + 4.5 * 1.45, z, 1.3, "x", -1, base, base + 4.5, "wood", wood);
    const cone = new THREE.ConeGeometry(2.8, 1.4, 4);
    cone.rotateY(Math.PI / 4);
    cone.translate(x, base + 7.8, z);
    this.add("roof", paint(cone, 0x5b6470));
    this.footprints.push({ x, z, w: 3.4, d: 3.4, color: 0x7b6848, house: false });
    this.lootSpots.push(new THREE.Vector3(x, base, z));
  }

  /* ---------------------------------------------------------- POI builders */

  private buildSchool(p: { x: number; z: number }) {
    const cx = p.x;
    const cz = p.z;
    const W = 44;
    const D = 30;
    const T = 0.35;
    const base = this.getHeight(cx, cz);
    const fy = (i: number) => base + 0.15 + i * 3.4;
    const roofTop = fy(2) + 0.25;
    this.slab(cx, cz, fy(0), W + 0.6, D + 0.6, "concrete", 0x8f8a7e);
    const winRow = (y: number, half: number, step: number, skip?: (at: number) => boolean) => {
      const ops: WallOp[] = [];
      for (let at = -half; at <= half + 0.01; at += step) if (!skip || !skip(at)) ops.push(winOp(at, y));
      return ops;
    };
    // stairwell cutouts shared by the floor-1 slab and the roof slab (dog-leg shafts)
    const holes = [
      { x0: -20.9, x1: -15.2, z0: -14.3, z1: -12.3 },
      { x0: -20.9, x1: -15.2, z0: -12.2, z1: -10.2 },
      { x0: 15.2, x1: 20.9, z0: 12.3, z1: 14.3 },
      { x0: 15.2, x1: 20.9, z0: 10.2, z1: 12.2 },
    ];
    for (let i = 0; i < 2; i++) {
      const yB = fy(i);
      const yT = yB + 3.4;
      const entrance = i === 0 ? [{ at: 0, w: 2.6, y0: yB, y1: yB + 2.6, double: true }] : [];
      this.outerWalls(cx, cz, yB, yT, W, D, T, "brick", 0xc9977a, {
        S: [...entrance, ...winRow(yB, 18.5, 5.3, (at) => Math.abs(at) < 3.2)],
        // GF window at at=-18.5 sits right where the SW flight passes: the
        // treads entomb it (unclimbable, shots clip the flight) — skip it
        N: winRow(yB, 18.5, 5.3, (at) => i === 0 && Math.abs(at + 18.5) < 0.7),
        W: winRow(yB, 12, 6),
        E: [...(i === 0 ? [doorOp(2, yB)] : []), ...winRow(yB, 10, 6, (at) => Math.abs(at - 2) < 2)],
      });
      // corridor walls + classroom doors (3.2m central hall)
      const roomDoors = [-16.15, -5.3, 5.3, 16.15].map((at) => doorOp(at, yB));
      this.wallRun(cx, cz - 1.6, yB, yT, "x", W - 2 * T, 0.15, "plaster", 0xd6cfbe, roomDoors);
      this.wallRun(cx, cz + 1.6, yB, yT, "x", W - 2 * T, 0.15, "plaster", 0xd6cfbe, roomDoors);
      // cross walls dividing classrooms
      for (const wx of [-10.65, 0, 10.65]) {
        this.wallRun(cx + wx, cz - 8.1, yB, yT, "z", 12.9, 0.15, "plaster", 0xcfc6b2);
        this.wallRun(cx + wx, cz + 8.1, yB, yT, "z", 12.9, 0.15, "plaster", 0xcfc6b2);
      }
      if (i === 0) this.slab(cx, cz, fy(1), W - 0.2, D - 0.2, "linoleum", 0xb9b2a4, holes);
    }
    this.slab(cx, cz, roofTop, W - 0.2, D - 0.2, "roof", 0x6e6a62, holes);
    this.parapet(cx, cz, roofTop, W, D, 1.1, "brick", 0xb98a6c);
    // foundation plinth, cornice ledge, corner drainpipes, entrance stencil
    this.block("concrete", cx, base + 0.05, cz, W + 0.56, 0.55, D + 0.56, 0x7d7668, false);
    const corYS = roofTop - 0.43;
    this.block("concrete", cx, corYS, cz - D / 2 - 0.06, W + 0.44, 0.2, 0.5, 0x6b5a48, false);
    this.block("concrete", cx, corYS, cz + D / 2 + 0.06, W + 0.44, 0.2, 0.5, 0x6b5a48, false);
    this.block("concrete", cx - W / 2 - 0.06, corYS, cz, 0.5, 0.2, D + 0.44, 0x6b5a48, false);
    this.block("concrete", cx + W / 2 + 0.06, corYS, cz, 0.5, 0.2, D + 0.44, 0x6b5a48, false);
    for (const sx of [-1, 1]) for (const sz of [-1, 1])
      this.drainpipe(cx + sx * (W / 2 + 0.24), cz + sz * (D / 2 + 0.24), base + 0.15, roofTop - 0.45);
    {
      const plate = this.stencilPlate(0.9, 0.5, "A1");
      plate.position.set(cx + 2.6, fy(0) + 1.85, cz - D / 2 - 0.2);
      plate.rotation.y = Math.PI;
      this.group.add(plate);
    }
    // dual dog-leg stairwells in the SW / NE end rooms: two side-by-side lanes
    this.buildStairs(cx - 20.3, cz - 13.3, 1.9, "x", 1, fy(0), fy(1), "concrete", 0x9a958a);
    this.buildStairs(cx - 15.37, cz - 11.2, 1.9, "x", -1, fy(1), roofTop, "concrete", 0x9a958a);
    this.buildStairs(cx + 20.3, cz + 13.3, 1.9, "x", -1, fy(0), fy(1), "concrete", 0x9a958a);
    this.buildStairs(cx + 15.37, cz + 11.2, 1.9, "x", 1, fy(1), roofTop, "concrete", 0x9a958a);
    // landing platforms at the dog-leg turns + roof bridges from the top
    // treads to the roof slab (the shafts otherwise strand you over the well)
    this.block("concrete", cx - 14.9, fy(1) - 0.11, cz - 12.25, 0.95, 0.26, 4.2, 0x9a958a); // SW turn
    this.block("concrete", cx - 17.93, roofTop - 0.11, cz - 11.2, 5.5, 0.26, 2.0, 0x9a958a); // SW roof bridge
    this.block("concrete", cx + 14.9, fy(1) - 0.11, cz + 12.25, 0.95, 0.26, 4.2, 0x9a958a); // NE turn
    this.block("concrete", cx + 17.93, roofTop - 0.11, cz + 11.2, 5.5, 0.26, 2.0, 0x9a958a); // NE roof bridge
    // classroom desks (ground south rooms, first-floor north rooms)
    const desks = (roomCx: number, roomCz: number, y: number) => {
      for (let r = 0; r < 2; r++)
        for (let c = 0; c < 3; c++)
          this.block("wood", roomCx - 2.6 + c * 2.6, y + 0.38, roomCz - 1.8 + r * 3.4, 1.4, 0.75, 0.9, 0xb08a5a, false);
    };
    desks(cx - 5.3, cz - 8.2, fy(0));
    desks(cx + 5.3, cz - 8.2, fy(0));
    desks(cx - 5.3, cz + 8.2, fy(1));
    desks(cx + 5.3, cz + 8.2, fy(1));
    for (const [lx, lz, ly] of [[cx - 5.3, cz - 8, fy(0)], [cx + 8, cz - 6, fy(0)], [cx - 8, cz + 7, fy(1)], [cx + 5.3, cz + 8, fy(1)], [cx, cz - 12, fy(0)]] as const)
      this.dropLoot(lx, ly, lz); // classrooms/lobby — standard
    this.dropLoot(cx - 8, roofTop, cz + 6); // school roof — high tier
    this.dropLoot(cx + 10, roofTop, cz - 8); // school roof — high tier
    // roof hatch curbs + vents
    this.block("concrete", cx - 18, roofTop + 0.4, cz - 12.8, 3.4, 0.8, 2.6, 0x8f8a7e);
    this.block("metal", cx + 6, roofTop + 0.5, cz + 4, 2.2, 1.0, 1.6, 0x77828b);
    this.block("metal", cx - 4, roofTop + 0.4, cz - 6, 1.6, 0.8, 1.4, 0x77828b);
    // HVAC farm, vent stacks, penthouse and dish (clear of the stairwell holes)
    this.ladder(cx - W / 2, cz + 9, base - 0.15, roofTop, -1, 0); // before roofProps: keeps props out of the top-out
    this.roofProps(cx, cz, roofTop, W, D, 0xc9977a, [
      { x0: cx - 20.9, x1: cx - 15.2, z0: cz - 14.3, z1: cz - 10.2 },
      { x0: cx + 15.2, x1: cx + 20.9, z0: cz + 10.2, z1: cz + 14.3 },
      { x0: cx - 19.7, x1: cx - 16.3, z0: cz - 14.1, z1: cz - 11.5 },
      { x0: cx + 4.9, x1: cx + 7.1, z0: cz + 3.2, z1: cz + 4.8 },
      { x0: cx - 4.8, x1: cx - 3.2, z0: cz - 6.7, z1: cz - 5.3 },
      { x0: cx - 8.8, x1: cx - 7.2, z0: cz + 5.2, z1: cz + 6.8 },
      { x0: cx + 9.2, x1: cx + 10.8, z0: cz - 8.8, z1: cz - 7.2 },
      { x0: cx - 13.2, x1: cx - 10.8, z0: cz + D / 2 - 2.1, z1: cz + D / 2 + 0.2 },
    ]);
    // entrance canopy, steps, path, flagpole, courtyard hedges
    this.slab(cx, cz - D / 2 - 1.3, fy(0) + 3.05, 9, 2.6, "concrete", 0xa8a294);
    for (const sx of [-4.2, 4.2]) this.block("steel", cx + sx, fy(0) + 1.5, cz - D / 2 - 2.4, 0.22, 3.0, 0.22, 0x8a959e);
    this.block("concrete", cx, fy(0) - 0.06, cz - D / 2 - 1.8, 7, 0.18, 2.4, 0x9a958a);
    this.slab(cx, cz - D / 2 - 8, fy(0) - 0.02, 4.5, 12, "asphalt", 0x75726c);
    const pole = new THREE.CylinderGeometry(0.07, 0.1, 9, 8);
    pole.translate(cx + 7, fy(0) + 4.5, cz - D / 2 - 7);
    this.add("metal", paint(pole, 0xb9bfc4));
    this.block("metal", cx + 7.75, fy(0) + 8.2, cz - D / 2 - 7, 1.5, 0.9, 0.05, 0x8c4a34, false);
    for (const hx of [-14, -9.5, 10, 14.5]) this.block("concrete", cx + hx, fy(0) + 0.45, cz - D / 2 - 5, 3.6, 0.9, 0.7, 0x5d7a3e);

    // gym annex on the east side, stage at the far end
    const gx = cx + W / 2 + 8;
    const gz = cz + 2;
    const gTop = fy(0) + 7.3;
    const bigWin = (at: number): WallOp => ({ at, w: 2.6, y0: fy(0) + 4.4, y1: fy(0) + 6.4 });
    this.outerWalls(gx, gz, fy(0), gTop, 16, 12, 0.3, "brick", 0xbd8a68, {
      W: [doorOp(0, fy(0))],
      E: [bigWin(-3.4), bigWin(3.4)],
      S: [bigWin(-4), bigWin(4)],
      N: [bigWin(-4), bigWin(4)],
    });
    this.slab(gx, gz, gTop + 0.25, 16.3, 12.3, "roof", 0x6e6a62);
    this.parapet(gx, gz, gTop + 0.25, 16.3, 12.3, 0.5, "brick", 0xbd8a68);
    this.block("wood", gx + 5.6, fy(0) + 0.28, gz, 4.6, 0.55, 9, 0xa87f52); // stage (step-up height)
    this.block("wood", gx + 7.6, fy(0) + 2.6, gz, 0.25, 1.4, 2.2, 0x8a6a48, false); // backboard
    this.dropLoot(gx + 5.6, fy(0) + 0.55, gz); // gym stage — high tier
    this.dropLoot(gx - 3, fy(0), gz + 3);
    this.sandbags(cx - 10, cz - D / 2 - 10, true, 4);
    this.crate(cx + 12, cz - D / 2 - 6);
    // west annex + bicycle canopy + courtyard crouch walls
    this.house(cx - 32, cz - 13, 7, 6, "E", 0xd8cfb8, 0x74482f);
    this.canopy(cx - 30, cz + 8, 8, 6, 2.7);
    this.coverWall(cx, cz + 23, "x", 10, 1.15, "brick", 0xb98a6c);
    this.coverWall(cx + 43, cz - 5, "z", 8, 1.25, "concrete", 0xa8a294);
    this.crateStack(cx - 24, cz - 24);
    this.lootCrate(cx + 2.8, cz - D / 2 + 1.1, undefined, fy(0), 0); // lobby south wall
    this.lootCrate(cx - W / 2 + 1.1, cz - 6, undefined, fy(0), Math.PI / 2); // west classroom
    this.lootCrate(cx + W / 2 - 1.1, cz + 8, undefined, fy(1), -Math.PI / 2); // east classroom, floor 1
    this.lootCrate(cx - 12, cz + D / 2 - 1.1, undefined, roofTop, Math.PI); // roof parapet
    this.lootCrate(cx - 30, cz + 8);
    this.lootCrate(gx + 1, gz + 4, true, fy(0));
    // larger classroom wings so the Academy rivals Downtown on foot and on the minimap
    this.twoStoryHouse(cx - 23, cz + 23, 14, 10, "S", "brick", 0xbd8a68);
    this.house(cx + 33, cz + 21, 12, 9, "W", 0xd8cfb8, 0x55606e, "brick");
  }

  private apartBlock(cx: number, cz: number, W: number, D: number, floors: number, mat: string, tint: number, facade: Side, bridgeDoor?: { side: Side; floor: number }) {
    const base = this.getHeight(cx, cz);
    const fy = (i: number) => base + 0.15 + i * 3.4;
    const T = 0.3;
    const sign = facade === "N" ? 1 : -1; // +1: street facade faces +z
    const partX = -W / 2 + 7.2; // stairwell partition (local x)
    const span = W - 7.2 - T;
    const unitC = [0, 1, 2].map((u) => partX + (span * (u + 0.5)) / 3);
    const hole = { x0: -W / 2 + 0.32, x1: -W / 2 + 6.25, z0: -D / 2 + 0.3, z1: -D / 2 + 4.3 };
    const run = 3.4 * 1.45;
    this.slab(cx, cz, fy(0), W + 0.5, D + 0.5, "concrete", 0x8f8a7e);
    // foundation plinth skirt, overhanging cornice ledge, corner drainpipes
    this.block("concrete", cx, base + 0.08, cz, W + 0.56, 0.55, D + 0.56, 0x7d7668, false);
    const corY = fy(floors) - 0.18;
    this.block("concrete", cx, corY, cz - D / 2 - 0.06, W + 0.44, 0.2, 0.5, 0x6b5a48, false);
    this.block("concrete", cx, corY, cz + D / 2 + 0.06, W + 0.44, 0.2, 0.5, 0x6b5a48, false);
    this.block("concrete", cx - W / 2 - 0.06, corY, cz, 0.5, 0.2, D + 0.44, 0x6b5a48, false);
    this.block("concrete", cx + W / 2 + 0.06, corY, cz, 0.5, 0.2, D + 0.44, 0x6b5a48, false);
    for (const sx of [-1, 1]) for (const sz of [-1, 1])
      this.drainpipe(cx + sx * (W / 2 + 0.24), cz + sz * (D / 2 + 0.24), base + 0.15, fy(floors) - 0.45);
    for (let i = 0; i < floors; i++) {
      const yB = fy(i);
      const yT = yB + 3.4;
      const s3 = span / 3; // unit frontage along the facade
      const facadeOps: WallOp[] = [];
      for (const uc of unitC) {
        // wide street-facing long window left of centre, entry/balcony door right
        facadeOps.push({ at: uc - s3 * 0.16, w: clamp(s3 * 0.56, 2.0, 3.4), y0: yB + 0.95, y1: yB + 2.3 });
        if (i === 0) facadeOps.push(doorOp(uc + s3 * 0.34, yB, true));
        else facadeOps.push({ at: uc + s3 * 0.34, w: 1.1, y0: yB, y1: yB + 2.3, steel: true });
      }
      const backOps = unitC.map((uc) => winOp(uc, yB));
      const endOps = (side: Side): WallOp[] => {
        const ops = [winOp(-D * 0.25, yB), winOp(D * 0.25, yB)];
        if (bridgeDoor && bridgeDoor.side === side && bridgeDoor.floor === i) ops.push(doorOp(0, yB));
        return ops;
      };
      const sides: Partial<Record<Side, WallOp[]>> = facade === "N"
        ? { N: facadeOps, S: backOps, E: endOps("E"), W: endOps("W") }
        : { S: facadeOps, N: backOps, E: endOps("E"), W: endOps("W") };
      this.outerWalls(cx, cz, yB, yT, W, D, T, mat, tint, sides);
      if (i === 0) {
        // recessed lobby dress: canopy slab, posts and step over each street door
        for (const uc of unitC) {
          const dcx = cx + uc + s3 * 0.34;
          const fz = cz + sign * (D / 2);
          this.block("concrete", dcx, yB + 2.62, fz + sign * 0.62, 2.6, 0.16, 1.35, 0x8f8a7e);
          // posts stand clear of the door portal zone (1.3 m deep, width + 1.0 m)
          for (const px of [-1.15, 1.15]) this.block("steel", dcx + px, yB + 1.3, fz + sign * 1.38, 0.14, 2.6, 0.14, 0x707b84);
          this.block("concrete", dcx, yB - 0.02, fz + sign * 0.55, 2.4, 0.1, 1.1, 0x9a958a);
        }
      }
      // painted floor number beside the stairwell door
      {
        const plate = this.stencilPlate(0.62, 0.34, `0${i + 1}`);
        plate.position.set(cx + partX + 0.16, yB + 1.78, cz + 1.35);
        plate.rotation.y = Math.PI / 2;
        this.group.add(plate);
      }
      // interior: stairwell partition, corridor walls, unit cross walls
      this.wallRun(cx + partX, cz, yB, yT, "z", D - 2 * T, 0.15, "plaster", 0xd8d0c0, [doorOp(0, yB), doorOp(-D / 2 + 1.85, yB), doorOp(-D / 2 + 3.95, yB)]);
      const corrLen = cx + W / 2 - T - (cx + partX);
      const corrC = cx + partX + corrLen / 2;
      const corrDoors = unitC.map((uc) => doorOp(uc - (corrC - cx), yB));
      this.wallRun(corrC, cz - 1.1, yB, yT, "x", corrLen, 0.15, "plaster", 0xdcd4c4, corrDoors);
      this.wallRun(corrC, cz + 1.1, yB, yT, "x", corrLen, 0.15, "plaster", 0xdcd4c4, corrDoors);
      for (const ux of [partX + span / 3, partX + (2 * span) / 3]) {
        this.wallRun(cx + ux, cz - (1.1 + (D - 2 * T - 2.2) / 4), yB, yT, "z", (D - 2 * T - 2.2) / 2, 0.15, "plaster", 0xd0c8b4);
        this.wallRun(cx + ux, cz + (1.1 + (D - 2 * T - 2.2) / 4), yB, yT, "z", (D - 2 * T - 2.2) / 2, 0.15, "plaster", 0xd0c8b4);
      }
      // kitchen counters + tables in the units
      for (const uc of unitC) {
        this.block("concrete", cx + uc - span / 6 + 0.5, yB + 0.45, cz + sign * (D / 2 - T - 0.45) * -1 * -1, 1.9, 0.9, 0.7, 0xb9b4a8, false);
        this.block("wood", cx + uc + 0.6, yB + 0.4, cz - sign * (D / 2 - T - 1.6), 1.7, 0.8, 1.1, 0xa87f52, false);
      }
      {
        const prevTier = this.curTier;
        this.curTier = "interiorDetailChunk";
        for (const uc of unitC) this.furnishApartUnit(cx, cz, uc, s3, yB, sign, T, D);
        this.curTier = prevTier;
      }
      if (i === 0) for (const uc of unitC) this.dropLoot(cx + uc, yB, cz + sign * 2.6);
      else if (i % 2 === 0) for (const uc of unitC) this.dropLoot(cx + uc, yB, cz - sign * 2.8);
      if (i === 0) {
        this.lootCrate(cx - W / 2 + 1.7, cz + D * 0.16, undefined, yB, Math.PI / 2); // stairwell corner
        this.lootCrate(cx + unitC[1] + s3 * 0.34 - 1.6, cz + sign * (D / 2 - T - 0.62), undefined, yB, sign > 0 ? Math.PI : 0);
      } else {
        this.lootCrate(cx + unitC[i % 3] - s3 * 0.3 + 0.35, cz - sign * (D / 2 - T - 0.62), undefined, yB, sign > 0 ? 0 : Math.PI);
      }
      // balconies on the street facade (floors 1+) — centred on the balcony
      // door (uc + s3*0.34) so the side cheeks stand clear of its portal zone
      if (i >= 1) {
        for (const uc of unitC) {
          const bz = cz + sign * (D / 2 + 0.75);
          const dcx = cx + uc + s3 * 0.34;
          const bw = Math.min(3.4, s3 * 0.92);
          this.block("concrete", dcx, yB - 0.07, bz, bw, 0.18, 1.5, 0xa8a294);
          this.railing(dcx, bz + sign * 0.68, yB + 0.02, "x", bw, "metal", 0x8a959e);
          this.railing(dcx - bw / 2 + 0.06, bz - sign * 0.1, yB + 0.02, "z", 1.3, "metal", 0x8a959e);
          this.railing(dcx + bw / 2 - 0.06, bz - sign * 0.1, yB + 0.02, "z", 1.3, "metal", 0x8a959e);
        }
      }
      if (i < floors) this.slab(cx, cz, fy(i + 1) === fy(floors) ? fy(i + 1) + 0.25 : fy(i + 1), W - 0.2, D - 0.2, i === 0 ? "linoleum" : "concrete", 0xb3aa9c, [hole]);
    }
    // two-lane dog-leg in the west stairwell: lane A (+x) on even flights, lane B (-x) on odd
    for (let i = 0; i < floors; i++) {
      const sgn: 1 | -1 = i % 2 === 0 ? 1 : -1;
      const bx = sgn > 0 ? cx - W / 2 + 0.8 : cx - W / 2 + 0.8 + run;
      const laneZ = cz - D / 2 + (i % 2 === 0 ? 1.05 : 3.15);
      const yTop = i + 1 < floors ? fy(i + 1) : fy(floors) + 0.25;
      this.buildStairs(bx, laneZ, 1.9, "x", sgn, fy(i), yTop, "concrete", 0x9a958a);
      // landing platform at the flight top: closes the gap between the last
      // tread and the slab edge so the dog-leg turn has floor to stand on
      const runI = (yTop - fy(i)) * 1.45;
      const topX = bx + sgn * runI;
      const landCx = clamp(topX + sgn * 0.47, cx - W / 2 + 0.55, cx + partX - 0.55);
      this.block("concrete", landCx, yTop - 0.11, cz - D / 2 + 2.2, 0.95, 0.26, 4.3, 0x9a958a);
    }
    const roofY = fy(floors) + 0.25;
    this.parapet(cx, cz, roofY, W, D, 1.1, mat, tint);
    // stair-head access shack: cheeks + cap over the dog-leg hole, open roof-side
    {
      const shH = 2.3;
      const shCz = cz + (hole.z0 + hole.z1) / 2;
      const shW = hole.x1 - hole.x0 + 0.5;
      const shD = hole.z1 - hole.z0 + 0.5;
      this.block(mat, cx + hole.x0 - 0.1, roofY + shH / 2, shCz, 0.2, shH, shD, tint);
      this.block(mat, cx + hole.x1 + 0.1, roofY + shH / 2, shCz, 0.2, shH, shD, tint);
      this.block(mat, cx + (hole.x0 + hole.x1) / 2, roofY + shH / 2, cz + hole.z0 - 0.1, shW, shH, 0.2, tint);
      this.block("concrete", cx + (hole.x0 + hole.x1) / 2, roofY + shH + 0.07, shCz, shW + 0.3, 0.14, shD + 0.3, 0x6e6a62);
      this.lootCrate(cx + hole.x1 + 0.95, shCz, undefined, roofY, Math.PI / 2);
    }
    this.block("metal", cx + W * 0.22, roofY + 0.5, cz - D * 0.2, 2.4, 1.0, 1.8, 0x77828b);
    this.block("concrete", cx - W * 0.2, roofY + 0.35, cz + D * 0.25, 1.8, 0.7, 1.5, 0x9a958a);
    this.ladder(cx + W / 2, cz, this.getHeight(cx + W / 2 + 0.4, cz) - 0.1, roofY, 1, 0); // before roofProps
    this.roofProps(cx, cz, roofY, W, D, tint, [
      { x0: cx + hole.x0, x1: cx + hole.x1, z0: cz + hole.z0, z1: cz + hole.z1 },
      { x0: cx + W * 0.22 - 1.2, x1: cx + W * 0.22 + 1.2, z0: cz - D * 0.2 - 0.9, z1: cz - D * 0.2 + 0.9 },
      { x0: cx - W * 0.2 - 0.9, x1: cx - W * 0.2 + 0.9, z0: cz + D * 0.25 - 0.75, z1: cz + D * 0.25 + 0.75 },
      { x0: cx + W * 0.1 - 0.8, x1: cx + W * 0.1 + 0.8, z0: cz - 0.8, z1: cz + 0.8 },
    ]);
    this.dressRoof(cx, cz, roofY, W, D, (((cx * 1000) | 0) * 31 + ((cz * 1000) | 0)) >>> 0, [
      { x0: cx + hole.x0, x1: cx + hole.x1, z0: cz + hole.z0, z1: cz + hole.z1 },
      { x0: cx + W * 0.22 - 1.2, x1: cx + W * 0.22 + 1.2, z0: cz - D * 0.2 - 0.9, z1: cz - D * 0.2 + 0.9 },
      { x0: cx - W * 0.2 - 0.9, x1: cx - W * 0.2 + 0.9, z0: cz + D * 0.25 - 0.75, z1: cz + D * 0.25 + 0.75 },
      { x0: cx + W * 0.1 - 0.8, x1: cx + W * 0.1 + 0.8, z0: cz - 0.8, z1: cz + 0.8 },
    ]);
    this.dropLoot(cx + W * 0.1, roofY, cz); // rooftop — high tier
    this.footprints.push({ x: cx, z: cz, w: W, d: D, color: tint, house: false });
  }

  /** Compact two-storey house (Downtown infill): stairwell, balcony, roof parapet. */
  private twoStoryHouse(cx: number, cz: number, w: number, d: number, facade: Side, mat: string, tint: number) {
    const base = this.getHeight(cx, cz);
    const fy = (i: number) => base + 0.15 + i * 3.25;
    const T = 0.28;
    const faceSign = facade === "N" ? 1 : -1;
    const holeW = 2.3;
    const holeD = Math.min(d - 0.8, 5.5); // slab edge meets the top tread (run 4.71 from z=-d/2+1.0)
    this.slab(cx, cz, fy(0), w + 0.5, d + 0.5, "concrete", 0x9a958a);
    // foundation plinth, cornice ledge, facade drainpipes (merged trim)
    this.block("concrete", cx, base + 0.02, cz, w + 0.56, 0.55, d + 0.56, 0x7d7668, false);
    const corY2 = fy(2) - 0.15;
    this.block("concrete", cx, corY2, cz - d / 2 - 0.05, w + 0.4, 0.18, 0.46, 0x6b5a48, false);
    this.block("concrete", cx, corY2, cz + d / 2 + 0.05, w + 0.4, 0.18, 0.46, 0x6b5a48, false);
    this.block("concrete", cx - w / 2 - 0.05, corY2, cz, 0.46, 0.18, d + 0.4, 0x6b5a48, false);
    this.block("concrete", cx + w / 2 + 0.05, corY2, cz, 0.46, 0.18, d + 0.4, 0x6b5a48, false);
    for (const sx of [-1, 1]) this.drainpipe(cx + sx * (w / 2 + 0.22), cz + faceSign * (d / 2 + 0.22), base + 0.15, fy(2) - 0.4);
    // front porch: deck, corner posts and a flat cap over the facade door
    {
      const pz = cz + faceSign * (d / 2 + 0.8);
      this.block("concrete", cx, fy(0) - 0.01, pz, 3.6, 0.12, 1.7, 0xa8a294);
      for (const px of [-1.6, 1.6]) this.block("wood", cx + px, fy(0) + 1.35, pz + faceSign * 0.72, 0.15, 2.7, 0.15, 0x6b4a2c);
      this.block("roof", cx, fy(0) + 2.78, pz, 3.9, 0.12, 1.9, 0x6e6a62);
    }
    // window + door trim frames and the front step (flush on the walls, visual only)
    {
      const fz = cz + faceSign * (d / 2);
      const bz2 = cz - faceSign * (d / 2);
      const trim = 0x8f8676;
      const winFrame = (wx: number, wz: number, yB: number, alongX: boolean) => {
        const y0 = yB + 0.75, y1 = yB + 2.45, midY = (y0 + y1) / 2, hgt = y1 - y0 + 0.18;
        if (alongX) {
          this.block("concrete", wx, y0 - 0.04, wz, 1.72, 0.09, 0.44, trim, false); // sill
          this.block("concrete", wx, y1 + 0.05, wz, 1.72, 0.12, 0.44, trim, false); // lintel
          this.block("concrete", wx - 0.75, midY, wz, 0.1, hgt, 0.44, trim, false);
          this.block("concrete", wx + 0.75, midY, wz, 0.1, hgt, 0.44, trim, false);
        } else {
          this.block("concrete", wx, y0 - 0.04, wz, 0.44, 0.09, 1.72, trim, false);
          this.block("concrete", wx, y1 + 0.05, wz, 0.44, 0.12, 1.72, trim, false);
          this.block("concrete", wx, midY, wz - 0.75, 0.44, hgt, 0.1, trim, false);
          this.block("concrete", wx, midY, wz + 0.75, 0.44, hgt, 0.1, trim, false);
        }
      };
      const doorFrame = (dx: number, dz: number, yB: number, head: number, alongX: boolean) => {
        if (alongX) {
          this.block("wood", dx - 0.86, yB + head / 2, dz, 0.12, head, 0.4, 0x6b4a2c, false);
          this.block("wood", dx + 0.86, yB + head / 2, dz, 0.12, head, 0.4, 0x6b4a2c, false);
          this.block("wood", dx, yB + head + 0.06, dz, 1.88, 0.14, 0.4, 0x6b4a2c, false);
        } else {
          this.block("wood", dx, yB + head / 2, dz - 0.86, 0.4, head, 0.12, 0x6b4a2c, false);
          this.block("wood", dx, yB + head / 2, dz + 0.86, 0.4, head, 0.12, 0x6b4a2c, false);
          this.block("wood", dx, yB + head + 0.06, dz, 0.4, 0.14, 1.88, 0x6b4a2c, false);
        }
      };
      for (let i = 0; i < 2; i++) {
        const yB = fy(i);
        winFrame(cx - w / 4, fz, yB, true);
        winFrame(cx + w / 4, fz, yB, true);
        winFrame(cx - w / 4, bz2, yB, true);
        winFrame(cx + w / 4, bz2, yB, true);
        winFrame(cx - w / 2, cz, yB, false);
        winFrame(cx + w / 2, cz, yB, false);
      }
      doorFrame(cx, fz, fy(0), 2.45, true);
      doorFrame(cx, bz2, fy(0), 2.45, true);
      doorFrame(cx, fz, fy(1), 2.25, true); // balcony door
      // front step below the porch deck
      this.block("concrete", cx, fy(0) - 0.05, cz + faceSign * (d / 2 + 1.92), 2.0, 0.14, 0.55, 0x8f8676);
    }
    for (let i = 0; i < 2; i++) {
      const yB = fy(i);
      const yT = yB + 3.25;
      const facadeOps: WallOp[] = i === 0
        ? [doorOp(0, yB, mat === "brick"), winOp(-w / 4, yB), winOp(w / 4, yB)]
        : [{ at: 0, w: 1.6, y0: yB, y1: yB + 2.25, steel: mat === "brick" }, winOp(-w / 4, yB), winOp(w / 4, yB)];
      const backOps: WallOp[] = i === 0
        ? [doorOp(0, yB), winOp(-w / 4, yB), winOp(w / 4, yB)]
        : [winOp(-w / 4, yB), winOp(w / 4, yB)];
      const endOps: WallOp[] = [winOp(0, yB)];
      const sides: Partial<Record<Side, WallOp[]>> = facade === "N"
        ? { N: facadeOps, S: backOps, E: endOps, W: endOps }
        : { S: facadeOps, N: backOps, E: endOps, W: endOps };
      this.outerWalls(cx, cz, yB, yT, w, d, T, mat, tint, sides);
      this.wallRun(cx + w * 0.16, cz, yB, yT, "z", d - 2 * T, 0.15, "plaster", 0xd8d0c0, [doorOp(0, yB)]);
      if (i === 0) {
        const sw = w - 0.2;
        const sd = d - 0.2;
        this.slab(cx, cz, fy(1), sw, sd, "linoleum", 0xb9b2a4, [
          { x0: -sw / 2, x1: -sw / 2 + holeW, z0: -sd / 2, z1: -sd / 2 + holeD },
        ]);
        this.block("concrete", cx + w * 0.3, yB + 0.45, cz - faceSign * (d / 2 - T - 0.45), 1.9, 0.9, 0.7, 0xb9b4a8, false);
        this.block("wood", cx - w * 0.3, yB + 0.4, cz - faceSign * (d / 2 - T - 1.5), 1.7, 0.8, 1.1, 0xa87f52, false);
        // kitchen run: stove + hob beside the counter, fridge in the back corner
        this.block("metal", cx + w * 0.3 - 1.35, yB + 0.45, cz - faceSign * (d / 2 - T - 0.45), 0.65, 0.9, 0.62, 0x2c2f33);
        this.block("metal", cx + w * 0.3 - 1.35, yB + 0.92, cz - faceSign * (d / 2 - T - 0.45), 0.58, 0.05, 0.55, 0x14161a, false);
        this.block("metal", cx + w / 2 - T - 0.42, yB + 0.95, cz - faceSign * (d / 2 - T - 0.5), 0.8, 1.9, 0.75, 0xb9bcbe);
        // dining table (east room, clear of both door paths)
        this.block("wood", cx + w * 0.3, yB + 0.74, cz - faceSign * 2.3, 1.7, 0.08, 1.0, 0x8a6a44);
        for (const lx of [-0.75, 0.75]) for (const lz of [-0.4, 0.4]) {
          this.block("wood", cx + w * 0.3 + lx, yB + 0.35, cz - faceSign * 2.3 + lz, 0.09, 0.7, 0.09, 0x6b4a2c);
        }
        // west-room living corner: sofa + coffee table on a rug, shelf on the partition
        this.block("plaster", cx - w * 0.24, yB + 0.38, cz - faceSign * (d / 2 - T - 0.62), 1.95, 0.5, 0.95, 0x5d6b52);
        this.block("plaster", cx - w * 0.24, yB + 0.68, cz - faceSign * (d / 2 - T - 0.22), 1.95, 0.85, 0.28, 0x55634c);
        for (const ax of [-0.83, 0.83]) {
          this.block("plaster", cx - w * 0.24 + ax, yB + 0.55, cz - faceSign * (d / 2 - T - 0.62), 0.28, 0.62, 0.95, 0x5d6b52);
        }
        this.block("wood", cx - w * 0.24, yB + 0.21, cz - faceSign * (d / 2 - T - 1.75), 1.15, 0.42, 0.6, 0x8a6a44);
        this.block("plaster", cx - w * 0.24, yB + 0.03, cz - faceSign * (d / 2 - T - 1.3), 2.3, 0.045, 1.9, 0x7a3a34, false); // rug
        this.block("wood", cx + w * 0.16 - 0.33, yB + 0.85, cz - 2.55, 0.35, 1.7, 1.5, 0x6b4a2c);
        this.block("wood", cx + w * 0.16 - 0.33, yB + 1.28, cz - 2.55, 0.3, 0.05, 1.44, 0x8a6a44, false);
      } else {
        const bz = cz + faceSign * (d / 2 + 0.8);
        this.block("concrete", cx, yB - 0.07, bz, w * 0.45, 0.18, 1.6, 0xa8a294);
        this.railing(cx, bz + faceSign * 0.72, yB + 0.02, "x", w * 0.45, "metal", 0x8a959e);
        this.railing(cx - w * 0.225, bz, yB + 0.02, "z", 1.4, "metal", 0x8a959e);
        this.railing(cx + w * 0.225, bz, yB + 0.02, "z", 1.4, "metal", 0x8a959e);
        // bedroom (west, south wall — clear of the stair hole and the facade window)
        const bedX = cx - w / 2 + 5.3;
        const bedZ = cz + d / 2 - T - 1.2;
        this.block("wood", bedX, yB + 0.3, bedZ, 1.65, 0.32, 2.25, 0x6b4a2c);
        this.block("plaster", bedX, yB + 0.56, bedZ, 1.5, 0.2, 2.1, 0xd8d2c2);
        this.block("plaster", bedX, yB + 0.69, bedZ - 0.35, 1.54, 0.08, 1.3, 0x74584a, false);
        this.block("plaster", bedX, yB + 0.7, bedZ + 0.78, 0.62, 0.15, 0.42, 0xe8e2d2, false);
        this.block("wood", bedX, yB + 0.62, cz + d / 2 - T - 0.08, 1.65, 0.95, 0.14, 0x6b4a2c);
        this.block("wood", bedX + 1.15, yB + 0.42, bedZ, 0.5, 0.55, 0.42, 0x8a6a44); // nightstand
        // east room: wardrobe on the partition, desk on the east wall, crate stack
        this.block("wood", cx + w * 0.16 + 0.48, yB + 1.05, cz - 2.3, 0.62, 2.1, 1.9, 0x5d4630);
        this.block("wood", cx + w / 2 - T - 0.42, yB + 0.74, cz - faceSign * 1.9, 0.65, 0.07, 1.5, 0x8a6a44);
        for (const dz2 of [-0.65, 0.65]) {
          this.block("wood", cx + w / 2 - T - 0.42, yB + 0.37, cz - faceSign * 1.9 + dz2, 0.58, 0.7, 0.07, 0x6b4a2c);
        }
        this.block("wood", cx + w / 2 - T - 1.2, yB + 0.43, cz - faceSign * 1.9, 0.45, 0.85, 0.45, 0x74584a);
        this.block("wood", cx + w * 0.36 - 1.7, yB + 0.35, cz - faceSign * (d / 2 - T - 0.62), 0.7, 0.7, 0.7, 0xa87f52);
        this.block("wood", cx + w * 0.36 - 1.62, yB + 1.0, cz - faceSign * (d / 2 - T - 0.62), 0.54, 0.6, 0.54, 0x8a6a44);
      }
    }
    this.buildStairs(cx - w / 2 + holeW / 2 + 0.1, cz - d / 2 + 1.0, holeW - 0.3, "z", 1, fy(0), fy(1), "concrete", 0x9a958a);
    const roofY = fy(2) + 0.25;
    this.slab(cx, cz, roofY, w + 0.9, d + 0.9, "roof", 0x6e6a62); // overhang ledge outside the parapet
    this.parapet(cx, cz, roofY, w + 0.4, d + 0.4, 0.5, mat, tint);
    this.block("concrete", cx + w * 0.3, roofY + 0.55, cz - d * 0.28, 0.7, 1.1, 0.7, 0x9a958a);
    for (const vx of [-1.9, 1.8]) {
      this.block("metal", cx + w * 0.3 + vx, roofY + 0.75, cz - d * 0.28 + vx * 0.35, 0.5, 1.0, 0.5, 0x707b84);
      this.block("metal", cx + w * 0.3 + vx, roofY + 1.3, cz - d * 0.28 + vx * 0.35, 0.68, 0.1, 0.68, 0x596066);
    }
    this.ladder(cx + w / 2, cz + d / 4, this.getHeight(cx + w / 2 + 0.4, cz + d / 4) - 0.1, roofY, 1, 0); // before roofProps
    this.roofProps(cx, cz, roofY, w + 0.4, d + 0.4, tint, [
      { x0: cx + w * 0.3 - 0.7, x1: cx + w * 0.3 + 0.7, z0: cz - d * 0.28 - 0.7, z1: cz - d * 0.28 + 0.7 },
      { x0: cx + w * 0.3 - 2.3, x1: cx + w * 0.3 - 1.5, z0: cz - d * 0.28 - 1.0, z1: cz - d * 0.28 + 0.1 },
      { x0: cx + w * 0.3 + 1.4, x1: cx + w * 0.3 + 2.2, z0: cz - d * 0.28 + 0.3, z1: cz - d * 0.28 + 1.0 },
    ]);
    this.dressRoof(cx, cz, roofY, w + 0.4, d + 0.4, (((cx * 1000) | 0) * 31 + ((cz * 1000) | 0)) >>> 0, [
      { x0: cx + w * 0.3 - 0.7, x1: cx + w * 0.3 + 0.7, z0: cz - d * 0.28 - 0.7, z1: cz - d * 0.28 + 0.7 },
      { x0: cx + w * 0.3 - 2.3, x1: cx + w * 0.3 - 1.5, z0: cz - d * 0.28 - 1.0, z1: cz - d * 0.28 + 0.1 },
      { x0: cx + w * 0.3 + 1.4, x1: cx + w * 0.3 + 2.2, z0: cz - d * 0.28 + 0.3, z1: cz - d * 0.28 + 1.0 },
    ]);
    this.dropLoot(cx - w * 0.28, fy(0), cz);
    this.dropLoot(cx + w * 0.3, fy(0), cz);
    this.dropLoot(cx + w * 0.28, fy(1), cz);
    // side-wall supply crates: GF north-west corner (clear of the stair flight)
    // and the upstairs east room's back corner
    this.lootCrate(cx - (w / 2 - T - 0.62), cz + (d / 2 - T - 0.88), undefined, fy(0), Math.PI / 2);
    this.lootCrate(cx + w * 0.36, cz - faceSign * (d / 2 - T - 0.62), undefined, fy(1), faceSign > 0 ? 0 : Math.PI);
    this.footprints.push({ x: cx, z: cz, w, d, color: tint, house: true });
  }

  private buildDowntown(p: { x: number; z: number }) {
    const base = this.getHeight(p.x, p.z);
    // street along X with sidewalks, lights, wrecks, bus stop, checkpoint
    this.slab(p.x + 1, p.z + 2, base + 0.08, 72, 7, "asphalt", 0x6b6b6d);
    this.slab(p.x + 1, p.z - 3.4, base + 0.1, 72, 3.4, "concrete", 0xa39c8e);
    this.slab(p.x + 1, p.z + 7.4, base + 0.1, 72, 3.4, "concrete", 0xa39c8e);
    this.apartBlock(p.x - 16, p.z - 11, 20, 12, 4, "brick", 0xb59c84, "N", { side: "E", floor: 2 });
    this.apartBlock(p.x + 9.5, p.z - 11, 19, 12, 4, "plaster", 0xd8cdb4, "N", { side: "W", floor: 2 });
    this.apartBlock(p.x + 2, p.z + 13, 22, 12, 3, "brick", 0x9c8874, "S");
    // skybridge between A and B at floor 2 (both buildings door onto it)
    const bridgeY = base + 0.15 + 2 * 3.4;
    const bx0 = p.x - 6;
    const bx1 = p.x + 0.0;
    this.block("concrete", (bx0 + bx1) / 2, bridgeY - 0.1, p.z - 11, bx1 - bx0, 0.2, 2.2, 0xa8a294);
    this.railing((bx0 + bx1) / 2, p.z - 11 - 1.05, bridgeY, "x", bx1 - bx0, "metal", 0x8a959e);
    this.railing((bx0 + bx1) / 2, p.z - 11 + 1.05, bridgeY, "x", bx1 - bx0, "metal", 0x8a959e);
    this.dropLoot((bx0 + bx1) / 2, bridgeY, p.z - 11);
    // streetlights + wrecks + bus stop + dumpsters
    for (const lx of [-30, -16, -2, 12, 26]) {
      this.block("steel", p.x + lx, base + 2.6, p.z + 5.6, 0.16, 5.2, 0.16, 0x707b84);
      this.block("metal", p.x + lx, base + 5.3, p.z + 4.9, 0.5, 0.18, 1.6, 0xffe9b0, false);
    }
    const wreck = (x: number, z: number, turned: boolean, col: number) => {
      const y = this.getHeight(x, z);
      const w = turned ? 1.8 : 4.2;
      const d = turned ? 4.2 : 1.8;
      this.block("metal", x, y + 0.65, z, w, 0.85, d, col);
      this.block("metal", x - (turned ? 0 : 0.3), y + 1.3, z + (turned ? -0.3 : 0), turned ? 1.6 : 2.1, 0.6, turned ? 2.1 : 1.6, 0x394048);
      for (const sx of [-1, 1]) for (const sz of [-1, 1])
        this.block("metal", x + sx * (turned ? 0.8 : 1.5), y + 0.35, z + sz * (turned ? 1.5 : 0.8), 0.55, 0.7, 0.55, 0x22242a, false);
    };
    wreck(p.x - 20, p.z + 3, false, 0x7a3a30);
    wreck(p.x + 6, p.z + 1, true, 0x44606e);
    wreck(p.x + 29, p.z + 4.5, false, 0x8c7a3a); // shifted east: fountain plaza takes the mid-street
    this.sandbags(p.x + 32, p.z + 2, false, 5);
    this.sandbags(p.x - 31, p.z + 2, false, 4);
    for (const bx of [-24, 18]) this.block("concrete", p.x + bx, base + 0.5, p.z + 4.5, 2.2, 1.0, 0.6, 0xa8a294);
    // bus stop on the south sidewalk
    const ux = p.x - 8;
    for (const sx of [-1.8, 1.8]) this.block("steel", ux + sx, base + 1.3, p.z + 7.6, 0.14, 2.6, 0.14, 0x8a959e);
    this.block("steel", ux, base + 2.7, p.z + 7.6, 4.4, 0.15, 1.6, 0x707b84);
    this.block("wood", ux, base + 0.55, p.z + 7.9, 3.4, 0.12, 0.5, 0xa87f52);
    // dumpsters behind the north blocks
    for (const [dx, dz] of [[-20, -19], [4, -19], [12, 20]] as const) {
      this.block("metal", p.x + dx, base + 0.7, p.z + dz, 2.2, 1.4, 1.2, 0x3e5a44);
      this.block("metal", p.x + dx, base + 1.45, p.z + dz, 2.3, 0.1, 1.3, 0x33493a, false);
    }
    // infill: three compact two-storey houses + alley cover so the street fights at room scale
    this.twoStoryHouse(p.x - 34, p.z - 11, 14, 10, "N", "brick", 0xab9478);
    this.twoStoryHouse(p.x + 26.5, p.z - 11, 13, 10, "N", "plaster", 0xcfc3a8);
    this.twoStoryHouse(p.x + 22, p.z + 14, 14, 10, "S", "brick", 0x9c8874);
    this.lootCrate(p.x - 29.5, p.z - 8.5, false, this.getHeight(p.x - 34, p.z - 11) + 0.15); // east room floor, clear of table + partition door
    this.lootCrate(p.x + 26, p.z - 13, true, this.getHeight(p.x + 26.5, p.z - 11) + 0.15);
    this.block("metal", p.x - 3, base + 0.7, p.z - 2.5, 2.2, 1.4, 1.2, 0x3e5a44);
    this.sandbags(p.x - 12, p.z - 2, true, 3.8);
    this.sandbags(p.x + 14, p.z - 2, true, 3.6);
    for (const bx of [-28, 14, 34]) this.block("concrete", p.x + bx, base + 0.5, p.z + 4.5, 2.2, 1.0, 0.6, 0xa8a294);
    this.crateStack(p.x - 5, p.z - 20);
    this.crateStack(p.x + 30, p.z - 19);
    this.crate(p.x - 4, p.z - 4);
    this.crate(p.x + 16, p.z + 9.5); // clear of the fountain basin (scenic pass)
    this.buildDowntownScenic(p, base);
  }

  /**
   * Downtown scenic dressing: multi-tier stone fountain (crouch-cover
   * basin, animated jets), covered pedestrian overpass across the avenue,
   * chain-link rear-yard fence, and rooftop HVAC cages on the towers.
   */
  private buildDowntownScenic(p: { x: number; z: number }, base: number) {
    const plazaTop = base + 0.18;

    /* ---- stone fountain (mid-street plaza roundabout) ---- */
    const FX = p.x + 17;
    const FZ = p.z + 2;
    this.fountainPos.set(FX, plazaTop + 1.8, FZ);
    this.slab(FX, FZ, plazaTop, 16, 15, "concrete", 0xb5ae9c);
    const basin = new THREE.CylinderGeometry(4.6, 4.9, 0.82, 20);
    basin.translate(FX, plazaTop + 0.41, FZ);
    this.add("concrete", paint(basin, 0xa8a294));
    const rim = new THREE.TorusGeometry(4.55, 0.2, 8, 24);
    rim.rotateX(Math.PI / 2);
    rim.translate(FX, plazaTop + 0.86, FZ);
    this.add("concrete", paint(rim, 0x8f8a7e));
    this.colliders.push({ t: "cyl", x: FX, z: FZ, r: 4.82, minY: plazaTop - 0.3, maxY: plazaTop + 0.94 });
    // rim support colliders (supportHeight counts box tops only): the basin
    // edge is genuinely standable crouch cover, sealed by the cyl above
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const bx = FX + Math.cos(a) * 4.42;
      const bz = FZ + Math.sin(a) * 4.42;
      const tangentX = Math.abs(Math.cos(a)) < 0.4;
      const hw = tangentX ? 0.26 : 0.98;
      const hd = tangentX ? 0.98 : 0.26;
      this.colliders.push({
        t: "box", minX: bx - hw, maxX: bx + hw, minY: plazaTop - 0.2, maxY: plazaTop + 0.94,
        minZ: bz - hd, maxZ: bz + hd,
      });
    }
    const ftex = Tex.foamTexture();
    ftex.repeat.set(2, 2);
    this.fountainTex = ftex;
    // basin floor support: jump in over the rim and you land standing in
    // the water (top just under the disc), instead of falling through the
    // basin to the plaza slab and getting ejected by the wall cylinder
    this.colliders.push({
      t: "box", minX: FX - 3.1, maxX: FX + 3.1, minY: plazaTop - 0.2, maxY: plazaTop + 0.78,
      minZ: FZ - 3.1, maxZ: FZ + 3.1,
    });
    const fwater = new THREE.Mesh(
      new THREE.CircleGeometry(4.42, 24),
      new THREE.MeshBasicMaterial({ map: ftex, color: 0x86d2e6, transparent: true, opacity: 0.92, depthWrite: false }),
    );
    fwater.rotation.x = -Math.PI / 2;
    fwater.position.set(FX, plazaTop + 0.8, FZ);
    fwater.renderOrder = 4;
    this.group.add(fwater);
    // tiered pedestal + abstract crown
    const ped = new THREE.CylinderGeometry(1.05, 1.35, 1.7, 14);
    ped.translate(FX, plazaTop + 1.55, FZ);
    this.add("concrete", paint(ped, 0x9a958a));
    const tier = new THREE.CylinderGeometry(2.05, 1.7, 0.3, 18);
    tier.translate(FX, plazaTop + 2.5, FZ);
    this.add("concrete", paint(tier, 0xa8a294));
    const tierRim = new THREE.TorusGeometry(1.98, 0.13, 8, 22);
    tierRim.rotateX(Math.PI / 2);
    tierRim.translate(FX, plazaTop + 2.64, FZ);
    this.add("concrete", paint(tierRim, 0x8f8a7e));
    const col = new THREE.CylinderGeometry(0.4, 0.58, 0.95, 10);
    col.translate(FX, plazaTop + 3.1, FZ);
    this.add("steel", paint(col, 0x707b84));
    const crown = new THREE.SphereGeometry(0.52, 12, 10);
    crown.translate(FX, plazaTop + 3.85, FZ);
    this.add("concrete", paint(crown, 0xb0a890));
    const spike = new THREE.ConeGeometry(0.2, 0.8, 8);
    spike.translate(FX, plazaTop + 4.5, FZ);
    this.add("steel", paint(spike, 0x707b84));
    this.colliders.push({ t: "cyl", x: FX, z: FZ, r: 1.4, minY: plazaTop, maxY: plazaTop + 2.65 });
    this.footprints.push({ x: FX, z: FZ, w: 11, d: 11, color: 0x9a958a, house: false });
    // benches + lamps around the plaza
    for (const [bx, bz] of [[FX - 6.6, FZ], [FX + 6.6, FZ], [FX, FZ - 6.2], [FX, FZ + 6.2]] as const) {
      this.block("wood", bx, plazaTop + 0.48, bz, 1.9, 0.12, 0.5, 0xa87f52);
      this.block("metal", bx - 0.7, plazaTop + 0.22, bz, 0.12, 0.45, 0.44, 0x4a5258);
      this.block("metal", bx + 0.7, plazaTop + 0.22, bz, 0.12, 0.45, 0.44, 0x4a5258);
    }
    for (const [lx, lz] of [[FX - 6.2, FZ - 5.6], [FX + 6.2, FZ + 5.6]] as const) {
      this.block("steel", lx, plazaTop + 2.2, lz, 0.14, 4.4, 0.14, 0x707b84);
      this.block("metal", lx, plazaTop + 4.5, lz, 0.5, 0.16, 0.5, 0xffe9b0, false);
    }
    this.dropLoot(FX - 6.6, plazaTop + 0.54, FZ + 0.8);
    // animated jets: crown arcs, tier-rim curtains, basin bubblers
    {
      const org: number[] = [];
      const vel: number[] = [];
      const seed = new Float32Array(260);
      const life = new Float32Array(260);
      let n = 0;
      const rng = mulberry32(777);
      const push = (ox: number, oy: number, oz: number, vx: number, vy: number, vz: number) => {
        if (n >= 260) return;
        org.push(ox, oy, oz);
        vel.push(vx, vy, vz);
        seed[n] = rng();
        life[n] = 0.5 + rng() * 0.3;
        n++;
      };
      for (let i = 0; i < 80; i++) {
        const a = rng() * Math.PI * 2;
        const r = 0.5 + rng() * 0.9;
        push(FX, plazaTop + 4.05, FZ, Math.cos(a) * r, 2.4 + rng() * 1.1, Math.sin(a) * r);
      }
      for (let j = 0; j < 10; j++) {
        const a = (j / 10) * Math.PI * 2;
        const ex = FX + Math.cos(a) * 1.85;
        const ez = FZ + Math.sin(a) * 1.85;
        for (let i = 0; i < 12; i++) {
          push(ex, plazaTop + 2.72, ez, -Math.cos(a) * (0.55 + rng() * 0.3), 1.7 + rng() * 0.5, -Math.sin(a) * (0.55 + rng() * 0.3));
        }
      }
      for (let j = 0; j < 6; j++) {
        const a = (j / 6) * Math.PI * 2 + 0.4;
        const ex = FX + Math.cos(a) * 3.4;
        const ez = FZ + Math.sin(a) * 3.4;
        for (let i = 0; i < 10; i++) {
          push(ex, plazaTop + 0.88, ez, (rng() - 0.5) * 0.4, 0.9 + rng() * 0.5, (rng() - 0.5) * 0.4);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(org.slice(), 3));
      const pts = new THREE.Points(geo, new THREE.PointsMaterial({
        size: 0.13, map: Tex.softDotTexture(), transparent: true, opacity: 0.85,
        color: 0xd8f2ff, depthWrite: false, sizeAttenuation: true,
      }));
      pts.frustumCulled = false;
      pts.renderOrder = 6;
      this.group.add(pts);
      this.fountainJets = { pts, vel: new Float32Array(vel), org: new Float32Array(org), seed, life, count: n };
    }
    const mistTex = Tex.softDotTexture();
    const mrng = mulberry32(5150);
    for (let i = 0; i < 5; i++) {
      const mat = new THREE.SpriteMaterial({ map: mistTex, transparent: true, opacity: 0.15, depthWrite: false, color: 0xeaf6fa });
      const s = new THREE.Sprite(mat);
      const a = mrng() * Math.PI * 2;
      const x = FX + Math.cos(a) * (1.5 + mrng() * 2.4);
      const z = FZ + Math.sin(a) * (1.5 + mrng() * 2.4);
      s.position.set(x, plazaTop + 1.0, z);
      s.scale.setScalar(2);
      this.group.add(s);
      this.fountainMist.push({ s, x, y: plazaTop + 0.95, z, p: mrng() });
    }

    /* ---- covered pedestrian overpass across the avenue (turn flights) ---- */
    {
      const OX = p.x - 24;
      const deckY = base + 4.7;
      const zN = p.z - 5.2;
      const zS = p.z + 9.2;
      const midZ = (zN + zS) / 2;
      const deckLen = zS - zN;
      this.block("concrete", OX, deckY - 0.13, midZ, 2.6, 0.26, deckLen, 0xa8a294);
      this.railing(OX - 1.22, midZ, deckY, "z", deckLen, "concrete", 0x9a958a, 1.0);
      this.railing(OX + 1.22, midZ, deckY, "z", deckLen, "concrete", 0x9a958a, 1.0);
      for (const pz of [zN + 1.2, midZ, zS - 1.2]) {
        for (const px of [-1.15, 1.15]) this.block("steel", OX + px, deckY + 1.25, pz, 0.14, 2.5, 0.14, 0x707b84, false);
      }
      this.block("steel", OX, deckY + 2.58, midZ, 3.3, 0.14, deckLen + 0.6, 0x5c666e);
      const rise = deckY - (base + 0.12);
      const run = rise * 1.45;
      // north landing + flight back west along the sidewalk (kept clear
      // of the tower-A facade plane so nothing embeds in the wall)
      this.block("concrete", OX - 1.6, deckY - 0.13, p.z - 4.0, 5.8, 0.26, 2.2, 0xa8a294);
      this.buildStairs(OX - 4.4 - run, p.z - 4.0, 2.2, "x", 1, base + 0.12, deckY, "concrete", 0xa8a294);
      // south landing + flight back west along the south sidewalk
      this.block("concrete", OX - 1.6, deckY - 0.13, p.z + 8.45, 5.8, 0.26, 2.2, 0xa8a294);
      this.buildStairs(OX - 4.4 - run, p.z + 8.45, 2.2, "x", 1, base + 0.12, deckY, "concrete", 0xa8a294);
      this.dropLoot(OX, deckY, midZ);
    }

    /* ---- chain-link rear service yard (north blocks) ---- */
    const fy0 = p.z - 20.5;
    this.chainlinkRun(p.x - 32, fy0, p.x - 21.3, fy0, 2.4);
    this.chainlinkRun(p.x - 18.7, fy0, p.x + 2, fy0, 2.4);
    this.chainlinkRun(p.x + 2, fy0, p.x + 8, fy0, 2.4, true); // torn, jumpable
    this.chainlinkRun(p.x - 32, fy0, p.x - 32, p.z - 17.8, 2.4);

    /* ---- rooftop HVAC cages (bullets pass, bodies don't) ---- */
    const roofA = base + 0.15 + 4 * 3.4 + 0.25;
    const cageA = (cx: number, cz: number, w: number, d: number, gateSide: "E" | "W") => {
      const x0 = cx - w / 2;
      const x1 = cx + w / 2;
      const z0 = cz - d / 2;
      const z1 = cz + d / 2;
      this.chainlinkRun(x0, z0, x1, z0, 1.7, false, roofA);
      this.chainlinkRun(x0, z1, x1, z1, 1.7, true, roofA);
      this.chainlinkRun(x0, z0, x0, z1, 1.7, false, roofA);
      if (gateSide === "W") this.chainlinkRun(x1, z0, x1, z1, 1.7, false, roofA);
    };
    // tower A roof: twin HVAC units inside the cage — placed SE of the
    // stairwell roof-exit hole (west end) so climbing out of the stairs
    // never traps the player against the fence (screenshot bug)
    this.block("metal", p.x - 20.5, roofA + 0.55, p.z - 8.4, 2.4, 1.1, 1.7, 0x6d767e);
    this.block("metal", p.x - 20.5, roofA + 1.25, p.z - 8.4, 1.2, 0.3, 1.2, 0x59616a, false);
    cageA(p.x - 20.5, p.z - 8.4, 5.2, 4.2, "E");
    this.dropLoot(p.x - 20.5, roofA, p.z - 5.6);
    // tower B east roof: vent cabinet cage
    this.block("metal", p.x + 16.5, roofA + 0.5, p.z - 11, 1.8, 1.0, 1.4, 0x6d767e);
    cageA(p.x + 16.5, p.z - 11, 4.0, 3.4, "W");
  }

  private buildRuins(p: { x: number; z: number }) {
    const base = this.getHeight(p.x, p.z);
    // jagged broken wall: sub-runs of differing heights [from, to, height] in wall fractions
    const jag = (cx0: number, cz0: number, along: "x" | "z", total: number, segs: [number, number, number][], yB: number, mat: string, color: number) => {
      for (const [a, b, h] of segs) {
        const mid = ((a + b) / 2) * total;
        const len = (b - a) * total;
        if (along === "x") this.wallRun(cx0 + mid, cz0, yB, yB + h, "x", len, 0.3, mat, color);
        else this.wallRun(cx0, cz0 + mid, yB, yB + h, "z", len, 0.3, mat, color);
      }
    };
    const rubble = (cx0: number, cz0: number, n: number, spread: number) => {
      const rng = mulberry32(Math.round(cx0 * 7 + cz0 * 13));
      for (let i = 0; i < n; i++) {
        const x = cx0 + (rng() - 0.5) * spread;
        const z = cz0 + (rng() - 0.5) * spread;
        const sz = 0.5 + rng() * 1.1;
        this.block("concrete", x, base + sz / 2 + rng() * 0.25, z, sz, sz * (0.6 + rng() * 0.6), sz * (0.7 + rng() * 0.6), 0x9a958a, false);
      }
    };

    // Shell A — roofless, walls broken to varied heights, breach in the south wall
    const ax = p.x - 12;
    const az = p.z - 4;
    const aFloor = base + 0.15;
    this.slab(ax, az, aFloor, 14, 10, "concrete", 0x8f8a7e);
    jag(ax, az + 5 - 0.15, "x", 14, [[-0.5, -0.16, 2.0], [-0.16, 0.2, 3.3], [0.2, 0.5, 1.45]], aFloor, "brick", 0xa8553d);
    this.wallRun(ax, az - 5 + 0.15, aFloor, aFloor + 2.1, "x", 14, 0.3, "brick", 0xa8553d, [{ at: -2, w: 1.9, y0: aFloor, y1: aFloor + 2.1 }]);
    jag(ax - 7 + 0.15, az, "z", 10, [[-0.5, 0.1, 1.15], [0.1, 0.5, 2.2]], aFloor, "brick", 0x9e5040);
    jag(ax + 7 - 0.15, az, "z", 10, [[-0.5, 0.05, 2.4], [0.05, 0.5, 1.15]], aFloor, "brick", 0xa8553d);
    rubble(ax, az, 5, 9);
    this.crate(ax + 4, az + 2);
    this.dropLoot(ax, aFloor, az); // shell A — standard

    // Shell B — north/east walls stand two floors; floor slab half-blown; collapsed ramp to the ledge
    const bx2 = p.x + 8;
    const bz2 = p.z - 10;
    const bFloor = base + 0.15;
    this.slab(bx2, bz2, bFloor, 16, 12, "concrete", 0x8f8a7e);
    this.wallRun(bx2, bz2 + 6 - 0.15, bFloor, bFloor + 6.8, "x", 16, 0.3, "brick", 0xb05a3e, [winOp(-4.5, bFloor), winOp(0.5, bFloor), winOp(4.5, bFloor), winOp(-4.5, bFloor + 3.4), winOp(0.5, bFloor + 3.4), winOp(4.5, bFloor + 3.4)]);
    jag(bx2 + 8 - 0.15, bz2, "z", 12, [[-0.5, 0.15, 6.8], [0.15, 0.5, 2.0]], bFloor, "brick", 0xa8553d);
    jag(bx2, bz2 - 6 + 0.15, "x", 16, [[-0.5, -0.1, 1.15], [-0.1, 0.3, 1.9], [0.3, 0.5, 1.15]], bFloor, "brick", 0x9e5040);
    jag(bx2 - 8 + 0.15, bz2, "z", 12, [[-0.5, 0.2, 1.7], [0.2, 0.5, 1.15]], bFloor, "brick", 0xa8553d);
    // surviving half of the floor-2 slab along the north wall
    this.slab(bx2, bz2 + 3.4, bFloor + 3.4, 15.4, 5.2, "concrete", 0x97917f);
    this.block("concrete", bx2 - 8 + 0.4, bFloor + 3.4 - 1.7, bz2 + 1.2, 0.5, 3.4, 0.5, 0x8f8a7e); // snapped support stub
    // collapsed access ramp climbing from the breach to the ledge
    this.buildStairs(bx2 + 2, bz2 - 3.4, 2.0, "z", 1, bFloor, bFloor + 3.4, "concrete", 0x9a958a);
    rubble(bx2 - 3, bz2 - 1, 6, 8);
    this.block("concrete", bx2 - 5, bFloor + 0.45, bz2 + 4.6, 2.6, 0.9, 1.8, 0x97917f); // fallen slab chunk
    this.dropLoot(bx2 - 4, bFloor + 3.4, bz2 + 4); // ledge — standard
    this.dropLoot(bx2 + 5, bFloor, bz2 - 3); // ground floor — standard

    // freestanding jagged panels with blown-out windows
    for (const [dx, dz, along] of [[-4, 10, "x"], [19, -4, "z"], [-16, 8, "z"]] as const) {
      const wx = p.x + dx;
      const wz = p.z + dz;
      const gy = this.getHeight(wx, wz);
      if (along === "x") this.wallRun(wx, wz, gy, gy + 2.9, "x", 5, 0.3, "brick", 0xa8553d, [winOp(-1.2, gy)]);
      else this.wallRun(wx, wz, gy, gy + 2.9, "z", 5, 0.3, "brick", 0xa8553d, [winOp(0.8, gy)]);
    }
    // the intact 3-floor ruin — a scorched apartment tower locals use as a sniper nest
    this.apartBlock(p.x + 14, p.z + 16, 18, 11, 3, "brick", 0x96755a, "N");
    this.sandbags(p.x - 2, p.z + 12, true, 4.2);
    rubble(p.x - 10, p.z + 16, 5, 10);
    // extra crouch walls, a standing shed shell and crate stack between the ruins
    this.coverWall(p.x - 7, p.z - 18, "x", 8, 1.15, "brick", 0xa8553d);
    this.coverWall(p.x + 23, p.z + 6, "z", 7, 1.25, "brick", 0x9e5040);
    this.coverWall(p.x + 1, p.z + 28, "x", 9, 1.0, "concrete", 0xa8a294);
    this.shed(p.x - 15, p.z - 26, 7, 5, "E", "wood", 0x9a7a52, 0x6e3a2a);
    this.crateStack(p.x - 18, p.z + 18);
    this.lootCrate(p.x + 13, p.z - 6, false, base + 0.15);
    this.lootCrate(p.x + 9, p.z + 12, true, this.getHeight(p.x + 14, p.z + 16) + 0.15);
    // two larger enterable buildings to rival Downtown's mass
    this.twoStoryHouse(p.x - 31, p.z + 2, 14, 10, "S", "brick", 0xa8553d);
    this.shed(p.x + 27, p.z - 14, 11, 8, "W", "brick", 0xb05a3e, 0x6e6a62);
  }

  private buildFarm(p: { x: number; z: number }) {
    this.house(p.x - 6, p.z, 9, 7, "E", 0xb9553d, 0x494540, "wood");
    this.house(p.x + 11, p.z + 7, 6, 6, "S", 0xe2dac8, 0x74482f);
    // barn with loft
    const bx = p.x + 9;
    const bz = p.z - 9;
    const bb = this.getHeight(bx, bz);
    const floor = bb + 0.15;
    this.slab(bx, bz, floor, 12.4, 8.4, "concrete", 0x8f8a7e);
    this.outerWalls(bx, bz, floor, bb + 4.2, 12, 8, 0.25, "wood", 0x9a7a52, {
      S: [{ at: 0, w: 3.6, y0: floor, y1: floor + 3.6 }, { at: -4.2, w: 1.1, y0: floor + 2.6, y1: floor + 3.5 }],
      N: [{ at: 3.5, w: 1.1, y0: floor + 2.6, y1: floor + 3.5 }],
    });
    const rise = 1.9;
    const span = 4 + 0.5;
    const ang = Math.atan2(rise, span);
    const slope = Math.hypot(span, rise) + 0.1;
    for (const dir of [-1, 1]) {
      const g = this.boxGeo(12.8, 0.14, slope, 2.2);
      g.rotateX(dir * ang);
      g.translate(bx, bb + 4.2 + rise / 2, bz + (dir * span) / 2);
      this.add("roof", paint(g, 0x6e3a2a));
    }
    this.block("roof", bx, bb + 4.2 + rise + 0.06, bz, 12.8, 0.16, 0.3, 0x6e3a2a, false);
    // loft over the west half, reached by a stair flight along the north wall
    this.slab(bx - 3.4, bz, bb + 2.7, 5.2, 7.4, "wood", 0xa8895e);
    this.buildStairs(bx + 3.6, bz + 2.9, 1.4, "x", -1, floor, bb + 2.7, "wood", 0xa8895e);
    this.railing(bx - 0.9, bz, bb + 2.7, "z", 7.4, "wood", 0xa8895e, 0.95);
    this.hayBale(bx + 2.5, bz - 1.5);
    this.hayBale(bx + 1.2, bz + 1.8, true);
    this.hayBale(bx - 4.2, bz - 2, false, 2.7);
    this.crate(bx - 2, bz + 3);
    this.dropLoot(bx - 4, bb + 2.7, bz); // barn loft — standard
    // silo
    const sx = p.x - 14;
    const sz = p.z - 9;
    const sy = this.getHeight(sx, sz);
    const silo = new THREE.CylinderGeometry(1.7, 1.7, 8.2, 14);
    silo.translate(sx, sy + 4.1, sz);
    this.add("steel", paint(silo, 0xaab0b4));
    this.colliders.push({ t: "cyl", x: sx, z: sz, r: 1.7, minY: sy, maxY: sy + 8.2 });
    const cap = new THREE.ConeGeometry(1.95, 1.2, 14);
    cap.translate(sx, sy + 8.8, sz);
    this.add("steel", paint(cap, 0x7d8894));
    this.fence(p.x - 18, p.z + 12, p.x - 2, p.z + 12);
    this.fence(p.x + 4, p.z + 12, p.x + 17, p.z + 12);
    this.hayBale(p.x - 3, p.z - 13);
    this.hayBale(p.x + 16, p.z + 3, true);
    // chicken coop, field crouch walls, extended fences and more bales
    this.shed(p.x + 20, p.z - 2, 5, 4, "W", "wood", 0x9a7a52, 0x6e3a2a);
    this.coverWall(p.x - 12, p.z + 7, "z", 8, 1.1, "wood", 0xa88a64);
    this.coverWall(p.x + 22, p.z + 4, "x", 8, 1.2, "concrete", 0xa8a294);
    this.fence(p.x - 20, p.z + 4, p.x - 20, p.z + 12);
    this.fence(p.x + 17, p.z + 12, p.x + 23, p.z + 12);
    this.hayBale(p.x + 2, p.z + 8);
    this.hayBale(p.x + 18, p.z - 6, true);
    this.lootCrate(bx - 5, bz - 2, undefined, bb + 0.15, Math.PI / 2);
    this.lootCrate(p.x - 4.5, p.z - 2, true, this.getHeight(p.x - 6, p.z) + 0.15);
    // a north-west two-storey farmhouse and a larger south barn-house
    this.twoStoryHouse(p.x - 14, p.z + 20, 12, 9, "S", "wood", 0xa8553d);
    this.house(p.x + 5, p.z - 19, 11, 8, "S", 0xe2dac8, 0x74482f, "wood");
  }

  private buildVillas(p: { x: number; z: number }) {
    this.house(p.x - 9, p.z - 3, 7.5, 6, "W", 0xe3c382, 0x8c3526);
    this.house(p.x + 10, p.z - 6, 6.5, 6, "E", 0xd8a989, 0x55606e, "brick");
    this.house(p.x + 2, p.z + 12, 6, 5.5, "N", 0xdccdb2, 0x4a6a5a);
    const gy = this.getHeight(p.x, p.z);
    // garden walls + pool + patio
    this.wallRun(p.x - 9, p.z + 3.5, gy, gy + 1.15, "x", 12, 0.25, "concrete", 0xb0a890);
    this.wallRun(p.x + 12.5, p.z - 1, gy, gy + 1.15, "z", 9, 0.25, "concrete", 0xb0a890);
    this.block("concrete", p.x + 1, gy + 0.12, p.z + 5, 8, 0.24, 5, 0xbfb49c);
    this.block("concrete", p.x - 10, gy + 0.3, p.z + 9, 7.5, 0.6, 4, 0xcac0aa);
    this.block("concrete", p.x - 10, gy + 0.55, p.z + 9, 6.4, 0.12, 3.1, 0x3f8aa8);
    this.watchtower(p.x + 17, p.z + 10);
    this.crate(p.x - 3, p.z - 9);
    this.sandbags(p.x + 6, p.z + 3, true, 3.2);
    // garden shed, patio canopy, garden crouch walls and a crate stack
    this.shed(p.x - 18, p.z - 10, 5, 4, "E", "wood", 0xa88a64, 0x6e3a2a);
    this.canopy(p.x + 1, p.z + 5, 7, 4, 2.6);
    this.coverWall(p.x - 4, p.z + 17, "z", 8, 1.15, "concrete", 0xb0a890);
    this.coverWall(p.x + 8, p.z + 19, "x", 8, 1.0, "concrete", 0xb0a890);
    this.crateStack(p.x + 14, p.z - 12);
    this.lootCrate(p.x + 10.7, p.z - 4, false, this.getHeight(p.x + 10, p.z - 6) + 0.15);
    this.lootCrate(p.x + 6, p.z + 6, true);
    // two larger enterable villas on the quiet north/east edges
    this.twoStoryHouse(p.x + 10, p.z - 19, 12, 9, "N", "plaster", 0xdccdb2);
    this.house(p.x + 21, p.z - 8, 10, 8, "W", 0xe3c382, 0x8c3526, "brick");
  }

  private buildCrossroads(p: { x: number; z: number }) {
    this.house(p.x - 7, p.z - 6, 5.5, 5, "E", 0xcabfa2, 0x6e5a44, "wood");
    this.watchtower(p.x + 10, p.z - 7);
    this.sandbags(p.x - 5, p.z + 8, true, 3.6);
    this.sandbags(p.x + 8, p.z + 9, false, 3.2);
    this.container(p.x - 13.5, p.z - 4, true, 0x2f6a8a);
    this.crate(p.x + 3, p.z + 4);
    // checkpoint barriers with a gap in the middle
    const gy = this.getHeight(p.x, p.z);
    for (const bx of [-6.5, -4.2, 4.2, 6.5]) this.block("concrete", p.x + bx, gy + 0.5, p.z + 11, 2.0, 1.0, 0.6, 0xa8a294);
    // ruined checkpoint booth, parked hulks, corner sandbags and jersey barriers
    this.shed(p.x + 13, p.z + 4, 3.2, 3.2, "W", "concrete", 0xb8b0a0, 0x707578);
    this.block("concrete", p.x + 15.2, gy + 0.55, p.z + 4, 0.5, 1.1, 2.2, 0x9a958a);
    this.wreckProp(p.x + 14, p.z + 9, false, 0x7a4a34);
    this.wreckProp(p.x - 13, p.z + 6, true, 0x44606e);
    this.wreckProp(p.x - 4, p.z - 21, false, 0x8c7a3a);
    this.sandbags(p.x - 9, p.z + 5, true, 3.4);
    this.sandbags(p.x + 12, p.z - 14, false, 3.2);
    for (const [bx, bz] of [[5, 6], [-5, -5], [14, -4], [-14, 4]] as const)
      this.block("concrete", p.x + bx, gy + 0.5, p.z + bz, 2.2, 1.0, 0.6, 0xa8a294);
    this.lootCrate(p.x + 13.4, p.z + 3.6, true, this.getHeight(p.x + 13, p.z + 4) + 0.15);
    this.lootCrate(p.x - 12, p.z + 2);
    // fuel barrels
    for (const [dx, dz] of [[6, 1], [6.9, 0.4], [6.4, 2.0]] as const) {
      const barrel = new THREE.CylinderGeometry(0.32, 0.32, 0.95, 10);
      barrel.translate(p.x + dx, gy + 0.48, p.z + dz);
      this.add("rust", paint(barrel, 0x8a4a30));
      this.colliders.push({ t: "cyl", x: p.x + dx, z: p.z + dz, r: 0.34, minY: gy, maxY: gy + 0.95 });
    }
  }

  private buildRidge(p: { x: number; z: number }) {
    const base = this.getHeight(p.x, p.z); // summit pad (~31m)
    const floor = base + 0.15;
    // comms bunker
    const bx = p.x - 8;
    const bz = p.z + 6;
    this.slab(bx, bz, floor, 10, 7, "concrete", 0x8f8a7e);
    this.outerWalls(bx, bz, floor, base + 3.4, 10, 7, 0.3, "concrete", 0xa3a08f, {
      S: [doorOp(0, floor), { at: -3.2, w: 1.2, y0: floor + 1.9, y1: floor + 2.7 }, { at: 3.2, w: 1.2, y0: floor + 1.9, y1: floor + 2.7 }],
      N: [{ at: 0, w: 1.2, y0: floor + 1.9, y1: floor + 2.7 }],
    });
    this.wallRun(bx, bz, floor, floor + 3.1, "x", 9.4, 0.15, "plaster", 0xbdb5a4, [doorOp(2.2, floor)]);
    this.slab(bx, bz, base + 3.65, 10.4, 7.4, "concrete", 0x9a958a);
    this.parapet(bx, bz, base + 3.65, 10.4, 7.4, 0.45, "concrete", 0xa8a294);
    // radio bench + gear inside
    this.block("wood", bx - 2.5, floor + 0.45, bz - 2.4, 2.4, 0.9, 0.8, 0x8a6a48);
    this.block("metal", bx - 2.5, floor + 1.15, bz - 2.5, 1.6, 0.5, 0.5, 0x4a5258);
    this.crate(bx + 3.4, bz + 2.2);
    this.dropLoot(bx - 1, floor, bz - 1.6); // bunker — high tier
    this.dropLoot(bx + 3, floor, bz + 1.8); // bunker — high tier
    this.dropLoot(bx + 2, base + 3.65, bz - 2); // bunker roof — high tier
    // antenna mast + dish on the roof
    const mast = new THREE.CylinderGeometry(0.09, 0.13, 5.6, 8);
    mast.translate(bx - 3.6, base + 3.65 + 2.8, bz + 2.2);
    this.add("metal", paint(mast, 0x777f86));
    this.colliders.push({ t: "cyl", x: bx - 3.6, z: bz + 2.2, r: 0.16, minY: base + 3.65, maxY: base + 9.2 });
    this.block("metal", bx - 3.6, base + 8.2, bz + 2.2, 2.2, 0.1, 0.1, 0x6c757d, false);
    const dish = new THREE.ConeGeometry(1.15, 0.45, 14, 1, true);
    dish.rotateX(Math.PI / 2.6);
    dish.translate(bx + 3.8, base + 4.6, bz + 2);
    this.add("metal", paint(dish, 0xb9bfc4));

    // summit lookout platform with stairs
    const tx = p.x + 15;
    const tz = p.z - 9;
    for (const sx of [-2.3, 2.3]) for (const sz of [-2.3, 2.3])
      this.block("wood", tx + sx, base + 3.5, tz + sz, 0.32, 7, 0.32, 0xb59a72);
    this.block("wood", tx, base + 6.875, tz, 6, 0.25, 6, 0xa8895e);
    this.railing(tx, tz - 2.9, base + 7, "x", 6, "wood", 0xb59a72);
    this.railing(tx, tz + 2.9, base + 7, "x", 6, "wood", 0xb59a72);
    this.railing(tx + 2.9, tz, base + 7, "z", 6, "wood", 0xb59a72);
    this.railing(tx - 2.9, tz - 1.9, base + 7, "z", 2, "wood", 0xb59a72);
    this.railing(tx - 2.9, tz + 1.9, base + 7, "z", 2, "wood", 0xb59a72);
    this.buildStairs(tx - 3 - 7 * 1.45, tz, 1.5, "x", 1, base, base + 7, "wood", 0xb59a72);
    this.sandbags(tx + 1.9, tz + 2.1, true, 2.6);
    this.dropLoot(tx + 1, base + 7, tz - 1); // lookout platform — high tier

    this.watchtower(p.x - 19, p.z - 13);
    this.sandbags(p.x - 1, p.z + 17, true, 5);
    this.sandbags(p.x + 12, p.z + 9, false, 3.6);
    this.crate(p.x + 4, p.z + 15);
    this.crate(p.x + 5.2, p.z + 15.2, 0.9);
    this.crate(bx + 6.5, bz - 2);
    // summit densification: power shed, crouch walls, crate stack and supply crates
    this.shed(p.x - 23, p.z + 10, 6, 5, "E", "concrete", 0xa3a08f, 0x707578);
    this.coverWall(p.x + 7, p.z + 12, "x", 7, 1.25, "concrete", 0xa8a294);
    this.coverWall(p.x - 13, p.z - 8, "z", 6, 1.15, "brick", 0xa8553d);
    this.crateStack(p.x + 20, p.z + 4);
    this.lootCrate(p.x - 18.5, p.z + 10);
    this.lootCrate(p.x + 8, p.z - 2, true);
  }

  private warehouse(cx: number, cz: number, W: number, D: number, tint: number) {
    const base = this.getHeight(cx, cz);
    const floor = base + 0.15;
    const top = base + 8.5;
    this.slab(cx, cz, floor, W, D, "concrete", 0x8b8d89);
    const hiWin = (at: number): WallOp => ({ at, w: 3.2, y0: base + 5.6, y1: base + 6.95 });
    const bay = (at: number): WallOp => ({ at, w: 4.4, y0: floor, y1: floor + 4.3 });
    this.outerWalls(cx, cz, floor, top, W, D, 0.3, "steel", tint, {
      S: [bay(-W * 0.27), bay(W * 0.27), hiWin(0), hiWin(-W * 0.42), hiWin(W * 0.42)],
      N: [bay(0), hiWin(-W * 0.3), hiWin(W * 0.3)],
      E: [hiWin(-D * 0.22), hiWin(D * 0.22), { at: 0, w: 1.05, y0: floor, y1: floor + 2.3, steel: true }],
      W: [hiWin(-D * 0.22), hiWin(D * 0.22)],
    });
    this.slab(cx, cz, top + 0.25, W + 0.3, D + 0.3, "steel", 0x76828c);
    this.parapet(cx, cz, top + 0.25, W + 0.3, D + 0.3, 0.5, "steel", tint);
    // foundation plinth + proud corner columns (merged trim)
    this.block("concrete", cx, base + 0.05, cz, W + 0.4, 0.55, D + 0.4, 0x6e6a62, false);
    for (const sx of [-1, 1]) for (const sz of [-1, 1])
      this.block("steel", cx + sx * W / 2, (floor + top) / 2, cz + sz * D / 2, 0.38, top - floor, 0.38, 0x5f6a72, false);
    // rolled-up bay shutters + tracks over the wide bay openings
    const shutter = (bx: number, bz: number, face: number) => {
      this.block("steel", bx, floor + 4.5, bz + face * 0.16, 4.6, 0.55, 0.2, 0x8a959e, false);
      for (const tx of [-2.28, 2.28]) this.block("steel", bx + tx, floor + 2.15, bz + face * 0.14, 0.14, 4.3, 0.3, 0x5f6a72, false);
    };
    shutter(cx - W * 0.27, cz - D / 2, -1);
    shutter(cx + W * 0.27, cz - D / 2, -1);
    shutter(cx, cz + D / 2, 1);
    // painted bay numbers on the south face
    for (const [bx, label] of [[cx - W * 0.27 + 3.6, "B1"], [cx + W * 0.27 - 3.6, "B2"]] as const) {
      const plate = this.stencilPlate(0.9, 0.5, label);
      plate.position.set(bx, floor + 2.3, cz - D / 2 - 0.17);
      plate.rotation.y = Math.PI;
      this.group.add(plate);
    }
    // raised monitor roof: clerestory-glazed central section with a walkable cap
    const monW = W - 6;
    const monD = 5;
    const monTop = top + 0.25 + 1.5;
    const monWin = (at: number): WallOp => ({ at, w: 3.0, y0: top + 0.25 + 0.55, y1: monTop });
    for (const sgn of [-1, 1])
      this.wallRun(cx, cz + sgn * (monD / 2 - 0.09), top + 0.25, monTop, "x", monW, 0.18, "steel", tint, [monWin(-monW * 0.28), monWin(monW * 0.28)]);
    this.wallRun(cx - monW / 2 + 0.09, cz, top + 0.25, monTop, "z", monD - 0.36, 0.18, "steel", tint);
    this.wallRun(cx + monW / 2 - 0.09, cz, top + 0.25, monTop, "z", monD - 0.36, 0.18, "steel", tint);
    this.slab(cx, cz, monTop + 0.18, monW + 0.5, monD + 0.5, "steel", 0x6d7880);
    this.ladder(cx - W * 0.18, cz - D / 2, this.getHeight(cx - W * 0.18, cz - D / 2 - 0.6) - 0.1, top + 0.25, 0, -1); // before roofProps
    this.roofProps(cx, cz, top + 0.25, W + 0.3, D + 0.3, tint, [
      { x0: cx - monW / 2 - 1.2, x1: cx + monW / 2 + 1.2, z0: cz - monD / 2 - 1.2, z1: cz + monD / 2 + 1.2 },
      { x0: cx - monW / 2 - 2.7, x1: cx - monW / 2 - 0.5, z0: cz + 0.1, z1: cz + 2.3 },
    ]);

    // mezzanine along the north wall at +3.8m, stairs at both ends, railed front
    const mezY = base + 3.8;
    const mezzDepth = 5;
    const mezzZ = cz + D / 2 - 0.3 - mezzDepth / 2;
    this.slab(cx, mezzZ, mezY, W - 0.6, mezzDepth, "metal", 0x7d8894);
    for (const px of [-W / 2 + 1.2, 0, W / 2 - 1.2])
      this.block("steel", cx + px, floor + (mezY - floor) / 2 - 0.1, mezzZ - mezzDepth / 2 + 0.3, 0.28, mezY - floor - 0.2, 0.28, 0x5f6a72);
    const stairZ = mezzZ - mezzDepth / 2 - 0.95;
    this.buildStairs(cx - W / 2 + 2.2, stairZ, 1.8, "x", 1, floor, mezY, "metal", 0x8a959e);
    this.buildStairs(cx + W / 2 - 2.2, stairZ, 1.8, "x", -1, floor, mezY, "metal", 0x8a959e);
    const frontZ = mezzZ - mezzDepth / 2 + 0.06;
    this.railing(cx, frontZ, mezY, "x", W - 0.6 - 12.4, "steel", 0x9aa4ac);
    this.railing(cx - W / 2 + 1.15, frontZ, mezY, "x", 1.7, "steel", 0x9aa4ac);
    this.railing(cx + W / 2 - 1.15, frontZ, mezY, "x", 1.7, "steel", 0x9aa4ac);
    // shelving rows + forklift + crates
    for (const sx of [-W * 0.32, -W * 0.1, W * 0.12, W * 0.34]) {
      this.block("metal", cx + sx, floor + 1.1, cz - D / 2 + 1.1, 3.4, 2.2, 1.1, 0x6f7b85);
      this.block("wood", cx + sx, floor + 2.45, cz - D / 2 + 1.1, 1.1, 0.5, 0.9, 0xd8c49a);
    }
    for (const sx of [-W * 0.2, W * 0.05])
      this.block("metal", cx + sx, floor + 0.8, cz + 1.5, 4, 1.6, 1.1, 0x77828b);
    const fx = cx + W * 0.18;
    const fz = cz - D * 0.18;
    this.block("metal", fx, floor + 0.55, fz, 2.2, 1.1, 1.1, 0xc7a23a);
    this.block("metal", fx - 1.25, floor + 1.3, fz, 0.12, 2.6, 1.0, 0x3c4147);
    this.block("metal", fx - 1.6, floor + 0.12, fz, 0.8, 0.08, 0.9, 0x3c4147);
    this.crate(cx - W * 0.3, cz + D * 0.2);
    this.crate(cx + W * 0.28, cz + D * 0.24);
    this.dropLoot(cx - W * 0.24, mezY, mezzZ); // mezzanine — high tier
    this.dropLoot(cx + W * 0.24, mezY, mezzZ); // mezzanine — high tier
    this.dropLoot(cx, floor, cz); // warehouse floor — standard
    this.dropLoot(cx - W * 0.36, floor, cz - D * 0.28);
    this.lootCrate(cx - W / 2 + 0.92, cz + D * 0.08 - 2.2, undefined, floor, Math.PI / 2);
    this.lootCrate(cx + W * 0.36, mezzZ + mezzDepth / 2 - 0.85, undefined, mezY, Math.PI);
    this.lootCrate(cx - monW / 2 - 1.6, cz + 1.2, undefined, top + 0.25, Math.PI / 2);
    this.footprints.push({ x: cx, z: cz, w: W, d: D, color: tint, house: false });
  }

  private buildIronworks(p: { x: number; z: number }) {
    this.warehouse(p.x - 6, p.z - 4, 28, 16, 0x8fa3ad);
    this.warehouse(p.x + 20, p.z + 18, 20, 13, 0xa87a5a);
    // container yard maze between the warehouses
    const yard: [number, number, boolean, number, number][] = [
      [-18, 12, false, 0, 0xa83c2e], [-10.5, 12, false, 0, 0x2f6696], [-16, 19, true, 0, 0x3e7d4b],
      [-16, 19, true, 1, 0xc7822e], [-7, 21, false, 0, 0x506578], [2, 13, false, 0, 0xa83c2e],
      [9, 19, true, 0, 0x2f6696], [0, 28, false, 0, 0x3e7d4b], [8, 28, false, 1, 0xc7822e],
      [-22, 26, false, 0, 0x8b939c],
    ];
    for (const [dx, dz, turned, lvl, col] of yard) this.container(p.x + dx, p.z + dz, turned, col, lvl);
    // open-ended walk-throughs + more yard cover along the east/west edges
    this.openContainer(p.x + 15, p.z + 6, false, 0x2f6696);
    this.openContainer(p.x + 28, p.z + 4, true, 0xc7822e);
    this.container(p.x - 30, p.z + 16, false, 0xa83c2e);
    this.container(p.x + 12, p.z - 8, true, 0x3e7d4b);
    this.container(p.x - 16, p.z + 30, false, 0x2f6696);
    this.crateStack(p.x - 2, p.z + 32);
    this.crateStack(p.x + 34, p.z + 22);
    this.lootCrate(p.x - 14, p.z - 8, true, this.getHeight(p.x - 6, p.z - 4) + 0.15);
    this.lootCrate(p.x - 9, p.z + 24);
    this.dropLoot(p.x - 13, this.getHeight(p.x - 13, p.z + 16), p.z + 16);
    this.dropLoot(p.x + 4, this.getHeight(p.x + 4, p.z + 24), p.z + 24);
    // water tower west of the main warehouse
    const wx = p.x - 27;
    const wz = p.z - 8;
    const wb = this.getHeight(wx, wz);
    for (const sx of [-1.7, 1.7]) for (const sz of [-1.7, 1.7])
      this.block("steel", wx + sx, wb + 4.5, wz + sz, 0.3, 9, 0.3, 0x7c8894);
    const tank = new THREE.CylinderGeometry(2.3, 2.3, 3.2, 16);
    tank.translate(wx, wb + 10.6, wz);
    this.add("rust", paint(tank, 0xa88a72));
    this.colliders.push({ t: "cyl", x: wx, z: wz, r: 2.3, minY: wb + 9, maxY: wb + 12.2 });
    const cap = new THREE.ConeGeometry(2.7, 1.1, 16);
    cap.translate(wx, wb + 12.75, wz);
    this.add("steel", paint(cap, 0x6d7880));
    this.block("steel", wx, wb + 9.1, wz, 4.4, 0.25, 4.4, 0x707b84);
    // gantry crane over the yard
    const gx = p.x - 10;
    const gz = p.z + 16;
    const gb = this.getHeight(gx, gz);
    this.block("rust", gx - 7, gb + 4.5, gz, 0.45, 9, 0.45, 0xb06a32);
    this.block("rust", gx + 7, gb + 4.5, gz, 0.45, 9, 0.45, 0xb06a32);
    this.block("rust", gx, gb + 9.2, gz, 15.5, 0.55, 0.55, 0xb06a32);
    this.block("rust", gx + 2, gb + 8.8, gz, 1.2, 0.5, 0.9, 0x8a5226);
    this.block("metal", gx + 2, gb + 6.9, gz, 0.08, 3.4, 0.08, 0x3c4147, false);
    this.crate(p.x - 2, p.z + 8);
    this.sandbags(p.x + 16, p.z + 2, true, 3.6);
  }

  private buildFuelStop(p: { x: number; z: number }) {
    const base = this.getHeight(p.x, p.z);
    const pad = base + 0.12;
    this.slab(p.x, p.z + 2, pad, 18, 13, "asphalt", 0x6e6e70);
    // canopy over the pumps (east pillars stand clear of the kiosk door lane)
    const cx = p.x - 3.5;
    const cz = p.z + 2;
    for (const sx of [-5, 5]) for (const sz of [-3.2, 3.2])
      this.block("steel", cx + sx, pad + 2.2, cz + sz, 0.35, 4.4, 0.35, 0x9aa4ac);
    this.block("steel", cx, pad + 4.55, cz, 12.5, 0.3, 8.6, 0xb4babf);
    this.block("metal", cx, pad + 4.25, cz - 4.2, 12.5, 0.35, 0.12, 0xb03a2a, false);
    // pump island
    this.block("concrete", cx, pad + 0.12, cz, 4.4, 0.24, 1.1, 0xa8a294);
    for (const px of [-1.3, 1.3]) {
      this.block("metal", cx + px, pad + 0.85, cz, 0.62, 1.3, 0.45, 0xb03a2a);
      this.block("metal", cx + px, pad + 1.35, cz, 0.5, 0.35, 0.4, 0xe2ddd2, false);
    }
    // kiosk shop
    const kx = p.x + 7;
    const kz = p.z - 3;
    const kFloor = base + 0.15;
    this.slab(kx, kz, kFloor, 7, 5, "concrete", 0x9a958a);
    this.outerWalls(kx, kz, kFloor, base + 3.3, 7, 5, 0.25, "plaster", 0xd8cfb8, {
      W: [{ at: 0, w: 3, y0: kFloor, y1: kFloor + 2.5 }, doorOp(1.8, kFloor, true)],
      S: [winOp(0, kFloor)],
    });
    this.slab(kx, kz, base + 3.55, 7.4, 5.4, "roof", 0x707578);
    this.parapet(kx, kz, base + 3.55, 7.4, 5.4, 0.5, "plaster", 0xcabfa2);
    this.roofProps(kx, kz, base + 3.55, 7.4, 5.4, 0xd8cfb8, []);
    this.block("wood", kx + 2.6, kFloor + 0.5, kz, 0.7, 1.0, 3.2, 0x8a6a48);
    this.block("metal", kx - 0.3, kFloor + 0.8, kz + 1.6, 2.2, 1.6, 0.6, 0x77828b);
    this.dropLoot(kx + 1, kFloor, kz); // kiosk — standard
    this.dropLoot(kx - 2, kFloor, kz - 1);
    // horizontal storage tank behind the kiosk
    const tx = p.x + 8;
    const tz = p.z + 7;
    const tank = new THREE.CylinderGeometry(1.15, 1.15, 5.2, 14);
    tank.rotateZ(Math.PI / 2);
    tank.translate(tx, base + 1.55, tz);
    this.add("rust", paint(tank, 0x9c6a4a));
    this.colliders.push({ t: "box", minX: tx - 2.6, maxX: tx + 2.6, minY: base + 0.35, maxY: base + 2.7, minZ: tz - 1.15, maxZ: tz + 1.15 });
    this.block("concrete", tx - 1.8, base + 0.3, tz, 0.5, 0.6, 1.9, 0x8f8a7e);
    this.block("concrete", tx + 1.8, base + 0.3, tz, 0.5, 0.6, 1.9, 0x8f8a7e);
    // price sign + clutter
    this.block("steel", p.x - 9, base + 3.5, p.z + 8, 0.25, 7, 0.25, 0x8a959e);
    this.block("metal", p.x - 9, base + 6.4, p.z + 8, 3.2, 1.5, 0.16, 0xb03a2a, false);
    this.crate(p.x + 5, p.z + 5);
    this.sandbags(p.x - 6, p.z - 6, true, 3.4);
    // rear storage shed, crouch walls and pump-side jersey barriers
    this.shed(p.x + 11, p.z - 10, 5, 4, "S", "metal", 0x8a959e, 0x707578);
    this.coverWall(p.x - 4, p.z - 16, "x", 7, 1.15, "concrete", 0xa8a294); // north of the warehouse, clear of its east door
    this.coverWall(p.x + 12, p.z + 4, "z", 6, 1.2, "concrete", 0x9a958a);
    this.block("concrete", p.x - 7, base + 0.5, p.z - 3, 2.2, 1.0, 0.6, 0xa8a294);
    this.block("concrete", p.x + 7, base + 0.5, p.z + 8, 2.2, 1.0, 0.6, 0xa8a294);
    this.crateStack(p.x - 10, p.z + 10);
    this.lootCrate(kx + 0.9, kz - 1.63, undefined, kFloor, 0); // kiosk south wall
    this.warehouse(p.x - 13, p.z - 9, 15, 10, 0x7d8894); // storage warehouse north-west of the pumps
    this.lootCrate(p.x + 5, p.z - 7);
    this.lootCrate(p.x - 8, p.z + 6, true);
  }

  /**
   * Canal crossings: the terrain itself is levelled into a causeway shelf at
   * bank height, and each deck is an asphalt wearing slab laid flush on it —
   * approaches, deck and parapets always meet at the same level.
   */
  private buildBridges() {
    for (const z of BRIDGE_Z) {
      const top = bridgeBankH(z) + 0.1;
      this.block("asphalt", CANAL_X, top - 0.125, z, 21, 0.25, 6.4, 0x6f6f72);
      this.railing(CANAL_X, z - 3.05, top, "x", 21, "concrete", 0x9a958a);
      this.railing(CANAL_X, z + 3.05, top, "x", 21, "concrete", 0x9a958a);
      // approach aprons blending the deck into the banks
      for (const sx of [-1, 1]) {
        this.block("asphalt", CANAL_X + sx * 13.5, top - 0.16, z, 6.5, 0.18, 6.4, 0x6f6f72);
        // wing walls tying the causeway into the canal walls
        this.block("concrete", CANAL_X + sx * 10.2, top - 1.1, z - 3.5, 1.4, 2.2, 0.8, 0x9a958a);
        this.block("concrete", CANAL_X + sx * 10.2, top - 1.1, z + 3.5, 1.4, 2.2, 0.8, 0x9a958a);
      }
      // streetlights at opposite corners
      for (const [sx, sz] of [[-11.8, -3.7], [11.8, 3.7]] as const) {
        const lx = CANAL_X + sx;
        this.block("steel", lx, top + 2.4, z + sz, 0.16, 4.8, 0.16, 0x707b84);
        this.block("metal", lx, top + 4.85, z + sz, 0.55, 0.16, 0.5, 0xffe9b0, false);
      }
      // two of the crossings are proper steel truss vehicle bridges: side
      // girders + portal frames ride just outside the 6.4 m deck (visual
      // beams only, no colliders — nothing invisible to clip a mirror on),
      // with sandbag cover and a wrecked car choking the deck edges.
      if (z === -40 || z === 95) {
        const steel = 0x51606a;
        for (const sz of [-3.45, 3.45]) {
          this.beam(CANAL_X - 10.4, top + 0.35, z + sz, CANAL_X + 10.4, top + 0.35, z + sz, 0.3, "steel", steel);
          this.beam(CANAL_X - 10.4, top + 3.15, z + sz, CANAL_X + 10.4, top + 3.15, z + sz, 0.26, "steel", steel);
          for (let i = 0; i <= 5; i++) {
            const x = CANAL_X - 10.4 + i * 4.16;
            this.beam(x, top + 0.3, z + sz, x, top + 3.2, z + sz, 0.2, "steel", steel);
            if (i < 5) {
              this.beam(x, top + 0.4, z + sz, x + 4.16, top + 3.05, z + sz, 0.14, "steel", 0x5a6873);
              this.beam(x, top + 3.05, z + sz, x + 4.16, top + 0.4, z + sz, 0.14, "steel", 0x5a6873);
            }
          }
        }
        for (const px of [CANAL_X - 10.4, CANAL_X + 10.4]) {
          this.beam(px, top + 3.15, z - 3.45, px, top + 3.15, z + 3.45, 0.3, "steel", steel);
        }
        this.sandbags(CANAL_X - 6.5, z - 2.1, true, 3.6);
        this.block("metal", CANAL_X + 7.8, top + 0.62, z + 2.0, 4.0, 0.85, 1.7, 0x74513a);
        this.block("metal", CANAL_X + 7.8, top + 1.28, z + 2.0, 2.0, 0.6, 1.55, 0x394048);
      }
    }
    this.buildPedestrianCanalBridge();
  }

  /**
   * Covered pedestrian bridge paralleling the z=10 causeway: concrete deck
   * on piers over the water channel, parapets, canopy roof on steel posts,
   * and stair flights at both ends down to the banks. Vehicle-clear of the
   * road deck (offset 6.8 m south of the causeway centreline).
   */
  private buildPedestrianCanalBridge() {
    const z = 16.8;
    const x0 = 2;
    const x1 = 38;
    const deckY = Math.max(this.getHeight(x0 - 2, z), this.getHeight(x1 + 2, z)) + 2.1;
    this.block("concrete", (x0 + x1) / 2, deckY - 0.13, z, x1 - x0, 0.26, 2.8, 0xa8a294);
    this.railing((x0 + x1) / 2, z - 1.32, deckY, "x", x1 - x0, "concrete", 0x9a958a, 1.0);
    this.railing((x0 + x1) / 2, z + 1.32, deckY, "x", x1 - x0, "concrete", 0x9a958a, 1.0);
    for (const px of [8, 14, 20, 26, 32]) {
      const bed = this.getHeight(px, z);
      this.block("concrete", px, (bed + deckY) / 2 - 0.2, z, 0.9, deckY - bed + 0.4, 0.9, 0x8f8a7e);
      for (const pz of [-1.15, 1.15]) {
        this.block("steel", px, deckY + 1.25, z + pz, 0.14, 2.5, 0.14, 0x707b84, false);
      }
    }
    this.block("steel", (x0 + x1) / 2, deckY + 2.56, z, x1 - x0 + 0.6, 0.14, 3.3, 0x5c666e);
    const stairEnd = (xEnd: number, sign: 1 | -1) => {
      const bx = sign > 0 ? xEnd - 9.5 : xEnd + 9.5;
      const yB = this.getHeight(bx, z);
      const rise = deckY - yB;
      const run = rise * 1.45;
      if (sign > 0) this.buildStairs(xEnd - run, z, 2.4, "x", 1, yB, deckY, "concrete", 0xa8a294);
      else this.buildStairs(xEnd + run, z, 2.4, "x", -1, yB, deckY, "concrete", 0xa8a294);
    };
    stairEnd(x0, 1);
    stairEnd(x1, -1);
  }

  /**
   * Structure build split into per-POI steps so the async map loader can
   * yield between buildings (loading overlay progress). The synchronous
   * path (audits) runs the identical sequence via stepBuild(Infinity).
   */
  private structureSteps(): WorldBuildStep[] {
    const poi = (name: string) => this.pois.find((pp) => pp.name === name)!;
    const step = (label: string, run: () => void, weight = 300): WorldBuildStep => ({
      label,
      weight,
      run: () => { run(); this.indexCollidersSoFar(); },
    });
    if (this.mapId === "krasnov_valley") {
      return [
        step("SURVEYING KRASNOV VALLEY", () => {
          this.propRegistry.registerType("container", getSharedGeometry("world:dressing:container", () => new THREE.BoxGeometry(6.06, 2.59, 2.44)), new THREE.MeshLambertMaterial({ color: 0xffffff }));
          this.propRegistry.registerType("guardPost", getSharedGeometry("world:dressing:guard-post", () => new THREE.BoxGeometry(0.18, 0.75, 0.18)), new THREE.MeshLambertMaterial({ color: 0x848c92 }));
          this.propRegistry.registerType("dash", getSharedGeometry("world:dressing:dash", () => new THREE.BoxGeometry(0.34, 0.06, 2.6)), new THREE.MeshLambertMaterial({ color: 0xdcd8cc }));
        }, 30),
        ...this.dressingTypeSteps(),
        step("BUILDING HYDRO DAM", () => this.kvDam(poi("HYDRO DAM")), 200),
        step("BUILDING GARRISON BASE", () => this.kvGarrison(poi("GARRISON BASE")), 550),
        step("BUILDING QUARRY", () => this.kvQuarry(poi("QUARRY")), 150),
        step("BUILDING AIRFIELD", () => this.kvAirfield(poi("AIRFIELD")), 320),
        step("BUILDING MEGA DEPOT", () => this.kvDepot(poi("MEGA DEPOT")), 300),
        ...this.kvPlazaSteps(poi("CENTRAL PLAZA")),
        step("BUILDING BROADCAST HILL", () => this.kvBroadcast(poi("BROADCAST HILL")), 160),
        step("BUILDING STADIUM", () => this.kvStadium(poi("STADIUM")), 160),
        step("BUILDING STORAGE YARD", () => this.kvStorage(poi("STORAGE YARD")), 500),
        step("BUILDING GRAND STATION", () => this.kvStationPoi(poi("GRAND STATION")), 450),
        step("BUILDING CARGO PORT", () => this.kvPort(poi("CARGO PORT")), 320),
        step("BUILDING RIVERFRONT VILLAS", () => this.kvVillas(poi("RIVERFRONT VILLAS")), 850),
        step("RAISING BRIDGES", () => {
          this.curChunk = "";
          this.curTier = "exterior";
          for (const b of this.def.vehicleBridges!) this.kvBridge(b, false);
          for (const b of this.def.pedBridges!) this.kvBridge(b, true);
        }, 250),
        step("LAYING HIGHWAYS", () => this.kvRibbons(), 150),
        step("SCATTERING COVER", () => this.kvScatter(), 120),
        step("DRESSING STREETS", () => this.dressStreets(), 250),
        step("DRESSING NATURE", () => this.dressNature(), 200),
        step("FINALIZING POIS", () => {
          this.propRegistry.build(this.group);
          this.mergeColliders();
          console.info(
            `[krasnov] POI buildings=${this.kvBuildingCount} supplyCrates=${this.supplyN} elevators=${this.elevators.length} colliders=${this.colliders.length}`,
          );
        }, 60),
      ];
    }
    const s04: WorldBuildStep[] = [
      ...this.dressingTypeSteps(),
      step("BUILDING OVERLOOK RIDGE", () => this.buildRidge(poi("OVERLOOK RIDGE")), 180),
      step("BUILDING IRONWORKS", () => this.buildIronworks(poi("IRONWORKS")), 320),
      step("BUILDING THE ACADEMY", () => this.buildSchool(poi("THE ACADEMY")), 320),
      step("BUILDING DOWNTOWN", () => this.buildDowntown(poi("DOWNTOWN")), 500),
      step("BUILDING THE RUINS", () => this.buildRuins(poi("THE RUINS")), 300),
      step("BUILDING FUEL STOP", () => this.buildFuelStop(poi("FUEL STOP")), 200),
      step("RAISING BRIDGES", () => this.buildBridges(), 120),
      step("BUILDING OLD FARM", () => this.buildFarm(poi("OLD FARM")), 220),
      step("BUILDING EAST VILLAS", () => this.buildVillas(poi("EAST VILLAS")), 240),
      step("BUILDING CROSSROADS", () => this.buildCrossroads(poi("CROSSROADS")), 200),
      step("SCATTERING COVER", () => {
    // scattered cover across the island (kept off the canal cutting)
    const rng = mulberry32(4711);
    for (let i = 0; i < 16; i++) {
      const a = rng() * Math.PI * 2;
      const r = 95 + rng() * 135;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      if (Math.abs(x - CANAL_X) < 14) continue;
      if (!this.railClear(x, z, 7.5)) continue; // keep scattered cover off the rail corridor
      const roll = rng();
      if (roll < 0.4) this.container(x, z, rng() > 0.5, pick([0xa83c2e, 0x2f6696, 0x3e7d4b, 0xc7822e, 0x506578]));
      else if (roll < 0.7) this.sandbags(x, z, rng() > 0.5, 3 + rng() * 1.4);
      else this.crate(x, z);
    }
      }, 120),
      step("BUILDING ROADSIDE COVER", () => this.buildRoadsideCover(), 150),
      step("CARVING WATERFALL", () => this.buildWaterfall(), 120),
      step("STRINGING CHAINLINK", () => this.buildChainlinkPerimeter(), 150),
      step("PLACING BUS STOPS", () => this.buildBusStops(), 120),
      step("RAISING CHECKPOINTS", () => this.buildCheckpoints(), 150),
      step("DRESSING STREETS", () => this.dressStreets(), 220),
      step("DRESSING NATURE", () => this.dressNature(), 180),
      step("FINALIZING POIS", () => this.propRegistry.build(this.group), 50),
    ];
    return s04;
  }

  /**
   * Chain-link tactical fences: Ironworks yard perimeter, Train Station
   * yard, Ridge camp north/west edges. All block movement/vehicles; all
   * pass bullets (bullet:false). Gates are true gaps; torn runs jumpable.
   */
  private buildChainlinkPerimeter() {
    const poi = (name: string) => this.pois.find((q) => q.name === name)!;
    // Ironworks: north line with a gate gap, west line, torn east return
    const iron = poi("IRONWORKS");
    this.chainlinkRun(iron.x - 34, iron.z - 24, iron.x - 7.5, iron.z - 24, 2.6);
    this.chainlinkRun(iron.x - 4.5, iron.z - 24, iron.x + 30, iron.z - 24, 2.6);
    this.chainlinkRun(iron.x - 34, iron.z - 24, iron.x - 34, iron.z + 2, 2.6);
    this.chainlinkRun(iron.x - 34, iron.z + 5, iron.x - 34, iron.z + 30, 2.6);
    this.chainlinkRun(iron.x + 36, iron.z - 10, iron.x + 36, iron.z + 8, 2.6);
    this.chainlinkRun(iron.x + 36, iron.z + 8, iron.x + 36, iron.z + 26, 2.6, true);
    // Train Station yard: south line clear of the forecourt slab and the
    // track throat (station crates sit inside at z≈-37)
    this.chainlinkRun(-84, -38.6, -54.2, -38.6, 2.4);
    this.chainlinkRun(-49.8, -38.6, -31.5, -38.6, 2.4);
    this.chainlinkRun(-28.5, -38.6, -20, -38.6, 2.4, true);
    this.chainlinkRun(-20, -38.6, -20, -44, 2.4);
    // Ridge camp: north + west partial perimeters around the summit pad
    const ridge = poi("OVERLOOK RIDGE");
    this.chainlinkRun(ridge.x - 26, ridge.z - 18, ridge.x + 6, ridge.z - 18, 2.4);
    this.chainlinkRun(ridge.x + 9, ridge.z - 18, ridge.x + 24, ridge.z - 18, 2.4, true);
    this.chainlinkRun(ridge.x - 26, ridge.z - 18, ridge.x - 26, ridge.z + 2, 2.4);
    this.finalizeChainlink();
  }

  /**
   * Chain-link + steel+glass transit shelter: 4 posts, roof, bench,
   * breakable glass back (addGlass), route sign, and a 50% floor-loot roll.
   * Shelters are samplers along the ring/spoke roads, offset to the
   * shoulder so the drive lane stays clean.
   */
  private busStop(x: number, z: number, alongX: boolean, withLoot: boolean) {
    const gy = this.getHeight(x, z);
    const W = alongX ? 4.6 : 1.8;
    const D = alongX ? 1.8 : 4.6;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const px = x + sx * (alongX ? 2.1 : 0.75);
        const pz = z + sz * (alongX ? 0.75 : 2.1);
        this.block("steel", px, gy + 1.3, pz, 0.14, 2.6, 0.14, 0x8a959e);
      }
    }
    this.block("steel", x, gy + 2.66, z, W + 0.5, 0.12, D + 0.5, 0x707b84);
    // bench seat against the glass back
    if (alongX) this.block("metal", x, gy + 0.52, z + 0.3, W - 1.2, 0.1, 0.5, 0xa87f52);
    else this.block("metal", x - 0.3, gy + 0.52, z, 0.5, 0.1, D - 1.2, 0xa87f52);
    // breakable glass back panel (faces away from the road)
    if (alongX) this.addGlass(x, gy + 1.42, z + 0.72, 4.0, 1.9, "x");
    else this.addGlass(x + 0.72, gy + 1.42, z, 4.0, 1.9, "z");
    // route signpost at the shelter end
    const sx = alongX ? x + 2.7 : x;
    const sz = alongX ? z : z + 2.7;
    this.block("steel", sx, gy + 1.35, sz, 0.1, 2.7, 0.1, 0x59616a);
    this.block("metal", sx, gy + 2.45, sz, alongX ? 0.85 : 0.08, 0.55, alongX ? 0.08 : 0.85, 0x2e6db4, false);
    if (withLoot) this.dropLoot(x + (alongX ? -1.2 : 0.4), gy + 0.15, z + (alongX ? 0.4 : -1.2));
    this.footprints.push({ x, z, w: W, d: D, color: 0x707b84, house: false });
  }

  private buildBusStops() {
    const rng = mulberry32(9911);
    let placed = 0;
    for (const [ax, az, bx, bz] of ROADS) {
      if (placed >= 8) break;
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 90) continue;
      const ux = (bx - ax) / len;
      const uz = (bz - az) / len;
      const alongX = Math.abs(ux) > Math.abs(uz);
      for (const t of [0.3, 0.62]) {
        if (placed >= 8) break;
        const side = placed % 2 === 0 ? 1 : -1;
        const x = ax + ux * len * t + -uz * 5.4 * side;
        const z = az + uz * len * t + ux * 5.4 * side;
        if (Math.hypot(x, z) > PLAY_RADIUS - 14) continue;
        if (Math.abs(x - CANAL_X) < 15) continue;
        if (this.pois.some((p) => Math.hypot(x - p.x, z - p.z) < p.r + 5)) continue;
        if (this.getHeight(x, z) < -0.4) continue;
        this.busStop(x, z, alongX, rng() > 0.45);
        placed++;
      }
    }
    // station forecourt stop, inside the yard fence by the entrance gap
    this.busStop(-44, -41.5, true, true);
  }

  /**
   * Military road checkpoint: staggered jersey barriers leaving a chicane
   * drive lane, sandbag wall, Czech hedgehog, cone row, boom gate over the
   * blocked lane and a floodlight head. Placed at every canal-bridge
   * approach, the Crossroads arms, and POI gates.
   */
  private checkpoint(x: number, z: number, alongX: boolean) {
    const gy = this.getHeight(x, z);
    // jersey barriers (long axis across the road) in a staggered chicane
    const barrier = (bx: number, bz: number, across: boolean) => {
      this.block("concrete", bx, gy + 0.5, bz, across ? 0.62 : 2.4, 1.0, across ? 2.4 : 0.62, 0xa8a294);
      this.block("concrete", bx, gy + 1.05, bz, across ? 0.36 : 2.4, 0.16, across ? 2.4 : 0.36, 0x8f8a7e, false);
    };
    const off1 = alongX ? { dx: 0, dz: -2.5 } : { dx: -2.5, dz: 0 };
    const off2 = alongX ? { dx: 0, dz: 2.5 } : { dx: 2.5, dz: 0 };
    const back = alongX ? { dx: -2.6, dz: 0 } : { dx: 0, dz: -2.6 };
    barrier(x + off1.dx + back.dx, z + off1.dz + back.dz, alongX);
    barrier(x + off2.dx - back.dx, z + off2.dz - back.dz, alongX);
    if (alongX) this.sandbags(x + 2.8, z - 2.9, true, 3.4);
    else this.sandbags(x - 2.9, z + 2.8, false, 3.4);
    // Czech hedgehog in the ditch line (beams visual; thin bullet-open box)
    let hx = alongX ? x - 3.4 : x + 3.2;
    let hz = alongX ? z + 3.4 : z - 3.4;
    const hn = this.nudgeOutOfPortals(hx, this.getHeight(hx, hz) + 0.5, hz, 1.7, 1.4, 1.7);
    if (hn) { hx = hn[0]; hz = hn[1]; }
    const hy = this.getHeight(hx, hz);
    this.beam(hx - 0.8, hy + 0.25, hz - 0.8, hx + 0.8, hy + 1.15, hz + 0.8, 0.17, "steel", 0x707b84);
    this.beam(hx - 0.8, hy + 1.15, hz + 0.8, hx + 0.8, hy + 0.25, hz - 0.8, 0.17, "steel", 0x707b84);
    this.beam(hx, hy + 0.12, hz - 0.95, hx, hy + 1.25, hz + 0.95, 0.17, "steel", 0x59616a);
    this.colliders.push({
      t: "box", minX: hx - 0.85, maxX: hx + 0.85, minY: hy - 0.2, maxY: hy + 1.2,
      minZ: hz - 0.85, maxZ: hz + 0.85, bullet: false,
    });
    // cone row marking the chicane (visual)
    for (let i = 0; i < 4; i++) {
      const cx = alongX ? x - 4.5 + i * 2.2 : x + 3.1;
      const cz = alongX ? z + 3.1 : z - 4.5 + i * 2.2;
      const cy = this.getHeight(cx, cz);
      const cone = new THREE.ConeGeometry(0.17, 0.52, 8);
      cone.translate(cx, cy + 0.26, cz);
      this.add("concrete", paint(cone, 0xd86a20));
    }
    // boom gate across the blocked lane (post + striped arm; bullets pass)
    const gx = alongX ? x + 1.8 : x - 3.3;
    const gz = alongX ? z - 3.3 : z + 1.8;
    this.block("metal", gx, gy + 0.55, gz, 0.35, 1.1, 0.35, 0x59616a);
    const armLen = 3.6;
    const ax0 = alongX ? gx : gx;
    const az0 = gz;
    for (let i = 0; i < 4; i++) {
      const t0 = i / 4;
      const bx = alongX ? ax0 : ax0 + armLen * (t0 + 0.125);
      const bz = alongX ? az0 + armLen * (t0 + 0.125) : az0;
      this.block("metal", bx, gy + 1.12, bz, alongX ? 0.12 : armLen / 4, 0.16, alongX ? armLen / 4 : 0.12, i % 2 ? 0xd8d8d8 : 0xc23b2a, false);
    }
    this.colliders.push(alongX
      ? { t: "box", minX: gx - 0.1, maxX: gx + 0.1, minY: gy + 0.95, maxY: gy + 1.3, minZ: gz, maxZ: gz + armLen, bullet: false }
      : { t: "box", minX: gx, maxX: gx + armLen, minY: gy + 0.95, maxY: gy + 1.3, minZ: gz - 0.1, maxZ: gz + 0.1, bullet: false });
    // portable floodlight (emissive head on a tripod pole)
    const fx = alongX ? x - 3.6 : x + 3.6;
    const fz = alongX ? z - 3.6 : z + 3.6;
    const fy2 = this.getHeight(fx, fz);
    this.block("steel", fx, fy2 + 1.7, fz, 0.12, 3.4, 0.12, 0x4a5258);
    this.block("metal", fx, fy2 + 3.45, fz, 0.62, 0.3, 0.24, 0xfff2c8, false);
    this.footprints.push({ x, z, w: alongX ? 7 : 3, d: alongX ? 3 : 7, color: 0xa8a294, house: false });
  }

  private buildCheckpoints() {
    // every canal bridge approach, both ends
    for (const bz of BRIDGE_Z) {
      this.checkpoint(CANAL_X - 16.5, bz, true);
      this.checkpoint(CANAL_X + 16.5, bz, true);
    }
    // Crossroads arms
    const cross = this.pois.find((p) => p.name === "CROSSROADS")!;
    this.checkpoint(cross.x + 15, cross.z, true);
    this.checkpoint(cross.x - 18, cross.z, true); // clear of the crossroads supply crate
    this.checkpoint(cross.x, cross.z + 15, false);
    this.checkpoint(cross.x, cross.z - 13, false);
    // POI gates
    const ridge = this.pois.find((p) => p.name === "OVERLOOK RIDGE")!;
    this.checkpoint(ridge.x + 30, ridge.z + 34, false);
    const farm = this.pois.find((p) => p.name === "OLD FARM")!;
    this.checkpoint(farm.x + 30, farm.z - 6, true); // clear of the farmhouse windows
    const iron = this.pois.find((p) => p.name === "IRONWORKS")!;
    this.checkpoint(iron.x + 36, iron.z + 2, false);
    const acad = this.pois.find((p) => p.name === "THE ACADEMY")!;
    this.checkpoint(acad.x - 24, acad.z + 40, true); // north of the west wing (was inside its footprint)
  }

  /**
   * Cliff waterfall on the Ridge SE slope: carved chute (rawHeight slot),
   * two scrolling foam sheets over a 16 m drop (lip 22.6 -> pool 6.35),
   * turquoise plunge pool, shallow stream ribbon, boulder cheeks and
   * rising mist sprites. Animated in update() via texture offsets.
   */
  private buildWaterfall() {
    const texA = Tex.waterfallTexture();
    texA.repeat.set(1, 2.2);
    const texB = texA.clone();
    texB.needsUpdate = true;
    texB.repeat.set(1, 1.6);
    texB.offset.set(0.37, 0.41);
    this.fallsTexA = texA;
    this.fallsTexB = texB;
    const sheet = (w: number, top: THREE.Vector3, bot: THREE.Vector3, tex: THREE.Texture, yawOff: number) => {
      const H = top.distanceTo(bot);
      const g = new THREE.PlaneGeometry(w, H, 1, 8);
      const pos = g.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const v = pos.getY(i) / H + 0.5; // 0 at bottom edge, 1 at lip
        pos.setZ(i, Math.pow(1 - v, 2) * 1.15); // base kicks out into the pool
      }
      g.computeVertexNormals();
      const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({
        map: tex, transparent: true, depthWrite: false, side: THREE.DoubleSide, opacity: 0.96,
      }));
      m.position.copy(top.clone().add(bot).multiplyScalar(0.5));
      const dx = bot.x - top.x;
      const dz = bot.z - top.z;
      m.rotation.order = "YXZ";
      m.rotation.y = Math.atan2(dx, dz) + yawOff;
      m.rotation.x = -Math.atan2(Math.hypot(dx, dz), top.y - bot.y);
      m.renderOrder = 6;
      this.group.add(m);
    };
    const T = new THREE.Vector3(-96.3, 21.7, -88.2);
    const B = new THREE.Vector3(-90.4, FALLS_POOL.y - 0.5, -82.8);
    sheet(5.6, T, B, texA, 0);
    sheet(3.4, T.clone().add(new THREE.Vector3(1.9, 0.5, 1.8)), B.clone().add(new THREE.Vector3(1.3, 0.35, 1.2)), texB, 0.55);

    // plunge pool disc + foam ring
    const poolTex = Tex.foamTexture();
    poolTex.repeat.set(3, 3);
    this.poolTex = poolTex;
    const pool = new THREE.Mesh(
      new THREE.CircleGeometry(6.3, 26),
      new THREE.MeshBasicMaterial({ map: poolTex, color: 0x2e8fae, transparent: true, opacity: 0.95, depthWrite: false }),
    );
    pool.rotation.x = -Math.PI / 2;
    pool.position.set(FALLS_POOL.x, FALLS_POOL.y, FALLS_POOL.z);
    pool.renderOrder = 4;
    this.group.add(pool);
    this.poolMesh = pool;
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(4.4, 6.15, 26),
      new THREE.MeshBasicMaterial({ map: poolTex, color: 0xeaf7fa, transparent: true, opacity: 0.55, depthWrite: false }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(FALLS_POOL.x, FALLS_POOL.y + 0.04, FALLS_POOL.z);
    ring.renderOrder = 5;
    this.group.add(ring);

    // stream ribbon: pool -> SE gully, scrolling foam
    const streamTex = Tex.foamTexture();
    streamTex.repeat.set(1, 1);
    this.streamTex = streamTex;
    const centers: [number, number, number][] = [
      [-77.5, 6.05, -70.5], [-74, 5.1, -67], [-70, 3.75, -64], [-67.5, 3.0, -61.5], [-65, 2.45, -59], [-63, 2.0, -57], [-61, 1.62, -55],
    ];
    const verts: number[] = [];
    const uvs: number[] = [];
    const idx: number[] = [];
    let cum = 0;
    for (let i = 0; i < centers.length; i++) {
      const [cx, cy, cz] = centers[i];
      const [nx2, , nz2] = centers[Math.min(i + 1, centers.length - 1)];
      const [px2, , pz2] = centers[Math.max(i - 1, 0)];
      let dx = nx2 - px2;
      let dz = nz2 - pz2;
      const dl = Math.hypot(dx, dz) || 1;
      dx /= dl; dz /= dl;
      if (i > 0) cum += Math.hypot(cx - centers[i - 1][0], cz - centers[i - 1][2]);
      const w = 1.7 - i * 0.12;
      verts.push(cx - dz * w, cy, cz + dx * w, cx + dz * w, cy, cz - dx * w);
      uvs.push(0, cum / 2.4, 1, cum / 2.4);
      if (i > 0) {
        const a = (i - 1) * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
    sg.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    sg.setIndex(idx);
    sg.computeVertexNormals();
    const stream = new THREE.Mesh(sg, new THREE.MeshBasicMaterial({
      map: streamTex, color: 0x63b4cc, transparent: true, opacity: 0.92, depthWrite: false, side: THREE.DoubleSide,
    }));
    stream.renderOrder = 4;
    this.group.add(stream);

    // boulder cheeks flanking lip + pool rim (colliders match the meshes)
    const boulder = (x: number, z: number, s: number, seed: number) => {
      const gy = this.getHeight(x, z);
      const g = new THREE.IcosahedronGeometry(s, 1);
      g.scale(1.15, 0.78, 0.95);
      g.rotateY(hash2(seed, x) * Math.PI);
      g.translate(x, gy + s * 0.32, z);
      this.add("concrete", paint(g, seed % 2 ? 0x8b877d : 0x7d786d));
      this.colliders.push({ t: "cyl", x, z, r: s * 0.82, minY: gy - 0.5, maxY: gy + s * 0.95 });
    };
    boulder(-91.6, -92.2, 1.9, 11);
    boulder(-99.8, -83.4, 1.6, 23);
    boulder(-86.5, -66.5, 1.7, 37);
    boulder(-73.5, -79.5, 1.4, 41);
    boulder(-85.5, -79.5, 1.2, 53);
    boulder(-67, -68.5, 1.1, 67);

    // rising mist at the splash basin
    const mistTex = Tex.softDotTexture();
    const rng = mulberry32(4242);
    for (let i = 0; i < 10; i++) {
      const mat = new THREE.SpriteMaterial({ map: mistTex, transparent: true, opacity: 0.2, depthWrite: false, color: 0xeaf6fa });
      const s = new THREE.Sprite(mat);
      const x = -88 + rng() * 12;
      const z = -80 + rng() * 10;
      s.position.set(x, FALLS_POOL.y + 0.6, z);
      s.scale.setScalar(3);
      this.group.add(s);
      this.fallsMist.push({ s, x, y: FALLS_POOL.y + 0.5, z, p: rng() });
    }
  }

  /**
   * Roadside cover clusters every ~26-34 m along the ring/spoke roads:
   * instanced jersey barriers, rock clusters and sandbag lines with exact
   * axis-aligned colliders (barriers/sandbags snap to X/Z, rocks use cylinders).
   * Every instance registers its collider in the same setup callback that
   * places the mesh, and none sets `bullet: false` — so each cluster blocks
   * movement (moveCircle) and bullet raycasts alike, never visual-only.
   */
  private buildRoadsideCover() {
    interface Spot { x: number; y: number; z: number; rot: number; s: number }
    const rng = mulberry32(7331);
    const barriers: Spot[] = [];
    const rocks: Spot[] = [];
    const sandbags: Spot[] = [];
    const taken: { x: number; z: number }[] = [];
    for (const [ax, az, bx, bz] of ROADS) {
      const dx = bx - ax;
      const dz = bz - az;
      const len = Math.hypot(dx, dz);
      if (len < 30) continue;
      const ux = dx / len;
      const uz = dz / len;
      const nx = -uz;
      const nz = ux;
      const alongX = Math.abs(uz) > Math.abs(ux); // barrier long axis faces across the shoulder
      let side = rng() > 0.5;
      for (let t = 16 + rng() * 8; t < len - 12; t += 26 + rng() * 8) {
        side = !side;
        const off = (5.4 + rng() * 2.4) * (side ? 1 : -1);
        const x = ax + ux * t + nx * off;
        const z = az + uz * t + nz * off;
        if (Math.hypot(x, z) > PLAY_RADIUS - 12) continue;
        if (this.pois.some((p) => Math.hypot(x - p.x, z - p.z) < p.r + 3)) continue;
        if (Math.abs(x - CANAL_X) < 15 && BRIDGE_Z.every((bz2) => Math.abs(z - bz2) > 13)) continue;
        if (Math.hypot(x - SHOWCASE.x, z - SHOWCASE.z) < 10) continue;
        const y = this.getHeight(x, z);
        if (y < -0.55) continue;
        if (taken.some((q) => (q.x - x) ** 2 + (q.z - z) ** 2 < 100)) continue;
        taken.push({ x, z });
        const spot: Spot = { x, y, z, rot: alongX ? 0 : Math.PI / 2, s: 0.8 + rng() * 0.45 };
        const roll = rng();
        if (roll < 0.38) barriers.push(spot);
        else if (roll < 0.68) rocks.push(spot);
        else sandbags.push(spot);
      }
    }
    if (!barriers.length && !rocks.length && !sandbags.length) return;

    const barrierGeo = merge([
      paint(new THREE.BoxGeometry(2.4, 0.55, 0.62).translate(0, 0.275, 0), 0xa8a294),
      paint(new THREE.BoxGeometry(2.4, 0.45, 0.34).translate(0, 0.775, 0), 0x9a958a),
    ]);
    const rockGeo = merge([
      paint(new THREE.IcosahedronGeometry(0.95, 1).scale(1.25, 0.72, 0.9).translate(0, 0.55, 0), 0x8b877d),
      paint(new THREE.IcosahedronGeometry(0.55, 1).scale(1.1, 0.7, 0.9).translate(0.95, 0.32, 0.25), 0x7d786d),
      paint(new THREE.IcosahedronGeometry(0.5, 1).scale(1.0, 0.65, 0.9).translate(-0.9, 0.25, -0.2), 0x97917f),
    ]);
    const bagParts: THREE.BufferGeometry[] = [];
    for (let layer = 0; layer < 4; layer++) {
      const n = 5 - (layer % 2);
      for (let i = 0; i < n; i++) {
        const g = new THREE.CapsuleGeometry(0.17, 0.3, 2, 8);
        g.rotateZ(Math.PI / 2);
        g.scale(1, 0.8, 1.5);
        g.translate(-1.28 + i * 0.62 + (layer % 2) * 0.31, 0.13 + layer * 0.25, 0);
        bagParts.push(paint(g, hash2(i + layer * 7, layer * 13) > 0.5 ? 0xa8966b : 0x94835c));
      }
    }
    const sandGeo = merge(bagParts);

    const concreteMat = new THREE.MeshLambertMaterial({ vertexColors: true, map: Tex.concreteTexture() });
    const rockMat = new THREE.MeshLambertMaterial({ vertexColors: true, map: Tex.rockTexture(), flatShading: true });
    const dummy = new THREE.Object3D();
    const tint = new THREE.Color();
    const build = (geo: THREE.BufferGeometry, mat: THREE.Material, list: Spot[], setup: (p: Spot) => void) => {
      if (!list.length) return;
      const mesh = new THREE.InstancedMesh(geo, mat, list.length);
      list.forEach((p, i) => {
        dummy.position.set(p.x, p.y, p.z);
        dummy.rotation.set(0, p.rot, 0);
        dummy.scale.setScalar(1);
        setup(p);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        tint.setScalar(0.85 + ((i * 37) % 10) * 0.03);
        mesh.setColorAt(i, tint);
      });
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      this.group.add(mesh);
    };

    build(barrierGeo, concreteMat, barriers, (p) => {
      const longX = p.rot === 0;
      this.colliders.push({
        t: "box",
        minX: p.x - (longX ? 1.2 : 0.31), maxX: p.x + (longX ? 1.2 : 0.31),
        minY: p.y - 0.4, maxY: p.y + 1.0,
        minZ: p.z - (longX ? 0.31 : 1.2), maxZ: p.z + (longX ? 0.31 : 1.2),
      });
    });
    build(rockGeo, rockMat, rocks, (p) => {
      dummy.rotation.set(0, p.rot + p.s, 0);
      dummy.scale.setScalar(p.s);
      // bounding cylinder for the whole 3-rock cluster (side rocks reach ~1.58*s)
      this.colliders.push({ t: "cyl", x: p.x, z: p.z, r: 1.58 * p.s, minY: p.y - 0.5, maxY: p.y + 1.25 * p.s });
    });
    build(sandGeo, concreteMat, sandbags, (p) => {
      const longX = p.rot === 0;
      this.colliders.push({
        t: "box",
        minX: p.x - (longX ? 1.6 : 0.28), maxX: p.x + (longX ? 1.6 : 0.28),
        minY: p.y - 0.5, maxY: p.y + 1.02,
        minZ: p.z - (longX ? 0.28 : 1.6), maxZ: p.z + (longX ? 0.28 : 1.6),
      });
    });
  }

  private flushMaps(): Record<string, THREE.Texture> {
    return {
      plaster: Tex.plasterTexture(),
      brick: Tex.brickTexture(),
      roof: Tex.roofTexture(),
      wood: Tex.woodTexture(),
      metal: Tex.metalTexture(),
      concrete: Tex.concreteTexture(),
      asphalt: Tex.asphaltTexture(),
      steel: Tex.steelTexture(),
      tile: Tex.tileTexture(),
      linoleum: Tex.linoleumTexture(),
      rock: Tex.rockTexture(),
      rust: Tex.rustTexture(),
    };
  }

  private flushOneBucket(key: string, list: THREE.BufferGeometry[], maps: Record<string, THREE.Texture>) {
    const [name, chunk, tier] = key.split("|");
    const geometry = merge(list);
    const material = new THREE.MeshLambertMaterial({ vertexColors: true, ...(maps[name] ? { map: maps[name] } : {}) });
    if (this.mapId === "krasnov_valley" && chunk) {
      const key = `${chunk}|${tier}`;
      let bucket = this.poiFlushBuckets.get(key);
      if (!bucket) {
        bucket = { geos: [], materials: [] };
        this.poiFlushBuckets.set(key, bucket);
      }
      bucket.geos.push(geometry);
      bucket.materials.push(material);
      return;
    }
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.tier = tier ?? "exterior";
    this.group.add(mesh);
  }

  private finalizePoiFlushBuckets() {
    for (const [key, bucket] of this.poiFlushBuckets) {
      const [chunk, tier] = key.split("|");
      const merged = mergeGeometries(bucket.geos, true);
      if (merged) {
        for (const geo of bucket.geos) geo.dispose();
        this.addPoiChunkMesh(merged, bucket.materials, chunk, tier as ChunkTier);
      } else {
        for (let i = 0; i < bucket.geos.length; i++) {
          this.addPoiChunkMesh(bucket.geos[i], bucket.materials[i], chunk, tier as ChunkTier);
        }
      }
    }
    this.poiFlushBuckets.clear();
  }

  private addPoiChunkMesh(geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[], chunk: string, tier: ChunkTier) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.tier = tier;
    mesh.userData.chunked = true;
    this.group.add(mesh);
    const poi = this.pois.find((entry) => entry.name === chunk);
    if (poi) this.chunkCuller.register(mesh, tier, poi.x, poi.z, poi.r + 30);
  }

  /** Flush steps: bucket merges grouped so no single frame merges them all.
   *  Bucket entries are read at RUN time (the step list is generated before
   *  any structures exist on deferred builds). */
  private flushSteps(): WorldBuildStep[] {
    const groups = 10;
    const steps: WorldBuildStep[] = [];
    for (let g = 0; g < groups; g++) {
      steps.push({
        label: "SEALING STRUCTURES",
        weight: 20,
        run: () => {
          const entries = [...this.buckets.entries()];
          const per = Math.max(1, Math.ceil(entries.length / groups));
          const maps = this.flushMaps();
          for (const [key, list] of entries.slice(g * per, (g + 1) * per)) this.flushOneBucket(key, list, maps);
          if (g === groups - 1) {
            this.buckets.clear();
            if (this.mapId === "krasnov_valley") this.finalizePoiFlushBuckets();
          }
        },
      });
    }
    return steps;
  }

  /* -------------------------------------------------- Krasnov Valley build */

  /** Rotated solid box (visual + AABB collider from the rotated extents). */
  private kvBox(bucket: string, cx: number, cy: number, cz: number, w: number, h: number, d: number, color: number, yaw = 0, collide = true) {
    const g = this.boxGeo(w, h, d, 2.5);
    if (yaw) g.rotateY(yaw);
    g.translate(cx, cy, cz);
    this.add(bucket, paint(g, color));
    if (collide) {
      const c = Math.abs(Math.cos(yaw)), sn = Math.abs(Math.sin(yaw));
      const hw = (w * c + d * sn) / 2, hd = (w * sn + d * c) / 2;
      this.colliders.push({ t: "box", minX: cx - hw, maxX: cx + hw, minY: cy - h / 2, maxY: cy + h / 2, minZ: cz - hd, maxZ: cz + hd });
    }
  }

  /**
   * Like kvBox, but the collider is a staircase of tight sub-AABBs along the
   * box length instead of one world AABB — for long rotated structures
   * (stadium shell chord walls, seating tiers) where a single AABB would
   * stand metres proud of the visible face at 45° and seal walkways that
   * pass beside the ends. Sub-segment length caps the face protrusion at
   * roughly maxSeg/2 (measured along the face normal at 45°).
   */
  private kvBoxTight(bucket: string, cx: number, cy: number, cz: number, w: number, h: number, d: number, color: number, yaw = 0, collide = true, maxSeg = 1.2) {
    const g = this.boxGeo(w, h, d, 2.5);
    if (yaw) g.rotateY(yaw);
    g.translate(cx, cy, cz);
    this.add(bucket, paint(g, color));
    if (!collide) return;
    const n = Math.max(1, Math.ceil(w / maxSeg));
    const segW = w / n;
    const cs = Math.cos(yaw), sn = Math.sin(yaw);
    const ac = Math.abs(cs), asn = Math.abs(sn);
    const hw = (segW * ac + d * asn) / 2, hd = (segW * asn + d * ac) / 2;
    for (let i = 0; i < n; i++) {
      const off = -w / 2 + segW * (i + 0.5);
      // local +X after rotateY(yaw) maps to (cos yaw, 0, -sin yaw)
      const px = cx + off * cs, pz = cz - off * sn;
      this.colliders.push({ t: "box", minX: px - hw, maxX: px + hw, minY: cy - h / 2, maxY: cy + h / 2, minZ: pz - hd, maxZ: pz + hd });
    }
  }

  /** Sloped slab between two points (chutes, approach ramps, conveyor beds). */
  private kvSlopeBox(bucket: string, ax: number, ay: number, az: number, bx: number, by: number, bz: number, width: number, thick: number, color: number, collide = false) {
    const dir = new THREE.Vector3(bx - ax, by - ay, bz - az);
    const len = dir.length();
    if (len < 0.01) return;
    dir.divideScalar(len);
    const g = new THREE.BoxGeometry(width, thick, len);
    const upRef = Math.abs(dir.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const xAxis = new THREE.Vector3().crossVectors(upRef, dir).normalize();
    const yAxis = new THREE.Vector3().crossVectors(dir, xAxis).normalize();
    const m = new THREE.Matrix4().makeBasis(xAxis, yAxis, dir);
    m.setPosition((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
    g.applyMatrix4(m);
    this.add(bucket, paint(g, color));
    if (collide) {
      g.computeBoundingBox();
      const bb = g.boundingBox!;
      this.colliders.push({ t: "box", minX: bb.min.x, maxX: bb.max.x, minY: bb.min.y, maxY: bb.max.y, minZ: bb.min.z, maxZ: bb.max.z });
    }
  }

  /** Penstock-style pipe between two points (visual only). */
  private kvPipe(ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number, color: number) {
    const dir = new THREE.Vector3(bx - ax, by - ay, bz - az);
    const len = dir.length();
    if (len < 0.01) return;
    dir.divideScalar(len);
    const g = new THREE.CylinderGeometry(r, r, len, 10);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir));
    g.translate((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
    this.add("metal", paint(g, color));
  }

  /**
   * Axis-aligned block building with a real doorway gap, slab floors and a
   * parapet roof. Interior clutter/loot merges into the 110 m interior tier.
   */
  private kvBuilding(cx: number, cz: number, w: number, d: number, floors: number, mat: string, color: number, doorSide: Side = "S", opts: { roof?: number; interior?: boolean } = {}) {
    this.kvBuildingCount++;
    const base = this.getHeight(cx, cz);
    const fy0 = base + 0.15;
    const fh = 3.3;
    const T = 0.35;
    this.footprints.push({ x: cx, z: cz, w, d, color, house: true });
    this.slab(cx, cz, fy0, w + 0.8, d + 0.8, "concrete", 0x8f8a7e);
    const wallRun = (x0: number, z0: number, x1: number, z1: number, y0: number, y1: number, withDoor: boolean) => {
      const alongX = Math.abs(x1 - x0) >= Math.abs(z1 - z0);
      const len = Math.hypot(x1 - x0, z1 - z0);
      const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2, my = (y0 + y1) / 2, hh = y1 - y0;
      if (!withDoor) {
        if (alongX) this.block(mat, mx, my, mz, len, hh, T, color);
        else this.block(mat, mx, my, mz, T, hh, len, color);
        return;
      }
      const dw = 1.8, dh = 2.5, s1 = (len - dw) / 2;
      if (alongX) {
        this.block(mat, x0 + s1 / 2, my, mz, s1, hh, T, color);
        this.block(mat, x1 - s1 / 2, my, mz, s1, hh, T, color);
        this.block(mat, mx, y0 + dh + (hh - dh) / 2, mz, dw, hh - dh, T, color);
      } else {
        this.block(mat, mx, my, z0 + s1 / 2, T, hh, s1, color);
        this.block(mat, mx, my, z1 - s1 / 2, T, hh, s1, color);
        this.block(mat, mx, y0 + dh + (hh - dh) / 2, mz, T, hh - dh, dw, color);
      }
    };
    for (let f = 0; f < floors; f++) {
      const y0 = fy0 + f * fh, y1 = y0 + fh;
      wallRun(cx - w / 2, cz + d / 2, cx + w / 2, cz + d / 2, y0, y1, f === 0 && doorSide === "S");
      wallRun(cx - w / 2, cz - d / 2, cx + w / 2, cz - d / 2, y0, y1, f === 0 && doorSide === "N");
      wallRun(cx + w / 2, cz - d / 2, cx + w / 2, cz + d / 2, y0, y1, f === 0 && doorSide === "E");
      wallRun(cx - w / 2, cz - d / 2, cx - w / 2, cz + d / 2, y0, y1, f === 0 && doorSide === "W");
      if (f < floors - 1) this.slab(cx, cz, y1, w + 0.4, d + 0.4, "concrete", 0x9a958a);
      const nWin = Math.max(2, Math.floor(w / 5));
      for (let i = 0; i < nWin; i++) {
        const wx = cx - w / 2 + ((i + 0.5) * w) / nWin;
        this.block("steel", wx, y0 + 1.95, cz + d / 2 + 0.04, 1.5, 1.1, 0.06, 0x2c3844, false);
        this.block("steel", wx, y0 + 1.95, cz - d / 2 - 0.04, 1.5, 1.1, 0.06, 0x2c3844, false);
      }
    }
    const topY = fy0 + floors * fh;
    // grime banding along the foundation + corner drainpipes
    this.block("concrete", cx, base + 0.3, cz, w + 0.64, 0.6, d + 0.64, 0x6e6759, false);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      this.dressInst("drainpipe", cx + sx * (w / 2 + 0.24), fy0, cz + sz * (d / 2 + 0.24), sx > 0 ? 0 : Math.PI, 1, topY - fy0, 1);
    }
    // doorway dressing: metal awning, security floodlight, tactical stencil plate
    {
      const [dx0, dz0, ox, oz] = doorSide === "S" ? [cx, cz + d / 2, 0, 1] : doorSide === "N" ? [cx, cz - d / 2, 0, -1] : doorSide === "E" ? [cx + w / 2, cz, 1, 0] : [cx - w / 2, cz, -1, 0];
      const alongX = oz !== 0;
      this.block("metal", dx0 + ox * 0.85, fy0 + 2.74, dz0 + oz * 0.85, alongX ? 3.4 : 1.7, 0.09, alongX ? 1.7 : 3.4, 0x70787e, false);
      this.block("steel", dx0 + (alongX ? -1.55 : ox * 1.55), fy0 + 1.35, dz0 + (alongX ? oz * 1.55 : -1.55), 0.11, 2.7, 0.11, 0x59616a, false);
      this.block("steel", dx0 + (alongX ? 1.55 : ox * 1.55), fy0 + 1.35, dz0 + (alongX ? oz * 1.55 : 1.55), 0.11, 2.7, 0.11, 0x59616a, false);
      this.block("metal", dx0 + ox * 0.28, fy0 + 2.6, dz0 + oz * 0.28, alongX ? 0.8 : 0.16, 0.18, alongX ? 0.16 : 0.8, 0x2e3236, false);
      this.block("metal", dx0 + ox * 0.42, fy0 + 2.48, dz0 + oz * 0.42, alongX ? 0.62 : 0.1, 0.1, alongX ? 0.1 : 0.62, 0xd8d3b8, false);
      const plate = this.stencilPlate(1.3, 0.65, ["01", "02", "A4", "H-3", "B-12", "07", "C-2", "19"][this.kvStencilN++ % 8]);
      plate.position.set(dx0 + (alongX ? 2.1 : ox * 0.2), fy0 + 1.55, dz0 + (alongX ? oz * 0.2 : 2.1));
      plate.rotation.y = doorSide === "S" ? 0 : doorSide === "N" ? Math.PI : doorSide === "E" ? Math.PI / 2 : -Math.PI / 2;
      this.group.add(plate);
    }
    this.slab(cx, cz, topY, w + 0.5, d + 0.5, "roof", opts.roof ?? 0x6e6a62);
    this.parapet(cx, cz, topY, w + 0.5, d + 0.5, 0.55, mat, color);
    this.block("metal", cx + w / 4, topY + 0.5, cz - d / 4, 1.6, 1.0, 1.6, 0x5a6068);
    this.dressRoof(cx, cz, topY, w + 0.5, d + 0.5, (((cx * 1000) | 0) * 31 + ((cz * 1000) | 0)) >>> 0, [
      { x0: cx + w / 4 - 1.1, x1: cx + w / 4 + 1.1, z0: cz - d / 4 - 1.1, z1: cz - d / 4 + 1.1 },
    ]);
    if (opts.interior) {
      const prevTier = this.curTier;
      this.curTier = "interiorDetailChunk";
      this.furnishOffice(cx, cz, w, d, fy0, doorSide);
      this.curTier = prevTier;
      this.dropLoot(cx, fy0, cz);
    }
    return { base, topY };
  }

  /** Register an elevator cab (its collider joins the spatial grid; XZ footprint is static). */
  private addElevator(x: number, z: number, floorTops: number[], opts?: ElevatorOpts) {
    const el = new Elevator(x, z, floorTops, opts);
    this.group.add(el.group);
    this.colliders.push(el.collider);
    this.elevators.push(el);
    return el;
  }

  /**
   * External elevator shaft tower: corner posts, per-floor ring beams, cable
   * and motor housing. The cab stops beside the host building's facade
   * windows; riders step out through them (vault) or the open west side.
   */
  private kvElevatorShaft(cx: number, cz: number, baseY: number, floorTops: number[]) {
    const topY = Math.max(...floorTops) + 3.4;
    const botY = Math.min(...floorTops) - 0.3;
    for (const [ox, oz] of [[-1.55, -1.55], [1.55, -1.55], [-1.55, 1.55], [1.55, 1.55]] as const) {
      this.block("steel", cx + ox, (botY + topY) / 2, cz + oz, 0.34, topY - botY, 0.34, 0x707b84);
    }
    for (const fy of floorTops) {
      const ry = fy + 2.7;
      this.block("steel", cx, ry, cz - 1.55, 3.4, 0.22, 0.22, 0x707b84, false);
      this.block("steel", cx, ry, cz + 1.55, 3.4, 0.22, 0.22, 0x707b84, false);
      this.block("steel", cx + 1.55, ry, cz, 0.22, 0.22, 3.4, 0x707b84, false);
    }
    this.block("steel", cx, topY + 0.15, cz, 3.8, 0.3, 3.8, 0x565e64);
    this.block("metal", cx, topY + 0.65, cz, 1.5, 0.75, 1.5, 0x3f4a54);
    const cable = new THREE.CylinderGeometry(0.06, 0.06, topY - botY, 6);
    cable.translate(cx, (botY + topY) / 2, cz);
    this.add("steel", paint(cable, 0x2c2c30));
    void baseY;
    return this.addElevator(cx, cz, floorTops);
  }

  /** apartBlock wrapper that counts toward the Krasnov building census. */
  private kvApart(cx: number, cz: number, W: number, D: number, floors: number, mat: string, tint: number, facade: Side, bridgeDoor?: { side: Side; floor: number }) {
    this.kvBuildingCount++;
    this.apartBlock(cx, cz, W, D, floors, mat, tint, facade, bridgeDoor);
  }

  /** apartBlock tower with a foundation pad and an external elevator shaft on its east face. */
  private kvTower(cx: number, cz: number, W: number, D: number, floors: number, mat: string, tint: number, facade: Side, bridgeDoor?: { side: Side; floor: number }) {
    this.kvPad(cx, cz, W, D);
    this.kvApart(cx, cz, W, D, floors, mat, tint, facade, bridgeDoor);
    const base = this.getHeight(cx, cz);
    const tops = Array.from({ length: floors }, (_, i) => base + 0.15 + i * 3.4);
    this.kvElevatorShaft(cx + W / 2 + 2.1, cz + D * 0.25, base, tops);
  }

  /** twoStoryHouse wrapper for the census. */
  private kvHouse(cx: number, cz: number, w: number, d: number, facade: Side, mat: string, tint: number) {
    this.kvBuildingCount++;
    this.twoStoryHouse(cx, cz, w, d, facade, mat, tint);
  }

  /** Side-wall Supply Crate: blue issue, every fifth cache is golden legendary. */
  private kvSupply(x: number, z: number, floorY?: number, yaw = 0) {
    const gold = this.supplyN++ % 5 === 4;
    this.lootCrate(x, z, gold, floorY, yaw);
  }

  /** Shoot-through chain-link perimeter run (delegates to the merged chainlinkRun system). */
  private kvChainFence(x0: number, z0: number, x1: number, z1: number) {
    this.chainlinkRun(x0, z0, x1, z1, 2.4);
  }

  /** Road-ribbon height: terrain-following, lifted onto bridge decks at crossings. */
  private kvDeckLift(x: number, z: number, y: number): number {
    for (const b of this.def.vehicleBridges!) {
      const deckY = this.bridgeDecks.get(`${b.x},${b.z}`);
      if (deckY === undefined) continue;
      const along = b.along === "x" ? x - b.x : z - b.z;
      const perp = b.along === "x" ? Math.abs(z - b.z) : Math.abs(x - b.x);
      const aHalf = b.span / 2 + 13;
      if (Math.abs(along) > aHalf || perp > b.width / 2 + 6) continue;
      const wa = 1 - smoothstep(b.span / 2 + 5, aHalf, Math.abs(along));
      const wp = 1 - smoothstep(b.width / 2 + 1.5, b.width / 2 + 6, perp);
      y = lerp(y, deckY + 0.12, Math.min(wa, wp));
    }
    return y;
  }

  /** One axis-aligned bridge: solid deck, piers, rails, approach ramps (or stairs). */
  private kvBridge(b: BridgeDef, ped: boolean) {
    const alongX = b.along === "x";
    const cx = b.x, cz = b.z;
    const at = (s: number) => ({ x: alongX ? cx + s : cx, z: alongX ? cz : cz + s });
    const eA = at(-(b.span / 2 + 7)), eB = at(b.span / 2 + 7);
    const hA = this.getHeight(eA.x, eA.z), hB = this.getHeight(eB.x, eB.z);
    const deckY = Math.max(hA, hB) + (ped ? 1.8 : 1.15);
    if (!ped) this.bridgeDecks.set(`${b.x},${b.z}`, deckY);
    const len = b.span + 14;
    const W = alongX ? len : b.width, D = alongX ? b.width : len;
    // deck structure + driving/walking surface (collider top = deckY)
    this.block("concrete", cx, deckY - 0.55, cz, W, 0.9, D, 0x8f8b82);
    this.block("asphalt", cx, deckY - 0.03, cz, W, 0.06, D, ped ? 0x7d7466 : 0x565a5e);
    // edge rails
    if (alongX) {
      this.railing(cx, cz - b.width / 2 + 0.12, deckY, "x", len, "steel", 0x7a8288, ped ? 1.05 : 0.55);
      this.railing(cx, cz + b.width / 2 - 0.12, deckY, "x", len, "steel", 0x7a8288, ped ? 1.05 : 0.55);
    } else {
      this.railing(cx - b.width / 2 + 0.12, cz, deckY, "z", len, "steel", 0x7a8288, ped ? 1.05 : 0.55);
      this.railing(cx + b.width / 2 - 0.12, cz, deckY, "z", len, "steel", 0x7a8288, ped ? 1.05 : 0.55);
    }
    // piers standing in the channel (clearance underneath between them)
    for (const s of [-b.span / 4, b.span / 4]) {
      const pp = at(s);
      const bedY = this.getHeight(pp.x, pp.z);
      const top = deckY - 0.9;
      if (top - bedY < 0.8) continue;
      const pw = alongX ? 2.6 : b.width - 1.5;
      const pd = alongX ? b.width - 1.5 : 2.6;
      this.block("concrete", pp.x, (bedY + top) / 2 - 0.5, pp.z, pw, top - bedY + 1, pd, 0x847e72);
    }
    // abutments under both deck ends
    for (const sgn of [-1, 1]) {
      const pp = at(sgn * (b.span / 2 + 2));
      const gy = this.getHeight(pp.x, pp.z);
      const top = deckY - 0.9;
      if (top - gy < 0.5) continue;
      const aw = alongX ? 4 : b.width + 0.6;
      const ad = alongX ? b.width + 0.6 : 4;
      this.block("concrete", pp.x, (gy + top) / 2 - 0.4, pp.z, aw, top - gy + 0.8, ad, 0x8a8478);
    }
    // approach ramps (vehicle) or stairs (pedestrian) meeting the banks
    const approach = (sOuter: number, sInner: number) => {
      const po = at(sOuter), pi = at(sInner);
      const yOuter = this.getHeight(po.x, po.z);
      // walkable ramp collider (axis-ordered)
      const uOuter = alongX ? po.x : po.z, uInner = alongX ? pi.x : pi.z;
      const loha = uOuter <= uInner;
      const lo = Math.min(uOuter, uInner), hi = Math.max(uOuter, uInner);
      const yLo = loha ? yOuter : deckY, yHi = loha ? deckY : yOuter;
      if (alongX) this.addRamp(lo, hi, cz - b.width / 2 + 0.4, cz + b.width / 2 - 0.4, yLo, yHi, "x");
      else this.addRamp(cx - b.width / 2 + 0.4, cx + b.width / 2 - 0.4, lo, hi, yLo, yHi, "z");
      this.kvSlopeBox("concrete", po.x, yOuter - 0.18, po.z, pi.x, deckY - 0.14, pi.z, b.width, 0.5, 0x8f8b82);
      if (ped && deckY - yOuter > 1.1) {
        const steps = 8;
        for (let i = 0; i < steps; i++) {
          const t = (i + 0.5) / steps;
          const sx = lerp(po.x, pi.x, t), sz = lerp(po.z, pi.z, t);
          const sy = lerp(yOuter, deckY, t);
          const sw = alongX ? len / steps / 2 + 0.4 : b.width;
          const sd = alongX ? b.width : len / steps / 2 + 0.4;
          this.block("concrete", sx, sy - 0.16, sz, sw, 0.32, sd, 0x9a958a, false);
        }
      }
    };
    approach(-(b.span / 2 + 7 + 11), -(b.span / 2 + 4));
    approach(b.span / 2 + 7 + 11, b.span / 2 + 4);
    // centre dashes painted on the deck (vehicle bridges)
    if (!ped) {
      for (let s = -b.span / 2 + 2; s <= b.span / 2 - 2; s += 6) {
        const pp = at(s);
        this.block("concrete", pp.x, deckY + 0.02, pp.z, alongX ? 2.2 : 0.32, 0.05, alongX ? 0.32 : 2.2, 0xd8d3c3, false);
      }
    }
  }

  /**
   * Asphalt ribbon along one road polyline. Geometry samples every ~2.5 m
   * (returned pts stay ~5 m for guard posts/dashes). Centre heights follow
   * terrain/decks with a light [0.25,0.5,0.25] grade smoothing so sample
   * steps never jerk; each edge vertex conforms UP to its own terrain
   * height so cross-slopes can never poke through the ribbon.
   */
  private kvRibbonLine(line: [number, number][], width: number, mat: THREE.Material, lift = 0.12): { x: number; z: number; y: number; dx: number; dz: number }[] {
    const pts: { x: number; z: number; y: number; dx: number; dz: number }[] = [];
    const geo: { x: number; z: number; y: number; dx: number; dz: number }[] = [];
    for (let i = 0; i < line.length - 1; i++) {
      const [ax, az] = line[i], [bx, bz] = line[i + 1];
      const segLen = Math.hypot(bx - ax, bz - az);
      if (segLen < 0.01) continue;
      const dx = (bx - ax) / segLen, dz = (bz - az) / segLen;
      const steps = Math.max(1, Math.round(segLen / 5));
      for (let k = i === 0 ? 0 : 1; k <= steps; k++) {
        const x = ax + (bx - ax) * (k / steps), z = az + (bz - az) * (k / steps);
        pts.push({ x, z, y: this.kvDeckLift(x, z, this.getHeight(x, z) + lift), dx, dz });
      }
      const gSteps = Math.max(steps, Math.round(segLen / 2.5));
      for (let k = i === 0 ? 0 : 1; k <= gSteps; k++) {
        const x = ax + (bx - ax) * (k / gSteps), z = az + (bz - az) * (k / gSteps);
        geo.push({ x, z, y: this.getHeight(x, z) + lift, dx, dz });
      }
    }
    if (pts.length < 2 || geo.length < 2) return pts;
    // grade smoothing along the geometry samples (two passes, ends clamped),
    // then clamp back above the terrain (lift-0.04) so smoothing a peak can
    // never bury the ribbon — it still floats ≥8 cm over the ground
    const ys = geo.map((g) => g.y);
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < geo.length; i++) {
        const y0 = ys[Math.max(0, i - 1)], y1 = ys[i], y2 = ys[Math.min(geo.length - 1, i + 1)];
        ys[i] = 0.25 * y0 + 0.5 * y1 + 0.25 * y2;
      }
    }
    for (let i = 0; i < geo.length; i++) {
      const g = geo[i];
      g.y = this.kvDeckLift(g.x, g.z, Math.max(ys[i], this.getHeight(g.x, g.z) + lift - 0.04));
    }
    const pos: number[] = [], uv: number[] = [], idx: number[] = [];
    geo.forEach((pt, i) => {
      const px = -pt.dz, pz = pt.dx;
      const ex1 = pt.x + (px * width) / 2, ez1 = pt.z + (pz * width) / 2;
      const ex2 = pt.x - (px * width) / 2, ez2 = pt.z - (pz * width) / 2;
      const ey1 = Math.max(pt.y, this.getHeight(ex1, ez1) + lift);
      const ey2 = Math.max(pt.y, this.getHeight(ex2, ez2) + lift);
      pos.push(ex1, ey1, ez1, ex2, ey2, ez2);
      uv.push(0, i * 0.35, 1, i * 0.35);
      if (i > 0) {
        const a = (i - 1) * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, mat);
    mesh.receiveShadow = true;
    this.group.add(mesh);
    return pts;
  }

  /** Ring highway + avenues: asphalt ribbons, instanced guardrail posts and lane dashes. */
  private kvRibbons() {
    // polygonOffset pulls the ribbon toward the camera in depth so it never
    // z-fights the terrain at distance or under sniper zoom
    const mat = new THREE.MeshLambertMaterial({ map: Tex.asphaltTexture(), polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
    const allPts: { x: number; z: number; y: number; dx: number; dz: number }[] = [];
    KRASNOV_ROAD_LINES.forEach((line, li) => {
      const seq = li === 0 ? [...line, line[0]] : line;
      // spurs/access tracks overlay a parent road at their junction: ride
      // 5 cm proud there so the overlap lens never flickers
      allPts.push(...this.kvRibbonLine(seq, 11, mat, li >= 3 ? 0.17 : 0.12));
    });
    // airfield runway strip + markings
    const rwyMat = new THREE.MeshLambertMaterial({ map: Tex.asphaltTexture(), color: 0x9aa0a4, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
    this.kvRibbonLine([[-390, -205], [-390, 125]], 24, rwyMat);
    for (let z = -196; z <= 116; z += 14) this.block("concrete", -390, this.getHeight(-390, z) + 0.18, z, 0.5, 0.05, 7, 0xdcd8cc, false);
    for (const zz of [-198, 118]) {
      for (let i = -3; i <= 3; i++) this.block("concrete", -390 + i * 3, this.getHeight(-390 + i * 3, zz) + 0.18, zz, 1.4, 0.05, 6, 0xdcd8cc, false);
    }
    // instanced guardrail posts (every ~5 m sample) + centre dashes (every ~10 m)
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const one = new THREE.Vector3(1, 1, 1);
    const pv = new THREE.Vector3();
    allPts.forEach((pt, i) => {
      const px = -pt.dz, pz = pt.dx;
      for (const sgn of [-1, 1]) {
        const gx = pt.x + px * 6.1 * sgn, gz = pt.z + pz * 6.1 * sgn;
        const gy = this.kvDeckLift(gx, gz, this.getHeight(gx, gz));
        if (gy < WATER_Y + 0.4) continue;
        pv.set(gx, gy + 0.37, gz);
        m4.compose(pv, q, one);
        this.propRegistry.addInstancedProp("guardPost", m4);
      }
      if (i % 2 === 0 && pt.y > WATER_Y + 0.4) {
        e.set(0, Math.atan2(pt.dx, pt.dz), 0);
        q.setFromEuler(e);
        pv.set(pt.x, pt.y + 0.03, pt.z);
        m4.compose(pv, q, one);
        this.propRegistry.addInstancedProp("dash", m4);
        q.identity();
      }
    });
  }

  /** Roadside cover + scattered ground loot along the Krasnov routes. */
  private kvScatter() {
    const rng = mulberry32(4711);
    for (const line of KRASNOV_ROAD_LINES) {
      let acc = 0;
      let next = 60 + rng() * 60;
      for (let i = 0; i < line.length - 1; i++) {
        const [ax, az] = line[i], [bx, bz] = line[i + 1];
        const segLen = Math.hypot(bx - ax, bz - az);
        const dx = (bx - ax) / segLen, dz = (bz - az) / segLen;
        for (let d = 4; d <= segLen; d += 4) {
          acc += 4;
          if (acc < next) continue;
          next = acc + 85 + rng() * 70;
          const x = ax + dx * d, z = az + dz * d;
          const sgn = rng() > 0.5 ? 1 : -1;
          const off = (10 + rng() * 9) * sgn;
          const cxp = x - dz * off, czp = z + dx * off;
          const gy = this.getHeight(cxp, czp);
          if (gy < -0.4 || this.isBlocked(cxp, czp, 1.6)) continue;
          if (rng() < 0.45) {
            this.coverWall(cxp, czp, Math.abs(dx) > Math.abs(dz) ? "z" : "x", 2.6 + rng() * 1.6, 1.1, "concrete", 0xa8a294);
          } else {
            this.block("wood", cxp, gy + 0.55, czp, 1.2, 1.1, 1.2, 0x6e5136);
            this.block("metal", cxp + 1.3, gy + 0.45, czp + 0.4, 1.0, 0.9, 1.0, 0x4a5560);
          }
          if (rng() < 0.3) this.lootCrate(cxp + 2.2, czp + 1.5);
        }
      }
    }
    for (let i = 0; i < 150; i++) {
      const line = KRASNOV_ROAD_LINES[Math.floor(rng() * KRASNOV_ROAD_LINES.length)];
      const seg = Math.floor(rng() * (line.length - 1));
      const [ax, az] = line[seg], [bx, bz] = line[seg + 1];
      const t = rng();
      const x = lerp(ax, bx, t) + (rng() - 0.5) * 30;
      const z = lerp(az, bz, t) + (rng() - 0.5) * 30;
      const gy = this.getHeight(x, z);
      if (gy < -0.4 || this.isBlocked(x, z, 1.4)) continue;
      this.dropLoot(x, gy, z);
    }
  }

  /** Foundation pad for buildings on POI-edge slopes. */
  private kvPad(cx: number, cz: number, w: number, d: number) {
    const gy = this.getHeight(cx, cz);
    this.block("concrete", cx, gy - 1.2, cz, w + 1, 2.8, d + 1, 0x8a8478);
    this.slab(cx, cz, gy + 0.22, w + 1.2, d + 1.2, "concrete", 0x8f8a7e);
    return gy;
  }

  /** Instanced container stacks (one draw call for the whole yard). */
  private kvContainers(cx: number, cz: number, cols: number, rows: number, seed: number) {
    const rng = mulberry32(seed);
    const palette = [0x9a4a38, 0x3f6d8e, 0x5a7a4a, 0xb08a3e, 0x707880, 0x7a4a72, 0x46606a].map((h) => new THREE.Color(h));
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const one = new THREE.Vector3(1, 1, 1);
    const pv = new THREE.Vector3();
    for (let i = 0; i < cols; i++) {
      for (let j = 0; j < rows; j++) {
        if (rng() < 0.16) continue;
        const x = cx + i * 7.4 + (rng() - 0.5) * 0.5;
        const z = cz + j * 4.6 + (rng() - 0.5) * 0.5;
        const gy = this.getHeight(x, z);
        if (gy < -0.6) continue;
        const tall = rng() < 0.38 ? 2 : 1;
        const yaw90 = rng() < 0.22;
        e.set(0, yaw90 ? Math.PI / 2 : 0, 0);
        q.setFromEuler(e);
        for (let lvl = 0; lvl < tall; lvl++) {
          pv.set(x, gy + 1.3 + lvl * 2.6, z);
          m4.compose(pv, q, one);
          this.propRegistry.addInstancedProp("container", m4, palette[Math.floor(rng() * palette.length)]);
        }
        const hw = yaw90 ? 1.3 : 3.1, hd = yaw90 ? 3.1 : 1.3;
        this.colliders.push({ t: "box", minX: x - hw, maxX: x + hw, minY: gy, maxY: gy + tall * 2.6, minZ: z - hd, maxZ: z + hd });
      }
    }
  }

  /* ------------------------------------------------ Krasnov POI builders */

  /* =======================================================================
   * KRASNOV VALLEY — 12 high-density POIs (rebuilt).
   * Every major building gets sprint-bash doors, long vaultable breakable
   * windows, walkable interiors, stairwells, accessible roofs and side-wall
   * Supply Crates (kvSupply: every 5th cache is golden legendary).
   * All geometry merges into chunk buckets; colliders register into the
   * spatial grid as usual.
   * ===================================================================== */

  /** Long horizontal vaultable window op (wider than winOp's 1.4 m). */
  private kvWin(at: number, y: number, w = 3.0): WallOp {
    return { at, w, y0: y + 0.75, y1: y + 2.45 };
  }

  /** A row of long windows along a wall centrline (offsets from wall centre). */
  private kvWinRow(y: number, from: number, to: number, step: number, w = 2.8): WallOp[] {
    const ops: WallOp[] = [];
    for (let a = from; a <= to + 0.01; a += step) ops.push(this.kvWin(a, y, w));
    return ops;
  }

  /** Double-leaf sprint-bash door op. */
  private kvDblDoor(at: number, y: number, steel = false): WallOp {
    return { at, w: 2.2, y0: y, y1: y + 2.45, double: true, steel };
  }

  /** Wide bare bay opening (loading doors, hangar mouths) — no leaf spawned. */
  private kvBay(at: number, y: number, w: number, h: number): WallOp {
    return { at, w, y0: y, y1: y + h, noDoor: true };
  }

  /* ---------------------------------------------------------- HYDRO DAM -- */
  private kvDam(p: { x: number; z: number }) {
    this.curChunk = "HYDRO DAM";
    const crestY = 34;
    const wallZ = p.z - 8;
    // gravity wall either side of the spillway notch (rel x -14..+14)
    this.block("concrete", p.x - 69.5, 19, wallZ, 111, 30, 9, 0x8f8b82);
    this.block("concrete", p.x + 69.5, 19, wallZ, 111, 30, 9, 0x8f8b82);
    // slanted downstream face: walkable ledges + buttress fins over the slope
    for (const ly of [23, 17, 11, 5.5]) {
      this.block("concrete", p.x - 67, ly - 0.4, wallZ + 5.9, 102, 0.8, 3.2, 0x847e72);
      this.block("concrete", p.x + 67, ly - 0.4, wallZ + 5.9, 102, 0.8, 3.2, 0x847e72);
    }
    for (const fx of [-100, -62, -30, 30, 62, 100]) {
      this.block("concrete", p.x + fx, 14, wallZ + 5.4, 3, 20, 2.2, 0x7d776b);
    }
    // spillway sill + chute down the south face to the plunge pool
    this.block("concrete", p.x, 28.1, wallZ + 2, 28, 4.2, 7, 0x847e72);
    this.kvSlopeBox("concrete", p.x, 30.2, wallZ + 4, p.x, 1.2, wallZ + 28, 22, 1.4, 0x8a8478);
    for (const sgn of [-1, 1]) {
      this.kvSlopeBox("concrete", p.x + sgn * 11.8, 31.4, wallZ + 4, p.x + sgn * 11.8, 2.4, wallZ + 28, 1.4, 3.4, 0x7d776b);
    }
    // crest roadway slab + parapets (gap at the west approach ramp)
    this.slab(p.x, wallZ, crestY + 0.1, 254, 10.5, "concrete", 0x96907f);
    this.railing(p.x - 104, wallZ + 5.1, crestY + 0.1, "x", 40, "steel", 0x7a8288, 0.7);
    this.railing(p.x - 7, wallZ + 5.1, crestY + 0.1, "x", 190, "steel", 0x7a8288, 0.7);
    this.railing(p.x, wallZ - 5.1, crestY + 0.1, "x", 250, "steel", 0x7a8288, 0.7);
    // west approach ramp up to a crest apron
    const gyA = this.getHeight(p.x - 78, p.z + 6);
    this.kvSlopeBox("concrete", p.x - 78, gyA - 0.2, p.z + 6, p.x - 77, crestY - 0.1, wallZ + 6.5, 9, 1.0, 0x8f8b82, true);
    this.block("concrete", p.x - 77, crestY - 0.5, wallZ + 7, 12, 1.0, 7, 0x8f8b82);
    this.block("concrete", p.x - 77, (gyA + crestY) / 2 - 1, wallZ + 8, 10, crestY - gyA, 5, 0x847e72);
    // crest barriers (jersey blocks) + lamp posts
    for (const bx of [-100, -58, -22, 22, 58, 100]) {
      this.kvBox("concrete", p.x + bx, crestY + 0.55, wallZ + 4.3, 5, 0.9, 0.6, 0x9a958a, 0);
    }
    for (const lx of [-90, -30, 30, 90]) {
      this.block("metal", p.x + lx, crestY + 2.4, wallZ + 0.4, 0.22, 4.6, 0.22, 0x4a5058, false);
      this.block("metal", p.x + lx, crestY + 4.75, wallZ + 0.4, 0.7, 0.22, 0.3, 0xd8d3c3, false);
    }
    // crest control house: door south, long windows, roof access, cache inside
    this.kvBuildingCount++;
    {
      const hx = p.x + 45, hz = wallZ, f0 = crestY + 0.1;
      this.outerWalls(hx, hz, f0, f0 + 4.4, 11, 7, 0.3, "plaster", 0xc9bfa8, {
        S: [doorOp(0, f0), this.kvWin(-3.4, f0, 2.6), this.kvWin(3.4, f0, 2.6)],
        N: [this.kvWin(-2.8, f0, 2.8), this.kvWin(2.8, f0, 2.8)],
        E: [winOp(0, f0)],
        W: [winOp(0, f0)],
      });
      this.slab(hx, hz, f0 + 4.4, 11, 7, "concrete", 0x8f8a7e);
      this.parapet(hx, hz, f0 + 4.4, 11, 7, 0.8, "concrete", 0x9a958a);
      this.block("wood", hx - 2.5, f0 + 0.5, hz, 3.4, 1.0, 0.9, 0x6e5136, false);
      this.ladder(hx + 5.5, hz, f0 - 0.1, f0 + 4.4, 1, 0);
      this.kvSupply(hx + 3.8, hz - 2.2, f0);
    }
    // animated waterfall sheet over the chute + plunge-pool mist
    const fc = document.createElement("canvas");
    fc.width = 128;
    fc.height = 256;
    const fg = fc.getContext("2d")!;
    const wrng = mulberry32(99);
    for (let i = 0; i < 120; i++) {
      const wx = wrng() * 128, ww = 1 + wrng() * 3.5, a = 0.15 + wrng() * 0.55;
      const grad = fg.createLinearGradient(0, 0, 0, 256);
      grad.addColorStop(0, `rgba(235,248,255,${a})`);
      grad.addColorStop(1, `rgba(185,222,245,${a * 0.7})`);
      fg.fillStyle = grad;
      fg.fillRect(wx, 0, ww, 256);
    }
    const fallsTex = new THREE.CanvasTexture(fc);
    fallsTex.wrapS = fallsTex.wrapT = THREE.RepeatWrapping;
    this.extraScrollTexs.push({ tex: fallsTex, speed: 1.35 });
    const top = new THREE.Vector3(p.x, 29.6, wallZ + 4.5);
    const bot = new THREE.Vector3(p.x, 1.0, wallZ + 27.5);
    const yAxis = top.clone().sub(bot).normalize();
    const xAxis = new THREE.Vector3(1, 0, 0);
    const zAxis = new THREE.Vector3().crossVectors(xAxis, yAxis).normalize();
    const fallsGeo = new THREE.PlaneGeometry(20, top.distanceTo(bot));
    fallsGeo.applyMatrix4(new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis).setPosition(top.clone().add(bot).multiplyScalar(0.5)));
    const fallsMesh = new THREE.Mesh(fallsGeo, new THREE.MeshBasicMaterial({ map: fallsTex, transparent: true, opacity: 0.92, depthWrite: false, side: THREE.DoubleSide }));
    fallsMesh.renderOrder = 4;
    this.group.add(fallsMesh);
    const mc = document.createElement("canvas");
    mc.width = mc.height = 64;
    const mg = mc.getContext("2d")!;
    const mgrad = mg.createRadialGradient(32, 32, 2, 32, 32, 32);
    mgrad.addColorStop(0, "rgba(255,255,255,0.9)");
    mgrad.addColorStop(1, "rgba(255,255,255,0)");
    mg.fillStyle = mgrad;
    mg.fillRect(0, 0, 64, 64);
    const mistTex = new THREE.CanvasTexture(mc);
    for (let i = 0; i < 6; i++) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: mistTex, transparent: true, opacity: 0.38, depthWrite: false }));
      const mx = p.x + (mulberry32(i * 7 + 3)() - 0.5) * 18;
      const mz = wallZ + 31 + (mulberry32(i * 13 + 5)() - 0.5) * 9;
      sp.position.set(mx, 1.8, mz);
      sp.scale.setScalar(9 + i * 1.4);
      this.group.add(sp);
      this.fallsMist.push({ s: sp, x: mx, y: 1.2, z: mz, p: (i * 0.37) % 1 });
    }
    // reservoir surface behind the wall + intake towers
    const lake = new THREE.Mesh(
      new THREE.PlaneGeometry(360, 140),
      new THREE.MeshLambertMaterial({ color: 0x2e5a74, transparent: true, opacity: 0.92 }),
    );
    lake.rotation.x = -Math.PI / 2;
    lake.position.set(p.x - 5, 25.5, p.z - 75);
    this.group.add(lake);
    for (const [ix, iz] of [[-60, -38], [50, -44]] as const) {
      const tx = p.x + ix, tz = p.z + iz;
      const tg = new THREE.CylinderGeometry(3, 3.4, 20, 12);
      tg.translate(tx, crestY - 7, tz);
      this.add("concrete", paint(tg, 0x8f8b82));
      this.colliders.push({ t: "cyl", x: tx, z: tz, r: 3.3, minY: 16, maxY: crestY + 3 });
      this.block("concrete", tx, crestY + 3.2, tz, 7.4, 0.5, 7.4, 0x7d776b);
      this.block("plaster", tx, crestY + 4.7, tz, 4.2, 2.6, 4.2, 0xc9bfa8);
      const cone = new THREE.ConeGeometry(3.6, 1.8, 4);
      cone.rotateY(Math.PI / 4);
      cone.translate(tx, crestY + 6.9, tz);
      this.add("roof", paint(cone, 0x6e6a62));
      const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.32, 8, 6), new THREE.MeshBasicMaterial({ color: 0xff2a1e }));
      beacon.position.set(tx, crestY + 8.1, tz);
      this.group.add(beacon);
      this.blinkers.push(beacon);
    }
    // powerhouse turbine hall on the east terrace
    this.kvBuildingCount++;
    {
      const hx = p.x + 122, hz = p.z + 26;
      const gy = this.kvPad(hx, hz, 36, 16);
      const f0 = gy + 0.22, f1 = f0 + 5, topY = f1 + 4;
      for (let i = 0; i < 2; i++) {
        const yB = i === 0 ? f0 : f1;
        const yT = yB + (i === 0 ? 5 : 4);
        const S: WallOp[] = i === 0
          ? [this.kvBay(-11, yB, 3.2, 3.6), this.kvBay(0, yB, 3.2, 3.6), this.kvBay(11, yB, 3.2, 3.6), this.kvWin(-5.5, yB, 2.4), this.kvWin(5.5, yB, 2.4), this.kvWin(-16, yB, 2.0), this.kvWin(16, yB, 2.0)]
          : this.kvWinRow(yB, -13.5, 13.5, 4.5, 2.8);
        const N: WallOp[] = i === 0 ? this.kvWinRow(yB, -15, 15, 5, 3.0) : this.kvWinRow(yB, -13.5, 13.5, 4.5, 2.8);
        const E: WallOp[] = i === 0 ? [doorOp(-2.5, yB, true), winOp(2.8, yB)] : [this.kvWin(0, yB, 3.4)];
        const W: WallOp[] = i === 0 ? [winOp(-2.8, yB), winOp(2.8, yB)] : [this.kvWin(0, yB, 3.4)];
        this.outerWalls(hx, hz, yB, yT, 36, 16, 0.35, "plaster", 0xc9bfa8, { S, N, E, W });
      }
      // gallery deck along the north wall + steel stair from the hall floor
      this.slab(hx, hz - 5.2, f1, 35, 4.6, "steel", 0x6a737c, [{ x0: -11.5, x1: -8.5, z0: -2.3, z1: 2.3 }]);
      this.railing(hx, hz - 2.9, f1, "x", 34, "steel", 0x8a9298, 1.0);
      this.buildStairs(hx - 16.5, hz - 5.2, 1.8, "x", 1, f0, f1, "steel", 0x707b84);
      // three turbine units + overhead crane rails/bridge
      for (const tx of [-12, 0, 12]) {
        this.block("metal", hx + tx, f0 + 0.7, hz, 4.6, 1.4, 3.4, 0x3f4a54);
        const turb = new THREE.CylinderGeometry(1.15, 1.15, 3.2, 12);
        turb.rotateX(Math.PI / 2);
        turb.translate(hx + tx, f0 + 2.2, hz);
        this.add("metal", paint(turb, 0x8a9298));
        this.colliders.push({ t: "box", minX: hx + tx - 2.3, maxX: hx + tx + 2.3, minY: f0, maxY: f0 + 3.3, minZ: hz - 1.7, maxZ: hz + 1.7 });
        this.kvPipe(hx + tx, f0 + 3.2, hz, hx + tx, f1 + 3.4, hz - 6.5, 0.55, 0x5a6068);
      }
      this.beam(hx - 17, f0 + 7.6, hz - 5, hx + 17, f0 + 7.6, hz - 5, 0.3, "steel", 0x565e64);
      this.beam(hx - 17, f0 + 7.6, hz + 5, hx + 17, f0 + 7.6, hz + 5, 0.3, "steel", 0x565e64);
      this.beam(hx, f0 + 7.9, hz - 5, hx, f0 + 7.9, hz + 5, 0.4, "steel", 0xb08a3e);
      this.block("metal", hx, f0 + 7.1, hz, 1.2, 0.9, 1.2, 0x3f4a54, false);
      this.slab(hx, hz, topY, 36, 16, "roof", 0x6e6a62);
      this.parapet(hx, hz, topY, 36, 16, 0.9, "concrete", 0x9a958a);
      this.ladder(hx + 18, hz + 4, f0 - 0.2, topY, 1, 0);
      this.crateStack(hx - 8, hz + 4);
      this.kvSupply(hx - 14, hz + 6.6);
      this.kvSupply(hx + 9, hz + 6.6, f0);
      this.dropLoot(hx + 3, f0, hz - 3);
    }
    // penstock pipes from the dam face into the hall roof
    this.kvPipe(p.x + 58, 26, wallZ + 4, p.x + 110, 15, p.z + 20, 1.6, 0x5a6068);
    this.kvPipe(p.x + 72, 26, wallZ + 4, p.x + 122, 15, p.z + 20, 1.6, 0x5a6068);
    this.kvPipe(p.x + 86, 26, wallZ + 4, p.x + 134, 15, p.z + 20, 1.6, 0x5a6068);
    // switchyard: gravel pad, transformers, gantry poles
    const swY = this.getHeight(p.x + 144, p.z + 34);
    this.slab(p.x + 144, p.z + 34, swY + 0.12, 30, 18, "concrete", 0x8f8a7e);
    for (let i = 0; i < 4; i++) {
      this.kvBox("metal", p.x + 134 + i * 7, swY + 1.3, p.z + 30, 3.4, 2.4, 2.2, 0x3f4a54, 0);
      this.block("metal", p.x + 134 + i * 7, swY + 2.9, p.z + 30, 0.5, 0.9, 0.5, 0x6a737c, false);
    }
    for (const px of [p.x + 130, p.x + 158]) {
      this.beam(px, swY, p.z + 40, px, swY + 8, p.z + 40, 0.35, "steel", 0x4c5357);
      this.beam(px - 1.6, swY + 7.4, p.z + 40, px + 1.6, swY + 7.4, p.z + 40, 0.22, "steel", 0x4c5357);
    }
    this.kvSupply(p.x - 120, wallZ + 3.4, crestY + 0.1);
    this.lootCrate(p.x + 32, wallZ, false, crestY + 0.1);
  }

  /* -------------------------------------------------------- GARRISON BASE -- */
  /** 32 m two-storey barracks: double doors, window rows, bunks, end stairs, roof. */
  private kvBarracks(cx: number, cz: number) {
    this.kvBuildingCount++;
    const gy = this.kvPad(cx, cz, 32, 11);
    const f0 = gy + 0.22;
    const f1 = f0 + 3.3;
    const topY = f1 + 3.3;
    for (let i = 0; i < 2; i++) {
      const yB = i === 0 ? f0 : f1;
      const yT = yB + 3.3;
      const longOps: WallOp[] = [
        this.kvDblDoor(-12, yB), this.kvDblDoor(12, yB),
        ...this.kvWinRow(yB, -6, 6, 4, 2.6),
      ];
      const endOps: WallOp[] = [this.kvWin(-2.6, yB, 2.2), this.kvWin(2.6, yB, 2.2)];
      this.outerWalls(cx, cz, yB, yT, 32, 11, 0.3, "concrete", 0xa8a294, { S: longOps, N: longOps, E: endOps, W: endOps });
      // corridor partition + bunk rows + lockers
      this.wallRun(cx, cz, yB, yT, "x", 30, 0.15, "plaster", 0xd8d0c0, [doorOp(-8, yB), doorOp(0, yB), doorOp(8, yB)]);
      for (let bx = -13.5; bx <= 13.5; bx += 2.7) {
        for (const sgn of [-1, 1]) {
          this.block("wood", cx + bx, yB + 0.32, cz + sgn * 4.1, 1.0, 0.55, 2.1, 0x6e5136, false);
          this.block("metal", cx + bx + 0.85, yB + 0.85, cz + sgn * 4.9, 0.7, 1.7, 0.5, 0x5a646c, false);
        }
      }
      {
        const prevTier = this.curTier;
        this.curTier = "interiorDetailChunk";
        this.furnishBarracksExtras(cx, cz, yB);
        this.curTier = prevTier;
      }
      if (i === 0) this.dropLoot(cx + 6, yB, cz);
    }
    // upper floor slab with stairwell hole (west end), stair flight + rails
    this.slab(cx, cz, f1, 32, 11, "concrete", 0x8f8a7e, [{ x0: -16, x1: -10, z0: 0.8, z1: 5.5 }]);
    this.buildStairs(cx - 15.6, cz + 3.2, 1.8, "x", 1, f0, f1, "concrete", 0x9a958a);
    this.railing(cx - 13, cz + 0.8, f1, "x", 6, "steel", 0x8a9298, 1.0);
    this.slab(cx, cz, topY, 32.4, 11.4, "roof", 0x6e6a62);
    this.parapet(cx, cz, topY, 32.4, 11.4, 0.9, "concrete", 0x9a958a);
    this.dressRoof(cx, cz, topY, 32.4, 11.4, 31337);
    this.ladder(cx + 16, cz, f0 - 0.2, topY, 1, 0);
    this.kvSupply(cx - 6, cz + 6.4);
    this.kvSupply(cx + 8, cz - 2, f1);
  }

  /** Open-leg guard tower: braced posts, glass cab, ladder, cap roof. */
  private kvGuardTower(x: number, z: number) {
    this.kvBuildingCount++;
    const gy = this.getHeight(x, z);
    const legTop = gy + 7;
    for (const [ox, oz] of [[-1.2, -1.2], [1.2, -1.2], [-1.2, 1.2], [1.2, 1.2]] as const) {
      this.block("steel", x + ox, gy + 3.5, z + oz, 0.24, 7, 0.24, 0x707b84);
    }
    for (const y0 of [gy + 1.2, gy + 4.2]) {
      this.beam(x - 1.2, y0, z - 1.2, x + 1.2, y0 + 2.4, z - 1.2, 0.1, "steel", 0x565e64);
      this.beam(x + 1.2, y0, z + 1.2, x - 1.2, y0 + 2.4, z + 1.2, 0.1, "steel", 0x565e64);
      this.beam(x - 1.2, y0, z + 1.2, x - 1.2, y0 + 2.4, z - 1.2, 0.1, "steel", 0x565e64);
    }
    this.slab(x, z, legTop, 3.4, 3.4, "steel", 0x6a737c);
    const cabOps: WallOp[] = [this.kvWin(0, legTop, 2.2)];
    this.outerWalls(x, z, legTop, legTop + 2.4, 3.2, 3.2, 0.22, "metal", 0x707b84, { S: cabOps, N: cabOps, E: cabOps, W: cabOps });
    this.slab(x, z, legTop + 2.4, 3.8, 3.8, "roof", 0x5a6068);
    const cap = new THREE.ConeGeometry(2.6, 1.1, 4);
    cap.rotateY(Math.PI / 4);
    cap.translate(x, legTop + 2.95, z);
    this.add("roof", paint(cap, 0x4c5357));
    this.colliders.push({ t: "cyl", x, z, r: 2.5, minY: legTop + 2.4, maxY: legTop + 3.5 });
    this.ladder(x + 1.62, z, gy - 0.1, legTop, 1, 0);
    this.dropLoot(x, legTop, z);
    this.sandbags(x + 3.2, z, false, 4);
  }

  private kvGarrison(p: { x: number; z: number }) {
    this.curChunk = "GARRISON BASE";
    const hx0 = p.x - 42, hx1 = p.x + 42, hz0 = p.z - 32, hz1 = p.z + 32;
    // shoot-through chain-link perimeter (south gate gap at rel x +18..+28)
    this.kvChainFence(hx0, hz0, hx1, hz0);
    this.kvChainFence(hx1, hz0, hx1, hz1);
    this.kvChainFence(hx1, hz1, p.x + 28, hz1);
    this.kvChainFence(p.x + 18, hz1, hx0, hz1);
    this.kvChainFence(hx0, hz1, hx0, hz0);
    // gate barrier blocks
    this.kvBox("concrete", p.x + 17.4, this.getHeight(p.x + 17.4, hz1) + 0.55, hz1, 0.7, 1.0, 2.6, 0x9a958a, 0);
    this.kvBox("concrete", p.x + 28.6, this.getHeight(p.x + 28.6, hz1) + 0.55, hz1, 0.7, 1.0, 2.6, 0x9a958a, 0);
    // four 32 m barracks in a 2x2 grid
    this.kvBarracks(p.x - 19, p.z - 14);
    this.kvBarracks(p.x + 19, p.z - 14);
    this.kvBarracks(p.x - 19, p.z + 14);
    this.kvBarracks(p.x + 19, p.z + 14);
    // HQ block centre
    this.kvBuilding(p.x + 1, p.z + 1, 18, 11, 2, "concrete", 0xb0aa9c, "S", { interior: true });
    this.kvSupply(p.x + 8, p.z + 8.2);
    // motor-pool garage (center strip, bays open south to the yard)
    this.kvBuildingCount++;
    {
      const gx = p.x - 26, gz = p.z;
      const gy = this.kvPad(gx, gz, 31, 14);
      const f0 = gy + 0.22;
      const bayOps = [this.kvBay(-9, f0, 3.4, 3.8), this.kvBay(0, f0, 3.4, 3.8), this.kvBay(9, f0, 3.4, 3.8)];
      this.outerWalls(gx, gz, f0, f0 + 4.6, 30, 13, 0.35, "metal", 0x8a9298, {
        N: bayOps,
        S: [...this.kvWinRow(f0, -10, 10, 5, 2.4)],
        E: [doorOp(-2.8, f0, true), winOp(2.8, f0)],
        W: [winOp(-3.5, f0), winOp(3.5, f0)],
      });
      this.slab(gx, gz, f0 + 4.6, 30.6, 13.6, "roof", 0x6e6a62);
      this.parapet(gx, gz, f0 + 4.6, 30.6, 13.6, 0.8, "concrete", 0x9a958a);
      for (const dx of [-9, 0, 9]) {
        this.block("steel", gx + dx, f0 + 4.0, gz + 6.1, 3.6, 0.7, 0.16, 0x707b84, false);
      }
      this.ladder(gx + 15, gz + 4, f0 - 0.2, f0 + 4.6, 1, 0);
      this.crateStack(gx - 10, gz - 2);
      this.crateStack(gx + 9, gz - 3);
      this.block("metal", gx + 2, f0 + 0.6, gz - 2, 5, 1.2, 1.6, 0x3f4a54, false);
      this.kvSupply(gx + 6, gz + 8.2);
      this.kvSupply(gx - 6, gz + 2, f0);
    }
    // radar dome (NE corner): equipment drum + annex entry + hemispherical radome
    this.kvBuildingCount++;
    {
      const rx = p.x + 31, rz = p.z - 26; // south enough to clear the east barracks corner
      const gy = this.getHeight(rx, rz);
      const drum = new THREE.CylinderGeometry(4.2, 4.5, 3.2, 14);
      drum.translate(rx, gy + 1.6, rz);
      this.add("concrete", paint(drum, 0xa8a294));
      this.colliders.push({ t: "cyl", x: rx, z: rz, r: 4.4, minY: gy - 0.3, maxY: gy + 3.2 });
      const dome = new THREE.SphereGeometry(4.2, 18, 9, 0, Math.PI * 2, 0, Math.PI / 2);
      dome.translate(rx, gy + 3.2, rz);
      this.add("plaster", paint(dome, 0xdcd8cc));
      this.colliders.push({ t: "cyl", x: rx, z: rz, r: 4.0, minY: gy + 3.2, maxY: gy + 6.4 });
      // annex entry hut on the south tangent (door faces away from the drum)
      const ax = rx, az = rz + 5.6;
      this.outerWalls(ax, az, gy, gy + 3.0, 3.6, 2.8, 0.25, "concrete", 0xa8a294, {
        S: [winOp(0, gy + 0.1)],
        N: [doorOp(0, gy + 0.1)],
        E: [], W: [],
      });
      this.slab(ax, az, gy + 3.0, 3.8, 3.0, "roof", 0x6e6a62);
      this.kvSupply(ax + 2.8, az + 1.8);
    }
    // guard towers on three corners
    this.kvGuardTower(p.x - 38, p.z - 28);
    this.kvGuardTower(p.x + 38, p.z - 28);
    this.kvGuardTower(p.x + 38, p.z + 28);
    // interior barricade lines + sandbag nests
    for (const [bx, bz, yaw] of [[-14, -24, 0.4], [12, 22, -0.3], [26, -4, 1.2], [-26, 4, 0.9]] as const) { // SW line shifted clear of the west barracks door
      for (let i = -1; i <= 1; i++) {
        this.kvBox("concrete", p.x + bx + Math.cos(yaw) * i * 2.4, this.getHeight(p.x + bx, p.z + bz) + 0.55, p.z + bz + Math.sin(yaw) * i * 2.4, 2.2, 1.0, 0.7, 0x9a958a, -yaw);
      }
    }
    this.sandbags(p.x - 12, p.z + 24, true, 6);
    this.sandbags(p.x + 16, p.z - 24, true, 6);
  }

  /* ------------------------------------------------------- QUARRY & MILL -- */
  private kvQuarry(p: { x: number; z: number }) {
    this.curChunk = "QUARRY";
    const base = this.getHeight(p.x, p.z);
    // terraced benches stepping down westward into the pit
    const bench = (cx: number, top: number, w: number, d: number, color: number) => {
      this.block("rock", cx, base + top / 2 - 0.4, p.z - 8, w, top + 0.8, d, color);
    };
    bench(p.x + 30, 6.4, 24, 34, 0x8a7a68);
    bench(p.x + 9, 4.2, 20, 34, 0x94826e);
    bench(p.x - 10, 2.2, 18, 34, 0x9c8a76);
    // haul ramp down the north face (proper ramp collider + slope visual)
    this.addRamp(p.x + 33, p.x + 40, p.z - 24, p.z + 10, base + 6.4, base + 0.2, "z");
    this.kvSlopeBox("rock", p.x + 36.5, base + 6.3, p.z - 24, p.x + 36.5, base + 0.3, p.z + 10, 7, 0.7, 0xa08a72);
    // ore-processing plant: steel frame, long windows, interior gallery + stairs
    this.kvBuildingCount++;
    {
      const hx = p.x - 14, hz = p.z + 10;
      const gy = this.kvPad(hx, hz, 26, 16);
      const f0 = gy + 0.22, f1 = f0 + 4.5, topY = f1 + 4;
      for (let i = 0; i < 2; i++) {
        const yB = i === 0 ? f0 : f1;
        const yT = yB + (i === 0 ? 4.5 : 4);
        const S: WallOp[] = i === 0
          ? [this.kvBay(-7, yB, 3.4, 3.8), this.kvBay(7, yB, 3.4, 3.8), doorOp(0, yB, true), this.kvWin(-12, yB, 2.0), this.kvWin(12, yB, 2.0)]
          : this.kvWinRow(yB, -10, 10, 5, 3.0);
        const N: WallOp[] = i === 0 ? this.kvWinRow(yB, -10, 10, 5, 3.0) : this.kvWinRow(yB, -10, 10, 5, 3.0);
        const E: WallOp[] = [winOp(-4, yB), winOp(4, yB)];
        const W: WallOp[] = i === 0 ? [doorOp(0, yB, true)] : [winOp(0, yB)];
        this.outerWalls(hx, hz, yB, yT, 26, 16, 0.35, "metal", 0x7d8894, { S, N, E, W });
      }
      // crusher + hopper + drive motors
      this.block("metal", hx - 4, f0 + 1.8, hz, 6, 3.6, 4.5, 0x4a5058);
      const hop = new THREE.ConeGeometry(2.6, 2.4, 4);
      hop.rotateY(Math.PI / 4);
      hop.rotateX(Math.PI);
      hop.translate(hx - 4, f0 + 5.2, hz);
      this.add("metal", paint(hop, 0x565e64));
      this.colliders.push({ t: "cyl", x: hx - 4, z: hz, r: 2.4, minY: f0 + 3.6, maxY: f0 + 6.4 });
      for (const mx of [3, 8]) {
        this.block("metal", hx + mx, f0 + 0.8, hz + 3, 2.6, 1.6, 2.0, 0x3f4a54);
        const mot = new THREE.CylinderGeometry(0.75, 0.75, 2.4, 10);
        mot.rotateZ(Math.PI / 2);
        mot.translate(hx + mx, f0 + 2.3, hz + 3);
        this.add("metal", paint(mot, 0x8a9298));
      }
      // upper gallery along the north wall + steel stair
      this.slab(hx, hz - 5.4, f1, 25, 4.4, "steel", 0x6a737c, [{ x0: 1.5, x1: 6, z0: -2.2, z1: 2.2 }]);
      this.railing(hx, hz - 3.2, f1, "x", 24, "steel", 0x8a9298, 1.0);
      this.buildStairs(hx + 10.5, hz - 5.4, 1.7, "x", -1, f0, f1, "steel", 0x707b84);
      this.slab(hx, hz, topY, 26.4, 16.4, "roof", 0x6e6a62);
      this.parapet(hx, hz, topY, 26.4, 16.4, 0.9, "concrete", 0x9a958a);
      this.ladder(hx - 13, hz + 5, f0 - 0.2, topY, -1, 0);
      this.crateStack(hx + 6, hz + 5);
      this.kvSupply(hx - 11, hz + 9.4);
      this.kvSupply(hx + 8, hz - 6, f1);
      this.dropLoot(hx - 8, f0, hz - 4);
    }
    // conveyor bridges: pit bench -> plant roof, plant -> silos (trestle legs)
    const conveyor = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
      this.kvSlopeBox("metal", ax, ay, az, bx, by, bz, 2.2, 1.8, 0x5a646c);
      const spans = 3;
      for (let i = 1; i < spans; i++) {
        const t = i / spans;
        const lx = lerp(ax, bx, t), ly = lerp(ay, by, t), lz = lerp(az, bz, t);
        const gnd = this.getHeight(lx, lz);
        const hgt = Math.max(1, ly - 1 - gnd);
        this.block("steel", lx - 0.8, gnd + hgt / 2, lz, 0.35, hgt, 0.35, 0x565e64);
        this.block("steel", lx + 0.8, gnd + hgt / 2, lz, 0.35, hgt, 0.35, 0x565e64);
      }
    };
    conveyor(p.x + 18, base + 7.4, p.z - 4, p.x - 3, base + 10.2, p.z + 8);
    conveyor(p.x - 22, base + 10.2, p.z + 8, p.x - 34, base + 11.4, p.z - 6);
    // gravel silos (x3) with cone caps + ladders
    for (const sz of [-14, -2, 10]) {
      this.kvBuildingCount++;
      const sx = p.x - 36, szz = p.z + sz + 4;
      const gy = this.getHeight(sx, szz);
      const bod = new THREE.CylinderGeometry(3.2, 3.2, 10, 14);
      bod.translate(sx, gy + 5, szz);
      this.add("metal", paint(bod, 0x9aa4ac));
      this.colliders.push({ t: "cyl", x: sx, z: szz, r: 3.3, minY: gy - 0.3, maxY: gy + 10 });
      this.block("metal", sx, gy + 10.02, szz, 6.6, 0.3, 6.6, 0x8a9298);
      const cap = new THREE.ConeGeometry(1.7, 1.3, 14);
      cap.translate(sx, gy + 10.85, szz);
      this.add("roof", paint(cap, 0x6e6a62));
      this.colliders.push({ t: "cyl", x: sx, z: szz, r: 1.5, minY: gy + 10.1, maxY: gy + 11.5 });
      this.ladder(sx + 3.2, szz, gy - 0.1, gy + 10.17, 1, 0);
      this.block("metal", sx + 3.4, gy + 1.4, szz, 0.5, 2.8, 1.4, 0x4a5058, false);
    }
    this.kvSupply(p.x - 31, p.z + 6);
    // weighbridge office shed + ore piles + wheel loader prop blocks
    this.shed(p.x + 16, p.z + 22, 7, 5, "W", "metal", 0x8a9298, 0x5a6068);
    this.kvBuildingCount++;
    this.kvSupply(p.x + 12.6, p.z + 22);
    for (const [ox, oz, r] of [[-2, -16, 4.5], [14, 16, 3.5], [-30, 22, 5]] as const) {
      const pile = new THREE.ConeGeometry(r, r * 0.55, 10);
      pile.translate(p.x + ox, this.getHeight(p.x + ox, p.z + oz) + r * 0.26, p.z + oz);
      this.add("rock", paint(pile, 0x9c8a76));
      this.colliders.push({ t: "cyl", x: p.x + ox, z: p.z + oz, r: r * 0.8, minY: base - 1, maxY: base + r * 0.5 });
    }
    this.sandbags(p.x + 4, p.z + 20, true, 5);
  }

  /* ------------------------------------------------------------ AIRFIELD -- */
  /** 28 m ATC tower: interior elevator shaft + exterior ladder + glass deck. */
  private kvAtcTower(cx: number, cz: number) {
    this.kvBuildingCount++;
    const gy = this.kvPad(cx, cz, 7, 7);
    const f0 = gy + 0.22;
    const fh = 4;
    const bands = 7;
    const topY = f0 + fh * bands;
    for (let i = 0; i < bands; i++) {
      const yB = f0 + i * fh;
      const yT = yB + fh;
      const deck = i === bands - 1;
      const sideOps: WallOp[] = deck
        ? [this.kvWin(0, yB, 4.4)]
        : [winOp(0, yB)];
      const S: WallOp[] = i === 0 ? [doorOp(0, yB), winOp(-1.9, yB), winOp(1.9, yB)] : sideOps;
      this.outerWalls(cx, cz, yB, yT, 6, 6, 0.3, "concrete", deck ? 0x9aa4ac : 0xb5b0a2, { S, N: sideOps, E: sideOps, W: sideOps });
      if (i > 0) {
        this.slab(cx, cz, yB, 6, 6, "concrete", 0x8f8a7e, [{ x0: -0.2, x1: 2.9, z0: -1.5, z1: 1.5 }]);
      }
    }
    this.slab(cx, cz, topY, 6.4, 6.4, "roof", 0x6e6a62);
    this.parapet(cx, cz, topY, 6.4, 6.4, 0.8, "concrete", 0x9a958a);
    const stops = Array.from({ length: bands }, (_, i) => f0 + i * fh);
    this.addElevator(cx + 1.35, cz, stops, { width: 2.4, depth: 2.8, speed: 3.0, dwell: 1.1 });
    this.ladder(cx + 3.05, cz, f0 - 0.2, topY, 1, 0);
    // roof beacon + whip antennas
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.28, 8, 6), new THREE.MeshBasicMaterial({ color: 0xff2a1e }));
    beacon.position.set(cx, topY + 1.4, cz);
    this.group.add(beacon);
    this.blinkers.push(beacon);
    this.block("metal", cx, topY + 0.7, cz, 0.08, 1.4, 0.08, 0x2c2c30, false);
    this.dropLoot(cx - 1.6, f0 + (bands - 1) * fh, cz - 1.6);
    this.kvSupply(cx - 1.8, cz - 4.6);
  }

  /** Arched hangar: stepped gables + stepped arch roof, catwalk, big door. */
  private kvHangar(cx: number, cz: number, openDoor: boolean) {
    this.kvBuildingCount++;
    const gy = this.kvPad(cx, cz, 23, 19);
    const f0 = gy + 0.22;
    const mat = "metal";
    const tint = 0x8d99a2;
    const sideWins = [winOp(-5, f0 + 0.4), winOp(0, f0 + 0.4), winOp(5, f0 + 0.4)];
    this.wallRun(cx - 11, cz, f0, f0 + 4.2, "z", 18, 0.3, mat, tint, sideWins, 1);
    this.wallRun(cx + 11, cz, f0, f0 + 4.2, "z", 18, 0.3, mat, tint, sideWins, -1);
    // gables: stepped boxes; door pierces the south gable bottom tier
    const gable = (gz: number, withDoor: boolean) => {
      if (withDoor) {
        this.block(mat, cx - 7.5, f0 + 2.1, gz, 7, 4.2, 0.3, tint);
        this.block(mat, cx + 7.5, f0 + 2.1, gz, 7, 4.2, 0.3, tint);
        this.block(mat, cx, f0 + 3.9, gz, 8, 0.6, 0.3, tint);
        if (!openDoor) {
          this.block("steel", cx, f0 + 1.8, gz, 8, 3.6, 0.18, 0x707b84);
          this.block("steel", cx - 4.1, f0 + 1.8, gz + 0.3, 0.25, 3.6, 0.25, 0x4c5357, false);
          this.block("steel", cx + 4.1, f0 + 1.8, gz + 0.3, 0.25, 3.6, 0.25, 0x4c5357, false);
        } else {
          this.block("steel", cx, f0 + 3.95, gz + 1.1, 8, 0.7, 0.18, 0x707b84, false);
        }
      } else {
        this.block(mat, cx, f0 + 2.1, gz, 22, 4.2, 0.3, tint);
      }
      this.block(mat, cx, f0 + 5.15, gz, 13.6, 1.9, 0.3, tint);
      this.block(mat, cx, f0 + 7.05, gz, 9.2, 1.9, 0.3, tint);
      this.block(mat, cx, f0 + 8.95, gz, 5.0, 1.9, 0.3, tint);
    };
    gable(cz - 9, true);
    gable(cz + 9, false);
    // stepped arch roof slabs
    for (let s = -2; s <= 2; s++) {
      const top = f0 + 4.2 + (2 - Math.abs(s)) * 1.9;
      this.block("roof", cx + s * 4.4, top - 0.3, cz, s === 0 ? 9.2 : 4.8, 0.6, 18.8, 0x77828b);
    }
    // catwalk along the west wall + stair
    this.block("steel", cx - 9.9, f0 + 3.85, cz + 4.2, 2.2, 0.18, 9.4, 0x6a737c);
    this.railing(cx - 8.8, cz + 4.2, f0 + 3.94, "z", 9.2, "steel", 0x8a9298, 1.0);
    this.buildStairs(cx - 9.9, cz - 6.5, 1.8, "z", 1, f0, f0 + 3.94, "steel", 0x707b84);
    this.ladder(cx + 11, cz + 8.6, f0 - 0.2, f0 + 4.2, 1, 0);
    this.crateStack(cx + 6, cz - 5);
    this.crateStack(cx - 5, cz + 6);
    this.dropLoot(cx + 2, f0, cz + 3);
    this.kvSupply(cx + 12.4, cz - 3);
  }

  /** Walk-through crashed twin-engine transport on the grass west of the apron. */
  private kvJet(jx: number, jz: number) {
    this.kvBuildingCount++;
    const base = this.getHeight(jx, jz);
    const yC = base + 2.0;
    const shell = 0xc9ced1;
    const seg = (x0: number, x1: number, r0: number, r1: number, dy = 0) => {
      const len = x1 - x0;
      const g = new THREE.CylinderGeometry(r1, r0, len, 14, 1, false);
      g.rotateZ(Math.PI / 2);
      g.translate(jx + (x0 + x1) / 2, yC + dy, jz);
      this.add("metal", paint(g, shell));
    };
    seg(-13.5, -9, 1.0, 2.0); // nose cone
    seg(-9, 3, 2.0, 2.0); // main tube
    seg(4.3, 13.5, 1.2, 2.0, 0.5); // tail tube, upswept after the break
    // tail fin + stabilizers
    this.kvBox("metal", jx + 11, yC + 3.0, jz, 3.6, 3.4, 0.3, 0xb04a38, 0);
    this.kvBox("metal", jx + 12.4, yC + 1.4, jz - 2.4, 2.6, 0.25, 2.6, 0xaab2b6, 0.15);
    this.kvBox("metal", jx + 12.4, yC + 1.4, jz + 2.4, 2.6, 0.25, 2.6, 0xaab2b6, -0.15);
    // window cheatlines (visual)
    for (const sgn of [-1, 1]) {
      this.block("metal", jx - 3, yC + 0.35, jz + sgn * 2.02, 9, 0.55, 0.08, 0x2c3844, false);
      this.block("metal", jx + 8, yC + 0.9, jz + sgn * 1.55, 4.5, 0.5, 0.08, 0x2c3844, false);
    }
    // interior floor planks (broken at the fuselage break)
    this.block("wood", jx - 4, base + 0.95, jz, 14, 0.18, 3.2, 0x8a6f4d);
    this.block("wood", jx + 8.4, base + 1.35, jz, 8.4, 0.18, 2.4, 0x8a6f4d);
    // side wall colliders with door/break gaps + invisible roof-arc collider
    const wallSeg = (x0: number, x1: number, sgn: number, top = 3.4) => {
      this.colliders.push({ t: "box", minX: jx + x0, maxX: jx + x1, minY: base, maxY: base + top, minZ: jz + sgn * 1.85 - 0.12, maxZ: jz + sgn * 1.85 + 0.12 });
    };
    for (const sgn of [-1, 1]) {
      wallSeg(-11, -2.2, sgn);
      wallSeg(-0.8, 3, sgn);
      wallSeg(4.3, 12.4, sgn, 3.0);
    }
    this.colliders.push({ t: "box", minX: jx - 11, maxX: jx + 12.4, minY: base + 3.1, maxY: base + 3.9, minZ: jz - 1.6, maxZ: jz + 1.6 });
    // cockpit bulkhead (half height) + broken glass you can vault through
    this.block("metal", jx - 10.6, base + 0.8, jz, 0.25, 1.6, 3.0, 0x9aa4ac);
    this.addGlass(jx - 10.6, base + 2.5, jz, 3.0, 1.7, "z");
    this.block("metal", jx - 11.8, base + 1.5, jz - 0.9, 1.4, 1.1, 1.2, 0x5a4a3a, false);
    this.block("metal", jx - 11.8, base + 1.5, jz + 0.9, 1.4, 1.1, 1.2, 0x5a4a3a, false);
    // drooped south wing (broken), north stub, engines
    this.kvSlopeBox("metal", jx - 1, yC + 0.2, jz + 1.8, jx - 1, base + 0.7, jz + 6.8, 6.5, 0.35, 0xb8bfc4);
    this.kvBox("metal", jx - 1.5, base + 0.25, jz + 9.2, 5.5, 0.3, 4.4, 0xaab2b6, 0.4);
    this.kvSlopeBox("metal", jx - 1, yC + 0.2, jz - 1.8, jx - 1, base + 1.2, jz - 4.6, 6.5, 0.35, 0xb8bfc4);
    const eng = (x: number, y: number, z: number, yaw = 0) => {
      const g = new THREE.CylinderGeometry(0.85, 0.85, 2.8, 12);
      g.rotateZ(Math.PI / 2);
      g.rotateY(yaw);
      g.translate(x, y, z);
      this.add("metal", paint(g, 0x707b84));
      this.colliders.push({ t: "cyl", x, z, r: 1.0, minY: y - 0.9, maxY: y + 0.9 });
    };
    eng(jx - 2.2, base + 1.1, jz + 4.4);
    eng(jx + 3.2, base + 1.0, jz - 4.0);
    eng(jx + 5.5, base + 0.95, jz + 8.5, 0.7);
    // cargo inside: crates, netted pallet, loose seats
    this.crateStack(jx - 6, jz);
    this.kvSupply(jx + 1.2, jz + 1.2, base + 1.05);
    this.dropLoot(jx + 8, base + 1.45, jz);
    this.block("wood", jx + 5.5, base + 1.9, jz - 0.6, 2.2, 0.9, 1.4, 0x6e5136, false);
  }

  private kvAirfield(p: { x: number; z: number }) {
    this.curChunk = "AIRFIELD";
    const base = this.getHeight(p.x, p.z);
    // runway ribbon along z + threshold stripes + centreline + edge lights
    this.slab(p.x - 6, p.z, base + 0.06, 26, 212, "concrete", 0x3a3d40);
    for (const ez of [-96, 96]) {
      for (let i = 0; i < 8; i++) {
        this.block("concrete", p.x - 6 - 10.5 + i * 3, base + 0.1, p.z + ez, 1.4, 0.05, 9, 0xe8e4da, false);
      }
    }
    for (let dz = -84; dz <= 84; dz += 14) {
      this.block("concrete", p.x - 6, base + 0.1, p.z + dz, 0.55, 0.05, 6.5, 0xe8e4da, false);
    }
    for (let dz = -99; dz <= 99; dz += 18) {
      for (const sgn of [-1, 1]) {
        this.block("metal", p.x - 6 + sgn * 13.8, base + 0.45, p.z + dz, 0.4, 0.7, 0.4, 0xd8d3c3, false);
      }
    }
    // apron + taxiway ties
    this.slab(p.x + 36, p.z + 4, base + 0.14, 58, 86, "concrete", 0x8a867c);
    this.slab(p.x + 12, p.z - 20, base + 0.1, 22, 10, "concrete", 0x7d776b);
    this.slab(p.x + 12, p.z + 30, base + 0.1, 22, 10, "concrete", 0x7d776b);
    // ATC tower NE of the apron + three hangars along its east edge
    this.kvAtcTower(p.x + 30, p.z - 30);
    this.kvHangar(p.x + 42, p.z - 26, true);
    this.kvHangar(p.x + 42, p.z + 2, false);
    this.kvHangar(p.x + 42, p.z + 30, false);
    // crashed transport west of the apron + fire-scarred grass marks
    this.kvJet(p.x + 14, p.z + 16);
    const scar = new THREE.CylinderGeometry(7, 7, 0.08, 12);
    scar.translate(p.x + 24, base + 0.05, p.z + 20);
    this.add("rock", paint(scar, 0x3a3630));
    // fuel drums cluster + windsock mast
    for (const [dx, dz] of [[-2, -12], [0, -10.5], [-1.2, -8.2]] as const) {
      const drum = new THREE.CylinderGeometry(0.55, 0.55, 1.3, 10);
      drum.translate(p.x + 52 + dx, base + 0.65, p.z + 44 + dz);
      this.add("metal", paint(drum, 0x9a4a38));
      this.colliders.push({ t: "cyl", x: p.x + 52 + dx, z: p.z + 44 + dz, r: 0.65, minY: base, maxY: base + 1.3 });
    }
    this.block("steel", p.x - 24, base + 4.5, p.z - 44, 0.18, 9, 0.18, 0x707b84, false);
    this.kvBox("plaster", p.x - 23.2, base + 8.6, p.z - 44, 1.9, 0.55, 0.5, 0xc46a3a, 0.5, false);
    this.kvSupply(p.x + 52, p.z + 46);
    this.lootCrate(p.x + 20, p.z - 34);
  }

  /* ---------------------------------------------------------- MEGA DEPOT -- */
  private kvDepot(p: { x: number; z: number }) {
    this.curChunk = "MEGA DEPOT";
    this.kvBuildingCount++;
    const cx = p.x - 4, cz = p.z + 2;
    const gy = this.kvPad(cx, cz, 66, 43);
    const f0 = gy + 0.22;
    const f1 = f0 + 4.5, topY = f1 + 4.5;
    // ground band: storefront south, loading docks north
    {
      const S: WallOp[] = [
        this.kvDblDoor(-16, f0), this.kvDblDoor(16, f0),
        ...this.kvWinRow(f0, -24, 24, 12, 3.4),
      ];
      const N: WallOp[] = [
        this.kvBay(-18, f0 + 0.9, 3.8, 3.3), this.kvBay(-6, f0 + 0.9, 3.8, 3.3),
        this.kvBay(6, f0 + 0.9, 3.8, 3.3), this.kvBay(18, f0 + 0.9, 3.8, 3.3),
        doorOp(0, f0, true),
      ];
      const E: WallOp[] = [winOp(-8, f0), winOp(0, f0), winOp(8, f0)];
      const W: WallOp[] = [this.kvWin(-8, f0, 3.0), this.kvWin(8, f0, 3.0)];
      this.outerWalls(cx, cz, f0, f1, 65, 42, 0.4, "metal", 0x9aa4ac, { S, N, E, W });
    }
    // clerestory band
    {
      const S = this.kvWinRow(f1, -27, 27, 6, 3.6);
      const N = this.kvWinRow(f1, -27, 27, 6, 3.6);
      const E = this.kvWinRow(f1, -12, 12, 6, 3.2);
      const W = this.kvWinRow(f1, -12, 12, 6, 3.2);
      this.outerWalls(cx, cz, f1, topY, 65, 42, 0.4, "metal", 0x8d99a2, { S, N, E, W });
    }
    // roof with four drop-through skylights (breakable horizontal panes)
    const skyHoles = [
      { x0: -19, x1: -13, z0: -11, z1: -7 },
      { x0: 13, x1: 19, z0: -11, z1: -7 },
      { x0: -19, x1: -13, z0: 7, z1: 11 },
      { x0: 13, x1: 19, z0: 7, z1: 11 },
    ];
    this.slab(cx, cz, topY, 65.8, 42.8, "roof", 0x6e6a62, skyHoles);
    this.parapet(cx, cz, topY, 65.8, 42.8, 0.7, "concrete", 0x9a958a);
    for (const h of skyHoles) {
      const mx = cx + (h.x0 + h.x1) / 2, mz = cz + (h.z0 + h.z1) / 2;
      const pw = h.x1 - h.x0, pd = h.z1 - h.z0;
      this.addGlass(mx, topY + 0.42, mz, pw, pd, "x", 0.25);
      const pane = this.glass[this.glass.length - 1];
      pane.rx = -Math.PI / 2;
      // curb rim around the opening
      this.block("metal", mx, topY + 0.18, mz - pd / 2 - 0.15, pw + 0.6, 0.36, 0.3, 0x707b84, false);
      this.block("metal", mx, topY + 0.18, mz + pd / 2 + 0.15, pw + 0.6, 0.36, 0.3, 0x707b84, false);
      this.block("metal", mx - pw / 2 - 0.15, topY + 0.18, mz, 0.3, 0.36, pd, 0x707b84, false);
      this.block("metal", mx + pw / 2 + 0.15, topY + 0.18, mz, 0.3, 0.36, pd, 0x707b84, false);
    }
    this.dressRoof(cx, cz, topY, 65.8, 42.8, 777001, skyHoles.map((h) => ({ x0: cx + h.x0, x1: cx + h.x1, z0: cz + h.z0, z1: cz + h.z1 })));
    // six steel pallet-racking rows (posts collide; shelves/cargo visual)
    const rng = mulberry32(4242);
    const cargoCols = [0x9a6a44, 0x707880, 0x5a7a4a, 0xb08a3e, 0x8a5a48, 0x46606a];
    for (const rz of [-15, -9, -3, 3, 9, 15]) {
      for (let px = -22; px <= 22; px += 5.5) {
        for (const sgn of [-1, 1]) {
          this.block("steel", cx + px, f0 + 2.1, cz + rz + sgn * 0.55, 0.16, 4.2, 0.16, 0x707b84);
        }
      }
      for (const sy of [1.4, 2.8, 4.15]) {
        this.block("metal", cx, f0 + sy, cz + rz, 45, 0.1, 1.25, 0x565e64, false);
        for (let bx = -21; bx <= 21; bx += 3.1) {
          if (rng() < 0.25) continue;
          this.block("wood", cx + bx + (rng() - 0.5), f0 + sy + 0.55, cz + rz + (rng() - 0.5) * 0.4, 1.7, 1.0, 1.0, cargoCols[Math.floor(rng() * cargoCols.length)], false);
        }
      }
    }
    {
      const prevTier = this.curTier;
      this.curTier = "interiorDetailChunk";
      this.furnishWarehouse(cx, cz, f0);
      this.curTier = prevTier;
    }
    // mezzanine office (west end) overlooking the floor + stair
    this.slab(cx - 25.5, cz, f1, 13, 40, "concrete", 0x8f8a7e, [{ x0: 3.5, x1: 6.5, z0: -13, z1: -11 }]);
    this.railing(cx - 19, cz - 16.5, f1, "z", 7, "steel", 0x8a9298, 1.0);
    this.railing(cx - 19, cz + 4.5, f1, "z", 31, "steel", 0x8a9298, 1.0);
    this.buildStairs(cx - 15.5, cz - 12, 1.9, "x", -1, f0, f1, "concrete", 0x9a958a);
    // glass office front on the mezzanine edge
    for (let gz = -16; gz <= 16; gz += 8) {
      this.addGlass(cx - 19, f1 + 1.7, cz + gz, 7.6, 2.4, "z");
    }
    this.block("metal", cx - 28, f1 + 0.55, cz - 6, 4.5, 1.1, 1.6, 0x3f4a54, false);
    this.block("metal", cx - 28, f1 + 0.55, cz + 4, 4.5, 1.1, 1.6, 0x3f4a54, false);
    this.dropLoot(cx - 28, f1, cz - 1);
    // under-mezzanine storage + checkout kiosks by the entrance
    this.crateStack(cx - 27, cz + 12);
    this.crateStack(cx - 24, cz - 14);
    for (const kx of [-16, 16]) {
      this.block("metal", cx + kx, f0 + 0.6, cz + 16, 4, 1.2, 1.6, 0x565e64);
    }
    // loading dock decks + rolled-up door panels on the rear (bay) wall: the
    // rear wall line is cz + 21, so decks sit at cz + 23.4 in front of the four
    // raised rear bays — never across the storefront double doors (cz - 21).
    for (const dx of [-18, -6, 6, 18]) {
      this.slab(cx + dx, cz + 23.4, f0 + 0.9, 5.4, 4.6, "concrete", 0x8f8a7e);
      this.block("steel", cx + dx, f0 + 4.35, cz + 20.8, 4.0, 0.8, 0.16, 0x707b84, false);
      this.block("concrete", cx + dx + 2.6, f0 + 0.45, cz + 25.4, 0.5, 0.9, 0.5, 0x9a958a, false);
      this.block("concrete", cx + dx - 2.6, f0 + 0.45, cz + 25.4, 0.5, 0.9, 0.5, 0x9a958a, false);
    }
    this.ladder(cx + 32.6, cz + 10, f0 - 0.2, topY, 1, 0);
    this.ladder(cx - 32.6, cz - 10, f0 - 0.2, topY, -1, 0);
    for (const sx of [-24, -8, 8, 24]) this.kvSupply(cx + sx, cz + 22.4);
    this.kvSupply(cx - 40, cz + 8);
    this.kvSupply(cx + 22, cz - 14, f0);
    this.kvSupply(cx + 4, cz + 6, f0);
    this.dropLoot(cx + 10, f0, cz - 18);
  }

  /* ------------------------------------------------------- BROADCAST HILL -- */
  private kvBroadcast(p: { x: number; z: number }) {
    this.curChunk = "BROADCAST HILL";
    const cx = p.x + 4, cz = p.z + 4;
    const gy = this.kvPad(cx, cz, 27, 17);
    const f0 = gy + 0.22;
    const f1 = f0 + 3.6, topY = f1 + 3.4;
    this.kvBuildingCount++;
    // two-storey studio shell
    {
      const S0: WallOp[] = [this.kvDblDoor(0, f0), ...this.kvWinRow(f0, -10, -5, 5, 2.8), ...this.kvWinRow(f0, 5, 10, 5, 2.8)];
      const S1 = this.kvWinRow(f1, -10, 10, 5, 2.8);
      const N0 = this.kvWinRow(f0, -10, 10, 5, 2.8);
      const E0: WallOp[] = [doorOp(-2.5, f0, true), winOp(2.5, f0)];
      const end1 = this.kvWinRow(f1, -4, 4, 4, 2.4);
      this.outerWalls(cx, cz, f0, f1, 26, 16, 0.35, "plaster", 0xcac2b0, { S: S0, N: N0, E: E0, W: [winOp(0, f0)] });
      this.outerWalls(cx, cz, f1, topY, 26, 16, 0.35, "plaster", 0xbfb7a4, { S: S1, N: S1, E: end1, W: end1 });
    }
    // atrium: f1 slab pierced over the set, east straight flight
    this.slab(cx, cz, f1, 26, 16, "concrete", 0x8f8a7e, [
      { x0: -9.5, x1: 9.5, z0: -4.5, z1: 4.5 },
      { x0: 9.6, x1: 13, z0: -6.6, z1: -0.2 },
    ]);
    this.buildStairs(cx + 11.2, cz - 6.2, 1.8, "z", 1, f0, f1, "concrete", 0x9a958a);
    this.railing(cx + 9.6, cz - 3.4, f1, "z", 6.4, "steel", 0x8a9298, 1.0);
    this.railing(cx, cz + 4.5, f1, "x", 19, "steel", 0x8a9298, 1.0);
    this.railing(cx, cz - 4.5, f1, "x", 19, "steel", 0x8a9298, 1.0);
    {
      const prevTier = this.curTier;
      this.curTier = "interiorDetailChunk";
      this.furnishStudio(cx, cz, 26, f0, f1);
      this.curTier = prevTier;
    }
    // news set: arc desk, backdrop panel, camera tripods
    this.kvBox("wood", cx - 2.5, f0 + 0.55, cz + 2.2, 5.4, 1.1, 1.1, 0x6e5136, 0.35, false);
    this.kvBox("wood", cx + 1.8, f0 + 0.55, cz + 2.9, 5.4, 1.1, 1.1, 0x6e5136, -0.35, false);
    this.block("metal", cx - 0.3, f0 + 1.6, cz + 5.6, 9, 2.8, 0.2, 0x9fc4d8, false);
    for (const [tx, tz] of [[-5, -3.5], [4.5, -3], [0, -5.5]] as const) {
      this.block("metal", cx + tx, f0 + 0.7, cz + tz, 0.14, 1.4, 0.14, 0x2c2c30, false);
      this.block("metal", cx + tx, f0 + 1.55, cz + tz, 0.55, 0.4, 0.9, 0x2c2c30, false);
      const lens = new THREE.CylinderGeometry(0.16, 0.2, 0.5, 8);
      lens.rotateX(Math.PI / 2);
      lens.translate(cx + tx, f0 + 1.55, cz + tz + 0.6);
      this.add("metal", paint(lens, 0x2c2c30));
    }
    this.dropLoot(cx - 2, f0, cz + 1);
    this.dropLoot(cx + 3, f0, cz - 1);
    // control booths behind glass at the north end (ground floor)
    for (const bx of [-6, 2]) {
      this.block("plaster", cx + bx + 3.9, f0 + 1.8, cz + 7.4, 0.2, 3.6, 1.4, 0xd8d0c0, false);
      this.addGlass(cx + bx + 1.9, f0 + 1.9, cz + 6.6, 3.6, 2.2, "x");
      this.block("plaster", cx + bx + 1.9, f0 + 0.4, cz + 6.6, 3.6, 0.8, 0.18, 0xd8d0c0, false);
      this.block("metal", cx + bx + 1.9, f0 + 0.85, cz + 7.5, 3.0, 0.9, 0.8, 0x3f4a54, false);
      this.block("metal", cx + bx + 1.2, f0 + 1.5, cz + 7.4, 0.7, 0.5, 0.1, 0x9fc4d8, false);
      this.block("metal", cx + bx + 2.6, f0 + 1.5, cz + 7.4, 0.7, 0.5, 0.1, 0x9fc4d8, false);
    }
    // side hallways: partition walls with doors
    this.wallRun(cx - 9.5, cz, f0, f1, "z", 13, 0.15, "plaster", 0xd8d0c0, [doorOp(-3, f0), doorOp(3, f0)]);
    this.wallRun(cx + 9.5, cz, f0, f1, "z", 9, 0.15, "plaster", 0xd8d0c0, [doorOp(2, f0)]);
    // roof with skylight drop into the atrium
    this.slab(cx, cz, topY, 26.6, 16.6, "roof", 0x6e6a62, [{ x0: -5, x1: 5, z0: -3, z1: 3 }]);
    this.parapet(cx, cz, topY, 26.6, 16.6, 0.8, "concrete", 0x9a958a);
    this.addGlass(cx, topY + 0.3, cz, 10, 6, "x", 0.25);
    {
      const pane = this.glass[this.glass.length - 1];
      pane.rx = -Math.PI / 2;
    }
    this.ladder(cx - 13.2, cz + 4, f0 - 0.2, topY, -1, 0);
    this.kvSupply(cx - 6, cz + 9.6);
    this.kvSupply(cx + 7.5, cz - 3.5, f0);
    this.dropLoot(cx + 4, topY, cz + 5);
    // 55 m lattice mast (red/white aviation bands), dish, beacons, base bunker
    this.kvBuildingCount++;
    {
      const mx = p.x - 16, mz = p.z - 6;
      const mbase = this.getHeight(mx, mz);
      const levels = 10, lh = 5.5;
      const hwAt = (i: number) => lerp(2.6, 0.7, i / levels);
      for (let i = 0; i < levels; i++) {
        const yA = mbase + i * lh, yB = mbase + (i + 1) * lh;
        const hA = hwAt(i), hB = hwAt(i + 1);
        const col = i % 2 === 0 ? 0xb03a2e : 0xe8e4da;
        for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
          this.beam(mx + sx * hA, yA, mz + sz * hA, mx + sx * hB, yB, mz + sz * hB, 0.16, "steel", col);
        }
        for (const sgn of [-1, 1]) {
          this.beam(mx - hA, yA, mz + sgn * hA, mx + hA, yA, mz + sgn * hA, 0.09, "steel", col);
          this.beam(mx + sgn * hA, yA, mz - hA, mx + sgn * hA, yA, mz + hA, 0.09, "steel", col);
        }
        if (i % 2 === 0) {
          this.beam(mx - hA, yA, mz - hA, mx + hB, yB, mz - hB, 0.07, "steel", col);
          this.beam(mx + hA, yA, mz + hA, mx - hB, yB, mz + hB, 0.07, "steel", col);
        }
      }
      const topM = mbase + levels * lh;
      this.block("steel", mx, topM + 0.2, mz, 2.2, 0.4, 2.2, 0x707b84);
      this.block("metal", mx, topM + 2.4, mz, 0.1, 4.0, 0.1, 0x2c2c30, false);
      const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.4, 10, 8), new THREE.MeshBasicMaterial({ color: 0xff2a1e }));
      beacon.position.set(mx, topM + 4.5, mz);
      this.group.add(beacon);
      this.blinkers.push(beacon);
      const beacon2 = new THREE.Mesh(new THREE.SphereGeometry(0.3, 8, 6), new THREE.MeshBasicMaterial({ color: 0xff2a1e }));
      beacon2.position.set(mx + hwAt(5) + 0.3, mbase + 5 * lh, mz);
      this.group.add(beacon2);
      this.blinkers.push(beacon2);
      // guy wires to ground anchors
      for (const [gx, gz] of [[-14, -10], [14, -8], [0, 14]] as const) {
        this.beam(mx, mbase + 44, mz, mx + gx, this.getHeight(mx + gx, mz + gz) + 0.4, mz + gz, 0.045, "metal", 0x3a4046);
        this.block("concrete", mx + gx, this.getHeight(mx + gx, mz + gz) + 0.4, mz + gz, 1.4, 0.8, 1.4, 0x8f8b82, false);
      }
      // microwave dish on the south face at 38 m
      const dishY = mbase + 38;
      this.beam(mx, dishY, mz + 1.2, mx, dishY + 0.4, mz + 2.6, 0.18, "steel", 0x707b84);
      const dish = new THREE.Mesh(new THREE.SphereGeometry(2.3, 14, 7, 0, Math.PI * 2, 0, 0.85), new THREE.MeshLambertMaterial({ color: 0xdcd8cc, side: THREE.DoubleSide }));
      dish.position.set(mx, dishY - 0.6, mz + 2.6);
      dish.rotation.x = Math.PI / 2.6;
      dish.castShadow = true;
      this.group.add(dish);
      this.colliders.push({ t: "box", minX: mx - 1.8, maxX: mx + 1.8, minY: dishY - 1, maxY: dishY + 1.6, minZ: mz + 1.4, maxZ: mz + 3.4 });
      // base bunker
      const bx2 = mx + 7.5, bz2 = mz + 3;
      const bgy = this.getHeight(bx2, bz2);
      this.outerWalls(bx2, bz2, bgy + 0.15, bgy + 3.3, 8, 5.5, 0.3, "concrete", 0x8f8b82, {
        S: [doorOp(0, bgy + 0.15)],
        N: [winOp(-2, bgy + 0.15), winOp(2, bgy + 0.15)],
        E: [winOp(0, bgy + 0.15)],
        W: [],
      });
      this.slab(bx2, bz2, bgy + 3.3, 8.4, 5.9, "concrete", 0x847e72);
      this.kvSupply(bx2 + 2.5, bz2 - 1.2, bgy + 0.15);
      this.crateStack(bx2 - 2, bz2 + 1);
    }
  }

  /* -------------------------------------------------------- CENTRAL PLAZA -- */
  /**
   * Central Plaza as sub-steps (fountain, each tower, skywalks/roofs, block
   * rings) so the async loader yields between the three elevator towers
   * instead of one ~0.5 s builder call. Shared locals are hoisted; segment
   * order (and every rng draw) matches the original monolith.
   */
  private kvPlazaSteps(p: { x: number; z: number }): WorldBuildStep[] {
    const base = this.getHeight(p.x, p.z);
    const towerZ = p.z - 36;
    const T1 = { x: p.x - 34, z: towerZ, fl: 8 };
    const T2 = { x: p.x - 2, z: towerZ, fl: 7 };
    const T3 = { x: p.x + 30, z: towerZ, fl: 8 };
    const blocks: [number, number, number, number, number, string, Side][] = [
      [p.x - 32, p.z + 30, 22, 16, 4, "plaster", "S"],
      [p.x + 4.4, p.z + 38, 24, 16, 3, "brick", "S"], // shifted east: shell cleared the mid-west tower by 0.4 m
      [p.x + 33, p.z + 27, 20, 15, 4, "plaster", "S"],
      [p.x + 41, p.z - 6, 18, 20, 3, "plaster", "S"],
      [p.x - 44, p.z - 6, 18, 20, 4, "brick", "S"],
      [p.x - 18, p.z + 44, 20, 14, 3, "plaster", "S"],
    ];
    return [
      {
        label: "BUILDING CENTRAL PLAZA",
        weight: 60,
        run: () => {
      this.curChunk = "CENTRAL PLAZA";
      // circular plaza slab + tiered fountain (basin, mid bowl, crown bowl)
      const plazaGeo = new THREE.CylinderGeometry(17, 17, 0.25, 26);
      plazaGeo.translate(p.x, base + 0.12, p.z);
      this.add("concrete", paint(plazaGeo, 0xa8a294));
      this.colliders.push({ t: "cyl", x: p.x, z: p.z, r: 17, minY: base - 0.2, maxY: base + 0.25 });
      const basin = new THREE.CylinderGeometry(7, 7.5, 1.1, 20);
      basin.translate(p.x, base + 0.8, p.z);
      this.add("concrete", paint(basin, 0x8f8b82));
      this.colliders.push({ t: "cyl", x: p.x, z: p.z, r: 7.3, minY: base, maxY: base + 1.35 });
      const water = new THREE.Mesh(new THREE.CircleGeometry(6.6, 20), new THREE.MeshLambertMaterial({ color: 0x3a7ca5 }));
      water.rotation.x = -Math.PI / 2;
      water.position.set(p.x, base + 1.18, p.z);
      this.group.add(water);
      const pillar = new THREE.CylinderGeometry(0.7, 1.0, 3.4, 10);
      pillar.translate(p.x, base + 2.5, p.z);
      this.add("concrete", paint(pillar, 0x9a958a));
      const bowl = new THREE.CylinderGeometry(2.2, 1.2, 0.6, 14);
      bowl.translate(p.x, base + 4.3, p.z);
      this.add("concrete", paint(bowl, 0x8f8b82));
      const stem2 = new THREE.CylinderGeometry(0.35, 0.5, 1.4, 8);
      stem2.translate(p.x, base + 5.2, p.z);
      this.add("concrete", paint(stem2, 0x9a958a));
      const bowl2 = new THREE.CylinderGeometry(1.1, 0.6, 0.45, 12);
      bowl2.translate(p.x, base + 6.0, p.z);
      this.add("concrete", paint(bowl2, 0x8f8b82));
      const water2 = new THREE.Mesh(new THREE.CircleGeometry(1.9, 14), new THREE.MeshLambertMaterial({ color: 0x4a8ab5 }));
      water2.rotation.x = -Math.PI / 2;
      water2.position.set(p.x, base + 4.55, p.z);
      this.group.add(water2);
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        this.kvBox("wood", p.x + Math.cos(a) * 11, base + 0.5, p.z + Math.sin(a) * 11, 2.4, 0.5, 0.6, 0x6e5136, -a);
      }
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 + 0.3;
        const lx = p.x + Math.cos(a) * 15.5, lz = p.z + Math.sin(a) * 15.5;
        this.block("metal", lx, base + 2.3, lz, 0.18, 4.4, 0.18, 0x4a5058, false);
        this.block("steel", lx, base + 4.55, lz, 0.55, 0.2, 0.55, 0xd8d3c3, false);
      }
        },
      },
      {
        label: "BUILDING CENTRAL PLAZA",
        weight: 230,
        run: () => {
      this.kvTower(T1.x, T1.z, 22, 18, T1.fl, "plaster", 0xc9bfa8, "N", { side: "E", floor: 3 });
        },
      },
      {
        label: "BUILDING CENTRAL PLAZA",
        weight: 210,
        run: () => {
      this.kvTower(T2.x, T2.z, 22, 18, T2.fl, "brick", 0xa87a5e, "N", { side: "W", floor: 3 });
        },
      },
      {
        label: "BUILDING CENTRAL PLAZA",
        weight: 230,
        run: () => {
      this.kvTower(T3.x, T3.z, 22, 18, T3.fl, "plaster", 0xbdb096, "N", { side: "W", floor: 3 });
        },
      },
      {
        label: "BUILDING CENTRAL PLAZA",
        weight: 130,
        run: () => {
      const skywalk = (ax: number, bx: number, zc: number) => {
        const aBase = this.getHeight(ax, towerZ) + 0.15 + 3 * 3.4;
        const bBase = this.getHeight(bx, towerZ) + 0.15 + 3 * 3.4;
        const x0 = ax + 11, x1 = bx - 11;
        const steps = 6;
        for (let i = 0; i < steps; i++) {
          const t = (i + 0.5) / steps;
          const top = lerp(aBase, bBase, t);
          this.block("concrete", lerp(x0, x1, t), top - 0.12, zc, (x1 - x0) / steps + 0.05, 0.24, 2.3, 0x9a958a);
        }
        const midY = (aBase + bBase) / 2;
        this.addGlass((x0 + x1) / 2, midY + 1.15, zc - 1.1, x1 - x0, 1.5, "x", 0.12);
        this.addGlass((x0 + x1) / 2, midY + 1.15, zc + 1.1, x1 - x0, 1.5, "x", 0.12);
        this.block("steel", (x0 + x1) / 2, midY + 2.6, zc, x1 - x0, 0.18, 2.5, 0x707b84, false);
        this.beam((x0 + x1) / 2, midY - 0.3, zc, (x0 + x1) / 2, midY - 4.5, zc, 0.3, "steel", 0x565e64);
      };
      skywalk(T1.x, T2.x, towerZ);
      skywalk(T2.x, T3.x, towerZ + 4.5);
      // helipad on T2 roof + penthouse lounge on T1 roof
      {
        const rb = this.getHeight(T2.x, T2.z) + 0.15 + T2.fl * 3.4;
        const pad = new THREE.CylinderGeometry(5, 5, 0.1, 20);
        pad.translate(T2.x, rb + 0.05, T2.z);
        this.add("concrete", paint(pad, 0x6e6a62));
        const hmark = this.stencilPlate(3.4, 3.4, "H");
        hmark.rotation.x = -Math.PI / 2;
        hmark.position.set(T2.x, rb + 0.12, T2.z);
        this.group.add(hmark);
        this.kvSupply(T2.x + 6.5, T2.z + 5, rb);
      }
      {
        const rb = this.getHeight(T1.x, T1.z) + 0.15 + T1.fl * 3.4;
        const px = T1.x - 6, pz = T1.z + 4;
        this.block("plaster", px - 2.8, rb + 0.4, pz, 0.25, 0.8, 5.6, 0xc9bfa8);
        this.block("plaster", px + 2.8, rb + 0.4, pz, 0.25, 0.8, 5.6, 0xc9bfa8);
        this.block("plaster", px, rb + 0.4, pz - 2.8, 5.6, 0.8, 0.25, 0xc9bfa8);
        this.block("plaster", px - 1.8, rb + 0.4, pz + 2.8, 2.0, 0.8, 0.25, 0xc9bfa8);
        this.block("plaster", px + 1.8, rb + 0.4, pz + 2.8, 2.0, 0.8, 0.25, 0xc9bfa8);
        this.addGlass(px, rb + 1.7, pz - 2.8, 5.6, 1.8, "x", 0.15);
        this.addGlass(px - 2.8, rb + 1.7, pz, 5.6, 1.8, "z", 0.15);
        this.addGlass(px + 2.8, rb + 1.7, pz, 5.6, 1.8, "z", 0.15);
        this.addGlass(px, rb + 1.7, pz + 2.8, 5.6, 1.8, "x", 0.15);
        this.slab(px, pz, rb + 2.65, 6.2, 6.2, "roof", 0x6e6a62);
        this.kvSupply(px + 1.2, pz - 1.2, rb);
      }
        },
      },
      {
        label: "BUILDING CENTRAL PLAZA",
        weight: 110,
        run: () => {
      for (const [bx, bz, W, D, fl, mat, fac] of blocks.slice(0, 3)) {
        this.kvPad(bx, bz, W, D);
        this.kvApart(bx, bz, W, D, fl, mat, 0xc4b498, fac);
        this.kvSupply(bx - W / 2 + 3, bz + D / 2 + 1.1);
      }
        },
      },
      {
        label: "BUILDING CENTRAL PLAZA",
        weight: 110,
        run: () => {
      for (const [bx, bz, W, D, fl, mat, fac] of blocks.slice(3)) {
        this.kvPad(bx, bz, W, D);
        this.kvApart(bx, bz, W, D, fl, mat, 0xc4b498, fac);
        this.kvSupply(bx - W / 2 + 3, bz + D / 2 + 1.1);
      }
      // tower supply caches at street level beside the facades
      for (const T of [T1, T2, T3]) {
        this.kvSupply(T.x - 6, T.z + 10.2);
        this.kvSupply(T.x + 7, T.z + 10.2);
      }
      // market stalls along the south edge
      for (let i = 0; i < 5; i++) {
        this.shed(p.x - 16 + i * 8, p.z + 21, 4.6, 3.2, "N", "wood", 0x8a6f4d, 0x9a4a38);
      }
      this.lootCrate(p.x - 24, p.z + 14);
      this.lootCrate(p.x + 26, p.z - 16);
        },
      },
    ];
  }

  /* -------------------------------------------------------------- STADIUM -- */
  private kvStadium(p: { x: number; z: number }) {
    this.curChunk = "STADIUM";
    const base = this.getHeight(p.x, p.z);
    this.kvBuildingCount++;
    const T = 1.3;
    const wallR = 31.4; // octagon apothem
    const wallTop = base + 7.0;
    // outer octagon wall: axis chords pierced by tunnel mouths (4), diagonals solid
    for (let k = 0; k < 8; k++) {
      const phi = (k * Math.PI) / 4;
      const mx = p.x + Math.cos(phi) * wallR;
      const mz = p.z + Math.sin(phi) * wallR;
      const yaw = -(phi + Math.PI / 2);
      const chordLen = 2 * wallR * Math.tan(Math.PI / 8);
      const axis = k % 2 === 0;
      if (!axis) {
        // diagonal chord: tight staircase colliders (a single AABB would stand
        // ~13 m proud of the facade at the octagon corners)
        this.kvBoxTight("concrete", mx, base + 3.5, mz, chordLen + 0.8, 7.0, T, 0x8f8b82, yaw, true, 0.9);
      } else {
        const tx = -Math.sin(phi), tz = Math.cos(phi);
        const segLen = (chordLen - 4.4) / 2 + 0.8;
        for (const sgn of [-1, 1]) {
          this.kvBox("concrete", mx + tx * sgn * (2.2 + segLen / 2 - 0.4), base + 3.5, mz + tz * sgn * (2.2 + segLen / 2 - 0.4), segLen, 7.0, T, 0x8f8b82, yaw);
        }
        this.kvBox("concrete", mx, base + 5.5, mz, 4.6, 3.0, T, 0x847e72, yaw); // lintel over tunnel
      }
      // parapet cap on the outer edge of the rim walkway
      const ox = p.x + Math.cos(phi) * (wallR + 0.45);
      const oz = p.z + Math.sin(phi) * (wallR + 0.45);
      this.kvBox("concrete", ox, wallTop + 0.45, oz, chordLen + 1.2, 0.9, 0.35, 0x9a958a, yaw, false);
      // inner rim rail
      const ix = p.x + Math.cos(phi) * (wallR - 0.55);
      const iz = p.z + Math.sin(phi) * (wallR - 0.55);
      this.kvBox("steel", ix, wallTop + 0.5, iz, chordLen, 1.0, 0.12, 0x707b84, yaw, false);
    }
    // turf pitch + markings + goals
    const pitch = new THREE.CylinderGeometry(17.6, 17.6, 0.18, 28);
    pitch.translate(p.x, base + 0.09, p.z);
    this.add("concrete", paint(pitch, 0x4a7a3c));
    this.colliders.push({ t: "cyl", x: p.x, z: p.z, r: 17.6, minY: base - 0.2, maxY: base + 0.18 });
    const ringLine = new THREE.Mesh(new THREE.RingGeometry(8.4, 8.75, 28), new THREE.MeshBasicMaterial({ color: 0xe8e4da }));
    ringLine.rotation.x = -Math.PI / 2;
    ringLine.position.set(p.x, base + 0.2, p.z);
    this.group.add(ringLine);
    this.block("concrete", p.x, base + 0.2, p.z, 0.35, 0.04, 34, 0xe8e4da, false);
    for (const sgn of [-1, 1]) {
      const gx = p.x + sgn * 15.5;
      this.block("steel", gx, base + 1.25, p.z - 2.6, 0.18, 2.5, 0.18, 0xe8e4da, false);
      this.block("steel", gx, base + 1.25, p.z + 2.6, 0.18, 2.5, 0.18, 0xe8e4da, false);
      this.block("steel", gx, base + 2.55, p.z, 0.18, 0.18, 5.4, 0xe8e4da, false);
      this.colliders.push({ t: "box", minX: gx - 0.15, maxX: gx + 0.15, minY: base, maxY: base + 2.5, minZ: p.z - 2.7, maxZ: p.z - 2.5 });
      this.colliders.push({ t: "box", minX: gx - 0.15, maxX: gx + 0.15, minY: base, maxY: base + 2.5, minZ: p.z + 2.5, maxZ: p.z + 2.7 });
    }
    // three seating tiers in 16 chord segments; axis segments narrowed to canyon walls
    const tiers = [
      { r: 19.5, top: 2.6, seat: 0x4a6d8a },
      { r: 22.9, top: 4.8, seat: 0x5a7f9e },
      { r: 26.3, top: 7.0, seat: 0x6b93b3 },
    ];
    for (const tier of tiers) {
      const chord = 2 * tier.r * Math.sin(Math.PI / 16);
      const segR = tier.r * Math.cos(Math.PI / 16);
      for (let k = 0; k < 16; k++) {
        const phi = (k * Math.PI) / 8;
        const yaw = -(phi + Math.PI / 2);
        const cxp = p.x + Math.cos(phi) * segR;
        const czp = p.z + Math.sin(phi) * segR;
        const axis = k % 4 === 0;
        if (!axis) {
          this.kvBoxTight("concrete", cxp, base + tier.top / 2 - 0.2, czp, chord + 0.25, tier.top + 0.4, 3.5, 0x8f8b82, yaw, true, 0.6);
          this.kvBox("metal", p.x + Math.cos(phi) * (segR + 1.0), base + tier.top + 0.09, p.z + Math.sin(phi) * (segR + 1.0), chord * 0.9, 0.18, 1.2, tier.seat, yaw, false);
        } else {
          // twin canyon-wall fillers leaving a ~3.4 m passage
          const tx = -Math.sin(phi), tz = Math.cos(phi);
          const fillLen = chord / 2 - 1.7;
          if (fillLen > 0.4) {
            for (const sgn of [-1, 1]) {
              const off = 1.7 + fillLen / 2;
              this.kvBox("concrete", cxp + tx * sgn * off, base + tier.top / 2 - 0.2, czp + tz * sgn * off, fillLen + 0.15, tier.top + 0.4, 3.5, 0x8f8b82, yaw);
            }
          }
        }
      }
    }
    // rim walkway slab at tier-2 top level (top = base+7.0): ties the tier
    // tops to the canyon top landings and the parapet/rail line. Axis sides
    // split around the canyon mouths so flight 3 rises through the gap
    // instead of bonking the slab underside.
    for (let k = 0; k < 8; k++) {
      const phi = (k * Math.PI) / 4;
      const yaw = -(phi + Math.PI / 2);
      const mx = p.x + Math.cos(phi) * 29.15;
      const mz = p.z + Math.sin(phi) * 29.15;
      if (k % 2 === 0) {
        const tx = -Math.sin(phi), tz = Math.cos(phi);
        for (const sgn of [-1, 1]) {
          this.kvBoxTight("concrete", mx + tx * sgn * 7.05, base + 6.825, mz + tz * sgn * 7.05, 10.4, 0.35, 3.4, 0x8f8b82, yaw, true, 1.2);
        }
      } else {
        this.kvBoxTight("concrete", mx, base + 6.825, mz, 25.2, 0.35, 3.4, 0x8f8b82, yaw, true, 1.2);
      }
    }
    // four radial canyon staircases: pitch -> tier0 -> tier1 -> tier2 rim
    const canyons: { dx: number; dz: number }[] = [
      { dx: 1, dz: 0 }, { dx: -1, dz: 0 }, { dx: 0, dz: 1 }, { dx: 0, dz: -1 },
    ];
    for (const c of canyons) {
      const alongX = c.dx !== 0;
      const d = c.dx + c.dz; // outward sign along its axis
      const at = (r: number) => ({ x: p.x + c.dx * r, z: p.z + c.dz * r });
      const f1b = at(18.2);
      if (alongX) this.buildStairs(f1b.x, f1b.z, 3.2, "x", d as 1 | -1, base, base + 2.6, "concrete", 0x9a958a);
      else this.buildStairs(f1b.x, f1b.z, 3.2, "z", d as 1 | -1, base, base + 2.6, "concrete", 0x9a958a);
      const f2b = at(22.9);
      if (alongX) this.buildStairs(f2b.x, f2b.z, 3.2, "x", d as 1 | -1, base + 2.6, base + 4.8, "concrete", 0x9a958a);
      else this.buildStairs(f2b.x, f2b.z, 3.2, "z", d as 1 | -1, base + 2.6, base + 4.8, "concrete", 0x9a958a);
      const f3b = at(26.9);
      if (alongX) this.buildStairs(f3b.x, f3b.z, 3.2, "x", d as 1 | -1, base + 4.8, base + 7.0, "concrete", 0x9a958a);
      else this.buildStairs(f3b.x, f3b.z, 3.2, "z", d as 1 | -1, base + 4.8, base + 7.0, "concrete", 0x9a958a);
      // landings between flights + top landing onto tier 2
      const land = (r: number, top: number) => {
        const lp = at(r);
        if (alongX) this.block("concrete", lp.x, top - 0.15, lp.z, 1.6, 0.3, 3.4, 0x9a958a);
        else this.block("concrete", lp.x, top - 0.15, lp.z, 3.4, 0.3, 1.6, 0x9a958a);
      };
      land(22.45, base + 2.6);
      land(26.5, base + 4.8);
      land(29.8, base + 6.95);
    }
    // concourse ring: kiosks near the wall vertices. Counter top at 1.2 m so
    // the mantle/vault check (rise ≤ 1.55) climbs it cleanly; tight sub-AABB
    // colliders keep the 2.4 m ring passage in front of the stalls open.
    // Supplies sit BEHIND the counter (vertex pocket), never in the ring.
    for (let k = 0; k < 8; k++) {
      const phi = (k * Math.PI) / 4 + Math.PI / 8;
      const rr = 30.5;
      const kx = p.x + Math.cos(phi) * rr;
      const kz = p.z + Math.sin(phi) * rr;
      const yaw = -(phi + Math.PI / 2);
      this.kvBoxTight("wood", kx, base + 0.6, kz, 3.0, 1.2, 0.9, 0x8a6f4d, yaw, true, 0.6);
      this.kvBox("plaster", kx, base + 2.15, kz, 3.4, 0.18, 1.6, 0xb04a38, yaw, false);
      // canopy posts at the two front corners (ground → canopy underside)
      const tx2 = -Math.sin(phi), tz2 = Math.cos(phi);
      for (const sgn of [-1, 1]) {
        this.block("steel", kx - Math.cos(phi) * 0.38 + tx2 * sgn * 1.52, base + 1.05, kz - Math.sin(phi) * 0.38 + tz2 * sgn * 1.52, 0.12, 2.1, 0.12, 0x707b84);
      }
      if (k % 2 === 0) this.kvSupply(p.x + Math.cos(phi) * 31.9, p.z + Math.sin(phi) * 31.9, undefined, yaw);
    }
    this.kvSupply(p.x + Math.SQRT1_2 * 26.3, p.z + Math.SQRT1_2 * 26.3, base + 7.0);
    this.kvSupply(p.x - Math.SQRT1_2 * 26.3, p.z - Math.SQRT1_2 * 26.3, base + 7.0);
    // corner floodlight pylons
    for (const [ox, oz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
      const fx = p.x + ox * 35, fz = p.z + oz * 35;
      const gy = this.getHeight(fx, fz);
      const pole = new THREE.CylinderGeometry(0.35, 0.5, 17, 8);
      pole.translate(fx, gy + 8.5, fz);
      this.add("steel", paint(pole, 0x707b84));
      this.colliders.push({ t: "cyl", x: fx, z: fz, r: 0.55, minY: gy - 0.3, maxY: gy + 17 });
      const yaw = Math.atan2(-ox, -oz);
      this.kvBox("metal", fx, gy + 17.4, fz, 4.6, 1.8, 0.5, 0x4a5058, yaw, false);
      for (let i = -2; i <= 2; i++) {
        this.kvBox("steel", fx + Math.cos(yaw) * i * 0.95, gy + 17.4, fz - Math.sin(yaw) * i * 0.95, 0.6, 0.55, 0.2, 0xd8d3c3, yaw, false);
      }
    }
    // exterior apron + turnstile barriers at the four tunnels: flank rows
    // (tangent offset ±2.9, len 2.2) leave the full 3.6 m tunnel mouth clear
    for (const c of canyons) {
      const tx = -c.dz, tz = c.dx; // tunnel tangent
      for (const sgn of [-1, 1]) {
        this.sandbags(p.x + c.dx * 34.5 + tx * sgn * 2.9, p.z + c.dz * 34.5 + tz * sgn * 2.9, c.dz !== 0, 2.2);
      }
    }
  }

  /* --------------------------------------------------------- STORAGE YARD -- */
  private kvStorageUnit(cx: number, cz: number, doorNorth: boolean, open: boolean, ladderUp: boolean) {
    const gy = this.getHeight(cx, cz);
    const f0 = gy + 0.22;
    const h = 3.4;
    const doorOpRoll: WallOp = { at: 0, w: 2.8, y0: f0, y1: f0 + 2.6, steel: true, noDoor: open };
    const doorWall: WallOp[] = [doorOpRoll, { at: -2.9, w: 1.4, y0: f0 + 0.75, y1: f0 + 2.45 }, { at: 2.9, w: 1.4, y0: f0 + 0.75, y1: f0 + 2.45 }];
    const backWall: WallOp[] = [winOp(0, f0)];
    const sides = doorNorth
      ? { N: doorWall, S: backWall, E: [winOp(0, f0)], W: [winOp(0, f0)] }
      : { S: doorWall, N: backWall, E: [winOp(0, f0)], W: [winOp(0, f0)] };
    this.outerWalls(cx, cz, f0, f0 + h, 8, 7, 0.25, "metal", 0x87919b, sides);
    this.slab(cx, cz, f0 + h, 8.5, 7.5, "roof", 0x6e6a62);
    this.parapet(cx, cz, f0 + h, 8.5, 7.5, 0.55, "concrete", 0x9a958a);
    if (open) {
      const dz = doorNorth ? 2.9 : -2.9;
      this.block("steel", cx, f0 + 2.85, cz + dz, 2.9, 0.6, 0.14, 0x707b84, false);
    }
    if (ladderUp) this.ladder(cx + 4, cz + (doorNorth ? -2 : 2), f0 - 0.2, f0 + h, 1, 0);
    this.crateStack(cx - 2.4, cz - 1.8);
    this.block("wood", cx + 2.2, f0 + 0.5, cz + 1.6, 2.2, 1.0, 1.2, 0x8a6f4d, false);
    this.dropLoot(cx + 1, f0, cz - 1);
  }

  private kvStorage(p: { x: number; z: number }) {
    this.curChunk = "STORAGE YARD";
    // 4 rows x 5 corrugated units; doors face the aisles, roofs interlinked
    const rows: { dz: number; doorNorth: boolean }[] = [
      { dz: -18, doorNorth: true },
      { dz: -6, doorNorth: false },
      { dz: 6, doorNorth: true },
      { dz: 18, doorNorth: false },
    ];
    let unitIdx = 0;
    for (const row of rows) {
      for (let i = 0; i < 5; i++) {
        const ux = p.x - 18 + i * 9;
        const uz = p.z + row.dz;
        this.kvBuildingCount++;
        this.kvStorageUnit(ux, uz, row.doorNorth, unitIdx % 2 === 0, unitIdx % 3 === 0);
        if (unitIdx % 3 === 0) {
          const side = row.doorNorth ? 1 : -1;
          this.kvSupply(ux + (i % 2 === 0 ? -3 : 3), uz + side * 4.6);
        }
        unitIdx++;
      }
    }
    // central guard office at the east cross-aisle
    this.kvBuildingCount++;
    {
      const gx = p.x + 24, gz = p.z;
      const gy = this.kvPad(gx, gz, 9.5, 7);
      const f0 = gy + 0.22;
      this.outerWalls(gx, gz, f0, f0 + 3.6, 9, 6.5, 0.3, "concrete", 0xb0aa9c, {
        S: [doorOp(0, f0), this.kvWin(-2.8, f0, 2.2), this.kvWin(2.8, f0, 2.2)],
        N: [this.kvWin(0, f0, 3.4)],
        E: [winOp(0, f0)],
        W: [winOp(0, f0)],
      });
      this.slab(gx, gz, f0 + 3.6, 10.2, 7.2, "roof", 0x6e6a62);
      this.parapet(gx, gz, f0 + 3.6, 10.2, 7.2, 0.7, "concrete", 0x9a958a);
      this.block("concrete", gx, f0 + 2.9, gz - 4.1, 4.4, 0.18, 1.8, 0x8f8a7e, false);
      this.ladder(gx + 4.5, gz, f0 - 0.2, f0 + 3.6, 1, 0);
      this.block("metal", gx - 2, f0 + 0.5, gz, 3.2, 1.0, 0.9, 0x3f4a54, false);
      this.kvSupply(gx - 3.4, gz - 4.6);
      this.kvSupply(gx + 2, gz + 1.5, f0);
      this.dropLoot(gx + 3, f0, gz - 1);
    }
    // chain-link east/south perimeter runs + gate posts
    const ex = p.x + 30, sz2 = p.z + 30, wz = p.z - 30, wx = p.x - 27;
    this.kvChainFence(ex, wz, ex, p.z + 8);
    this.kvChainFence(ex, p.z + 14, ex, sz2);
    this.kvChainFence(wx, sz2, ex, sz2);
    this.kvChainFence(wx, wz, wx, sz2);
    this.sandbags(p.x - 24, p.z - 12, true, 5);
    this.sandbags(p.x + 8, p.z + 12, true, 5);
  }

  /* -------------------------------------------------- GRAND STATION & PROMENADE -- */
  private kvShop(cx: number, cz: number, floors: number, signColor: number) {
    this.kvBuildingCount++;
    const gy = this.kvPad(cx, cz, 10.5, 9.5);
    const f0 = gy + 0.22;
    const fh = 3.4;
    for (let i = 0; i < floors; i++) {
      const yB = f0 + i * fh;
      const yT = yB + fh;
      const S: WallOp[] = i === 0
        ? [
            { at: -2.7, w: 3.2, y0: yB + 0.35, y1: yB + 2.9 },
            { at: 2.7, w: 3.2, y0: yB + 0.35, y1: yB + 2.9 },
            this.kvDblDoor(0, yB),
          ]
        : this.kvWinRow(yB, -3, 3, 3, 2.4);
      const N: WallOp[] = i === 0 ? [winOp(-2.5, yB), doorOp(2.5, yB, true)] : [winOp(0, yB)];
      const E: WallOp[] = [winOp(0, yB)];
      const W: WallOp[] = [winOp(0, yB)];
      this.outerWalls(cx, cz, yB, yT, 10, 9, 0.3, "plaster", i === 0 ? 0xd8cdb8 : 0xc9bfa8, { S, N, E, W });
    }
    const topY = f0 + floors * fh;
    this.slab(cx, cz, topY, 10.4, 9.4, "roof", 0x6e6a62);
    this.parapet(cx, cz, topY, 10.4, 9.4, 0.8, "concrete", 0x9a958a);
    // sign band above the storefront (blank colours, no trademarks)
    this.block("metal", cx, f0 + 3.15, cz - 4.75, 8.6, 0.65, 0.3, signColor, false);
    // interior: counter, shelves, stockroom crates
    this.block("wood", cx - 1.5, f0 + 0.55, cz - 2.5, 4.2, 1.1, 0.9, 0x6e5136, false);
    this.block("metal", cx + 3, f0 + 0.85, cz + 2.5, 1.8, 1.7, 2.6, 0x707b84, false);
    this.crateStack(cx + 2.5, cz + 1.2);
    {
      const prevTier = this.curTier;
      this.curTier = "interiorDetailChunk";
      this.furnishShop(cx, cz, f0);
      this.curTier = prevTier;
    }
    this.dressRoof(cx, cz, topY, 10.4, 9.4, (((cx * 1000) | 0) * 31 + ((cz * 1000) | 0)) >>> 0);
    this.ladder(cx + 5, cz - 3, f0 - 0.2, topY, 1, 0);
    this.dropLoot(cx, f0, cz + 1);
  }

  private kvStationPoi(p: { x: number; z: number }) {
    this.curChunk = "GRAND STATION";
    const trackZ = p.z;
    const gyT = this.getHeight(p.x, trackZ);
    // platforms both sides of the live track
    this.slab(p.x, trackZ - 5.4, gyT + 0.35, 96, 3.4, "concrete", 0x8f8a7e);
    this.slab(p.x, trackZ + 5.4, gyT + 0.35, 96, 3.4, "concrete", 0x8f8a7e);
    this.block("concrete", p.x, gyT + 0.36, trackZ - 6.9, 96, 0.1, 0.5, 0xe8e4da, false);
    this.block("concrete", p.x, gyT + 0.36, trackZ + 6.9, 96, 0.1, 0.5, 0xe8e4da, false);
    this.slab(p.x + 4, trackZ + 12, gyT + 0.18, 52, 10, "concrete", 0xa8a294);
    // vaulted concourse south of the track
    this.kvBuildingCount++;
    const cx = p.x + 4, cz = p.z + 25;
    const f0 = gyT + 0.35;
    const f1 = f0 + 5;
    {
      const S: WallOp[] = [...this.kvWinRow(f0, -18, -6, 6, 3.2), ...this.kvWinRow(f0, 6, 18, 6, 3.2), this.kvDblDoor(0, f0)];
      const N: WallOp[] = [this.kvWin(-20, f0, 2.6), this.kvWin(-8, f0, 2.6), this.kvWin(8, f0, 2.6), this.kvWin(20, f0, 2.6), this.kvDblDoor(-14, f0), this.kvDblDoor(0, f0), this.kvDblDoor(14, f0)];
      this.outerWalls(cx, cz, f0, f1, 46, 16, 0.4, "plaster", 0xcac2b0, { S, N, E: [winOp(0, f0)], W: [winOp(0, f0)] });
      // upper clerestory band set back, then stepped vault roof
      const S2 = this.kvWinRow(f1, -18, 18, 6, 3.0);
      const N2 = this.kvWinRow(f1, -18, 18, 6, 3.0);
      this.outerWalls(cx, cz, f1, f1 + 3.2, 46, 12, 0.35, "plaster", 0xbfb7a4, { S: S2, N: N2, E: [this.kvWin(0, f1, 3.0)], W: [this.kvWin(0, f1, 3.0)] });
      this.block("concrete", cx, f1 + 3.2 + 0.2, cz - 4.6, 46.6, 0.4, 3.2, 0x8f8b82);
      this.block("concrete", cx, f1 + 3.2 + 0.2, cz + 4.6, 46.6, 0.4, 3.2, 0x8f8b82);
      this.block("concrete", cx, f1 + 3.2 + 1.0, cz - 2.2, 46.6, 0.4, 2.4, 0x847e72);
      this.block("concrete", cx, f1 + 3.2 + 1.0, cz + 2.2, 46.6, 0.4, 2.4, 0x847e72);
      this.block("roof", cx, f1 + 3.2 + 1.8, cz, 46.6, 0.4, 2.8, 0x6e6a62);
      // glass gable screens
      this.addGlass(cx - 23, f1 + 3.2, cz, 8, 4.4, "z");
      this.addGlass(cx + 23, f1 + 3.2, cz, 8, 4.4, "z");
    }
    // ticket hall interior: counters + glass screens, benches, kiosk
    {
      const prevTier = this.curTier;
      this.curTier = "interiorDetailChunk";
      this.furnishStation(cx, cz, f0);
      this.curTier = prevTier;
    }
    for (let i = -2; i <= 2; i++) {
      this.block("wood", cx + i * 6.5, f0 + 0.6, cz - 3, 4.6, 1.2, 1.1, 0x6e5136, false);
      this.addGlass(cx + i * 6.5, f0 + 1.9, cz - 3.6, 4.4, 1.5, "x", 0.12);
    }
    for (let i = 0; i < 6; i++) {
      this.block("wood", cx - 15 + i * 6, f0 + 0.45, cz + 4.5, 3.4, 0.9, 0.8, 0x8a6f4d, false);
    }
    this.block("metal", cx, f0 + 1.1, cz + 1, 3, 2.2, 1.4, 0x3f4a54, false);
    this.ladder(cx + 23, cz + 4.6, f0 - 0.2, f1 + 3.6, 1, 0);
    this.kvSupply(cx - 20, cz + 6.4);
    this.kvSupply(cx + 18, cz - 6.4, f0);
    this.dropLoot(cx - 6, f0, cz + 2);
    // pedestrian overpass across the tracks (deck + both stairs + canopy)
    {
      const ox = p.x + 38;
      const deckY = gyT + 5.6;
      this.block("concrete", ox, deckY - 0.15, trackZ, 3.4, 0.3, 26, 0x9a958a);
      this.railing(ox - 1.6, trackZ, deckY, "z", 25.6, "steel", 0x8a9298, 1.05);
      this.railing(ox + 1.6, trackZ, deckY, "z", 25.6, "steel", 0x8a9298, 1.05);
      for (const sgn of [-1, 1]) {
        this.block("steel", ox - 1.5, gyT + 2.4, trackZ + sgn * 9, 0.4, 4.8, 0.4, 0x707b84);
        this.block("steel", ox + 1.5, gyT + 2.4, trackZ + sgn * 9, 0.4, 4.8, 0.4, 0x707b84);
      }
      const rise = deckY - gyT;
      this.buildStairs(ox, trackZ - 19.5, 2.8, "z", 1, gyT, deckY, "concrete", 0x9a958a);
      this.buildStairs(ox, trackZ + 19.5, 2.8, "z", -1, gyT, deckY, "concrete", 0x9a958a);
      void rise;
      for (const pz2 of [-7, 0, 7]) {
        this.block("steel", ox - 1.7, deckY + 1.5, trackZ + pz2, 0.14, 3.0, 0.14, 0x707b84, false);
        this.block("steel", ox + 1.7, deckY + 1.5, trackZ + pz2, 0.14, 3.0, 0.14, 0x707b84, false);
      }
      this.block("roof", ox, deckY + 3.05, trackZ, 4.2, 0.16, 12, 0x6e6a62, false);
    }
    // yard tracks + six static boxcars (north side)
    const yardZ = trackZ - 18;
    this.slab(p.x, yardZ, gyT + 0.1, 110, 4.2, "concrete", 0x6e6a62);
    for (const sgn of [-1, 1]) {
      this.block("steel", p.x, gyT + 0.32, yardZ + sgn * 0.75, 110, 0.16, 0.09, 0x9aa4ac, false);
    }
    for (let i = 0; i < 6; i++) {
      this.kvBuildingCount++;
      const bx = p.x - 34 + i * 13.5;
      const open = i === 2;
      // floor + underframe + wheels
      this.block("metal", bx, gyT + 0.85, yardZ, 12.5, 0.5, 2.7, 0x3a4046);
      for (const wx of [-4.2, 4.2]) {
        for (const sgn of [-1, 1]) {
          const wheel = new THREE.CylinderGeometry(0.45, 0.45, 0.18, 10);
          wheel.rotateX(Math.PI / 2);
          wheel.translate(bx + wx, gyT + 0.45, yardZ + sgn * 0.95);
          this.add("metal", paint(wheel, 0x2c2c30));
        }
      }
      // side walls with centre door gap (one car open, others shuttered)
      for (const sgn of [-1, 1]) {
        this.block("metal", bx - 3.8, gyT + 2.35, yardZ + sgn * 1.27, 4.9, 2.6, 0.16, 0x8a5a48);
        this.block("metal", bx + 3.8, gyT + 2.35, yardZ + sgn * 1.27, 4.9, 2.6, 0.16, 0x8a5a48);
        if (!open) {
          this.block("metal", bx + (sgn > 0 ? 0.9 : -0.9), gyT + 2.35, yardZ + sgn * 1.42, 2.7, 2.5, 0.1, 0x707b84, false);
        }
      }
      this.block("metal", bx - 6.25, gyT + 2.35, yardZ, 0.16, 2.6, 2.7, 0x7d5040);
      this.block("metal", bx + 6.25, gyT + 2.35, yardZ, 0.16, 2.6, 2.7, 0x7d5040);
      this.block("roof", bx, gyT + 3.78, yardZ, 12.7, 0.28, 2.95, 0x5a6068);
      if (open) {
        this.crateStack(bx - 2.5, yardZ);
        this.dropLoot(bx + 2, gyT + 1.1, yardZ);
      }
    }
    this.kvSupply(p.x - 20, yardZ + 3.4);
    this.kvSupply(p.x + 18, yardZ - 3.4);
    // promenade shops south of the concourse street
    const signCols = [0xb04a38, 0x3f6d8e, 0x5a7a4a, 0xb08a3e, 0x707880];
    const shopFloors = [3, 2, 3, 2, 3];
    for (let i = 0; i < 5; i++) {
      this.kvShop(p.x - 24 + i * 11.5, p.z + 44, shopFloors[i], signCols[i]);
    }
    this.slab(p.x, p.z + 36.5, gyT + 0.12, 96, 8, "concrete", 0xa8a294);
    for (let i = 0; i < 6; i++) {
      const lx = p.x - 30 + i * 12;
      this.block("metal", lx, gyT + 2.2, p.z + 36.5, 0.16, 4.2, 0.16, 0x4a5058, false);
      this.block("steel", lx, gyT + 4.4, p.z + 36.5, 0.5, 0.2, 0.5, 0xd8d3c3, false);
      this.kvBox("rock", lx + 11, gyT + 0.5, p.z + 38.5, 2.6, 0.9, 1.0, 0x3f5a34, 0); // between shopfront doors, clear of their portals
    }
    this.kvSupply(p.x - 13, p.z + 38.4);
    this.kvSupply(p.x + 9, p.z + 38.4);
    this.kvSupply(p.x + 31, p.z + 38.4);
  }

  /* ------------------------------------------------------------ CARGO PORT -- */
  private kvCrane(cx: number, cz: number, loaded: boolean) {
    this.kvBuildingCount++;
    const base = this.getHeight(cx, cz);
    const topY = base + 21.5;
    for (const [ox, oz] of [[-3, -3], [3, -3], [-3, 3], [3, 3]] as const) {
      this.block("steel", cx + ox, base + 10.75, cz + oz, 0.7, 21.5, 0.7, 0xd8a03a);
    }
    for (const yF of [6, 12, 18]) {
      this.beam(cx - 3, base + yF, cz - 3, cx + 3, base + yF + 5, cz - 3, 0.14, "steel", 0xb08a3e);
      this.beam(cx + 3, base + yF, cz + 3, cx - 3, base + yF + 5, cz + 3, 0.14, "steel", 0xb08a3e);
    }
    this.block("steel", cx, topY + 0.4, cz + 4, 1.7, 1.9, 27, 0xd8a03a); // boom toward the water
    this.block("steel", cx, topY + 0.4, cz - 6.5, 8.4, 1.5, 1.7, 0xc48f2e); // rear frame
    this.block("metal", cx, topY + 2.3, cz - 9, 4.5, 2.2, 3.4, 0x4a5058); // counterweight house
    this.block("steel", cx, topY + 1.9, cz + 8, 2.2, 1.2, 2.6, 0x565e64); // trolley
    // operator cab slung under the boom root, fully glazed
    this.block("metal", cx, topY - 1.6, cz + 1.5, 2.2, 1.2, 2.2, 0x4a5058, false);
    this.addGlass(cx, topY - 2.6, cz + 2.4, 2.0, 1.1, "x", 0.1);
    this.addGlass(cx - 1.05, topY - 2.6, cz + 1.5, 2.0, 1.1, "z", 0.1);
    this.addGlass(cx + 1.05, topY - 2.6, cz + 1.5, 2.0, 1.1, "z", 0.1);
    // hoist cables + spreader (+ container on the middle crane)
    this.beam(cx - 0.7, topY + 1.3, cz + 8, cx - 0.7, base + 12.4, cz + 8, 0.05, "metal", 0x2c2c30);
    this.beam(cx + 0.7, topY + 1.3, cz + 8, cx + 0.7, base + 12.4, cz + 8, 0.05, "metal", 0x2c2c30);
    this.block("steel", cx, base + 12.1, cz + 8, 6.2, 0.5, 2.5, 0x3a4046);
    if (loaded) {
      this.kvBox("metal", cx, base + 10.6, cz + 8, 6.06, 2.59, 2.44, 0x3f6d8e, 0);
    }
    // ladder up the east leg to a beam walkway plank
    this.ladder(cx + 3.4, cz, base - 0.1, topY + 1.3, 1, 0);
    this.block("steel", cx, topY + 1.45, cz + 4, 1.7, 0.14, 26, 0x707b84, false);
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.3, 8, 6), new THREE.MeshBasicMaterial({ color: 0xff2a1e }));
    beacon.position.set(cx, topY + 3.9, cz - 9);
    this.group.add(beacon);
    this.blinkers.push(beacon);
  }

  private kvCustoms(cx: number, cz: number) {
    this.kvBuildingCount++;
    const gy = this.kvPad(cx, cz, 25, 15);
    const f0 = gy + 0.22;
    const f1 = f0 + 4.2, topY = f1 + 3.4;
    {
      const S: WallOp[] = [this.kvBay(-6, f0, 3.6, 3.6), this.kvBay(6, f0, 3.6, 3.6), doorOp(0, f0, true), this.kvWin(-11, f0, 2.2), this.kvWin(11, f0, 2.2)];
      const N: WallOp[] = this.kvWinRow(f0, -9, 9, 4.5, 2.8);
      this.outerWalls(cx, cz, f0, f1, 24, 14, 0.35, "concrete", 0xa8a294, { S, N, E: [winOp(0, f0), winOp(-4, f0)], W: [winOp(0, f0)] });
      const S2 = this.kvWinRow(f1, -9, 9, 4.5, 2.8);
      const N2 = this.kvWinRow(f1, -9, 9, 4.5, 2.8);
      this.outerWalls(cx, cz, f1, topY, 24, 14, 0.35, "concrete", 0x9c9688, { S: S2, N: N2, E: [winOp(0, f1)], W: [winOp(0, f1)] });
    }
    this.slab(cx, cz, topY, 24.5, 14.5, "roof", 0x6e6a62);
    this.parapet(cx, cz, topY, 24.5, 14.5, 0.8, "concrete", 0x9a958a);
    this.ladder(cx + 12, cz - 4, f0 - 0.2, topY, 1, 0);
    this.crateStack(cx - 6, cz + 2);
    this.crateStack(cx + 5, cz - 3);
    this.crateStack(cx + 8, cz + 4);
    this.kvSupply(cx - 8, cz + 8.4);
    this.kvSupply(cx + 3, cz - 2, f0);
    this.dropLoot(cx - 2, f0, cz + 3);
  }

  private kvPort(p: { x: number; z: number }) {
    this.curChunk = "CARGO PORT";
    const base = this.getHeight(p.x, p.z + 16);
    // concrete quay + bollards
    this.slab(p.x, p.z + 16, base + 0.22, 98, 36, "concrete", 0x8f8b82);
    for (let i = 0; i < 7; i++) {
      const bx2 = p.x - 42 + i * 14;
      const bol = new THREE.CylinderGeometry(0.35, 0.45, 0.9, 8);
      bol.translate(bx2, base + 0.65, p.z + 31);
      this.add("metal", paint(bol, 0x3a4046));
      this.colliders.push({ t: "cyl", x: bx2, z: p.z + 31, r: 0.5, minY: base, maxY: base + 1.1 });
    }
    // three gantry cranes along the quay edge
    this.kvCrane(p.x - 30, p.z + 20, false);
    this.kvCrane(p.x, p.z + 24, true);
    this.kvCrane(p.x + 30, p.z + 20, false);
    this.kvSupply(p.x - 24, p.z + 24.5);
    // instanced container yard (west) + ledge stacks
    this.kvContainers(p.x - 48, p.z - 24, 10, 9, 7);
    // gauntlet maze (east): open-ended walk-through boxes + roof ramps
    const mazeCols = [0x9a4a38, 0x3f6d8e, 0x5a7a4a, 0xb08a3e, 0x707880, 0x7a4a72];
    const openBox = (bx: number, bz: number, topYOff: number) => {
      const gy = this.getHeight(bx, bz);
      const y0 = gy + topYOff;
      const col = mazeCols[Math.floor(Math.abs(bx * 3 + bz)) % mazeCols.length];
      for (const sgn of [-1, 1]) {
        this.block("metal", bx, y0 + 1.3, bz + sgn * 1.15, 6.1, 2.6, 0.16, col);
      }
      this.block("metal", bx - 3.05, y0 + 1.3, bz, 0.16, 2.6, 2.44, col);
      this.block("roof", bx, y0 + 2.68, bz, 6.3, 0.16, 2.55, 0x6e6a62);
    };
    const mazeSpots: [number, number][] = [
      [26, -18], [35, -18], [44, -18],
      [26, -10], [35, -10], [44, -10],
    ];
    for (const [mx, mz] of mazeSpots) openBox(p.x + mx, p.z + mz, 0);
    // ramp stacks: plank ramps onto two container roofs
    for (const [mx, mz] of [[22, -18], [48, -10]] as const) {
      const rx = p.x + mx, rz = p.z + mz;
      const gy = this.getHeight(rx, rz);
      this.block("metal", rx, gy + 1.3, rz, 6.1, 2.6, 2.44, 0x5a7a4a);
      this.block("metal", rx, gy + 1.3 + 2.6, rz, 6.1, 2.6, 2.44, 0x46606a);
      this.addRamp(rx - 5.5, rx - 3, rz - 0.9, rz + 0.9, gy + 0.1, gy + 2.75, "x");
      this.kvSlopeBox("wood", rx - 5.5, gy + 0.05, rz, rx - 3, gy + 2.7, rz, 1.8, 0.18, 0x8a6f4d);
    }
    this.kvSupply(p.x + 30, p.z - 5.2);
    this.kvSupply(p.x + 44, p.z - 10, this.getHeight(p.x + 44, p.z - 10) + 2.76);
    // customs warehouses on the north apron
    this.kvCustoms(p.x - 26, p.z - 34);
    this.kvCustoms(p.x + 22, p.z - 36);
    // moored hull along the south edge (scenery + cover)
    {
      const hx = p.x - 6, hz = p.z + 40;
      const hy = this.getHeight(hx, hz);
      this.block("metal", hx, hy + 1.6, hz, 34, 3.6, 6.4, 0x6e4a3a);
      this.kvBox("metal", hx + 19, hy + 1.6, hz, 6, 3.6, 5.2, 0x6e4a3a, 0.5);
      this.kvBox("metal", hx - 8, hy + 4.1, hz, 6.06, 2.59, 2.44, 0x5a7a4a, 0);
      this.kvBox("metal", hx + 1, hy + 4.1, hz + 1, 6.06, 2.59, 2.44, 0xb08a3e, 0);
      this.kvBox("plaster", hx + 13, hy + 4.6, hz, 5, 3.4, 5.4, 0xd8d4c8, 0);
    }
    void base;
  }

  /* ------------------------------------------------------ RIVERFRONT VILLAS -- */
  private kvVillas(p: { x: number; z: number }) {
    this.curChunk = "RIVERFRONT VILLAS";
    // lane following the terrain
    for (let dz = -34; dz <= 40; dz += 8) {
      const lz = p.z + dz;
      this.slab(p.x - 2, lz, this.getHeight(p.x - 2, lz) + 0.12, 7, 8.6, "concrete", 0x9a9484);
    }
    const tints = [0xd8cdb8, 0xc9bfa8, 0xb8c4c9, 0xd3bfa5, 0xc4b498, 0xbcc8b4, 0xd0bfae, 0xc2b49c];
    const west = [-26, -9, 8, 25];
    const east = [-18, -1, 16, 33];
    let idx = 0;
    const house = (hx: number, hz: number, facade: Side) => {
      this.kvHouse(hx, hz, 10.5, 8.5, facade, idx % 2 ? "plaster" : "wood", tints[idx % tints.length]);
      const facing = facade === "E" ? 1 : -1;
      // back shed + front hedge fence with a path gap + side supply cache
      this.shed(hx - facing * 8.5, hz + 1.5, 5, 4, facade === "E" ? "W" : "E", "wood", 0x8a6f4d, 0x6e5136);
      const fx = hx + facing * 6.4;
      this.kvBox("rock", fx, this.getHeight(fx, hz) - 0.9, hz - 3.2, 0.6, 1.5, 3.6, 0x3f5a34, 0);
      this.kvBox("rock", fx, this.getHeight(fx, hz) - 0.9, hz + 3.2, 0.6, 1.5, 3.6, 0x46643a, 0);
      if (idx % 3 !== 2) this.kvSupply(hx + facing * 3.5, hz - 5.2);
      idx++;
    };
    for (const dz of west) house(p.x - 15, p.z + dz, "E");
    for (const dz of east) house(p.x + 11, p.z + dz, "W");
    // small north lookout deck + bench row by the lane
    {
      const lx = p.x - 2, lz = p.z - 36;
      const ly = this.getHeight(lx, lz);
      this.block("wood", lx, ly + 1.4, lz, 7, 0.3, 5, 0x8a6f4d);
      for (const [ox, oz] of [[-3, -2], [3, -2], [-3, 2], [3, 2]] as const) {
        this.block("wood", lx + ox, ly + 0.7, lz + oz, 0.3, 1.4, 0.3, 0x6e5136);
      }
      this.buildStairs(lx - 3, lz + 4.5, 1.6, "z", -1, ly, ly + 1.55, "wood", 0x8a6f4d);
      this.kvSupply(lx + 2, lz - 1, ly + 1.55);
    }
  }



  /* ------------------------------------------- environmental dressing pass
   * "Every Little Detail": instanced street furniture, POI yard clutter,
   * rooftop kits, facade trim, lived-in interiors and nature scatter.
   * Repeated props ride the InstancedPropRegistry (one draw call per type);
   * interior furniture merges into the 110 m interiorDetailChunk tier;
   * solid props register matching spatial colliders. Shared by both maps.
   */

  /** Register every dressing prop type once (both maps share the assets). */
  private dressingRegsDone = false;

  /** Dressing prop registrations as thunks, chunked into build steps so the
   *  ~28 geometry builders don't land in one frame. */
  private dressingTypeRegs(): (() => void)[] {
    const vc = () => new THREE.MeshLambertMaterial({ vertexColors: true });
    const reg = (name: string, build: () => THREE.BufferGeometry, mat?: THREE.Material, cacheKey = name) =>
      this.propRegistry.registerType(name, getSharedGeometry(`world:dressing:${cacheKey}`, build), mat ?? vc());
    return [
      () => reg("wreckSedan", wreckSedanGeo),
      () => reg("wreckTruck", wreckTruckGeo),
      () => reg("wreckVan", wreckVanGeo),
      () => reg("forklift", forkliftGeo),
      () => reg("dumpster", dumpsterGeo),
      () => reg("pallet", palletGeo),
      () => reg("spool", spoolGeo),
      () => reg("transformer", transformerGeo),
      () => reg("streetlight", streetlightGeo),
      () => reg("powerPole", powerPoleGeo),
      () => reg("trafficLight", trafficLightGeo),
      () => reg("hydrant", hydrantGeo),
      () => reg("cone", coneGeo),
      () => reg("hvac", hvacGeo),
      () => reg("duct", ductGeo),
      () => reg("waterTank", waterTankGeo),
      () => reg("dish", dishGeo),
      () => reg("sandbag", sandbagGeo),
      () => reg("jersey", jerseyGeo),
      () => reg("boomGate", boomGateGeo),
      () => reg("drainpipe", drainpipeGeo),
      () => reg("birch", birchGeo),
      () => reg("bush", bushGeo),
      () => reg("rock", rockGeo),
      () => reg("tuft", tuftGeo, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide })),
      () => reg("barrelRed", barrelGeo, new THREE.MeshLambertMaterial({ color: 0xffffff }), "barrel"),
      () => reg("barrelBlue", barrelGeo, new THREE.MeshLambertMaterial({ color: 0xffffff }), "barrel"),
      () => reg("barrelRust", barrelGeo, new THREE.MeshLambertMaterial({ color: 0xffffff }), "barrel"),
    ];
  }

  private dressingTypeSteps(): WorldBuildStep[] {
    if (this.dressingRegsDone || this.propRegistry.hasType("wreckSedan")) {
      this.dressingRegsDone = true;
      return [];
    }
    const regs = this.dressingTypeRegs();
    const per = 7;
    const steps: WorldBuildStep[] = [];
    for (let i = 0; i < regs.length; i += per) {
      const slice = regs.slice(i, i + per);
      const last = i + per >= regs.length;
      steps.push({
        label: "CATALOGUING PROPS",
        weight: 18,
        run: () => {
          for (const fn of slice) fn();
          if (last) this.dressingRegsDone = true;
        },
      });
    }
    return steps;
  }

  /** Place one instanced dressing prop; returns its instance index. */
  private dressInst(
    type: string, x: number, y: number, z: number, yaw = 0,
    sx = 1, sy = 1, sz = 1, color?: number, tiltZ = 0,
  ): number {
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, tiltZ, "YZX"));
    m4.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(sx, sy, sz));
    return this.propRegistry.addInstancedProp(type, m4, color !== undefined ? new THREE.Color(color) : undefined);
  }

  /** Rotated-AABB solid collider for an instanced prop (mirrors kvBox extents). */
  private dressCollider(x: number, z: number, y0: number, y1: number, w: number, d: number, yaw = 0) {
    const c = Math.abs(Math.cos(yaw)), sn = Math.abs(Math.sin(yaw));
    const hw = (w * c + d * sn) / 2, hd = (w * sn + d * c) / 2;
    this.colliders.push({ t: "box", minX: x - hw, maxX: x + hw, minY: y0, maxY: y1, minZ: z - hd, maxZ: z + hd });
  }

  /** Train-station grounds: train.ts places crates/cars there after structures, so dressing keeps clear. */
  private dressExcluded(x: number, z: number): boolean {
    if (this.mapId === "krasnov_valley") return x > 200 && x < 262 && z > 282 && z < 330;
    return x > -92 && x < -12 && z > -78 && z < -22;
  }

  /** True when a loot crate spot sits within r (crates have no collider to stumbled-check). */
  private nearCrate(x: number, z: number, r: number): boolean {
    for (const c of this.lootCrates) {
      const dx = c.x - x, dz = c.z - z;
      if (dx * dx + dz * dz < r * r) return true;
    }
    return false;
  }

  private nearLadder(x: number, z: number, r: number): boolean {
    for (const l of this.ladders) {
      const dx = l.x - x, dz = l.z - z;
      if (dx * dx + dz * dz < r * r) return true;
    }
    return false;
  }

  /** Terrain height lifted onto bridge decks (Krasnov only; Sector 04 decks handled by terrain). */
  private dressGroundY(x: number, z: number): number {
    const gy = this.getHeight(x, z);
    return this.mapId === "krasnov_valley" ? this.kvDeckLift(x, z, gy) : gy;
  }

  /** Place one oil drum; RED barrels join the explosive registry (110 splash, host-resolved). */
  private placeBarrel(x: number, z: number, kind: "red" | "blue" | "rust", yaw = 0, yOverride?: number): boolean {
    const gy = yOverride ?? this.dressGroundY(x, z);
    const type = kind === "red" ? "barrelRed" : kind === "blue" ? "barrelBlue" : "barrelRust";
    const color = kind === "red" ? 0xb03324 : kind === "blue" ? 0x2c4a6b : 0x8a5a34;
    const idx = this.dressInst(type, x, gy, z, yaw, 1, 1, 1, color);
    this.colliders.push({ t: "cyl", x, z, r: 0.34, minY: gy, maxY: gy + 0.92 });
    if (kind === "red") this.explosiveBarrels.push({ x, y: gy + 0.5, z, alive: true, type, idx });
    return true;
  }

  /** Hide an exploded barrel instance (zero-scale; called on every peer). */
  hideBarrel(i: number) {
    const b = this.explosiveBarrels[i];
    if (b) this.propRegistry.zeroInstance(b.type, b.idx);
  }

  /** Local detonation mark (shooter's client prediction; host/event confirm via hideBarrel). */
  explodeBarrelLocal(i: number): boolean {
    const b = this.explosiveBarrels[i];
    if (!b || !b.alive) return false;
    b.alive = false;
    this.hideBarrel(i);
    return true;
  }

  /** Segment-vs-barrel sphere test (r = 0.55 m at barrel centre height). */
  raycastBarrel(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number): { i: number; t: number } | null {
    let best: { i: number; t: number } | null = null;
    const R = 0.55;
    for (let i = 0; i < this.explosiveBarrels.length; i++) {
      const b = this.explosiveBarrels[i];
      if (!b.alive) continue;
      const ox = origin.x - b.x, oy = origin.y - b.y, oz = origin.z - b.z;
      const tca = -(ox * dir.x + oy * dir.y + oz * dir.z);
      if (tca < 0.05 || tca > maxDist || (best && tca - 0.55 >= best.t)) continue;
      const d2 = ox * ox + oy * oy + oz * oz - tca * tca;
      if (d2 > R * R) continue;
      const t = tca - Math.sqrt(Math.max(0, R * R - d2));
      if (t > 0.05 && t <= maxDist && (!best || t < best.t)) best = { i, t };
    }
    return best;
  }

  /** Yaw that aims a prop's local +X along (dx,dz). */
  private yawForX(dx: number, dz: number): number {
    return Math.atan2(-dz, dx);
  }

  /**
   * Street-level dressing along every road segment (both maps): gooseneck
   * streetlights, utility poles with sagging span cables, guardrail rails,
   * burned-out wrecks as lane cover, plus per-POI yard clutter (dumpsters,
   * pallets, spools, transformers, oil drums, hydrants, jersey barriers,
   * cones) ring-scattered into verified-free ground. Krasnov adds bus
   * shelters with breakable glass, traffic signals, highway direction
   * boards, checkpoint boom gates and extra chain-link perimeters.
   */
  private dressStreets() {
    this.indexCollidersSoFar();
    const rng = mulberry32(9027);
    const cableGeos: THREE.BufferGeometry[] = [];
    for (const [ax, az, bx, bz] of ROADS) {
      const segLen = Math.hypot(bx - ax, bz - az);
      if (segLen < 30) continue;
      const dx = (bx - ax) / segLen, dz = (bz - az) / segLen, px = -dz, pz = dx;
      const yawRoad = Math.atan2(dx, dz);
      // gooseneck streetlights, alternating sides
      let side = 1;
      for (let s = 16; s < segLen - 10; s += 47) {
        side = -side;
        const x = ax + dx * s + px * 6.9 * side, z = az + dz * s + pz * 6.9 * side;
        const gy = this.dressGroundY(x, z);
        if (gy < WATER_Y + 0.4 || roadDistance(x, z) < 5.4 || !this.railClear(x, z, 3.5) || this.isBlocked(x, z, 0.7) || this.nearCrate(x, z, 1.8) || this.dressExcluded(x, z)) continue;
        this.dressInst("streetlight", x, gy, z, this.yawForX(-px * side, -pz * side));
        this.colliders.push({ t: "cyl", x, z, r: 0.16, minY: gy, maxY: gy + 7 });
      }
      // utility poles (far side) chained by sagging cable spans
      const poleTops: (THREE.Vector3 | null)[] = [];
      const poleYaw = this.yawForX(px, pz);
      const armDir = { x: Math.cos(poleYaw), z: -Math.sin(poleYaw) };
      for (let s = 20; s < segLen - 12; s += 59) {
        const x = ax + dx * s - px * 8.6, z = az + dz * s - pz * 8.6;
        const gy = this.dressGroundY(x, z);
        if (gy < WATER_Y + 0.4 || roadDistance(x, z) < 6.2 || !this.railClear(x, z, 4) || this.isBlocked(x, z, 0.8) || this.nearCrate(x, z, 1.8) || this.dressExcluded(x, z)) {
          poleTops.push(null);
          continue;
        }
        this.dressInst("powerPole", x, gy, z, poleYaw);
        this.colliders.push({ t: "cyl", x, z, r: 0.2, minY: gy, maxY: gy + 9.4 });
        poleTops.push(new THREE.Vector3(x, gy, z));
      }
      for (let i = 0; i + 1 < poleTops.length; i++) {
        const a = poleTops[i], b = poleTops[i + 1];
        if (!a || !b || a.distanceTo(b) > 140) continue;
        for (const off of [-1.2, -0.4, 0.4, 1.2]) {
          const pa = a.clone().add(new THREE.Vector3(armDir.x * off, 8.98, armDir.z * off));
          const pb = b.clone().add(new THREE.Vector3(armDir.x * off, 8.98, armDir.z * off));
          const mid = pa.clone().add(pb).multiplyScalar(0.5);
          mid.y -= 1.5;
          const curve = new THREE.QuadraticBezierCurve3(pa, mid, pb);
          cableGeos.push(paint(new THREE.TubeGeometry(curve, 6, 0.035, 5), 0x1e2018));
        }
      }
      // guardrail rails in 18 m chunks with junction gaps (posts on Sector 04)
      for (let s = 9; s < segLen - 6; s += 18) {
        for (const sgn of [-1, 1]) {
          const x = ax + dx * (s + 9) + px * 6.05 * sgn, z = az + dz * (s + 9) + pz * 6.05 * sgn;
          if (roadDistance(x, z) < 10) continue;
          const gyT = this.dressGroundY(x, z);
          if (gyT < WATER_Y + 0.35) continue;
          if (this.mapId === "krasnov_valley" && Math.abs(gyT - this.getHeight(x, z)) > 0.6) continue; // bridge decks have rails
          this.kvBox("steel", x, gyT + 0.62, z, 0.07, 0.28, 17, 0x8a9298, yawRoad, false);
          if (this.mapId !== "krasnov_valley") {
            for (const ps of [s, s + 18]) {
              const pxx = ax + dx * ps + px * 6.05 * sgn, pzz = az + dz * ps + pz * 6.05 * sgn;
              this.dressInst("guardPost", pxx, this.dressGroundY(pxx, pzz), pzz);
            }
          }
        }
      }
      // burned-out wrecks angled on the shoulder as tactical cover
      let nextWreck = 90 + rng() * 120;
      for (let s = 12; s < segLen - 14; s += 10) {
        if (s < nextWreck) continue;
        nextWreck = s + 190 + rng() * 190;
        const sgn = rng() < 0.5 ? -1 : 1;
        const x = ax + dx * s + px * 4.4 * sgn, z = az + dz * s + pz * 4.4 * sgn;
        const gy = this.dressGroundY(x, z);
        if (gy < WATER_Y + 0.35 || !this.railClear(x, z, 5) || roadDistance(x, z) < 3 || this.isBlocked(x, z, 2.4) || this.nearCrate(x, z, 3.4) || this.dressExcluded(x, z)) continue;
        const roll = rng();
        const type = roll < 0.45 ? "wreckSedan" : roll < 0.72 ? "wreckTruck" : "wreckVan";
        const dims = type === "wreckTruck" ? { w: 2.5, d: 8.0, h: 3.1, off: 0.4 } : type === "wreckVan" ? { w: 2.0, d: 4.7, h: 2.0, off: 0.1 } : { w: 1.9, d: 4.5, h: 1.5, off: 0 };
        const yaw = yawRoad + (0.3 + rng() * 0.35) * (rng() < 0.5 ? -1 : 1) + (rng() < 0.28 ? Math.PI : 0);
        const burnt = rng() < 0.3;
        const tint = burnt ? 0x6a625a : [0xffffff, 0xc9b8a6, 0x9a8d84, 0xb0a49a, 0x8f8578][Math.floor(rng() * 5)];
        this.dressInst(type, x, gy, z, yaw, 1, 1, 1, tint);
        this.dressCollider(x + Math.sin(yaw) * dims.off, z + Math.cos(yaw) * dims.off, gy, gy + dims.h, dims.w, dims.d, yaw);
        // cone spill behind the wreck
        const bx2 = x - Math.sin(yaw) * 4, bz2 = z - Math.cos(yaw) * 4;
        for (let ci = 0; ci < 3; ci++) {
          this.dressInst("cone", bx2 + (rng() - 0.5) * 2.4, this.dressGroundY(bx2, bz2), bz2 + (rng() - 0.5) * 2.4, rng() * TAU);
        }
      }
    }
    if (cableGeos.length) {
      const mesh = new THREE.Mesh(merge(cableGeos), new THREE.MeshLambertMaterial({ vertexColors: true }));
      mesh.castShadow = false;
      this.group.add(mesh);
    }

    /* POI yard clutter: ring-placed into verified-free ground */
    for (const poi of this.pois) {
      // STADIUM is a sealed bowl (tiers/pitch/canyons): the ring scatter would
      // drop dumpsters into the under-stair voids and seating — skip it there
      if (poi.name === "STADIUM") continue;
      const prng = mulberry32((((poi.x * 1000) | 0) * 31 + ((poi.z * 1000) | 0) * 7919) >>> 0);
      const yardOk = (x: number, z: number, r: number) => {
        if (this.getHeight(x, z) < WATER_Y + 0.25) return false;
        if (roadDistance(x, z) < 3.4 || !this.railClear(x, z, 4) || this.isBlocked(x, z, r)) return false;
        if (this.nearLadder(x, z, 3.2)) return false;
        if (this.nearCrate(x, z, 2.6)) return false;
        if (this.dressExcluded(x, z)) return false;
        if (this.mapId === "krasnov_valley" && x > -416 && x < -364 && z > -222 && z < 134) return false; // airfield runway strip
        return true;
      };
      const ringPt = (rMin: number, rMax: number): [number, number] => {
        const a = prng() * TAU, rr = lerp(rMin, rMax, prng());
        return [poi.x + Math.cos(a) * rr, poi.z + Math.sin(a) * rr];
      };
      // dumpsters
      for (let i = 0; i < 3; i++) {
        for (let t = 0; t < 8; t++) {
          const [x, z] = ringPt(poi.r * 0.35, poi.r * 0.8);
          if (!yardOk(x, z, 1.4)) continue;
          const gy = this.getHeight(x, z), yaw = prng() * Math.PI;
          this.dressInst("dumpster", x, gy, z, yaw);
          this.dressCollider(x, z, gy, gy + 1.45, 2.2, 1.25, yaw);
          break;
        }
      }
      // pallet stacks
      for (let i = 0; i < 3; i++) {
        for (let t = 0; t < 8; t++) {
          const [x, z] = ringPt(poi.r * 0.3, poi.r * 0.75);
          if (!yardOk(x, z, 1.0)) continue;
          const gy = this.getHeight(x, z), yaw = prng() * Math.PI, n = 1 + Math.floor(prng() * 4);
          for (let lvl = 0; lvl < n; lvl++) this.dressInst("pallet", x, gy + lvl * 0.15, z, yaw);
          if (n >= 3) this.dressCollider(x, z, gy, gy + n * 0.15, 1.25, 1.05, yaw);
          break;
        }
      }
      // cable spool + transformer
      for (const [type, chance, cw, cd, ch] of [
        ["spool", 0.5, 1.7, 1.7, 1.6],
        ["transformer", 0.65, 1.8, 1.3, 1.8],
      ] as const) {
        if (prng() > chance) continue;
        for (let t = 0; t < 8; t++) {
          const [x, z] = ringPt(poi.r * 0.35, poi.r * 0.8);
          if (!yardOk(x, z, 1.2)) continue;
          const gy = this.getHeight(x, z), yaw = prng() * Math.PI;
          this.dressInst(type, x, gy, z, yaw);
          this.dressCollider(x, z, gy, gy + ch, cw, cd, yaw);
          break;
        }
      }
      // oil-drum clusters (at least one explosive red per cluster)
      for (let c = 0; c < 2; c++) {
        for (let t = 0; t < 10; t++) {
          const [cx0, cz0] = ringPt(poi.r * 0.3, poi.r * 0.8);
          if (!yardOk(cx0, cz0, 1.6)) continue;
          const n = 3 + Math.floor(prng() * 3);
          for (let bi = 0; bi < n; bi++) {
            const x = cx0 + (bi % 3 - 1) * 0.78 + (prng() - 0.5) * 0.2;
            const z = cz0 + (Math.floor(bi / 3) - 0.5) * 0.78 + (prng() - 0.5) * 0.2;
            if (!yardOk(x, z, 0.6)) continue;
            const kind = bi === 0 ? "red" : prng() < 0.35 ? "red" : prng() < 0.55 ? "blue" : "rust";
            this.placeBarrel(x, z, kind as "red" | "blue" | "rust", prng() * TAU);
          }
          break;
        }
      }
      // fire hydrant + jersey pair + cone line
      for (let t = 0; t < 8; t++) {
        const [x, z] = ringPt(poi.r * 0.55, poi.r * 0.85);
        if (!yardOk(x, z, 0.6)) continue;
        const gy = this.getHeight(x, z);
        this.dressInst("hydrant", x, gy, z, prng() * TAU);
        this.colliders.push({ t: "cyl", x, z, r: 0.26, minY: gy, maxY: gy + 0.75 });
        break;
      }
      for (let t = 0; t < 8; t++) {
        const [x, z] = ringPt(poi.r * 0.5, poi.r * 0.8);
        if (!yardOk(x, z, 1.8)) continue;
        const gy = this.getHeight(x, z), a = prng() * TAU;
        const jx = Math.cos(a), jz = Math.sin(a);
        for (const sgn of [-1, 1]) {
          const bx3 = x + jx * 1.5 * sgn, bz3 = z + jz * 1.5 * sgn;
          const yaw = Math.atan2(jx, jz);
          this.dressInst("jersey", bx3, this.getHeight(bx3, bz3), bz3, yaw);
          this.dressCollider(bx3, bz3, gy, gy + 1.0, 2.65, 0.6, yaw);
        }
        break;
      }
      for (let t = 0; t < 6; t++) {
        const [x, z] = ringPt(poi.r * 0.4, poi.r * 0.8);
        if (!yardOk(x, z, 0.8)) continue;
        const a = prng() * TAU;
        for (let ci = 0; ci < 4; ci++) {
          const cx4 = x + Math.cos(a) * ci * 1.6, cz4 = z + Math.sin(a) * ci * 1.6;
          this.dressInst("cone", cx4, this.dressGroundY(cx4, cz4), cz4, prng() * TAU);
        }
        break;
      }
      // parked wreck in the yard (extra cover off the road line)
      if (prng() < 0.75) {
        for (let t = 0; t < 8; t++) {
          const [x, z] = ringPt(poi.r * 0.45, poi.r * 0.85);
          if (!yardOk(x, z, 2.6)) continue;
          const gy = this.getHeight(x, z), yaw = prng() * TAU;
          const type = prng() < 0.6 ? "wreckSedan" : "wreckVan";
          this.dressInst(type, x, gy, z, yaw, 1, 1, 1, prng() < 0.3 ? 0x6a625a : 0xffffff);
          this.dressCollider(x, z, gy, gy + 1.8, 2.0, 4.6, yaw);
          break;
        }
      }
    }

    if (this.mapId !== "krasnov_valley") {
      // Sector 04 light pass: signals + boom at the hub, signs on the ring
      this.dressInst("trafficLight", 6, this.getHeight(6, 14), 14, 2.6);
      this.colliders.push({ t: "cyl", x: 6, z: 14, r: 0.15, minY: 0, maxY: 5 });
      this.dressInst("boomGate", 9, this.getHeight(9, 222), 222, this.yawForX(1, 0.2), 1, 1, 1, undefined, -1.05);
      this.dressCollider(9, 222, this.getHeight(9, 222), this.getHeight(9, 222) + 1.1, 0.6, 0.6);
      this.dressSign(-38, 58, 0.7, "CROSSROADS ->");
      this.dressSign(148, -44, -2.2, "DOWNTOWN <-");
      this.dressSign(-162, 128, 1.9, "OLD FARM ->");
      this.snapshotDressingCounts();
      return;
    }

    /* Krasnov hand-placed infrastructure */
    const busStops: [number, number, "x" | "z", number][] = [
      [-26, 47, "x", 1], [362, 52, "x", -1], [208, 286, "x", 1], [266, 452, "z", 1], [-352, -313, "x", -1],
    ];
    for (const [x, z, along, bs] of busStops) if (!this.isBlocked(x, z, 2)) this.dressBusStop(x, z, along, bs);
    // traffic signals searched onto free roadside ground just outside each POI pad
    for (const poi of this.pois) {
      const srng = mulberry32((((poi.x * 1000) | 0) * 131 + ((poi.z * 1000) | 0) * 17) >>> 0);
      const baseA = srng() * TAU;
      let placedSig = false;
      for (let t = 0; t < 24 && !placedSig; t++) {
        const a = baseA + (t * TAU) / 24;
        for (const rr of [poi.r + 5, poi.r + 13, poi.r - 5]) {
          const x = poi.x + Math.cos(a) * rr, z = poi.z + Math.sin(a) * rr;
          const rd = roadDistance(x, z);
          if (rd < 6 || rd > 18) continue;
          if (this.isBlocked(x, z, 0.5) || this.nearCrate(x, z, 1.8) || this.dressExcluded(x, z)) continue;
          const gy = this.getHeight(x, z);
          const yaw = Math.atan2(poi.x - x, poi.z - z) + Math.PI / 2;
          this.dressInst("trafficLight", x, gy, z, yaw);
          this.colliders.push({ t: "cyl", x, z, r: 0.15, minY: gy, maxY: gy + 5 });
          placedSig = true;
          break;
        }
      }
    }
    const signs: [number, number, number, string][] = [
      [-326, -140, -2.6, "DOWNTOWN ->"], [-318, 150, 0.4, "AIRFIELD <-"], [398, 300, -1.8, "CARGO PORT ->"],
      [330, 312, 2.9, "GRAND STATION"], [408, -60, 2.8, "MEGA DEPOT <-"], [238, -80, -0.4, "STADIUM ->"],
      [-150, -392, 1.2, "HYDRO DAM ->"], [-306, -286, 2.2, "GARRISON BASE"],
    ];
    for (const [x, z, yaw, text] of signs) this.dressSign(x, z, yaw, text);
    const booms: [number, number, number][] = [
      [-348, -318, 0.8], [268, 446, 2.4], [-150, -412, 1.4], [-372, -44, -0.6],
    ];
    for (const [x, z, yaw] of booms) {
      const gy = this.getHeight(x, z);
      this.dressInst("boomGate", x, gy, z, yaw, 1, 1, 1, undefined, -1.05);
      this.dressCollider(x, z, gy, gy + 1.1, 0.6, 0.6, yaw);
    }
    // extra shoot-through chain-link perimeters (bullet:false colliders)
    this.kvChainFence(334, 327, 362, 327); // Mega Depot south approach, west of the gate gap
    this.kvChainFence(372, 327, 402, 327);
    this.chainlinkRun(352, 327, 372, 327, 2.4, true); // torn middle run
    this.kvChainFence(262, 455, 330, 455); // Cargo Port east perimeter
    this.kvChainFence(-324, -80, -324, -12); // Airfield apron west edge
    this.kvChainFence(-324, 4, -324, 64);
    this.snapshotDressingCounts();
  }

  /** Transit shelter: posts, roof, bench and a breakable glass back along `along` (backSign = back side). */
  private dressBusStop(x: number, z: number, along: "x" | "z", backSign: number) {
    const gy = this.dressGroundY(x, z);
    const L = 3.8, W = 1.4;
    const off = (a: number, b: number): [number, number] => (along === "x" ? [x + a, z + b] : [x + b, z + a]);
    for (const la of [-L / 2 + 0.15, L / 2 - 0.15]) {
      for (const bs of [-1, 1]) {
        const [px2, pz2] = off(la, bs * (W / 2 - 0.08));
        this.block("steel", px2, gy + 1.3, pz2, 0.12, 2.6, 0.12, 0x59616a);
      }
    }
    const rc = off(0, 0);
    if (along === "x") this.block("metal", rc[0], gy + 2.62, rc[1], L + 0.3, 0.1, W + 0.25, 0x707b84, false);
    else this.block("metal", rc[0], gy + 2.62, rc[1], W + 0.25, 0.1, L + 0.3, 0x707b84, false);
    const bc = off(0, backSign * (W / 2 - 0.28));
    if (along === "x") this.block("wood", bc[0], gy + 0.58, bc[1], L - 0.7, 0.09, 0.42, 0x6e5136);
    else this.block("wood", bc[0], gy + 0.58, bc[1], 0.42, 0.09, L - 0.7, 0x6e5136);
    const gc = off(0, backSign * (W / 2 - 0.04));
    this.addGlass(gc[0], gy + 1.45, gc[1], L - 0.5, 1.8, along, 0.14);
    // route sign pole at the shelter end
    const [sx2, sz2] = off(L / 2 + 0.7, 0);
    this.block("steel", sx2, gy + 1.15, sz2, 0.09, 2.3, 0.09, 0x59616a);
    this.block("metal", sx2, gy + 2.05, sz2, along === "x" ? 0.7 : 0.06, 0.5, along === "x" ? 0.06 : 0.7, 0xd8d3c3, false);
  }

  /** Green highway direction board on twin posts with a matching green back. */
  private dressSign(x: number, z: number, yaw: number, text: string) {
    const gy = this.dressGroundY(x, z);
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    for (const sgn of [-1, 1]) {
      const px2 = x + rx * 1.5 * sgn, pz2 = z + rz * 1.5 * sgn;
      this.block("steel", px2, gy + 1.6, pz2, 0.12, 3.2, 0.12, 0x59616a);
    }
    const boardGeo = new THREE.PlaneGeometry(3.7, 1.05);
    {
      const [u0, v0, u1, v1] = Tex.highwayAtlasUV(text);
      const uv = boardGeo.getAttribute("uv");
      for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
    }
    if (!this.highwayMatCache) this.highwayMatCache = new THREE.MeshLambertMaterial({ map: Tex.highwayAtlasTexture() });
    const board = new THREE.Mesh(boardGeo, this.highwayMatCache);
    board.position.set(x, gy + 3.0, z);
    board.rotation.y = yaw;
    this.group.add(board);
    const back = new THREE.Mesh(
      new THREE.PlaneGeometry(3.7, 1.05),
      new THREE.MeshLambertMaterial({ color: 0x16603a }),
    );
    back.position.set(x - fx * 0.05, gy + 3.0, z - fz * 0.05);
    back.rotation.y = yaw + Math.PI;
    this.group.add(back);
    this.dressCollider(x, z, gy, gy + 1.4, 3.4, 0.4, yaw + Math.PI / 2);
  }

  /**
   * Natural polish: riverbank rocks/bushes/tufts, quarry cliff boulders and
   * meadow scatter (birch groves, scrub concealment, tall grass) — always
   * clear of roads, the runway, rail and POI pads.
   */
  private dressNature() {
    this.indexCollidersSoFar();
    const rng = mulberry32(777);
    const clear = (x: number, z: number, roadMin: number, blockR: number) => {
      const gy = this.getHeight(x, z);
      if (gy < WATER_Y + 0.35) return false;
      if (roadDistance(x, z) < roadMin) return false;
      if (!this.railClear(x, z, 5.5)) return false;
      for (const poi of this.pois) if (Math.hypot(x - poi.x, z - poi.z) < poi.r + 4) return false;
      if (this.mapId === "krasnov_valley") {
        if (x > -418 && x < -362 && z > -224 && z < 136) return false; // runway shelf
        const [rd] = riverInfo(x, z);
        if (rd < 8.5) return false; // riverbanks handled explicitly below
      }
      if (Math.abs(this.getHeight(x + 2, z) - this.getHeight(x - 2, z)) > 2.6) return false;
      if (Math.abs(this.getHeight(x, z + 2) - this.getHeight(x, z - 2)) > 2.6) return false;
      return !this.isBlocked(x, z, blockR);
    };
    const placeRock = (x: number, z: number, s: number) => {
      const gy = this.getHeight(x, z);
      this.dressInst("rock", x, gy - s * 0.34, z, rng() * TAU, s, s * (0.8 + rng() * 0.4), s);
      if (s > 1.25) this.colliders.push({ t: "cyl", x, z, r: s * 0.72, minY: gy - 0.4, maxY: gy + s * 0.62 });
    };
    const placeBush = (x: number, z: number) => {
      const s = 0.8 + rng() * 0.9;
      this.dressInst("bush", x, this.getHeight(x, z) - 0.08, z, rng() * TAU, s, s, s);
    };
    const placeTufts = (x: number, z: number, n: number) => {
      for (let i = 0; i < n; i++) {
        const tx = x + (rng() - 0.5) * 2.2, tz = z + (rng() - 0.5) * 2.2;
        const gy = this.getHeight(tx, tz);
        if (gy < WATER_Y + 0.3) continue;
        const s = 0.7 + rng() * 0.8;
        this.dressInst("tuft", tx, gy - 0.03, tz, rng() * TAU, s, s, s);
      }
    };

    if (this.mapId === "krasnov_valley") {
      // riverbanks: rocks, scrub and grass along the carved channel
      for (let i = 0; i < RIVER_SAMPLES.length; i += 2) {
        const s0 = RIVER_SAMPLES[i];
        const s1 = RIVER_SAMPLES[Math.min(RIVER_SAMPLES.length - 1, i + 2)];
        let tx = s1.x - s0.x, tz = s1.z - s0.z;
        const tl = Math.hypot(tx, tz) || 1;
        tx /= tl; tz /= tl;
        for (const sgn of [-1, 1]) {
          if (rng() < 0.3) continue;
          const d = 9.5 + rng() * 7;
          const x = s0.x - tz * d * sgn, z = s0.z + tx * d * sgn;
          const gy = this.getHeight(x, z);
          if (gy < WATER_Y + 1.0 || gy > 10 || roadDistance(x, z) < 4.5 || !this.railClear(x, z, 5) || this.isBlocked(x, z, 1.0)) continue;
          const roll = rng();
          if (roll < 0.45) placeRock(x, z, 0.5 + rng() * 1.4);
          else if (roll < 0.78) placeBush(x, z);
          else placeTufts(x, z, 3);
        }
      }
      // quarry cliff boulders on the bench ring
      for (let i = 0; i < 70; i++) {
        const a = rng() * TAU, rr = 52 + rng() * 44;
        const x = 350 + Math.cos(a) * rr, z = -360 + Math.sin(a) * rr;
        if (roadDistance(x, z) < 5 || !this.railClear(x, z, 6) || this.isBlocked(x, z, 1.4)) continue;
        placeRock(x, z, 1 + rng() * 2.3);
      }
    }

    // meadow scatter (both maps; Krasnov counts scaled up)
    const scale = this.mapId === "krasnov_valley" ? 1 : 0.35;
    const targets: [string, number][] = [
      ["birch", Math.round(150 * scale)],
      ["bush", Math.round(550 * scale)],
      ["tuft", Math.round(1300 * scale)],
      ["rock", Math.round(120 * scale)],
    ];
    for (const [kind, target] of targets) {
      let placed = 0;
      for (let t = 0; t < target * 30 && placed < target; t++) {
        const x = (rng() * 2 - 1) * PLAY_RADIUS, z = (rng() * 2 - 1) * PLAY_RADIUS;
        if (Math.hypot(x, z) > PLAY_RADIUS - 4) continue;
        if (kind === "birch" && fbm(x * 0.035 + 7, z * 0.035 + 3, 2) < 0.5 && rng() > 0.12) continue; // grove clumps
        if (!clear(x, z, kind === "tuft" ? 3.4 : 4.6, kind === "birch" ? 1.0 : 0.7)) continue;
        if (kind === "birch") {
          const gy = this.getHeight(x, z), s = 0.85 + rng() * 0.5;
          this.dressInst("birch", x, gy - 0.1, z, rng() * TAU, s, s, s);
          this.colliders.push({ t: "cyl", x, z, r: 0.3, minY: gy, maxY: gy + 3.4 });
        } else if (kind === "bush") placeBush(x, z);
        else if (kind === "rock") placeRock(x, z, 0.5 + rng() * 1.5);
        else placeTufts(x, z, 1);
        placed++;
      }
    }
    this.snapshotDressingCounts();
  }

  /** Rooftop kit: HVAC units, exhaust ducts, water tank, dish, sandbag nest, hatch bulkhead. */
  private dressRoof(cx: number, cz: number, topY: number, w: number, d: number, seed: number, avoid: { x0: number; x1: number; z0: number; z1: number }[] = []) {
    const rng = mulberry32(seed);
    const placed: [number, number][] = [];
    // ladder top-out corridor (mirrors roofProps): inward -1.2..6.2 m, lateral < 2.6 m stays clear
    const inLadderTop = (x: number, z: number) => {
      for (const l of this.ladders) {
        const dx = x - l.x, dz = z - l.z;
        const inw = -(dx * l.nx + dz * l.nz);
        const lat = Math.abs(dx * l.nz - dz * l.nx);
        if (inw > -1.2 && inw < 6.2 && lat < 2.6) return true;
      }
      return false;
    };
    const corners: [number, number][] = [
      [cx - w / 2 + 1.6, cz - d / 2 + 1.6], [cx + w / 2 - 1.6, cz - d / 2 + 1.6],
      [cx - w / 2 + 1.6, cz + d / 2 - 1.6], [cx + w / 2 - 1.6, cz + d / 2 - 1.6],
    ];
    const spot = (margin: number): [number, number] | null => {
      for (let t = 0; t < 12; t++) {
        const x = cx + (rng() * 2 - 1) * (w / 2 - margin);
        const z = cz + (rng() * 2 - 1) * (d / 2 - margin);
        if (avoid.some((r) => x > r.x0 - 1 && x < r.x1 + 1 && z > r.z0 - 1 && z < r.z1 + 1)) continue;
        if (inLadderTop(x, z)) continue; // keep every ladder top-out landing + escape clear
        if (corners.some(([qx, qz]) => Math.hypot(qx - x, qz - z) < 3.4)) continue; // zipline anchor corners stay clear
        if (this.nearCrate(x, z, 2.4)) continue;
        if (placed.some(([px2, pz2]) => Math.hypot(px2 - x, pz2 - z) < 3.4)) continue;
        placed.push([x, z]);
        return [x, z];
      }
      return null;
    };
    const nHvac = 2 + Math.floor(rng() * 3);
    for (let i = 0; i < nHvac; i++) {
      const s = spot(2.4);
      if (!s) break;
      const yaw = (Math.floor(rng() * 4) * Math.PI) / 2 + (rng() - 0.5) * 0.2;
      this.dressInst("hvac", s[0], topY, s[1], yaw);
      this.dressCollider(s[0], s[1], topY, topY + 1.15, 2.3, 1.7, yaw);
    }
    for (let i = 0; i < 2; i++) {
      const s = spot(1.6);
      if (!s) break;
      this.dressInst("duct", s[0], topY, s[1], rng() * TAU);
      this.colliders.push({ t: "cyl", x: s[0], z: s[1], r: 0.42, minY: topY, maxY: topY + 1.7 });
    }
    if (rng() < 0.4) {
      const s = spot(3.2);
      if (s) {
        this.dressInst("waterTank", s[0], topY, s[1], rng() * TAU);
        this.colliders.push({ t: "cyl", x: s[0], z: s[1], r: 1.5, minY: topY, maxY: topY + 2.6 });
      }
    }
    if (rng() < 0.5) {
      const s = spot(1.8);
      if (s) this.dressInst("dish", s[0], topY, s[1], rng() * TAU);
    }
    if (rng() < 0.45) {
      // sandbag firing nest against a parapet edge
      const edge = Math.floor(rng() * 4);
      const along = (rng() * 2 - 1) * (w / 2 - 3);
      const bx5 = edge === 0 ? cx + along : edge === 1 ? cx + along : edge === 2 ? cx - w / 2 + 1.3 : cx + w / 2 - 1.3;
      const bz5 = edge === 0 ? cz - d / 2 + 1.3 : edge === 1 ? cz + d / 2 - 1.3 : cz + along * (d / w);
      const yaw = edge < 2 ? 0 : Math.PI / 2;
      const nearCorner = Math.abs(bx5 - cx) > w / 2 - 4.5 && Math.abs(bz5 - cz) > d / 2 - 4.5;
      if (!nearCorner && !inLadderTop(bx5, bz5) && !this.nearCrate(bx5, bz5, 2.6) && !avoid.some((r) => bx5 > r.x0 - 1 && bx5 < r.x1 + 1 && bz5 > r.z0 - 1 && bz5 < r.z1 + 1)) {
        this.dressInst("sandbag", bx5, topY, bz5, yaw);
        this.dressCollider(bx5, bz5, topY, topY + 1.05, 3.2, 0.95, yaw);
      }
    }
    const hs = spot(2.2);
    if (hs) {
      this.block("concrete", hs[0], topY + 0.55, hs[1], 2.1, 1.1, 2.0, 0x8a8478);
      this.block("metal", hs[0], topY + 1.16, hs[1], 2.3, 0.12, 2.2, 0x596066, false);
    }
  }

  /** Snapshot per-type instance counts for audits/perf reporting. */
  private snapshotDressingCounts() {
    const types = [
      "wreckSedan", "wreckTruck", "wreckVan", "forklift", "dumpster", "pallet", "spool", "transformer",
      "streetlight", "powerPole", "trafficLight", "hydrant", "cone", "hvac", "duct", "waterTank", "dish",
      "sandbag", "jersey", "boomGate", "drainpipe", "birch", "bush", "rock", "tuft",
      "barrelRed", "barrelBlue", "barrelRust", "container", "guardPost", "dash",
    ];
    for (const t of types) this.dressingCounts[t] = this.propRegistry.instanceCount(t);
    this.dressingCounts["barrelRedExplosive"] = this.explosiveBarrels.length;
  }

  /* ------------------------------------------------------ interior dressing
   * Role furniture placed on perimeter walls only (door lanes, corridors and
   * stairwells stay clear). Callers switch curTier to interiorDetailChunk so
   * everything merges into the 110 m cull tier on Krasnov.
   */

  /** Office floor: desk clusters with monitors/chairs, server racks with LED
   *  strips, filing cabinets, whiteboard, reception counter offset from the door. */
  private furnishOffice(cx: number, cz: number, w: number, d: number, y: number, doorSide: Side) {
    const backSign = doorSide === "S" ? -1 : doorSide === "N" ? 1 : 0;
    const backZ = cz + backSign * (d / 2 - 0.55);
    const deskRow = (alongX: boolean, fixed: number, from: number, to: number) => {
      for (let a = from; a <= to; a += 2.1) {
        if (Math.abs(a) < 1.8) continue; // keep the centre aisle clear
        const x = alongX ? cx + a : fixed, z = alongX ? fixed : cz + a;
        const dirSign = alongX ? -Math.sign(fixed - cz) || 1 : -Math.sign(fixed - cx) || 1;
        if (alongX) {
          this.block("wood", x, y + 0.74, z, 1.8, 0.08, 0.85, 0x6e5136, false);
          this.block("metal", x - 0.4, y + 1.0, z + dirSign * 0.18, 0.58, 0.42, 0.07, 0x14181d, false); // monitor
          this.block("metal", x + 0.45, y + 0.82, z, 0.34, 0.06, 0.26, 0x8a8f94, false); // keyboard slab
          this.block("metal", x - 0.3, y + 0.42, z - dirSign * 0.85, 0.52, 0.08, 0.5, 0x2e3236, false); // chair seat
          this.block("metal", x - 0.3, y + 0.75, z - dirSign * 1.08, 0.52, 0.62, 0.07, 0x2e3236, false); // chair back
          this.block("metal", x - 0.3, y + 0.2, z - dirSign * 0.85, 0.09, 0.4, 0.09, 0x3a3d40, false);
        } else {
          this.block("wood", x, y + 0.74, z, 0.85, 0.08, 1.8, 0x6e5136, false);
          this.block("metal", x + dirSign * 0.18, y + 1.0, z - 0.4, 0.07, 0.42, 0.58, 0x14181d, false);
          this.block("metal", x, y + 0.42, z - 0.3, 0.5, 0.08, 0.52, 0x2e3236, false);
          this.block("metal", x + dirSign * 1.08, y + 0.75, z - 0.3, 0.07, 0.62, 0.52, 0x2e3236, false);
          this.block("metal", x + dirSign * 0.85, y + 0.2, z - 0.3, 0.09, 0.4, 0.09, 0x3a3d40, false);
        }
      }
    };
    if (doorSide === "E" || doorSide === "W") {
      const fixedX = doorSide === "E" ? cx - (w / 2 - 0.95) : cx + (w / 2 - 0.95);
      deskRow(false, fixedX, -d / 2 + 3, d / 2 - 3);
    } else {
      deskRow(true, backZ, -w / 2 + 3, w / 2 - 3);
    }
    // server racks along the east wall with LED strips + blinkers
    for (let i = 0; i < 4; i++) {
      const rz = cz - d / 2 + 3.2 + i * 2.3;
      this.block("metal", cx + w / 2 - 0.75, y + 1.05, rz, 0.85, 2.1, 1.5, 0x23272c, false);
      for (const ly of [0.7, 1.15, 1.6]) {
        this.block("metal", cx + w / 2 - 1.2, y + ly, rz - 0.3, 0.04, 0.05, 0.28, i % 2 ? 0xffb020 : 0x53e08a, false);
      }
      const led = new THREE.Mesh(
        new THREE.PlaneGeometry(0.5, 0.08),
        new THREE.MeshBasicMaterial({ color: 0x53e08a, fog: false }),
      );
      led.position.set(cx + w / 2 - 1.21, y + 1.85, rz + 0.3);
      led.rotation.y = -Math.PI / 2;
      this.group.add(led);
      this.blinkers.push(led);
    }
    // filing cabinets along the west wall
    for (let i = 0; i < 3; i++) {
      const fz = cz - d / 2 + 3 + i * 1.4;
      this.block("metal", cx - w / 2 + 0.55, y + 0.72, fz, 0.55, 1.44, 1.05, 0x596066, false);
      for (const hy of [0.45, 0.8, 1.15]) this.block("metal", cx - w / 2 + 0.85, y + hy, fz, 0.04, 0.05, 0.4, 0x2e3236, false);
    }
    // whiteboard on the back wall + reception counter offset from the door
    if (doorSide !== "E" && doorSide !== "W") {
      this.block("plaster", cx + w / 4, y + 1.75, cz + backSign * (d / 2 - 0.18), 2.6, 1.25, 0.05, 0xe4e8e4, false);
      this.block("metal", cx - w / 4 - 1.9, y + 0.55, cz + backSign * (d / 2 - 0.75), 3.0, 1.1, 0.8, 0x3f4a54);
    } else {
      this.block("plaster", cx - (doorSide === "E" ? -1 : 1) * (w / 2 - 0.18), y + 1.75, cz, 0.05, 1.25, 2.6, 0xe4e8e4, false);
    }
  }

  /** One apartment unit: bed + wardrobe on the back wall, bookshelf on the cross wall. */
  private furnishApartUnit(cx: number, cz: number, uc: number, s3: number, yB: number, sign: number, T: number, D: number) {
    const backZ = cz - sign * (D / 2 - T);
    // bed (west end, headboard to the back wall)
    const bedX = cx + uc - s3 / 2 + 1.2, bedZ = backZ + sign * 1.15;
    this.block("wood", bedX, yB + 0.22, bedZ, 1.65, 0.3, 2.25, 0x6b4a2c, false);
    this.block("plaster", bedX, yB + 0.42, bedZ, 1.5, 0.16, 2.1, 0xd8d2c2, false);
    this.block("plaster", bedX, yB + 0.5, bedZ - sign * 0.45, 1.5, 0.1, 1.2, 0x74584a, false);
    this.block("plaster", bedX, yB + 0.52, bedZ + sign * 0.82, 0.7, 0.14, 0.42, 0xe8e2d2, false);
    this.block("wood", bedX, yB + 0.6, backZ + sign * 0.08, 1.65, 0.95, 0.14, 0x6b4a2c, false);
    // wardrobe (east end of the back wall)
    const wardX = cx + uc + s3 / 2 - 1.15;
    this.block("wood", wardX, yB + 1.05, backZ + sign * 0.38, 1.9, 2.1, 0.62, 0x5d4630, false);
    this.block("wood", wardX, yB + 1.05, backZ + sign * 0.72, 0.05, 1.7, 0.04, 0x2c2016, false);
    // bookshelf on the unit's west cross wall with book rows
    const shelfX = cx + uc - s3 / 2 + 0.32;
    this.block("wood", shelfX, yB + 0.85, bedZ, 0.4, 1.7, 1.7, 0x6b4a2c, false);
    const bookCols = [0x8a4a3a, 0x3f6d8e, 0x5a7a4a, 0xb08a3e, 0x707880];
    for (let sh = 0; sh < 3; sh++) {
      for (let bk = 0; bk < 5; bk++) {
        this.block("wood", shelfX + 0.24, yB + 0.45 + sh * 0.45, bedZ - 0.6 + bk * 0.3, 0.06, 0.3, 0.2, bookCols[(sh * 5 + bk) % 5], false);
      }
    }
  }

  /** Barracks extras: weapon racks, ammo crates, footlockers at the bunk feet. */
  private furnishBarracksExtras(cx: number, cz: number, yB: number) {
    for (const rx of [-9, -3, 3, 9]) {
      this.block("metal", cx + rx, yB + 1.35, cz - 5.32, 2.4, 1.5, 0.1, 0x3a4046, false);
      for (const wx of [-0.7, 0, 0.7]) {
        this.block("metal", cx + rx + wx, yB + 1.1, cz - 5.2, 0.09, 1.15, 0.09, 0x1e2124, false);
        this.block("wood", cx + rx + wx, yB + 0.45, cz - 5.2, 0.07, 0.3, 0.07, 0x74461f, false);
      }
    }
    for (let bx = -13.5; bx <= 13.5; bx += 2.7) {
      for (const sgn of [-1, 1]) {
        this.block("metal", cx + bx + 0.85, yB + 0.24, cz + sgn * 2.95, 0.85, 0.48, 0.45, 0x4a5560, false); // footlocker
      }
    }
    // ammo crate stacks in the south-east corner
    this.block("metal", cx + 14.2, yB + 0.35, cz + 4.3, 1.5, 0.7, 1.1, 0x55604a);
    this.block("metal", cx + 14.1, yB + 1.0, cz + 4.35, 1.3, 0.6, 1.0, 0x4c5844, false);
    this.block("wood", cx + 13.2, yB + 0.3, cz + 4.6, 1.1, 0.6, 0.9, 0x6e5136, false);
  }

  /** Warehouse floor craft: two forklifts (merged parts), checkout conveyor, cardboard stacks. */
  private furnishWarehouse(cx: number, cz: number, f0: number) {
    const forklift = (fx: number, fz: number, yaw: number) => {
      const part = (w: number, h: number, d: number, px: number, pz: number, py: number, col: number, collide = false) =>
        this.kvBox("metal", fx + px * Math.cos(yaw) + pz * Math.sin(yaw), f0 + py, fz - px * Math.sin(yaw) + pz * Math.cos(yaw), w, h, d, col, yaw, collide);
      part(1.15, 0.75, 2.0, 0, -0.2, 0.62, 0xd8a41e, true);
      part(1.05, 0.5, 0.7, 0, -1.35, 0.85, 0xd8a41e);
      part(0.5, 0.18, 0.5, 0, -0.5, 1.05, 0x2c2c30);
      part(1.1, 0.08, 1.6, 0, -0.35, 2.14, 0x3a3d40);
      part(0.12, 2.5, 0.14, -0.45, 1.05, 1.25, 0x2c2f33);
      part(0.12, 2.5, 0.14, 0.45, 1.05, 1.25, 0x2c2f33);
      part(0.95, 0.5, 0.06, 0, 1.13, 0.55, 0x44484c);
      part(0.14, 0.05, 1.1, -0.3, 1.7, 0.06, 0x565a5e);
      part(0.14, 0.05, 1.1, 0.3, 1.7, 0.06, 0x565a5e);
      part(0.24, 0.68, 0.68, -0.52, 0.75, 0.34, 0x1d1f22);
      part(0.24, 0.68, 0.68, 0.52, 0.75, 0.34, 0x1d1f22);
      part(0.2, 0.52, 0.52, -0.52, -1.15, 0.26, 0x1d1f22);
      part(0.2, 0.52, 0.52, 0.52, -1.15, 0.26, 0x1d1f22);
    };
    forklift(cx - 16, cz + 13, 0.5);
    forklift(cx + 19, cz - 13, -0.45);
    // checkout conveyor lane by the south doors
    this.block("metal", cx, f0 + 0.52, cz + 17.5, 9, 0.55, 1.15, 0x707b84);
    this.block("metal", cx, f0 + 0.86, cz + 16.95, 9, 0.12, 0.08, 0x3a4046, false);
    this.block("metal", cx, f0 + 0.86, cz + 18.05, 9, 0.12, 0.08, 0x3a4046, false);
    this.block("wood", cx - 3, f0 + 0.95, cz + 17.5, 1.1, 0.35, 0.8, 0xb08a5e, false);
    // cardboard box stacks at the rack-row ends
    const cardCols = [0xb08a5e, 0x9a7a52, 0xa88a64];
    for (const [sx2, sz2] of [[-24, -15], [24, 9], [-24, 15], [24, -15]] as const) {
      let lvl = 0;
      for (const [bw, bh, bo] of [[1.5, 0.65, 0], [1.3, 0.6, 0.3], [1.1, 0.55, -0.2]] as const) {
        this.block("wood", cx + sx2 + bo, f0 + 0.33 + lvl * 0.62, cz + sz2, bw, bh, 1.15, cardCols[lvl % 3], lvl === 0);
        lvl++;
      }
    }
  }

  /** Shop floor: shelving along both side walls with goods rows, counter stools. */
  private furnishShop(cx: number, cz: number, f0: number) {
    const goods = [0x8a4a3a, 0x3f6d8e, 0x5a7a4a, 0xb08a3e, 0xd8d3c3, 0x707880];
    for (const sgn of [-1, 1]) {
      this.block("wood", cx + sgn * 4.45, f0 + 0.95, cz, 0.55, 1.9, 3.6, 0x6e5136);
      for (const sy of [0.55, 1.05, 1.55]) {
        for (let gz = -1.4; gz <= 1.4; gz += 0.55) {
          this.block("wood", cx + sgn * 4.12, f0 + sy, cz + gz, 0.1, 0.3, 0.34, goods[Math.abs(Math.round(gz * 7 + sy * 3)) % 6], false);
        }
      }
    }
    // stock boxes behind the counter zone + stools
    this.block("wood", cx + 3.4, f0 + 0.4, cz - 3.4, 1.3, 0.8, 1.1, 0x8a6a44, false);
    this.block("wood", cx + 3.3, f0 + 1.05, cz - 3.3, 1.1, 0.5, 0.9, 0x9a7a52, false);
    for (const stx of [-2.6, -1.5, -0.4]) this.block("wood", cx + stx, f0 + 0.3, cz - 1.55, 0.42, 0.6, 0.42, 0x6e5136, false);
  }

  /** Broadcast suite: server racks with blinking LEDs (ground), gallery desks (upper). */
  private furnishStudio(cx: number, cz: number, w: number, f0: number, f1: number) {
    for (let i = 0; i < 5; i++) {
      const rz = cz - 4.4 + i * 2.2;
      this.block("metal", cx - w / 2 + 0.85, f0 + 1.05, rz, 0.8, 2.1, 1.5, 0x23272c, false);
      for (const ly of [0.6, 1.05, 1.5]) {
        this.block("metal", cx - w / 2 + 1.28, f0 + ly, rz - 0.3, 0.04, 0.05, 0.3, i % 2 ? 0xffb020 : 0x53e08a, false);
      }
      const led = new THREE.Mesh(
        new THREE.PlaneGeometry(0.55, 0.09),
        new THREE.MeshBasicMaterial({ color: i % 2 ? 0xffb020 : 0x53e08a, fog: false }),
      );
      led.position.set(cx - w / 2 + 1.3, f0 + 1.85, rz + 0.35);
      led.rotation.y = Math.PI / 2;
      this.group.add(led);
      this.blinkers.push(led);
    }
    // control-room desks on both f1 galleries (clear of the atrium rails)
    for (const sgn of [-1, 1]) {
      for (let di = 0; di < 3; di++) {
        const dx = cx - 8 + di * 4.4;
        this.block("wood", dx, f1 + 0.74, cz + sgn * 6.3, 2.2, 0.08, 0.85, 0x6e5136, false);
        this.block("metal", dx - 0.4, f1 + 1.0, cz + sgn * 6.15, 0.58, 0.42, 0.07, 0x14181d, false);
        this.block("metal", dx + 0.5, f1 + 1.0, cz + sgn * 6.15, 0.58, 0.42, 0.07, 0x14181d, false);
      }
    }
    // whiteboard production notes on the east wall
    this.block("plaster", cx + w / 2 - 0.2, f0 + 1.8, cz - 3.5, 0.05, 1.3, 2.8, 0xe4e8e4, false);
  }

  /** Station concourse extras: luggage stacks + timetable boards along the walls. */
  private furnishStation(cx: number, cz: number, f0: number) {
    const lugCols = [0x6e4a34, 0x4a5a6e, 0x7a3a34, 0x55604a];
    for (const [lx, lz] of [[-15, 3], [-13.5, 3.4], [14, 3.2], [15.5, 2.8], [-15, -3.4], [15, -3.6]] as const) {
      const hgt = 0.55 + ((Math.abs(lx) | 0) % 3) * 0.28;
      this.block("wood", cx + lx, f0 + hgt / 2, cz + lz, 1.15, hgt, 0.75, lugCols[Math.abs((lx * 7) | 0) % 4], false);
      this.block("metal", cx + lx, f0 + hgt + 0.05, cz + lz, 1.2, 0.08, 0.8, 0x3a4046, false);
    }
    this.block("plaster", cx - 12, f0 + 1.9, cz + 4.55, 3.4, 1.5, 0.06, 0xe4e8e4, false);
    this.block("plaster", cx + 12, f0 + 1.9, cz + 4.55, 3.4, 1.5, 0.06, 0xe4e8e4, false);
  }

  /* ------------------------------------------------------------ ambient life */

  /** High-altitude drifting dust motes in a camera-anchored volume (no per-frame allocation). */
  private buildDust() {
    const N_PTS = 900;
    this.dustOff = new Float32Array(N_PTS * 3);
    const rng = mulberry32(424243);
    const pos = new Float32Array(N_PTS * 3);
    for (let i = 0; i < N_PTS; i++) {
      this.dustOff[i * 3] = (rng() * 2 - 1) * 85;
      this.dustOff[i * 3 + 1] = rng() * 44;
      this.dustOff[i * 3 + 2] = (rng() * 2 - 1) * 85;
      pos[i * 3 + 1] = -50;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    this.dust = new THREE.Points(g, new THREE.PointsMaterial({
      size: 0.17, map: Tex.softDotTexture(), transparent: true, opacity: 0.42,
      depthWrite: false, color: 0xfff0c8, sizeAttenuation: true,
    }));
    this.dust.frustumCulled = false;
    this.group.add(this.dust);
  }

  private updateDust(camera: THREE.Vector3) {
    if (!this.dust || !this.dustOff) return;
    const attr = this.dust.geometry.attributes.position as THREE.BufferAttribute;
    const bx = Math.floor(camera.x / 40) * 40, bz = Math.floor(camera.z / 40) * 40;
    const ay = Math.max(this.getHeight(bx, bz) + 2, camera.y - 16);
    const t = this.time;
    for (let i = 0; i < attr.count; i++) {
      const ox = this.dustOff[i * 3], oy = this.dustOff[i * 3 + 1], oz = this.dustOff[i * 3 + 2];
      const dx = (((ox + t * 1.4 + 85) % 170) + 170) % 170 - 85;
      attr.setXYZ(i, bx + dx, ay + oy * 0.55 + Math.sin(t * 0.5 + i * 1.7) * 0.5, bz + oz);
    }
    attr.needsUpdate = true;
  }

  /** Orchestrates the 12 Krasnov POI builders, then global infrastructure. */
  /* --------------------------------------------------------------- vegetation */

  private vegetationSteps(): WorldBuildStep[] {
    this.indexCollidersSoFar();
    const rng = mulberry32(90210);
    const occupied: [number, number][] = [];
    const clearOfShowcase = (x: number, z: number) => Math.hypot(x - SHOWCASE.x, z - SHOWCASE.z) > 11;
    const inPoi = (x: number, z: number, pad: number) => this.pois.some((p) => Math.hypot(x - p.x, z - p.z) < p.r + pad);

    const scatter = (count: number, accept: (x: number, z: number) => boolean) => {
      if (this.mapId === "krasnov_valley") count = Math.round(count * 3);
      const out: { x: number; y: number; z: number; s: number; r: number; k: number }[] = [];
      for (let t = 0; t < count * 40 && out.length < count; t++) {
        const x = (rng() * 2 - 1) * (PLAY_RADIUS + 4);
        const z = (rng() * 2 - 1) * (PLAY_RADIUS + 4);
        if (Math.hypot(x, z) > PLAY_RADIUS + 4) continue;
        const y = this.getHeight(x, z);
        if (y < -0.75 || !accept(x, z)) continue;
        out.push({ x, y, z, s: rng(), r: rng() * TAU, k: rng() });
      }
      return out;
    };

    const treeSpot = (x: number, z: number) => {
      if (inPoi(x, z, -2) || roadDistance(x, z) < 4 || !this.railClear(x, z, 7.5) || !clearOfShowcase(x, z) || this.isBlocked(x, z, 1.6)) return false;
      // clump trees into woods using low-frequency noise
      if (fbm(x * 0.04 + 7, z * 0.04 + 3, 2) < 0.47 && rng() > 0.18) return false;
      if (occupied.some(([px, pz]) => (px - x) ** 2 + (pz - z) ** 2 < 10)) return false;
      occupied.push([x, z]);
      return true;
    };

    const cone = (r: number, h: number, y: number, color: number) => {
      // open-ended: no flat underside to fill the screen when standing beneath
      const g = new THREE.ConeGeometry(r, h, 9, 1, true);
      g.translate(0, y, 0);
      return paint(g, color);
    };
    const trunk = (top: number, bottom: number, h: number) => {
      const g = new THREE.CylinderGeometry(top, bottom, h, 7);
      g.translate(0, h / 2, 0);
      return paint(g, 0x5b4331);
    };
    const blob = (r: number, x: number, y: number, z: number, color: number) => {
      const g = new THREE.IcosahedronGeometry(r, 0);
      g.translate(x, y, z);
      return paint(g, color);
    };

    const pine = merge([
      trunk(0.16, 0.28, 3.0),
      cone(1.85, 2.7, 3.45, 0x2e5a2c),
      cone(1.45, 2.4, 4.85, 0x37662f),
      cone(0.98, 2.1, 6.2, 0x427433),
    ]);
    const oak = merge([
      trunk(0.2, 0.34, 3.0),
      blob(1.6, 0, 3.8, 0, 0x4f7a2d),
      blob(1.1, 1.05, 3.25, 0.35, 0x45702a),
      blob(1.15, -0.95, 3.4, -0.45, 0x5a8531),
      blob(1.1, 0.1, 4.95, -0.1, 0x648f35),
    ]);
    const leafMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    leafMat.shadowSide = THREE.DoubleSide;
    // dissolve foliage close to the camera so it never blocks the player's view
    leafMat.onBeforeCompile = (shader) => {
      shader.vertexShader = `varying float vLocalY;\n${shader.vertexShader.replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvLocalY = position.y;",
      )}`;
      shader.fragmentShader = `varying float vLocalY;\n${shader.fragmentShader.replace(
        "#include <clipping_planes_fragment>",
        `#include <clipping_planes_fragment>
        float camDist = length(vViewPosition);
        // canopies clear out around the player, trunks only between camera and player
        float nearFade = vLocalY > 1.9 ? smoothstep(3.2, 5.2, camDist) : smoothstep(1.8, 2.9, camDist);
        if (nearFade <= fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))))) discard;`,
      )}`;
    };
    const dummy = new THREE.Object3D();

    const instance = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      list: ReturnType<typeof scatter>,
      setup: (p: ReturnType<typeof scatter>[number]) => void,
      shadows = true,
    ) => {
      // split into 180 m cells so each InstancedMesh frustum-culls on its own
      const cells = new Map<string, { m: THREE.Matrix4[]; c: THREE.Color[] }>();
      list.forEach((p) => {
        dummy.position.set(p.x, p.y, p.z);
        dummy.rotation.set(0, p.r, 0);
        dummy.scale.setScalar(1);
        setup(p);
        dummy.updateMatrix();
        const key = `${Math.floor(p.x / 180)}|${Math.floor(p.z / 180)}`;
        let cell = cells.get(key);
        if (!cell) {
          cell = { m: [], c: [] };
          cells.set(key, cell);
        }
        cell.m.push(dummy.matrix.clone());
        cell.c.push(new THREE.Color().setScalar(0.82 + p.k * 0.36));
      });
      for (const cell of cells.values()) {
        const mesh = new THREE.InstancedMesh(geo, mat, cell.m.length);
        cell.m.forEach((mm, i) => {
          mesh.setMatrixAt(i, mm);
          mesh.setColorAt(i, cell.c[i]);
        });
        mesh.castShadow = shadows;
        mesh.receiveShadow = true;
        mesh.frustumCulled = true;
        mesh.computeBoundingSphere();
        this.group.add(mesh);
      }
    };

    const addTrees = (geo: THREE.BufferGeometry, list: ReturnType<typeof scatter>) => {
      instance(geo, leafMat, list, (p) => {
        const s = 0.8 + p.s * 0.55;
        dummy.scale.setScalar(s);
        dummy.position.y -= 0.15;
        this.colliders.push({ t: "cyl", x: p.x, z: p.z, r: 0.3 * s, minY: p.y - 1, maxY: p.y + 6.5 * s });
        this.treeDots.push([p.x, p.z]);
      });
    };
    // Planting is halved per species (scatter once, instance twice) so no
    // single step places thousands of trees.
    let pineList: ReturnType<typeof scatter> | null = null;
    let oakList: ReturnType<typeof scatter> | null = null;
    const halfOf = (l: ReturnType<typeof scatter>) => Math.ceil(l.length / 2);
    const vegSteps: WorldBuildStep[] = [
      { label: "PLANTING PINES", weight: 280, run: () => { pineList = scatter(620, treeSpot); addTrees(pine, pineList.slice(0, halfOf(pineList))); this.indexCollidersSoFar(); } },
      { label: "PLANTING PINES", weight: 240, run: () => { addTrees(pine, pineList!.slice(halfOf(pineList!))); this.indexCollidersSoFar(); } },
      { label: "PLANTING OAKS", weight: 140, run: () => { oakList = scatter(220, treeSpot); addTrees(oak, oakList.slice(0, halfOf(oakList))); this.indexCollidersSoFar(); } },
      { label: "PLANTING OAKS", weight: 120, run: () => { addTrees(oak, oakList!.slice(halfOf(oakList!))); this.indexCollidersSoFar(); } },
    ];

    vegSteps.push({
      label: "SCATTERING ROCKS",
      weight: 160,
      run: () => {
    // rocks
    const rockGeo = new THREE.IcosahedronGeometry(1, 1);
    const rp = rockGeo.attributes.position;
    for (let i = 0; i < rp.count; i++) {
      const f = 0.74 + hash2(Math.round(rp.getX(i) * 97), Math.round(rp.getY(i) * 89) + Math.round(rp.getZ(i) * 71) * 131) * 0.5;
      rp.setXYZ(i, rp.getX(i) * f, rp.getY(i) * f, rp.getZ(i) * f);
    }
    rockGeo.computeVertexNormals();
    const rocks = scatter(260, (x, z) => roadDistance(x, z) > 3 && clearOfShowcase(x, z) && this.railClear(x, z, 7.5) && !this.isBlocked(x, z, 2));
    instance(paint(rockGeo, 0x8b877d), new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }), rocks, (p) => {
      const s = 0.45 + p.s * p.s * 1.5;
      dummy.scale.set(s, s * 0.8, s * 1.05);
      dummy.position.y += s * 0.18;
      if (s > 0.75) this.colliders.push({ t: "cyl", x: p.x, z: p.z, r: s * 0.86, minY: p.y - 1, maxY: p.y + s * 0.88 });
    });

      },
    });
    vegSteps.push({
      label: "GROWING UNDERBRUSH",
      weight: 160,
      run: () => {
    // bushes (concealment only)
    const bush = merge([
      blob(0.6, 0, 0.35, 0, 0x466b27),
      blob(0.45, 0.5, 0.25, 0.15, 0x54792c),
      blob(0.48, -0.45, 0.28, -0.1, 0x3d5f24),
      blob(0.35, 0.05, 0.7, 0.1, 0x5f8633),
    ]);
    const bushes = scatter(800, (x, z) => roadDistance(x, z) > 2.6 && Math.hypot(x - SHOWCASE.x, z - SHOWCASE.z) > 6 && this.railClear(x, z, 7.5) && !this.isBlocked(x, z, 1));
    instance(bush, leafMat, bushes, (p) => dummy.scale.setScalar(0.65 + p.s * 0.7), false);
      },
    });
    return vegSteps;
  }

  private fillMask(x0: number, x1: number, z0: number, z1: number) {
    for (let j = Math.floor(z0 + HALF); j <= Math.floor(z1 + HALF); j++) {
      for (let i = Math.floor(x0 + HALF); i <= Math.floor(x1 + HALF); i++) {
        if (i >= 0 && j >= 0 && i < MASK && j < MASK) this.mask[j * MASK + i] = 1;
      }
    }
  }

  private buildMask() {
    for (const c of this.colliders) {
      if (c.t === "box") {
        if (c.minY > this.getHeight((c.minX + c.maxX) / 2, (c.minZ + c.maxZ) / 2) + 1) continue;
        this.fillMask(c.minX, c.maxX, c.minZ, c.maxZ);
      } else if (c.t === "ramp") {
        this.fillMask(c.minX, c.maxX, c.minZ, c.maxZ);
      } else {
        this.fillMask(c.x - c.r * 0.5, c.x + c.r * 0.5, c.z - c.r * 0.5, c.z + c.r * 0.5);
      }
    }
    for (const f of this.footprints) {
      if (f.house) this.fillMask(f.x - f.w / 2, f.x + f.w / 2, f.z - f.d / 2, f.z + f.d / 2);
    }
  }

  private buildGrass() {
    const front = new THREE.PlaneGeometry(1.05, 0.62);
    front.translate(0, 0.31, 0);
    // two crossed cards, each with a front and a back face
    const geo = merge([
      front.clone(),
      front.clone().rotateY(Math.PI),
      front.clone().rotateY(Math.PI / 2),
      front.clone().rotateY(-Math.PI / 2),
    ]);
    front.dispose();
    const normals = geo.attributes.normal;
    for (let i = 0; i < normals.count; i++) normals.setXYZ(i, 0, 1, 0);
    const mat = new THREE.MeshLambertMaterial({ map: Tex.grassTexture(), alphaTest: 0.45 });
    this.grass = new THREE.InstancedMesh(geo, mat, 4600);
    this.grass.frustumCulled = false;
    this.grass.receiveShadow = true;
    this.grass.count = 0;
    this.grass.setColorAt(0, new THREE.Color(1, 1, 1));
    this.group.add(this.grass);
  }

  private updateGrass(x: number, z: number) {
    const cx = Math.round(x / 4) * 4;
    const cz = Math.round(z / 4) * 4;
    const key = `${cx},${cz}`;
    if (key === this.grassKey) return;
    this.grassKey = key;
    const spacing = 0.76;
    const R = this.grassRadius;
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    const max = this.grass.instanceMatrix.count;
    let n = 0;
    for (let gz = Math.floor((cz - R) / spacing); gz <= (cz + R) / spacing && n < max; gz++) {
      for (let gx = Math.floor((cx - R) / spacing); gx <= (cx + R) / spacing && n < max; gx++) {
        const h = hash2(gx, gz);
        if (h < 0.4) continue;
        const wx = (gx + hash2(gx + 91, gz - 7)) * spacing;
        const wz = (gz + hash2(gx - 13, gz + 57)) * spacing;
        const dist = Math.hypot(wx - cx, wz - cz);
        if (dist > R) continue;
        const i = Math.floor(wx + HALF);
        const j = Math.floor(wz + HALF);
        if (i < 0 || j < 0 || i >= MASK || j >= MASK || this.mask[j * MASK + i]) continue;
        const y = this.getHeight(wx, wz);
        if (y < -0.45 || roadDistance(wx, wz) < 2.5) continue;
        const fade = 1 - smoothstep(R * 0.6, R, dist);
        dummy.position.set(wx, y - 0.04, wz);
        dummy.rotation.set(0, h * 17, 0);
        dummy.scale.setScalar((0.5 + hash2(gx + 5, gz + 5) * 0.75) * (0.3 + 0.7 * fade));
        dummy.updateMatrix();
        this.grass.setMatrixAt(n, dummy.matrix);
        this.grass.setColorAt(n, this.groundColor(wx, wz, y, color).multiplyScalar(1.22));
        n++;
      }
    }
    this.grass.count = n;
    this.grass.instanceMatrix.needsUpdate = true;
    if (this.grass.instanceColor) this.grass.instanceColor.needsUpdate = true;
  }

  /* ------------------------------------------------------------ sky & lights */

  private buildBackdrop() {
    // Reflective water: planar-reflection texture (projective UVs from the
    // mirrored camera, see updateWaterReflection) + fresnel + sun glitter.
    // The reflection target is linear HDR; tone mapping / colour-space
    // conversion happen in the OutputPass (or the direct renderer on low).
    const waterVert = /* glsl */ `
      #include <fog_pars_vertex>
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vec4 mvPosition = viewMatrix * wp;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`;
    const waterFrag = /* glsl */ `
      uniform sampler2D tReflect;
      uniform mat4 uTexMatrix;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uDeepColor;
      uniform float uTime;
      varying vec3 vWorldPos;
      #include <fog_pars_fragment>
      float waterHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
      float waterNoise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(waterHash(i), waterHash(i + vec2(1.0, 0.0)), f.x),
                   mix(waterHash(i + vec2(0.0, 1.0)), waterHash(i + vec2(1.0, 1.0)), f.x), f.y);
      }
      void main() {
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec2 p = vWorldPos.xz;
        float n1 = waterNoise(p * 0.32 + vec2(uTime * 0.055, uTime * 0.04));
        float n2 = waterNoise(p * 1.35 + vec2(-uTime * 0.085, uTime * 0.06));
        float n3 = waterNoise(p * 3.1 + vec2(uTime * 0.14, -uTime * 0.1));
        vec3 N = normalize(vec3((n1 - 0.5) * 0.24 + (n2 - 0.5) * 0.12 + (n3 - 0.5) * 0.05,
                                1.0,
                                (n2 - 0.5) * 0.24 + (n1 - 0.5) * 0.12 + (n3 - 0.5) * 0.05));
        vec4 proj = uTexMatrix * vec4(vWorldPos, 1.0);
        vec2 ruv = proj.xy / max(proj.w, 0.0001) + N.xz * 0.35;
        ruv = clamp(ruv, vec2(0.002), vec2(0.998));
        vec3 refl = texture2D(tReflect, ruv).rgb;
        float fres = 0.025 + 0.975 * pow(1.0 - max(dot(V, N), 0.0), 5.0);
        float dist = length(cameraPosition - vWorldPos);
        vec3 body = mix(uDeepColor, uDeepColor * 1.5, clamp(dist / 240.0, 0.0, 1.0));
        vec3 col = mix(body, refl, clamp(fres * 1.2, 0.05, 1.0));
        vec3 H = normalize(V + uSunDir);
        float ndh = max(dot(N, H), 0.0);
        col += uSunColor * (pow(ndh, 260.0) * 3.2 + pow(ndh, 40.0) * 0.16);
        gl_FragColor = vec4(col, 1.0);
        #include <fog_fragment>
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`;
    const waterMat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([
        THREE.UniformsLib.fog,
        {
          tReflect: { value: null },
          uTexMatrix: { value: new THREE.Matrix4() },
          uSunDir: { value: this.sunDir },
          uSunColor: { value: new THREE.Color(1.15, 1.05, 0.9) },
          uDeepColor: { value: new THREE.Color(0x1e5568) },
          uTime: { value: 0 },
        },
      ]),
      vertexShader: waterVert,
      fragmentShader: waterFrag,
      fog: true,
    });
    // merge() clones uniform values: rebind the shared ones by reference
    waterMat.uniforms.uTexMatrix.value = this.reflMatrix;
    waterMat.uniforms.uSunDir.value = this.sunDir;
    const water = new THREE.Mesh(new THREE.PlaneGeometry(1100, 1100), waterMat);
    water.rotation.x = -Math.PI / 2;
    water.position.y = WATER_Y;
    water.userData.noBatch = true;
    this.water = water;
    this.group.add(water);

    // distant island silhouettes across the sea (well beyond the play area;
    // scene fog hazes them like real headlands)
    const rng = mulberry32(77);
    const peaks: THREE.BufferGeometry[] = [];
    const peakCount = this.mapId === "sector04" ? 16 : 0;
    for (let i = 0; i < peakCount; i++) {
      const a = (i / 16) * TAU + rng() * 0.35;
      const r = 430 + rng() * 130;
      const h = 45 + rng() * 75;
      const rad = 60 + rng() * 90;
      const px = Math.cos(a) * r;
      const pz = Math.sin(a) * r;
      const g = new THREE.ConeGeometry(rad, h, 7 + Math.floor(rng() * 3));
      g.rotateY(rng() * TAU);
      g.translate(px, h / 2 - 14, pz);
      peaks.push(paint(g, 0x6e7f88));
      if (rng() > 0.45) {
        const g2 = new THREE.ConeGeometry(rad * 0.55, h * 0.62, 6);
        g2.rotateY(rng() * TAU);
        g2.translate(px + (rng() - 0.5) * rad * 1.2, h * 0.31 - 14, pz + (rng() - 0.5) * rad * 1.2);
        peaks.push(paint(g2, 0x64767f));
      }
    }
    if (peaks.length) this.group.add(new THREE.Mesh(merge(peaks), new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })));

    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      // bulletproof dome: depth test off + drawn first + radius inside every
      // camera.far (380 Sector / 440 Krasnov) so it can never clip into a void
      depthTest: false,
      fog: false,
      uniforms: this.skyUniforms,
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 top;
        uniform vec3 horizon;
        uniform vec3 sunColor;
        uniform vec3 sunDir;
        varying vec3 vDir;
        void main() {
          vec3 d = normalize(vDir);
          vec3 col = mix(horizon, top, pow(clamp(d.y, 0.0, 1.0), 0.6));
          float s = max(dot(d, sunDir), 0.0);
          col += sunColor * (pow(s, 900.0) * 3.0 + pow(s, 12.0) * 0.22);
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    // radius must stay strictly below camera.far on BOTH maps (380 is the
    // binding constraint); the dome recenters on the camera every update()
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(300, 24, 12), skyMat);
    this.sky.userData.noBatch = true;
    this.sky.renderOrder = -1000;
    this.sky.frustumCulled = false;
    this.group.add(this.sky);

    const cloudMap = Tex.cloudTexture();
    for (let i = 0; i < 22; i++) {
      const mat = new THREE.SpriteMaterial({ map: cloudMap, transparent: true, opacity: 0.55 + rng() * 0.35, depthWrite: false, fog: false });
      const s = new THREE.Sprite(mat);
      const a = rng() * TAU;
      const r = 120 + rng() * 200;
      s.position.set(Math.cos(a) * r, 65 + rng() * 60, Math.sin(a) * r);
      const size = 60 + rng() * 90;
      s.scale.set(size, size * 0.5, 1);
      this.clouds.push(s);
      this.group.add(s);
    }
  }

  /** Black smoke columns on the skyline (scenery only, no colliders). */
  private buildSmoke() {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d")!;
    const grad = g.createRadialGradient(32, 32, 2, 32, 32, 32);
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    const map = new THREE.CanvasTexture(c);
    const smokeSpots: [number, number][] =
      this.mapId === "krasnov_valley"
        ? [[-250, -180], [300, -260], [180, 380], [-320, 260], [60, -300], [338, -348], [-376, -24], [300, 440]]
        : [[-100, 190], [-215, 55], [190, 160], [60, -185], [-95, 95]];
    for (const [x, z] of smokeSpots) {
      const y = this.getHeight(x, z);
      for (let i = 0; i < 18; i++) {
        const s = new THREE.Sprite(new THREE.SpriteMaterial({ map, color: 0x26221f, transparent: true, depthWrite: false }));
        this.group.add(s);
        this.smoke.push({ s, x, y, z, p: i / 18 });
      }
    }
  }

  private buildLights() {
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(1024, 1024);
    const cam = this.sun.shadow.camera;
    cam.left = cam.bottom = -45;
    cam.right = cam.top = 45;
    cam.near = 1;
    cam.far = 170;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.05;
    this.group.add(this.sun, this.sun.target, this.hemi);
  }

  setTheme(t: Theme) {
    this.skyUniforms.top.value.setHex(t.skyTop);
    this.skyUniforms.horizon.value.setHex(t.skyHorizon);
    this.skyUniforms.sunColor.value.setHex(t.sunColor);
    this.sunDir.set(...t.sunDir).normalize();
    this.skyUniforms.sunDir.value.copy(this.sunDir);
    this.fog.color.setHex(t.fog);
    this.fogColorBase.setHex(t.fog);
    this.fogNear = Math.min(t.fogNear, this.def.fogFar - 40);
    // fog must end at camera.far - 20; presets may ask for more on legacy maps
    this.fogFar = Math.min(t.fogFar, this.def.fogFar);
    this.sun.color.setHex(t.sunColor);
    this.sun.intensity = t.sunIntensity;
    this.hemi.color.setHex(t.hemiSky);
    this.hemi.groundColor.setHex(t.hemiGround);
    this.hemi.intensity = t.hemiIntensity;
    const cloudTint = new THREE.Color(t.skyHorizon).lerp(new THREE.Color(0xffffff), t.sunIntensity > 2 ? 0.45 : 0.1);
    this.clouds.forEach((c) => c.material.color.copy(cloudTint));
  }

  /**
   * Pose the mirrored reflection camera for a main camera and the water
   * plane height: reflect position/forward/up across y=planeY, rebuild a
   * right-handed camera via lookAt (the projective UVs un-mirror it),
   * install the oblique near plane, and bake the texture matrix
   * (bias · proj · viewInverse, world-position based for the shader).
   */
  computeReflectionCamera(camera: THREE.PerspectiveCamera, planeY: number) {
    const cam = this.reflCamera;
    cam.fov = camera.fov;
    cam.aspect = camera.aspect;
    cam.near = camera.near;
    cam.far = camera.far;
    camera.getWorldDirection(this._rwFwd);
    this._rwPos.copy(camera.position);
    this._rwPos.y = 2 * planeY - this._rwPos.y;
    this._rwLook.copy(camera.position).add(this._rwFwd);
    this._rwLook.y = 2 * planeY - this._rwLook.y;
    this._rwUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
    this._rwUp.y *= -1;
    cam.position.copy(this._rwPos);
    cam.up.copy(this._rwUp);
    cam.lookAt(this._rwLook);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    // oblique near plane (terathon): rewrite proj row 2 so the water plane
    // itself becomes the near plane in view space
    this._rwPlane.setFromNormalAndCoplanarPoint(this._rwN.set(0, 1, 0), this._rwP.set(0, planeY, 0));
    this._rwPlane.applyMatrix4(cam.matrixWorldInverse);
    this._rwProjInv.copy(cam.projectionMatrix).invert();
    this._rwQ.set(Math.sign(this._rwPlane.normal.x), Math.sign(this._rwPlane.normal.y), 1, 1).applyMatrix4(this._rwProjInv);
    const pl = this._rwPlane;
    const denom = pl.normal.x * this._rwQ.x + pl.normal.y * this._rwQ.y + pl.normal.z * this._rwQ.z + pl.constant * this._rwQ.w;
    const lam = 2.0 / denom;
    const e = cam.projectionMatrix.elements;
    e[2] = pl.normal.x * lam;
    e[6] = pl.normal.y * lam;
    e[10] = pl.normal.z * lam + 1.0;
    e[14] = pl.constant * lam;
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    // projective texture matrix: bias * proj * viewInverse (world-pos based)
    this.reflMatrix.set(
      0.5, 0, 0, 0.5,
      0, 0.5, 0, 0.5,
      0, 0, 0, 0.5,
      0, 0, 0, 1,
    );
    this.reflMatrix.multiply(cam.projectionMatrix);
    this.reflMatrix.multiply(cam.matrixWorldInverse);
  }

  /**
   * Planar water reflection: mirror the camera across the water plane and
   * render the scene into a HalfFloat target the water shader samples with
   * projective UVs. An oblique near plane clips everything below the
   * surface out of the reflection. Called by the engine before the main
   * render — the thermal pass renders the scene itself, so it never
   * triggers this. Cadence/resolution follow the graphics tier.
   */
  updateWaterReflection(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera) {
    if (!this.built || !this.sceneRef) return;
    const water = this.water;
    const planeY = water.position.y;
    if (camera.position.y < planeY + 0.35) return; // at/below the surface: keep the last frame
    this.reflFrame++;
    const low = this.waterTier === "low";
    if (low && this.reflFrame % 3 !== 0) return;
    const scale = low ? 0.35 : 0.5;
    renderer.getDrawingBufferSize(this._reflSize);
    const tw = Math.max(256, Math.round(this._reflSize.x * scale));
    const th = Math.max(256, Math.round(this._reflSize.y * scale));
    if (!this.reflRT) {
      this.reflRT = new THREE.WebGLRenderTarget(tw, th, { type: THREE.HalfFloatType });
      (water.material as THREE.ShaderMaterial).uniforms.tReflect.value = this.reflRT.texture;
    } else if (Math.abs(this.reflRT.width - tw) > tw * 0.25 || Math.abs(this.reflRT.height - th) > th * 0.25) {
      this.reflRT.setSize(tw, th);
    }
    this.computeReflectionCamera(camera, planeY);
    const cam = this.reflCamera;
    water.visible = false;
    const prevShadow = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(this.reflRT);
    renderer.render(this.sceneRef, cam);
    renderer.setRenderTarget(null);
    renderer.shadowMap.autoUpdate = prevShadow;
    water.visible = true;
  }

  /**
   * Detailed GLB showcase accents (Sector 04 crossroads): real pine/boulder
   * meshes from public/models when present; silent no-op otherwise. Toggle
   * via Settings → Detailed 3D models (group visibility only). Accents sit
   * clear of the asphalt and carry no colliders (walk-through trunks are
   * the accepted trade-off for this first slice — see models README).
   */
  private buildModelAccents() {
    if (this.mapId !== "sector04" || this.modelAccents) return;
    const g = new THREE.Group();
    g.name = "model-accents";
    this.group.add(g);
    this.modelAccents = g;
    registerModelSwapApply((on) => { g.visible = on; });
    // [dx, dz from showcase, height m] — clear of the crossroads asphalt
    const pines: [number, number, number][] = [
      [-18, -10, 7.5], [14, -16, 8.5], [22, 12, 7.0],
      [-21, 16, 8.0], [8, -26, 6.5], [-9, 22, 7.5],
    ];
    pines.forEach(([dx, dz, h], i) => {
      const x = SHOWCASE.x + dx, z = SHOWCASE.z + dz;
      void instantiateModel("pine", { targetHeight: h }).then((m) => {
        if (!m) return;
        m.position.set(x, this.getHeight(x, z) - 0.05, z);
        m.rotation.y = (Math.sin(i * 12.9898) * 0.5 + 0.5) * Math.PI * 2;
        g.add(m);
      });
    });
    // [dx, dz, length m]
    const rocks: [number, number, number][] = [
      [11, 5, 2.2], [-14, 19, 1.7], [18, -4, 2.6], [-7, -18, 1.5], [13, 23, 2.0],
    ];
    rocks.forEach(([dx, dz, len], i) => {
      const x = SHOWCASE.x + dx, z = SHOWCASE.z + dz;
      void instantiateModel("rock", { targetLength: len, maxHeight: 2.4 }).then((m) => {
        if (!m) return;
        m.position.set(x, this.getHeight(x, z) - 0.08, z);
        m.rotation.y = (Math.sin(i * 78.233) * 0.5 + 0.5) * Math.PI * 2;
        g.add(m);
      });
    });
  }

  setQuality(q: "high" | "medium" | "low") {
    this.waterTier = q;
    this.grassRadius = q === "high" ? 29 : q === "medium" ? 22 : 17;
    this.grassKey = "";
    // shadows render on the high tier only (1024 map, tight player-following box);
    // low/medium skip the shadow pass entirely
    this.sun.castShadow = q === "high";
    if (this.sun.shadow.mapSize.x !== 1024) {
      this.sun.shadow.mapSize.set(1024, 1024);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
  }

  /**
   * Shadow casters are restricted to major exterior shells (the merged POI
   * chunks / Sector 04 buckets). Terrain, roads, rails, interiors, foliage,
   * props, glass and decals never cast — they only receive.
   */
  private trimShadowCasters() {
    this.group.traverse((o) => {
      if ((o instanceof THREE.Mesh || o instanceof THREE.InstancedMesh) && o.castShadow) {
        if (o.userData.tier !== "exterior") o.castShadow = false;
      }
    });
  }

  update(rawDt: number, focus: THREE.Vector3, camera: THREE.Vector3) {
    if (!this.built) return; // still building (async load): nothing to animate yet
    this.frameNo++;
    const dt = Math.min(rawDt, 0.05);
    this.time += dt;
    if (this.frameNo % 2 === 0) {
      const sx = Math.round(focus.x);
      const sz = Math.round(focus.z);
      this.sun.target.position.set(sx, 0, sz);
      this.sun.position.set(sx + this.sunDir.x * 70, this.sunDir.y * 70, sz + this.sunDir.z * 70);
    }
    this.sky.position.copy(camera);
    // thinner haze from the air so the island is visible from the plane
    const lift = Math.max(0, camera.y - 12);
    this.fog.near = this.fogNear + lift;
    this.fog.far = this.fogFar + lift * 2.4;
    // inside-gas atmosphere: olive tint + squeezed range (combat stays readable ~15m)
    this.gasFogCur = damp(this.gasFogCur, this.gasFogTarget, 3, dt);
    if (this.gasFogCur > 0.002) {
      const k = this.gasFogCur;
      this.fog.color.copy(this.fogColorBase).lerp(GAS_FOG_COLOR, k * 0.85);
      this.fog.near = lerp(this.fog.near, 4, k);
      this.fog.far = lerp(this.fog.far, 36, k);
    } else this.fog.color.copy(this.fogColorBase);
    for (const c of this.clouds) {
      c.position.x += dt * 1.1;
      if (c.position.x > this.half + 20) c.position.x = -this.half - 20;
    }
    this.updateDust(camera);
    for (const m of this.smoke) {
      const p = (m.p + this.time * 0.025) % 1;
      m.s.position.set(m.x + p * p * 26, m.y + p * 85, m.z + p * p * 9);
      m.s.scale.setScalar(7 + p * 26);
      m.s.material.opacity = Math.min(1, p * 8) * (1 - p) * 0.85;
    }
    this.water.position.y = WATER_Y + Math.sin(this.time * 0.9) * 0.05;
    (this.water.material as THREE.ShaderMaterial).uniforms.uTime.value = this.time;
    if (this.mapId === "krasnov_valley") this.chunkCuller.update(camera.x, camera.z);
    if (this.frameNo % 10 === 0 && this.batches.interior.length) tickInteriorChunks(this.batches.interior, camera.x, camera.y, camera.z);
    for (const sc of this.extraScrollTexs) sc.tex.offset.y = -((this.time * sc.speed) % 1);
    for (const el of this.elevators) el.update(dt);
    if (this.blinkers.length) {
      const blink = this.time % 1.6 < 1.0;
      for (const b of this.blinkers) if (b.visible !== blink) b.visible = blink;
    }
    // scenic water: scroll falls/stream foam, swirl the plunge pool, cycle
    // mist sprites and fountain jets (all allocations stay in build*)
    if (this.fallsTexA) this.fallsTexA.offset.y = -((this.time * 1.35) % 1);
    if (this.fallsTexB) this.fallsTexB.offset.y = 0.41 - ((this.time * 1.05) % 1);
    if (this.streamTex) this.streamTex.offset.y = -((this.time * 0.4) % 1);
    if (this.fountainTex) this.fountainTex.offset.y = (this.time * 0.03) % 1;
    if (this.poolTex) this.poolTex.offset.x = (this.time * 0.008) % 1;
    if (this.poolMesh) this.poolMesh.rotateOnWorldAxis(TMP_Y, dt * 0.045);
    for (const m of this.fallsMist) {
      const p = (m.p + this.time * 0.07) % 1;
      m.s.position.set(m.x + p * 1.6, m.y + p * 3.2, m.z + p * 0.8);
      m.s.scale.setScalar(2.6 + p * 5.5);
      m.s.material.opacity = Math.min(1, p * 6) * (1 - p) * 0.3;
    }
    for (const m of this.fountainMist) {
      const p = (m.p + this.time * 0.05) % 1;
      m.s.position.set(m.x, m.y + p * 1.3, m.z);
      m.s.scale.setScalar(1.8 + p * 3.6);
      m.s.material.opacity = Math.min(1, p * 6) * (1 - p) * 0.22;
    }
    if (this.fountainJets) {
      const fj = this.fountainJets;
      const pos = fj.pts.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < fj.count; i++) {
        const t01 = (this.time * 0.85 + fj.seed[i]) % 1;
        const T = t01 * fj.life[i];
        const o = i * 3;
        pos.array[o] = fj.org[o] + fj.vel[o] * T;
        pos.array[o + 1] = fj.org[o + 1] + fj.vel[o + 1] * T - 4.9 * T * T;
        pos.array[o + 2] = fj.org[o + 2] + fj.vel[o + 2] * T;
      }
      pos.needsUpdate = true;
    }
    // door swing: damped ease normally, spring overshoot for ~0.55s after a bash
    {
      const dtc = Math.min(dt, 0.05);
      for (const d of this.doors) {
        if (d.state === "broken") continue;
        if (d.bashT > 0) {
          d.bashT -= dtc;
          d.angVel += ((d.angle - d.ang) * 240 - d.angVel * 22) * dtc;
          d.ang += d.angVel * dtc;
          if (d.bashT <= 0) d.angVel = 0;
        } else {
          const target = d.state === "open" ? d.angle : d.state === "ajar" ? d.angle * 0.24 : 0;
          d.ang = damp(d.ang, target, 7.5, dtc);
        }
        if (d.shake > 0.02) d.shake = Math.max(0, d.shake - dtc * 3.2);
        const shudder = d.shake > 0.02 ? Math.sin(this.time * 65) * d.shake * 0.05 : 0;
        d.group.rotation.y = d.baseYaw + d.ang + shudder;
        // the pathing collider follows the swing: a leaf blocks only while
        // it still covers the doorway (within 25° of shut) — broken never does
        const blocked = Math.abs(d.ang) <= DOOR_COLLIDER_OFF;
        d.collider.maxY = blocked ? d.baseY + d.leafH + 0.25 : d.collider.minY - 1;
        d.amount = d.angle !== 0 ? clamp(Math.abs(d.ang / d.angle), 0, 1.3) : 0;
      }
    }
    this.updateGrass(focus.x, focus.z);
  }

  /* --------------------------------------------------------------- queries */

  locationName(x: number, z: number) {
    const p = this.pois.find((q) => Math.hypot(x - q.x, z - q.z) < q.r);
    return p ? p.name : "WILDERNESS";
  }

  /**
   * Pushes a standing cylinder out of every solid it overlaps. The delta is
   * integrated in <=0.12 m substeps so a sprint-jump (or a falling vehicle)
   * can never step clean over a 0.3 m wall in a single frame — that was
   * the "jumped at the wall and glitched through it" tunneling bug.
   */
  moveCircle(pos: THREE.Vector3, dx: number, dz: number, radius: number, height: number) {
    const dist = Math.hypot(dx, dz);
    const steps = Math.min(10, Math.max(1, Math.ceil(dist / 0.12)));
    if (steps === 1) {
      this.moveCircleStep(pos, dx, dz, radius, height);
      return;
    }
    const sx = dx / steps;
    const sz = dz / steps;
    for (let i = 0; i < steps; i++) this.moveCircleStep(pos, sx, sz, radius, height);
  }

  private moveCircleStep(pos: THREE.Vector3, dx: number, dz: number, radius: number, height: number) {
    pos.x += dx;
    pos.z += dz;
    for (const c of this.queryColliders(pos.x - radius - 0.15, pos.z - radius - 0.15, pos.x + radius + 0.15, pos.z + radius + 0.15)) {
      if (c.t === "ramp") continue; // walkable slope — floor following handles the climb
      // step-up: tops within the support window (+0.6m) don't block horizontally,
      // the ground snap lifts the feet onto them (stairs, curbs, low ledges)
      if (pos.y + 0.6 >= c.maxY || pos.y + height <= c.minY) continue;
      if (c.t === "box") {
        if (pos.x < c.minX - radius || pos.x > c.maxX + radius || pos.z < c.minZ - radius || pos.z > c.maxZ + radius) continue;
        const nx = clamp(pos.x, c.minX, c.maxX);
        const nz = clamp(pos.z, c.minZ, c.maxZ);
        const ox = pos.x - nx;
        const oz = pos.z - nz;
        const d2 = ox * ox + oz * oz;
        if (d2 > 1e-8) {
          if (d2 < radius * radius) {
            const d = Math.sqrt(d2);
            pos.x = nx + (ox / d) * radius;
            pos.z = nz + (oz / d) * radius;
          }
        } else {
          const l = pos.x - c.minX + radius;
          const r = c.maxX - pos.x + radius;
          const b = pos.z - c.minZ + radius;
          const f = c.maxZ - pos.z + radius;
          const m = Math.min(l, r, b, f);
          if (m === l) pos.x -= l;
          else if (m === r) pos.x += r;
          else if (m === b) pos.z -= b;
          else pos.z += f;
        }
      } else {
        const ox = pos.x - c.x;
        const oz = pos.z - c.z;
        const min = radius + c.r;
        const d2 = ox * ox + oz * oz;
        if (d2 < min * min && d2 > 1e-8) {
          const d = Math.sqrt(d2);
          pos.x = c.x + (ox / d) * min;
          pos.z = c.z + (oz / d) * min;
        }
      }
    }
    const d = Math.hypot(pos.x, pos.z);
    if (d > PLAY_RADIUS) {
      pos.x *= PLAY_RADIUS / d;
      pos.z *= PLAY_RADIUS / d;
    }
  }

  /** Snapshot encoding (sign only; the doorState event carries the exact
   *  angle): 0 closed, 1 ajar, 2 open-inward, 3 broken, 4 open-outward. */
  doorFlag(d: Door): number {
    if (d.state === "broken") return 3;
    if (d.state === "ajar") return 1;
    if (d.state === "open") return Math.sign(d.angle) === Math.sign(d.inAngle) ? 2 : 4;
    return 0;
  }

  /** Swing sign that flings a leaf AWAY from (px,pz): the free edge ends on
   *  the far side of the wall plane from the player. Falls back to the
   *  leaf's inward swing when the player stands in the doorway plane. */
  private awayAngle(d: Door, px: number, pz: number, mag: number) {
    const nx = Math.sin(d.baseYaw);
    const nz = Math.cos(d.baseYaw);
    const side = (px - d.group.position.x) * nx + (pz - d.group.position.z) * nz;
    const sign = side > 0.02 ? 1 : side < -0.02 ? -1 : Math.sign(d.inAngle) || 1;
    return sign * mag;
  }

  private applyDoorState(d: Door, state: DoorState) {
    // a state change cancels any bash spring still in flight — otherwise the
    // spring keeps dragging the leaf toward its old open target while shut
    if (d.state !== state) { d.bashT = 0; d.angVel = 0; }
    d.state = state;
    d.open = state === "open";
    // closed/ajar leaves block movement and bullets; open/broken ones do not
    d.collider.maxY = state === "closed" || state === "ajar" ? d.baseY + d.leafH + 0.25 : d.collider.minY - 1;
    if (state === "closed") d.angle = d.inAngle; // next opening swings inward again
  }

  private setDoorBoth(i: number, state: DoorState) {
    const d = this.doors[i];
    if (!d || d.state === "broken") return;
    this.applyDoorState(d, state);
    if (d.partner >= 0) {
      const p = this.doors[d.partner];
      if (p && p.state !== "broken") this.applyDoorState(p, state);
    }
  }

  setDoor(i: number, open: boolean, px?: number, pz?: number) {
    const d = this.doors[i];
    if (!d || d.state === "broken") return;
    if (open && px !== undefined && pz !== undefined) {
      d.angle = this.awayAngle(d, px, pz, DOOR_OPEN_ANG);
      if (d.partner >= 0 && this.doors[d.partner]) {
        const p = this.doors[d.partner];
        p.angle = this.awayAngle(p, px, pz, DOOR_OPEN_ANG);
      }
    }
    this.setDoorBoth(i, open ? "open" : "closed");
  }

  toggleDoor(i: number, px?: number, pz?: number) {
    const d = this.doors[i];
    if (!d || d.state === "broken") return;
    if (d.state === "closed") this.setDoor(i, true, px, pz);
    else this.setDoorBoth(i, "closed");
  }

  /** Crouch-peek: ease a closed leaf ajar (~25°); release closes it again. */
  setDoorAjar(i: number, ajar: boolean) {
    const d = this.doors[i];
    if (!d || d.state === "broken") return;
    if (ajar) { if (d.state === "closed") this.setDoorBoth(i, "ajar"); }
    else if (d.state === "ajar") this.setDoorBoth(i, "closed");
  }

  /**
   * Sprint bash: spring-fling a closed leaf open (paired doubles burst
   * outward together). Returns true when the door was shut and burst.
   */
  bashDoor(i: number, px?: number, pz?: number): boolean {
    const d = this.doors[i];
    if (!d || d.state !== "closed") return false;
    const leaves = d.partner >= 0 ? [d, this.doors[d.partner]] : [d];
    for (const leaf of leaves) {
      if (!leaf) continue;
      leaf.angle =
        px !== undefined && pz !== undefined
          ? this.awayAngle(leaf, px, pz, DOOR_BASH_ANG)
          : -Math.sign(leaf.inAngle || 1) * DOOR_BASH_ANG;
      this.applyDoorState(leaf, "open");
      leaf.angVel = leaf.angle * 7;
      leaf.bashT = 0.3;
    }
    return true;
  }

  /** Apply the host's exact door verdict (doorState event): the swing angle
   *  is authoritative and ahead of the coarse snapshot flags. */
  setDoorExact(i: number, angle: number, bashed: boolean, broken?: boolean) {
    const d = this.doors[i];
    if (!d) return;
    if (broken) {
      this.breakDoor(i);
      return;
    }
    if (d.state === "broken") return;
    d.angle = angle;
    this.applyDoorState(d, Math.abs(angle) > 0.01 ? "open" : "closed");
    if (bashed && Math.abs(angle) > 0.01) {
      d.angVel = angle * 7;
      d.bashT = 0.3;
    }
  }

  /** Apply a snapshot door flag (engine receiveSnapshot path). */
  setDoorState(i: number, flag: number) {
    const d = this.doors[i];
    if (!d) return;
    if (flag === 3) { this.breakDoor(i); return; }
    if (d.state === "broken") return;
    const want: DoorState = flag === 2 || flag === 4 ? "open" : flag === 1 ? "ajar" : "closed";
    if (want === "open") {
      // flags encode swing DIRECTION only: keep the exact magnitude a
      // doorState event already delivered (bashed leaves rest at 115°)
      const sgn = flag === 4 ? -Math.sign(d.inAngle || 1) : Math.sign(d.inAngle || 1);
      if (d.state !== "open" || Math.sign(d.angle) !== sgn || d.angle === 0) {
        d.angle = sgn * DOOR_OPEN_ANG;
      }
    }
    this.applyDoorState(d, want);
  }

  /** Blow a leaf off its hinges: slab hidden, collider permanently gone. */
  breakDoor(i: number) {
    const d = this.doors[i];
    if (!d || d.state === "broken") return;
    d.state = "broken";
    d.open = false;
    d.hp = 0;
    d.collider.maxY = d.collider.minY - 1;
    d.group.visible = false;
    for (const m of d.scorch) m.removeFromParent();
    d.scorch.length = 0;
  }

  /** Bullet/blast damage on a leaf; swaps to the cracked visual below 50% HP. */
  damageDoor(i: number, dmg: number, nearLock = false) {
    const d = this.doors[i];
    if (!d || d.state === "broken") return { frac: 0, broke: false, steel: false, lock: false };
    d.hp = Math.max(0, d.hp - dmg);
    d.shake = Math.min(1, d.shake + dmg / 55);
    const frac = d.hp / d.maxHp;
    if (frac <= 0.5 && !d.cracked) {
      d.cracked = true;
      d.mesh.geometry = doorSlabGeometry(d.steel, true, d.leafW, d.leafH);
    }
    // a hit near the latch rattles a shut door ajar
    let lock = false;
    if (nearLock && d.state === "closed" && d.hp > 0) {
      lock = true;
      this.applyDoorState(d, "ajar");
      d.angVel = d.angle * 2.4;
      d.bashT = 0.3;
      if (d.partner >= 0) {
        const p = this.doors[d.partner];
        if (p && p.state === "closed") { this.applyDoorState(p, "ajar"); p.angVel = p.angle * 2.4; p.bashT = 0.3; }
      }
    }
    if (d.hp <= 0) {
      this.breakDoor(i);
      return { frac: 0, broke: true, steel: d.steel, lock };
    }
    return { frac, broke: false, steel: d.steel, lock };
  }

  /** Set a leaf's hp fraction from the host's verdict (client-side replica). */
  applyDoorFrac(i: number, frac: number) {
    const d = this.doors[i];
    if (!d || d.state === "broken") return;
    d.hp = Math.max(0, frac * d.maxHp);
    if (frac <= 0.5 && !d.cracked) {
      d.cracked = true;
      d.mesh.geometry = doorSlabGeometry(d.steel, true, d.leafW, d.leafH);
    }
  }

  doorShake(i: number, mag: number) {
    const d = this.doors[i];
    if (d) d.shake = Math.min(1, Math.max(d.shake, mag));
  }

  private readonly doorHitOut = { i: -1, t: 0, x: 0, y: 0, z: 0, lock: false };
  private readonly scorchTmp = new THREE.Vector3();

  /**
   * Nearest unbroken leaf crossed by a ray (bullet door hits), tested against
   * the slab in its current pose — shut, ajar or swung open. The returned
   * object is scratch reused across calls — copy values immediately.
   * `lock` flags a hit near the latch edge (within 0.42m of the free edge).
   */
  raycastDoor(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number) {
    const hit = this.doorHitOut;
    hit.i = -1;
    hit.t = maxDist;
    hit.lock = false;
    for (let i = 0; i < this.doors.length; i++) {
      const d = this.doors[i];
      if (d.state === "broken") continue;
      const dx = d.x - origin.x;
      const dz = d.z - origin.z;
      const rr = maxDist + 3.5;
      if (dx * dx + dz * dz > rr * rr) continue;
      // slab-local frame: hinge at the group origin, +X toward the free edge,
      // +Z the face normal — so a swung-open leaf is still a hittable slab
      // (it just stops blocking the doorway, via its crushed collider)
      const th = d.baseYaw + d.ang;
      const cx = Math.cos(th);
      const sz = Math.sin(th);
      const ox = origin.x - d.group.position.x;
      const oy = origin.y - d.baseY;
      const oz = origin.z - d.group.position.z;
      const lox = ox * cx - oz * sz;
      const loz = ox * sz + oz * cx;
      const ldx = dir.x * cx - dir.z * sz;
      const ldz = dir.x * sz + dir.z * cx;
      let tn = 0, tf = maxDist, ok = true;
      const slabs: [number, number, number, number][] = [
        [lox, ldx, -0.03, d.leafW + 0.03],
        [oy, dir.y, -0.05, d.leafH + 0.05],
        [loz, ldz, -0.075, 0.075],
      ];
      for (const [o, dd, lo, hi] of slabs) {
        if (Math.abs(dd) < 1e-9) { if (o < lo || o > hi) { ok = false; break; } continue; }
        let ta = (lo - o) / dd;
        let tb = (hi - o) / dd;
        if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
        tn = Math.max(tn, ta);
        tf = Math.min(tf, tb);
        if (tn > tf) { ok = false; break; }
      }
      if (!ok || tn < 0.05 || tn >= hit.t) continue;
      hit.i = i;
      hit.t = tn;
      hit.x = origin.x + dir.x * tn;
      hit.y = origin.y + dir.y * tn;
      hit.z = origin.z + dir.z * tn;
      hit.lock = lox + ldx * tn > d.leafW - 0.42;
    }
    return hit;
  }

  /** Stick a bullet-hole scorch decal on the leaf at a world point (last 3 kept). */
  addScorch(i: number, wx: number, wy: number, wz: number) {
    const d = this.doors[i];
    if (!d || d.state === "broken") return;
    if (!scorchMat.map) scorchMat.map = Tex.softDotTexture();
    let m: THREE.Mesh;
    if (d.scorch.length < 3) {
      m = new THREE.Mesh(scorchGeo, scorchMat);
      m.renderOrder = 2;
      d.scorch.push(m);
    } else {
      m = d.scorch[d.scorchIdx++ % 3];
    }
    d.mesh.add(m);
    d.mesh.updateWorldMatrix(true, false);
    const local = d.mesh.worldToLocal(this.scorchTmp.set(wx, wy, wz));
    const front = local.z >= 0;
    m.position.set(
      clamp(local.x, 0.04, Math.max(0.05, d.leafW - 0.04)),
      clamp(local.y, 0.05, Math.max(0.06, d.leafH - 0.05)),
      front ? 0.056 : -0.056,
    );
    m.rotation.set(0, front ? 0 : Math.PI, (i * 1.7 + local.x * 7) % 3.1);
    m.visible = true;
  }

  /** Nearest ladder whose top is worth climbing from (x, z, feet y), or null. */
  ladderAt(x: number, z: number, y: number): Ladder | null {
    let best: Ladder | null = null;
    let bd = 1.3;
    for (const l of this.ladders) {
      if (y >= l.y1 - 0.6 || l.y1 <= y + 1.4) continue;
      const dd = Math.hypot(x - l.x, z - l.z);
      if (dd < bd) { bd = dd; best = l; }
    }
    return best;
  }

  /** True when (x, z) sits inside a roofed footprint (interior audio hints). */
  isInside(x: number, z: number) {
    for (const f of this.footprints) {
      if (f.house && Math.abs(x - f.x) < f.w / 2 && Math.abs(z - f.z) < f.d / 2) return true;
    }
    return false;
  }

  /** Door panel the eye is looking at within maxDist, or -1. */
  aimDoor(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number) {
    let best = -1;
    let bd = maxDist;
    for (let i = 0; i < this.doors.length; i++) {
      const d = this.doors[i];
      if (d.state === "broken") continue;
      const dx = d.x - origin.x;
      const dy = 1.2 - origin.y;
      const dz = d.z - origin.z;
      const t = dx * dir.x + dy * dir.y + dz * dir.z;
      if (t < 0.2 || t > maxDist) continue;
      const px = origin.x + dir.x * t - d.x;
      const py = origin.y + dir.y * t - 1.2;
      const pz = origin.z + dir.z * t - d.z;
      if (px * px + py * py + pz * pz < 1.69 && t < bd) {
        bd = t;
        best = i;
      }
    }
    return best;
  }

  nearDoor(x: number, z: number, r: number) {
    let best = -1;
    let bd = r * r;
    this.doors.forEach((d, i) => {
      if (d.state === "broken") return;
      const dd = (d.x - x) ** 2 + (d.z - z) ** 2;
      if (dd < bd) {
        bd = dd;
        best = i;
      }
    });
    return best;
  }

  /** Nearest unbroken pane crossed by a ray (bullets / thrown grenades), or null. */
  raycastGlass(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number) {
    let best: { pane: GlassPane; t: number } | null = null;
    for (const pane of this.glass) {
      if (pane.stage === "broken") continue;
      const denom = pane.axis === "x" ? dir.z : dir.x;
      if (Math.abs(denom) < 1e-9) continue;
      const t = ((pane.axis === "x" ? pane.z - origin.z : pane.x - origin.x) / denom);
      if (t < 0.05 || t > maxDist || (best && t >= best.t)) continue;
      const px = origin.x + dir.x * t;
      const py = origin.y + dir.y * t;
      const pz = origin.z + dir.z * t;
      const along = pane.axis === "x" ? px - pane.x : pz - pane.z;
      if (Math.abs(along) > pane.w / 2 || Math.abs(py - pane.y) > pane.h / 2) continue;
      best = { pane, t };
    }
    return best;
  }

  private crackTextureFor(paneIdx: number, u: number, v: number) {
    const idx = u < 0.35 ? 4 : u > 0.65 ? 5 : v > 0.66 ? 2 : v < 0.34 ? 3 : paneIdx % 2;
    return this.glassCrackTexs[idx];
  }

  /** World matrix of one pane (also drives its mullion cross instance). */
  private paneMatrix(pane: GlassPane, out: THREE.Matrix4) {
    const e = new THREE.Euler(pane.rx, pane.axis === "z" ? Math.PI / 2 : 0, 0);
    const q = new THREE.Quaternion().setFromEuler(e);
    return out.compose(new THREE.Vector3(pane.x, pane.y, pane.z), q, new THREE.Vector3(pane.w, pane.h, 1));
  }

  private setPanePool(pool: THREE.InstancedMesh, pane: GlassPane, on: boolean) {
    if (on) {
      this.paneMatrix(pane, glassTmpM);
    } else {
      glassTmpM.makeScale(0, 0, 0);
    }
    pool.setMatrixAt(pane.slot, glassTmpM);
    pool.instanceMatrix.needsUpdate = true;
  }

  private applyPaneStage(pane: GlassPane, stage: GlassStage, crackTex?: THREE.Texture) {
    const pools = this.glassCellPools.get(pane.cell);
    if (!pools || pane.slot < 0) return; // pools built at map finalize
    this.setPanePool(pools.intact, pane, stage === "intact");
    const crackIdx = crackTex ? this.glassCrackTexs.indexOf(crackTex) : 0;
    pools.cracks.forEach((pool, i) => this.setPanePool(pool, pane, stage === "cracked" && crackIdx === i));
    this.setPanePool(pools.teeth, pane, stage === "broken");
    // the mullion cross shatters away with the glass
    this.setPanePool(pools.cross[pane.w > 2.0 ? 1 : 0], pane, stage !== "broken");
  }

  /**
   * Replace ~2,200 individual pane meshes with nine InstancedMesh pools:
   * intact, six crack variants, broken teeth rim, and two mullion crosses.
   * Each pane owns one slot per pool; inactive slots are scale-zero.
   */
  private buildGlassInstances() {
    const byCell = new Map<string, GlassPane[]>();
    for (const pane of this.glass) {
      const list = byCell.get(pane.cell) ?? [];
      pane.slot = list.length;
      list.push(pane);
      byCell.set(pane.cell, list);
    }
    if (!byCell.size) return;
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    const glassMat = (map: THREE.Texture, color: number, opacity: number) =>
      new THREE.MeshBasicMaterial({ map, color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false });
    const crossGeo = (wide: boolean) => {
      const parts: THREE.BufferGeometry[] = [new THREE.BoxGeometry(0.05, 1, 0.06), new THREE.BoxGeometry(1, 0.045, 0.06)];
      if (wide) {
        const l = new THREE.BoxGeometry(0.045, 1, 0.06); l.translate(-0.25, 0, 0); parts.push(l);
        const r = new THREE.BoxGeometry(0.045, 1, 0.06); r.translate(0.25, 0, 0); parts.push(r);
      }
      return mergeGeometries(parts, false)!;
    };
    const crossNormalGeo = crossGeo(false);
    const crossWideGeo = crossGeo(true);
    // one material set shared by every cell pool
    const intactMat = glassMat(this.glassIntactTex, 0xbfd9e2, 0.28);
    const crackMats = this.glassCrackTexs.map((t) => glassMat(t, 0xffffff, 0.95));
    const teethMat = glassMat(this.glassTeethTex, 0xffffff, 0.95);
    for (const [cell, panes] of byCell) {
      const n = panes.length;
      const mkPool = (geo: THREE.BufferGeometry, mat: THREE.Material, order = 3) => {
        const pool = new THREE.InstancedMesh(geo, mat, n);
        pool.renderOrder = order;
        for (let i = 0; i < n; i++) pool.setMatrixAt(i, zero);
        pool.instanceMatrix.needsUpdate = true;
        pool.frustumCulled = true;
        this.group.add(pool);
        return pool;
      };
      const pools = {
        intact: mkPool(this.glassGeo, intactMat),
        cracks: crackMats.map((m) => mkPool(this.glassGeo, m)),
        teeth: mkPool(this.glassGeo, teethMat),
        cross: [mkPool(crossNormalGeo, mullionMat, 0), mkPool(crossWideGeo, mullionMat, 0)],
      };
      // bound each pool to its cell so frustum culling works per chunk
      const min = new THREE.Vector3(Infinity, Infinity, Infinity);
      const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
      for (const pane of panes) {
        min.min(new THREE.Vector3(pane.x, pane.y, pane.z));
        max.max(new THREE.Vector3(pane.x, pane.y, pane.z));
      }
      const sphere = new THREE.Sphere(new THREE.Vector3().addVectors(min, max).multiplyScalar(0.5), min.distanceTo(max) / 2 + 4);
      for (const pool of [pools.intact, pools.teeth, ...pools.cracks, ...pools.cross]) pool.boundingSphere = sphere;
      // InstancedMesh frustum culling reads geometry bounds unless a mesh-level sphere is set
      this.glassCellPools.set(cell, pools);
    }
    for (const pane of this.glass) this.applyPaneStage(pane, pane.stage);
  }

  /**
   * Advance a pane's destruction stage. A light bullet hit on intact glass
   * only cracks it (stage 1, still blocks at 85%); a second hit, a heavy
   * round, a throwable, or a body crash goes straight to shattered (stage 2).
   * Returns the new stage, or null when nothing changed.
   */
  hitGlassPane(i: number, opts: { u?: number; v?: number; heavy?: boolean; body?: boolean } = {}): GlassStage | null {
    const pane = this.glass[i];
    if (!pane || pane.stage === "broken") return null;
    if (pane.stage === "intact" && !opts.heavy && !opts.body) {
      pane.stage = "cracked";
      this.applyPaneStage(pane, "cracked", this.crackTextureFor(i, opts.u ?? 0.5, opts.v ?? 0.5));
      return "cracked";
    }
    pane.stage = "broken";
    this.applyPaneStage(pane, "broken");
    return "broken";
  }

  /** Set a pane's stage absolutely (remote host event). Returns true when it changed. */
  applyGlassStage(i: number, stage: GlassStage, u?: number, v?: number) {
    const pane = this.glass[i];
    if (!pane || pane.stage === stage) return false;
    pane.stage = stage;
    this.applyPaneStage(pane, stage, stage === "cracked" ? this.crackTextureFor(i, u ?? 0.5, v ?? 0.5) : undefined);
    return true;
  }

  /** Shatter a pane outright (legacy helper). Returns true only on the transition to broken. */
  breakGlass(i: number) {
    return this.hitGlassPane(i, { heavy: true, body: true }) === "broken";
  }

  /** Unit normal of a pane's plane (shard-burst fallback direction). */
  paneNormal(i: number, out = new THREE.Vector3()) {
    const pane = this.glass[i];
    return pane?.axis === "x" ? out.set(0, 0, 1) : out.set(1, 0, 0);
  }

  /**
   * Swept body-vs-glass test for one physics tick: the body capsule travels
   * from (px,py,pz) to (cx,cy,cz) with the given radius/height. A pane is hit
   * when the segment actually crosses its plane within the inflated opening
   * and the body's vertical span at the crossing overlaps the pane band —
   * catches sprint-throughs, jumps out of 2nd-floor windows, slides and
   * mantle arcs, at any tick rate. Returns hits sorted by travel t.
   */
  sweepBodyGlass(
    px: number, py: number, pz: number,
    cx: number, cy: number, cz: number,
    radius: number, height: number,
  ) {
    const hits: { i: number; t: number; point: THREE.Vector3; u: number; v: number }[] = [];
    const pad = radius + 0.14;
    const minX = Math.min(px, cx) - pad;
    const maxX = Math.max(px, cx) + pad;
    const minZ = Math.min(pz, cz) - pad;
    const maxZ = Math.max(pz, cz) + pad;
    const footMin = Math.min(py, cy) + 0.12;
    const footMax = Math.max(py, cy) + height + 0.15;
    for (let i = 0; i < this.glass.length; i++) {
      const pane = this.glass[i];
      if (pane.stage === "broken") continue;
      const pMinX = pane.axis === "x" ? pane.x - pane.w / 2 : pane.x - 0.12;
      const pMaxX = pane.axis === "x" ? pane.x + pane.w / 2 : pane.x + 0.12;
      const pMinZ = pane.axis === "x" ? pane.z - 0.12 : pane.z - pane.w / 2;
      const pMaxZ = pane.axis === "x" ? pane.z + 0.12 : pane.z + pane.w / 2;
      if (maxX < pMinX || minX > pMaxX || maxZ < pMinZ || minZ > pMaxZ) continue;
      const pMinY = pane.y - pane.h / 2;
      const pMaxY = pane.y + pane.h / 2;
      if (footMax < pMinY || footMin > pMaxY) continue;
      // the segment must cross the pane plane this tick (no parallel grazes)
      const d0 = pane.axis === "x" ? pz - pane.z : px - pane.x;
      const d1 = pane.axis === "x" ? cz - pane.z : cx - pane.x;
      if (d0 === 0 || Math.sign(d0) === Math.sign(d1)) continue;
      const t = d0 / (d0 - d1);
      const hx = px + (cx - px) * t;
      const hy = py + (cy - py) * t;
      const hz = pz + (cz - pz) * t;
      const lat = pane.axis === "x" ? hx - pane.x : hz - pane.z;
      if (Math.abs(lat) > pane.w / 2 + radius * 0.75) continue;
      if (hy + height + 0.15 < pMinY || hy + 0.12 > pMaxY) continue;
      hits.push({
        i, t,
        point: new THREE.Vector3(hx, hy + height * 0.55, hz),
        u: clamp(0.5 + lat / pane.w, 0, 1),
        v: clamp(0.5 + (hy - pane.y) / pane.h, 0, 1),
      });
    }
    hits.sort((a, b) => a.t - b.t);
    return hits;
  }

  /** Horizontal distance to the nearest shattered pane (glass-crunch footsteps), Infinity if none. */
  nearestShatteredGlass(x: number, z: number) {
    let best = Infinity;
    for (const pane of this.glass) {
      if (pane.stage !== "broken") continue;
      const d = Math.hypot(x - pane.x, z - pane.z);
      if (d < best) best = d;
    }
    return best;
  }

  /** Inside-gas fog driver (0 = clear island air, 1 = deep in the gas). */
  setGasFog(k: number) {
    this.gasFogTarget = Math.max(0, Math.min(1, k));
  }

  get gasFogK() {
    return this.gasFogCur;
  }

  /** Restore every pane and shut every door (called when a match starts). */
  resetDynamics() {
    if (!this.built) return; // async build still running: nothing dynamic exists yet
    for (const pane of this.glass) {
      pane.stage = "intact";
      this.applyPaneStage(pane, "intact");
    }
    this.doors.forEach((d) => {
      d.state = "closed";
      d.open = false;
      d.hp = d.maxHp;
      d.cracked = false;
      d.mesh.geometry = doorSlabGeometry(d.steel, false, d.leafW, d.leafH);
      d.group.visible = true;
      d.ang = 0; d.angVel = 0; d.bashT = 0; d.shake = 0;
      d.angle = d.inAngle;
      d.amount = 0;
      d.collider.maxY = d.baseY + d.leafH + 0.25;
      d.group.rotation.y = d.baseYaw;
      for (const m of d.scorch) m.removeFromParent();
      d.scorch.length = 0;
      d.scorchIdx = 0;
    });
  }

  /* ------------------------------------------------- spatial hash broadphase */

  private colliderBounds(c: Collider): [number, number, number, number] {
    if (c.t === "cyl") return [c.x - c.r, c.z - c.r, c.x + c.r, c.z + c.r];
    return [c.minX, c.minZ, c.maxX, c.maxZ];
  }

  /** Bucket every collider into the spatial hash grid. Call once after building. */
  /**
   * Exact-union AABB merge: face-adjacent boxes with identical ranges on the
   * other two axes fuse into one collider (same occupied volume, so movement
   * and bullet tests are unchanged). Live-mutated colliders (door leaves,
   * elevator cabs) are excluded by identity. Runs at finalize and once at
   * the end of the Krasnov POI pass so the census log reflects merged counts.
   */
  mergeColliders() {
    const live = new Set<Collider>();
    for (const d of this.doors) live.add(d.collider);
    for (const e of this.elevators) live.add(e.collider);
    const boxes = this.colliders.filter((c) => c.t === "box" && !live.has(c)) as Extract<Collider, { t: "box" }>[];
    const rest = this.colliders.filter((c) => c.t !== "box" || live.has(c));
    const TOL = 0.02;
    const q = (v: number) => Math.round(v / TOL) * TOL;
    let merged: Extract<Collider, { t: "box" }>[] = boxes;
    for (let iter = 0; iter < 10; iter++) {
      let changed = false;
      for (const axis of ["x", "z", "y"] as const) {
        const lo = axis === "x" ? "minX" : axis === "z" ? "minZ" : "minY";
        const hi = axis === "x" ? "maxX" : axis === "z" ? "maxZ" : "maxY";
        const others = (["minX", "maxX", "minY", "maxY", "minZ", "maxZ"] as const).filter((k) => k !== lo && k !== hi);
        const groups = new Map<string, Extract<Collider, { t: "box" }>[]>();
        for (const b of merged) {
          const k = `${axis}|${b.bullet ? 1 : 0}|${others.map((o) => q(b[o]).toFixed(2)).join("|")}`;
          const g = groups.get(k) ?? [];
          g.push(b);
          groups.set(k, g);
        }
        const used = new Set<Extract<Collider, { t: "box" }>>();
        const out: Extract<Collider, { t: "box" }>[] = [];
        for (const g of groups.values()) {
          if (g.length < 2) continue;
          g.sort((a, b) => a[lo] - b[lo]);
          let cur: Extract<Collider, { t: "box" }> | null = null;
          for (const b of g) {
            used.add(b);
            if (cur && b[lo] - cur[hi] <= TOL && b[hi] > cur[lo]) {
              if (b[hi] > cur[hi]) cur = { ...cur, [hi]: b[hi] } as Extract<Collider, { t: "box" }>;
              changed = true;
            } else {
              if (cur) out.push(cur);
              cur = b;
            }
          }
          if (cur) out.push(cur);
        }
        if (used.size) merged = [...merged.filter((b) => !used.has(b)), ...out];
      }
      if (!changed) break;
    }
    this.colliders.length = 0;
    this.colliders.push(...rest, ...merged);
  }

  finalizeColliders() {
    // doorway clearance audit over the raw (pre-merge) static collider list
    this.doorwayBlockers.length = 0;
    this.doorwayStructural = 0;
    for (const c of this.colliders) {
      const b = c.t === "cyl"
        ? { minX: c.x - c.r, maxX: c.x + c.r, minY: c.minY, maxY: c.maxY, minZ: c.z - c.r, maxZ: c.z + c.r }
        : c;
      const hit = c.t === "cyl"
        ? this.portalHitCyl(c.x, c.z, c.r, c.minY, c.maxY)
        : this.portalHit(b.minX, b.maxX, b.minY, b.maxY, b.minZ, b.maxZ);
      if (hit) {
        const dx = b.maxX - b.minX, dy = b.maxY - b.minY, dz = b.maxZ - b.minZ;
        const structural = c.t === "ramp" || this.wallLike(dx, dy, dz);
        if (structural) this.doorwayStructural++;
        this.doorwayBlockers.push({
          x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2, z: (b.minZ + b.maxZ) / 2,
          px: hit.x, pz: hit.z, along: hit.along, py0: hit.y0, dx, dy, dz, structural,
        });
      }
    }
    const props = this.doorwayBlockers.length - this.doorwayStructural;
    if (props) {
      console.warn(`[doorway] ${props} prop collider(s) intrude on ${this.doorPortals.length} door portals (${this.doorwayStructural} structural, ${this.doorwayWarns} guard actions) - see doorwayBlockers`);
    } else {
      console.info(`[doorway] ${this.doorPortals.length} portals clear of props (${this.doorwayStructural} structural shell pieces in side margins, ${this.doorwayWarns} props nudged clear at build)`);
    }
    this.mergeColliders();
    this.grid.clear();
    for (const c of this.colliders) this.grid.insert(c);
    for (const c of this.dynColliders) this.grid.insert(c);
    this.gridReady = true;
    this.indexedStatic = this.colliders.length;
    this.indexedDyn = this.dynColliders.length;
  }

  /** Colliders overlapping an XZ rectangle (broadphase; narrow checks still apply). */
  private queryColliders(x0: number, z0: number, x1: number, z1: number): Set<Collider> {
    const out = this.querySet;
    out.clear();
    if (!this.gridReady) {
      for (const c of this.colliders) out.add(c);
      for (const c of this.dynColliders) out.add(c);
      return out;
    }
    this.grid.queryRect(x0, z0, x1, z1, out);
    return out;
  }

  /** Highest standable surface under (x, z) near height y: terrain, slabs, crate tops, ramps. */
  supportHeight(x: number, z: number, y: number) {
    let best = this.getHeight(x, z);
    for (const c of this.queryColliders(x - 0.3, z - 0.3, x + 0.3, z + 0.3)) {
      if (c.t === "box") {
        if (c.maxY > y + 0.6 || c.maxY < y - 1.2) continue;
        if (x > c.minX - 0.3 && x < c.maxX + 0.3 && z > c.minZ - 0.3 && z < c.maxZ + 0.3 && c.maxY > best) best = c.maxY;
      } else if (c.t === "ramp") {
        if (x < c.minX - 0.3 || x > c.maxX + 0.3 || z < c.minZ - 0.3 || z > c.maxZ + 0.3) continue;
        const hAt = rampHeight(c, clamp(x, c.minX, c.maxX), clamp(z, c.minZ, c.maxZ));
        if (hAt <= y + 0.6 && hAt >= y - 1.2 && hAt > best) best = hAt;
      }
    }
    return best;
  }

  /**
   * Multi-floor sampling: the highest walkable surface at or below footY + stepUp
   * (stepping up onto slabs/ramps) and the lowest ceiling overhead — so a caller can
   * walk under a balcony and on top of a roof in the same building.
   */
  sampleFloorAndCeiling(x: number, z: number, footY: number, radius = 0.42, stepUp = 0.65) {
    const floor = this.supportHeight(x, z, footY + stepUp - 0.6);
    let ceiling = Infinity;
    for (const c of this.queryColliders(x - radius, z - radius, x + radius, z + radius)) {
      if (c.t === "box") {
        if (c.minY > footY + 0.5 && x > c.minX - radius && x < c.maxX + radius && z > c.minZ - radius && z < c.maxZ + radius)
          ceiling = Math.min(ceiling, c.minY);
      } else if (c.t === "ramp") {
        if (x < c.minX - radius || x > c.maxX + radius || z < c.minZ - radius || z > c.maxZ + radius) continue;
        const hAt = rampHeight(c, clamp(x, c.minX, c.maxX), clamp(z, c.minZ, c.maxZ));
        if (hAt > footY + 0.5) ceiling = Math.min(ceiling, hAt);
      }
    }
    return { floor, ceiling };
  }

  /**
   * Floor-aware routing over the registered stair flights. Nodes are flight
   * endpoints (bottom/top pairs in build order); edges connect each flight and
   * any two endpoints sharing a floor within 7m (landings). Returns the node
   * list to walk through, or null when no level change is needed / no path.
   */
  routeViaStairs(from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }) {
    if (Math.abs(from.y - to.y) <= 0.7) return null;
    const nodes = this.stairNodes;
    const N = nodes.length;
    if (N < 2) return null;
    const S = N;
    const E = N + 1;
    const dist = new Float64Array(N + 2).fill(Infinity);
    const prev = new Int32Array(N + 2).fill(-1);
    const done = new Uint8Array(N + 2);
    const xz = (ax: number, az: number, bx: number, bz: number) => Math.hypot(ax - bx, az - bz);
    const relax = (u: number, v: number, w: number) => {
      if (!done[v] && dist[u] + w < dist[v]) {
        dist[v] = dist[u] + w;
        prev[v] = u;
      }
    };
    dist[S] = 0;
    for (;;) {
      let u = -1;
      let best = Infinity;
      for (let i = 0; i < N + 2; i++) if (!done[i] && dist[i] < best) { best = dist[i]; u = i; }
      if (u < 0 || u === E) break;
      done[u] = 1;
      const up = u === S ? from : nodes[u];
      for (let v = 0; v < N; v++) {
        if (v === u) continue;
        const np = nodes[v];
        if (u === S) {
          if (Math.abs(np.y - from.y) <= 0.7) relax(u, v, xz(from.x, from.z, np.x, np.z));
        } else if (v === (u ^ 1)) {
          relax(u, v, Math.hypot(up.x - np.x, up.y - np.y, up.z - np.z));
        } else if (Math.abs(np.y - up.y) <= 0.7) {
          const d = xz(up.x, up.z, np.x, np.z);
          if (d <= 7) relax(u, v, d);
        }
      }
      if (u !== S && Math.abs(to.y - up.y) <= 0.7) relax(u, E, xz(up.x, up.z, to.x, to.z));
    }
    if (!Number.isFinite(dist[E])) return null;
    const path: { x: number; y: number; z: number }[] = [];
    for (let cur = prev[E]; cur >= 0 && cur !== S; cur = prev[cur]) path.push(nodes[cur]);
    path.reverse();
    return path.length ? path : null;
  }

  /** Is there room to stand at (x, z) with the feet at height y? */
  hasHeadroom(x: number, z: number, y: number) {
    for (const c of this.queryColliders(x - 0.35, z - 0.35, x + 0.35, z + 0.35)) {
      if (c.maxY <= y || c.minY >= y + 1.8) continue;
      if (c.t === "box") {
        if (x > c.minX - 0.35 && x < c.maxX + 0.35 && z > c.minZ - 0.35 && z < c.maxZ + 0.35) return false;
      } else if (c.t === "ramp") {
        if (x < c.minX - 0.35 || x > c.maxX + 0.35 || z < c.minZ - 0.35 || z > c.maxZ + 0.35) continue;
        const hAt = rampHeight(c, clamp(x, c.minX, c.maxX), clamp(z, c.minZ, c.maxZ));
        if (hAt > y + 0.05 && c.minY < y + 1.8) return false;
      } else if ((x - c.x) ** 2 + (z - c.z) ** 2 < (c.r + 0.35) ** 2) return false;
    }
    return true;
  }

  private rayBoxSpan(o: THREE.Vector3, d: THREE.Vector3, c: Extract<Collider, { t: "box" }>): [number, number] | null {
    let t0 = -Infinity;
    let t1 = Infinity;
    const axes = [
      [d.x, o.x, c.minX, c.maxX],
      [d.y, o.y, c.minY, c.maxY],
      [d.z, o.z, c.minZ, c.maxZ],
    ] as const;
    for (const [dd, oo, lo, hi] of axes) {
      if (Math.abs(dd) < 1e-9) {
        if (oo < lo || oo > hi) return null;
        continue;
      }
      let a = (lo - oo) / dd;
      let b = (hi - oo) / dd;
      if (a > b) [a, b] = [b, a];
      t0 = Math.max(t0, a);
      t1 = Math.min(t1, b);
      if (t0 > t1) return null;
    }
    return [Math.max(t0, 0), t1];
  }

  private rayCylSpan(o: THREE.Vector3, d: THREE.Vector3, c: Extract<Collider, { t: "cyl" }>): [number, number] | null {
    const ox = o.x - c.x;
    const oz = o.z - c.z;
    const a = d.x * d.x + d.z * d.z;
    if (a < 1e-9) return null;
    const b = 2 * (ox * d.x + oz * d.z);
    const cc = ox * ox + oz * oz - c.r * c.r;
    const disc = b * b - 4 * a * cc;
    if (disc < 0) return null;
    const sq = Math.sqrt(disc);
    const t1 = (-b + sq) / (2 * a);
    if (t1 < 0) return null;
    const t0 = Math.max(0, (-b - sq) / (2 * a));
    const y = o.y + d.y * t0;
    if (y < c.minY || y > c.maxY) return null;
    return [t0, t1];
  }

  /**
   * First hit along a ray, with how thick it is (Infinity for terrain) and the
   * height of its top — enough for wallbangs and mantling.
   */
  /** Ray vs sloped stair/ramp solid: march the ramp AABB span in small steps. */
  private rayRampSpan(o: THREE.Vector3, d: THREE.Vector3, c: RampCollider): [number, number] | null {
    const box: Extract<Collider, { t: "box" }> = { t: "box", minX: c.minX, maxX: c.maxX, minY: c.minY, maxY: c.maxY, minZ: c.minZ, maxZ: c.maxZ };
    const outer = this.rayBoxSpan(o, d, box);
    if (!outer) return null;
    const [t0, t1] = outer;
    const step = 0.35;
    for (let t = Math.max(0, t0); t <= t1; t += step) {
      const x = o.x + d.x * t;
      const y = o.y + d.y * t;
      const z = o.z + d.z * t;
      if (y < rampHeight(c, x, z) - 0.02) return [Math.max(0, t - step), t];
    }
    return null;
  }

  raycastHit(origin: THREE.Vector3, dir: THREE.Vector3, max: number, thinnest = 0, forBullet = false) {
    let best: { t: number; thickness: number; top: number } | null = null;
    // sweep the spatial hash along the ray so long shots stay cheap on a 600m island
    const rayColliders = new Set<Collider>();
    const samples = Math.max(1, Math.ceil(max / (GRID_CELL * 0.5)));
    for (let i = 0; i <= samples; i++) {
      const t = (i / samples) * max;
      const sx = origin.x + dir.x * t;
      const sz = origin.z + dir.z * t;
      for (const c of this.queryColliders(sx - GRID_CELL / 2, sz - GRID_CELL / 2, sx + GRID_CELL / 2, sz + GRID_CELL / 2)) rayColliders.add(c);
    }
    for (const c of rayColliders) {
      if (forBullet && c.bullet === false) continue;
      if (c.t === "cyl" && c.r < thinnest) continue;
      const span = c.t === "box" ? this.rayBoxSpan(origin, dir, c) : c.t === "ramp" ? this.rayRampSpan(origin, dir, c) : this.rayCylSpan(origin, dir, c);
      if (!span) continue;
      const [t0, t1] = span;
      if (t1 < 0 || t0 > max) continue;
      if (!best || t0 < best.t) best = { t: t0, thickness: Math.max(0, t1 - t0), top: c.maxY };
    }
    // moving consist hulls (walls/floors/roofs/ends): hard cover for bullets,
    // knives and grenades alike; open doorways and windows stay pass-through
    if (this.trainSimRef) {
      const tt = raycastTrainCars(this.trainSimRef, origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, max);
      if (tt < max && (!best || tt < best.t)) {
        best = { t: tt, thickness: 0.15, top: origin.y + dir.y * tt };
      }
    }
    const limit = best ? Math.min(max, best.t) : max;
    const step = 0.9;
    for (let t = step; t < limit + step; t += step) {
      const tt = Math.min(t, limit);
      if (origin.y + dir.y * tt < this.getHeight(origin.x + dir.x * tt, origin.z + dir.z * tt)) {
        let lo = Math.max(0, t - step);
        let hi = tt;
        for (let k = 0; k < 6; k++) {
          const mid = (lo + hi) / 2;
          if (origin.y + dir.y * mid < this.getHeight(origin.x + dir.x * mid, origin.z + dir.z * mid)) hi = mid;
          else lo = mid;
        }
        const terrain = { t: lo, thickness: Infinity, top: this.getHeight(origin.x + dir.x * lo, origin.z + dir.z * lo) };
        return !best || terrain.t < best.t ? terrain : best;
      }
      if (tt >= limit) break;
    }
    return best;
  }

  /** Distance to the first solid or terrain hit along a normalised ray, or `max`. */
  raycast(origin: THREE.Vector3, dir: THREE.Vector3, max: number, thinnest = 0, forBullet = false) {
    const hit = this.raycastHit(origin, dir, max, thinnest, forBullet);
    return hit ? hit.t : max;
  }

  private readonly losDir = new THREE.Vector3();

  /** True when a shut/ajar leaf crosses the segment — door colliders are
   *  bullet-exempt, so bullet-path sight queries must consult the slab. */
  private doorBlocksSight(a: THREE.Vector3, dir: THREE.Vector3, len: number) {
    if (len < 0.1) return false;
    const hit = this.raycastDoor(a, dir, len);
    if (hit.i < 0 || hit.t >= len - 0.06) return false;
    const st = this.doors[hit.i].state;
    return st === "closed" || st === "ajar";
  }

  lineOfSight(a: THREE.Vector3, b: THREE.Vector3) {
    this.losDir.copy(b).sub(a);
    const len = this.losDir.length();
    if (len < 0.01) return true;
    this.losDir.divideScalar(len);
    // fence rails don't block sight either
    const clear = this.raycast(a, this.losDir, len, 0, true) >= len - 0.05;
    if (!clear) return false;
    if (this.doorBlocksSight(a, this.losDir, len)) return false;
    for (const s of this.smokes) {
      const t = clamp((s.x - a.x) * this.losDir.x + (s.y - a.y) * this.losDir.y + (s.z - a.z) * this.losDir.z, 0, len);
      const dx = a.x + this.losDir.x * t - s.x;
      const dy = a.y + this.losDir.y * t - s.y;
      const dz = a.z + this.losDir.z * t - s.z;
      if (dx * dx + dy * dy + dz * dz < s.r * s.r) return false;
    }
    return this.raycast(a, this.losDir, len, 0, true) >= len - 0.05;
  }

  isBlocked(x: number, z: number, r: number, outdoorsOnly = false) {
    const h = this.getHeight(x, z);
    if (outdoorsOnly && this.footprints.some((f) => f.house && Math.abs(x - f.x) < f.w / 2 + r && Math.abs(z - f.z) < f.d / 2 + r)) return true;
    for (const c of this.queryColliders(x - r, z - r, x + r, z + r)) {
      if (c.minY > h + 1.6) continue;
      if (c.t === "box") {
        if (x > c.minX - r && x < c.maxX + r && z > c.minZ - r && z < c.maxZ + r) return true;
      } else if (c.t === "ramp") {
        if (x < c.minX - r || x > c.maxX + r || z < c.minZ - r || z > c.maxZ + r) continue;
        const hAt = rampHeight(c, clamp(x, c.minX, c.maxX), clamp(z, c.minZ, c.maxZ));
        if (hAt > h + 0.65 && hAt < h + 1.6) return true;
      } else if ((x - c.x) ** 2 + (z - c.z) ** 2 < (c.r + r) ** 2) return true;
    }
    return false;
  }

  randomOpenPoint(cx: number, cz: number, rMin: number, rMax: number, rng: () => number = Math.random) {
    for (let i = 0; i < 50; i++) {
      const a = rng() * TAU;
      const d = lerp(rMin, rMax, Math.sqrt(rng()));
      const x = cx + Math.cos(a) * d;
      const z = cz + Math.sin(a) * d;
      if (Math.hypot(x, z) > PLAY_RADIUS - 3) continue;
      const y = this.getHeight(x, z);
      if (y < -0.5 || this.isBlocked(x, z, 0.9, true)) continue;
      return new THREE.Vector3(x, y, z);
    }
    return null;
  }

  /* ----------------------------------------------------------------- map */

  /**
   * North-up overview used by the minimap/big map: 1 px per metre over the full
   * island (canvas pixel (0,0) is world (+HALF,+HALF); +Z up, +X left, matching
   * the sx/sy projection in hudDraw).
   */
  /** Krasnov tactical map: elevation-shaded terrain with the river canal,
   *  ring highway + avenues, rail loop, bridges and the 12 POI labels baked in. */
  /** In-progress strategic-map raster (banded so the async build can yield). */
  private mapState: {
    canvas: HTMLCanvasElement;
    g: CanvasRenderingContext2D;
    img: ImageData;
    stepPx: number;
    color: THREE.Color;
  } | null = null;
  private mapBandV0 = 0;
  private mapBandV1 = 0;

  private buildMap(): HTMLCanvasElement {
    const S = HALF * 2;
    if (!this.mapState) {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = S;
      const g = canvas.getContext("2d")!;
      this.mapState = {
        canvas,
        g,
        img: g.createImageData(S, S),
        stepPx: this.mapId === "krasnov_valley" ? 3 : 2,
        color: new THREE.Color(),
      };
    }
    const full = this.mapBandV0 === 0 && this.mapBandV1 === 0;
    const v0 = full ? 0 : this.mapBandV0;
    const v1 = full ? S : this.mapBandV1;
    this.rasterMapBand(v0, v1);
    if (!full && v1 < S) return this.mapState.canvas;
    const { canvas, g, img } = this.mapState;
    this.mapState = null;
    this.mapBandV0 = 0;
    this.mapBandV1 = 0;
    g.putImageData(img, 0, 0);
    if (this.mapId === "krasnov_valley") this.finishKrasnovMap(g);
    else this.finishSectorMap(g);
    return canvas;
  }

  private rasterMapBand(v0: number, v1: number) {
    const st = this.mapState!;
    const S = HALF * 2;
    const { img, stepPx, color: c } = st;
    const krasnov = this.mapId === "krasnov_valley";
    for (let v = v0; v < v1; v += stepPx) {
      for (let u = 0; u < S; u += stepPx) {
        const x = HALF - u - 1;
        const z = HALF - v - 1;
        const h = this.getHeight(x, z);
        if (h < WATER_Y) c.setHex(0x2b5f7a).multiplyScalar(clamp(1 + (h - WATER_Y) * 0.05, 0.55, 1));
        else if (krasnov) this.groundColor(x, z, h, c).multiplyScalar(clamp(1 + (h - this.getHeight(x + 3, z + 3)) * 0.22, 0.68, 1.38));
        else this.groundColor(x, z, h, c).multiplyScalar(clamp(1 + (h - this.getHeight(x + 1.5, z + 1.5)) * 0.3, 0.7, 1.35));
        const hex = c.getHex();
        for (let dv = 0; dv < stepPx; dv++) {
          for (let du = 0; du < stepPx; du++) {
            const k = ((v + dv) * S + u + du) * 4;
            img.data[k] = (hex >> 16) & 255;
            img.data[k + 1] = (hex >> 8) & 255;
            img.data[k + 2] = hex & 255;
            img.data[k + 3] = 255;
          }
        }
      }
    }
  }

  private finishSectorMap(g: CanvasRenderingContext2D) {
    const S = HALF * 2;
    const px = (wx: number) => HALF - wx;
    const pz = (wz: number) => HALF - wz;
    // canal line, then roads over the top (bridges cross it)
    g.strokeStyle = "rgba(140,136,128,0.9)";
    g.lineWidth = 9;
    g.beginPath();
    g.moveTo(px(CANAL_X), 0);
    g.lineTo(px(CANAL_X), S);
    g.stroke();
    g.strokeStyle = "rgba(158,132,94,0.85)";
    g.lineWidth = 4;
    g.beginPath();
    for (const [ax, az, bx, bz] of ROADS) {
      g.moveTo(px(ax), pz(az));
      g.lineTo(px(bx), pz(bz));
    }
    g.stroke();
    // rail loop: crisp dark-grey line over the roads
    g.strokeStyle = "#33333a";
    g.lineWidth = 3;
    g.beginPath();
    railMapPoints(this.railPath, 3).forEach((p, i) => {
      if (i === 0) g.moveTo(px(p.x), pz(p.z));
      else g.lineTo(px(p.x), pz(p.z));
    });
    g.closePath();
    g.stroke();
    g.fillStyle = "rgba(30,62,28,0.75)";
    for (const [x, z] of this.treeDots) {
      g.beginPath();
      g.arc(px(x), pz(z), 1.6, 0, TAU);
      g.fill();
    }
    g.lineWidth = 1;
    for (const f of this.footprints) {
      g.fillStyle = f.house ? "#ddd3bf" : `#${new THREE.Color(f.color).getHexString()}`;
      const u = px(f.x + f.w / 2);
      const v = pz(f.z + f.d / 2);
      g.fillRect(u, v, f.w, f.d);
      g.strokeStyle = "rgba(20,20,20,0.8)";
      g.strokeRect(u, v, f.w, f.d);
    }
    // POI centre dots (labels are drawn by the HUD in big-map mode)
    for (const p of this.pois) {
      g.beginPath();
      g.arc(px(p.x), pz(p.z), 3, 0, TAU);
      g.fillStyle = "#fff";
      g.fill();
      g.strokeStyle = "#111";
      g.stroke();
    }
    g.strokeStyle = "rgba(255,255,255,0.13)";
    for (let k = 0; k <= S; k += 100) {
      g.beginPath();
      g.moveTo(k, 0);
      g.lineTo(k, S);
      g.moveTo(0, k);
      g.lineTo(S, k);
      g.stroke();
    }
  }

  private finishKrasnovMap(g: CanvasRenderingContext2D) {
    const px = (wx: number) => HALF - wx;
    const pz = (wz: number) => HALF - wz;
    // reservoir north of the dam wall, then the winding river canal to the port
    g.fillStyle = "rgba(88,140,168,0.92)";
    g.fillRect(px(80), pz(-430), 360, 132);
    g.strokeStyle = "rgba(88,140,168,0.95)";
    g.lineWidth = 13;
    g.lineJoin = "round";
    g.beginPath();
    RIVER_SAMPLES.forEach((pt, i) => {
      if (i === 0) g.moveTo(px(pt.x), pz(pt.z));
      else g.lineTo(px(pt.x), pz(pt.z));
    });
    g.stroke();
    // ring highway + cross-city avenues
    g.strokeStyle = "rgba(124,108,80,0.95)";
    g.lineWidth = 8;
    g.beginPath();
    for (const [ax, az, bx, bz] of ROADS) {
      g.moveTo(px(ax), pz(az));
      g.lineTo(px(bx), pz(bz));
    }
    g.stroke();
    // rail loop
    g.strokeStyle = "#33333a";
    g.lineWidth = 3.5;
    g.beginPath();
    railMapPoints(this.railPath, 4).forEach((pt, i) => {
      if (i === 0) g.moveTo(px(pt.x), pz(pt.z));
      else g.lineTo(px(pt.x), pz(pt.z));
    });
    g.closePath();
    g.stroke();
    // vehicle bridges over the river
    g.fillStyle = "#d8d3c3";
    for (const b of this.def.vehicleBridges!) {
      const bw = b.along === "x" ? b.span : b.width;
      const bd = b.along === "x" ? b.width : b.span;
      g.fillRect(px(b.x) - bw / 2, pz(b.z) - bd / 2, bw, bd);
    }
    g.fillStyle = "rgba(30,62,28,0.7)";
    for (const [tx, tz] of this.treeDots) {
      g.beginPath();
      g.arc(px(tx), pz(tz), 2, 0, TAU);
      g.fill();
    }
    g.lineWidth = 1;
    for (const f of this.footprints) {
      g.fillStyle = f.house ? "#ddd3bf" : `#${new THREE.Color(f.color).getHexString()}`;
      g.fillRect(px(f.x + f.w / 2), pz(f.z + f.d / 2), f.w, f.d);
      g.strokeStyle = "rgba(20,20,20,0.8)";
      g.strokeRect(px(f.x + f.w / 2), pz(f.z + f.d / 2), f.w, f.d);
    }
    // POI dot markers only — names are drawn exactly once, dynamically, by
    // hudDraw on the full tactical map. Baking text into this shared raster
    // duplicated it on the full map and blew giant letters up on the minimap.
    for (const p of this.pois) {
      const X = px(p.x), Y = pz(p.z);
      g.beginPath();
      g.arc(X, Y, 5, 0, TAU);
      g.fillStyle = "#fff";
      g.fill();
      g.strokeStyle = "#111";
      g.lineWidth = 2;
      g.stroke();
    }
  }
}
