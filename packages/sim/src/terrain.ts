import { fbm2, makeRng } from './rng.ts';

/** Metres between terrain samples. */
export const CELL = 0.125;
/** Cells per collider chunk side. */
export const CHUNK = 32;

/**
 * Destructible terrain. A grid of solid/empty samples is the source of truth;
 * physics colliders and the picture on screen are both derived from it.
 */
export class Terrain {
  readonly cols: number;
  readonly rows: number;
  readonly chunkCols: number;
  readonly chunkRows: number;
  readonly solid: Uint8Array;
  /** Chunk indices whose colliders need rebuilding. */
  readonly dirty = new Set<number>();

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.cols = Math.round(width / CELL) + 1;
    this.rows = Math.round(height / CELL) + 1;
    this.chunkCols = Math.ceil((this.cols - 1) / CHUNK);
    this.chunkRows = Math.ceil((this.rows - 1) / CHUNK);
    this.solid = new Uint8Array(this.cols * this.rows);
  }

  sample(i: number, j: number): number {
    if (i < 0 || j < 0 || i >= this.cols || j >= this.rows) return 0;
    return this.solid[j * this.cols + i];
  }

  isSolidAt(x: number, y: number): boolean {
    return this.sample(Math.round(x / CELL), Math.round(y / CELL)) === 1;
  }

  /** Bilinear density in [0, 1]; the 0.5 contour matches the collision outline. */
  density(x: number, y: number): number {
    const gx = x / CELL;
    const gy = y / CELL;
    const i = Math.floor(gx);
    const j = Math.floor(gy);
    const fx = gx - i;
    const fy = gy - j;
    const a = this.sample(i, j);
    const b = this.sample(i + 1, j);
    const c = this.sample(i, j + 1);
    const d = this.sample(i + 1, j + 1);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  }

  /** Y of the first solid sample from the top at this x, or null if the column is empty. */
  surfaceY(x: number): number | null {
    const i = Math.max(0, Math.min(this.cols - 1, Math.round(x / CELL)));
    for (let j = 0; j < this.rows; j++) {
      if (this.solid[j * this.cols + i]) return j * CELL;
    }
    return null;
  }

  private markDirty(i: number, j: number) {
    // A sample touches up to four cells, which may sit in neighbouring chunks.
    for (let dj = -1; dj <= 0; dj++) {
      for (let di = -1; di <= 0; di++) {
        const ci = Math.floor((i + di) / CHUNK);
        const cj = Math.floor((j + dj) / CHUNK);
        if (ci < 0 || cj < 0 || ci >= this.chunkCols || cj >= this.chunkRows) continue;
        this.dirty.add(cj * this.chunkCols + ci);
      }
    }
  }

  /** Remove terrain inside a circle. Returns true if anything changed. */
  carveCircle(x: number, y: number, r: number): boolean {
    const i0 = Math.max(0, Math.floor((x - r) / CELL));
    const i1 = Math.min(this.cols - 1, Math.ceil((x + r) / CELL));
    const j0 = Math.max(0, Math.floor((y - r) / CELL));
    const j1 = Math.min(this.rows - 1, Math.ceil((y + r) / CELL));
    const r2 = r * r;
    let changed = false;
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const dx = i * CELL - x;
        const dy = j * CELL - y;
        if (dx * dx + dy * dy > r2) continue;
        const k = j * this.cols + i;
        if (this.solid[k]) {
          this.solid[k] = 0;
          this.markDirty(i, j);
          changed = true;
        }
      }
    }
    return changed;
  }

  markAllDirty() {
    for (let c = 0; c < this.chunkCols * this.chunkRows; c++) this.dirty.add(c);
  }

  /**
   * Marching squares outline for one chunk, as a flat list of line segments
   * (x1, y1, x2, y2, ...) in metres.
   */
  chunkSegments(chunk: number): number[] {
    const ci = chunk % this.chunkCols;
    const cj = Math.floor(chunk / this.chunkCols);
    const out: number[] = [];
    const iEnd = Math.min((ci + 1) * CHUNK, this.cols - 1);
    const jEnd = Math.min((cj + 1) * CHUNK, this.rows - 1);
    for (let j = cj * CHUNK; j < jEnd; j++) {
      for (let i = ci * CHUNK; i < iEnd; i++) {
        const tl = this.solid[j * this.cols + i];
        const tr = this.solid[j * this.cols + i + 1];
        const br = this.solid[(j + 1) * this.cols + i + 1];
        const bl = this.solid[(j + 1) * this.cols + i];
        const code = (tl << 3) | (tr << 2) | (br << 1) | bl;
        if (code === 0 || code === 15) continue;
        const x = i * CELL;
        const y = j * CELL;
        const h = CELL / 2;
        // Edge midpoints: T(op), R(ight), B(ottom), L(eft)
        const Tx = x + h, Ty = y;
        const Rx = x + CELL, Ry = y + h;
        const Bx = x + h, By = y + CELL;
        const Lx = x, Ly = y + h;
        switch (code) {
          case 1: case 14: out.push(Lx, Ly, Bx, By); break;
          case 2: case 13: out.push(Bx, By, Rx, Ry); break;
          case 3: case 12: out.push(Lx, Ly, Rx, Ry); break;
          case 4: case 11: out.push(Tx, Ty, Rx, Ry); break;
          case 6: case 9: out.push(Tx, Ty, Bx, By); break;
          case 7: case 8: out.push(Lx, Ly, Tx, Ty); break;
          case 5: out.push(Tx, Ty, Rx, Ry, Lx, Ly, Bx, By); break;
          case 10: out.push(Lx, Ly, Tx, Ty, Bx, By, Rx, Ry); break;
        }
      }
    }
    return out;
  }
}

