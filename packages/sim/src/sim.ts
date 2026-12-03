import type RAPIER_NS from '@dimforge/rapier2d-deterministic-compat';
import type { Collider, RigidBody, World, EventQueue } from '@dimforge/rapier2d-deterministic-compat';
import { makeRng } from './rng.ts';
import { Terrain, generateTerrain, waterLevel } from './terrain.ts';

export type Rapier = typeof RAPIER_NS;

// ---- Tuning -----------------------------------------------------------------

export const DT = 1 / 60;
export const GRAVITY = 22;
export const WORM_R = 0.45;
export const SHOULDER_X = 0.26;
export const SHOULDER_Y = -0.18;
export const UPPER_LEN = 0.5;
export const FORE_LEN = 0.5;
export const ARM_R = 0.1;
export const GRENADE_R = 0.17;
export const BAT_LEN = 1.1;
export const BAT_R = 0.08;

const WALK_SPEED = 3.2;
const JUMP_SPEED = 9;
const ARM_GAIN = 30; // 1/s: how hard arms chase the player's pose
const ARM_MAX_SPEED = 30;
const GRAB_RADIUS = 0.7;
/** Throws are exaggerated: a modest real-life swing should still send a grenade a long way. */
const THROW_BOOST = 2.1;
const THROW_MAX = 36;
/** Ticks of hand motion remembered for a throw (half a second). */
const THROW_MEMORY = 30;
export const GRENADE_FUSE = 3;
const BLAST_RADIUS = 1.7;
const MAX_HEALTH = 100;

// ---- Collision groups -------------------------------------------------------

const G_TERRAIN = 0x0001;
const G_ITEM = 0x0002;
const G_DUMMY = 0x0004;
const G_ALL = 0xffff;
const gBody = (slot: number) => 0x0010 << slot;
const gArm = (slot: number) => 0x0100 << slot;
const groups = (member: number, filter: number) => ((member << 16) | filter) >>> 0;

// ---- Public types -----------------------------------------------------------

export type ItemKind = 'grenade' | 'bat';

export interface ArmInput {
  /** Direction of the upper arm, radians, screen coordinates (0 = right, PI/2 = down). */
  upper: number;
  /** Direction of the forearm. */
  fore: number;
  /** True while the hand is closed. */
  grip: boolean;
}

/** Everything a player sends each tick. Small on purpose: this is the network message later. */
export interface WormInput {
  moveX: number;
  jump: boolean;
  /** [screen-left arm, screen-right arm] */
  arms: [ArmInput, ArmInput];
  /** Head lean, -1..1. */
  headTilt: number;
  /** Weapon pulled out when the hand closes on nothing. */
  select: ItemKind;
}

export const idleInput = (): WormInput => ({
  moveX: 0,
  jump: false,
  arms: [
    { upper: Math.PI / 2 + 0.55, fore: Math.PI / 2 + 0.25, grip: false },
    { upper: Math.PI / 2 - 0.55, fore: Math.PI / 2 - 0.25, grip: false },
  ],
  headTilt: 0,
  select: 'grenade',
});

export type SimEvent =
  | { type: 'explosion'; x: number; y: number; radius: number }
  | { type: 'hit'; x: number; y: number; damage: number; victim: string; by: string | null; kind: 'bat' | 'fist' | 'blast' }
  | { type: 'grab'; worm: string; kind: ItemKind; x: number; y: number }
  | { type: 'throw'; worm: string; kind: ItemKind; speed: number }
  | { type: 'jump'; worm: string }
  | { type: 'death'; worm: string; x: number; y: number; cause: 'water' | 'damage' }
  | { type: 'respawn'; worm: string }
  | { type: 'splash'; x: number };

export interface ArmView {
  sx: number;
  sy: number;
  ex: number;
  ey: number;
  hx: number;
  hy: number;
  angle: number;
  grip: boolean;
}

export interface WormView {
  id: string;
  name: string;
  color: number;
  slot: number;
  dummy: boolean;
  x: number;
  y: number;
  facing: 1 | -1;
  grounded: boolean;
  stunned: boolean;
  health: number;
  alive: boolean;
  headTilt: number;
  canAttack: boolean;
  arms: ArmView[];
}

export interface ItemView {
  id: number;
  kind: ItemKind;
  x: number;
  y: number;
  rot: number;
  fuse: number | null;
  heldBy: string | null;
  heldArm: number;
}

