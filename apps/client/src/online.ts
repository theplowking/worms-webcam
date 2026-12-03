import type { Room } from '@colyseus/sdk';
import {
  BAT_LEN,
  FORE_LEN,
  SHOULDER_X,
  SHOULDER_Y,
  Terrain,
  UPPER_LEN,
  generateTerrain,
  waterLevel,
  type Carve,
  type ItemView,
  type MatchEvent,
  type Snapshot,
  type TurnState,
  type WormInput,
  type WormView,
} from '@wrigglers/sim';
import { GameScene } from './game.ts';
import { hud, sfx } from './shared.ts';

export interface InitMessage {
  you: string;
  roomId: string;
  seed: number;
  width: number;
  height: number;
  carves: Carve[];
}

interface Frame {
  /** Server time of this snapshot in milliseconds (tick count at 60 Hz). */
  time: number;
  s: Snapshot;
  t: TurnState;
}

/** Draw the world this far in the past, so there is always a newer snapshot to blend toward. */
/** How far in the past we draw, at least. Grows by itself when packets arrive unevenly. */
const INTERP_MS = 100;
const INTERP_MAX_MS = 300;
/** Inputs sent per second. */
const SEND_HZ = 30;

const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const lerpAngle = (a: number, b: number, k: number) => {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * k;
};

function blendWorm(a: WormView, b: WormView, k: number): WormView {
  return {
    ...b,
    x: lerp(a.x, b.x, k),
    y: lerp(a.y, b.y, k),
    headTilt: lerp(a.headTilt, b.headTilt, k),
    arms: b.arms.map((bm, i) => {
      const am = a.arms[i];
      if (!am) return bm;
      return {
        sx: lerp(am.sx, bm.sx, k),
        sy: lerp(am.sy, bm.sy, k),
        ex: lerp(am.ex, bm.ex, k),
        ey: lerp(am.ey, bm.ey, k),
        hx: lerp(am.hx, bm.hx, k),
        hy: lerp(am.hy, bm.hy, k),
        angle: lerpAngle(am.angle, bm.angle, k),
        grip: bm.grip,
      };
    }),
  };
}

function blendItem(a: ItemView, b: ItemView, k: number): ItemView {
  return { ...b, x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), rot: lerpAngle(a.rot, b.rot, k), fuse: a.fuse !== null && b.fuse !== null ? lerp(a.fuse, b.fuse, k) : b.fuse };
}

/**
 * An online game. The server runs the simulation; this scene sends the
 * player's controls and draws the snapshots that come back, blended smoothly.
 * The player's own arms are drawn straight from their webcam pose so they
 * feel instant, even though the server's copy lags slightly behind.
 */
export class OnlineScene extends GameScene {
  private room!: Room;
  private initMsg!: InitMessage;
  private frames: Frame[] = [];
  private pendingEvents: MatchEvent[] = [];
  private clockOffset: number | null = null;
  /** Worst recent lateness of a snapshot, in ms; fades over a few seconds. */
  private lateness = 0;
  private delay = INTERP_MS;
  private sendAcc = 0;
  private lastInput: WormInput | null = null;
  private myArms: { upper: number; fore: number }[] | null = null;
  private off: (() => void)[] = [];

  init(data: { room: Room; init: InitMessage }) {
    this.room = data.room;
    this.initMsg = data.init;
    this.meId = data.init.you;
  }

  create() {
    const { seed, width, height, carves } = this.initMsg;
    const terrain = new Terrain(width, height);
    generateTerrain(terrain, seed);
    this.buildWorld(terrain, waterLevel(height), seed);
    // Catch up on craters made before we arrived.
    for (const c of carves) this.carveQuiet(c.x, c.y, c.radius);

    this.frames = [];
    this.pendingEvents = [];
    this.clockOffset = null;
    this.lateness = 0;
    this.delay = INTERP_MS;
    this.myArms = null;

    const room = this.room;
    this.off = [
      room.onMessage('snap', (m: { s: Snapshot; t: TurnState }) => {
        const time = (m.s.tick * 1000) / 60;
        this.frames.push({ time, s: m.s, t: m.t });
        if (this.frames.length > 30) this.frames.shift();
        // Track the smallest gap between our clock and the server's: that is the least-delayed packet.
        const gap = performance.now() - time;
        this.clockOffset = this.clockOffset === null ? gap : Math.min(gap, this.clockOffset + 0.5);
        // On a bumpy connection draw a little further back, so there is always a snapshot to blend towards.
        this.lateness = Math.max(this.lateness * 0.99, gap - this.clockOffset);
        const want = Math.min(INTERP_MAX_MS, Math.max(INTERP_MS, this.lateness + 50));
        this.delay += (want - this.delay) * 0.05;
      }),
      room.onMessage('ev', (ev: MatchEvent[]) => this.pendingEvents.push(...ev)),
      // A new island (play again): rebuild the scene around it.
      room.onMessage('init', (init: InitMessage) => this.scene.restart({ room, init })),
    ];
    this.events.once('shutdown', () => this.off.forEach((f) => f()));

    hud.setMode('online');
    hud.onStart = () => {
      const phase = this.frames[this.frames.length - 1]?.t.phase;
      room.send(phase === 'ended' ? 'restart' : 'start');
    };
    (window as unknown as { online: OnlineScene }).online = this;
  }

