import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { applyPreset, matchingPreset, PRESETS } from '../src/presets';
import { Quad } from '../src/quad';
import { defaultSettings } from '../src/settings';

const byId = (id: string) => PRESETS.find((p) => p.id === id)!;

describe('airframe presets', () => {
  it('the defaults are the beginner airframe', () => {
    expect(matchingPreset(defaultSettings())?.id).toBe('beginner');
  });

  it('change only the airframe settings, in place, and are recognised', () => {
    const s = defaultSettings();
    const quad = s.quad;
    const others = JSON.stringify({ rates: s.rates, fc: s.fc, sim: s.sim, video: s.video });
    applyPreset(s, byId('standard'));
    expect(s.quad).toBe(quad); // same object (UI controls hold it)
    expect(s.quad.twr).toBe(7);
    expect(s.quad.cameraTilt).toBe(25);
    expect(JSON.stringify({ rates: s.rates, fc: s.fc, sim: s.sim, video: s.video })).toBe(others); // nothing else touched
    expect(matchingPreset(s)?.id).toBe('standard');
    s.quad.mass += 0.05;
    expect(matchingPreset(s)).toBeNull();
    applyPreset(s, byId('beginner'));
    expect(matchingPreset(s)?.id).toBe('beginner');
  });

  it('beginner hovers at about 40 % throttle', () => {
    let lo = 0, hi = 1;
    for (let k = 0; k < 18; k++) {
      const mid = (lo + hi) / 2;
      const q = new Quad({ turbulence: 0, battery: false, twr: byId('beginner').values.twr });
      q.reset(new Vector3(0, 50, 0), 0);
      q.armed = true;
      for (let i = 0; i < 500; i++) q.step(0.001, mid, new Vector3(), null);
      if (q.vel.y > 0) hi = mid;
      else lo = mid;
    }
    expect(lo).toBeGreaterThan(0.35);
    expect(lo).toBeLessThan(0.45);
  });
});
