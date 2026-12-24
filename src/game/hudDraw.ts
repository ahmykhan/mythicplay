import type { Flight } from "./types";
import type { Footprint, Poi } from "./world";
import { HALF } from "./world";
import type { Circle } from "./zone";

const DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

function prepare(canvas: HTMLCanvasElement) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const g = canvas.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  return { g, w, h };
}

/** PUBG-style heading strip. Only team-mates are ever marked. */
export function drawCompass(canvas: HTMLCanvasElement, heading: number, mates: number[], shots: { brg: number; a: number }[] = []) {
  const { g, w, h } = prepare(canvas);
  if (!w) return;
  // narrow screens show a smaller arc so labels never collide
  const span = Math.min(150, Math.max(90, w / 2));
  const px = w / span;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.shadowColor = "rgba(0,0,0,0.85)";
  g.shadowBlur = 3;
  for (let d = Math.ceil((heading - span / 2) / 15) * 15; d <= heading + span / 2; d += 15) {
    const x = w / 2 + (d - heading) * px;
    const n = ((d % 360) + 360) % 360;
    const cardinal = n % 45 === 0;
    g.globalAlpha = Math.max(0, 1 - Math.pow(Math.abs(d - heading) / (span / 2), 3));
    g.fillStyle = "#fff";
    g.fillRect(x - 0.75, 0, 1.5, cardinal ? 9 : 5);
    g.font = `700 ${cardinal ? (n % 90 === 0 ? 19 : 15) : 12}px Rajdhani, sans-serif`;
    g.fillText(cardinal ? DIRS[n / 45] : String(n), x, 19);
  }
  g.globalAlpha = 1;
  g.fillStyle = "#2ee6ff";
  for (const bearing of mates) {
    const d = ((bearing - heading + 540) % 360) - 180;
    g.beginPath();
    g.arc(w / 2 + Math.max(-span / 2 + 4, Math.min(span / 2 - 4, d)) * px, h - 5, 4, 0, Math.PI * 2);
    g.fill();
  }
  // red blips where nearby shots just fired
  for (const shot of shots) {
    const d = ((shot.brg - heading + 540) % 360) - 180;
    if (Math.abs(d) > span / 2) continue;
    g.globalAlpha = Math.min(1, shot.a);
    g.fillStyle = "#ff4438";
    g.beginPath();
    g.arc(w / 2 + d * px, h - 5, 3, 0, Math.PI * 2);
    g.fill();
  }
  g.globalAlpha = 1;
  g.fillStyle = "#f2a900";
  g.beginPath();
  g.moveTo(w / 2 - 6, 0);
  g.lineTo(w / 2 + 6, 0);
  g.lineTo(w / 2, 8);
  g.fill();
}

const CART_PATH =
  "M3 2h2.2l2.3 11.2A2 2 0 0 0 9.5 15h8.9a2 2 0 0 0 2-1.6L22 6H6.2L5.4 2.6A1 1 0 0 0 4.4 2H3v2zm2 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm14 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4z";

export interface MapData {
  map: HTMLCanvasElement;
  x: number;
  z: number;
  yaw: number;
  zone: Circle;
  next: Circle | null;
  airdrop: { x: number; z: number } | null;
  mates: { x: number; z: number }[];
  vehicles: { x: number; z: number }[];
  /** flight path, shown while in the plane or skydiving */
  path: Flight | null;
  /** live transport position for the flight-line icon (while it is airborne) */
  plane?: { x: number; z: number; yaw: number };
  /** live freight train locomotive position for the amber-white train icon */
  train?: { x: number; z: number; yaw: number };
  /** recent nearby gunfire, for red blips */
  shots: { x: number; z: number; a: number; dy?: number }[];
  /** live counters for the full-map corner readout */
  teamsAlive?: number;
  aliveCount?: number;
  /** UAV sweep phase 0..1 (2.5s cycle), -1 when the UAV is offline */
  uavPhase: number;
  /** hostile positions revealed by the UAV (yaw set only for Advanced UAV) */
  foes: { x: number; z: number; dy: number; yaw?: number }[];
  /** Buy Station kiosks, drawn as green supply-cart markers */
  radios?: { x: number; z: number }[];
  /** bounty search circle centre (32 m radius, pulsing) */
  contractTarget?: { x: number; z: number } | null;
  /** intel uplink terminal marker */
  contractTerminal?: { x: number; z: number } | null;
  /** next circle revealed by INTEL RECON: gold dashed instead of white */
  nextReveal?: boolean;
  /** live streak icons: 0 jet (with heading), 1 mortar danger zone, 2 loadout crate */
  streakIcons?: { kind: number; x: number; z: number; yaw: number }[];
  /** counter-radar drones aloft (mine = owned by the local player) */
  drones?: { x: number; z: number; mine: boolean }[];
  /** enemy counter-drone jamming: static over the map, no foe icons */
  jammed?: boolean;
  stations?: { x: number; z: number }[];
  /** an enemy Counter-UAV is scrambling this minimap (compass stays readable) */
  scrambled?: boolean;
  /** match time, for the scramble static */
  time?: number;
  pois: Poi[];
  /** building/container footprints drawn over the baked map so new structures read clearly */
  footprints?: readonly Footprint[];
  /** unopened supply crates, drawn as subtle blue/gold dots */
  crates?: readonly { x: number; z: number; gold: boolean; open?: boolean }[];
  /** ascenders (double-chevron at the cable base) + ziplines (dotted run, end nodes) */
  zips?: readonly { kind: "ascender" | "zip"; ax: number; az: number; bx: number; bz: number }[];
  /** redeploy balloons; readyAt -1 = inflated, else the match time it re-inflates */
  balloons?: readonly { x: number; z: number; readyAt: number }[];
}

