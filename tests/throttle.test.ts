import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { Quad } from '../src/quad';
import { hoverThrottle, midForHover, throttleCurve } from '../src/throttle';

describe('throttle curve', () => {
  it('is linear by default', () => {
    const c = { mid: 0.5, expo: 0, limit: 1 };
    for (const x of [0, 0.2, 0.5, 0.8, 1]) expect(throttleCurve(x, c)).toBeCloseTo(x, 9);
  });

  it('keeps end points and mid, and flattens around mid with expo', () => {
    const c = { mid: 0.3, expo: 0.6, limit: 1 };
    expect(throttleCurve(0, c)).toBeCloseTo(0, 9);
    expect(throttleCurve(0.3, c)).toBeCloseTo(0.3, 9);
    expect(throttleCurve(1, c)).toBeCloseTo(1, 9);
    const h = 0.01;
    const slope = (throttleCurve(0.3 + h, c) - throttleCurve(0.3 - h, c)) / (2 * h);
    expect(slope).toBeCloseTo(0.4, 2);
    // monotonic
    let prev = -1;
    for (let i = 0; i <= 100; i++) {
      const y = throttleCurve(i / 100, { mid: 0.3, expo: 1, limit: 1 });
      expect(y).toBeGreaterThanOrEqual(prev);
      prev = y;
    }
  });

  it('scales by limit', () => {
    expect(throttleCurve(1, { mid: 0.5, expo: 0.3, limit: 0.7 })).toBeCloseTo(0.7, 9);
  });

  it('midForHover puts the curve mid on the hover output for any expo / limit', () => {
    const hover = hoverThrottle(7);
    for (const limit of [1, 0.8, 0.6]) {
      const mid = midForHover(hover, limit)!;
      for (const expo of [0, 0.5, 1]) expect(throttleCurve(mid, { mid, expo, limit })).toBeCloseTo(hover, 9);
    }
    expect(midForHover(hover, 0.25)).toBeNull();
  });

  it('hoverThrottle matches the physics', () => {
    const thr = hoverThrottle(7);
    const q = new Quad({ turbulence: 0, battery: false, twr: 7 });
    q.reset(new Vector3(0, 100, 0), 0);
    q.armed = true;
    for (let i = 0; i < 1000; i++) q.step(0.001, thr, new Vector3(), null);
    expect(Math.abs(q.vel.y)).toBeLessThan(0.15);
  });
});
