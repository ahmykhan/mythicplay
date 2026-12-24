import * as THREE from "three";

type Draw = (g: CanvasRenderingContext2D, s: number) => void;

/** All textures are painted procedurally so the game ships as a single file. */

/** CanvasTexture singleton per painter + size + repeat: repeated calls no longer allocate (and leak) textures. */
const texCache = new Map<string, THREE.CanvasTexture[]>();

/**
 * CanvasTexture singleton per painter + size + repeat. Painters are keyed by
 * source text (factories pass a fresh closure per call); painters that close
 * over per-call values must pass an explicit `keyOverride`.
 */
function make(size: number, draw: Draw, repeat = true, keyOverride?: string) {
  const cacheKey = keyOverride ?? draw.toString();
  let hits = texCache.get(cacheKey);
  if (!hits) {
    hits = [];
    texCache.set(cacheKey, hits);
  }
  const found = hits.find((t) => t.image.width === size && t.userData.rep === repeat);
  if (found) return found;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  draw(canvas.getContext("2d")!, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  if (repeat) tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.userData.rep = repeat;
  hits.push(tex);
  return tex;
}

const gray = (v: number) => `rgb(${v | 0},${v | 0},${v | 0})`;

function speckle(g: CanvasRenderingContext2D, s: number, n: number, min: number, max: number, size: number) {
  for (let i = 0; i < n; i++) {
    g.fillStyle = gray(min + Math.random() * (max - min));
    const r = 1 + Math.random() * size;
    g.fillRect(Math.random() * s, Math.random() * s, r, r);
  }
}

export const groundTexture = () =>
  make(256, (g, s) => {
    g.fillStyle = gray(222);
    g.fillRect(0, 0, s, s);
    speckle(g, s, 4200, 168, 255, 2.4);
    g.lineWidth = 1;
    for (let i = 0; i < 800; i++) {
      const x = Math.random() * s;
      const y = Math.random() * s;
      g.strokeStyle = gray(160 + Math.random() * 95);
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + (Math.random() - 0.5) * 4, y - 3 - Math.random() * 5);
      g.stroke();
    }
  });

export const plasterTexture = () =>
  make(256, (g, s) => {
    g.fillStyle = gray(210);
    g.fillRect(0, 0, s, s);
    speckle(g, s, 2600, 176, 232, 3);
    for (let i = 0; i < 18; i++) {
      const x = Math.random() * s;
      const y = Math.random() * s;
      const r = 12 + Math.random() * 34;
      const grd = g.createRadialGradient(x, y, 0, x, y, r);
      grd.addColorStop(0, "rgba(60,50,40,0.13)");
      grd.addColorStop(1, "rgba(60,50,40,0)");
      g.fillStyle = grd;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    }
    // concrete panel seams (aligned to tile edges so the pattern repeats cleanly)
    g.fillStyle = "rgba(78,70,60,0.20)";
    for (let i = 0; i <= s; i += 128) {
      g.fillRect(i - 1, 0, 2, s);
      g.fillRect(0, i - 1, s, 2);
    }
    // vertical rain streaks bleeding down the facade from sills and parapets
    for (let i = 0; i < 30; i++) {
      const x = Math.random() * s;
      const wdt = 1 + Math.random() * 3;
      const len = 50 + Math.random() * s * 0.8;
      const grd = g.createLinearGradient(0, 0, 0, len);
      grd.addColorStop(0, `rgba(88,78,62,${0.10 + Math.random() * 0.13})`);
      grd.addColorStop(1, "rgba(88,78,62,0)");
      g.fillStyle = grd;
      g.fillRect(x, 0, wdt, len);
    }
    // dirt grime creeping up from the plinth line (tile v=0 is the face bottom)
    const grd = g.createLinearGradient(0, s, 0, s * 0.78);
    grd.addColorStop(0, "rgba(66,56,44,0.30)");
    grd.addColorStop(0.7, "rgba(66,56,44,0.10)");
    grd.addColorStop(1, "rgba(66,56,44,0)");
    g.fillStyle = grd;
    g.fillRect(0, s * 0.78, s, s * 0.22);
  });

export const brickTexture = () =>
  make(256, (g, s) => {
    g.fillStyle = gray(178);
    g.fillRect(0, 0, s, s);
    const h = 16;
    const w = 42.666;
    for (let row = 0; row < s / h; row++) {
      for (let col = -1; col < s / w + 1; col++) {
        const x = col * w + (row % 2) * (w / 2);
        const r = Math.random();
        // a few scorched/burnt bricks and spalled faces with pale mortar showing
        g.fillStyle = r < 0.05 ? gray(96 + Math.random() * 30) : r < 0.09 ? gray(150 + Math.random() * 20) : gray(168 + Math.random() * 82);
        g.fillRect(x + 1, row * h + 1, w - 3, h - 3);
      }
    }
    speckle(g, s, 1400, 120, 230, 2);
    // shell-pocked patches: clusters of pale exposed mortar where plaster/brick blew out
    for (let i = 0; i < 7; i++) {
      const x = Math.random() * s;
      const y = Math.random() * s;
      const r = 10 + Math.random() * 26;
      const grd = g.createRadialGradient(x, y, 0, x, y, r);
      grd.addColorStop(0, "rgba(214,202,182,0.5)");
      grd.addColorStop(0.75, "rgba(214,202,182,0.22)");
      grd.addColorStop(1, "rgba(214,202,182,0)");
      g.fillStyle = grd;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    }
  });

export const roofTexture = () =>
  make(256, (g, s) => {
    g.fillStyle = gray(190);
    g.fillRect(0, 0, s, s);
    const h = 32;
    const w = 32;
    for (let row = 0; row < s / h; row++) {
      for (let col = -1; col < s / w; col++) {
        const x = col * w + (row % 2) * (w / 2);
        g.fillStyle = gray(170 + Math.random() * 75);
        g.fillRect(x + 1, row * h, w - 2, h - 4);
        g.fillStyle = "rgba(0,0,0,0.35)";
        g.fillRect(x + 1, row * h + h - 7, w - 2, 4);
      }
    }
    speckle(g, s, 900, 110, 220, 2);
  });

