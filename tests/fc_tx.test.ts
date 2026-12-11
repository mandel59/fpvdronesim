import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { defaultFc, fcThrottle, fcThrottleInverse, sagMotorRange, thrCurve, thrMidForMixer, throttleLimit } from '../src/fc';
import { stickForMixer, throttlePath } from '../src/throttlePath';
import { Quad } from '../src/quad';
import { defaultSettings, migrateThrottle, migrateThrottleLimit } from '../src/settings';
import { defaultTx, evalCurve, isMonotone, linearCurve, sanitizeTx, txExpo, txThrottle } from '../src/transmitter';

describe('transmitter (EdgeTX-like)', () => {
  it('expo keeps end points and flattens the centre', () => {
    expect(txExpo(0.5, 0)).toBeCloseTo(0.5, 9);
    expect(txExpo(1, 60)).toBeCloseTo(1, 9);
    expect(txExpo(-1, 60)).toBeCloseTo(-1, 9);
    expect(txExpo(0.3, 60)).toBeLessThan(0.3);
  });

  it('linear curve is the identity, smooth curve passes through the points', () => {
    const lin = linearCurve();
    for (const x of [-1, -0.6, 0, 0.3, 1]) {
      expect(evalCurve(x, lin, false)).toBeCloseTo(x, 9);
      expect(evalCurve(x, lin, true)).toBeCloseTo(x, 9);
    }
    const pts = [-100, -20, 10, 40, 100];
    pts.forEach((v, i) => expect(evalCurve(-1 + i * 0.5, pts, true)).toBeCloseTo(v / 100, 9));
    expect(evalCurve(-0.75, pts, false)).toBeCloseTo(-0.6, 9);
  });

  it('smooth curve stays between neighbouring points, level where they are level', () => {
    for (const pts of [[-100, -30, -30, -30, 100], [-100, -40, -30, -20, 100], [-100, -100, 0, 100, 100], [-100, 60, -20, 0, 100], [100, 90, 0, -5, -100]]) {
      for (let i = 0; i < 4; i++) {
        const lo = Math.min(pts[i], pts[i + 1]) / 100, hi = Math.max(pts[i], pts[i + 1]) / 100;
        let prev = pts[i] / 100;
        for (let k = 0; k <= 50; k++) {
          const y = evalCurve(-1 + (i + k / 50) / 2, pts, true);
          expect(y).toBeGreaterThanOrEqual(lo - 1e-9);
          expect(y).toBeLessThanOrEqual(hi + 1e-9);
          expect((y - prev) * Math.sign(pts[i + 1] - pts[i])).toBeGreaterThanOrEqual(-1e-9);
          prev = y;
        }
      }
    }
    expect(evalCurve(0.2, [-100, -30, -30, -30, 100], true)).toBeCloseTo(-0.3, 9);
    // slope at the centre: the mean of 10 and 80 % per segment is 45, held to 3 x 10
    const pts = [-100, -10, 0, 80, 100], h = 1e-4;
    expect((evalCurve(h, pts, true) - evalCurve(0, pts, true)) / h).toBeCloseTo(0.6, 2); // per unit x: 2 segments
  });

  it('throttle curve maps the 0..1 throttle range', () => {
    const tx = defaultTx();
    expect(txThrottle(0, tx)).toBeCloseTo(0, 9);
    expect(txThrottle(0.37, tx)).toBeCloseTo(0.37, 9);
    tx.thrCurve = [-100, -40, 0, 50, 100];
    expect(txThrottle(0.25, tx)).toBeCloseTo(0.3, 9);
  });

  it('repairs stored curves', () => {
    const tx = defaultTx();
    tx.thrCurve = [1, 2];
    sanitizeTx(tx);
    expect(tx.thrCurve).toEqual(linearCurve());
    tx.thrCurve = [-300, 0, 0, 0, 500];
    sanitizeTx(tx);
    expect(tx.thrCurve).toEqual([-100, 0, 0, 0, 100]);
  });
});