export interface Snapshot {
  tick: number;
  worms: WormView[];
  items: ItemView[];
}

export interface Arm {
  upper: RigidBody;
  fore: RigidBody;
  grip: boolean;
  held: Item | null;
}

export interface Worm {
  id: string;
  name: string;
  color: number;
  slot: number;
  dummy: boolean;
  body: RigidBody;
  collider: Collider;
  arms: Arm[];
  input: WormInput;
  prevJump: boolean;
  health: number;
  alive: boolean;
  grounded: boolean;
  facing: 1 | -1;
  stun: number;
  respawnIn: number;
  spawnX: number;
  /** Turn rules: may this worm pull out weapons, and how far may it walk from its anchor? */
  canAttack: boolean;
  moveLimit: number | null;
  anchorX: number;
}

export interface Item {
  id: number;
  kind: ItemKind;
  body: RigidBody;
  collider: Collider;
  heldBy: { worm: Worm; arm: number } | null;
  lastOwner: Worm | null;
  grace: number;
  /** Seconds until explosion; null until armed. */
  fuse: number | null;
  idle: number;
  hist: { x: number; y: number }[];
  dead: boolean;
}

type Meta =
  | { t: 'terrain' }
  | { t: 'body'; worm: Worm }
  | { t: 'arm'; worm: Worm; arm: number }
  | { t: 'item'; item: Item };

export interface SimOptions {
  seed: number;
  width?: number;
  height?: number;
  /** Sandbox mode: dead worms come back. */
  respawn?: boolean;
}

const wrapAngle = (a: number) => {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
};

/**
 * The whole game simulation. No rendering, no DOM: the same class runs in the
 * browser sandbox today and on the authoritative server later.
 */
export class Sim {
  readonly world: World;
  readonly terrain: Terrain;
  readonly width: number;
  readonly height: number;
  readonly waterY: number;
  readonly worms: Worm[] = [];
  readonly items: Item[] = [];
  tick = 0;

  private readonly R: Rapier;
  private readonly queue: EventQueue;
  private readonly meta = new Map<number, Meta>();
  private readonly chunkColliders = new Map<number, Collider>();
  private readonly preVel = new Map<number, { x: number; y: number }>();
  private readonly hitCooldown = new Map<string, number>();
  private readonly rng: () => number;
  private readonly respawn: boolean;
  private events: SimEvent[] = [];
  private nextItemId = 1;

  constructor(R: Rapier, opts: SimOptions) {
    this.R = R;
    this.width = opts.width ?? 60;
    this.height = opts.height ?? 34;
    this.waterY = waterLevel(this.height);
    this.respawn = opts.respawn ?? false;
    this.rng = makeRng(opts.seed ^ 0x9e3779b9);
    this.world = new R.World({ x: 0, y: GRAVITY });
    this.world.timestep = DT;
    this.queue = new R.EventQueue(true);
    this.terrain = new Terrain(this.width, this.height);
    generateTerrain(this.terrain, opts.seed);
    this.rebuildTerrain();
  }

  /** Free the physics world's memory. The sim cannot be used afterwards. */
  destroy() {
    this.world.free();
    this.queue.free();
  }

  // ---- Terrain ----------------------------------------------------------------

  private rebuildTerrain() {
    const R = this.R;
    for (const chunk of this.terrain.dirty) {
      const old = this.chunkColliders.get(chunk);
      if (old) {
        this.meta.delete(old.handle);
        this.world.removeCollider(old, true);
        this.chunkColliders.delete(chunk);
      }
      const segs = this.terrain.chunkSegments(chunk);
      if (segs.length === 0) continue;
      const verts = new Float32Array(segs);
      const idx = new Uint32Array(segs.length / 2);
      for (let k = 0; k < idx.length; k++) idx[k] = k;
      const col = this.world.createCollider(
        R.ColliderDesc.polyline(verts, idx)
          .setFriction(1.2)
          .setRestitution(0.1)
          .setCollisionGroups(groups(G_TERRAIN, G_ALL)),
      );
      this.chunkColliders.set(chunk, col);
      this.meta.set(col.handle, { t: 'terrain' });
    }
    this.terrain.dirty.clear();
  }