export const woodTexture = () =>
  make(256, (g, s) => {
    g.fillStyle = "#b38a58";
    g.fillRect(0, 0, s, s);
    for (let p = 0; p < 8; p++) {
      const y = p * 32;
      g.fillStyle = `hsl(31, ${35 + Math.random() * 14}%, ${44 + Math.random() * 16}%)`;
      g.fillRect(0, y, s, 31);
      g.strokeStyle = "rgba(60,35,15,0.35)";
      g.lineWidth = 1;
      for (let i = 0; i < 6; i++) {
        const yy = y + 3 + Math.random() * 26;
        g.beginPath();
        g.moveTo(0, yy);
        g.bezierCurveTo(s * 0.33, yy + Math.random() * 6 - 3, s * 0.66, yy + Math.random() * 6 - 3, s, yy);
        g.stroke();
      }
      g.fillStyle = "rgba(30,18,8,0.7)";
      g.fillRect(0, y + 30, s, 2);
      g.fillRect(((p * 97) % 230) + 10, y, 2, 31);
    }
  });

export const metalTexture = () =>
  make(256, (g, s) => {
    for (let x = 0; x < s; x++) {
      g.fillStyle = gray(202 + Math.sin((x / s) * Math.PI * 2 * 14) * 48);
      g.fillRect(x, 0, 1, s);
    }
    speckle(g, s, 700, 100, 220, 2);
    for (let i = 0; i < 40; i++) {
      g.fillStyle = `rgba(110,62,30,${0.08 + Math.random() * 0.2})`;
      g.fillRect(Math.random() * s, Math.random() * s, 2 + Math.random() * 5, 8 + Math.random() * 40);
    }
  });

export const concreteTexture = () =>
  make(256, (g, s) => {
    g.fillStyle = gray(206);
    g.fillRect(0, 0, s, s);
    speckle(g, s, 3200, 176, 232, 2.4);
    // formwork panel joints + tie holes (aligned to tile edges so it repeats cleanly)
    g.fillStyle = "rgba(70,65,60,0.55)";
    for (let i = 0; i <= s; i += 128) {
      g.fillRect(i - 1, 0, 2, s);
      g.fillRect(0, i - 1, s, 2);
    }
    g.fillStyle = "rgba(60,55,50,0.5)";
    for (let x = 32; x < s; x += 64) for (let y = 32; y < s; y += 64) {
      g.beginPath();
      g.arc(x, y, 3, 0, Math.PI * 2);
      g.fill();
    }
    // weather stains and drip streaks
    for (let i = 0; i < 14; i++) {
      const x = Math.random() * s;
      const y = Math.random() * s;
      const r = 16 + Math.random() * 44;
      const grd = g.createRadialGradient(x, y, 0, x, y, r);
      grd.addColorStop(0, "rgba(74,64,50,0.16)");
      grd.addColorStop(1, "rgba(74,64,50,0)");
      g.fillStyle = grd;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    }
    for (let i = 0; i < 22; i++) {
      g.fillStyle = `rgba(80,70,58,${0.05 + Math.random() * 0.12})`;
      g.fillRect(Math.random() * s, Math.random() * s * 0.5, 2 + Math.random() * 3, 30 + Math.random() * 90);
    }
  });

export const asphaltTexture = () =>
  make(256, (g, s) => {
    g.fillStyle = gray(124);
    g.fillRect(0, 0, s, s);
    speckle(g, s, 6500, 82, 172, 1.8);
    // patched repair rectangles with tar seams
    for (let i = 0; i < 5; i++) {
      const x = Math.random() * s, y = Math.random() * s, w = 40 + Math.random() * 80, h = 30 + Math.random() * 60;
      g.fillStyle = gray(102 + Math.random() * 20);
      g.fillRect(x, y, w, h);
      g.strokeStyle = "rgba(40,40,44,0.65)";
      g.lineWidth = 3;
      g.strokeRect(x, y, w, h);
    }
    // hairline cracks: short random walks
    g.strokeStyle = "rgba(52,52,56,0.7)";
    g.lineWidth = 1.4;
    for (let i = 0; i < 9; i++) {
      let x = Math.random() * s, y = Math.random() * s;
      g.beginPath();
      g.moveTo(x, y);
      for (let k = 0; k < 7; k++) {
        x += (Math.random() - 0.5) * 34;
        y += (Math.random() - 0.5) * 34;
        g.lineTo(x, y);
      }
      g.stroke();
    }
  });

export const steelTexture = () =>
  make(256, (g, s) => {
    // wide vertical corrugation
    for (let x = 0; x < s; x++) {
      const v = 168 + Math.sin((x / s) * Math.PI * 2 * 8) * 42;
      g.fillStyle = gray(v);
      g.fillRect(x, 0, 1, s);
    }
    speckle(g, s, 900, 110, 215, 2);
    // horizontal panel seams with rivets
    for (const y of [0, 128, 255]) {
      g.fillStyle = "rgba(48,48,52,0.7)";
      g.fillRect(0, y, s, 2);
      g.fillStyle = "rgba(225,225,228,0.8)";
      for (let x = 8; x < s; x += 16) g.fillRect(x, y + 5, 2, 2);
    }
    // rust weeping from seams
    for (let i = 0; i < 26; i++) {
      const x = Math.random() * s;
      const y = (Math.random() < 0.5 ? 0 : 128) + Math.random() * 4;
      g.fillStyle = `rgba(138,72,34,${0.1 + Math.random() * 0.22})`;
      g.fillRect(x, y, 2 + Math.random() * 3, 14 + Math.random() * 70);
    }
  });

export const tileTexture = () =>
  make(256, (g, s) => {
    g.fillStyle = gray(120); // grout
    g.fillRect(0, 0, s, s);
    const t = 32;
    for (let row = 0; row < s / t; row++) {
      for (let col = 0; col < s / t; col++) {
        const alt = (row + col) % 2 === 0;
        g.fillStyle = gray((alt ? 208 : 196) + Math.random() * 18);
        g.fillRect(col * t + 1.5, row * t + 1.5, t - 3, t - 3);
        g.fillStyle = "rgba(255,255,255,0.13)";
        g.fillRect(col * t + 1.5, row * t + 1.5, t - 3, 5);
      }
    }
    speckle(g, s, 500, 150, 235, 1.6);
  });