/**
 * North-up map. With `full` the whole island is shown, otherwise ~48 m around the player.
 * Opponents are deliberately never drawn.
 */
export function drawMinimap(canvas: HTMLCanvasElement, d: MapData, full: boolean) {
  const { g, w, h } = prepare(canvas);
  if (!w) return;
  const range = full ? HALF + 12 : 48;
  const cx = full ? 0 : d.x;
  const cz = full ? 0 : d.z;
  const s = w / (range * 2);
  const sx = (x: number) => w / 2 - (x - cx) * s;
  const sy = (z: number) => h / 2 - (z - cz) * s;

  g.fillStyle = "#2b5f7a";
  g.fillRect(0, 0, w, h);
  // the minimap turns with you (your facing is always up); the big map stays north-up
  const spin = () => {
    g.save();
    if (full) return;
    g.translate(w / 2, h / 2);
    g.rotate(d.yaw);
    g.translate(-w / 2, -h / 2);
  };
  spin();
  g.drawImage(d.map, sx(HALF), sy(HALF), d.map.width * s, d.map.height * s);

  g.beginPath();
  g.rect(0, 0, w, h);
  g.arc(sx(d.zone.x), sy(d.zone.z), d.zone.r * s, 0, Math.PI * 2, true);
  g.fillStyle = "rgba(140,175,35,0.30)";
  g.fill("evenodd");
  g.lineWidth = 2;
  g.strokeStyle = "#cfe84f"; // toxic gas ring; the next (safe) circle stays white
  g.beginPath();
  g.arc(sx(d.zone.x), sy(d.zone.z), d.zone.r * s, 0, Math.PI * 2);
  g.stroke();

  if (d.next) {
    if (d.nextReveal) {
      // intel-revealed future circle: glowing gold dashed ring
      g.strokeStyle = "#ffd76a";
      g.lineWidth = full ? 3 : 2;
      g.setLineDash([10, 6]);
      g.beginPath();
      g.arc(sx(d.next.x), sy(d.next.z), d.next.r * s, 0, Math.PI * 2);
      g.stroke();
      g.setLineDash([]);
    } else {
      g.strokeStyle = "#fff";
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(sx(d.next.x), sy(d.next.z), d.next.r * s, 0, Math.PI * 2);
      g.stroke();
    }
  }

  // contract radios: amber diamond markers
  if (d.radios) {
    for (const r of d.radios) {
      const x = sx(r.x);
      const y = sy(r.z);
      if (x < -8 || y < -8 || x > w + 8 || y > h + 8) continue;
      g.save();
      g.translate(x, y);
      g.rotate(Math.PI / 4);
      g.fillStyle = "#ffb020";
      g.fillRect(-4, -4, 8, 8);
      g.strokeStyle = "#3a2a05";
      g.lineWidth = 1;
      g.strokeRect(-4, -4, 8, 8);
      g.restore();
      g.fillStyle = "#fff3d6";
      g.fillRect(x - 1, y - 1, 2, 2);
    }
  }

  // bounty: pulsing yellow 32 m search circle on the marked rival
  if (d.contractTarget) {
    const cxp = sx(d.contractTarget.x);
    const cyp = sy(d.contractTarget.z);
    const t = d.time ?? 0;
    g.globalAlpha = 0.65 + 0.3 * Math.sin(t * 4);
    g.strokeStyle = "#ffd23a";
    g.lineWidth = 2;
    g.setLineDash([7, 5]);
    g.beginPath();
    g.arc(cxp, cyp, Math.max(6, 32 * s), 0, Math.PI * 2);
    g.stroke();
    g.setLineDash([]);
    g.globalAlpha = 1;
    g.fillStyle = "#ffd23a";
    g.fillRect(cxp - 1.5, cyp - 1.5, 3, 3);
  }

  // intel uplink terminal: blinking yellow flag
  if (d.contractTerminal) {
    const x = sx(d.contractTerminal.x);
    const y = sy(d.contractTerminal.z);
    const blink = Math.sin((d.time ?? 0) * 5) > -0.2;
    g.strokeStyle = "#ffd23a";
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(x, y + 7);
    g.lineTo(x, y - 8);
    g.stroke();
    if (blink) {
      g.fillStyle = "#ffd23a";
      g.beginPath();
      g.moveTo(x, y - 8);
      g.lineTo(x + 9, y - 4.5);
      g.lineTo(x, y - 1);
      g.closePath();
      g.fill();
    }
  }

  if (d.footprints) {
    g.lineWidth = full ? 1.4 : 1;
    for (const f of d.footprints) {
      const x = sx(f.x + f.w / 2);
      const y = sy(f.z + f.d / 2);
      const fw = Math.max(1, f.w * s);
      const fh = Math.max(1, f.d * s);
      if (x + fw < -4 || y + fh < -4 || x > w + 4 || y > h + 4) continue;
      g.globalAlpha = f.house ? 0.92 : 0.85;
      g.fillStyle = f.house ? "#f0e4c8" : `#${f.color.toString(16).padStart(6, "0")}`;
      g.fillRect(x, y, fw, fh);
      g.globalAlpha = 1;
      g.strokeStyle = "rgba(15,15,15,0.85)";
      g.strokeRect(x, y, fw, fh);
    }
  }

  if (d.crates) {
    g.lineWidth = 1;
    g.strokeStyle = "rgba(10,10,10,0.55)";
    for (const c of d.crates) {
      if (c.open) continue;
      const x = sx(c.x);
      const y = sy(c.z);
      if (x < -6 || y < -6 || x > w + 6 || y > h + 6) continue;
      g.globalAlpha = 0.82;
      g.fillStyle = c.gold ? "#ffc233" : "#35a7ff";
      g.beginPath();
      g.arc(x, y, full ? 2.6 : 3.2, 0, Math.PI * 2);
      g.fill();
      g.stroke();
    }
    g.globalAlpha = 1;
  }

  if (d.zips) {
    for (const z of d.zips) {
      const ax = sx(z.ax);
      const ay = sy(z.az);
      const bx = sx(z.bx);
      const by = sy(z.bz);
      if (z.kind === "zip") {
        g.strokeStyle = "rgba(240,140,40,0.9)";
        g.lineWidth = full ? 1.6 : 1.2;
        g.setLineDash([3, 3]);
        g.beginPath();
        g.moveTo(ax, ay);
        g.lineTo(bx, by);
        g.stroke();
        g.setLineDash([]);
        g.fillStyle = "#f07a24";
        for (const [nx, ny] of [[ax, ay], [bx, by]] as const) {
          g.beginPath();
          g.arc(nx, ny, full ? 2.4 : 3, 0, Math.PI * 2);
          g.fill();
        }
      } else {
        // ascender: small vertical double-chevron at the cable base
        if (ax < -8 || ay < -8 || ax > w + 8 || ay > h + 8) continue;
        g.strokeStyle = "#ffb020";
        g.lineWidth = full ? 1.8 : 1.4;
        const cs = full ? 3.4 : 4.2;
        for (const dy of [-cs * 0.7, cs * 0.7]) {
          g.beginPath();
          g.moveTo(ax - cs, ay + dy + cs * 0.55);
          g.lineTo(ax, ay + dy - cs * 0.55);
          g.lineTo(ax + cs, ay + dy + cs * 0.55);
          g.stroke();
        }
      }
    }
  }

  if (d.balloons) {
    const t = d.time ?? 0;
    for (const b of d.balloons) {
      const x = sx(b.x);
      const y = sy(b.z);
      if (x < -16 || y < -16 || x > w + 16 || y > h + 16) continue;
      const down = b.readyAt >= 0;
      g.save();
      g.translate(x, y);
      g.globalAlpha = down ? 0.45 : 1;
      g.fillStyle = down ? "#5a7d8c" : "#37c8e8";
      g.beginPath();
      g.ellipse(0, 0, full ? 6 : 7, full ? 3 : 3.4, 0, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = "#0b2e3a";
      g.lineWidth = 1;
      g.stroke();
      g.fillStyle = "#f07a24";
      g.fillRect(-(full ? 8.4 : 9.6), -1, full ? 2.4 : 3, 2);
      g.restore();
      g.globalAlpha = 1;
      if (down) {
        // recharge countdown ring around the dimmed marker
        const f = Math.max(0, Math.min(1, 1 - (b.readyAt - t) / 45));
        g.strokeStyle = "#37c8e8";
        g.lineWidth = 2;
        g.beginPath();
        g.arc(x, y, full ? 9 : 11, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * f);
        g.stroke();
      }
    }
  }

  // live streak icons: jets (heading triangles), mortar danger zone, loadout crate
  if (d.streakIcons) {
    const t = d.time ?? 0;
    for (const ic of d.streakIcons) {
      const x = sx(ic.x);
      const y = sy(ic.z);
      if (ic.kind === 1) {
        const r = Math.max(4, 16 * s);
        if (x < -r || y < -r || x > w + r || y > h + r) continue;
        const pulse = 0.55 + 0.3 * Math.sin(t * 7);
        g.fillStyle = `rgba(255,60,40,${0.10 * pulse + 0.05})`;
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        g.fill();
        g.strokeStyle = `rgba(255,70,45,${pulse})`;
        g.lineWidth = 2;
        g.stroke();
        g.fillStyle = "#ff5040";
        g.beginPath();
        g.arc(x, y, 3, 0, Math.PI * 2);
        g.fill();
      } else if (ic.kind === 2) {
        if (x < -12 || y < -12 || x > w + 12 || y > h + 12) continue;
        const blink = 0.6 + 0.4 * Math.sin(t * 5);
        g.save();
        g.translate(x, y);
        g.rotate(Math.PI / 4);
        g.fillStyle = `rgba(53,232,200,${blink})`;
        const r2 = full ? 6 : 7;
        g.fillRect(-r2 / 1.4, -r2 / 1.4, r2 * 1.4, r2 * 1.4);
        g.strokeStyle = "#0b2e28";
        g.lineWidth = 1;
        g.strokeRect(-r2 / 1.4, -r2 / 1.4, r2 * 1.4, r2 * 1.4);
        g.restore();
      } else {
        if (x < -14 || y < -14 || x > w + 14 || y > h + 14) continue;
        g.save();
        g.translate(x, y);
        g.rotate(-ic.yaw);
        g.fillStyle = "#ffb52e";
        g.beginPath();
        g.moveTo(0, -8);
        g.lineTo(5.4, 6);
        g.lineTo(0, 2.6);
        g.lineTo(-5.4, 6);
        g.closePath();
        g.fill();
        g.strokeStyle = "#3a2400";
        g.lineWidth = 1;
        g.stroke();
        g.restore();
      }
    }
  }

  // counter-radar drones aloft: twin-rotor diamond (cyan mine, orange rival)
  if (d.drones) {
    for (const dr of d.drones) {
      const x = sx(dr.x);
      const y = sy(dr.z);
      if (x < -10 || y < -10 || x > w + 10 || y > h + 10) continue;
      g.save();
      g.translate(x, y);
      g.fillStyle = dr.mine ? "#53d8ff" : "#ff8a3a";
      g.beginPath();
      g.moveTo(0, -5);
      g.lineTo(5, 0);
      g.lineTo(0, 5);
      g.lineTo(-5, 0);
      g.closePath();
      g.fill();
      g.strokeStyle = "rgba(0,0,0,0.6)";
      g.lineWidth = 1;
      g.stroke();
      g.restore();
    }
  }

  if (d.stations) {
    // supply-cart glyph on a dark green chip (both maps share this pass)
    const cart = new Path2D(CART_PATH);
    for (const st of d.stations) {
      const x = sx(st.x);
      const y = sy(st.z);
      if (x < -8 || y < -8 || x > w + 8 || y > h + 8) continue;
      g.fillStyle = "#0b2e1a";
      g.fillRect(x - 6, y - 6, 12, 12);
      g.strokeStyle = "#1d9e57";
      g.lineWidth = 1.2;
      g.strokeRect(x - 6, y - 6, 12, 12);
      g.save();
      g.translate(x - 5, y - 5);
      g.scale(10 / 24, 10 / 24);
      g.fillStyle = "#7dff6a";
      g.fill(cart);
      g.restore();
    }
  }

  if (d.path) {
    g.strokeStyle = "rgba(255,255,255,0.95)";
    g.lineWidth = 2.5;
    g.setLineDash([8, 5]);
    g.beginPath();
    g.moveTo(sx(d.path.ax), sy(d.path.az));
    g.lineTo(sx(d.path.bx), sy(d.path.bz));
    g.stroke();
    g.setLineDash([]);
  }

  // freight train: amber-white elongated icon along the (baked) dark rail line
  if (d.train) {
    const txp = sx(d.train.x);
    const typ = sy(d.train.z);
    if (txp > -24 && txp < w + 24 && typ > -24 && typ < h + 24) {
      g.save();
      g.translate(txp, typ);
      g.rotate(-d.train.yaw); // screen x/z are mirrored vs the world (as the plane icon)
      g.fillStyle = "#ffb648";
      g.strokeStyle = "rgba(255,255,255,0.95)";
      g.lineWidth = 1.4;
      g.beginPath();
      // locomotive nose up (-y local), body trailing down
      g.moveTo(0, -11);
      g.lineTo(4.2, -4);
      g.lineTo(4.2, 9);
      g.lineTo(2.4, 11.5);
      g.lineTo(-2.4, 11.5);
      g.lineTo(-4.2, 9);
      g.lineTo(-4.2, -4);
      g.closePath();
      g.fill();
      g.stroke();
      g.fillStyle = "#ffffff";
      g.fillRect(-2.4, -3, 4.8, 2);
      g.restore();
    }
  }

  if (d.plane) {
    const px = sx(d.plane.x);
    const py = sy(d.plane.z);
    if (px > -16 && px < w + 16 && py > -16 && py < h + 16) {
      g.save();
      g.translate(px, py);
      g.rotate(-d.plane.yaw); // screen x/z are mirrored vs the world; nose-up silhouette
      g.fillStyle = "#ffffff";
      g.strokeStyle = "rgba(0,0,0,0.7)";
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(0, -8);
      g.lineTo(1.8, -2);
      g.lineTo(8, 2.5);
      g.lineTo(8, 4.5);
      g.lineTo(1.8, 3.4);
      g.lineTo(1.8, 7);
      g.lineTo(-1.8, 7);
      g.lineTo(-1.8, 3.4);
      g.lineTo(-8, 4.5);
      g.lineTo(-8, 2.5);
      g.lineTo(-1.8, -2);
      g.closePath();
      g.fill();
      g.stroke();
      g.restore();
    }
  }

  g.lineWidth = 1;
  g.strokeStyle = "#111";
  g.fillStyle = "#f2b43a";
  for (const v of d.vehicles) {
    g.fillRect(sx(v.x) - 3.5, sy(v.z) - 3.5, 7, 7);
    g.strokeRect(sx(v.x) - 3.5, sy(v.z) - 3.5, 7, 7);
  }

  if (d.airdrop) {
    const x = sx(d.airdrop.x);
    const y = sy(d.airdrop.z);
    g.fillStyle = "#d8362b";
    g.fillRect(x - 6, y - 4, 12, 10);
    g.fillStyle = "#2f6fd6";
    g.fillRect(x - 7, y - 7, 14, 4);
    g.strokeStyle = "#fff";
    g.strokeRect(x - 7.5, y - 7.5, 15, 14);
  }

  for (const shot of d.shots) {
    const x = sx(shot.x), y = sy(shot.z);
    if (x < 0 || x > w || y < 0 || y > h) continue;
    g.globalAlpha = Math.min(1, shot.a);
    g.fillStyle = "#ff4438";
    g.beginPath();
    g.arc(x, y, 3, 0, Math.PI * 2);
    g.fill();
    // elevation chevron when the shooter is well above/below the player
    if (shot.dy !== undefined && Math.abs(shot.dy) > 2.8) {
      g.fillStyle = "#ffd21f";
      g.font = "700 11px sans-serif";
      g.fillText(shot.dy > 0 ? "▲" : "▼", x, y - 6);
    }
  }
  g.globalAlpha = 1;

  if (d.uavPhase >= 0) {
    // UAV: green radar sweep (full rotation every 2.5s); hostiles show as red dots,
    // with ▲/▼ chevrons when they're above or below your elevation
    const a = d.uavPhase * Math.PI * 2 - Math.PI / 2;
    const R = range * s;
    g.beginPath();
    g.moveTo(w / 2, h / 2);
    g.arc(w / 2, h / 2, R, a - 0.65, a);
    g.closePath();
    g.fillStyle = "rgba(80,255,140,0.13)";
    g.fill();
    g.strokeStyle = "rgba(80,255,140,0.5)";
    g.lineWidth = 1;
    g.beginPath();
    g.arc(w / 2, h / 2, R, 0, Math.PI * 2);
    g.stroke();
    for (const f of d.jammed ? [] : d.foes) {
      const x = sx(f.x);
      const y = sy(f.z);
      if (x < -8 || x > w + 8 || y < -8 || y > h + 8) continue;
      g.fillStyle = "#ff3b30";
      if (f.yaw !== undefined) {
        // Advanced UAV: a triangle pointing the way the hostile is facing
        g.save();
        g.translate(x, y);
        g.rotate(-f.yaw);
        g.beginPath();
        g.moveTo(0, -6.5);
        g.lineTo(4.6, 5);
        g.lineTo(0, 2.2);
        g.lineTo(-4.6, 5);
        g.closePath();
        g.fill();
        g.strokeStyle = "#fff";
        g.stroke();
        g.restore();
      } else {
        g.beginPath();
        g.arc(x, y, 3.4, 0, Math.PI * 2);
        g.fill();
        g.strokeStyle = "#fff";
        g.stroke();
      }
      if (Math.abs(f.dy) > 2.8) {
        g.fillStyle = "#ffd21f";
        g.font = `700 ${full ? 13 : 11}px sans-serif`;
        g.textAlign = "center";
        g.fillText(f.dy > 0 ? "▲" : "▼", x, y - 7);
      }
    }
  }

  g.restore();

  if (d.scrambled) {
    // Counter-UAV static: enemy returns smear into noise, friendlies stay put
    const t = d.time ?? 0;
    g.fillStyle = d.jammed ? "rgba(8,10,12,0.55)" : "rgba(10,14,10,0.35)";
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < (d.jammed ? 170 : 90); i++) {
      const px = (Math.abs(Math.sin(i * 12.9898 + t * 7.3)) * 43758.5453) % 1;
      const py = (Math.abs(Math.sin(i * 78.233 + t * 5.1)) * 12543.21) % 1;
      g.globalAlpha = 0.25 + 0.5 * Math.abs(Math.sin(i * 3.7 + t * 9));
      g.fillStyle = i % 3 ? "#9be7a0" : "#ff5a4a";
      g.fillRect(px * w, py * h, 2.2, 2.2);
    }
    g.globalAlpha = 1;
    g.fillStyle = "#ff8a5e";
    g.font = "800 11px sans-serif";
    g.textAlign = "center";
    g.fillText(d.jammed ? "RADAR JAMMED" : "COUNTER-UAV", w / 2, 14);
  }

  spin();
  g.strokeStyle = "#fff";
  g.fillStyle = "#2ee6ff"; // friendly badge cyan — distinct from red hostiles
  for (const m of d.mates) {
    g.beginPath();
    g.arc(sx(m.x), sy(m.z), 4, 0, Math.PI * 2);
    g.fill();
    g.stroke();
  }

  if (full) {
    // grid squares A-H / 1-8 for call-outs
    g.strokeStyle = "rgba(255,255,255,0.22)";
    g.lineWidth = 1;
    g.fillStyle = "rgba(255,255,255,0.8)";
    g.font = "700 12px Rajdhani, sans-serif";
    for (let i = 0; i < 8; i++) {
      const u = (i / 8) * w;
      g.beginPath();
      g.moveTo(u, 0);
      g.lineTo(u, h);
      g.moveTo(0, (i / 8) * h);
      g.lineTo(w, (i / 8) * h);
      g.stroke();
      g.textAlign = "center";
      g.fillText("ABCDEFGH"[i], u + w / 16, h - 6);
      g.textAlign = "left";
      g.fillText(String(i + 1), 5, (i / 8) * h + h / 16);
    }
    g.font = `700 ${Math.max(9, w / 42)}px Rajdhani, sans-serif`;
    g.textAlign = "center";
    g.fillStyle = "#fff";
    // DOWNTOWN and OLD FARM labels sit on almost the same latitude — stagger
    // them apart horizontally and vertically so the text can never collide.
    const labelShift: Record<string, [number, number]> = {
      DOWNTOWN: [-36, -8],
      "OLD FARM": [36, 10],
    };
    for (const p of d.pois) {
      g.beginPath();
      g.arc(sx(p.x), sy(p.z), 3.5, 0, Math.PI * 2);
      g.fillStyle = "#fff";
      g.fill();
      g.strokeStyle = "#111";
      g.lineWidth = 1.5;
      g.stroke();
      const [lx, ly] = labelShift[p.name] ?? [0, 0];
      // dark outline pass keeps the dynamically drawn name crisp over terrain
      g.lineWidth = Math.max(2, w / 220);
      g.strokeStyle = "rgba(8,10,12,0.92)";
      g.strokeText(p.name, sx(p.x) + lx, sy(p.z) - p.r * s * 0.55 + ly);
      g.fillStyle = "#fff";
      g.fillText(p.name, sx(p.x) + lx, sy(p.z) - p.r * s * 0.55 + ly);
    }
  }

  if (full && d.teamsAlive !== undefined) {
    g.font = "700 13px Rajdhani, sans-serif";
    g.textAlign = "right";
    g.fillStyle = "#fff";
    g.shadowColor = "#000";
    g.shadowBlur = 4;
    g.fillText(`TEAMS ${d.teamsAlive} · ALIVE ${d.aliveCount ?? 0}`, w - 10, 18);
    g.shadowBlur = 0;
  }

  g.restore();

  g.save();
  g.translate(Math.max(8, Math.min(w - 8, sx(d.x))), Math.max(8, Math.min(h - 8, sy(d.z))));
  g.rotate(full ? -d.yaw : 0);
  g.fillStyle = "#ffd21f";
  g.strokeStyle = "#111";
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(0, -8);
  g.lineTo(6, 6);
  g.lineTo(0, 2.5);
  g.lineTo(-6, 6);
  g.closePath();
  g.fill();
  g.stroke();
  g.restore();
}