  /** A standing spot on solid ground near x, clear of the water. */
  findSpawn(x: number): { x: number; y: number } {
    for (let d = 0; d < this.width; d += 0.5) {
      for (const sx of [x + d, x - d]) {
        if (sx < 2 || sx > this.width - 2) continue;
        const sy = this.terrain.surfaceY(sx);
        if (sy !== null && sy < this.waterY - 1 && sy > 2) return { x: sx, y: sy - WORM_R - 0.15 };
      }
    }
    return { x: this.width / 2, y: 2 };
  }

  // ---- Worms ------------------------------------------------------------------

  addWorm(opts: { id: string; name: string; color: number; x: number; dummy?: boolean }): Worm {
    const R = this.R;
    const dummy = opts.dummy ?? false;
    let slot = -1;
    if (!dummy) {
      const used = new Set(this.worms.filter((w) => !w.dummy).map((w) => w.slot));
      slot = [0, 1, 2, 3].find((n) => !used.has(n)) ?? -1;
      if (slot < 0) throw new Error('Only 4 player worms are supported');
    }
    const spawn = this.findSpawn(opts.x);
    const body = this.world.createRigidBody(
      R.RigidBodyDesc.dynamic().setTranslation(spawn.x, spawn.y).lockRotations().setCcdEnabled(true).setCanSleep(false),
    );
    const member = dummy ? G_DUMMY : gBody(slot);
    const filter = dummy ? G_ALL : G_ALL & ~gArm(slot);
    const collider = this.world.createCollider(
      R.ColliderDesc.ball(WORM_R)
        .setDensity(1.5)
        // Frictionless, so walking glides over bumps; standing still is handled by pinning below.
        .setFriction(0)
        .setFrictionCombineRule(R.CoefficientCombineRule.Min)
        .setRestitution(0.1)
        .setCollisionGroups(groups(member, filter))
        .setActiveEvents(R.ActiveEvents.COLLISION_EVENTS),
      body,
    );
    const worm: Worm = {
      id: opts.id,
      name: opts.name,
      color: opts.color,
      slot,
      dummy,
      body,
      collider,
      arms: [],
      input: idleInput(),
      prevJump: false,
      health: MAX_HEALTH,
      alive: true,
      grounded: false,
      facing: 1,
      stun: 0,
      respawnIn: 0,
      spawnX: spawn.x,
      canAttack: true,
      moveLimit: null,
      anchorX: spawn.x,
    };
    this.meta.set(collider.handle, { t: 'body', worm });

    if (!dummy) {
      const armFilter = G_ALL & ~G_TERRAIN & ~gBody(slot) & ~gArm(slot);
      for (let a = 0; a < 2; a++) {
        const make = (len: number) => {
          const b = this.world.createRigidBody(
            R.RigidBodyDesc.dynamic().setTranslation(spawn.x, spawn.y).setGravityScale(0).setCanSleep(false),
          );
          const c = this.world.createCollider(
            R.ColliderDesc.capsule(len / 2 - ARM_R, ARM_R)
              .setDensity(1.2)
              .setFriction(0.4)
              .setCollisionGroups(groups(gArm(slot), armFilter))
              .setActiveEvents(R.ActiveEvents.COLLISION_EVENTS),
            b,
          );
          this.meta.set(c.handle, { t: 'arm', worm, arm: a });
          return b;
        };
        worm.arms.push({ upper: make(UPPER_LEN), fore: make(FORE_LEN), grip: false, held: null });
      }
      this.driveArms(worm, true);
    }
    this.worms.push(worm);
    return worm;
  }

  /** Take a worm out of the world entirely (a player left). */
  removeWorm(id: string) {
    const k = this.worms.findIndex((w) => w.id === id);
    if (k < 0) return;
    const w = this.worms[k];
    this.dropAll(w);
    this.meta.delete(w.collider.handle);
    for (const arm of w.arms) {
      for (const b of [arm.upper, arm.fore]) {
        for (let c = 0; c < b.numColliders(); c++) this.meta.delete(b.collider(c).handle);
        this.world.removeRigidBody(b);
      }
    }
    this.world.removeRigidBody(w.body);
    this.worms.splice(k, 1);
  }

  /** Make a worm let go of whatever it holds (its turn ended). */
  dropAll(w: Worm) {
    for (let a = 0; a < w.arms.length; a++) {
      if (w.arms[a].held) this.release(w, a);
    }
  }

