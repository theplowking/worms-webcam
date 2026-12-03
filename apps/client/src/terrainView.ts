import type Phaser from 'phaser';
import { CELL, type Terrain } from '@wrigglers/sim';

/** Pixels per metre. */
export const PPM = 32;

function hash(x: number, y: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function vnoise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy);
  const b = hash(ix + 1, iy);
  const c = hash(ix, iy + 1);
  const d = hash(ix + 1, iy + 1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

/** Paints the terrain grid as a chunky cartoon island and keeps it in step with craters. */
export class TerrainView {
  readonly key = 'terrain';
  private tex: Phaser.Textures.CanvasTexture;
  private ctx: CanvasRenderingContext2D;

  constructor(scene: Phaser.Scene, private terrain: Terrain) {
    const w = Math.round(terrain.width * PPM);
    const h = Math.round(terrain.height * PPM);
    if (scene.textures.exists(this.key)) scene.textures.remove(this.key);
    this.tex = scene.textures.createCanvas(this.key, w, h)!;
    this.ctx = this.tex.getContext();
    this.paint(w, h);
    this.tex.refresh();
  }

  /** Blurred copy of the grid, so the painted edge is rounded instead of stair-stepped. */
  private smoothField() {
    const t = this.terrain;
    const { cols, rows } = t;
    let src = Float32Array.from(t.solid);
    for (let pass = 0; pass < 2; pass++) {
      const dst = new Float32Array(src.length);
      for (let j = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++) {
          let sum = 0;
          for (let dj = -1; dj <= 1; dj++) {
            for (let di = -1; di <= 1; di++) {
              const ii = Math.min(cols - 1, Math.max(0, i + di));
              const jj = Math.min(rows - 1, Math.max(0, j + dj));
              sum += src[jj * cols + ii];
            }
          }
          dst[j * cols + i] = sum / 9;
        }
      }
      src = dst;
    }
    return (x: number, y: number) => {
      const gx = Math.min(cols - 1.001, Math.max(0, x / CELL));
      const gy = Math.min(rows - 1.001, Math.max(0, y / CELL));
      const i = Math.floor(gx);
      const j = Math.floor(gy);
      const fx = gx - i;
      const fy = gy - j;
      const a = src[j * cols + i];
      const b = src[j * cols + i + 1];
      const c = src[(j + 1) * cols + i];
      const d = src[(j + 1) * cols + i + 1];
      return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
    };
  }

  private paint(w: number, h: number) {
    const density = this.smoothField();
    const img = this.ctx.createImageData(w, h);
    const data = img.data;
    const grass = 0.26; // metres of turf
    for (let py = 0; py < h; py++) {
      const y = (py + 0.5) / PPM;
      for (let px = 0; px < w; px++) {
        const x = (px + 0.5) / PPM;
        const d = density(x, y);
        if (d < 0.5) continue;
        const k = (py * w + px) * 4;
        let r: number, g: number, b: number;
        const above = density(x, y - grass);
        const above2 = density(x, y - grass * 1.6 - 0.1 * vnoise(px * 0.2, 3));
        if (d < 0.58) {
          // dark outline
          r = 54; g = 36; b = 40;
        } else if (above < 0.5) {
          const n = vnoise(px * 0.35, py * 0.35);
          r = 96 + n * 30; g = 190 + n * 30; b = 70 + n * 14;
        } else if (above2 < 0.5) {
          r = 62; g = 138; b = 60;
        } else {
          const n = vnoise(px * 0.06, py * 0.09) * 0.6 + vnoise(px * 0.21, py * 0.21) * 0.4;
          const band = Math.sin(py * 0.05 + vnoise(px * 0.02, py * 0.02) * 6) * 0.5 + 0.5;
          r = 150 + n * 40 - band * 14;
          g = 96 + n * 30 - band * 12;
          b = 62 + n * 18 - band * 8;
          // pebbles
          const cellX = Math.floor(px / 22);
          const cellY = Math.floor(py / 22);
          const hx = hash(cellX, cellY);
          if (hx > 0.72) {
            const cx = (cellX + 0.3 + hash(cellX + 9, cellY) * 0.4) * 22;
            const cy = (cellY + 0.3 + hash(cellX, cellY + 9) * 0.4) * 22;
            const rad = 2.5 + hash(cellX + 5, cellY + 5) * 4;
            const dd = Math.hypot(px - cx, (py - cy) * 1.3);
            if (dd < rad) {
              const lit = py < cy ? 22 : 0;
              r = 118 + lit; g = 78 + lit; b = 58 + lit;
            }
          }
        }
        data[k] = r;
        data[k + 1] = g;
        data[k + 2] = b;
        data[k + 3] = 255;
      }
    }
    this.ctx.putImageData(img, 0, 0);
  }

  /** Cut a crater with a scorched rim. */
  carve(x: number, y: number, radius: number) {
    const c = this.ctx;
    const px = x * PPM;
    const py = y * PPM;
    const r = radius * PPM;
    c.save();
    c.globalCompositeOperation = 'source-atop';
    c.fillStyle = 'rgba(45, 28, 30, 0.55)';
    c.beginPath();
    c.arc(px, py, r + 9, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = 'rgba(30, 18, 22, 0.9)';
    c.beginPath();
    c.arc(px, py, r + 3, 0, Math.PI * 2);
    c.fill();
    c.globalCompositeOperation = 'destination-out';
    c.beginPath();
    c.arc(px, py, r, 0, Math.PI * 2);
    c.fill();
    c.restore();
    this.tex.refresh();
  }
}