export const linoleumTexture = () =>
  make(256, (g, s) => {
    g.fillStyle = gray(198);
    g.fillRect(0, 0, s, s);
    speckle(g, s, 5200, 158, 232, 1.8);
    // large floor tiles, faint seams
    g.fillStyle = "rgba(90,88,84,0.5)";
    for (let i = 0; i <= s; i += 64) {
      g.fillRect(i - 1, 0, 2, s);
      g.fillRect(0, i - 1, s, 2);
    }
    // scuff arcs
    g.strokeStyle = "rgba(70,66,60,0.35)";
    g.lineWidth = 1.6;
    for (let i = 0; i < 16; i++) {
      g.beginPath();
      g.arc(Math.random() * s, Math.random() * s, 6 + Math.random() * 22, Math.random() * 3, Math.random() * 3 + 1.2);
      g.stroke();
    }
  });

export const rockTexture = () =>
  make(256, (g, s) => {
    // sedimentary strata bands
    for (let y = 0; y < s; y++) {
      const band = Math.sin(y * 0.11) * 0.5 + Math.sin(y * 0.031 + 2) * 0.5;
      const v = 158 + band * 34 + Math.random() * 14;
      g.fillStyle = gray(v);
      g.fillRect(0, y, s, 1);
    }
    for (let i = 0; i < 12; i++) {
      g.fillStyle = `rgba(96,78,60,${0.08 + Math.random() * 0.14})`;
      g.fillRect(0, Math.random() * s, s, 3 + Math.random() * 10);
    }
    speckle(g, s, 4200, 96, 220, 2.4);
    // fracture lines
    g.strokeStyle = "rgba(52,46,40,0.55)";
    g.lineWidth = 1.4;
    for (let i = 0; i < 10; i++) {
      let x = Math.random() * s, y = Math.random() * s;
      g.beginPath();
      g.moveTo(x, y);
      for (let k = 0; k < 6; k++) {
        x += (Math.random() - 0.5) * 40;
        y += Math.random() * 26;
        g.lineTo(x, y);
      }
      g.stroke();
    }
  });

export const rustTexture = () =>
  make(256, (g, s) => {
    g.fillStyle = gray(158);
    g.fillRect(0, 0, s, s);
    speckle(g, s, 1800, 104, 196, 2.2);
    // corrosion blotches bleeding through paint
    for (let i = 0; i < 90; i++) {
      const x = Math.random() * s, y = Math.random() * s, r = 4 + Math.random() * 26;
      const grd = g.createRadialGradient(x, y, 0, x, y, r);
      const deep = Math.random() < 0.4;
      grd.addColorStop(0, deep ? "rgba(104,52,24,0.55)" : "rgba(150,84,40,0.45)");
      grd.addColorStop(0.65, "rgba(146,90,48,0.28)");
      grd.addColorStop(1, "rgba(146,90,48,0)");
      g.fillStyle = grd;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    }
    speckle(g, s, 1600, 70, 150, 1.6);
    // bright scratches where paint has flaked
    g.strokeStyle = "rgba(210,208,202,0.5)";
    g.lineWidth = 1.2;
    for (let i = 0; i < 26; i++) {
      const x = Math.random() * s, y = Math.random() * s;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + (Math.random() - 0.5) * 30, y + (Math.random() - 0.5) * 30);
      g.stroke();
    }
  });

export const grassTexture = () =>
  make(
    128,
    (g, s) => {
      g.clearRect(0, 0, s, s);
      for (let i = 0; i < 34; i++) {
        const x = 8 + Math.random() * (s - 16);
        const h = 48 + Math.random() * 74;
        const lean = (Math.random() - 0.5) * 34;
        const w = 3 + Math.random() * 4;
        const grd = g.createLinearGradient(0, s, 0, s - h);
        grd.addColorStop(0, "#7f8a6e");
        grd.addColorStop(1, "#c9cf9f");
        g.fillStyle = grd;
        g.beginPath();
        g.moveTo(x - w, s);
        g.quadraticCurveTo(x, s - h * 0.6, x + lean, s - h);
        g.quadraticCurveTo(x + w * 0.4, s - h * 0.55, x + w, s);
        g.fill();
      }
    },
    false,
  );

export const softDotTexture = () =>
  make(
    64,
    (g, s) => {
      const grd = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      grd.addColorStop(0, "rgba(255,255,255,1)");
      grd.addColorStop(0.45, "rgba(255,255,255,0.55)");
      grd.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = grd;
      g.fillRect(0, 0, s, s);
    },
    false,
  );

export const flashTexture = () =>
  make(
    128,
    (g, s) => {
      g.translate(s / 2, s / 2);
      for (let i = 0; i < 9; i++) {
        g.rotate((Math.PI * 2) / 9);
        g.fillStyle = "rgba(255,190,70,0.85)";
        const len = i % 2 ? s * 0.48 : s * 0.3;
        g.beginPath();
        g.moveTo(-7, 0);
        g.lineTo(0, -len);
        g.lineTo(7, 0);
        g.fill();
      }
      const grd = g.createRadialGradient(0, 0, 0, 0, 0, s * 0.26);
      grd.addColorStop(0, "rgba(255,255,230,1)");
      grd.addColorStop(1, "rgba(255,170,40,0)");
      g.fillStyle = grd;
      g.fillRect(-s / 2, -s / 2, s, s);
    },
    false,
  );

