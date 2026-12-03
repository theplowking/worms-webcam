import { Hud } from './hud.ts';
import { PoseTracker } from './pose.ts';
import { Sfx } from './sfx.ts';

// One of each for the whole page: they outlive scene changes (new island, joining a room).
export const tracker = new PoseTracker();
export const hud = new Hud(tracker);
export const sfx = new Sfx();
window.addEventListener('pointerdown', () => sfx.unlock());
window.addEventListener('keydown', () => sfx.unlock());
(window as unknown as { tracker: PoseTracker }).tracker = tracker;

/** Developer option: add ?mouse=1 to the address to drive an arm with the mouse when there is no camera. */
export const MOUSE_ARMS = new URLSearchParams(location.search).get('mouse') === '1';
