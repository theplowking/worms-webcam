import { Room, type Client } from '@colyseus/core';
import RAPIER from '@dimforge/rapier2d-deterministic-compat';
import { DT, Match, idleInput, type ItemKind, type WormInput } from '@wrigglers/sim';

/** Snapshots go out every other tick: 30 per second. */
const SNAPSHOT_EVERY = 2;

const num = (v: unknown, fallback: number, min: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;

/** Never trust what a client sends: rebuild the input from known-good pieces. */
function sanitize(raw: unknown): WormInput {
  const out = idleInput();
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  out.moveX = Math.sign(num(r.moveX, 0, -1, 1));
  out.jump = r.jump === true;
  out.headTilt = num(r.headTilt, 0, -1, 1);
  out.select = (r.select === 'bat' ? 'bat' : 'grenade') as ItemKind;
  if (Array.isArray(r.arms)) {
    for (let a = 0; a < 2; a++) {
      const arm = r.arms[a] as Record<string, unknown> | undefined;
      if (!arm || typeof arm !== 'object') continue;
      out.arms[a] = {
        upper: num(arm.upper, out.arms[a].upper, -10, 10),
        fore: num(arm.fore, out.arms[a].fore, -10, 10),
        grip: arm.grip === true,
      };
    }
  }
  return out;
}

const cleanName = (v: unknown) => {
  const s = typeof v === 'string' ? v.replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, 14) : '';
  return s || 'Grub';
};

/** One game: up to four players on one island, simulated here and nowhere else. */
export class GameRoom extends Room {
  maxClients = 4;
  private match!: Match;
  private acc = 0;
  private ticks = 0;

  onCreate() {
    this.match = new Match(RAPIER, Math.floor(Math.random() * 1e9));
    this.onMessage('input', (client: Client, msg: unknown) => this.match.setInput(client.sessionId, sanitize(msg)));
    this.onMessage('start', () => {
      const ev = this.match.start();
      if (ev.length) this.broadcast('ev', ev);
    });
    this.onMessage('restart', () => {
      if (this.match.phase !== 'ended') return;
      this.match.reset(Math.floor(Math.random() * 1e9));
      for (const c of this.clients) c.send('init', this.initPayload(c));
    });
    this.setSimulationInterval((dtMs) => this.update(dtMs), 1000 / 60);
  }

  private initPayload(client: Client) {
    const sim = this.match.sim;
    return { you: client.sessionId, roomId: this.roomId, seed: this.match.seed, width: sim.width, height: sim.height, carves: this.match.carves };
  }

  onJoin(client: Client, options?: { name?: unknown }) {
    this.match.addPlayer(client.sessionId, cleanName(options?.name));
    client.send('init', this.initPayload(client));
  }

  onLeave(client: Client) {
    this.match.removePlayer(client.sessionId);
  }

  onDispose() {
    this.match.sim.destroy();
  }

  private update(dtMs: number) {
    // Fixed 60 Hz steps regardless of timer jitter; never try to catch up more than a few.
    this.acc = Math.min(this.acc + dtMs / 1000, DT * 5);
    while (this.acc >= DT) {
      this.acc -= DT;
      const events = this.match.step();
      if (events.length) this.broadcast('ev', events);
      if (++this.ticks % SNAPSHOT_EVERY === 0) {
        this.broadcast('snap', { s: this.match.snapshot(), t: this.match.turnState() });
      }
    }
  }
}
