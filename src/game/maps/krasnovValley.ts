import { clamp, fbm, lerp, smoothstep } from "../utils";

/**
 * KRASNOV VALLEY — the large-map geography definition (1200 × 1200 m).
 *
 * Pure data + the raw heightfield: the elevated northern Dam & Ridge feeds a
 * spillway and a winding River Canal that curves south-east to the Cargo
 * Port coastline. The World class consumes this module (POI flattening,
 * river carve, reservoir shelf, quarry benches, enclosing rim mountains)
 * and builds structures on top of it. Sector 04 keeps its own island
 * heightfield in world.ts; nothing here affects it.
 */

export interface KrasnovPoiDef {
  name: string;
  x: number;
  z: number;
  r: number;
  /** flattened pad height the terrain blends to inside the POI */
  h: number;
}

/** The 12 named locations, clockwise from the dam. Labels are release-safe. */
export const KRASNOV_POIS: KrasnovPoiDef[] = [
  { name: "HYDRO DAM", x: -90, z: -420, r: 48, h: 30 },
  { name: "GARRISON BASE", x: -360, z: -330, r: 45, h: 7 },
  { name: "QUARRY", x: 350, z: -360, r: 48, h: 10 },
  { name: "AIRFIELD", x: -390, z: -40, r: 55, h: 4.5 },
  { name: "MEGA DEPOT", x: 370, z: 40, r: 50, h: 4 },
  { name: "CENTRAL PLAZA", x: -10, z: 30, r: 34, h: 3.2 },
  { name: "BROADCAST HILL", x: -230, z: -210, r: 30, h: 17 },
  { name: "STADIUM", x: 210, z: -150, r: 42, h: 4.5 },
  { name: "STORAGE YARD", x: -170, z: 320, r: 44, h: 3.5 },
  { name: "GRAND STATION", x: 230, z: 300, r: 40, h: 3.4 },
  { name: "CARGO PORT", x: 285, z: 425, r: 52, h: 1.2 },
  { name: "RIVERFRONT VILLAS", x: -70, z: 150, r: 34, h: 3.6 },
];

/** Road polylines (centreline nodes); flattened to segments for distance tests and the minimap. */
export const KRASNOV_ROAD_LINES: [number, number][][] = [
  // ring highway linking every POI
  [
    [-320, -300], [-330, -40], [-300, 240], [-60, 420], [250, 430], [410, 300],
    [430, -40], [330, -330], [60, -375], [-140, -360],
  ],
  // east-west cross-city avenue (plaza bridge over the river)
  [[-330, 30], [-10, 30], [370, 40]],
  // north-south cross-city avenue along the west bank
  [[-140, -360], [-80, -200], [-10, 30], [-45, 120], [-40, 200], [-70, 418]],
  // dam approach up the west abutment (the crest ramp finishes the climb)
  [[-140, -360], [-170, -400], [-168, -418]],
  // port approach (bridge over the river mouth)
  [[250, 430], [252, 470], [302, 466]],
  // station spur off the ring's east leg
  [[410, 300], [300, 305], [232, 300]],
  // airfield spur off the ring's west leg
  [[-330, -40], [-388, -40]],
  // quarry spur off the ring's north-east leg
  [[330, -330], [348, -356]],
  // stadium spur north from the east-west avenue (ends at the south apron,
  // clear of the tunnel mouth — the ribbon must not run through the bowl)
  [[250, 38], [225, -60], [210, -112]],
  // riverfront villas spur off the north-south avenue
  [[-47, 150], [-70, 150]],
  // broadcast hill access track
  [[-80, -205], [-160, -208], [-226, -210]],
  // garrison spur
  [[-320, -300], [-354, -326]],
  // storage yard spur
  [[-58, 320], [-164, 322]],
];