/**
 * Cracked gas-mask visor: invisible while the filter is healthy (frac >= 0.25),
 * then hairline cracks creep in from the edges as the 12s filter runs out.
 */
export function drawGasMask(canvas: HTMLCanvasElement, frac: number) {
  const { g, w, h } = prepare(canvas);
  if (!w || frac >= 0.25 || frac <= 0) return;
  const k = clamp01((0.25 - frac) / 0.25);
  // faint fogged sheen creeping from the edges
  const grad = g.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.32, w / 2, h / 2, Math.max(w, h) * 0.72);
  grad.addColorStop(0, "rgba(205,232,245,0)");
  grad.addColorStop(1, `rgba(205,232,245,${0.1 + 0.14 * k})`);
  g.fillStyle = grad;
  g.fillRect(0, 0, w, h);
  // deterministic jagged cracks (stable frame-to-frame, intensity grows with k)
  const cracks: [number, number, number, number][] = [
    [0.06, 0.1, 0.3, 0.22], [0.94, 0.08, 0.72, 0.26], [0.08, 0.92, 0.34, 0.74],
    [0.95, 0.9, 0.7, 0.7], [0.5, 0.03, 0.46, 0.2], [0.03, 0.5, 0.2, 0.44], [0.97, 0.52, 0.8, 0.48],
  ];
  g.strokeStyle = `rgba(232,247,255,${0.3 + 0.38 * k})`;
  g.lineWidth = 1.1;
  for (let i = 0; i < cracks.length; i++) {
    if (k < i / cracks.length) break; // more cracks appear as the filter dies
    const [x0, y0, x1, y1] = cracks[i];
    let px = x0 * w, py = y0 * h;
    g.beginPath();
    g.moveTo(px, py);
    const segs = 4;
    for (let j = 1; j <= segs; j++) {
      const t = j / segs;
      const jitter = ((i * 37 + j * 61) % 13) - 6;
      px = (x0 + (x1 - x0) * t) * w + jitter * (j < segs ? 1 : 0);
      py = (y0 + (y1 - y0) * t) * h - jitter * 0.7 * (j < segs ? 1 : 0);
      g.lineTo(px, py);
    }
    g.stroke();
  }
  g.globalAlpha = 1;
}