/** Crisp star flare for magnified-optic glints: hot core + cross/diagonal rays. */
export const glintTexture = () => {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  const cx = 64;
  const core = g.createRadialGradient(cx, cx, 0, cx, cx, 26);
  core.addColorStop(0, "rgba(255,255,255,1)");
  core.addColorStop(0.35, "rgba(255,255,255,0.75)");
  core.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = core;
  g.fillRect(0, 0, 128, 128);
  const ray = (ang: number, len: number, wdt: number, a: number) => {
    g.save();
    g.translate(cx, cx);
    g.rotate(ang);
    const rg = g.createLinearGradient(0, 0, len, 0);
    rg.addColorStop(0, `rgba(255,255,255,${a})`);
    rg.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = rg;
    g.beginPath();
    g.moveTo(0, -wdt / 2);
    g.lineTo(len, 0);
    g.lineTo(0, wdt / 2);
    g.closePath();
    g.fill();
    g.restore();
  };
  for (const a of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) ray(a, 62, 5, 0.85);
  for (const a of [Math.PI / 4, (3 * Math.PI) / 4, (-3 * Math.PI) / 4, (-Math.PI) / 4]) ray(a, 34, 3, 0.4);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
};

export const cloudTexture = () =>
  make(
    256,
    (g, s) => {
      for (let i = 0; i < 42; i++) {
        const x = s * 0.18 + Math.random() * s * 0.64;
        const y = s * 0.42 + Math.random() * s * 0.18;
        const r = 18 + Math.random() * 34;
        const grd = g.createRadialGradient(x, y, 0, x, y, r);
        grd.addColorStop(0, "rgba(255,255,255,0.45)");
        grd.addColorStop(1, "rgba(255,255,255,0)");
        g.fillStyle = grd;
        g.fillRect(x - r, y - r, r * 2, r * 2);
      }
    },
    false,
  );

export const zoneTexture = () =>
  make(256, (g, s) => {
    const grd = g.createLinearGradient(0, s, 0, 0);
    grd.addColorStop(0, "rgba(255,255,255,0.95)");
    grd.addColorStop(0.5, "rgba(255,255,255,0.45)");
    grd.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grd;
    g.fillRect(0, 0, s, s);
    g.fillStyle = "rgba(255,255,255,0.16)";
    for (let x = 0; x < s; x += 32) g.fillRect(x, 0, 3, s);
    for (let y = s; y > s * 0.4; y -= 24) g.fillRect(0, y, s, 2);
  });

/** Intact window glass: blue-grey tint, diagonal sky sheen, dusty grime along the sill/corners. */
export const glassIntactTexture = () =>
  make(
    256,
    (g, s) => {
      g.fillStyle = "rgba(168, 202, 222, 0.85)";
      g.fillRect(0, 0, s, s);
      // crisp diagonal sky-sheen reflection band
      const sheen = g.createLinearGradient(0, 0, s, s);
      sheen.addColorStop(0, "rgba(255,255,255,0)");
      sheen.addColorStop(0.38, "rgba(255,255,255,0.5)");
      sheen.addColorStop(0.52, "rgba(255,255,255,0.08)");
      sheen.addColorStop(0.72, "rgba(255,255,255,0.28)");
      sheen.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = sheen;
      g.fillRect(0, 0, s, s);
      // dusty grime creeping up from the bottom sill + corners
      const grime = g.createLinearGradient(0, s, 0, s * 0.72);
      grime.addColorStop(0, "rgba(96, 84, 62, 0.5)");
      grime.addColorStop(1, "rgba(96, 84, 62, 0)");
      g.fillStyle = grime;
      g.fillRect(0, 0, s, s);
      g.fillStyle = "rgba(96, 84, 62, 0.28)";
      g.beginPath();
      g.arc(0, s, 46, 0, Math.PI * 2);
      g.arc(s, s, 52, 0, Math.PI * 2);
      g.arc(0, 0, 38, 0, Math.PI * 2);
      g.arc(s, 0, 42, 0, Math.PI * 2);
      g.fill();
      speckle(g, s, 260, 150, 210, 1.6);
    },
    false,
  );

/**
 * Stage-1 spiderweb crack: jagged radial lightning forks + concentric stress
 * rings centered at the hit UV (deterministic per seed). Used as the pane map
 * while a cracked pane still blocks bullets at reduced strength.
 */
const glassCrackTextureRaw = (impactU = 0.5, impactV = 0.5, seed = 1337) =>
  make(
    512,
    (g, s) => {
      let sd = seed >>> 0;
      const rnd = () => {
        sd = (sd * 1664525 + 1013904223) >>> 0;
        return sd / 4294967296;
      };
      // v is UV space (1 = top); canvas y runs downward
      const cx = Math.max(0.12, Math.min(0.88, impactU)) * s;
      const cy = (1 - Math.max(0.12, Math.min(0.88, impactV))) * s;
      g.fillStyle = "rgba(185, 220, 238, 0.20)";
      g.fillRect(0, 0, s, s);
      const halo = g.createRadialGradient(cx, cy, 4, cx, cy, 70);
      halo.addColorStop(0, "rgba(255,255,255,0.85)");
      halo.addColorStop(0.3, "rgba(235,248,255,0.4)");
      halo.addColorStop(1, "rgba(210,235,245,0)");
      g.fillStyle = halo;
      g.fillRect(0, 0, s, s);
      const rayCount = 11 + Math.floor(rnd() * 5);
      const rays: { x: number; y: number }[][] = [];
      for (let i = 0; i < rayCount; i++) {
        const base = (i / rayCount) * Math.PI * 2 + (rnd() - 0.5) * 0.26;
        const pts = [{ x: cx, y: cy }];
        const maxLen = s * (0.3 + rnd() * 0.5);
        const steps = 6 + Math.floor(rnd() * 4);
        for (let k = 1; k <= steps; k++) {
          const dist = (k / steps) * maxLen;
          const a = base + (rnd() - 0.5) * 0.18;
          pts.push({ x: cx + Math.cos(a) * dist, y: cy + Math.sin(a) * dist });
        }
        rays.push(pts);
      }
      const drawWeb = (stroke: string, lw: number, ox = 0, oy = 0) => {
        g.strokeStyle = stroke;
        g.lineCap = "round";
        g.lineWidth = lw;
        for (const pts of rays) {
          g.beginPath();
          g.moveTo(pts[0].x + ox, pts[0].y + oy);
          for (const pt of pts) g.lineTo(pt.x + ox, pt.y + oy);
          g.stroke();
          if (pts.length > 4 && rnd() > 0.35) {
            const b = pts[2];
            const fa = Math.atan2(pts[3].y - b.y, pts[3].x - b.x) + (rnd() > 0.5 ? 0.55 : -0.55);
            const fl = 28 + rnd() * 54;
            g.beginPath();
            g.moveTo(b.x + ox, b.y + oy);
            g.lineTo(b.x + Math.cos(fa) * fl + ox, b.y + Math.sin(fa) * fl + oy);
            g.stroke();
          }
        }
        for (const ringIdx of [1, 2, 4]) {
          g.beginPath();
          for (let i = 0; i <= rayCount; i++) {
            const pt = rays[i % rayCount][Math.min(ringIdx, rays.length - 1)];
            if (!pt) continue;
            if (i === 0 || rnd() <= 0.14) g.moveTo(pt.x + ox, pt.y + oy);
            else g.lineTo(pt.x + ox, pt.y + oy);
          }
          g.stroke();
        }
      };
      drawWeb("rgba(25,42,52,0.5)", 1.9, 1.3, 1.3);
      drawWeb("rgba(245,252,255,0.95)", 1.3, 0, 0);
      g.fillStyle = "rgba(15,26,34,0.75)";
      g.beginPath();
      g.arc(cx, cy, 5, 0, Math.PI * 2);
      g.fill();
    },
    false,
    `crack|${impactU}|${impactV}|${seed}`,
  );

