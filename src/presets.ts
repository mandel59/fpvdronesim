import { defaultSettings, type Settings } from './settings';

/**
 * Airframe presets: they set exactly the airframe tab (weight, thrust-to-weight, motor response,
 * drag, camera tilt) and nothing on other tabs, so what a preset changes is what you see next to it.
 */
export interface FlightPreset {
  id: 'beginner' | 'standard';
  name: string;
  description: string;
  values: PresetValues;
}

export type PresetValues = Pick<Settings['quad'], 'mass' | 'twr' | 'motorTau' | 'dragScale' | 'cameraTilt'>;

function valuesOf(s: Settings): PresetValues {
  const { mass, twr, motorTau, dragScale, cameraTilt } = s.quad;
  return { mass, twr, motorTau, dragScale, cameraTilt };
}

/** A 5-inch race / freestyle quad. */
const STANDARD: PresetValues = { mass: 0.65, twr: 7, motorTau: 0.02, dragScale: 1, cameraTilt: 25 };

export const PRESETS: FlightPreset[] = [
  {
    id: 'beginner',
    name: '初心者向け',
    description: '穏やかな機体：推力重量比 4（ホバリングがスロットル約 40% で、高度を合わせやすい）、地面が見えやすいカメラ角度 12°。初期設定と同じです。',
    values: valuesOf(defaultSettings()), // the default airframe
  },
  {
    id: 'standard',
    name: '標準（5 インチ機）',
    description: 'レース・フリースタイル用の 5 インチ機：推力重量比 7、カメラ角度 25°。',
    values: STANDARD,
  },
];

export function applyPreset(s: Settings, p: FlightPreset): void {
  Object.assign(s.quad, p.values); // in place: the sliders hold this object
}

/** The preset the airframe settings match exactly, or null when customised. */
export function matchingPreset(s: Settings): FlightPreset | null {
  const cur = valuesOf(s);
  return PRESETS.find((p) => (Object.keys(cur) as (keyof PresetValues)[]).every((k) => p.values[k] === cur[k])) ?? null;
}