/**
 * Inside-gas atmosphere on the HUD: olive fog creeping in from the edges with
 * slow counter-rotating vapor tendrils. Deliberately soft (no cracks/lines
 * like the damage visor) — this is the air itself, not your mask.
 */
export function drawGasHaze(canvas: HTMLCanvasElement, k: number, timeSec: number) {
  const { g, w, h } = prepare(canvas);
  if (!w || k <= 0.01) return;
  const grad = g.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.26, w / 2, h / 2, Math.max(w, h) * 0.72);
  grad.addColorStop(0, "rgba(122,138,32,0)");
  grad.addColorStop(0.68, `rgba(122,138,32,${0.1 * k})`);
  grad.addColorStop(1, `rgba(96,112,24,${0.3 * k})`);
  g.fillStyle = grad;
  g.fillRect(0, 0, w, h);
  const R = Math.min(w, h);
  g.lineCap = "round";
  for (let i = 0; i < 5; i++) {
    const radius = R * (0.3 + 0.07 * i);
    const start = timeSec * (i % 2 ? -0.11 : 0.13) + i * 1.93;
    g.strokeStyle = `rgba(166,196,64,${(0.045 + i * 0.012) * k})`;
    g.lineWidth = 9 + i * 3;
    g.beginPath();
    g.arc(w / 2, h / 2, radius, start, start + 1.1 + i * 0.16);
    g.stroke();
  }
  g.globalAlpha = 1;
}