export const KRASNOV_ROAD_SEGS: [number, number, number, number][] = (() => {
  const segs: [number, number, number, number][] = [];
  for (const line of KRASNOV_ROAD_LINES) {
    for (let i = 0; i < line.length - 1; i++) {
      segs.push([line[i][0], line[i][1], line[i + 1][0], line[i + 1][1]]);
    }
  }
  // close the ring highway loop
  const ring = KRASNOV_ROAD_LINES[0];
  segs.push([ring[ring.length - 1][0], ring[ring.length - 1][1], ring[0][0], ring[0][1]]);
  return segs;
})();

export interface BridgeDef {
  x: number;
  z: number;
  /** deck axis: "x" decks run east-west, "z" decks run north-south */
  along: "x" | "z";
  span: number;
  width: number;
}

/** The 4 vehicle bridges where roads cross the river (all axis-aligned decks). */
export const KRASNOV_VEHICLE_BRIDGES: BridgeDef[] = [
  { x: -82, z: -368, along: "x", span: 58, width: 13 }, // ring highway, north
  { x: 42, z: 32, along: "x", span: 60, width: 14 }, // east-west avenue at Central Plaza
  { x: 225, z: 427, along: "x", span: 60, width: 13 }, // ring highway, south
  { x: 252, z: 455, along: "z", span: 56, width: 12 }, // Cargo Port approach
];

/** The 2 pedestrian overpasses (solid decks, clearance underneath). */
export const KRASNOV_PED_BRIDGES: BridgeDef[] = [
  { x: 300, z: 302, along: "z", span: 26, width: 4.5 }, // over the station spur road
  { x: 330, z: 37, along: "z", span: 26, width: 4.5 }, // over the east-west avenue at Mega Depot
];

/** Continuous rail loop through Grand Station, Cargo Port, Quarry, Garrison Base and Mega Depot. */
export const KRASNOV_RAIL_CTRL: [number, number][] = [
  [230, 300], [335, 315], [420, 420], [445, 300], [445, 60], [430, -160],
  [360, -310], [200, -395], [-60, -400], [-300, -385], [-420, -260],
  [-445, -40], [-430, 180], [-320, 360], [-120, 435], [60, 430], [150, 330],
];
export const KRASNOV_STATION_CTRL = 0;

/** River Canal centreline control points: dam plunge pool → port mouth. */
const RIVER_CTRL: [number, number][] = [
  [-90, -398], [-72, -320], [-25, -215], [42, -85], [33, 55],
  [72, 185], [148, 318], [228, 428], [285, 520],
];

/** Dense river samples (~every 4 m) with a bed height that sinks toward the sea. */
export const RIVER_SAMPLES: { x: number; z: number; bedY: number }[] = (() => {
  const pts: { x: number; z: number }[] = [];
  const n = RIVER_CTRL.length;
  const SUB = 26;
  const catmull = (p0: number, p1: number, p2: number, p3: number, t: number) => {
    const t2 = t * t, t3 = t2 * t;
    return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
  };
  for (let i = 0; i < n - 1; i++) {
    const p0 = RIVER_CTRL[Math.max(0, i - 1)], p1 = RIVER_CTRL[i];
    const p2 = RIVER_CTRL[i + 1], p3 = RIVER_CTRL[Math.min(n - 1, i + 2)];
    for (let k = 0; k < SUB; k++) {
      pts.push({ x: catmull(p0[0], p1[0], p2[0], p3[0], k / SUB), z: catmull(p0[1], p1[1], p2[1], p3[1], k / SUB) });
    }
  }
  pts.push({ x: RIVER_CTRL[n - 1][0], z: RIVER_CTRL[n - 1][1] });
  // cumulative length → bed profile: plunge pool shelf, gentle fall, mouth sink
  const out: { x: number; z: number; bedY: number }[] = [];
  let total = 0;
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
    cum.push(total);
  }
  for (let i = 0; i < pts.length; i++) {
    const t = clamp(cum[i] / total, 0, 1);
    const bedY = lerp(-2.8, -3.9, smoothstep(0.55, 1, t)) + (t < 0.06 ? (0.06 - t) * 4 : 0);
    out.push({ x: pts[i].x, z: pts[i].z, bedY });
  }
  return out;
})();