  /** Knock a worm out of the match. */
  eliminate(id: string) {
    const w = this.getWorm(id);
    if (w) this.kill(w, 'damage');
  }

  /** Plain-data picture of the world: what the server sends and what the client draws. */
  snapshot(): Snapshot {
    return {
      tick: this.tick,
      worms: this.worms.map((w) => {
        const p = w.body.translation();
        return {
          id: w.id,
          name: w.name,
          color: w.color,
          slot: w.slot,
          dummy: w.dummy,
          x: p.x,
          y: p.y,
          facing: w.facing,
          grounded: w.grounded,
          stunned: w.stun > 0,
          health: w.health,
          alive: w.alive,
          headTilt: w.dummy ? 0 : w.input.headTilt,
          canAttack: w.canAttack,
          arms: w.arms.map((arm, a) => ({ ...this.armPoints(w, a), grip: arm.grip })),
        };
      }),
      items: this.items
        .filter((it) => !it.dead)
        .map((it) => {
          const p = it.body.translation();
          return {
            id: it.id,
            kind: it.kind,
            x: p.x,
            y: p.y,
            rot: it.body.rotation(),
            fuse: it.fuse,
            heldBy: it.heldBy?.worm.id ?? null,
            heldArm: it.heldBy?.arm ?? 0,
          };
        }),
    };
  }

  getWorm(id: string): Worm | undefined {
    return this.worms.find((w) => w.id === id);
  }

  setInput(id: string, input: WormInput) {
    const w = this.getWorm(id);
    if (w) w.input = input;
  }

  /** Where the arm currently is, for drawing and for grabbing. */
  armPoints(worm: Worm, a: number) {
    const p = worm.body.translation();
    const side = a === 0 ? -1 : 1;
    const arm = worm.arms[a];
    const up = arm.upper.translation();
    const ur = arm.upper.rotation() + Math.PI / 2;
    const fp = arm.fore.translation();
    const fr = arm.fore.rotation() + Math.PI / 2;
    return {
      sx: p.x + side * SHOULDER_X,
      sy: p.y + SHOULDER_Y,
      ex: up.x + (Math.cos(ur) * UPPER_LEN) / 2,
      ey: up.y + (Math.sin(ur) * UPPER_LEN) / 2,
      hx: fp.x + (Math.cos(fr) * FORE_LEN) / 2,
      hy: fp.y + (Math.sin(fr) * FORE_LEN) / 2,
      angle: fr,
    };
  }

  private drive(body: RigidBody, tx: number, ty: number, rot: number, base: { x: number; y: number }, snap: boolean, gain = ARM_GAIN, max = ARM_MAX_SPEED) {
    const pos = body.translation();
    const dx = tx - pos.x;
    const dy = ty - pos.y;
    if (snap || dx * dx + dy * dy > 4) {
      body.setTranslation({ x: tx, y: ty }, true);
      body.setRotation(rot, true);
      body.setLinvel(base, true);
      body.setAngvel(0, true);
      return;
    }
    let vx = dx * gain;
    let vy = dy * gain;
    const sp = Math.hypot(vx, vy);
    if (sp > max) {
      vx *= max / sp;
      vy *= max / sp;
    }
    body.setLinvel({ x: base.x + vx, y: base.y + vy }, true);
    const da = wrapAngle(rot - body.rotation());
    body.setAngvel(Math.max(-40, Math.min(40, da * gain)), true);
  }

  private driveArms(worm: Worm, snap = false) {
    const p = worm.body.translation();
    const v = worm.body.linvel();
    for (let a = 0; a < worm.arms.length; a++) {
      const arm = worm.arms[a];
      const inp = worm.input.arms[a];
      const side = a === 0 ? -1 : 1;
      const sx = p.x + side * SHOULDER_X;
      const sy = p.y + SHOULDER_Y;
      const ux = Math.cos(inp.upper);
      const uy = Math.sin(inp.upper);
      const fx = Math.cos(inp.fore);
      const fy = Math.sin(inp.fore);
      // Capsules run along their local Y axis, hence the quarter turn.
      this.drive(arm.upper, sx + (ux * UPPER_LEN) / 2, sy + (uy * UPPER_LEN) / 2, inp.upper - Math.PI / 2, v, snap);
      const ex = sx + ux * UPPER_LEN;
      const ey = sy + uy * UPPER_LEN;
      this.drive(arm.fore, ex + (fx * FORE_LEN) / 2, ey + (fy * FORE_LEN) / 2, inp.fore - Math.PI / 2, v, snap);
    }
  }

