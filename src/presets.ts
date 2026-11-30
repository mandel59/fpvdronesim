import { defaultSettings, type Settings } from './settings';

/**
 * Airframe / handling presets. Each covers the settings that decide how hard the quad is to fly
 * (power, camera tilt, angle limit, rates, FC throttle curve, turbulence); everything else (input
 * mapping, video, OSD...) is left alone.
 */
export interface FlightPreset {
  id: 'beginner' | 'standard';
  name: string;
  description: string;
  /** the values this preset sets */
  values: PresetValues;
}

export interface PresetValues {
  twr: number;
  cameraTilt: number;
  maxAngle: number;
  turbulence: number;
  rates: Settings['rates'];
  thrMid: number;
  thrExpo: number;
}

function valuesOf(s: Settings): PresetValues {
  return {
    twr: s.quad.twr,
    cameraTilt: s.quad.cameraTilt,
    maxAngle: s.sim.maxAngle,
    turbulence: s.sim.turbulence,
    rates: structuredClone(s.rates),
    thrMid: s.fc.thrMid,
    thrExpo: s.fc.thrExpo,
  };
}

export const PRESETS: FlightPreset[] = [
  {
    id: 'beginner',
    name: '初心者向け',
    description:
      '穏やかな機体：推力重量比 4（ホバリングがスロットル約 40%）、ホバリング付近がなめらかなスロットルカーブ、浅めの最大傾き、遅めのレート、少ない乱気流、地面が見えやすいカメラ角度。',
    values: {
      twr: 4,
      cameraTilt: 12,
      maxAngle: 38,
      turbulence: 0.25,
      rates: {
        roll: { center: 70, max: 450, expo: 0.4 },
        pitch: { center: 70, max: 450, expo: 0.4 },
        yaw: { center: 70, max: 330, expo: 0.3 },
      },
      // thr_mid at the hover of a TWR 4 quad (~40 % at nominal voltage), flattened around it
      thrMid: 0.4,
      thrExpo: 0.35,
    },
  },
  {
    id: 'standard',
    name: '標準（5 インチ機）',
    description: 'レース・フリースタイル用の 5 インチ機に近い設定（推力重量比 7、Betaflight 初期値に近いレート）。初期設定と同じです。',
    values: valuesOf(defaultSettings()),
  },
];

export function applyPreset(s: Settings, p: FlightPreset): void {
  const v = p.values;
  s.quad.twr = v.twr;
  s.quad.cameraTilt = v.cameraTilt;
  s.sim.maxAngle = v.maxAngle;
  s.sim.turbulence = v.turbulence;
  // assign in place: settings controls keep references to the rate objects
  for (const ax of ['roll', 'pitch', 'yaw'] as const) Object.assign(s.rates[ax], v.rates[ax]);
  s.fc.thrMid = v.thrMid;
  s.fc.thrExpo = v.thrExpo;
}

/** The preset the current settings match exactly, or null when customised. */
export function matchingPreset(s: Settings): FlightPreset | null {
  const cur = JSON.stringify(valuesOf(s));
  return PRESETS.find((p) => JSON.stringify(p.values) === cur) ?? null;
}
