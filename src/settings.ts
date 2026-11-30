import type { RateAxis } from './rates';

export type FlightMode = 'acro' | 'angle';
export type ViewMode = 'fpv' | 'chase' | 'los';
export type Channel = 'throttle' | 'yaw' | 'pitch' | 'roll';
export const CHANNELS: Channel[] = ['throttle', 'yaw', 'pitch', 'roll'];

export interface AxisMap {
  axis: number;
  invert: boolean;
}

export interface Settings {
  input: {
    source: 'auto' | 'keyboard';
    /** -1 = first connected gamepad */
    gamepadIndex: number;
    map: Record<Channel, AxisMap>;
    /** per raw-axis calibration range */
    calibMin: number[];
    calibMax: number[];
    deadband: number;
    resetButton: number;
    modeButton: number;
  };
  rates: Record<'roll' | 'pitch' | 'yaw', RateAxis>;
  quad: {
    mass: number;
    twr: number;
    motorTau: number;
    dragScale: number;
    cameraTilt: number;
    fov: number;
  };
  sim: {
    mode: FlightMode;
    view: ViewMode;
    crash: boolean;
    crashSpeed: number;
    battery: boolean;
    turbulence: number;
    maxAngle: number;
  };
  graphics: {
    shadows: boolean;
    pixelRatio: number;
  };
  audio: {
    enabled: boolean;
    volume: number;
  };
}

export const INPUT_PRESETS: Record<string, { label: string; map: Record<Channel, AxisMap> }> = {
  gamepad: {
    label: 'ゲームパッド (Mode 2)',
    map: {
      throttle: { axis: 1, invert: true },
      yaw: { axis: 0, invert: false },
      pitch: { axis: 3, invert: true },
      roll: { axis: 2, invert: false },
    },
  },
  transmitter: {
    label: '送信機 USB ジョイスティック (AETR)',
    map: {
      roll: { axis: 0, invert: false },
      pitch: { axis: 1, invert: false },
      throttle: { axis: 2, invert: false },
      yaw: { axis: 3, invert: false },
    },
  },
};

export function defaultSettings(): Settings {
  return {
    input: {
      source: 'auto',
      gamepadIndex: -1,
      map: structuredClone(INPUT_PRESETS.gamepad.map),
      calibMin: [],
      calibMax: [],
      deadband: 0.02,
      resetButton: 0,
      modeButton: -1,
    },
    rates: {
      roll: { center: 70, max: 670, expo: 0.54 },
      pitch: { center: 70, max: 670, expo: 0.54 },
      yaw: { center: 70, max: 540, expo: 0.3 },
    },
    quad: {
      mass: 0.65,
      twr: 7,
      motorTau: 0.02,
      dragScale: 1,
      cameraTilt: 25,
      fov: 115,
    },
    sim: {
      mode: 'angle',
      view: 'fpv',
      crash: true,
      crashSpeed: 9,
      battery: true,
      turbulence: 0.5,
      maxAngle: 55,
    },
    graphics: {
      shadows: true,
      pixelRatio: Math.min(2, globalThis.devicePixelRatio ?? 1),
    },
    audio: {
      enabled: true,
      volume: 0.5,
    },
  };
}

const KEY = 'fpvdronesim.settings.v1';

function mergeInto(target: Record<string, unknown>, src: unknown): void {
  if (!src || typeof src !== 'object') return;
  for (const [k, v] of Object.entries(src as Record<string, unknown>)) {
    if (!(k in target)) continue;
    const t = target[k];
    if (Array.isArray(t)) {
      if (Array.isArray(v)) target[k] = v.map((x) => (typeof x === 'number' ? x : 0));
    } else if (t && typeof t === 'object') {
      mergeInto(t as Record<string, unknown>, v);
    } else if (typeof v === typeof t) {
      target[k] = v;
    }
  }
}

export function loadSettings(): Settings {
  const s = defaultSettings();
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) mergeInto(s as unknown as Record<string, unknown>, JSON.parse(raw));
  } catch {
    // ignore corrupt settings
  }
  return s;
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // storage unavailable
  }
}