  private isGrounded(worm: Worm): { grounded: boolean; slopeOk: boolean } {
    const R = this.R;
    const p = worm.body.translation();
    const filter = groups(G_ALL, G_TERRAIN | G_DUMMY | 0x00f0);
    let grounded = false;
    let slopeOk = false;
    for (const ox of [-0.25, 0, 0.25]) {
      const ray = new R.Ray({ x: p.x + ox, y: p.y }, { x: 0, y: 1 });
      const hit = this.world.castRayAndGetNormal(ray, WORM_R + 0.18, false, undefined, filter, undefined, worm.body);
      if (hit) {
        grounded = true;
        // Polyline normals can face either way; only steepness matters.
        if (Math.abs(hit.normal.y) > 0.6) slopeOk = true;
      }
    }
    return { grounded, slopeOk };
  }

  private updateWorm(worm: Worm) {
    if (!worm.alive) return;
    const inp = worm.input;
    const body = worm.body;
    const v = body.linvel();
    const p = body.translation();
    const { grounded, slopeOk } = this.isGrounded(worm);
    worm.grounded = grounded;
    if (worm.stun > 0) worm.stun -= DT;

    let moveX = worm.dummy ? 0 : Math.sign(inp.moveX);
    if (worm.moveLimit !== null && moveX !== 0) {
      const next = p.x + moveX * 0.05;
      if (Math.abs(next - worm.anchorX) > worm.moveLimit) moveX = 0;
    }
    if (moveX !== 0) worm.facing = moveX > 0 ? 1 : -1;

    let vx = v.x;
    let vy = v.y;
    const canControl = worm.stun <= 0;
    if (canControl && moveX !== 0) {
      if (grounded && slopeOk) {
        vx = moveX * WALK_SPEED;
      } else if (!grounded && Math.abs(vx) < WALK_SPEED) {
        vx += moveX * 10 * DT;
      }
    }
    const jumpPressed = inp.jump && !worm.prevJump;
    worm.prevJump = inp.jump;
    let jumped = false;
    if (canControl && !worm.dummy && jumpPressed && grounded) {
      vy = -JUMP_SPEED;
      if (moveX !== 0) vx = moveX * WALK_SPEED * 1.2;
      jumped = true;
      this.events.push({ type: 'jump', worm: worm.id });
    }
    // Stand still on slopes instead of sliding: brake, then plant the feet.
    const resting = grounded && slopeOk && moveX === 0 && canControl && !jumped;
    const planted = resting && Math.hypot(vx, vy) < 2;
    body.setLinearDamping(resting ? 14 : 0);
    body.setGravityScale(planted ? 0 : 1, true);
    if (planted) {
      vx = 0;
      vy = 0;
    }
    if (vx !== v.x || vy !== v.y) body.setLinvel({ x: vx, y: vy }, true);

    if (worm.dummy) return;
    this.driveArms(worm);

    for (let a = 0; a < 2; a++) {
      const arm = worm.arms[a];
      const want = inp.arms[a].grip;
      if (want && !arm.grip) this.tryGrab(worm, a);
      else if (!want && arm.grip) this.release(worm, a);
      arm.grip = want;
    }
  }

  // ---- Items ------------------------------------------------------------------

