import { isLanguage, tr, type Language } from './i18n';
import { COURSES, DEFAULT_COURSE_ID } from './courses';
import { storage } from './storage';
import { DEFAULT_GATE_SIZE, GATE_SIZES } from './track';
import type { RateAxis } from './rates';
import type { StabMode } from './stabilizer';
import { defaultFc, type FcSettings } from './fc';
import { defaultTx, sanitizeTx, type TxSettings } from './transmitter';

/** Flight modes, from beginner to expert (the mode button cycles in this order). */
export type FlightMode = 'angle' | 'trainer' | 'acro';
export const FLIGHT_MODES: FlightMode[] = ['angle', 'trainer', 'acro'];
export type ViewMode = 'fpv' | 'chase' | 'los';
export const GOGGLE_ASPECTS = { '4:3': 4 / 3, '16:9': 16 / 9 } as const;
export const GOGGLE_FOV = { min: 40, max: 85, initial: 46 };
export type SpeedUnit = 'kmh' | 'ms';
export type Channel = 'throttle' | 'yaw' | 'pitch' | 'roll';
export const CHANNELS: Channel[] = ['throttle', 'yaw', 'pitch', 'roll'];

/**
 * How the throttle channel is read:
 * - absolute: full stick travel = 0..100% (RC transmitter, non-centering stick)
 * - spring:   center = 0%, full up = 100% (self-centering gamepad stick)
 * - trigger:  analog trigger button (e.g. RT) = 0..100%
 */
export type ThrottleMode = 'absolute' | 'spring' | 'trigger';

/** 'next' = confirm / advance (dialogs, tutorial). Each physical button should map to at most one action. */
export type ButtonAction = 'next' | 'reset' | 'mode' | 'view' | 'menu' | 'pause' | 'mute' | 'tutorial' | 'demo' | 'turtle';
export const BUTTON_ACTIONS: ButtonAction[] = ['next', 'reset', 'mode', 'view', 'menu', 'pause', 'mute', 'tutorial', 'demo', 'turtle'];

/**
 * Assigns `button` to `action` and unassigns it from any other action.
 * Returns the actions that lost the button.
 */
export function assignButton(buttons: Record<ButtonAction, number>, action: ButtonAction, button: number): ButtonAction[] {
  const removed: ButtonAction[] = [];
  if (button >= 0) {
    for (const a of BUTTON_ACTIONS) {
      if (a !== action && buttons[a] === button) {
        buttons[a] = -1;
        removed.push(a);
      }
    }
  }
  buttons[action] = button;
  return removed;
}

/** Button names in the W3C standard gamepad mapping (Xbox layout). */
export const STD_BUTTON_NAMES: Record<number, string> = {
  0: 'A',
  1: 'B',
  2: 'X',
  3: 'Y',
  4: 'LB',
  5: 'RB',
  6: 'LT',
  7: 'RT',
  8: 'Back',
  9: 'Start',
  10: 'L3',
  11: 'R3',
  get 12() { return tr('dpadShort') + '↑'; },
  get 13() { return tr('dpadShort') + '↓'; },
  get 14() { return tr('dpadShort') + '←'; },
  get 15() { return tr('dpadShort') + '→'; },
  16: 'Home',
};

export interface AxisMap {
  axis: number;
  invert: boolean;
}

/** Input configuration for one controller (keyed by Gamepad.id). */
export interface InputProfile {
  map: Record<Channel, AxisMap>;
  throttleMode: ThrottleMode;
  triggerButton: number;
  /** per raw-axis calibration range */
  calibMin: number[];
  calibMax: number[];
  deadband: number;
  buttons: Record<ButtonAction, number>;
  rumble: boolean;
  /** transmitter-side (EdgeTX-like) stick shaping */
  tx: TxSettings;
}

