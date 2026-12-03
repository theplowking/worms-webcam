import Phaser from 'phaser';
import { WORM_R, idleInput, type ItemKind, type MatchEvent, type Snapshot, type Terrain, type WormInput, type WormView } from '@wrigglers/sim';
import { drawItem, drawParticles, drawWorm, explosionParticles, splashParticles, INK, type Particle } from './draw.ts';
import { MouseArms } from './mouseArms.ts';
import { MOUSE_ARMS, hud, sfx, tracker } from './shared.ts';
import { PPM, TerrainView } from './terrainView.ts';

const VIEW_HEIGHT_M = 21;
const FONT = 'Trebuchet MS, system-ui, sans-serif';

interface Ring {
  x: number;
  y: number;
  r: number;
  life: number;
}

/**
 * Everything the sandbox and the online game have in common: painting the
 * island, drawing a snapshot of the world, effects, camera and reading the
 * player's controls. Subclasses decide where snapshots come from.
 */
export abstract class GameScene extends Phaser.Scene {
  /** Id of the worm this player controls. */
  protected meId = 'me';
  protected select: ItemKind = 'grenade';
  protected worldW = 60;
  protected worldH = 34;
  protected waterY = 31.5;

  private terrainView!: TerrainView;
  private gfx!: Phaser.GameObjects.Graphics;
  private fx!: Phaser.GameObjects.Graphics;
  private water!: Phaser.GameObjects.Graphics;
  private labels = new Map<string, Phaser.GameObjects.Text>();
  private fuseTexts = new Map<number, Phaser.GameObjects.Text>();
  private particles: Particle[] = [];
  private rings: Ring[] = [];
  private keys!: Record<'left' | 'right' | 'up' | 'space' | 'one' | 'two' | 'r', Phaser.Input.Keyboard.Key>;
  private mouseArms = new MouseArms();
  private camX = 0;
  private camY = 0;
  private camReady = false;
  private camZoom = 1;

  /** Build the island picture, layers and controls. Call from create(). */
  protected buildWorld(terrain: Terrain, waterY: number, seed: number) {
    this.worldW = terrain.width;
    this.worldH = terrain.height;
    this.waterY = waterY;
    const W = this.worldW * PPM;
    const H = this.worldH * PPM;
    this.makeBackdrop(W, H, seed);
    this.terrainView = new TerrainView(this, terrain);
    this.add.image(0, 0, this.terrainView.key).setOrigin(0).setDepth(0);
    this.gfx = this.add.graphics().setDepth(1);
    this.fx = this.add.graphics().setDepth(2);
    this.water = this.add.graphics().setDepth(3);
    this.labels.clear();
    this.fuseTexts.clear();
    this.particles = [];
    this.rings = [];
    this.camReady = false;

    const kb = this.input.keyboard!;
    this.keys = {
      left: kb.addKey(Phaser.Input.Keyboard.KeyCodes.LEFT),
      right: kb.addKey(Phaser.Input.Keyboard.KeyCodes.RIGHT),
      up: kb.addKey(Phaser.Input.Keyboard.KeyCodes.UP),
      space: kb.addKey(Phaser.Input.Keyboard.KeyCodes.SPACE),
      one: kb.addKey(Phaser.Input.Keyboard.KeyCodes.ONE),
      two: kb.addKey(Phaser.Input.Keyboard.KeyCodes.TWO),
      r: kb.addKey(Phaser.Input.Keyboard.KeyCodes.R),
    };
    this.keys.r.on('down', () => this.onNewIslandKey());
    this.input.mouse?.disableContextMenu();
    this.cameras.main.setBounds(0, 0, W, H);
    hud.onSelect = (k) => this.setWeapon(k);
    this.setWeapon(this.select);
  }

  /** R key. Only the sandbox does anything with it. */
  protected onNewIslandKey() {}

  protected setWeapon(k: ItemKind) {
    this.select = k;
    hud.setWeapon(k);
  }

  /** Cut a crater into the picture without any effects (used when catching up on history). */
  protected carveQuiet(x: number, y: number, radius: number) {
    this.terrainView.carve(x, y, radius);
  }