describe('flight controller (Betaflight-like)', () => {
  it('thr_mid / thr_expo: mid fixed, slope 1 - expo there, ends fixed', () => {
    const fc = { ...defaultFc(), thrMid: 0.3, thrExpo: 0.6 };
    expect(thrCurve(0, fc)).toBeCloseTo(0, 9);
    expect(thrCurve(0.3, fc)).toBeCloseTo(0.3, 9);
    expect(thrCurve(1, fc)).toBeCloseTo(1, 9);
    const h = 0.001;
    expect((thrCurve(0.3 + h, fc) - thrCurve(0.3 - h, fc)) / (2 * h)).toBeCloseTo(0.4, 2);
    expect(thrCurve(0.5, defaultFc())).toBeCloseTo(0.5, 9);
  });

  it('throttle limit scale / clip', () => {
    const fc = { ...defaultFc(), throttleLimitPercent: 0.8 };
    expect(throttleLimit(1, { ...fc, throttleLimitPercent: 1 })).toBe(1); // default: SCALE 100 % = no limit
    expect(throttleLimit(0.5, { ...fc, throttleLimitType: 'scale' })).toBeCloseTo(0.4, 9);
    expect(throttleLimit(0.5, { ...fc, throttleLimitType: 'clip' })).toBe(0.5);
    expect(throttleLimit(0.9, { ...fc, throttleLimitType: 'clip' })).toBe(0.8);
  });

  it('inverse round-trips', () => {
    const fc = { ...defaultFc(), thrMid: 0.35, thrExpo: 0.5, throttleLimitType: 'scale' as const, throttleLimitPercent: 0.8 };
    for (const rc of [0.1, 0.35, 0.7]) expect(fcThrottleInverse(fcThrottle(rc, fc), fc)).toBeCloseTo(rc, 6);
  });

  it('sag compensation: attenuation only while above the warning voltage', () => {
    expect(sagMotorRange(16.4, 4, 0)).toBe(1);
    expect(sagMotorRange(16.4, 4, 1)).toBeCloseTo(1 - 2.4 / 16.4, 9);
    expect(sagMotorRange(14.0, 4, 1)).toBeCloseTo(1, 9);
    expect(sagMotorRange(13.0, 4, 1)).toBeCloseTo(1, 9);
  });

  it('sag compensation keeps the hover throttle nearly constant as the battery drains', () => {
    const hoverAt = (usedAh: number, comp: number) => {
      let lo = 0, hi = 1;
      for (let k = 0; k < 18; k++) {
        const mid = (lo + hi) / 2;
        const q = new Quad({ turbulence: 0, battery: true, vbatSagComp: comp });
        q.reset(new Vector3(0, 100, 0), 0);
        q.battery.usedAh = usedAh;
        q.battery.update(0, 10);
        q.battery.vFiltered = q.battery.voltage;
        q.armed = true;
        for (let i = 0; i < 400; i++) q.step(0.001, mid, new Vector3(), null);
        if (q.vel.y > 0) hi = mid;
        else lo = mid;
      }
      return lo;
    };
    const plainFull = hoverAt(0, 0), plainLow = hoverAt(1.1, 0);
    const compFull = hoverAt(0, 1), compLow = hoverAt(1.1, 1);
    // without compensation the hover point moves a lot, with it much less
    expect(plainLow - plainFull).toBeGreaterThan(0.04);
    expect(Math.abs(compLow - compFull)).toBeLessThan((plainLow - plainFull) / 2);
  });
});

describe('composite throttle path', () => {
  it('composes transmitter and FC, keyboard skips the transmitter', () => {
    const tx = defaultTx();
    tx.thrCurve = [-100, -40, 0, 50, 100];
    const fc = { ...defaultFc(), throttleLimitType: 'scale' as const, throttleLimitPercent: 0.8 };
    const p = throttlePath(0.25, tx, fc);
    expect(p.channel).toBeCloseTo(0.3, 9);
    expect(p.mixer).toBeCloseTo(0.24, 9);
    expect(throttlePath(0.25, null, fc).mixer).toBeCloseTo(0.2, 9);
  });

  it('stickForMixer inverts the composite', () => {
    const tx = defaultTx();
    tx.thrCurve = [-100, -60, -30, 40, 100];
    tx.thrSmooth = true;
    const fc = { ...defaultFc(), thrMid: 0.3, thrExpo: 0.5 };
    const s = stickForMixer(0.27, tx, fc)!;
    expect(throttlePath(s, tx, fc).mixer).toBeCloseTo(0.27, 3);
    expect(stickForMixer(0.9, tx, { ...fc, throttleLimitType: 'clip', throttleLimitPercent: 0.8 })).toBeNull();
  });

  it('thrMidForMixer puts thr_mid at the hover mixer throttle for every limit type', () => {
    const base = { ...defaultFc(), thrExpo: 0.5, throttleLimitPercent: 0.8 };
    for (const throttleLimitType of ['scale', 'clip'] as const) {
      const fc = { ...base, throttleLimitType };
      const mid = thrMidForMixer(0.26, fc)!;
      expect(fcThrottle(mid, { ...fc, thrMid: mid })).toBeCloseTo(0.26, 9);
    }
    expect(thrMidForMixer(0.9, { ...base, throttleLimitType: 'clip' })).toBeNull();
  });

  it('detects non-monotonic transmitter curves', () => {
    const tx = defaultTx();
    expect(isMonotone(tx)).toBe(true);
    tx.thrCurve = [-100, 20, 0, 50, 100];
    expect(isMonotone(tx)).toBe(false);
  });
});

describe('settings migration', () => {
  it('maps the old throttle curve onto Betaflight fields', () => {
    const s = defaultSettings();
    migrateThrottle(s, { throttle: { mid: 0.27, expo: 0.4, limit: 0.8 } });
    expect(s.fc).toMatchObject({ thrMid: 0.27, thrExpo: 0.4, throttleLimitType: 'scale', throttleLimitPercent: 0.8 });
    const t = defaultSettings();
    migrateThrottle(t, { throttle: { mid: 0.3, expo: 0, limit: 1 } });
    expect(t.fc).toMatchObject({ throttleLimitType: 'scale', throttleLimitPercent: 1 });
    // a saved OFF becomes SCALE 100 % (same behaviour), whatever percent was stored with it
    const u = defaultSettings();
    (u.fc as { throttleLimitType: string }).throttleLimitType = 'off';
    u.fc.throttleLimitPercent = 0.6;
    migrateThrottleLimit(u);
    expect(u.fc).toMatchObject({ throttleLimitType: 'scale', throttleLimitPercent: 1 });
  });
});