  spawnItem(kind: ItemKind, x: number, y: number): Item {
    const R = this.R;
    const body = this.world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(x, y).setCcdEnabled(true));
    const desc =
      kind === 'grenade'
        ? R.ColliderDesc.ball(GRENADE_R).setDensity(2).setRestitution(0.45).setFriction(0.7)
        : R.ColliderDesc.capsule(BAT_LEN / 2 - BAT_R, BAT_R).setDensity(1.6).setRestitution(0.2).setFriction(0.6);
    const collider = this.world.createCollider(
      desc.setCollisionGroups(groups(G_ITEM, G_ALL)).setActiveEvents(R.ActiveEvents.COLLISION_EVENTS),
      body,
    );
    const item: Item = {
      id: this.nextItemId++,
      kind,
      body,
      collider,
      heldBy: null,
      lastOwner: null,
      grace: 0,
      fuse: null,
      idle: 0,
      hist: [],
      dead: false,
    };
    this.meta.set(collider.handle, { t: 'item', item });
    this.items.push(item);
    return item;
  }

  private setItemGroups(item: Item) {
    let filter = G_ALL;
    const owner = item.heldBy?.worm ?? (item.grace > 0 ? item.lastOwner : null);
    if (owner) filter &= ~gBody(owner.slot) & ~gArm(owner.slot);
    if (item.heldBy) filter &= ~G_TERRAIN;
    item.collider.setCollisionGroups(groups(G_ITEM, filter));
  }

  private tryGrab(worm: Worm, a: number) {
    const arm = worm.arms[a];
    if (arm.held) return;
    const tip = this.armPoints(worm, a);
    let best: Item | null = null;
    let bestD = GRAB_RADIUS;
    for (const it of this.items) {
      if (it.dead || it.heldBy) continue;
      const p = it.body.translation();
      // Long items can be grabbed anywhere along their length; near enough is good enough.
      const reach = it.kind === 'bat' ? BAT_LEN / 2 : 0;
      const d = Math.max(0, Math.hypot(p.x - tip.hx, p.y - tip.hy) - reach);
      if (d < bestD) {
        bestD = d;
        best = it;
      }
    }
    if (!best) {
      if (!worm.canAttack) return;
      best = this.spawnItem(worm.input.select, tip.hx, tip.hy);
    }
    best.heldBy = { worm, arm: a };
    best.lastOwner = worm;
    best.fuse = null;
    best.idle = 0;
    best.hist = [];
    best.body.setGravityScale(0, true);
    this.setItemGroups(best);
    arm.held = best;
    this.driveHeld(best, true);
    this.events.push({ type: 'grab', worm: worm.id, kind: best.kind, x: tip.hx, y: tip.hy });
  }

  private release(worm: Worm, a: number) {
    const arm = worm.arms[a];
    const item = arm.held;
    if (!item) return;
    arm.held = null;
    item.heldBy = null;
    item.grace = 0.3;
    item.body.setGravityScale(1, true);
    // Hand tracking often notices the open hand late, so throw with the fastest
    // motion from the last half second rather than the speed at this instant.
    const h = item.hist;
    let bx = 0;
    let by = 0;
    let bs = 0;
    for (let k = 3; k < h.length; k++) {
      const vx = (h[k].x - h[k - 3].x) / (3 * DT);
      const vy = (h[k].y - h[k - 3].y) / (3 * DT);
      const s = Math.hypot(vx, vy);
      if (s > bs) {
        bs = s;
        bx = vx;
        by = vy;
      }
    }
    // A very quick grab-and-fling leaves too little history: fall back to how the item is moving now.
    const cur = item.body.linvel();
    const cs = Math.hypot(cur.x, cur.y);
    if (cs > bs) {
      bs = cs;
      bx = cur.x;
      by = cur.y;
    }
    let speed = bs * THROW_BOOST;
    if (speed > THROW_MAX) speed = THROW_MAX;
    if (bs > 0.01) item.body.setLinvel({ x: (bx / bs) * speed, y: (by / bs) * speed }, true);
    // Never drop things inside solid ground: the terrain is a hollow shell.
    const p = item.body.translation();
    if (this.terrain.isSolidAt(p.x, p.y)) {
      const wp = worm.body.translation();
      item.body.setTranslation({ x: wp.x, y: wp.y - 0.2 }, true);
    }
    if (item.kind === 'grenade') item.fuse = GRENADE_FUSE;
    this.setItemGroups(item);
    this.events.push({ type: 'throw', worm: worm.id, kind: item.kind, speed });
  }

  private driveHeld(item: Item, snap = false) {
    const h = item.heldBy;
    if (!h) return;
    const tip = this.armPoints(h.worm, h.arm);
    const base = h.worm.body.linvel();
    if (item.kind === 'bat') {
      const off = BAT_LEN / 2 - 0.12;
      this.drive(item.body, tip.hx + Math.cos(tip.angle) * off, tip.hy + Math.sin(tip.angle) * off, tip.angle - Math.PI / 2, base, snap, 40, 45);
    } else {
      this.drive(item.body, tip.hx, tip.hy, item.body.rotation(), base, snap, 40, 45);
    }
  }

  private removeItem(item: Item) {
    if (item.dead) return;
    item.dead = true;
    if (item.heldBy) {
      item.heldBy.worm.arms[item.heldBy.arm].held = null;
      item.heldBy = null;
    }
    this.meta.delete(item.collider.handle);
    this.world.removeRigidBody(item.body);
  }

  // ---- Damage -----------------------------------------------------------------

  explode(x: number, y: number, radius: number, by: Worm | null = null, damage = 50) {
    this.terrain.carveCircle(x, y, radius);
    this.events.push({ type: 'explosion', x, y, radius });
    const reach = radius * 2.3;
    for (const w of this.worms) {
      if (!w.alive) continue;
      const p = w.body.translation();
      const d = Math.hypot(p.x - x, p.y - y);
      if (d > reach) continue;
      const f = 1 - d / reach;
      let nx = d > 0.01 ? (p.x - x) / d : 0;
      let ny = d > 0.01 ? (p.y - y) / d : -1;
      ny -= 0.5; // blasts always lob things upward a bit
      const n = Math.hypot(nx, ny) || 1;
      nx /= n;
      ny /= n;
      const m = w.body.mass();
      w.body.setLinearDamping(0);
      w.body.setGravityScale(1, true);
      w.body.applyImpulse({ x: nx * m * 17 * f, y: ny * m * 17 * f }, true);
      w.stun = 1;
      this.damage(w, damage * f, by, 'blast');
    }
    for (const it of this.items) {
      if (it.dead || it.heldBy) continue;
      const p = it.body.translation();
      const d = Math.hypot(p.x - x, p.y - y);
      if (d > reach || d < 0.01) continue;
      const f = 1 - d / reach;
      const m = it.body.mass();
      it.body.applyImpulse({ x: ((p.x - x) / d) * m * 14 * f, y: ((p.y - y) / d - 0.4) * m * 14 * f }, true);
    }
  }

  private damage(w: Worm, amount: number, by: Worm | null, kind: 'bat' | 'fist' | 'blast') {
    const dmg = Math.round(amount);
    if (dmg <= 0 || !w.alive) return;
    const p = w.body.translation();
    w.health = Math.max(0, w.health - dmg);
    this.events.push({ type: 'hit', x: p.x, y: p.y - WORM_R, damage: dmg, victim: w.id, by: by?.id ?? null, kind });
  }

  private kill(w: Worm, cause: 'water' | 'damage') {
    if (!w.alive) return;
    const p = w.body.translation();
    w.alive = false;
    w.health = 0;
    w.respawnIn = w.dummy ? 2.5 : 2;
    for (let a = 0; a < w.arms.length; a++) {
      if (w.arms[a].held) this.release(w, a);
      w.arms[a].grip = false;
      w.arms[a].upper.setEnabled(false);
      w.arms[a].fore.setEnabled(false);
    }
    w.body.setEnabled(false);
    this.events.push({ type: 'death', worm: w.id, x: p.x, y: p.y, cause });
    if (cause === 'water') this.events.push({ type: 'splash', x: p.x });
    else this.explode(p.x, p.y, 1.1, null, 25);
  }

  private revive(w: Worm) {
    const x = w.dummy ? 8 + this.rng() * (this.width - 16) : w.spawnX;
    const s = this.findSpawn(x);
    w.body.setEnabled(true);
    w.body.setTranslation(s, true);
    w.body.setLinvel({ x: 0, y: 0 }, true);
    for (const arm of w.arms) {
      arm.upper.setEnabled(true);
      arm.fore.setEnabled(true);
    }
    w.alive = true;
    w.health = MAX_HEALTH;
    w.stun = 0;
    w.anchorX = s.x;
    if (w.arms.length) this.driveArms(w, true);
    this.events.push({ type: 'respawn', worm: w.id });
  }

  private handleCollision(h1: number, h2: number) {
    const a = this.meta.get(h1);
    const b = this.meta.get(h2);
    if (!a || !b) return;
    this.tryHit(a, b);
    this.tryHit(b, a);
  }

  private tryHit(hitter: Meta, target: Meta) {
    if (target.t !== 'body' || !target.worm.alive) return;
    let owner: Worm | null;
    let body: RigidBody;
    let kind: 'bat' | 'fist';
    if (hitter.t === 'arm') {
      owner = hitter.worm;
      body = hitter.worm.arms[hitter.arm].fore;
      kind = 'fist';
    } else if (hitter.t === 'item' && hitter.item.kind === 'bat' && !hitter.item.dead) {
      owner = hitter.item.heldBy?.worm ?? hitter.item.lastOwner;
      body = hitter.item.body;
      kind = 'bat';
    } else return;
    const victim = target.worm;
    if (owner === victim) return;
    const key = `${body.handle}:${victim.id}`;
    if ((this.hitCooldown.get(key) ?? -999) > this.tick - 24) return;
    const hv = this.preVel.get(body.handle);
    const vv = this.preVel.get(victim.body.handle);
    if (!hv || !vv) return;
    const rx = hv.x - vv.x;
    const ry = hv.y - vv.y;
    const rel = Math.hypot(rx, ry);
    const threshold = kind === 'bat' ? 4 : 6;
    if (rel < threshold) return;
    this.hitCooldown.set(key, this.tick);
    const dmg = kind === 'bat' ? Math.min(35, 6 + (rel - threshold) * 2) : Math.min(12, 2 + (rel - threshold) * 0.8);
    const m = victim.body.mass();
    const push = kind === 'bat' ? 0.75 : 0.3;
    let nx = rx / rel;
    let ny = ry / rel - (kind === 'bat' ? 0.45 : 0.2);
    const n = Math.hypot(nx, ny) || 1;
    nx /= n;
    ny /= n;
    victim.body.setLinearDamping(0);
    victim.body.setGravityScale(1, true);
    victim.body.applyImpulse({ x: nx * m * rel * push, y: ny * m * rel * push }, true);
    victim.stun = 0.8;
    this.damage(victim, dmg, owner, kind);
  }

  // ---- Step -------------------------------------------------------------------

  /** Advance one fixed tick and return what happened. */
  step(): SimEvent[] {
    this.events = [];
    this.tick++;

    for (const w of this.worms) this.updateWorm(w);
    for (const it of this.items) if (!it.dead && it.heldBy) this.driveHeld(it);

    this.preVel.clear();
    for (const w of this.worms) {
      if (!w.alive) continue;
      const v = w.body.linvel();
      this.preVel.set(w.body.handle, { x: v.x, y: v.y });
      for (const arm of w.arms) {
        const av = arm.fore.linvel();
        this.preVel.set(arm.fore.handle, { x: av.x, y: av.y });
      }
    }
    for (const it of this.items) {
      if (it.dead) continue;
      const v = it.body.linvel();
      this.preVel.set(it.body.handle, { x: v.x, y: v.y });
    }

    this.world.step(this.queue);
    this.queue.drainCollisionEvents((h1, h2, started) => {
      if (started) this.handleCollision(h1, h2);
    });

    for (const it of this.items) {
      if (it.dead) continue;
      const p = it.body.translation();
      if (it.heldBy) {
        it.hist.push({ x: p.x, y: p.y });
        if (it.hist.length > THROW_MEMORY) it.hist.shift();
      } else {
        if (it.grace > 0) {
          it.grace -= DT;
          if (it.grace <= 0) this.setItemGroups(it);
        }
        if (it.fuse !== null) {
          it.fuse -= DT;
          if (it.fuse <= 0) {
            const owner = it.lastOwner;
            this.removeItem(it);
            this.explode(p.x, p.y, BLAST_RADIUS, owner);
            continue;
          }
        } else {
          it.idle += DT;
          if (it.idle > 8) this.removeItem(it);
        }
        if (p.y > this.waterY + 0.3 || p.x < -5 || p.x > this.width + 5) {
          this.events.push({ type: 'splash', x: p.x });
          this.removeItem(it);
        }
      }
    }
    for (let k = this.items.length - 1; k >= 0; k--) if (this.items[k].dead) this.items.splice(k, 1);

    for (const w of this.worms) {
      if (w.alive) {
        const p = w.body.translation();
        if (p.y > this.waterY + 0.2 || p.x < -5 || p.x > this.width + 5) this.kill(w, 'water');
        else if (w.health <= 0) this.kill(w, 'damage');
      } else if (this.respawn) {
        w.respawnIn -= DT;
        if (w.respawnIn <= 0) this.revive(w);
      }
    }

    if (this.terrain.dirty.size) this.rebuildTerrain();
    return this.events;
  }
}
