import type Phaser from 'phaser';
import { BAT_LEN, BAT_R, GRENADE_R, WORM_R, type ItemView, type WormView } from '@wrigglers/sim';
import { PPM } from './terrainView.ts';

type G = Phaser.GameObjects.Graphics;

export const INK = 0x2a1a2e;

export function shade(color: number, f: number): number {
  const r = Math.max(0, Math.min(255, Math.round(((color >> 16) & 255) * f)));
  const g = Math.max(0, Math.min(255, Math.round(((color >> 8) & 255) * f)));
  const b = Math.max(0, Math.min(255, Math.round((color & 255) * f)));
  return (r << 16) | (g << 8) | b;
}

function limb(g: G, x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, color: number) {
  // Outline first, then the fill, with circles to round off the joints.
  for (const [w, c] of [
    [11, INK],
    [6.5, color],
  ] as const) {
    g.lineStyle(w, c, 1);
    g.lineBetween(x1, y1, x2, y2);
    g.lineBetween(x2, y2, x3, y3);
    g.fillStyle(c, 1);
    g.fillCircle(x1, y1, w / 2);
    g.fillCircle(x2, y2, w / 2);
    g.fillCircle(x3, y3, w / 2);
  }
}

/** The grub: a plump two-ball body with a tail, big eyes and mitten hands. */
/** Arms and gloves. Open hand: big white glove with fingers. Closed: red fist. */
function drawArms(g: G, w: WormView, armColor: number, charge: [number, number]) {
  for (let a = 0; a < w.arms.length; a++) {
    const pts = w.arms[a];
    limb(g, pts.sx * PPM, pts.sy * PPM, pts.ex * PPM, pts.ey * PPM, pts.hx * PPM, pts.hy * PPM, armColor);
    const closed = pts.grip;
    const mx = pts.hx * PPM;
    const my = pts.hy * PPM;
    if (closed) {
      g.fillStyle(INK, 1);
      g.fillCircle(mx, my, 9.5);
      g.fillStyle(0xff3b4e, 1);
      g.fillCircle(mx, my, 7);
      // knuckles
      g.lineStyle(1.8, 0x8f1422, 1);
      for (const off of [-0.5, 0.1, 0.7]) {
        const ka = pts.angle + off;
        g.lineBetween(mx + Math.cos(ka) * 2.5, my + Math.sin(ka) * 2.5, mx + Math.cos(ka) * 6, my + Math.sin(ka) * 6);
      }
    } else {
      for (const off of [-1.05, -0.35, 0.35, 1.05]) {
        const fa = pts.angle + off;
        const fx = mx + Math.cos(fa) * 12;
        const fy = my + Math.sin(fa) * 12;
        g.lineStyle(8.5, INK, 1);
        g.lineBetween(mx, my, fx, fy);
        g.fillStyle(INK, 1);
        g.fillCircle(fx, fy, 4.25);
      }
      g.fillStyle(INK, 1);
      g.fillCircle(mx, my, 10);
      for (const off of [-1.05, -0.35, 0.35, 1.05]) {
        const fa = pts.angle + off;
        const fx = mx + Math.cos(fa) * 12;
        const fy = my + Math.sin(fa) * 12;
        g.lineStyle(4.5, 0xffffff, 1);
        g.lineBetween(mx, my, fx, fy);
        g.fillStyle(0xffffff, 1);
        g.fillCircle(fx, fy, 2.25);
      }
      g.fillStyle(0xffffff, 1);
      g.fillCircle(mx, my, 7.5);
      // Hold-to-grab progress ring
      const c = charge[a];
      if (c > 0 && c < 1) {
        g.lineStyle(4, 0xff3b4e, 1);
        g.beginPath();
        g.arc(mx, my, 16, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * c, false);
        g.strokePath();
      }
    }
  }
}

