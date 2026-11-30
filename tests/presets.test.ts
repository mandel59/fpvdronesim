import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { fcThrottle } from '../src/fc';
import { applyPreset, matchingPreset, PRESETS } from '../src/presets';
import { Quad } from '../src/quad';
import { defaultSettings } from '../src/settings';

const byId = (id: string) => PRESETS.find((p) => p.id === id)!;

describe('handling presets', () => {
  it('the defaults are the standard preset', () => {
    expect(matchingPreset(defaultSettings())?.id).toBe('standard');
  });

  it('applies in place and is recognised; editing a value makes it custom', () => {
    const s = defaultSettings();
    const roll = s.rates.roll;
    applyPreset(s, byId('beginner'));
    expect(s.rates.roll).toBe(roll); // same object (UI controls hold it)
    expect(s.quad.twr).toBe(4);
    expect(matchingPreset(s)?.id).toBe('beginner');
    s.rates.roll.max += 10;
    expect(matchingPreset(s)).toBeNull();
    applyPreset(s, byId('standard'));
    expect(matchingPreset(s)?.id).toBe('standard');
  });

  it('beginner: thr_mid sits at the hover of the TWR 4 quad', () => {
    const s = defaultSettings();
    applyPreset(s, byId('beginner'));
    const q = new Quad({ turbulence: 0, battery: false, twr: s.quad.twr });
    q.reset(new Vector3(0, 50, 0), 0);
    q.armed = true;
    for (let i = 0; i < 1500; i++) q.step(0.001, fcThrottle(s.fc.thrMid, s.fc), new Vector3(), null);
    // within a few % of hover (the battery moves the real hover point by more than that)
    expect(Math.abs(q.vel.y)).toBeLessThan(0.6);
  });
});