/** Height of the water surface for a level of the given height. */
export const waterLevel = (height: number) => height - 2.5;

/** Fill a terrain with a random island: rolling hills, overhangs, caves and floating chunks. */
export function generateTerrain(t: Terrain, seed: number): void {
  const rng = makeRng(seed);
  const W = t.width;
  const H = t.height;
  const water = waterLevel(H);
  const margin = 5;

  // Floating islands
  const blobs: { x: number; y: number; rx: number; ry: number }[] = [];
  const blobCount = 2 + Math.floor(rng() * 2);
  for (let b = 0; b < blobCount; b++) {
    blobs.push({
      x: margin + 6 + rng() * (W - 2 * margin - 12),
      y: H * (0.18 + rng() * 0.12),
      rx: 2.5 + rng() * 3,
      ry: 0.9 + rng() * 0.8,
    });
  }

  const ox = rng() * 1000;
  for (let i = 0; i < t.cols; i++) {
    const x = i * CELL;
    // Envelope: 0 at the island edges, 1 across the middle.
    const edge = Math.min(x - margin, W - margin - x);
    const env = Math.max(0, Math.min(1, edge / 7));
    const envS = env * env * (3 - 2 * env);
    const hills = fbm2(x * 0.045 + ox, 0.5, seed, 4);
    const bumps = fbm2(x * 0.25 + ox, 9.5, seed + 7, 2);
    const top = H * 0.78 - (hills * H * 0.42 + bumps * 1.2) * envS;
    const surface = top + (1 - envS) * (water + 3 - top);
    for (let j = 0; j < t.rows; j++) {
      const y = j * CELL;
      let solid = y > surface;
      if (solid) {
        // Caves and overhangs, kept away from the very bottom so the island stays in one piece.
        const depth = y - surface;
        const cave = fbm2(x * 0.11 + ox, y * 0.16, seed + 31, 3);
        if (cave > 0.66 && depth > 0.6 && y < water - 1.5) solid = false;
      } else {
        for (const b of blobs) {
          const wob = 0.75 + 0.5 * fbm2(x * 0.5, y * 0.5, seed + 53, 2);
          const dx = (x - b.x) / (b.rx * wob);
          const dy = (y - b.y) / (b.ry * wob);
          if (dx * dx + dy * dy < 1) solid = true;
        }
      }
      t.solid[j * t.cols + i] = solid ? 1 : 0;
    }
  }
  t.markAllDirty();
}