export interface Settings {
  language: Language;
  /** selected course (see courses.ts); its elevation sets the air density */
  courseId: string;
  input: {
    source: 'auto' | 'keyboard';
    /** -1 = first connected gamepad */
    gamepadIndex: number;
    profiles: Record<string, InputProfile>;
  };
  rates: Record<'roll' | 'pitch' | 'yaw', RateAxis>;
  /** flight-controller (Betaflight-like) throttle processing */
  fc: FcSettings;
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
    /** acro trainer angle limit (deg), Betaflight acro_trainer_angle_limit */
    trainerLimit: number;
    showSticks: boolean;
    gateGuide: boolean;
    /** gate opening (square, m): one of GATE_SIZES */
    gateSize: number;
  };
  /** wind: the course's prevailing wind, scaled / turned */
  wind: {
    /** multiplier on the course's wind speed (0 = calm) */
    strength: number;
    /** direction it blows from (deg), or -1 for the course's own */
    direction: number;
    /** multiplier on the gustiness */
    gust: number;
  };
  graphics: {
    shadows: boolean;
    pixelRatio: number;
    adaptive: boolean;
  };
  /** on-screen display elements (Betaflight OSD-like) */
  osd: {
    /** artificial horizon line following the craft attitude */
    horizon: boolean;
    /** horizon sidebars */
    sidebars: boolean;
    /** horizontal speed readout (H.S) */
    hSpeed: boolean;
    /** vertical speed readout (V.S) */
    vSpeed: boolean;
    /** horizontal speed unit */
    speedUnit: SpeedUnit;
    /** battery remaining % (from the mAh drawn) */
    batteryPct: boolean;
    /** consumed-capacity alarm (mAh), 0 = off */
    capAlarmMah: number;
  };
  video: {
    goggleAspect: keyof typeof GOGGLE_ASPECTS;
    /** Apparent diagonal size of the screen in degrees, independent of camera FOV. */
    goggleFov: number;
    /** Strength of simulated analog video interference, 0 (off) to 1. */
    analogNoise: number;
    /** electronic image stabilization of the FPV camera */
    stabilizer: StabMode;
    /** keep the FPV horizon level (roll removed) */
    horizonLock: boolean;
  };
  audio: {
    enabled: boolean;
    volume: number;
  };
}

export interface InputPreset {
  label: string;
  profile: () => InputProfile;
}

const NO_BUTTONS: Record<ButtonAction, number> = { next: -1, reset: -1, mode: -1, view: -1, menu: -1, pause: -1, mute: -1, tutorial: -1, demo: -1, turtle: -1 };

/**
 * Default buttons for the W3C "standard" mapping (Xbox names).
 * Face buttons for what you use while flying, Start / Back like most games, rarely used actions on
 * the d-pad (the left thumb has to leave the throttle stick, so they are not hit by accident).
 * The bumpers stay free: index fingers rest on them (and next to RT when it is the throttle).
 */
export const STANDARD_BUTTONS: Record<ButtonAction, number> = {
  next: 0, // A
  reset: 1, // B
  mode: 2, // X
  view: 3, // Y
  pause: 9, // Start
  menu: 8, // Back
  tutorial: 12, // d-pad up
  demo: 13, // d-pad down
  mute: 14, // d-pad left
  turtle: 15, // d-pad right
};

/** Defaults shipped by earlier versions (A = reset ...), migrated on load. */
const LEGACY_STANDARD_BUTTONS: Partial<Record<ButtonAction, number>> = { reset: 0, mode: 1, view: 3, menu: 9, pause: 8 };

/** The previous default layout (RB = pause, LB = demo, Back = tutorial, Start = menu). */
const PREVIOUS_STANDARD_BUTTONS: Record<ButtonAction, number> = {
  next: 0,
  reset: 1,
  mode: 2,
  view: 3,
  pause: 5,
  demo: 4,
  tutorial: 8,
  menu: 9,
  mute: -1,
  turtle: -1,
};

/** True when every stored binding equals that layout (profiles saved before some actions existed lack those keys). */
function untouched(btns: Record<string, unknown>, layout: Record<ButtonAction, number>): boolean {
  const core: ButtonAction[] = ['reset', 'mode', 'view', 'menu', 'pause'];
  return core.every((a) => a in btns) && Object.entries(btns).every(([a, b]) => !(a in layout) || layout[a as ButtonAction] === b);
}

