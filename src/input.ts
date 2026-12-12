import type { Sticks } from './controller';
import { txExpo, txThrottle } from './transmitter';
import { BUTTON_ACTIONS, CHANNELS, defaultProfileFor, saveSettings, type ButtonAction, type Channel, type InputProfile, type Settings } from './settings';

/** A browser can expose the API but deny access through Permissions Policy. */
export function connectedPads(): (Gamepad | null)[] {
  try {
    return navigator.getGamepads?.() ?? [];
  } catch (error) {
    if (error instanceof DOMException && error.name === 'SecurityError') return [];
    throw error;
  }
}

export type Action = ButtonAction;

export type PauseCommand = 'up' | 'down' | 'select' | 'back' | 'resume';
export interface PauseControls {
  readonly open: boolean;
  command(action: PauseCommand): void;
}

const PAUSE_KEYS: Record<string, PauseCommand> = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'up', ArrowRight: 'down', KeyW: 'up', KeyS: 'down',
  Space: 'select', Enter: 'select', NumpadEnter: 'select', Escape: 'back', KeyP: 'resume',
};

/** With only a pause switch assigned, use it for selection, including the Resume row. */
export function pauseBindings(p: InputProfile) {
  const b = p.buttons;
  const select = b.next >= 0 ? b.next : b.pause;
  const back = b.reset >= 0 ? b.reset : b.menu;
  return { select, back, resume: b.pause === select ? -1 : b.pause };
}

const KEY_ACTIONS: Record<string, Action> = {
  KeyR: 'reset',
  KeyM: 'mode',
  KeyC: 'view',
  Escape: 'menu',
  KeyP: 'pause',
  KeyN: 'mute',
  Enter: 'next',
  NumpadEnter: 'next',
  KeyT: 'tutorial',
  KeyG: 'demo',
  KeyF: 'turtle',
};

