/**
 * End-to-end check against a running server (npm run dev:server):
 * two players join a room, start a game, and take turns.
 */
import { Client } from '@colyseus/sdk';
import assert from 'node:assert/strict';
import { idleInput, type MatchEvent, type Snapshot, type TurnState } from '@wrigglers/sim';

const url = process.env.SERVER_URL ?? 'ws://localhost:2567';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function join(name: string, roomId?: string) {
  const client = new Client(url);
  const room = roomId ? await client.joinById(roomId, { name }) : await client.create('game', { name });
  const state = { init: null as any, snaps: 0, last: null as { s: Snapshot; t: TurnState } | null, events: [] as MatchEvent[] };
  room.onMessage('init', (m: any) => (state.init = m));
  room.onMessage('snap', (m: any) => {
    state.snaps++;
    state.last = m;
  });
  room.onMessage('ev', (m: MatchEvent[]) => state.events.push(...m));
  return { room, state };
}

const a = await join('Ada');
await sleep(300);
assert.ok(a.state.init, 'host gets init');
const b = await join('Bo', a.room.roomId);
await sleep(600);
assert.equal(b.state.init.seed, a.state.init.seed, 'both get the same island seed');
assert.equal(a.state.last!.s.worms.length, 2, 'two worms in the world');
assert.equal(a.state.last!.t.phase, 'lobby');
const rate = a.state.snaps / 0.9;
console.log(`snapshot rate ~${rate.toFixed(0)}/s, size ~${JSON.stringify(a.state.last).length} bytes as JSON`);

a.room.send('start');
await sleep(400);
const t1 = a.state.last!.t;
assert.equal(t1.phase, 'playing');
assert.ok(t1.active, 'someone has the turn');
const first = t1.active === a.room.sessionId ? a : b;
const second = first === a ? b : a;

// Off-turn player cannot pull out a weapon.
const fist = idleInput();
fist.arms[1].grip = true;
second.room.send('input', fist);
await sleep(300);
assert.equal(a.state.last!.s.items.length, 0, 'off-turn player gets no grenade');
second.room.send('input', idleInput());

// Active player grabs and drops a grenade; turn should pass after fuse + retreat.
first.room.send('input', fist);
await sleep(300);
assert.equal(a.state.last!.s.items.length, 1, 'active player gets a grenade');
assert.equal(a.state.last!.s.items[0].heldBy, first.room.sessionId);
// Walk away from it after letting go.
const walk = idleInput();
walk.moveX = first === a ? -1 : 1;
first.room.send('input', walk);
await sleep(1200);
first.room.send('input', idleInput());
await sleep(6500);
assert.ok(a.state.events.some((e) => e.type === 'explosion'), 'grenade exploded');
assert.ok(b.state.events.some((e) => e.type === 'explosion'), 'other player saw the explosion');
const t2 = a.state.last!.t;
// The island is random: now and then the walker falls in the water and loses, which is also a correct outcome.
if (t2.phase === 'ended') assert.equal(t2.winner, second.room.sessionId, 'survivor wins when the thrower drowns');
else assert.equal(t2.active, second.room.sessionId, 'turn passed to the other player');

// A third client joining late receives the crater list.
const c = await join('Cy', a.room.roomId);
await sleep(400);
assert.ok(c.state.init.carves.length >= 1, 'late joiner gets craters');

// Leaving removes the worm.
await b.room.leave();
await sleep(400);
assert.equal(a.state.last!.s.worms.length, 2, 'worm removed when a player leaves');

await a.room.leave();
await c.room.leave();
console.log('two-player server test passed');
process.exit(0);
