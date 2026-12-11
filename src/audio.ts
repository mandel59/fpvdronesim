/**
 * Procedural motor sound with the Web Audio API, in three stages:
 *
 * 1. Source (physical): each motor is a sawtooth + square pair at the prop's blade-pass frequency
 *    (3 blades x rpm / 60), with an amplitude that follows the tip speed the way rotor noise does
 *    (sound power ~ rpm^5, so pressure ~ rpm^2.5): an idling quad ticks over ~45 dB below full
 *    throttle. Slight detuning between motors gives the beating. Filtered noise adds the prop's
 *    broadband noise and the wind.
 * 2. Air: 1/r spreading from the quad to the listener (the camera; ~0 in FPV).
 * 3. Recording / playback: the band a small mic and speaker pass (low end rolled off, top end
 *    softened), then a compressor with make-up gain, like the automatic gain of a camera mic or a
 *    video's loudness processing: it keeps the full physical range from being either inaudible at
 *    idle or deafening at full throttle while still sounding clearly louder as the props spin up.
 *
 * Impacts go through the same chain; UI chimes bypass it.
 */

export interface MotorAudioInput {
  /** motor speeds relative to the reference motor at full throttle on a nominal pack (Quad.motorRpm) */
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

/** Prop speed (rpm) of the reference motor at full throttle on a nominal 4S pack (rpm ratio 1). */
export const REF_RPM = 28000;
export const BLADES = 3;

/** Blade-pass frequency (Hz) at an rpm ratio (see MotorAudioInput.rpm). */
export function bladePassHz(rpm: number): number {
  return (Math.max(0, rpm) * REF_RPM * BLADES) / 60;
}

/** Amplitude of one motor's tone at the source: rotor noise pressure ~ tip speed^2.5. */
const TONE_FULL = 0.25;
export function toneAmplitude(rpm: number): number {
  return TONE_FULL * Math.pow(Math.max(0, rpm), 2.5);
}

/** Broadband noise: the props' own (same rpm law, quieter than the tone) plus wind over the frame
 * and mic (aerodynamic noise power ~ speed^6, so pressure ~ speed^3). */
export function noiseAmplitude(avgRpm: number, speed: number): number {
  const prop = 0.1 * Math.pow(Math.max(0, avgRpm), 2.5);
  const wind = 0.12 * Math.pow(Math.min(speed, 45) / 30, 3);
  return Math.hypot(prop, wind);
}

/** 1/r spreading, flat within ~1.5 m (near field / an on-board or close mic). */
const NEAR = 1.5;
export function distanceGain(d: number): number {
  return NEAR / (NEAR + Math.max(0, d));
}

interface Voice {
  saw: OscillatorNode;
  sq: OscillatorNode;
  filter: BiquadFilterNode;
  gain: GainNode;
}

export class MotorAudio {
  private ctx: BaseAudioContext | null = null;
  /** user volume after the compressor (0 while paused) */
  private master!: GainNode;
  /** acoustic bus: everything the quad emits, before the distance */
  private air!: GainNode;
  /** input of the recording chain (impacts join here with their own distance gain) */
  private mic!: AudioNode;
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
    return this.ctx instanceof AudioContext && this.ctx.state === 'running';
  }

  /** Must be called from a user gesture (browser autoplay policy). */
  start(): void {
    if (this.ctx instanceof AudioContext) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    if (!this.ctx) this.build(new AudioContext());
  }

  /** Build the node graph on a context (an OfflineAudioContext works too, for measuring). */
  build(ctx: BaseAudioContext): void {
    this.ctx = ctx;
    this.voices = [];

    // recording / playback: small mic + speaker band, then dynamics
    const lowCut = ctx.createBiquadFilter();
    lowCut.type = 'highpass';
    lowCut.frequency.value = 120;
    lowCut.Q.value = 0.7;
    const highCut = ctx.createBiquadFilter();
    highCut.type = 'lowpass';
    highCut.frequency.value = 9000;
    highCut.Q.value = 0.7;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -50;
    comp.knee.value = 12;
    comp.ratio.value = 2.5;
    comp.attack.value = 0.01;
    comp.release.value = 0.25;
    const makeup = ctx.createGain();
    makeup.gain.value = 1.8;
    // brick-wall-ish safety limiter for the loudest moments (full throttle + impact)
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -3;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.1;
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    lowCut.connect(highCut).connect(comp).connect(makeup).connect(this.master).connect(limiter).connect(ctx.destination);
    this.mic = lowCut;

    this.air = ctx.createGain();
    this.air.gain.value = 0;
    this.air.connect(this.mic);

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
      filter.connect(gain).connect(this.air);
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
    noise.connect(this.noiseFilter).connect(this.noiseGain).connect(this.air);
    noise.start();
  }

  update(p: MotorAudioInput): void {
    const ctx = this.ctx;
    if (!(ctx instanceof AudioContext) || ctx.state !== 'running') return;
    this.apply(p, ctx.currentTime);
  }

  /** Set every parameter for input p at context time t (smoothed). */
  apply(p: MotorAudioInput, t: number): void {
    // audio parameters throw on NaN, which would take the rest of the frame (the OSD) down with them
    if (![...p.rpm, p.speed, p.distance, p.radialVelocity, p.volume].every(Number.isFinite)) return;
    const tc = 0.015;
    const doppler = 343 / (343 + Math.max(-150, Math.min(150, p.radialVelocity)));
    this.air.gain.setTargetAtTime(distanceGain(p.distance), t, 0.05);
    this.master.gain.setTargetAtTime(p.active ? p.volume : 0, t, 0.05);

    let sum = 0;
    this.voices.forEach((v, i) => {
      const rpm = Math.max(0, p.rpm[i] ?? 0);
      sum += rpm;
      const f = Math.max(1, bladePassHz(rpm)) * DETUNE[i] * doppler;
      v.saw.frequency.setTargetAtTime(f, t, tc);
      v.sq.frequency.setTargetAtTime(f * 2.003, t, tc);
      // faster tips: harsher, more harmonics
      v.filter.frequency.setTargetAtTime(Math.min(16000, f * (3 + 5 * Math.min(1, rpm))), t, tc);
      v.gain.gain.setTargetAtTime(toneAmplitude(rpm), t, 0.03);
    });

    const avg = sum / 4;
    this.noiseFilter.frequency.setTargetAtTime(500 + 2500 * Math.min(1, avg) + 40 * p.speed, t, 0.05);
    this.noiseGain.gain.setTargetAtTime(noiseAmplitude(avg, p.speed), t, 0.05);
  }

  /** Two-tone "success" chime (a UI sound: straight to the output). */
  chime(volume: number): void {
    const ctx = this.ctx;
    if (!(ctx instanceof AudioContext) || ctx.state !== 'running' || volume <= 0) return;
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

  /** Short thump/crunch; strength in m/s of impact speed, heard from the given distance. */
  impact(strength: number, distance: number): void {
    const ctx = this.ctx;
    if (!(ctx instanceof AudioContext) || ctx.state !== 'running' || strength < 1 || !Number.isFinite(strength + distance)) return;
    const t = ctx.currentTime;
    const amp = 0.8 * Math.min(1, strength / 12) * distanceGain(distance);
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 600 + strength * 250;
    const g = ctx.createGain();
    g.gain.setValueAtTime(amp, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.12 + strength * 0.02);
    src.connect(filter).connect(g).connect(this.mic);
    src.start(t, Math.random());
    src.stop(t + 0.5);
  }
}