const FLIGHT_KEYS = new Set(['KeyW', 'KeyS', 'KeyA', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space']);

/** A partial sweep belongs to one device. Only committing it changes the saved profile. */
export class Calibration {
  private min: number[] = [];
  private max: number[] = [];

  constructor(private pad: Gamepad, private profile: InputProfile) {}

  sample(pad: Gamepad | null, profile: InputProfile | null): boolean {
    if (!pad || pad.id !== this.pad.id || pad.index !== this.pad.index || profile !== this.profile) return false;
    pad.axes.forEach((v, i) => {
      this.min[i] = Math.min(this.min[i] ?? v, v);
      this.max[i] = Math.max(this.max[i] ?? v, v);
    });
    return true;
  }

  commit(pad: Gamepad | null, profile: InputProfile | null): boolean {
    if (!this.sample(pad, profile)) return false;
    for (let i = 0; i < this.min.length; i++) {
      if (this.max[i] - this.min[i] < .2) continue;
      this.profile.calibMin[i] = this.min[i];
      this.profile.calibMax[i] = this.max[i];
    }
    return true;
  }
}

export class InputManager {
  sticks: Sticks = { throttle: 0, yaw: 0, pitch: 0, roll: 0 };
  source: 'gamepad' | 'keyboard' = 'keyboard';
  gamepadName = '';
  onAction: (a: Action) => void = () => {};
  onDeviceLost: (name: string) => void = () => {};
  pauseMenu?: PauseControls;
  settingsMenu?: { readonly open: boolean; keydown(e: KeyboardEvent): void };
  flightEnabled = () => true;

  private keys = new Set<string>();
  private kb: Sticks = { throttle: 0, yaw: 0, pitch: 0, roll: 0 };
  private prevButtons: boolean[] = [];
  private padIndex = -1;
  private menuAxisReady = [false, false, false, false];

  constructor(private settings: Settings) {
    window.addEventListener('keydown', (e) => {
      if (this.settingsMenu?.open) {
        this.settingsMenu.keydown(e);
        return;
      }
      if (this.pauseMenu?.open) {
        const command = e.code === 'Tab' ? (e.shiftKey ? 'up' : 'down') : PAUSE_KEYS[e.code];
        if (command) {
          e.preventDefault();
          if (!e.repeat) this.pauseMenu.command(command);
        }
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('input, select, textarea') && e.code !== 'Escape') return;
      // let a focused button handle Enter/Space itself (avoids double activation)
      if (target?.closest?.('button') && (e.code === 'Enter' || e.code === 'Space')) {
        target.blur();
        if (e.code === 'Enter') return;
      }
      if (FLIGHT_KEYS.has(e.code)) e.preventDefault();
      if (!e.repeat && KEY_ACTIONS[e.code]) this.onAction(KEY_ACTIONS[e.code]);
      if (FLIGHT_KEYS.has(e.code) && !e.repeat && this.flightEnabled()) this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
    window.addEventListener('gamepadconnected', (e) => this.profileFor(e.gamepad));
    window.addEventListener('gamepaddisconnected', (e) => {
      if (e.gamepad.index === this.padIndex) this.loseDevice();
    });
  }

  private loseDevice(): void {
    this.padIndex = -1;
    this.prevButtons = [];
    this.kb.throttle = 0;
    this.onDeviceLost(this.gamepadName);
  }

  neutral(): boolean {
    const { throttle, roll, pitch, yaw } = this.sticks;
    return throttle < .05 && Math.max(Math.abs(roll), Math.abs(pitch), Math.abs(yaw)) < .2;
  }

  getGamepad(): Gamepad | null {
    const pads = connectedPads();
    const want = this.settings.input.gamepadIndex;
    if (want >= 0) return pads[want]?.connected ? pads[want] : null;
    for (const p of pads) if (p && p.connected) return p;
    return null;
  }

  /** Returns (creating on first sight) the profile for a controller. */
  profileFor(pad: Gamepad): InputProfile {
    const profiles = this.settings.input.profiles;
    let p = profiles[pad.id];
    if (!p) {
      p = defaultProfileFor(pad);
      profiles[pad.id] = p;
      saveSettings(this.settings);
    }
    return p;
  }

  /** Profile of the active controller, or null when none is connected. */
  activeProfile(): InputProfile | null {
    const pad = this.getGamepad();
    return pad ? this.profileFor(pad) : null;
  }

  /** Calibrated axis value in -1..1. */
  axisValue(p: InputProfile, axes: readonly number[], index: number): number {
    const raw = axes[index] ?? 0;
    const lo = p.calibMin[index];
    const hi = p.calibMax[index];
    if (lo === undefined || hi === undefined || !(hi - lo >= 0.2)) return clamp(raw, -1, 1);
    return clamp(((raw - lo) / (hi - lo)) * 2 - 1, -1, 1);
  }

  channelValue(pad: Gamepad, ch: Channel): number {
    const p = this.profileFor(pad);
    if (ch === 'throttle' && p.throttleMode === 'trigger') {
      const b = pad.buttons[p.triggerButton];
      return b ? clamp(b.value, 0, 1) : 0;
    }
    const m = p.map[ch];
    let v = this.axisValue(p, pad.axes, m.axis);
    if (m.invert) v = -v;
    if (ch === 'throttle') {
      if (p.throttleMode === 'absolute') return (v + 1) / 2;
      // spring: center = 0, up = 1 (with a small deadband at center)
      return v <= p.deadband ? 0 : (v - p.deadband) / (1 - p.deadband);
    }
    const db = p.deadband;
    if (Math.abs(v) < db) return 0;
    return Math.sign(v) * ((Math.abs(v) - db) / (1 - db));
  }

  /** Applies the transmitter-side shaping (EdgeTX expo / throttle curve) to a channel value. */
  txValue(p: InputProfile, ch: Channel, v: number): number {
    return ch === 'throttle' ? txThrottle(v, p.tx) : txExpo(v, p.tx.expo[ch]);
  }

  /** Consume the entire sample, including simultaneous buttons. A closing
   * press must never double as reset, demo takeover or a tutorial step. */
  private navigatePause(pad: Gamepad, p: InputProfile, buttons: boolean[]) {
    const hit = (i: number) => i >= 0 && buttons[i] && !this.prevButtons[i];
    const { select, back, resume } = pauseBindings(p);
    const standard = pad.mapping === 'standard';
    // Arm each axis separately so a held throttle never masks the other stick.
    // Standard sticks follow screen directions even with inverted flight axes.
    let move = 0;
    for (let i = 0; i < (standard ? 4 : 1); i++) {
      if (standard && p.throttleMode === 'absolute' && p.map.throttle.axis === i) continue;
      const value = standard ? pad.axes[i] : -this.channelValue(pad, 'pitch');
      if (Math.abs(value) < .32) this.menuAxisReady[i] = true;
      else if (this.menuAxisReady[i] && Math.abs(value) > .65) {
        if (Math.abs(value) > Math.abs(move)) move = value;
        this.menuAxisReady[i] = false;
      }
    }
    const action = hit(resume) ? 'resume'
      : hit(back) || hit(p.buttons.menu) ? 'back'
      : hit(select) ? 'select'
      : standard && (hit(12) || hit(14)) ? 'up'
      : standard && (hit(13) || hit(15)) ? 'down'
      : move ? (move < 0 ? 'up' : 'down') : null;
    if (action) this.pauseMenu?.command(action);
  }

  update(dt: number): void {
    const pad = this.settings.input.source === 'auto' ? this.getGamepad() : null;
    // Also detect a change between polls, including a replacement at the same index.
    if (this.padIndex >= 0 && (pad?.index !== this.padIndex || pad.id !== this.gamepadName)) {
      if (connectedPads()[this.padIndex]?.id === this.gamepadName && !this.flightEnabled()) {
        this.padIndex = -1; // deliberate selection in the menu
        this.kb.throttle = 0;
      } else this.loseDevice();
    }
    if (!this.flightEnabled() || pad) this.keys.clear();
    if (pad) {
      const changed = pad.index !== this.padIndex;
      this.padIndex = pad.index;
      this.source = 'gamepad';
      this.gamepadName = pad.id;
      const p = this.profileFor(pad);
      for (const ch of CHANNELS) this.sticks[ch] = this.txValue(p, ch, this.channelValue(pad, ch));
      const btn = pad.buttons.map((b) => b.pressed);
      if (changed) this.menuAxisReady.fill(false);
      // Keep sampling sticks and button edges during setup. Settings uses
      // the raw buttons independently, including during binding detection.
      if (!changed && !this.settingsMenu?.open) {
        const { pause, menu } = p.buttons;
        if (this.pauseMenu?.open) this.navigatePause(pad, p, btn);
        else if (btn[menu] && !this.prevButtons[menu]) this.onAction('menu');
        else if (btn[pause] && !this.prevButtons[pause]) this.onAction('pause');
        else {
          for (const a of BUTTON_ACTIONS) {
            const i = p.buttons[a];
            if (i >= 0 && btn[i] && !this.prevButtons[i]) this.onAction(a);
          }
        }
      }
      if (!this.pauseMenu?.open) this.menuAxisReady.fill(false);
      this.prevButtons = btn;
      return;
    }
    this.source = 'keyboard';
    this.gamepadName = '';
    if (!this.flightEnabled()) {
      this.kb.yaw = this.kb.pitch = this.kb.roll = 0;
      Object.assign(this.sticks, this.kb);
      return;
    }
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
    if (this.source === 'keyboard') this.sticks.throttle = 0;
  }

  setKeyboardThrottle(v: number): void {
    this.kb.throttle = this.keys.has('Space') ? 0 : clamp(v, 0, 1);
    if (this.source === 'keyboard') this.sticks.throttle = this.kb.throttle;
  }

  /** True while any keyboard flight key is held. */
  anyFlightKey(): boolean {
    for (const k of this.keys) if (FLIGHT_KEYS.has(k)) return true;
    return false;
  }

  /** Vibrates the active controller if supported and enabled (strength 0..1). */
  rumble(strength: number, durationMs: number, force = false): void {
    const pad = force || this.source === 'gamepad' ? this.getGamepad() : null;
    if (!pad || (!force && !this.profileFor(pad).rumble)) return;
    const s = clamp(strength, 0, 1);
    pad.vibrationActuator?.playEffect('dual-rumble', { duration: durationMs, strongMagnitude: s, weakMagnitude: Math.min(1, s * 1.5) }).catch(() => {});
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
