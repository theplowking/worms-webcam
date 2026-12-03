import type { ItemKind } from '@wrigglers/sim';
import type { PoseTracker } from './pose.ts';

const STEPS = [
  { id: 'walk', text: 'Walk with ← and →' },
  { id: 'jump', text: 'Jump with ↑ or Space' },
  { id: 'grab', text: 'Hold a fist for half a second to pull out a grenade' },
  { id: 'throw', text: 'Swing your arm and open your hand to throw it' },
  { id: 'blast', text: 'Catch a training dummy in a blast' },
  { id: 'bat', text: 'Press 2, hold a fist for the bat and whack a dummy' },
] as const;

const WEBCAM_KEY = 'wrigglers.webcamOn';
const NAME_KEY = 'wrigglers.name';

export interface PlayerRow {
  id: string;
  name: string;
  color: number;
  health: number;
  alive: boolean;
  active: boolean;
  me: boolean;
}

export type StepId = (typeof STEPS)[number]['id'];

/** The HTML panels around the game: tutorial checklist, weapon chips and webcam preview. */
export class Hud {
  private done = new Set<StepId>();
  private stepEls = new Map<StepId, HTMLLIElement>();
  private hint = document.getElementById('tutorialHint')!;
  private chips = Array.from(document.querySelectorAll<HTMLElement>('#weapons .chip'));
  onSelect: (kind: ItemKind) => void = () => {};
  onComplete: () => void = () => {};

  constructor(private tracker: PoseTracker) {
    const list = document.getElementById('steps')!;
    for (const s of STEPS) {
      const li = document.createElement('li');
      li.textContent = s.text;
      list.appendChild(li);
      this.stepEls.set(s.id, li);
    }
    this.renderSteps();
    for (const chip of this.chips) {
      chip.style.cursor = 'pointer';
      chip.addEventListener('click', () => this.onSelect(chip.dataset.kind as ItemKind));
    }
    const btn = document.getElementById('camBtn') as HTMLButtonElement;
    const video = document.getElementById('camVideo') as HTMLVideoElement;
    const overlay = document.getElementById('camOverlay') as HTMLCanvasElement;
    const start = () => void this.tracker.start(video, overlay, () => this.renderCam());
    btn.addEventListener('click', () => {
      start();
      btn.blur();
    });
    // Players who have turned the webcam on before get it straight away next time:
    // either we remembered it, or the browser already holds camera permission for this site.
    if (this.remembered()) start();
    else {
      navigator.permissions
        ?.query({ name: 'camera' as PermissionName })
        .then((p) => {
          if (p.state === 'granted') start();
        })
        .catch(() => {
          // Browser does not expose camera permission; the button still works.
        });
    }
  }

  private remembered(): boolean {
    try {
      return localStorage.getItem(WEBCAM_KEY) === '1';
    } catch {
      return false;
    }
  }

  private renderCam() {
    const t = this.tracker;
    if (t.status === 'on') {
      try {
        localStorage.setItem(WEBCAM_KEY, '1');
      } catch {
        // Private windows may refuse storage; the button still works.
      }
    }
    const view = document.getElementById('camView')!;
    const btn = document.getElementById('camBtn') as HTMLButtonElement;
    const status = document.getElementById('camStatus')!;
    view.style.display = t.status === 'loading' || t.status === 'on' ? 'block' : 'none';
    btn.style.display = t.status === 'on' ? 'none' : 'block';
    btn.disabled = t.status === 'loading';
    btn.textContent = t.status === 'loading' ? 'Starting…' : t.status === 'error' ? 'Try the webcam again' : 'Turn on webcam control';
    status.textContent = t.message;
  }

  // ---- Mode ---------------------------------------------------------------

  /** Which panels are on screen: menu, practice island or an online game. */
  setMode(mode: 'menu' | 'sandbox' | 'online') {
    const show = (id: string, on: boolean, display = 'block') => (document.getElementById(id)!.style.display = on ? display : 'none');
    show('menu', mode === 'menu');
    show('tutorial', mode === 'sandbox');
    show('match', mode === 'online');
    show('turn', false);
    show('weapons', mode !== 'menu', 'flex');
    show('cam', mode !== 'menu');
    show('help', mode !== 'menu');
    show('helpSandbox', mode === 'sandbox', 'inline');
    if (mode !== 'online') this.setBanner('');
  }

  // ---- Menu ---------------------------------------------------------------