const glassCrackCache = new Map<string, THREE.CanvasTexture>();
/** Crack textures are keyed by impact point + seed; identical cracks share one texture. */
export function glassCrackTexture(impactU = 0.5, impactV = 0.5, seed = 1337): THREE.CanvasTexture {
  const key = `${impactU.toFixed(3)}|${impactV.toFixed(3)}|${seed}`;
  let tex = glassCrackCache.get(key);
  if (!tex) {
    if (glassCrackCache.size > 64) glassCrackCache.clear();
    tex = glassCrackTextureRaw(impactU, impactV, seed);
    glassCrackCache.set(key, tex);
  }
  return tex;
}

/** Stage-2 shattered rim: transparent middle, jagged triangular teeth clinging to every edge. */
export const glassTeethTexture = () =>
  make(
    256,
    (g, s) => {
      g.clearRect(0, 0, s, s);
      let sd = 987654321;
      const rnd = () => {
        sd = (sd * 1664525 + 1013904223) >>> 0;
        return sd / 4294967296;
      };
      const tooth = (x0: number, y0: number, x1: number, y1: number, tx: number, ty: number) => {
        const mx = (x0 + x1) / 2;
        const my = (y0 + y1) / 2;
        const k = 0.12 + rnd() * 0.3;
        g.beginPath();
        g.moveTo(x0, y0);
        g.lineTo(x1, y1);
        g.lineTo(mx + (tx - mx) * k + (rnd() - 0.5) * 8, my + (ty - my) * k + (rnd() - 0.5) * 8);
        g.closePath();
        const grd = g.createLinearGradient(x0, y0, tx, ty);
        grd.addColorStop(0, "rgba(214,238,250,0.95)");
        grd.addColorStop(1, "rgba(150,195,220,0.55)");
        g.fillStyle = grd;
        g.fill();
        g.strokeStyle = "rgba(245,252,255,0.8)";
        g.lineWidth = 1.4;
        g.stroke();
      };
      const teethAlong = (horiz: boolean, fixed: number, fromBottom: boolean) => {
        let p = 0;
        while (p < s) {
          const len = 14 + rnd() * 26;
          const depth = (s * (0.06 + rnd() * 0.13)) * (fromBottom ? 1 : -1);
          if (horiz) tooth(p, fixed, Math.min(s, p + len), fixed, p + len / 2, fixed + depth);
          else tooth(fixed, p, fixed, Math.min(s, p + len), fixed + depth, p + len / 2);
          p += len * (0.75 + rnd() * 0.5);
        }
      };
      teethAlong(true, 0, true);
      teethAlong(true, s, false);
      teethAlong(false, 0, true);
      teethAlong(false, s, false);
      // a few larger corner shards
      g.fillStyle = "rgba(205,232,248,0.9)";
      for (const [cx2, cy2] of [[0, 0], [s, 0], [0, s], [s, s]] as const) {
        g.beginPath();
        g.moveTo(cx2, cy2);
        g.lineTo(cx2 + (cx2 === 0 ? 44 : -44), cy2 + (rnd() - 0.5) * 20);
        g.lineTo(cx2 + (rnd() - 0.5) * 20, cy2 + (cy2 === 0 ? 44 : -44));
        g.closePath();
        g.fill();
      }
    },
    false,
  );

/** Soft billowing-lobed puff used by the gas border billboards and ground mist. */
const stencilCache = new Map<string, THREE.CanvasTexture>();

const highwaySignCache = new Map<string, THREE.CanvasTexture>();

/** Green highway direction board face (release-safe place names, no trademarks). */
export function highwaySignTexture(text: string) {
  let tex = highwaySignCache.get(text);
  if (tex) return tex;
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 144;
  const g = canvas.getContext("2d")!;
  g.fillStyle = "#16603a";
  g.fillRect(0, 0, 512, 144);
  g.strokeStyle = "rgba(240,244,240,0.92)";
  g.lineWidth = 7;
  g.strokeRect(9, 9, 494, 126);
  g.font = "900 52px Arial, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillStyle = "rgba(244,248,244,0.96)";
  g.fillText(text, 256, 76, 470);
  // road grime streaks + chipped paint speckle
  for (let i = 0; i < 240; i++) {
    g.fillStyle = `rgba(20,26,20,${0.05 + Math.random() * 0.16})`;
    g.fillRect(Math.random() * 512, Math.random() * 144, 1 + Math.random() * 3, 1 + Math.random() * 9);
  }
  g.globalCompositeOperation = "destination-out";
  for (let i = 0; i < 70; i++) {
    g.fillStyle = `rgba(0,0,0,${0.2 + Math.random() * 0.5})`;
    g.fillRect(Math.random() * 512, Math.random() * 144, 1 + Math.random() * 3, 1 + Math.random() * 2);
  }
  g.globalCompositeOperation = "source-over";
  tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  highwaySignCache.set(text, tex);
  return tex;
}