export const INPUT_PRESETS: Record<string, InputPreset> = {
  gamepad: {
    get label() { return tr('padMode2'); },
    profile: () => ({
      map: {
        throttle: { axis: 1, invert: true },
        yaw: { axis: 0, invert: false },
        pitch: { axis: 3, invert: true },
        roll: { axis: 2, invert: false },
      },
      throttleMode: 'spring',
      triggerButton: 7,
      calibMin: [],
      calibMax: [],
      deadband: 0.08,
      buttons: { ...STANDARD_BUTTONS },
      rumble: true,
      tx: defaultTx(),
    }),
  },
  gamepadTrigger: {
    get label() { return tr('padTrigger'); },
    profile: () => ({
      ...INPUT_PRESETS.gamepad.profile(),
      map: {
        throttle: { axis: 1, invert: true },
        yaw: { axis: 0, invert: false },
        pitch: { axis: 3, invert: true },
        roll: { axis: 2, invert: false },
      },
      throttleMode: 'trigger',
    }),
  },
  transmitter: {
    get label() { return tr('usbRadio'); },
    profile: () => ({
      map: {
        roll: { axis: 0, invert: false },
        pitch: { axis: 1, invert: false },
        throttle: { axis: 2, invert: false },
        yaw: { axis: 3, invert: false },
      },
      throttleMode: 'absolute',
      triggerButton: 7,
      calibMin: [],
      calibMax: [],
      deadband: 0.02,
      buttons: { ...NO_BUTTONS },
      rumble: false,
      tx: defaultTx(),
    }),
  },
};

/** Default profile for a newly seen controller. */
export function defaultProfileFor(pad: { mapping: string }): InputProfile {
  return pad.mapping === 'standard' ? INPUT_PRESETS.gamepad.profile() : INPUT_PRESETS.transmitter.profile();
}

