import { tr } from './i18n';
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
    get name() { return tr('beginner'); },
    get description() { return tr('beginnerInfo'); },
    values: valuesOf(defaultSettings()), // the default airframe
  },
  {
    id: 'standard',
    get name() { return tr('standard'); },
    get description() { return tr('standardInfo'); },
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
