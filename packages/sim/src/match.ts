import { DT, GRENADE_FUSE, Sim, type Rapier, type SimEvent, type Snapshot, type WormInput } from './sim.ts';

/** Seconds a player gets to move and attack. */
export const TURN_TIME = 30;
/** Seconds to get clear after throwing, on top of the fuse. */
const RETREAT_TIME = 2.5;
/** Seconds to swing once the bat is out. */
const BAT_TIME = 6;
/** How far (metres) a worm may shuffle from where it stood when its turn ended. */
const OFF_TURN_RANGE = 1.5;
/** Pause between turns so explosions can settle. */
const SETTLE_TIME = 1.5;

export const PLAYER_COLORS = [0xff7d9c, 0x6fc3ff, 0xffd166, 0x8be28b];

export type Phase = 'lobby' | 'playing' | 'ended';

export interface TurnState {
  phase: Phase;
  /** Whose turn it is; null between turns and outside a game. */
  active: string | null;
  timeLeft: number;
  winner: string | null;
  round: number;
}

export type MatchEvent =
  | SimEvent
  | { type: 'turn'; worm: string }
  | { type: 'start' }
  | { type: 'gameover'; winner: string | null };

export interface Carve {
  x: number;
  y: number;
  radius: number;
}

/**
 * A multiplayer game on top of the simulation: who is playing, whose turn it
 * is, what they are allowed to do, and who won. Runs on the server.
 */
export class Match {
  sim: Sim;
  phase: Phase = 'lobby';
  active: string | null = null;
  timeLeft = 0;
  winner: string | null = null;
  round = 0;
  seed: number;
  /** Every crater so far, so a late joiner can rebuild the terrain from the seed. */
  carves: Carve[] = [];

  private players: { id: string; name: string }[] = [];
  private startedWith = 0;
  private settle = 0;
  private lastActive: string | null = null;

  constructor(
    private R: Rapier,
    seed: number,
  ) {
    this.seed = seed;
    this.sim = new Sim(R, { seed, respawn: false });
  }

  get playerIds() {
    return this.players.map((p) => p.id);
  }

  private spawnX(slot: number) {
    return this.sim.width * [0.3, 0.7, 0.5, 0.85][slot % 4];
  }

  addPlayer(id: string, name: string) {
    if (this.players.some((p) => p.id === id)) return;
    this.players.push({ id, name });
    this.addWorm(id, name);
  }

  private addWorm(id: string, name: string) {
    const used = new Set(this.sim.worms.map((w) => w.slot));
    const slot = [0, 1, 2, 3].find((n) => !used.has(n)) ?? 0;
    const w = this.sim.addWorm({ id, name, color: PLAYER_COLORS[slot], x: this.spawnX(slot) });
    // Outside your turn: no weapons. In the lobby everyone may wander freely.
    w.canAttack = false;
    w.moveLimit = this.phase === 'playing' ? OFF_TURN_RANGE : null;
  }

  removePlayer(id: string) {
    this.players = this.players.filter((p) => p.id !== id);
    this.sim.removeWorm(id);
    if (this.active === id) {
      this.active = null;
      this.settle = SETTLE_TIME;
    }
  }

  setInput(id: string, input: WormInput) {
    this.sim.setInput(id, input);
  }

  /** Begin the game from the lobby. */
  start(): MatchEvent[] {
    if (this.phase !== 'lobby' || this.players.length === 0) return [];
    this.phase = 'playing';
    this.round = 0;
    this.startedWith = this.players.length;
    for (const w of this.sim.worms) {
      w.canAttack = false;
      w.moveLimit = OFF_TURN_RANGE;
      w.anchorX = w.body.translation().x;
    }
    this.lastActive = null;
    return [{ type: 'start' }, ...this.nextTurn()];
  }

  /** Throw the island away and return everyone to a fresh lobby. */
  reset(seed: number) {
    this.sim.destroy();
    this.seed = seed;
    this.sim = new Sim(this.R, { seed, respawn: false });
    this.carves = [];
    this.phase = 'lobby';
    this.active = null;
    this.winner = null;
    this.timeLeft = 0;
    this.settle = 0;
    for (const p of this.players) this.addWorm(p.id, p.name);
  }

  private endTurn() {
    const w = this.active ? this.sim.getWorm(this.active) : undefined;
    if (w) {
      this.sim.dropAll(w);
      w.canAttack = false;
      w.moveLimit = OFF_TURN_RANGE;
      w.anchorX = w.body.translation().x;
    }
    this.active = null;
    this.settle = SETTLE_TIME;
  }

  private nextTurn(): MatchEvent[] {
    const alive = this.players.filter((p) => this.sim.getWorm(p.id)?.alive);
    if (alive.length === 0) return [];
    // Next living player after whoever went last.
    const order = this.players.map((p) => p.id);
    const from = this.lastActive ? order.indexOf(this.lastActive) : -1;
    let next = alive[0].id;
    for (let k = 1; k <= order.length; k++) {
      const id = order[(from + k + order.length) % order.length];
      if (this.sim.getWorm(id)?.alive) {
        next = id;
        break;
      }
    }
    const w = this.sim.getWorm(next)!;
    w.canAttack = true;
    w.moveLimit = null;
    this.active = next;
    this.lastActive = next;
    this.timeLeft = TURN_TIME;
    this.round++;
    return [{ type: 'turn', worm: next }];
  }

  private checkWin(): MatchEvent[] {
    const alive = this.players.filter((p) => this.sim.getWorm(p.id)?.alive);
    const over = this.startedWith >= 2 ? alive.length <= 1 : alive.length === 0;
    if (!over) return [];
    this.phase = 'ended';
    this.winner = this.startedWith >= 2 ? (alive[0]?.id ?? null) : null;
    if (this.active) this.endTurn();
    for (const w of this.sim.worms) w.moveLimit = null;
    return [{ type: 'gameover', winner: this.winner }];
  }

  turnState(): TurnState {
    return { phase: this.phase, active: this.active, timeLeft: Math.max(0, this.timeLeft), winner: this.winner, round: this.round };
  }

  snapshot(): Snapshot {
    return this.sim.snapshot();
  }

  /** Advance one tick. */
  step(): MatchEvent[] {
    const events: MatchEvent[] = this.sim.step();
    for (const e of events) if (e.type === 'explosion') this.carves.push({ x: e.x, y: e.y, radius: e.radius });
    if (this.phase !== 'playing') return events;

    const out: MatchEvent[] = [...events];
    if (this.active) {
      const w = this.sim.getWorm(this.active);
      for (const e of events) {
        if (e.type === 'grab' && e.worm === this.active && e.kind === 'bat') {
          this.timeLeft = Math.min(this.timeLeft, BAT_TIME);
        }
        if (e.type === 'throw' && e.worm === this.active && w) {
          // One attack per turn: after letting go, there is only time to get clear.
          w.canAttack = false;
          this.timeLeft = Math.min(this.timeLeft, e.kind === 'grenade' ? GRENADE_FUSE + RETREAT_TIME : RETREAT_TIME);
        }
      }
      this.timeLeft -= DT;
      if (!w || !w.alive || this.timeLeft <= 0) this.endTurn();
    } else {
      this.settle -= DT;
    }

    out.push(...this.checkWin());
    if (this.phase === 'playing' && !this.active && this.settle <= 0) out.push(...this.nextTurn());
    return out;
  }
}