export function defaultSettings(): Settings {
  return {
    language: 'auto',
    courseId: DEFAULT_COURSE_ID,
    input: {
      source: 'auto',
      gamepadIndex: -1,
      profiles: {},
    },
    rates: {
      roll: { center: 70, max: 670, expo: 0.54 },
      pitch: { center: 70, max: 670, expo: 0.54 },
      yaw: { center: 70, max: 540, expo: 0.3 },
    },
    fc: defaultFc(),
    // the beginner airframe (see presets.ts): gentle power and a low camera
    quad: {
      mass: 0.65,
      twr: 4,
      motorTau: 0.02,
      dragScale: 1,
      cameraTilt: 12,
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
      trainerLimit: 20,
      showSticks: false,
      gateGuide: false,
      gateSize: DEFAULT_GATE_SIZE,
    },
    wind: {
      strength: 1,
      direction: -1,
      gust: 1,
    },
    graphics: {
      shadows: true,
      adaptive: true,
      pixelRatio: Math.min(2, globalThis.devicePixelRatio ?? 1),
    },
    // off by default, like Betaflight's OSD elements
    osd: {
      horizon: false,
      sidebars: false,
      hSpeed: true,
      vSpeed: true,
      speedUnit: 'kmh',
      batteryPct: true,
      capAlarmMah: 1200,
    },
    video: {
      goggleAspect: '4:3',
      goggleFov: GOGGLE_FOV.initial,
      analogNoise: 0,
      stabilizer: 'off',
      horizonLock: false,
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

/** Rebuilds a stored controller profile on top of current defaults, migrating old button layouts. */
export function profileFromSaved(id: string, saved: unknown): InputProfile {
  // Chrome/Edge ids of standard-mapping pads contain "STANDARD GAMEPAD"; use matching defaults so new fields get sensible values
  const base = /STANDARD GAMEPAD/i.test(id) ? INPUT_PRESETS.gamepad.profile() : INPUT_PRESETS.transmitter.profile();
  mergeInto(base as unknown as Record<string, unknown>, saved);
  const btns = (saved as { buttons?: Record<string, unknown> } | null)?.buttons ?? {};
  const legacy = Object.entries(LEGACY_STANDARD_BUTTONS).every(([a, b]) => btns[a] === b);
  if (legacy || untouched(btns, PREVIOUS_STANDARD_BUTTONS)) {
    // untouched old defaults: switch to the current layout
    base.buttons = { ...STANDARD_BUTTONS };
  } else {
    // actions added after the profile was saved: don't let their default steal a button already in use
    for (const a of BUTTON_ACTIONS) {
      if (a in btns) continue;
      const b = base.buttons[a];
      if (b >= 0 && BUTTON_ACTIONS.some((o) => o !== a && base.buttons[o] === b)) base.buttons[a] = -1;
    }
  }
  sanitizeTx(base.tx);
  return base;
}

/**
 * Overwrites `target` with `src` while keeping the identity of every nested object, so UI
 * controls that hold a reference to e.g. `settings.rates` keep working after a reset.
 */
export function replaceInPlace(target: Record<string, unknown>, src: Record<string, unknown>): void {
  for (const k of Object.keys(target)) if (!(k in src)) delete target[k];
  for (const [k, v] of Object.entries(src)) {
    const t = target[k];
    const plain = (o: unknown): o is Record<string, unknown> => !!o && typeof o === 'object' && !Array.isArray(o);
    if (plain(t) && plain(v)) replaceInPlace(t, v);
    else target[k] = v;
  }
}

/** Earlier versions stored { throttle: { mid, expo, limit } }; map it onto the Betaflight-style fields. */
export function migrateThrottle(s: Settings, parsed: unknown): void {
  const p = parsed as { fc?: unknown; throttle?: { mid?: unknown; expo?: unknown; limit?: unknown } } | null;
  if (!p || p.fc || !p.throttle) return;
  const { mid, expo, limit } = p.throttle;
  if (typeof mid === 'number') s.fc.thrMid = mid;
  if (typeof expo === 'number') s.fc.thrExpo = expo;
  if (typeof limit === 'number' && limit < 1) {
    s.fc.throttleLimitType = 'scale';
    s.fc.throttleLimitPercent = limit;
  }
}

/** OFF (and anything unknown) was the same as no limit: SCALE at 100 %. */
export function migrateThrottleLimit(s: Settings): void {
  const t: string = s.fc.throttleLimitType;
  if (t !== 'scale' && t !== 'clip') {
    s.fc.throttleLimitType = 'scale';
    s.fc.throttleLimitPercent = 1;
  }
}

export function loadSettings(): Settings {
  const s = defaultSettings();
  try {
    const raw = storage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      mergeInto(s as unknown as Record<string, unknown>, parsed);
      if (!isLanguage(s.language)) s.language = 'auto';
      migrateThrottle(s, parsed);
      if (!Object.hasOwn(GOGGLE_ASPECTS, s.video.goggleAspect)) s.video.goggleAspect = '4:3';
      const fov = s.video.goggleFov;
      if (!Number.isInteger(fov) || fov < GOGGLE_FOV.min || fov > GOGGLE_FOV.max) s.video.goggleFov = GOGGLE_FOV.initial;
      if (s.video.analogNoise < 0 || s.video.analogNoise > 1) s.video.analogNoise = 0;
      if (!['off', 'normal', 'strong'].includes(s.video.stabilizer)) s.video.stabilizer = 'off';
      if (!COURSES.some((c) => c.id === s.courseId)) s.courseId = DEFAULT_COURSE_ID;
      if (s.osd.speedUnit !== 'kmh' && s.osd.speedUnit !== 'ms') s.osd.speedUnit = 'kmh';
      migrateThrottleLimit(s);
      if (!FLIGHT_MODES.includes(s.sim.mode)) s.sim.mode = 'angle';
      if (!(GATE_SIZES as readonly number[]).includes(s.sim.gateSize)) s.sim.gateSize = DEFAULT_GATE_SIZE;
      // profiles are a dynamic map: merge each one onto a full default profile
      const profiles = parsed?.input?.profiles;
      if (profiles && typeof profiles === 'object') {
        for (const [id, p] of Object.entries(profiles)) s.input.profiles[id] = profileFromSaved(id, p);
      }
    }
  } catch {
    // ignore corrupt settings
  }
  return s;
}

export function saveSettings(s: Settings): void {
  storage.setItem(KEY, JSON.stringify(s));
}
