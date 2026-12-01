/**
 * Procedural motor sound with the Web Audio API.
 * Each motor has a sawtooth + square pair whose pitch follows its RPM; slight
 * detuning between motors produces the characteristic beating. A filtered noise
 * layer adds prop wash / wind, and impacts trigger a short noise burst.
 */

export interface MotorAudioInput {
  motors: readonly number[]; // 0..1 motor outputs
  /** motor speeds relative to full throttle on a nominal pack (Quad.motorRpm): sets the pitch */
  rpm: readonly number[];
  speed: number; // m/s
  /** distance from listener (0 in FPV) */
  distance: number;
  /** radial velocity away from listener (m/s), for doppler */
  radialVelocity: number;
  volume: number; // 0..1
  active: boolean; // false while paused / menu
}

const DETUNE = [1.0, 1.013, 0.991, 1.021];

interface Voice {
  saw: OscillatorNode;
  sq: OscillatorNode;
  filter: BiquadFilterNode;
  gain: GainNode;
}

export class MotorAudio {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private voices: Voice[] = [];
  private noiseGain!: GainNode;
  private noiseFilter!: BiquadFilterNode;
  private noiseBuf!: AudioBuffer;

  constructor() {
    const unlock = () => this.start();
    window.addEventListener('keydown', unlock);
    window.addEventListener('pointerdown', unlock);
  }

  get started(): boolean {
    return this.ctx !== null && this.ctx.state === 'running';
  }

  /** Must be called from a user gesture (browser autoplay policy). */
  start(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const ctx = new AudioContext();
    this.ctx = ctx;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -12;
    comp.ratio.value = 4;
    comp.connect(ctx.destination);
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(comp);

    for (let i = 0; i < 4; i++) {
      const saw = ctx.createOscillator();
      saw.type = 'sawtooth';
      const sq = ctx.createOscillator();
      sq.type = 'square';
      const sqGain = ctx.createGain();
      sqGain.gain.value = 0.35;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.Q.value = 2.5;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      saw.connect(filter);
      sq.connect(sqGain).connect(filter);
      filter.connect(gain).connect(this.master);
      saw.start();
      sq.start();
      this.voices.push({ saw, sq, filter, gain });
    }

    // looping white noise
    const len = ctx.sampleRate * 2;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const noise = ctx.createBufferSource();
    noise.buffer = this.noiseBuf;
    noise.loop = true;
    this.noiseFilter = ctx.createBiquadFilter();
    this.noiseFilter.type = 'bandpass';
    this.noiseFilter.Q.value = 0.7;
    this.noiseGain = ctx.createGain();
    this.noiseGain.gain.value = 0;
    noise.connect(this.noiseFilter).connect(this.noiseGain).connect(this.master);
    noise.start();
  }

  update(p: MotorAudioInput): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    const tc = 0.015;
    const atten = 1 / (1 + p.distance / 6);
    const doppler = 343 / (343 + Math.max(-150, Math.min(150, p.radialVelocity)));
    this.master.gain.setTargetAtTime(p.active ? p.volume * atten : 0, t, 0.05);

    let sum = 0;
    p.motors.forEach((u, i) => {
      const v = this.voices[i];
      sum += u;
      // blade-pass-like fundamental from the motor speed: ~200 Hz at idle, ~1100 Hz at full throttle
      // on a nominal pack; it sinks as the battery voltage drops, like a real quad late in a pack
      const f = (70 + 1050 * Math.max(0, p.rpm[i] ?? 0)) * DETUNE[i] * doppler;
      v.saw.frequency.setTargetAtTime(f, t, tc);
      v.sq.frequency.setTargetAtTime(f * 2.003, t, tc);
      v.filter.frequency.setTargetAtTime(Math.min(16000, f * (3 + 5 * u)), t, tc);
      v.gain.gain.setTargetAtTime(u > 0.01 ? 0.05 + 0.13 * u : 0, t, 0.03);
    });

    const avg = sum / 4;
    this.noiseFilter.frequency.setTargetAtTime(500 + 2500 * avg + 40 * p.speed, t, 0.05);
    this.noiseGain.gain.setTargetAtTime(Math.min(0.5, 0.25 * avg + 0.006 * p.speed), t, 0.05);
  }

  /** Two-tone "success" chime. */
  chime(volume: number): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || volume <= 0) return;
    const t = ctx.currentTime;
    [880, 1318.5].forEach((f, i) => {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = f;
      const g = ctx.createGain();
      const t0 = t + i * 0.12;
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.25 * volume, t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.35);
      o.connect(g).connect(ctx.destination);
      o.start(t0);
      o.stop(t0 + 0.4);
    });
  }

  /** Short thump/crunch; strength in m/s of impact speed. */
  impact(strength: number, volume: number): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || strength < 1) return;
    const t = ctx.currentTime;
    const amp = Math.min(1, strength / 12) * volume;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 600 + strength * 250;
    const g = ctx.createGain();
    g.gain.setValueAtTime(amp, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.12 + strength * 0.02);
    src.connect(filter).connect(g).connect(ctx.destination);
    src.start(t, Math.random());
    src.stop(t + 0.5);
  }
}
