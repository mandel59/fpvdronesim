import { describe, expect, it } from 'vitest';
import { bladePassHz, distanceGain, noiseAmplitude, toneAmplitude } from '../src/audio';

const db = (r: number) => 20 * Math.log10(r);

describe('motor sound source (physical)', () => {
  it('sounds at the blade-pass frequency of a 3-blade 5-inch prop', () => {
    expect(bladePassHz(1)).toBeCloseTo((28000 * 3) / 60, 6); // 1400 Hz at full on a nominal pack
    expect(bladePassHz(0.13)).toBeGreaterThan(150); // idle ~3,600 rpm
    expect(bladePassHz(0.13)).toBeLessThan(200);
    expect(bladePassHz(0)).toBe(0);
  });

  it('rotor noise pressure follows rpm^2.5 (about +15 dB per doubling)', () => {
    expect(db(toneAmplitude(1) / toneAmplitude(0.5))).toBeCloseTo(15.05, 1);
    // idle to full is a ~45 dB span at the source
    expect(db(toneAmplitude(1.1) / toneAmplitude(0.13))).toBeGreaterThan(40);
    expect(toneAmplitude(0)).toBe(0);
  });

  it('wind noise grows with speed, prop noise with rpm', () => {
    expect(noiseAmplitude(0.4, 30)).toBeGreaterThan(noiseAmplitude(0.4, 10) * 2);
    expect(noiseAmplitude(1, 0)).toBeGreaterThan(noiseAmplitude(0.4, 0) * 5);
  });

  it('spreads as 1/r beyond the near field', () => {
    expect(distanceGain(0)).toBe(1);
    expect(distanceGain(60) / distanceGain(30)).toBeCloseTo(31.5 / 61.5, 6);
  });
});