/** Weathered painted stencil (street number / shop sign) on a transparent plate. */
export function stencilTexture(text: string, fg = "rgba(28,26,24,0.88)") {
  const key = `${text}|${fg}`;
  let tex = stencilCache.get(key);
  if (tex) return tex;
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 128;
  const g = canvas.getContext("2d")!;
  g.clearRect(0, 0, 256, 128);
  g.font = "900 84px 'Arial Black', Arial, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillStyle = fg;
  g.fillText(text, 128, 68);
  // weather the paint away in speckle
  g.globalCompositeOperation = "destination-out";
  for (let i = 0; i < 260; i++) {
    g.fillStyle = `rgba(0,0,0,${0.25 + Math.random() * 0.6})`;
    g.fillRect(Math.random() * 256, Math.random() * 128, 1 + Math.random() * 3, 1 + Math.random() * 2);
  }
  g.globalCompositeOperation = "source-over";
  tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  stencilCache.set(key, tex);
  return tex;
}

/* ---------------------------------------------------------- stencil atlas */

/**
 * Every stencil plate on both maps samples ONE atlas texture; the geometry
 * UVs are remapped into the text's cell. Dozens of per-text CanvasTextures
 * (and per-sign materials) collapse to a single texture + material.
 * Atlas: 2048x2048, cells of 256x128 (8 x 16 = 128 texts).
 */
const ATLAS_W = 2048;
const ATLAS_H = 2048;
const CELL_W = 256;
const CELL_H = 128;
const ATLAS_COLS = ATLAS_W / CELL_W;
let atlasCanvas: HTMLCanvasElement | null = null;
let atlasTex: THREE.CanvasTexture | null = null;
let atlasUsed = 0;
const atlasCells = new Map<string, number>();

function drawStencilCell(g: CanvasRenderingContext2D, ox: number, oy: number, text: string, fg: string) {
  g.save();
  g.beginPath();
  g.rect(ox, oy, CELL_W, CELL_H);
  g.clip();
  g.font = "900 84px 'Arial Black', Arial, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillStyle = fg;
  g.fillText(text, ox + CELL_W / 2, oy + 68);
  g.globalCompositeOperation = "destination-out";
  for (let i = 0; i < 260; i++) {
    g.fillStyle = `rgba(0,0,0,${0.25 + Math.random() * 0.6})`;
    g.fillRect(ox + Math.random() * CELL_W, oy + Math.random() * CELL_H, 1 + Math.random() * 3, 1 + Math.random() * 2);
  }
  g.globalCompositeOperation = "source-over";
  g.restore();
}

/** UV rect [u0, v0, u1, v1] (v measured from the bottom) for one stencil text. */
export function stencilAtlasUV(text: string, fg = "rgba(28,26,24,0.88)"): [number, number, number, number] {
  const key = `${text}|${fg}`;
  let cell = atlasCells.get(key);
  if (cell === undefined) {
    if (!atlasCanvas) {
      atlasCanvas = document.createElement("canvas");
      atlasCanvas.width = ATLAS_W;
      atlasCanvas.height = ATLAS_H;
      atlasTex = new THREE.CanvasTexture(atlasCanvas);
      atlasTex.colorSpace = THREE.SRGBColorSpace;
      atlasTex.anisotropy = 4;
    }
    cell = atlasUsed++;
    atlasCells.set(key, cell);
    const ox = (cell % ATLAS_COLS) * CELL_W;
    const oy = Math.floor(cell / ATLAS_COLS) * CELL_H;
    const g = atlasCanvas.getContext("2d")!;
    if (oy < ATLAS_H) drawStencilCell(g, ox, oy, text, fg);
    if (atlasTex) atlasTex.needsUpdate = true;
  }
  const ox = (cell % ATLAS_COLS) * CELL_W;
  const oy = Math.floor(cell / ATLAS_COLS) * CELL_H;
  const u0 = ox / ATLAS_W;
  const u1 = (ox + CELL_W) / ATLAS_W;
  const v1 = 1 - oy / ATLAS_H;
  const v0 = v1 - CELL_H / ATLAS_H;
  return [u0, v0, u1, v1];
}

/* --------------------------------------------------------- highway atlas */

/** Highway boards share one 2048x1152 atlas (512x144 cells, 4 x 8 = 32 texts). */
const HW_W = 2048, HW_H = 1152, HW_CW = 512, HW_CH = 144, HW_COLS = 4;
let hwCanvas: HTMLCanvasElement | null = null;
let hwTex: THREE.CanvasTexture | null = null;
let hwUsed = 0;
const hwCells = new Map<string, number>();

function drawHighwayCell(g: CanvasRenderingContext2D, ox: number, oy: number, text: string) {
  g.save();
  g.beginPath();
  g.rect(ox, oy, HW_CW, HW_CH);
  g.clip();
  g.fillStyle = "#16603a";
  g.fillRect(ox, oy, HW_CW, HW_CH);
  g.strokeStyle = "rgba(240,244,240,0.92)";
  g.lineWidth = 7;
  g.strokeRect(ox + 9, oy + 9, HW_CW - 18, HW_CH - 18);
  g.font = "900 52px Arial, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillStyle = "rgba(244,248,244,0.96)";
  g.fillText(text, ox + 256, oy + 76, 470);
  for (let i = 0; i < 240; i++) {
    g.fillStyle = `rgba(20,26,20,${0.05 + Math.random() * 0.16})`;
    g.fillRect(ox + Math.random() * HW_CW, oy + Math.random() * HW_CH, 1 + Math.random() * 3, 1 + Math.random() * 9);
  }
  g.globalCompositeOperation = "destination-out";
  for (let i = 0; i < 70; i++) {
    g.fillStyle = `rgba(0,0,0,${0.2 + Math.random() * 0.5})`;
    g.fillRect(ox + Math.random() * HW_CW, oy + Math.random() * HW_CH, 1 + Math.random() * 3, 1 + Math.random() * 2);
  }
  g.globalCompositeOperation = "source-over";
  g.restore();
}