  private makeBackdrop(W: number, H: number, seed: number) {
    // Far hills, drawn once into a texture and scrolled slower than the island.
    const key = 'hills';
    if (this.textures.exists(key)) this.textures.remove(key);
    const tw = 2048;
    const th = 640;
    const tex = this.textures.createCanvas(key, tw, th)!;
    const c = tex.getContext();
    const layers = [
      { color: '#8fb4e8', base: 300, amp: 110, f: 0.004, ph: seed % 7 },
      { color: '#6f97d6', base: 400, amp: 80, f: 0.007, ph: (seed % 5) + 2 },
      { color: '#557fc4', base: 480, amp: 50, f: 0.011, ph: (seed % 3) + 4 },
    ];
    for (const l of layers) {
      c.fillStyle = l.color;
      c.beginPath();
      c.moveTo(0, th);
      for (let x = 0; x <= tw; x += 8) {
        const y = l.base - Math.sin(x * l.f + l.ph) * l.amp - Math.sin(x * l.f * 2.7 + l.ph * 2) * l.amp * 0.35;
        c.lineTo(x, y);
      }
      c.lineTo(tw, th);
      c.fill();
    }
    tex.refresh();
    this.add
      .image(-200, H - 80, key)
      .setOrigin(0, 1)
      .setDisplaySize(W + 400, 900)
      .setScrollFactor(0.45, 0.75)
      .setDepth(-5);

    const clouds = this.add.graphics().setDepth(-4).setScrollFactor(0.3, 0.5);
    let s = seed;
    const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < 9; i++) {
      const cx = rnd() * W;
      const cy = 60 + rnd() * H * 0.35;
      const sc = 0.7 + rnd() * 0.9;
      clouds.fillStyle(0xffffff, 0.85);
      clouds.fillEllipse(cx, cy, 150 * sc, 46 * sc);
      clouds.fillEllipse(cx - 40 * sc, cy + 8 * sc, 90 * sc, 40 * sc);
      clouds.fillEllipse(cx + 45 * sc, cy + 6 * sc, 100 * sc, 38 * sc);
      clouds.fillEllipse(cx + 5 * sc, cy - 18 * sc, 80 * sc, 44 * sc);
    }
    this.tweens.add({ targets: clouds, x: 120, duration: 60000, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
  }

  /** Keys and webcam (or the developer mouse option) turned into this tick's input. */
  protected readInput(me: WormView | undefined): WormInput {
    const k = this.keys;
    if (Phaser.Input.Keyboard.JustDown(k.one)) this.setWeapon('grenade');
    if (Phaser.Input.Keyboard.JustDown(k.two)) this.setWeapon('bat');
    const input = idleInput();
    input.moveX = (k.right.isDown ? 1 : 0) - (k.left.isDown ? 1 : 0);
    input.jump = k.up.isDown || k.space.isDown;
    input.select = this.select;
    if (tracker.status === 'on') {
      if (tracker.output) {
        input.arms = tracker.output.arms;
        input.headTilt = tracker.output.headTilt;
      }
    } else if (MOUSE_ARMS && me) {
      const ptr = this.input.activePointer;
      const wp = this.cameras.main.getWorldPoint(ptr.x, ptr.y);
      input.arms = this.mouseArms.get(me.x, me.y, wp.x / PPM, wp.y / PPM, ptr.isDown && ptr.button === 0);
      input.headTilt = Math.max(-1, Math.min(1, (wp.x / PPM - me.x) / 4));
    }
    return input;
  }

  /** Sights and sounds for things that happened. Returns nothing; game rules live elsewhere. */
  protected playEvents(events: MatchEvent[]) {
    for (const e of events) {
      switch (e.type) {
        case 'explosion':
          this.terrainView.carve(e.x, e.y, e.radius);
          explosionParticles(this.particles, e.x, e.y, e.radius);
          this.rings.push({ x: e.x * PPM, y: e.y * PPM, r: e.radius * PPM, life: 0 });
          this.cameras.main.shake(260, 0.006 * e.radius);
          sfx.explosion();
          break;
        case 'hit':
          if (e.kind !== 'blast') sfx.thwack();
          else if (e.victim === this.meId) sfx.ouch();
          this.floatText(e.x * PPM, e.y * PPM - 26, `-${e.damage}`, e.victim === this.meId ? '#ff6b6b' : '#ffe27a');
          break;
        case 'grab':
          if (e.worm === this.meId) sfx.pop();
          break;
        case 'throw':
          if (e.worm === this.meId) sfx.whoosh(Math.min(1, e.speed / 28));
          break;
        case 'jump':
          if (e.worm === this.meId) sfx.jump();
          break;
        case 'splash':
          splashParticles(this.particles, e.x, this.waterY);
          sfx.splash();
          break;
        case 'death':
          if (e.cause === 'water') this.floatText(e.x * PPM, this.waterY * PPM - 30, 'splosh!', '#bfe9ff');
          break;
      }
    }
  }

  protected floatText(x: number, y: number, text: string, color: string) {
    const t = this.add
      .text(x, y, text, { fontFamily: FONT, fontSize: '20px', fontStyle: 'bold', color, stroke: '#2a1a2e', strokeThickness: 5 })
      .setOrigin(0.5)
      .setDepth(5)
      .setResolution(2);
    this.tweens.add({ targets: t, y: y - 50, alpha: 0, duration: 1100, ease: 'Cubic.easeOut', onComplete: () => t.destroy() });
  }

  /** Keep every focus point on screen: follow one closely, zoom out to fit several. */
  private updateCamera(points: { x: number; y: number }[], dt: number) {
    const cam = this.cameras.main;
    const W = this.worldW * PPM;
    const closeZoom = this.scale.height / (VIEW_HEIGHT_M * PPM);
    const wideZoom = this.scale.width / W;
    let want = Math.max(closeZoom, wideZoom);
    if (points.length) {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const p of points) {
        x0 = Math.min(x0, p.x);
        x1 = Math.max(x1, p.x);
        y0 = Math.min(y0, p.y);
        y1 = Math.max(y1, p.y);
      }
      // Room around the action: arms, throws and a bit of sky.
      const fit = Math.min(this.scale.width / ((x1 - x0 + 14) * PPM), this.scale.height / ((y1 - y0 + 12) * PPM));
      want = Math.max(wideZoom, Math.min(want, fit));
      const tx = ((x0 + x1) / 2) * PPM;
      const ty = ((y0 + y1) / 2 - 2.5) * PPM;
      if (!this.camReady) {
        this.camX = tx;
        this.camY = ty;
        this.camZoom = want;
        this.camReady = true;
      }
      const k = 1 - Math.exp(-dt * 5);
      this.camX += (tx - this.camX) * k;
      this.camY += (ty - this.camY) * k;
    }
    this.camZoom += (want - this.camZoom) * (1 - Math.exp(-dt * 3));
    cam.setZoom(this.camZoom);
    cam.centerOn(this.camX, this.camY);
  }