/** Coarse nearest-river lookup grid (10 m cells) so height queries stay cheap at 1200². */
const RIVER_CELL = 10;
const RIVER_HALF = 600;
const RIVER_GRID_N = (RIVER_HALF * 2) / RIVER_CELL;
const riverDist2 = new Float32Array(RIVER_GRID_N * RIVER_GRID_N);
const riverBed = new Float32Array(RIVER_GRID_N * RIVER_GRID_N);
let riverGridReady = false;

function buildRiverGrid(): void {
  if (riverGridReady) return;
  riverGridReady = true;
  for (let j = 0; j < RIVER_GRID_N; j++) {
    for (let i = 0; i < RIVER_GRID_N; i++) {
      const x = -RIVER_HALF + (i + 0.5) * RIVER_CELL;
      const z = -RIVER_HALF + (j + 0.5) * RIVER_CELL;
      let best = Infinity;
      let bed = -3;
      for (const s of RIVER_SAMPLES) {
        const d2 = (s.x - x) * (s.x - x) + (s.z - z) * (s.z - z);
        if (d2 < best) {
          best = d2;
          bed = s.bedY;
        }
      }
      const k = j * RIVER_GRID_N + i;
      riverDist2[k] = best;
      riverBed[k] = bed;
    }
  }
}

/** Bilinear river lookup: [distanceToCentreline, bedHeight]. */
export function riverInfo(x: number, z: number): [number, number] {
  buildRiverGrid();
  const gx = clamp((x + RIVER_HALF) / RIVER_CELL - 0.5, 0, RIVER_GRID_N - 1.001);
  const gz = clamp((z + RIVER_HALF) / RIVER_CELL - 0.5, 0, RIVER_GRID_N - 1.001);
  const i = gx | 0, j = gz | 0;
  const u = gx - i, v = gz - j;
  const row = j * RIVER_GRID_N + i;
  const sample = (arr: Float32Array) =>
    lerp(
      lerp(arr[row], arr[row + 1], u),
      lerp(arr[row + RIVER_GRID_N], arr[row + RIVER_GRID_N + 1], u),
      v,
    );
  return [Math.sqrt(Math.max(0, sample(riverDist2))), sample(riverBed)];
}

const gauss = (x: number, z: number, cx: number, cz: number, sigma: number, amp: number) => {
  const dx = x - cx, dz = z - cz;
  const d2 = dx * dx + dz * dz;
  return d2 > sigma * sigma * 4 ? 0 : amp * Math.exp(-d2 / (2 * sigma * sigma));
};

/**
 * Krasnov raw terrain (before the World's rail-corridor grading and shore
 * clamp): rolling valley floor, the northern Dam & Ridge (+24…34 m) with a
 * reservoir shelf behind the dam wall, Broadcast Hill, stepped quarry
 * benches, the carved River Canal, POI pads, and the enclosing rim
 * mountains (lowered toward the south-east port coastline).
 */