/** UV rect [u0, v0, u1, v1] for one highway board text. */
export function highwayAtlasUV(text: string): [number, number, number, number] {
  let cell = hwCells.get(text);
  if (cell === undefined) {
    if (!hwCanvas) {
      hwCanvas = document.createElement("canvas");
      hwCanvas.width = HW_W;
      hwCanvas.height = HW_H;
      hwTex = new THREE.CanvasTexture(hwCanvas);
      hwTex.colorSpace = THREE.SRGBColorSpace;
      hwTex.anisotropy = 4;
    }
    cell = hwUsed++;
    hwCells.set(text, cell);
    const ox = (cell % HW_COLS) * HW_CW;
    const oy = Math.floor(cell / HW_COLS) * HW_CH;
    if (oy < HW_H) drawHighwayCell(hwCanvas.getContext("2d")!, ox, oy, text);
    if (hwTex) hwTex.needsUpdate = true;
  }
  const ox = (cell % HW_COLS) * HW_CW;
  const oy = Math.floor(cell / HW_COLS) * HW_CH;
  const v1 = 1 - oy / HW_H;
  return [ox / HW_W, v1 - HW_CH / HW_H, (ox + HW_CW) / HW_W, v1];
}

export function highwayAtlasTexture(): THREE.CanvasTexture {
  highwayAtlasUV("");
  return hwTex!;
}

export function stencilAtlasTexture(): THREE.CanvasTexture {
  stencilAtlasUV(""); // ensure the atlas exists
  return atlasTex!;
}

export const puffTexture = () =>
  make(
    128,
    (g, s) => {
      g.clearRect(0, 0, s, s);
      const blob = (x: number, y: number, r: number, a: number) => {
        const grd = g.createRadialGradient(x, y, 0, x, y, r);
        grd.addColorStop(0, `rgba(255,255,255,${a})`);
        grd.addColorStop(0.55, `rgba(255,255,255,${a * 0.45})`);
        grd.addColorStop(1, "rgba(255,255,255,0)");
        g.fillStyle = grd;
        g.fillRect(x - r, y - r, r * 2, r * 2);
      };
      blob(s / 2, s / 2, s * 0.48, 0.55);
      blob(s * 0.36, s * 0.42, s * 0.3, 0.4);
      blob(s * 0.64, s * 0.46, s * 0.32, 0.42);
      blob(s * 0.5, s * 0.62, s * 0.3, 0.36);
      blob(s * 0.42, s * 0.58, s * 0.22, 0.3);
    },
    false,
  );

/* ------------------------------------------------------------ reticles */

/** Glowing sight reticles drawn on transparent quads inside the 3D optics.
 *  style: 0 Classic (per-kind artwork) · 1 Precision Cross · 2 Tactical
 *  Chevron · 3 Blue Dot. color: reticle glow (red/cyan/green pick). */
const reticleCache = new Map<string, THREE.CanvasTexture>();
export function reticleTexture(kind: string, style = 0, color = "255,64,40"): THREE.CanvasTexture {
  const key = `${kind}|${style}|${color}`;
  let tex = reticleCache.get(key);
  if (tex) return tex;
  const rgb = style === 3 ? "77,163,255" : color;
  tex = make(
    256,
    (g, s) => {
      const m = s / 2;
      const red = `rgba(${rgb},0.95)`;
      g.shadowColor = `rgba(${rgb},0.85)`;
      g.shadowBlur = 7;
      g.fillStyle = red;
      g.strokeStyle = red;
      const dot = (x: number, y: number, r: number) => {
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        g.fill();
      };
      const line = (x0: number, y0: number, x1: number, y1: number, w: number) => {
        g.lineWidth = w;
        g.beginPath();
        g.moveTo(x0, y0);
        g.lineTo(x1, y1);
        g.stroke();
      };
      if (style === 3 || (style === 0 && kind === "dot")) {
        dot(m, m, 7);
      } else if (style === 1) {
        // Precision Cross: hairline crosshair + fine centre dot
        g.shadowBlur = 3;
        line(m - 92, m, m - 14, m, 3.5);
        line(m + 14, m, m + 92, m, 3.5);
        line(m, m - 92, m, m - 14, 3.5);
        line(m, m + 14, m, m + 92, 3.5);
        dot(m, m, 4.5);
      } else if (style === 2 || kind === "chevron") {
        // Tactical Chevron: inverted chevron apex over a fine cross
        g.lineWidth = 7;
        g.beginPath();
        g.moveTo(m - 34, m - 62);
        g.lineTo(m, m - 30);
        g.lineTo(m + 34, m - 62);
        g.stroke();
        line(m - 86, m - 12, m - 20, m - 12, 5);
        line(m + 20, m - 12, m + 86, m - 12, 5);
        line(m, m + 16, m, m + 84, 5);
        dot(m, m - 12, 6);
      } else if (kind === "tpost") {
        // VKL pattern: thick outer T-posts narrowing to a glowing centre cross
        g.shadowBlur = 5;
        line(m - 110, m, m - 42, m, 13);
        line(m + 42, m, m + 110, m, 13);
        line(m, m - 110, m, m - 40, 13);
        line(m, m + 26, m, m + 108, 9);
        for (const o of [44, 66, 88]) dot(m, m + o, 4); // bottom range stadia
        dot(m, m, 7);
      } else if (kind === "cross") {
        line(m - 84, m, m - 16, m, 5);
        line(m + 16, m, m + 84, m, 5);
        line(m, m - 84, m, m - 16, 5);
        line(m, m + 16, m, m + 84, 5);
        dot(m, m, 5.5);
      } else if (kind === "holo") {
        g.lineWidth = 7;
        g.beginPath();
        g.arc(m, m, 54, 0, Math.PI * 2);
        g.stroke();
        dot(m, m, 7.5);
        line(m, m - 92, m, m - 64, 7);
        line(m, m + 64, m, m + 92, 7);
        line(m - 92, m, m - 64, m, 7);
        line(m + 64, m, m + 92, m, 7);
      } else if (kind === "chevron2x") {
        // Battle-royale-style illuminated chevron over a fine cross with mil ticks
        g.lineWidth = 7;
        g.beginPath();
        g.moveTo(m - 30, m - 66);
        g.lineTo(m, m - 36);
        g.lineTo(m + 30, m - 66);
        g.stroke();
        line(m - 86, m, m - 22, m, 5);
        line(m + 22, m, m + 86, m, 5);
        line(m, m + 22, m, m + 90, 5);
        dot(m, m, 6);
        for (const dx of [-44, -24, 24, 44]) dot(m + dx, m + 46, 3);
        dot(m, m + 46, 3);
      } else {
        // mil-dot precision reticle for the high-zoom tubes
        g.shadowBlur = 4;
        line(6, m, m - 12, m, 3);
        line(m + 12, m, s - 6, m, 3);
        line(m, 6, m, m - 12, 3);
        line(m, m + 12, m, s - 6, 3);
        for (const o of [28, 56, 84]) {
          dot(m - o, m, 2.6);
          dot(m + o, m, 2.6);
          dot(m, m - o, 2.6);
          dot(m, m + o, 2.6);
        }
        dot(m, m, 4);
      }
    },
    false,
    key,
  );
  reticleCache.set(key, tex);
  return tex;
}

