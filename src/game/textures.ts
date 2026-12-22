import * as THREE from "three";

type Draw = (g: CanvasRenderingContext2D, s: number) => void;

/** All textures are painted procedurally so the game ships as a single file. */
function make(size: number, draw: Draw, repeat = true) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  draw(canvas.getContext("2d")!, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  if (repeat) tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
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
    g.fillStyle = gray(228);
    g.fillRect(0, 0, s, s);
    speckle(g, s, 2600, 196, 250, 3);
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
        g.fillStyle = gray(190 + Math.random() * 60);
        g.fillRect(x + 1, row * h + 1, w - 3, h - 3);
      }
    }
    speckle(g, s, 1400, 120, 230, 2);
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
        grd.addColorStop(0, "#9aa88a");
        grd.addColorStop(1, "#fdffe2");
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