export function krasnovRawHeight(x: number, z: number, pois: readonly KrasnovPoiDef[]): number {
  let h =
    (fbm(x * 0.006 + 3.7, z * 0.006 + 9.1, 4) - 0.5) * 10 +
    (fbm(x * 0.03 + 21.4, z * 0.03 + 4.2, 2) - 0.5) * 1.8 +
    2.4;
  // northern mountain wall behind the dam ridge (valley notch at the river head)
  const notch = 1 - 0.72 * Math.exp(-((x + 90) * (x + 90)) / (2 * 150 * 150));
  const ridgeN =
    Math.pow(clamp(1 - Math.abs(2 * fbm(x * 0.008 + 8.8, z * 0.008 + 2.2, 4) - 1), 0, 1), 1.4);
  h += smoothstep(350, 550, -z) * (17 + ridgeN * 19) * notch;
  // dam abutment shoulders (the wall keys into these)
  h += gauss(x, z, -215, -425, 75, 21) + gauss(x, z, 35, -425, 75, 21);
  // broadcast hill
  h += gauss(x, z, -230, -210, 85, 15);
  // south-east coast dip toward the Cargo Port shoreline
  if (x > 120 && z > 180) h -= smoothstep(300, 520, (x + z) / 2) * 5;
  // enclosing rim mountains, lowered toward the south-east coastline,
  // cresting before the border then falling away to the sea
  {
    const r = Math.hypot(x, z);
    if (r > 455) {
      const seam = x > 0 && z > 0 ? 1 - 0.85 * smoothstep(320, 480, (x + z) / 2) : 1;
      const crest = Math.pow(clamp(fbm(x * 0.009 + 40.2, z * 0.009 + 17.7, 4), 0, 1), 1.3);
      h += smoothstep(455, 560, r) * (20 + crest * 30) * seam * (1 - smoothstep(548, 596, r));
    }
    if (r > 548) h = lerp(h, -4.5, smoothstep(558, 600, r));
  }
  // POI pads
  for (const p of pois) {
    const w = 1 - smoothstep(p.r * 0.92, p.r + 11, Math.hypot(x - p.x, z - p.z));
    if (w > 0) h = lerp(h, p.h, w);
  }
  // quarry benches: stepped shelves climbing out of the pit pad
  {
    const q = pois.find((p) => p.name === "QUARRY");
    if (q) {
      const d = Math.hypot(x - q.x, z - q.z);
      if (d > q.r * 0.8 && d < q.r + 42) {
        const band = Math.min(3, Math.floor((d - q.r * 0.8) / 13));
        const target = q.h + 1.2 + band * 2.6;
        const w = smoothstep(q.r + 38, q.r + 16, d) * (1 - smoothstep(q.r * 0.8, q.r * 0.95, d));
        h = lerp(h, Math.max(h, target), w * 0.85);
      }
    }
  }
  // reservoir shelf behind the dam wall (lake bed; the water surface sits above it).
  // Applied after the POI pads so the lake cuts through the dam pad north of the wall.
  {
    const wx = smoothstep(-275, -235, x) * (1 - smoothstep(55, 95, x));
    const wz = 1 - smoothstep(-448, -428, z);
    const w = wx * wz;
    if (w > 0) h = lerp(h, 23.4, w);
  }
  // airfield runway shelf (long flat strip far beyond the POI pad)
  {
    const wx = smoothstep(-414, -402, x) * (1 - smoothstep(-378, -366, x));
    const wz = smoothstep(-218, -200, z) * (1 - smoothstep(112, 130, z));
    const w = wx * wz;
    if (w > 0) h = lerp(h, 4.5, w);
  }
  // hydro powerhouse terrace east of the plunge pool
  {
    const wx = smoothstep(-14, 2, x) * (1 - smoothstep(62, 78, x));
    const wz = smoothstep(-418, -408, z) * (1 - smoothstep(-378, -366, z));
    const w = wx * wz;
    if (w > 0) h = lerp(h, 5.5, w);
  }
  // cargo port coastal plain (the river mouth cuts through it below)
  {
    const wx = smoothstep(190, 215, x) * (1 - smoothstep(365, 395, x));
    const wz = smoothstep(360, 385, z) * (1 - smoothstep(505, 535, z));
    const w = wx * wz;
    if (w > 0) h = lerp(h, 1.4, w);
  }
  // river canal carve (wins over POI pads so the channel always cuts through)
  {
    const [d, bedY] = riverInfo(x, z);
    if (d < 30) {
      const floorY = bedY + smoothstep(4.5, 12, d) * 7.5;
      const w = 1 - smoothstep(13, 24, d);
      h = lerp(h, Math.min(h, floorY), w);
    }
  }
  return h;
}

/* ------------------------------------------------------------------ spawns */

export interface KrasnovSpot {
  kind: "suv" | "atv";
  x: number;
  z: number;
  yaw: number;
}