/**
 * Chain-link diamond wire mesh: transparent ground, bright woven wires.
 * Used with alphaTest 0.45 + DoubleSide — crisp see-through fence panels
 * whose colliders carry `bullet: false` (solid to movement, open to fire).
 */
export const chainlinkTexture = () =>
  make(128, (g, s) => {
    g.clearRect(0, 0, s, s);
    const step = 16;
    g.lineWidth = 3;
    for (const dir of [1, -1]) {
      g.strokeStyle = "rgba(214,222,228,0.98)";
      g.beginPath();
      for (let k = -s; k <= 2 * s; k += step) {
        g.moveTo(k, 0);
        g.lineTo(k + dir * s, s);
      }
      g.stroke();
      // darker weave shadow offset by 1px sells the woven-wire read
      g.strokeStyle = "rgba(90,100,108,0.85)";
      g.lineWidth = 1;
      g.beginPath();
      for (let k = -s; k <= 2 * s; k += step) {
        g.moveTo(k + 2, 0);
        g.lineTo(k + 2 + dir * s, s);
      }
      g.stroke();
      g.lineWidth = 3;
    }
    // knot dots at crossings
    g.fillStyle = "rgba(226,233,238,1)";
    for (let y = 0; y <= s; y += step / 2) {
      for (let x = (y % step === 0 ? 0 : step / 2); x <= s; x += step) {
        g.beginPath();
        g.arc(x, y, 1.6, 0, Math.PI * 2);
        g.fill();
      }
    }
  });

/**
 * Waterfall sheet: vertical foam streaks over a translucent blue body,
 * alpha fading at the side edges (wraps vertically by scrolling offset).
 */
export const waterfallTexture = () =>
  make(256, (g, s) => {
    g.clearRect(0, 0, s, s);
    // body
    const body = g.createLinearGradient(0, 0, 0, s);
    body.addColorStop(0, "rgba(170,220,235,0.55)");
    body.addColorStop(0.7, "rgba(150,210,232,0.72)");
    body.addColorStop(1, "rgba(225,246,250,0.92)");
    g.fillStyle = body;
    g.fillRect(0, 0, s, s);
    // streaks
    for (let i = 0; i < 340; i++) {
      const x = Math.random() * s;
      const w = 1 + Math.random() * 3.2;
      const a = 0.12 + Math.random() * 0.55;
      const y0 = Math.random() * s * 0.4;
      const len = s * (0.45 + Math.random() * 0.55);
      g.fillStyle = `rgba(255,255,255,${a})`;
      g.fillRect(x, y0 - len * 0.3, w, len);
      g.fillStyle = `rgba(190,228,242,${a * 0.7})`;
      g.fillRect(x + w + 1, y0, Math.max(1, w * 0.6), len * 0.8);
    }
    // foam bursts clustered toward the bottom third
    for (let i = 0; i < 260; i++) {
      const x = Math.random() * s;
      const y = s * 0.62 + Math.random() * s * 0.38;
      const r = 1 + Math.random() * 4;
      g.fillStyle = `rgba(255,255,255,${0.25 + Math.random() * 0.6})`;
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fill();
    }
    // feather the side edges so the sheet melts into the cliff
    const edge = g.createLinearGradient(0, 0, s, 0);
    edge.addColorStop(0, "rgba(0,0,0,1)");
    edge.addColorStop(0.16, "rgba(0,0,0,0)");
    edge.addColorStop(0.84, "rgba(0,0,0,0)");
    edge.addColorStop(1, "rgba(0,0,0,1)");
    g.globalCompositeOperation = "destination-out";
    g.fillStyle = edge;
    g.fillRect(0, 0, s, s);
    g.globalCompositeOperation = "source-over";
  });

/** Plunge-pool / stream foam: speckled white water that takes a turquoise tint. */
export const foamTexture = () =>
  make(256, (g, s) => {
    g.fillStyle = "rgb(205,225,228)";
    g.fillRect(0, 0, s, s);
    speckle(g, s, 2600, 150, 255, 3);
    g.lineWidth = 2;
    for (let i = 0; i < 130; i++) {
      const x = Math.random() * s;
      const y = Math.random() * s;
      const r = 4 + Math.random() * 26;
      g.strokeStyle = `rgba(255,255,255,${0.1 + Math.random() * 0.3})`;
      g.beginPath();
      g.arc(x, y, r, Math.random() * Math.PI, Math.PI * (0.4 + Math.random()));
      g.stroke();
    }
    for (let i = 0; i < 500; i++) {
      const x = Math.random() * s;
      const y = Math.random() * s;
      g.fillStyle = `rgba(255,255,255,${0.2 + Math.random() * 0.5})`;
      g.beginPath();
      g.arc(x, y, 0.8 + Math.random() * 2.4, 0, Math.PI * 2);
      g.fill();
    }
  });