function clamp01(v: number) {
  return Math.max(0, Math.min(1, v));
}

export interface VehicleHudState {
  kind: "atv" | "suv";
  seat: number;
  seatCount: number;
  occupied: boolean[];
  hpFrac: number;
  fuelFrac: number;
  kmh: number;
  disabled: boolean;
  burning: boolean;
}

function rrPath(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.lineTo(x + w - r, y);
  g.arcTo(x + w, y, x + w, y + r, r);
  g.lineTo(x + w, y + h - r);
  g.arcTo(x + w, y + h, x + w - r, y + h, r);
  g.lineTo(x + r, y + h);
  g.arcTo(x, y + h, x, y + h - r, r);
  g.lineTo(x, y + r);
  g.arcTo(x, y, x + r, y, r);
  g.closePath();
}

/**
 * Compact bottom-center vehicle panel while riding: kind, seat pips
 * (D = driver), hull + fuel bars, and road speed. The hull bar flashes
 * while the wreck is burning down.
 */
export function drawVehicleHud(canvas: HTMLCanvasElement, s: VehicleHudState, timeSec: number) {
  const { g, w, h } = prepare(canvas);
  if (!w) return;
  const pw = 372;
  const ph = 64;
  const x = Math.round(w / 2 - pw / 2);
  const y = Math.round(h - ph - 24);
  const flash = Math.sin(timeSec * 9) > 0;

  g.fillStyle = "rgba(8,12,8,0.62)";
  rrPath(g, x, y, pw, ph, 8);
  g.fill();
  g.strokeStyle = "rgba(255,255,255,0.16)";
  g.lineWidth = 1;
  g.stroke();

  // kind label + seat pips
  g.textAlign = "left";
  g.fillStyle = "#e8f0dc";
  g.font = "700 13px system-ui, sans-serif";
  g.fillText(s.kind.toUpperCase(), x + 12, y + 19);
  for (let i = 0; i < s.seatCount; i++) {
    const px = x + 12 + i * 23;
    const py = y + 27;
    g.fillStyle = s.occupied[i] ? "rgba(159,216,74,0.9)" : "rgba(255,255,255,0.10)";
    rrPath(g, px, py, 19, 19, 4);
    g.fill();
    if (i === s.seat) {
      g.strokeStyle = "#ffffff";
      g.lineWidth = 1.6;
      g.stroke();
    }
    g.fillStyle = s.occupied[i] ? "#101609" : "rgba(255,255,255,0.55)";
    g.font = "700 11px system-ui, sans-serif";
    g.fillText(i === 0 ? "D" : String(i), px + 6, py + 14);
  }

  // hull + fuel bars
  const bx = x + 120;
  const bw = 148;
  const bar = (by: number, frac: number, color: string) => {
    g.fillStyle = "rgba(255,255,255,0.12)";
    rrPath(g, bx, by, bw, 9, 3);
    g.fill();
    if (frac > 0.005) {
      g.fillStyle = color;
      rrPath(g, bx, by, Math.max(6, bw * Math.min(1, frac)), 9, 3);
      g.fill();
    }
  };
  g.font = "600 8px system-ui, sans-serif";
  g.fillStyle = "rgba(255,255,255,0.6)";
  g.fillText("HULL", bx, y + 12);
  g.fillText("FUEL", bx, y + 37);
  const hpColor = s.burning ? (flash ? "#ff4a2c" : "#ffb59a") : s.hpFrac > 0.65 ? "#9fd84a" : s.hpFrac > 0.35 ? "#e8c33a" : s.hpFrac > 0.12 ? "#e07b2a" : "#ff4a2c";
  bar(y + 16, s.hpFrac, hpColor);
  bar(y + 41, s.fuelFrac, s.fuelFrac <= 0.12 ? "#c26a3a" : "#e8a33a");
  if (s.disabled) {
    g.fillStyle = flash ? "#ff5a3c" : "rgba(255,140,110,0.85)";
    g.font = "800 10px system-ui, sans-serif";
    g.fillText(s.burning ? "BURNING — BAIL OUT" : "DISABLED", bx, y + 12 - 0);
  }

  // road speed
  g.textAlign = "right";
  g.fillStyle = "#ffffff";
  g.font = "800 30px system-ui, sans-serif";
  g.fillText(String(Math.round(s.kmh)), x + pw - 46, y + 40);
  g.fillStyle = "rgba(255,255,255,0.65)";
  g.font = "600 10px system-ui, sans-serif";
  g.fillText("km/h", x + pw - 12, y + 40);
  g.textAlign = "left";
}

