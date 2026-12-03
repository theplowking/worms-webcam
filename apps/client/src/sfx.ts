/** Tiny synthesised sound effects, so the prototype needs no audio files. */
export class Sfx {
  private ctx: AudioContext | null = null;
  private noise: AudioBuffer | null = null;

  /** Browsers only allow audio after a click or key press. */
  unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    try {
      this.ctx = new AudioContext();
      const len = this.ctx.sampleRate;
      this.noise = this.ctx.createBuffer(1, len, len);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    } catch {
      this.ctx = null;
    }
  }

  private burst(dur: number, freq: number, q: number, vol: number, type: BiquadFilterType = 'lowpass', sweepTo?: number) {
    const c = this.ctx;
    if (!c || !this.noise) return;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(freq, c.currentTime);
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, c.currentTime + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(vol, c.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + dur);
    src.connect(f).connect(g).connect(c.destination);
    src.start();
    src.stop(c.currentTime + dur);
  }

  private tone(dur: number, from: number, to: number, vol: number, type: OscillatorType = 'sine') {
    const c = this.ctx;
    if (!c) return;
    const o = c.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(from, c.currentTime);
    o.frequency.exponentialRampToValueAtTime(to, c.currentTime + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(vol, c.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + dur);
    o.connect(g).connect(c.destination);
    o.start();
    o.stop(c.currentTime + dur);
  }

  explosion() {
    this.burst(0.7, 900, 0.7, 0.8, 'lowpass', 60);
    this.tone(0.5, 110, 30, 0.7);
  }
  whoosh(strength: number) {
    this.burst(0.22, 500 + strength * 1500, 2, 0.12 + strength * 0.2, 'bandpass', 2400);
  }
  thwack() {
    this.burst(0.09, 1800, 1, 0.5, 'bandpass');
    this.tone(0.12, 220, 70, 0.5, 'triangle');
  }
  pop() {
    this.tone(0.07, 500, 900, 0.2, 'triangle');
  }
  jump() {
    this.tone(0.16, 260, 560, 0.16, 'square');
  }
  splash() {
    this.burst(0.5, 2500, 0.8, 0.4, 'bandpass', 500);
  }
  ouch() {
    this.tone(0.22, 700, 300, 0.2, 'sawtooth');
  }
  tada() {
    this.tone(0.12, 523, 523, 0.2, 'triangle');
    setTimeout(() => this.tone(0.12, 659, 659, 0.2, 'triangle'), 110);
    setTimeout(() => this.tone(0.25, 784, 784, 0.2, 'triangle'), 220);
  }
}