  /**
   * Draw one snapshot of the world.
   * @param focus ids of the worms the camera should keep in view
   * @param highlight id of a worm to mark with a turn arrow, if any
   */
  protected renderWorld(snap: Snapshot, time: number, dt: number, focus: (string | null)[], highlight: string | null = null) {
    hud.setBanner(tracker.status === 'on' ? tracker.warning : '');
    const g = this.gfx;
    g.clear();

    const points: { x: number; y: number }[] = snap.worms.filter((w) => w.alive && focus.includes(w.id));
    if (points.length === 0) points.push(...snap.worms.filter((w) => w.alive && !w.dummy).slice(0, 1));
    // When watching several worms, keep live grenades in shot too.
    if (points.length > 1) points.push(...snap.items.filter((it) => it.fuse !== null && it.y < this.waterY));
    this.updateCamera(points, dt);

    const seen = new Set<string>();
    for (const w of snap.worms) {
      seen.add(w.id);
      let label = this.labels.get(w.id);
      if (!label) {
        label = this.add
          .text(0, 0, w.name, { fontFamily: FONT, fontSize: '13px', fontStyle: 'bold', color: '#ffffff', stroke: '#2a1a2e', strokeThickness: 4 })
          .setOrigin(0.5, 1)
          .setDepth(4)
          .setResolution(2);
        this.labels.set(w.id, label);
      }
      label.setVisible(w.alive);
      if (!w.alive) continue;
      const x = w.x * PPM;
      const y = w.y * PPM;
      // Eyes track whichever hand is busy, or else the higher one.
      let lookX = x + w.facing * 60;
      let lookY = y - 20;
      if (w.arms.length === 2) {
        const [a0, a1] = w.arms;
        const a = a1.grip || (!a0.grip && a1.hy < a0.hy) ? a1 : a0;
        lookX = a.hx * PPM + (a.hx - w.x) * 40;
        lookY = a.hy * PPM + (a.hy - w.y) * 40;
      }
      const charge: [number, number] = w.id === this.meId && tracker.status === 'on' ? tracker.charge : [0, 0];
      drawWorm(g, w, time, lookX, lookY, charge);

      // Name and health bar
      const top = y - WORM_R * PPM * 2 - 16;
      label.setText(w.name).setPosition(x, top - 9);
      const bw = 44;
      g.fillStyle(INK, 1);
      g.fillRoundedRect(x - bw / 2 - 2, top - 7, bw + 4, 9, 3);
      const frac = w.health / 100;
      g.fillStyle(frac > 0.5 ? 0x5be37d : frac > 0.25 ? 0xffc13b : 0xff4a4a, 1);
      g.fillRect(x - bw / 2, top - 5, bw * frac, 5);

      if (w.id === highlight) {
        // Bouncing arrow over whoever's turn it is
        const ay = top - 34 + Math.sin(time * 0.008) * 4;
        g.fillStyle(INK, 1);
        g.fillTriangle(x - 11, ay - 12, x + 11, ay - 12, x, ay + 5);
        g.fillStyle(0xffe27a, 1);
        g.fillTriangle(x - 7, ay - 10, x + 7, ay - 10, x, ay + 1);
      }
    }
    for (const [id, label] of this.labels) {
      if (!seen.has(id)) {
        label.destroy();
        this.labels.delete(id);
      }
    }
    for (const it of snap.items) drawItem(g, it, time);

    // Fuse countdown above live grenades
    const live = new Set<number>();
    for (const it of snap.items) {
      if (it.fuse === null) continue;
      live.add(it.id);
      let t = this.fuseTexts.get(it.id);
      if (!t) {
        t = this.add
          .text(0, 0, '', { fontFamily: FONT, fontSize: '22px', fontStyle: 'bold', color: '#ffffff', stroke: '#2a1a2e', strokeThickness: 6 })
          .setOrigin(0.5, 1)
          .setDepth(5)
          .setResolution(2);
        this.fuseTexts.set(it.id, t);
      }
      const left = Math.max(0, it.fuse);
      t.setText(`${left.toFixed(2)}s`);
      t.setColor(left <= 1 ? '#ff4a4a' : '#ffe27a');
      // Throb faster as it runs out
      t.setScale(left <= 1 ? 1 + 0.15 * Math.abs(Math.sin(left * 18)) : 1);
      t.setPosition(it.x * PPM, it.y * PPM - 16);
    }
    for (const [id, t] of this.fuseTexts) {
      if (!live.has(id)) {
        t.destroy();
        this.fuseTexts.delete(id);
      }
    }

    const fx = this.fx;
    fx.clear();
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.life += dt;
      const k = r.life / 0.28;
      if (k >= 1) {
        this.rings.splice(i, 1);
        continue;
      }
      fx.fillStyle(0xfff6c8, (1 - k) * 0.9);
      fx.fillCircle(r.x, r.y, r.r * (0.6 + k * 0.9));
      fx.lineStyle(6 * (1 - k), 0xffffff, 1 - k);
      fx.strokeCircle(r.x, r.y, r.r * (1 + k * 1.6));
    }
    drawParticles(fx, this.particles, dt);

    // Water: three wavy bands in front of everything
    const wg = this.water;
    wg.clear();
    const W = this.worldW * PPM;
    const H = this.worldH * PPM;
    const wy = this.waterY * PPM;
    const bands = [
      { color: 0x2f7fc4, alpha: 0.85, off: -6, amp: 5, f: 0.018, sp: 0.0016 },
      { color: 0x3f97dc, alpha: 0.75, off: 6, amp: 6, f: 0.013, sp: -0.0012 },
      { color: 0x1f5fa0, alpha: 0.9, off: 20, amp: 4, f: 0.022, sp: 0.002 },
    ];
    for (const b of bands) {
      wg.fillStyle(b.color, b.alpha);
      wg.beginPath();
      wg.moveTo(-200, H + 400);
      for (let x = -200; x <= W + 200; x += 20) {
        wg.lineTo(x, wy + b.off + Math.sin(x * b.f + time * b.sp) * b.amp);
      }
      wg.lineTo(W + 200, H + 400);
      wg.closePath();
      wg.fillPath();
    }
  }
}