/** Extra SUV/ATV parking across the valley (the platform spawns one vehicle per spot). */
export const KRASNOV_VEHICLE_SPOTS: KrasnovSpot[] = [
  { kind: "suv", x: -4, z: 22, yaw: 1.57 }, // Central Plaza east edge
  { kind: "suv", x: 362, z: 30, yaw: 1.57 }, // Mega Depot yard
  { kind: "suv", x: 272, z: 436, yaw: 0 }, // Cargo Port apron
  { kind: "suv", x: 220, z: 292, yaw: 1.57 }, // Grand Station forecourt
  { kind: "suv", x: -150, z: -428, yaw: 1.57 }, // Hydro Dam crest (west end)
  { kind: "suv", x: -352, z: -320, yaw: 0.8 }, // Garrison motor pool
  { kind: "suv", x: 338, z: -348, yaw: 0.5 }, // Quarry pit rim
  { kind: "suv", x: 172, z: -150, yaw: 0 }, // Stadium west gate apron (outside the shell)
  { kind: "suv", x: -64, z: 158, yaw: 1.57 }, // Riverfront Villas lane
  { kind: "suv", x: -158, z: 314, yaw: 1.57 }, // Storage Yard gate
  { kind: "atv", x: -18, z: 42, yaw: 0 }, // Central Plaza south lawn
  { kind: "atv", x: 376, z: 18, yaw: -1.57 }, // Mega Depot east dock
  { kind: "atv", x: 258, z: 442, yaw: -0.6 }, // Cargo Port, east of the port bridge
  { kind: "atv", x: 244, z: 310, yaw: 0.4 }, // Grand Station yard
  { kind: "atv", x: -368, z: -342, yaw: -0.7 }, // Garrison barracks row
  { kind: "atv", x: -382, z: -18, yaw: 0 }, // Airfield apron
  { kind: "atv", x: 246, z: 424, yaw: 1.57 }, // south bridge east bank
  { kind: "atv", x: -196, z: -206, yaw: 1.57 }, // Broadcast Hill access track
];

export interface KrasnovBuyStation {
  name: string;
  x: number;
  z: number;
}

export const KRASNOV_BUY_STATIONS: KrasnovBuyStation[] = [
  { name: "CENTRAL PLAZA", x: -16, z: 20 },
  { name: "GRAND STATION", x: 222, z: 290 },
  { name: "CARGO PORT", x: 276, z: 434 },
  { name: "MEGA DEPOT", x: 360, z: 30 },
  { name: "GARRISON BASE", x: -352, z: -322 },
  { name: "AIRFIELD", x: -382, z: -30 },
  { name: "HYDRO DAM", x: -172, z: -410 },
  { name: "QUARRY", x: 338, z: -352 },
  { name: "STADIUM", x: 196, z: -138 },
  { name: "STORAGE YARD", x: -158, z: 306 },
  { name: "RIVERFRONT VILLAS", x: -58, z: 168 },
  { name: "BROADCAST HILL", x: -218, z: -198 },
  { name: "EAST BANK", x: 44, z: -392 },
  { name: "WEST RING", x: -318, z: -48 },
];

/** Redeploy balloon pads (6, distributed around the outer POIs for instant sky rotations). */
export const KRASNOV_BALLOON_SPOTS: { x: number; z: number; yaw: number }[] = [
  { x: -152, z: -404, yaw: 0.5 }, // Hydro Dam west abutment overlook
  { x: -18, z: 56.5, yaw: 0 }, // Central Plaza south lawn (between shops and towers, clear of door portals)
  { x: 272, z: 452, yaw: -0.8 }, // Cargo Port, east of the port bridge
  { x: 398, z: -332, yaw: 1.2 }, // Quarry east rim
  { x: -150, z: 352, yaw: 0.3 }, // Storage Yard south field
  { x: 246, z: -116, yaw: -0.7 }, // Stadium east meadow
];
