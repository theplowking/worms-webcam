/** Measures a server's snapshot pacing and round-trip time: SERVER_URL=wss://host npx tsx apps/server/test/probe.ts */
import { Client } from '@colyseus/sdk';
import { idleInput } from '@wrigglers/sim';

const url = process.env.SERVER_URL ?? 'ws://localhost:2567';
const room = await new Client(url).create('game', { name: 'Probe' });
const arrivals: number[] = [];
const ticks: number[] = [];
let grabAt = 0;
let grabRtt = 0;
room.onMessage('init', () => {});
room.onMessage('ev', (evs: any[]) => {
  if (grabAt && !grabRtt && evs.some((e) => e.type === 'grab')) grabRtt = performance.now() - grabAt;
});
room.onMessage('snap', (m: any) => {
  arrivals.push(performance.now());
  ticks.push(m.s.tick);
});
await new Promise((r) => setTimeout(r, 1000));
room.send('start');
await new Promise((r) => setTimeout(r, 1000));
const fist = idleInput();
fist.arms[1].grip = true;
grabAt = performance.now();
room.send('input', fist);
await new Promise((r) => setTimeout(r, 10000));
const n = arrivals.length;
const secs = (arrivals[n - 1] - arrivals[0]) / 1000;
const gaps = arrivals.slice(1).map((t, i) => t - arrivals[i]).sort((a, b) => a - b);
const pct = (p: number) => gaps[Math.floor(gaps.length * p)].toFixed(0);
console.log(`snapshots: ${(n / secs).toFixed(1)}/s, sim ticks: ${((ticks[n - 1] - ticks[0]) / secs).toFixed(1)}/s (want 60)`);
console.log(`gap between snapshots ms: median ${pct(0.5)}, p95 ${pct(0.95)}, max ${gaps[gaps.length - 1].toFixed(0)}`);
console.log(`fist to grab event round trip: ${grabRtt.toFixed(0)} ms`);
await room.leave();
process.exit(0);
