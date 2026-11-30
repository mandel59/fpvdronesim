import type { Sticks } from './controller';
import { CHANNELS, type Channel, type Settings } from './settings';

export type Action = 'reset' | 'mode' | 'view' | 'menu' | 'pause' | 'mute';

const KEY_ACTIONS: Record<string, Action> = {
  KeyR: 'reset',
  KeyM: 'mode',
  KeyC: 'view',
  Escape: 'menu',
  Tab: 'menu',
  KeyP: 'pause',
  KeyN: 'mute',
};

const FLIGHT_KEYS = new Set(['KeyW', 'KeyS', 'KeyA', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space']);

export class InputManager {
  sticks: Sticks = { throttle: 0, yaw: 0, pitch: 0, roll: 0 };
  source: 'gamepad' | 'keyboard' = 'keyboard';
  gamepadName = '';
  onAction: (a: Action) => void = () => {};

  private keys = new Set<string>();
  private kb: Sticks = { throttle: 0, yaw: 0, pitch: 0, roll: 0 };
  private prevButtons: boolean[] = [];

  constructor(private settings: Settings) {
    window.addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement | null)?.closest?.('input, select, textarea') && e.code !== 'Escape') return;
      if (FLIGHT_KEYS.has(e.code) || e.code === 'Tab') e.preventDefault();
      if (!e.repeat && KEY_ACTIONS[e.code]) this.onAction(KEY_ACTIONS[e.code]);
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  getGamepad(): Gamepad | null {
    if (!navigator.getGamepads) return null;
    const pads = navigator.getGamepads();
    const want = this.settings.input.gamepadIndex;
    if (want >= 0 && pads[want]) return pads[want];
    for (const p of pads) if (p && p.connected) return p;
    return null;
  }

  /** Raw axes of the active gamepad (empty when none). */
  rawAxes(): readonly number[] {
    return this.getGamepad()?.axes ?? [];
  }

  /** Calibrated axis value in -1..1. */
  axisValue(axes: readonly number[], index: number): number {
    const raw = axes[index] ?? 0;
    const lo = this.settings.input.calibMin[index];
    const hi = this.settings.input.calibMax[index];
    if (lo === undefined || hi === undefined || hi - lo < 0.2) return clamp(raw, -1, 1);
    return clamp(((raw - lo) / (hi - lo)) * 2 - 1, -1, 1);
  }

  channelValue(axes: readonly number[], ch: Channel): number {
    const m = this.settings.input.map[ch];
    let v = this.axisValue(axes, m.axis);
    if (m.invert) v = -v;
    if (ch === 'throttle') return (v + 1) / 2;
    const db = this.settings.input.deadband;
    if (Math.abs(v) < db) return 0;
    return Math.sign(v) * ((Math.abs(v) - db) / (1 - db));
  }

  update(dt: number): void {
    const pad = this.settings.input.source === 'auto' ? this.getGamepad() : null;
    if (pad) {
      this.source = 'gamepad';
      this.gamepadName = pad.id;
      for (const ch of CHANNELS) this.sticks[ch] = this.channelValue(pad.axes, ch);
      const btn = pad.buttons.map((b) => b.pressed);
      const edge = (i: number) => i >= 0 && btn[i] && !this.prevButtons[i];
      if (edge(this.settings.input.resetButton)) this.onAction('reset');
      if (edge(this.settings.input.modeButton)) this.onAction('mode');
      this.prevButtons = btn;
      return;
    }
    this.source = 'keyboard';
    this.gamepadName = '';
    const k = (c: string) => (this.keys.has(c) ? 1 : 0);
    const ramp = (cur: number, target: number, rate: number) => {
      const d = target - cur;
      const step = rate * dt;
      return Math.abs(d) <= step ? target : cur + Math.sign(d) * step;
    };
    this.kb.throttle = clamp(this.kb.throttle + (k('KeyW') - k('KeyS')) * 0.7 * dt, 0, 1);
    if (this.keys.has('Space')) this.kb.throttle = 0;
    this.kb.yaw = ramp(this.kb.yaw, k('KeyD') - k('KeyA'), 5);
    this.kb.pitch = ramp(this.kb.pitch, k('ArrowUp') - k('ArrowDown'), 5);
    this.kb.roll = ramp(this.kb.roll, k('ArrowRight') - k('ArrowLeft'), 5);
    Object.assign(this.sticks, this.kb);
  }

  resetKeyboardThrottle(): void {
    this.kb.throttle = 0;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