  /** Find the two snapshots either side of the moment we are drawing and blend them. */
  private sample(): { snap: Snapshot; turn: TurnState } | null {
    const f = this.frames;
    if (f.length === 0 || this.clockOffset === null) return null;
    const at = performance.now() - this.clockOffset - this.delay;
    let i = f.length - 1;
    while (i > 0 && f[i].time > at) i--;
    const a = f[i];
    const b = f[Math.min(i + 1, f.length - 1)];
    const k = b.time > a.time ? Math.max(0, Math.min(1, (at - a.time) / (b.time - a.time))) : 0;
    const aw = new Map(a.s.worms.map((w) => [w.id, w]));
    const ai = new Map(a.s.items.map((it) => [it.id, it]));
    return {
      turn: b.t,
      snap: {
        tick: b.s.tick,
        worms: b.s.worms.map((w) => {
          const prev = aw.get(w.id);
          return prev && prev.alive === w.alive ? blendWorm(prev, w, k) : w;
        }),
        items: b.s.items.map((it) => {
          const prev = ai.get(it.id);
          return prev ? blendItem(prev, it, k) : it;
        }),
      },
    };
  }

  /** Redraw my own arms (and what they hold) from my live pose instead of the delayed server copy. */
  private predictMine(snap: Snapshot, input: WormInput, dt: number) {
    const me = snap.worms.find((w) => w.id === this.meId);
    if (!me || !me.alive || me.arms.length !== 2) return;
    if (!this.myArms) this.myArms = input.arms.map((a) => ({ upper: a.upper, fore: a.fore }));
    // Same chase rate as the simulation's arms, so the motion matches what others see.
    const k = 1 - Math.exp(-30 * dt);
    for (let a = 0; a < 2; a++) {
      const mine = this.myArms[a];
      mine.upper = lerpAngle(mine.upper, input.arms[a].upper, k);
      mine.fore = lerpAngle(mine.fore, input.arms[a].fore, k);
      const side = a === 0 ? -1 : 1;
      const sx = me.x + side * SHOULDER_X;
      const sy = me.y + SHOULDER_Y;
      const ex = sx + Math.cos(mine.upper) * UPPER_LEN;
      const ey = sy + Math.sin(mine.upper) * UPPER_LEN;
      const hx = ex + Math.cos(mine.fore) * FORE_LEN;
      const hy = ey + Math.sin(mine.fore) * FORE_LEN;
      me.arms[a] = { sx, sy, ex, ey, hx, hy, angle: mine.fore, grip: me.arms[a].grip };
      for (const it of snap.items) {
        if (it.heldBy !== this.meId || it.heldArm !== a) continue;
        if (it.kind === 'bat') {
          const off = BAT_LEN / 2 - 0.12;
          it.x = hx + Math.cos(mine.fore) * off;
          it.y = hy + Math.sin(mine.fore) * off;
          it.rot = mine.fore - Math.PI / 2;
        } else {
          it.x = hx;
          it.y = hy;
        }
      }
    }
  }

  private updateHud(snap: Snapshot, turn: TurnState) {
    const link = `${location.origin}${location.pathname}?room=${this.initMsg.roomId}`;
    hud.setMatch(
      snap.worms.map((w) => ({ id: w.id, name: w.name, color: w.color, health: w.health, alive: w.alive, active: w.id === turn.active, me: w.id === this.meId })),
      turn.phase,
      link,
    );
    const nameOf = (id: string | null) => snap.worms.find((w) => w.id === id)?.name ?? 'Nobody';
    if (turn.phase === 'lobby') hud.setTurn('Waiting to start', false);
    else if (turn.phase === 'ended') hud.setTurn(turn.winner ? (turn.winner === this.meId ? 'You win!' : `${nameOf(turn.winner)} wins!`) : 'Game over', turn.winner === this.meId);
    else if (!turn.active) hud.setTurn('…', false);
    else {
      const secs = Math.ceil(turn.timeLeft);
      hud.setTurn(turn.active === this.meId ? `Your turn · ${secs}s` : `${nameOf(turn.active)}'s turn · ${secs}s`, turn.active === this.meId);
    }
  }

  update(time: number, deltaMs: number) {
    const dt = deltaMs / 1000;
    const sampled = this.sample();
    const me = sampled?.snap.worms.find((w) => w.id === this.meId);
    const input = this.readInput(me);
    this.lastInput = input;

    this.sendAcc += dt;
    if (this.sendAcc >= 1 / SEND_HZ) {
      this.sendAcc %= 1 / SEND_HZ;
      this.room.send('input', input);
    }

    if (this.pendingEvents.length) {
      const ev = this.pendingEvents;
      this.pendingEvents = [];
      this.playEvents(ev);
      for (const e of ev) {
        if (e.type === 'turn' && e.worm === this.meId) sfx.tada();
        if (e.type === 'gameover') sfx.tada();
      }
    }
    if (!sampled) return;
    this.predictMine(sampled.snap, input, dt);
    this.updateHud(sampled.snap, sampled.turn);
    const playing = sampled.turn.phase === 'playing';
    // Keep yourself and whoever is playing in view.
    this.renderWorld(sampled.snap, time, dt, [this.meId, sampled.turn.active], playing ? sampled.turn.active : null);
  }
}
