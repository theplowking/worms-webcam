import { FORE_LEN, SHOULDER_X, SHOULDER_Y, UPPER_LEN, type ArmInput } from '@wrigglers/sim';

const IDLE: [ArmInput, ArmInput] = [
  { upper: Math.PI / 2 + 0.55, fore: Math.PI / 2 + 0.25, grip: false },
  { upper: Math.PI / 2 - 0.55, fore: Math.PI / 2 - 0.25, grip: false },
];

/**
 * Fallback for playing without a webcam: the arm nearest the mouse reaches
 * for it, and holding the button closes that hand.
 */
export class MouseArms {
  private active = 1;

  get(wormX: number, wormY: number, mouseX: number, mouseY: number, down: boolean): [ArmInput, ArmInput] {
    // Do not swap arms mid-swing, or the grenade would be dropped.
    if (!down) {
      if (mouseX < wormX - 0.15) this.active = 0;
      else if (mouseX > wormX + 0.15) this.active = 1;
    }
    const a = this.active;
    const side = a === 0 ? -1 : 1;
    const sx = wormX + side * SHOULDER_X;
    const sy = wormY + SHOULDER_Y;
    let tx = mouseX - sx;
    let ty = mouseY - sy;
    const reach = UPPER_LEN + FORE_LEN - 0.02;
    let d = Math.hypot(tx, ty);
    if (d > reach) {
      tx *= reach / d;
      ty *= reach / d;
      d = reach;
    }
    d = Math.max(d, 0.08);
    // Two-bone reach: bend the elbow outward and down, like a person would.
    const base = Math.atan2(ty, tx);
    const cos = Math.max(-1, Math.min(1, (UPPER_LEN * UPPER_LEN + d * d - FORE_LEN * FORE_LEN) / (2 * UPPER_LEN * d)));
    const bend = Math.acos(cos);
    const upper = base + bend * side;
    const ex = Math.cos(upper) * UPPER_LEN;
    const ey = Math.sin(upper) * UPPER_LEN;
    const fore = Math.atan2(ty - ey, tx - ex);
    const out: [ArmInput, ArmInput] = [{ ...IDLE[0] }, { ...IDLE[1] }];
    out[a] = { upper, fore, grip: down };
    return out;
  }
}