  /** Wire up the front menu. `roomId` is set when the player arrived by invite link. */
  initMenu(roomId: string | null, handlers: { create: (name: string) => void; join: (name: string) => void; practice: () => void }) {
    const input = document.getElementById('nameInput') as HTMLInputElement;
    try {
      input.value = localStorage.getItem(NAME_KEY) ?? '';
    } catch {
      // No storage: start with an empty name.
    }
    const name = () => {
      const n = input.value.trim() || 'Grub';
      try {
        localStorage.setItem(NAME_KEY, n);
      } catch {
        // Fine, just not remembered.
      }
      return n;
    };
    const join = document.getElementById('joinBtn') as HTMLButtonElement;
    const create = document.getElementById('createBtn') as HTMLButtonElement;
    join.style.display = roomId ? 'block' : 'none';
    if (roomId) {
      join.textContent = `Join room ${roomId}`;
      create.classList.add('secondary');
      create.textContent = 'Create a different room';
    }
    join.addEventListener('click', () => handlers.join(name()));
    create.addEventListener('click', () => handlers.create(name()));
    document.getElementById('practiceBtn')!.addEventListener('click', () => handlers.practice());
    // Typing a name must not also walk the worm or pick weapons.
    for (const type of ['keydown', 'keyup'] as const) input.addEventListener(type, (e) => e.stopPropagation());
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') (roomId ? join : create).click();
    });
  }

  setMenuBusy(busy: boolean, error = '') {
    for (const id of ['joinBtn', 'createBtn', 'practiceBtn']) (document.getElementById(id) as HTMLButtonElement).disabled = busy;
    document.getElementById('menuError')!.textContent = error;
  }

  // ---- Online game panel --------------------------------------------------

  onStart: () => void = () => {};
  private matchKey = '';
  private matchWired = false;

  /** Player list and the main button for the current phase. */
  setMatch(players: PlayerRow[], phase: 'lobby' | 'playing' | 'ended', link: string) {
    if (!this.matchWired) {
      this.matchWired = true;
      document.getElementById('startBtn')!.addEventListener('click', () => this.onStart());
      const copy = document.getElementById('copyBtn') as HTMLButtonElement;
      copy.addEventListener('click', () => {
        void navigator.clipboard?.writeText(copy.dataset.link ?? '').then(() => {
          copy.textContent = 'Link copied';
          setTimeout(() => (copy.textContent = 'Copy invite link'), 1500);
        });
      });
    }
    const key = JSON.stringify([players, phase, link]);
    if (key === this.matchKey) return;
    this.matchKey = key;
    const list = document.getElementById('players')!;
    list.textContent = '';
    for (const p of players) {
      const row = document.createElement('div');
      row.className = `row${p.alive ? '' : ' dead'}${p.active ? ' active' : ''}`;
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.background = `#${p.color.toString(16).padStart(6, '0')}`;
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = `${p.name}${p.me ? ' (you)' : ''}${p.active ? ' ◀' : ''}`;
      const hp = document.createElement('span');
      hp.className = 'hp';
      hp.textContent = p.alive ? String(p.health) : 'out';
      row.append(dot, name, hp);
      list.appendChild(row);
    }
    const start = document.getElementById('startBtn') as HTMLButtonElement;
    start.style.display = phase === 'playing' ? 'none' : 'block';
    start.textContent = phase === 'ended' ? 'Play again' : players.length < 2 ? 'Start solo (or wait for others)' : 'Start game';
    const copy = document.getElementById('copyBtn') as HTMLButtonElement;
    copy.dataset.link = link;
  }

  private turnKey = '';
  /** The big line at the top: whose turn, time left, or who won. */
  setTurn(text: string, mine: boolean) {
    const key = `${text}|${mine}`;
    if (key === this.turnKey) return;
    this.turnKey = key;
    const el = document.getElementById('turn')!;
    el.textContent = text;
    el.style.display = text ? 'block' : 'none';
    el.classList.toggle('mine', mine);
  }

  // ---- Shared -------------------------------------------------------------

  private bannerText = '';
  /** Big red notice at the top of the screen; empty string hides it. */
  setBanner(text: string) {
    if (text === this.bannerText) return;
    this.bannerText = text;
    const el = document.getElementById('banner')!;
    el.textContent = text;
    el.style.display = text ? 'block' : 'none';
    const cam = document.getElementById('camWarn')!;
    cam.textContent = this.tracker.warningShort;
    cam.style.display = text ? 'block' : 'none';
  }

  setWeapon(kind: ItemKind) {
    for (const chip of this.chips) chip.classList.toggle('active', chip.dataset.kind === kind);
  }

  complete(id: StepId) {
    if (this.done.has(id)) return;
    this.done.add(id);
    this.renderSteps();
    if (this.done.size === STEPS.length) this.onComplete();
  }

  isDone(id: StepId) {
    return this.done.has(id);
  }

  private renderSteps() {
    let current: StepId | null = null;
    for (const s of STEPS) {
      const el = this.stepEls.get(s.id)!;
      const done = this.done.has(s.id);
      if (!done && current === null) current = s.id;
      el.className = done ? 'done' : current === s.id ? 'current' : '';
    }
    this.hint.textContent =
      current === null
        ? 'Training complete. The island is yours: blow it to bits, or press R for a new one.'
        : 'Steps can be done in any order.';
  }
}