export function drawWorm(g: G, w: WormView, time: number, lookX: number, lookY: number, charge: [number, number] = [0, 0]) {
  const x = w.x * PPM;
  const y = w.y * PPM;
  const r = WORM_R * PPM;
  const f = w.facing;
  const tilt = w.headTilt;
  const bob = w.grounded ? Math.sin(time * 0.004 + x * 0.01) * 1.2 : 0;
  const body = w.color;
  const dark = shade(body, 0.72);
  const light = shade(body, 1.22);

  const tail1x = x - f * r * 0.85;
  const tail1y = y + r * 0.55;
  const tail2x = x - f * r * 1.45;
  const tail2y = y + r * 0.7 + Math.sin(time * 0.006 + x) * 1.5;
  const hx = x + tilt * 7 + f * 2;
  const hy = y - r * 0.75 + bob;
  const headR = r * 0.92;

  // Arms go behind the body.
  drawArms(g, w, dark, charge);

  // Outline pass
  g.fillStyle(INK, 1);
  g.fillCircle(tail2x, tail2y, r * 0.36 + 2.5);
  g.fillCircle(tail1x, tail1y, r * 0.55 + 2.5);
  g.fillEllipse(x, y + 1, r * 2.1 + 5, r * 2 + 5);
  g.fillCircle(hx, hy, headR + 2.5);
  // Fill pass
  g.fillStyle(dark, 1);
  g.fillCircle(tail2x, tail2y, r * 0.36);
  g.fillCircle(tail1x, tail1y, r * 0.55);
  g.fillStyle(body, 1);
  g.fillEllipse(x, y + 1, r * 2.1, r * 2);
  g.fillCircle(hx, hy, headR);
  // Belly and cheek light
  g.fillStyle(light, 1);
  g.fillEllipse(x + f * 2, y + 4, r * 1.2, r * 1.15);
  g.fillStyle(0xffffff, 0.25);
  g.fillCircle(hx - 4, hy - 6, headR * 0.35);

  if (w.dummy) {
    // Training dummy: painted target and stitched eyes.
    g.lineStyle(2.5, 0xd94848, 1);
    g.strokeCircle(x + f * 2, y + 4, r * 0.5);
    g.fillStyle(0xd94848, 1);
    g.fillCircle(x + f * 2, y + 4, r * 0.2);
    g.lineStyle(2.5, INK, 1);
    for (const ex of [-5, 5]) {
      g.lineBetween(hx + ex - 3, hy - 4, hx + ex + 3, hy + 2);
      g.lineBetween(hx + ex + 3, hy - 4, hx + ex - 3, hy + 2);
    }
    g.lineBetween(hx - 4, hy + 7, hx + 4, hy + 7);
    return;
  }

  // Bandana in a contrasting colour
  g.fillStyle(INK, 1);
  g.fillRect(hx - headR * 0.95, hy - headR * 0.62, headR * 1.9, 6.5);
  g.fillStyle(0xffe27a, 1);
  g.fillRect(hx - headR * 0.93, hy - headR * 0.62 + 1.5, headR * 1.86, 3.5);

  // Eyes follow the busiest hand
  const blink = (time + w.slot * 700) % 3600 < 110;
  let dx = lookX - hx;
  let dy = lookY - hy;
  const dl = Math.hypot(dx, dy) || 1;
  dx /= dl;
  dy /= dl;
  for (const ex of [-5.5, 5.5]) {
    const cx = hx + ex + f * 1.5;
    const cy = hy - 1;
    g.fillStyle(INK, 1);
    g.fillEllipse(cx, cy, 10.5, blink ? 3 : 12.5);
    if (!blink) {
      g.fillStyle(0xffffff, 1);
      g.fillEllipse(cx, cy, 8, 10);
      g.fillStyle(INK, 1);
      g.fillCircle(cx + dx * 1.8, cy + dy * 2.2, 2.4);
    }
  }
  // Mouth: grin normally, "o" when knocked about
  if (w.stunned) {
    g.fillStyle(INK, 1);
    g.fillCircle(hx + f * 1.5, hy + 8, 3);
  } else {
    g.lineStyle(2, INK, 1);
    g.beginPath();
    g.arc(hx + f * 1.5, hy + 5.5, 4.5, 0.2, Math.PI - 0.2, false);
    g.strokePath();
  }
}

