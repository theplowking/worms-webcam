import type { GestureRecognizer, PoseLandmarker } from '@mediapipe/tasks-vision';
import type { ArmInput } from '@wrigglers/sim';

const MP_VERSION = '1.2.3';
const WASM_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}/wasm`;
const POSE_MODEL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';
const GESTURE_MODEL = 'https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task';

// ---- Grip tuning --------------------------------------------------------------
/** A fist must be held this long before the weapon appears in the hand. */
const HOLD_TO_GRAB_MS = 500;
/** While charging a grab, the fist may go unseen this long without starting over. */
const CHARGE_GRACE_MS = 250;
/** Frames in a row an open palm must be seen before the hand lets go. */
const OPEN_FRAMES = 2;
/** Give up a grip after this long with no sight of the hand at all. */
const LOST_HAND_MS = 4000;
/** Arm reach from the shoulder, in shoulder widths, that should fit inside the picture. */
const REACH = 1.7;
/** Keep using the last pose for this long if the player drops out of view. */
const LOST_POSE_MS = 1500;

export interface PoseOutput {
  arms: [ArmInput, ArmInput];
  headTilt: number;
}

/** One Euro filter: smooth when still, responsive when moving fast. */
class OneEuro {
  private x: number | null = null;
  private dx = 0;
  constructor(private minCutoff = 1.7, private beta = 4, private dCutoff = 1) {}
  private static alpha(cutoff: number, dt: number) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }
  next(v: number, dt: number): number {
    if (this.x === null) {
      this.x = v;
      return v;
    }
    const rawD = (v - this.x) / dt;
    this.dx += OneEuro.alpha(this.dCutoff, dt) * (rawD - this.dx);
    const a = OneEuro.alpha(this.minCutoff + this.beta * Math.abs(this.dx), dt);
    this.x += a * (v - this.x);
    return this.x;
  }
  reset() {
    this.x = null;
    this.dx = 0;
  }
}

interface Pt {
  x: number;
  y: number;
}

type HandLook = 'fist' | 'open' | 'unsure' | 'lost';

const IDLE: [ArmInput, ArmInput] = [
  { upper: Math.PI / 2 + 0.55, fore: Math.PI / 2 + 0.25, grip: false },
  { upper: Math.PI / 2 - 0.55, fore: Math.PI / 2 - 0.25, grip: false },
];

/**
 * Webcam to worm controls. Finds shoulders, elbows, wrists and hands with
 * MediaPipe, and turns them into four arm angles and two open/closed hands.
 * Everything is mirrored so the preview behaves like a mirror.
 *
 * Grip is deliberately sticky: hold a fist for half a second to grab, and the
 * hand then stays closed through blur and lost tracking until a clearly open
 * palm is seen.
 */
export class PoseTracker {
  status: 'off' | 'loading' | 'on' | 'error' = 'off';
  message = '';
  /** Latest result; null when nobody has been in view for a while. */
  output: PoseOutput | null = null;
  fps = 0;
  /** Per arm, 0..1: how far through the hold-to-grab a closing fist is. 1 while holding. */
  charge: [number, number] = [0, 0];
  /** Advice for the player about where they are standing; empty when all is well. */
  warning = '';
  /** The same advice in a few words, for the webcam preview. */
  warningShort = '';
  /** Per arm: what the camera currently sees. */
  look: HandLook[] = ['lost', 'lost'];

  private pose: PoseLandmarker | null = null;
  private hands: GestureRecognizer | null = null;
  private video!: HTMLVideoElement;
  private overlay!: HTMLCanvasElement;
  private lastVideoTime = -1;
  private lastT = 0;
  private poseSeenAt = 0;
  // Filters for nose + shoulders, elbows, wrists (x and y each).
  private filters = Array.from({ length: 14 }, () => new OneEuro());
  private armAngles: [ArmInput, ArmInput] = [{ ...IDLE[0] }, { ...IDLE[1] }];
  private grip = [false, false];
  private openRun = [0, 0];
  private closedSince = [0, 0];
  private fistSeenAt = [0, 0];
  private handSeenAt = [0, 0];
  private warnWant = '';
  private warnSince = 0;

  async start(video: HTMLVideoElement, overlay: HTMLCanvasElement, onStatus: () => void) {
    if (this.status === 'loading' || this.status === 'on') return;
    this.video = video;
    this.overlay = overlay;
    this.status = 'loading';
    this.message = 'Asking for the camera…';
    onStatus();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 640, height: 480, facingMode: 'user', frameRate: { ideal: 30 } },
        audio: false,
      });
      video.srcObject = stream;
      await video.play();
      this.message = 'Loading the pose model (a few MB, first time only)…';
      onStatus();
      await this.loadModels();
      this.status = 'on';
      this.message = 'Keep shoulders and hands in view. Hold a fist for half a second to pull out a weapon. Swing and open your hand to throw.';
      onStatus();
      this.loop();
    } catch (err) {
      this.status = 'error';
      const name = (err as Error)?.name;
      this.message =
        name === 'NotAllowedError'
          ? 'Camera permission was blocked. Allow it in the browser and try again.'
          : name === 'NotFoundError'
            ? 'No camera found. The game needs a webcam to move your arms.'
            : `Could not start webcam control (${(err as Error)?.message ?? err}).`;
      onStatus();
    }
  }

  /** Download and start the pose and hand-gesture models. */
  async loadModels() {
    const vision = await import('@mediapipe/tasks-vision');
    const fileset = await vision.FilesetResolver.forVisionTasks(WASM_URL);
    this.pose = await vision.PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: POSE_MODEL, delegate: 'GPU' },
      runningMode: 'VIDEO',
      numPoses: 1,
    });
    this.hands = await vision.GestureRecognizer.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: GESTURE_MODEL, delegate: 'GPU' },
      runningMode: 'VIDEO',
      numHands: 2,
    });
  }

  /** Run both models on any image source once. Used to check the models work without a camera. */
  detectOnce(source: TexImageSource) {
    const now = performance.now();
    const pose = this.pose!.detectForVideo(source, now);
    const hands = this.hands!.recognizeForVideo(source, now);
    return { poses: pose.landmarks.length, hands: hands.landmarks.length };
  }

  private loop = () => {
    if (this.status !== 'on') return;
    requestAnimationFrame(this.loop);
    const v = this.video;
    if (v.readyState < 2 || v.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = v.currentTime;
    const now = performance.now();
    const dt = this.lastT ? Math.min(0.2, (now - this.lastT) / 1000) : 1 / 30;
    this.lastT = now;
    this.fps += (1 / dt - this.fps) * 0.1;
    const poseRes = this.pose!.detectForVideo(v, now);
    const handRes = this.hands!.recognizeForVideo(v, now);
    const gestures = handRes.gestures.map((g) => g[0]?.categoryName ?? 'None');
    this.process(poseRes.landmarks[0], handRes.landmarks, gestures, dt, now);
  };

  /** What does this hand look like right now? Classifier first, finger geometry as a second opinion. */
  private static classify(hand: Pt[], gesture: string): HandLook {
    const palm = Math.max(1e-4, Math.hypot(hand[9].x - hand[0].x, hand[9].y - hand[0].y));
    let tips = 0;
    for (const t of [8, 12, 16, 20]) tips += Math.hypot(hand[t].x - hand[0].x, hand[t].y - hand[0].y);
    const openness = tips / 4 / palm; // about 1.1 for a fist, 1.9 for a flat hand
    if (gesture === 'Closed_Fist') return 'fist';
    if (gesture === 'Open_Palm') return 'open';
    if (openness < 1.3) return 'fist';
    if (openness > 1.85) return 'open';
    return 'unsure';
  }

  /** The grip state machine for one hand. Missing or unsure data never changes the grip. */
  private updateGrip(a: number, look: HandLook, now: number) {
    this.look[a] = look;
    if (look !== 'lost') this.handSeenAt[a] = now;
    this.openRun[a] = look === 'open' ? this.openRun[a] + 1 : 0;

    if (!this.grip[a]) {
      // Empty hand: a fist held for half a second grabs.
      if (look === 'fist') {
        if (!this.closedSince[a]) this.closedSince[a] = now;
        this.fistSeenAt[a] = now;
      } else if (look === 'open' || now - this.fistSeenAt[a] > CHARGE_GRACE_MS) {
        this.closedSince[a] = 0;
      }
      this.charge[a] = this.closedSince[a] ? Math.min(1, (now - this.closedSince[a]) / HOLD_TO_GRAB_MS) : 0;
      if (this.charge[a] >= 1 && look === 'fist') this.grip[a] = true;
      return;
    }
    // Holding: only a clear open palm lets go (or the hand vanishing for ages).
    this.charge[a] = 1;
    if (this.openRun[a] >= OPEN_FRAMES || now - this.handSeenAt[a] > LOST_HAND_MS) {
      this.grip[a] = false;
      this.closedSince[a] = 0;
      this.charge[a] = 0;
    }
  }

  private process(
    lm: { x: number; y: number; visibility?: number }[] | undefined,
    hands: { x: number; y: number }[][],
    gestures: string[],
    dt: number,
    now: number,
  ) {
    const aspect = this.video.videoWidth / Math.max(1, this.video.videoHeight);
    // Mirror x and square up the units so angles come out right.
    const map = (p: { x: number; y: number }): Pt => ({ x: (1 - p.x) * aspect, y: p.y });
    const ctx = this.overlay.getContext('2d')!;
    const W = this.overlay.width;
    const H = this.overlay.height;
    ctx.clearRect(0, 0, W, H);

    if (!lm || (lm[11].visibility ?? 0) < 0.5 || (lm[12].visibility ?? 0) < 0.5) {
      // Player briefly out of view: hold the last pose (and any grenade) rather than dropping everything.
      if (now - this.poseSeenAt > LOST_POSE_MS) {
        this.warning = 'I can\'t see you. Get your head and both shoulders in the picture.';
        this.warningShort = 'Can\'t see you';
        this.output = null;
        this.filters.forEach((f) => f.reset());
        this.grip = [false, false];
        this.charge = [0, 0];
        this.closedSince = [0, 0];
      }
      return;
    }
    this.poseSeenAt = now;

    // Person's left side shows on screen left once mirrored: that is worm arm 0.
    const ids = [0, 11, 13, 15, 12, 14, 16];
    const pts = ids.map((id, n) => {
      const p = map(lm[id]);
      return { x: this.filters[n * 2].next(p.x, dt), y: this.filters[n * 2 + 1].next(p.y, dt) };
    });
    const [nose, sL, eL, wL, sR, eR, wR] = pts;
    const shoulderW = Math.max(0.02, Math.hypot(sR.x - sL.x, sR.y - sL.y));

    // Does a full arm's reach fit in the picture? If not, hands vanish mid-throw.
    const reach = shoulderW * REACH;
    const midY = (sL.y + sR.y) / 2;
    const clipsSide = Math.min(sL.x, sR.x) - reach < 0 || Math.max(sL.x, sR.x) + reach > aspect;
    const clipsTop = midY - reach < 0;
    const want =
      shoulderW / aspect < 0.07
        ? 'Too far away: come closer so the camera can see your hands.'
        : clipsSide
          ? 'Too close: move back until your arms fit in the picture when you reach out.'
          : clipsTop
            ? 'Your hands leave the top of the picture: move back or tilt the camera up.'
            : '';
    if (want !== this.warnWant) {
      this.warnWant = want;
      this.warnSince = now;
    }
    // Only change the message once it has been true for a moment, so it does not flicker.
    if (now - this.warnSince > (want ? 800 : 400)) {
      this.warning = want;
      this.warningShort = !want
        ? ''
        : want.startsWith('Too far')
          ? 'Too far - come closer'
          : want.startsWith('Too close')
            ? 'Too close - stand back'
            : 'Hands off the top - stand back';
    }

    const arms: [ArmInput, ArmInput] = [{ ...IDLE[0] }, { ...IDLE[1] }];
    const sides = [
      { s: sL, e: eL, w: wL, visE: lm[13].visibility ?? 0, visW: lm[15].visibility ?? 0 },
      { s: sR, e: eR, w: wR, visE: lm[14].visibility ?? 0, visW: lm[16].visibility ?? 0 },
    ];

    // Match each detected hand to the nearest wrist.
    const lookFor: HandLook[] = ['lost', 'lost'];
    hands.forEach((raw, n) => {
      const h = raw.map(map);
      const d0 = Math.hypot(h[0].x - wL.x, h[0].y - wL.y);
      const d1 = Math.hypot(h[0].x - wR.x, h[0].y - wR.y);
      const a = d0 < d1 ? 0 : 1;
      if (Math.min(d0, d1) < shoulderW && lookFor[a] === 'lost') lookFor[a] = PoseTracker.classify(h, gestures[n] ?? 'None');
    });

    for (let a = 0; a < 2; a++) {
      const { s, e, w, visE, visW } = sides[a];
      const prev = this.armAngles[a];
      const visible = visE > 0.4 && w.y < 1.05;
      if (!visible) {
        // Arm out of frame. Empty hands hang by the side; a hand holding something stays where it was.
        if (!this.grip[a]) {
          const k = Math.min(1, dt * 6);
          prev.upper += (IDLE[a].upper - prev.upper) * k;
          prev.fore += (IDLE[a].fore - prev.fore) * k;
        }
      } else {
        const ux = e.x - s.x;
        const uy = e.y - s.y;
        // Skip the update when the arm points at the camera: the angle is just noise then.
        if (Math.hypot(ux, uy) > shoulderW * 0.22) prev.upper = Math.atan2(uy, ux);
        const fx = w.x - e.x;
        const fy = w.y - e.y;
        if (visW > 0.3 && Math.hypot(fx, fy) > shoulderW * 0.22) prev.fore = Math.atan2(fy, fx);
        else if (visW <= 0.3) prev.fore = prev.upper;
      }
      this.updateGrip(a, lookFor[a], now);
      arms[a] = { upper: prev.upper, fore: prev.fore, grip: this.grip[a] };
    }

    const midX = (sL.x + sR.x) / 2;
    const headTilt = Math.max(-1, Math.min(1, ((nose.x - midX) / shoulderW) * 2.5));
    this.output = { arms, headTilt };

    // Preview skeleton
    const sx = (p: Pt) => (p.x / aspect) * W;
    const sy = (p: Pt) => p.y * H;
    // Reach circles: these should sit inside the picture.
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 6]);
    ctx.strokeStyle = this.warning ? 'rgba(255, 59, 78, 0.95)' : 'rgba(255, 255, 255, 0.45)';
    for (const s of [sL, sR]) {
      ctx.beginPath();
      ctx.arc(sx(s), sy(s), reach * H, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.lineCap = 'round';
    ctx.lineWidth = 6;
    ctx.strokeStyle = 'rgba(255, 226, 122, 0.95)';
    ctx.beginPath();
    ctx.moveTo(sx(sL), sy(sL));
    ctx.lineTo(sx(sR), sy(sR));
    ctx.stroke();
    for (let a = 0; a < 2; a++) {
      const { s, e, w, visE } = sides[a];
      if (visE <= 0.4) continue;
      ctx.strokeStyle = a === 0 ? 'rgba(120, 220, 255, 0.95)' : 'rgba(255, 140, 170, 0.95)';
      ctx.beginPath();
      ctx.moveTo(sx(s), sy(s));
      ctx.lineTo(sx(e), sy(e));
      ctx.lineTo(sx(w), sy(w));
      ctx.stroke();
      // Big dot = what the game is doing (red holding, green empty); label = what the camera sees.
      ctx.fillStyle = this.grip[a] ? '#ff3b4e' : '#5be37d';
      ctx.strokeStyle = '#2a1a2e';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(sx(w), sy(w), this.grip[a] ? 10 : 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.lineWidth = 6;
    }
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(sx(nose), sy(nose), 6, 0, Math.PI * 2);
    ctx.fill();

    // Big badges: what the camera sees for each hand, and the hold-to-grab progress.
    ctx.font = 'bold 20px Trebuchet MS, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let a = 0; a < 2; a++) {
      const bw = 96;
      const bx = a === 0 ? 6 : W - bw - 6;
      const look = this.look[a];
      const text = this.grip[a] ? 'HOLDING' : look === 'fist' ? 'FIST' : look === 'open' ? 'OPEN' : '?';
      ctx.fillStyle = this.grip[a] ? '#ff3b4e' : look === 'fist' ? '#ff9f43' : look === 'open' ? '#3fae5a' : 'rgba(42, 26, 46, 0.7)';
      ctx.fillRect(bx, 6, bw, 30);
      if (!this.grip[a] && this.charge[a] > 0) {
        ctx.fillStyle = '#ff3b4e';
        ctx.fillRect(bx, 6, bw * this.charge[a], 30);
      }
      ctx.strokeStyle = '#2a1a2e';
      ctx.lineWidth = 3;
      ctx.strokeRect(bx, 6, bw, 30);
      ctx.fillStyle = '#fff';
      ctx.fillText(text, bx + bw / 2, 22);
    }
  }
}
