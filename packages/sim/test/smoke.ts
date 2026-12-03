/**
 * Headless check of the simulation under Node: the same code path the
 * multiplayer server will run. Run with `npm run test:sim`.
 */
import RAPIER from '@dimforge/rapier2d-deterministic-compat';
import assert from 'node:assert/strict';
import { DT, Sim, idleInput, type SimEvent } from '../src/index.ts';

await RAPIER.init();

function run(seed: number) {
  const sim = new Sim(RAPIER, { seed, respawn: true });
  const me = sim.addWorm({ id: 'p1', name: 'Tester', color: 0xff5566, x: 20 });
  const start = sim.findSpawn(20);
  const dummy = sim.addWorm({ id: 'd1', name: 'Dummy', color: 0x88aa44, x: start.x + 6, dummy: true });
  const log: SimEvent[] = [];
  const steps = (n: number, input = idleInput()) => {
    for (let i = 0; i < n; i++) {
      sim.setInput('p1', input);
      log.push(...sim.step());
    }
  };

  // 1. Settle on the ground.
  steps(120);
  const p0 = me.body.translation();
  assert.ok(me.alive && me.grounded, 'worm should be standing on terrain');
  assert.ok(p0.y < sim.waterY, 'worm should be above water');
  const rest = { ...me.body.translation() };
  steps(60);
  assert.ok(Math.abs(me.body.translation().x - rest.x) < 0.2, 'worm should not slide when idle');

  // 2. Walk right.
  const walk = idleInput();
  walk.moveX = 1;
  steps(45, walk);
  const walked = me.body.translation().x - rest.x;
  assert.ok(walked > 0.5, `worm should walk right, moved ${walked.toFixed(2)}`);

  // 3. Jump.
  steps(40);
  const jump = idleInput();
  jump.jump = true;
  const yBefore = me.body.translation().y;
  steps(12, jump);
  assert.ok(log.some((e) => e.type === 'jump'), 'jump event');
  assert.ok(me.body.translation().y < yBefore - 0.3, 'worm should leave the ground');
  steps(90);

  // 4. Grab a grenade, wind up, throw toward the dummy.
  const hold = idleInput();
  hold.arms[1] = { upper: Math.PI * 0.75, fore: Math.PI * 0.75, grip: true }; // down-left: wound up behind
  steps(20, hold);
  assert.ok(log.some((e) => e.type === 'grab' && e.kind === 'grenade'), 'grab event');
  assert.equal(sim.items.length, 1);
  for (let i = 0; i <= 8; i++) {
    const a = Math.PI * 0.75 + (i / 8) * Math.PI; // swing over the top to up-right
    const sw = idleInput();
    sw.arms[1] = { upper: a, fore: a, grip: true };
    steps(1, sw);
  }
  steps(1); // open hand
  const thrown = log.find((e) => e.type === 'throw');
  assert.ok(thrown && thrown.type === 'throw', 'throw event');
  const throwSpeed = thrown.speed;
  assert.ok(throwSpeed > 8, `throw should be fast, got ${throwSpeed.toFixed(1)}`);
  assert.ok(sim.items[0].body.linvel().x > 3, 'grenade should fly right');
  steps(Math.ceil(3.5 / DT));
  assert.equal(sim.items.length, 0, 'thrown grenade should be gone (exploded or sunk)');

  // 5. Drop a grenade at our feet: it explodes, carves terrain and hurts us.
  log.length = 0;
  const solidBefore = sim.terrain.solid.reduce((a, b) => a + b, 0);
  const drop = idleInput();
  drop.arms[1].grip = true;
  steps(10, drop);
  steps(Math.ceil(3.2 / DT));
  assert.ok(log.some((e) => e.type === 'explosion'), 'explosion event');
  assert.ok(log.some((e) => e.type === 'hit' && e.kind === 'blast' && e.victim === 'p1'), 'blast should hurt the thrower');
  const solidAfter = sim.terrain.solid.reduce((a, b) => a + b, 0);
  assert.ok(solidAfter < solidBefore, 'explosion should carve terrain');
  steps(180);
  assert.ok(me.alive, 'worm should survive one grenade');

  // 6. Bat swing at a dummy placed right next to us.
  const mp = me.body.translation();
  dummy.body.setTranslation({ x: mp.x + 1.3, y: mp.y - 0.1 }, true);
  dummy.body.setLinvel({ x: 0, y: 0 }, true);
  const batHold = idleInput();
  batHold.select = 'bat';
  batHold.arms[1] = { upper: -Math.PI * 0.6, fore: -Math.PI * 0.6, grip: true };
  steps(10, batHold);
  const hpBefore = dummy.health;
  for (let i = 0; i <= 9; i++) {
    const a = -Math.PI * 0.6 + (i / 9) * Math.PI * 1.05;
    const sw = idleInput();
    sw.select = 'bat';
    sw.arms[1] = { upper: a, fore: a, grip: true };
    steps(1, sw);
  }
  steps(30, batHold);
  if (process.env.DEBUG) console.log({ me: me.body.translation(), meAlive: me.alive, hp: me.health, dummy: dummy.body.translation(), dAlive: dummy.alive, items: sim.items.map((i) => [i.kind, i.body.translation(), !!i.heldBy]), log: log.slice(-6) });
  const batHit = log.find((e) => e.type === 'hit' && e.kind === 'bat');
  assert.ok(batHit, 'bat should hit the dummy');
  assert.ok(dummy.health < hpBefore, 'dummy should lose health');

  return {
    walked: +walked.toFixed(2),
    throwSpeed: +throwSpeed.toFixed(1),
    carved: solidBefore - solidAfter,
    batDamage: hpBefore - dummy.health,
    pos: me.body.translation(),
    events: log.length,
  };
}

const a = run(1234);
const b = run(1234);
assert.deepEqual(a, b, 'same seed and inputs must give identical results');
console.log('sim smoke test passed', a);

// Rough server cost: how long does a tick take?
const sim = new Sim(RAPIER, { seed: 99, respawn: true });
for (let i = 0; i < 4; i++) sim.addWorm({ id: `p${i}`, name: `P${i}`, color: 0, x: 12 + i * 10 });
const t0 = performance.now();
for (let i = 0; i < 600; i++) sim.step();
console.log(`avg tick with 4 worms: ${((performance.now() - t0) / 600).toFixed(3)} ms`);
