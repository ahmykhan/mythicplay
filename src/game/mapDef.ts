import {
  KRASNOV_BALLOON_SPOTS,
  KRASNOV_BUY_STATIONS,
  KRASNOV_POIS,
  KRASNOV_RAIL_CTRL,
  KRASNOV_ROAD_SEGS,
  KRASNOV_STATION_CTRL,
  KRASNOV_VEHICLE_BRIDGES,
  KRASNOV_PED_BRIDGES,
  KRASNOV_VEHICLE_SPOTS,
  type BridgeDef,
  type KrasnovBuyStation,
  type KrasnovPoiDef,
  type KrasnovSpot,
} from "./maps/krasnovValley";

/**
 * Map registry. Every match runs on exactly one map, chosen by `mapId`:
 * "sector04" is the compact fast-drop island (the original world, unchanged),
 * "krasnov_valley" is the full 1200×1200 m battle-royale valley. The host's
 * lobby choice syncs to every client (lobby message + MatchSetup.mapId), so
 * a whole room always loads the identical map.
 */
export type MapId = "sector04" | "krasnov_valley";

export interface ZonePhaseDef {
  wait: number;
  shrink: number;
  r: number;
}

export interface FlightDef {
  speed: number;
  altitude: number;
  island: number;
  span: number;
}

export interface MapDef {
  id: MapId;
  /** display name shown in the lobby picker */
  name: string;
  /** world half-extent in metres (the square spans −half…+half on both axes) */
  half: number;
  /** terrain heightfield cell size in metres */
  cell: number;
  /** playable radius from map centre (zone start / plane jump island) */
  playRadius: number;
  /** spatial-hash cell size for collider broadphase queries */
  gridCell: number;
  waterY: number;
  fogColor: number;
  fogNear: number;
  fogFar: number;
  flight: FlightDef;
  zonePhases: ZonePhaseDef[];
  /** lobby bot-count default when this map is picked */
  botDefault: number;
  /** contract radio count (absent = the Sector 04 default of 8) */
  contractRadios?: number;
  vehicleSpots?: KrasnovSpot[];
  buyStations?: KrasnovBuyStation[];
  railCtrl?: [number, number][];
  railStationCtrl?: number;
  /** Krasnov-only geography payloads (undefined on Sector 04). */
  pois?: KrasnovPoiDef[];
  roadSegs?: [number, number, number, number][];
  vehicleBridges?: BridgeDef[];
  pedBridges?: BridgeDef[];
  balloonSpots?: { x: number; z: number; yaw: number }[];
}

export const SECTOR04_DEF: MapDef = {
  id: "sector04",
  name: "SECTOR 04",
  half: 300,
  cell: 2,
  playRadius: 255,
  gridCell: 24,
  waterY: -1.35,
  fogColor: 0xbbccdd,
  fogNear: 170,
  fogFar: 360,
  flight: { speed: 40, altitude: 128, island: 255, span: 335 },
  zonePhases: [
    { wait: 90, shrink: 45, r: 175 },
    { wait: 45, shrink: 40, r: 118 },
    { wait: 35, shrink: 35, r: 66 },
    { wait: 35, shrink: 40, r: 30 },
    { wait: 30, shrink: 35, r: 6 },
  ],
  botDefault: 10,
};

export const KRASNOV_DEF: MapDef = {
  id: "krasnov_valley",
  name: "KRASNOV VALLEY",
  half: 600,
  cell: 4,
  playRadius: 540,
  gridCell: 24,
  waterY: -1.35,
  fogColor: 0xb4c4d4,
  fogNear: 200,
  fogFar: 440,
  // longer plane corridor at higher altitude for the big map
  flight: { speed: 46, altitude: 185, island: 540, span: 660 },
  zonePhases: [
    { wait: 110, shrink: 50, r: 365 },
    { wait: 55, shrink: 45, r: 245 },
    { wait: 40, shrink: 40, r: 140 },
    { wait: 35, shrink: 38, r: 64 },
    { wait: 30, shrink: 35, r: 14 },
  ],
  botDefault: 36,
  contractRadios: 14,
  vehicleSpots: KRASNOV_VEHICLE_SPOTS,
  buyStations: KRASNOV_BUY_STATIONS,
  railCtrl: KRASNOV_RAIL_CTRL,
  railStationCtrl: KRASNOV_STATION_CTRL,
  pois: KRASNOV_POIS,
  roadSegs: KRASNOV_ROAD_SEGS,
  vehicleBridges: KRASNOV_VEHICLE_BRIDGES,
  pedBridges: KRASNOV_PED_BRIDGES,
  balloonSpots: KRASNOV_BALLOON_SPOTS,
};

export const MAP_DEFS: Record<MapId, MapDef> = {
  sector04: SECTOR04_DEF,
  krasnov_valley: KRASNOV_DEF,
};

export const DEFAULT_MAP: MapId = "sector04";

export function mapDef(id: MapId | undefined | null): MapDef {
  return MAP_DEFS[id ?? DEFAULT_MAP] ?? SECTOR04_DEF;
}

export function isMapId(v: unknown): v is MapId {
  return v === "sector04" || v === "krasnov_valley";
}