/* ------------------------------------------------------------ thermal vision */

/** One projected heat source for the thermal overlay (engine-computed px). */
export interface ThermalTarget {
  x: number;
  y: number;
  /** nominal height in px at the target distance */
  s: number;
  kind: "person" | "vehicle" | "fire";
  /** PHANTOM signature: renders as dim cool grey instead of hot */
  dim: boolean;
  /** 0..1 heat intensity (burning wrecks / fires read brightest) */
  hot: number;
}

/**
 * Thermal-optic heat silhouettes: high-contrast glowing bodies drawn over
 * the 3D view (so they read through smoke volumes). Palette 0 = orange-hot
 * on deep indigo, 1 = white-hot. PHANTOM movers stay dim cool grey.
 */
export function drawThermal(canvas: HTMLCanvasElement, targets: ThermalTarget[], pal: number, timeSec: number) {
  const { g } = prepare(canvas);
  for (const t of targets) {
    const s = Math.max(5, t.s);
    if (t.kind === "fire") {
      const flick = 1 + Math.sin(timeSec * 13 + t.x * 0.7) * 0.18;
      const fh = s * 1.5 * flick;
      const fw = s * 0.62;
      const grad = g.createLinearGradient(t.x, t.y + fh / 2, t.x, t.y - fh / 2);
      if (t.dim) {
        grad.addColorStop(0, "rgba(120,126,138,0.55)");
        grad.addColorStop(1, "rgba(90,96,110,0.35)");
      } else if (pal === 1) {
        grad.addColorStop(0, "rgba(255,255,255,0.95)");
        grad.addColorStop(0.6, "rgba(255,230,190,0.75)");
        grad.addColorStop(1, "rgba(255,200,140,0.15)");
      } else {
        grad.addColorStop(0, "rgba(255,240,200,0.98)");
        grad.addColorStop(0.55, "rgba(255,150,40,0.85)");
        grad.addColorStop(1, "rgba(255,80,10,0.12)");
      }
      g.save();
      if (!t.dim) { g.shadowColor = pal === 1 ? "rgba(255,240,210,0.9)" : "rgba(255,130,30,0.9)"; g.shadowBlur = 16 * t.hot; }
      g.fillStyle = grad;
      g.beginPath();
      g.moveTo(t.x - fw / 2, t.y + fh / 2);
      g.quadraticCurveTo(t.x - fw / 2, t.y - fh * 0.1, t.x + fw * 0.08, t.y - fh / 2);
      g.quadraticCurveTo(t.x + fw / 2, t.y + fh * 0.16, t.x + fw / 2, t.y + fh / 2);
      g.closePath();
      g.fill();
      g.restore();
      continue;
    }
    if (t.kind === "vehicle") {
      const vw = s * 2.4, vh = s * 0.85;
      g.save();
      if (t.dim) {
        g.fillStyle = "rgba(112,118,130,0.5)";
      } else if (pal === 1) {
        g.fillStyle = "rgba(240,244,250,0.88)";
        g.shadowColor = "rgba(255,255,255,0.8)";
        g.shadowBlur = 12 * t.hot;
      } else {
        g.fillStyle = "rgba(255,170,80,0.85)";
        g.shadowColor = "rgba(255,120,25,0.85)";
        g.shadowBlur = 13 * t.hot;
      }
      rrPath(g, t.x - vw / 2, t.y - vh / 2, vw, vh, Math.min(6, vh * 0.3));
      g.fill();
      g.shadowBlur = 0;
      // cabin mass + hot engine block at the front
      g.globalAlpha = 0.75;
      rrPath(g, t.x - vw * 0.18, t.y - vh * 0.95, vw * 0.36, vh * 0.5, 3);
      g.fill();
      g.globalAlpha = t.dim ? 0.8 : 0.95;
      g.fillStyle = t.dim ? "rgba(150,156,168,0.75)" : pal === 1 ? "rgba(255,255,255,1)" : "rgba(255,225,170,1)";
      rrPath(g, t.x + vw * 0.28, t.y - vh * 0.32, vw * 0.2, vh * 0.62, 3);
      g.fill();
      g.restore();
      continue;
    }
    // person: head + torso silhouette
    const bw = s * 0.42, bh = s * 0.78, hr = s * 0.13;
    g.save();
    if (t.dim) {
      g.fillStyle = "rgba(122,128,140,0.55)";
    } else if (pal === 1) {
      g.fillStyle = "rgba(255,250,240,0.95)";
      g.shadowColor = "rgba(255,255,255,0.85)";
      g.shadowBlur = 11 * t.hot;
    } else {
      g.fillStyle = "rgba(255,196,110,0.95)";
      g.shadowColor = "rgba(255,120,20,0.9)";
      g.shadowBlur = 12 * t.hot;
    }
    g.beginPath();
    g.arc(t.x, t.y - bh / 2 - hr * 0.8, hr, 0, Math.PI * 2);
    g.fill();
    rrPath(g, t.x - bw / 2, t.y - bh / 2 + hr * 0.4, bw, bh, Math.min(5, bw * 0.35));
    g.fill();
    g.restore();
  }
}