export function drawItem(g: G, it: ItemView, time: number) {
  const x = it.x * PPM;
  const y = it.y * PPM;
  if (it.kind === 'grenade') {
    const r = GRENADE_R * PPM;
    const hot = it.fuse !== null && it.fuse < 1 && Math.floor(time / 80) % 2 === 0;
    g.fillStyle(INK, 1);
    g.fillCircle(x, y, r + 2.5);
    g.fillRect(x - 3.5, y - r - 5.5, 7, 6);
    g.fillStyle(hot ? 0xff5a3c : 0x4e8a3a, 1);
    g.fillCircle(x, y, r);
    g.fillStyle(0xc9c9c9, 1);
    g.fillRect(x - 2, y - r - 4, 4, 4);
    g.fillStyle(0xffffff, 0.35);
    g.fillCircle(x - r * 0.35, y - r * 0.35, r * 0.3);
    if (it.fuse !== null) {
      // Fuse ring counts down
      const frac = Math.max(0, it.fuse / 3);
      g.lineStyle(3, it.fuse < 1 ? 0xff3b3b : 0xffe27a, 1);
      g.beginPath();
      g.arc(x, y, r + 7, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac, false);
      g.strokePath();
    }
  } else {
    const a = it.rot + Math.PI / 2;
    const hl = (BAT_LEN / 2) * PPM;
    const cx = Math.cos(a);
    const cy = Math.sin(a);
    const w = BAT_R * 2 * PPM;
    g.lineStyle(w + 5, INK, 1);
    g.lineBetween(x - cx * hl, y - cy * hl, x + cx * hl, y + cy * hl);
    g.fillStyle(INK, 1);
    g.fillCircle(x - cx * hl, y - cy * hl, (w + 5) / 2);
    g.fillCircle(x + cx * hl, y + cy * hl, (w + 5) / 2 + 1.5);
    g.lineStyle(w, 0xd9a35c, 1);
    g.lineBetween(x - cx * hl, y - cy * hl, x + cx * hl, y + cy * hl);
    g.fillStyle(0xd9a35c, 1);
    g.fillCircle(x + cx * hl, y + cy * hl, w / 2 + 1.5);
    // Grip tape at the handle end
    g.lineStyle(w, 0x7a4a2a, 1);
    g.lineBetween(x - cx * hl, y - cy * hl, x - cx * (hl - 9), y - cy * (hl - 9));
    g.fillStyle(0x7a4a2a, 1);
    g.fillCircle(x - cx * hl, y - cy * hl, w / 2);
  }
}

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  color: number;
  grav: number;
  shrink: boolean;
}

export function explosionParticles(out: Particle[], x: number, y: number, radius: number) {
  const px = x * PPM;
  const py = y * PPM;
  const s = radius / 1.7;
  for (let i = 0; i < 26; i++) {
    const a = Math.random() * Math.PI * 2;
    const sp = (80 + Math.random() * 380) * s;
    out.push({ x: px, y: py, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 60, life: 0, max: 0.35 + Math.random() * 0.35, size: (10 + Math.random() * 16) * s, color: [0xfff3a0, 0xffc13b, 0xff7a2a, 0xff4a2a][i % 4], grav: -80, shrink: true });
  }
  for (let i = 0; i < 12; i++) {
    const a = Math.random() * Math.PI * 2;
    const sp = (20 + Math.random() * 90) * s;
    out.push({ x: px + Math.cos(a) * 14, y: py + Math.sin(a) * 14, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 50, life: 0, max: 0.9 + Math.random() * 0.7, size: (14 + Math.random() * 14) * s, color: [0x6b6470, 0x8d8791, 0x4a4450][i % 3], grav: -60, shrink: false });
  }
  for (let i = 0; i < 22; i++) {
    const a = -Math.PI * Math.random();
    const sp = (150 + Math.random() * 380) * s;
    out.push({ x: px, y: py, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0, max: 0.8 + Math.random() * 0.8, size: 3 + Math.random() * 4, color: [0x96603e, 0x6e4630, 0x5faa46][i % 3], grav: 900, shrink: false });
  }
}

export function splashParticles(out: Particle[], x: number, waterY: number) {
  for (let i = 0; i < 18; i++) {
    const a = -Math.PI / 2 + (Math.random() - 0.5) * 1.3;
    const sp = 150 + Math.random() * 280;
    out.push({ x: x * PPM, y: waterY * PPM, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0, max: 0.6 + Math.random() * 0.5, size: 3 + Math.random() * 5, color: [0xbfe9ff, 0x7cc8f2, 0xffffff][i % 3], grav: 900, shrink: false });
  }
}

export function drawParticles(g: G, parts: Particle[], dt: number) {
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i];
    p.life += dt;
    if (p.life >= p.max) {
      parts.splice(i, 1);
      continue;
    }
    p.vy += p.grav * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    if (p.shrink) {
      p.vx *= 1 - 3 * dt;
      p.vy *= 1 - 3 * dt;
    }
    const k = 1 - p.life / p.max;
    g.fillStyle(p.color, p.shrink ? 1 : Math.min(1, k * 1.6));
    g.fillCircle(p.x, p.y, p.shrink ? p.size * k : p.size * (p.grav > 0 ? 1 : 1.6 - k * 0.6));
  }
}
