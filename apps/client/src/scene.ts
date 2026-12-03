import { DT, Sim, type MatchEvent, type Rapier, type WormInput } from '@wrigglers/sim';
import { GameScene } from './game.ts';
import { hud, sfx } from './shared.ts';

const ME = 'me';

/** Offline practice island: the simulation runs right here in the browser. */
export class SandboxScene extends GameScene {
  sim!: Sim;
  /** Set from the console or a test to drive the worm with scripted input. */
  debugInput: WormInput | null = null;

  private R!: Rapier;
  private seed = 1;
  private acc = 0;
  private walked = 0;

  init(data: { rapier: Rapier; seed: number }) {
    this.R = data.rapier;
    this.seed = data.seed;
    this.meId = ME;
  }

  create() {
    this.sim = new Sim(this.R, { seed: this.seed, respawn: true });
    const sim = this.sim;
    this.buildWorld(sim.terrain, sim.waterY, this.seed);
    sim.addWorm({ id: ME, name: 'You', color: 0xff7d9c, x: sim.width * 0.38 });
    [0.22, 0.55, 0.7, 0.84].forEach((f, i) => sim.addWorm({ id: `dummy${i}`, name: 'Dummy', color: 0xb9c2a0, x: sim.width * f, dummy: true }));
    hud.setMode('sandbox');
    hud.onComplete = () => sfx.tada();
    this.acc = 0;
    this.events.once('shutdown', () => this.sim.destroy());
    (window as unknown as { sandbox: SandboxScene }).sandbox = this;
  }

  protected onNewIslandKey() {
    this.scene.restart({ rapier: this.R, seed: Math.floor(Math.random() * 1e9) });
  }

  /** Tick off tutorial steps as the player does them. */
  private tutorial(events: MatchEvent[]) {
    for (const e of events) {
      if (e.type === 'hit' && e.by === ME && this.sim.getWorm(e.victim)?.dummy) {
        if (e.kind === 'blast') hud.complete('blast');
        if (e.kind === 'bat') hud.complete('bat');
      } else if (e.type === 'grab' && e.worm === ME && e.kind === 'grenade') hud.complete('grab');
      else if (e.type === 'throw' && e.worm === ME && e.kind === 'grenade' && e.speed > 6) hud.complete('throw');
      else if (e.type === 'jump' && e.worm === ME) hud.complete('jump');
    }
  }

  update(time: number, deltaMs: number) {
    const sim = this.sim;
    const me = sim.getWorm(ME)!;

    // Fixed 60 Hz simulation, however fast the screen refreshes.
    this.acc += Math.min(deltaMs, 100) / 1000;
    while (this.acc >= DT) {
      this.acc -= DT;
      const p = me.body.translation();
      const input = this.debugInput ?? this.readInput({ x: p.x, y: p.y } as never);
      sim.setInput(ME, input);
      const events = sim.step();
      this.playEvents(events);
      this.tutorial(events);
      if (me.alive && me.grounded && input.moveX !== 0) {
        this.walked += Math.abs(me.body.translation().x - p.x);
        if (this.walked > 2) hud.complete('walk');
      }
    }
    this.renderWorld(sim.snapshot(), time, deltaMs / 1000, [ME]);
  }
}
