import { Euler, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { CameraStabilizer, levelHorizon, STAB_PARAMS, stabFovScale } from '../src/stabilizer';

const DEG = Math.PI / 180;
const qe = (x: number, y: number, z: number) => new Quaternion().setFromEuler(new Euler(x * DEG, y * DEG, z * DEG, 'YXZ'));

describe('camera stabilizer', () => {
  it('passes the frame orientation through when off', () => {
    const s = new CameraStabilizer();
    const t = qe(10, 20, 30);
    expect(s.update(t, 1 / 60, 'off', false).angleTo(t)).toBeLessThan(1e-6);
    expect(stabFovScale('off')).toBe(1);
    expect(stabFovScale('strong')).toBeCloseTo(0.8, 9);
  });

  it('suppresses small fast jitter much better than it lags', () => {
    const s = new CameraStabilizer();
    const base = qe(-20, 30, 0);
    let raw2 = 0, stab2 = 0;
    for (let i = 0; i < 600; i++) {
      // ±2° high-frequency shake around a fixed attitude
      const j = qe(2 * Math.sin(i * 2.1), 2 * Math.sin(i * 1.7 + 1), 2 * Math.sin(i * 2.9 + 2));
      const target = base.clone().multiply(j);
      const out = s.update(target, 1 / 60, 'normal', false);
      if (i > 60) {
        raw2 += target.angleTo(base) ** 2;
        stab2 += out.angleTo(base) ** 2;
      }
    }
    expect(Math.sqrt(stab2) / Math.sqrt(raw2)).toBeLessThan(0.4);
  });

  it('never lags the frame by more than the crop margin', () => {
    const s = new CameraStabilizer();
    s.update(qe(0, 0, 0), 1 / 60, 'strong', false);
    const turned = qe(0, 90, 0);
    const out = s.update(turned, 1 / 60, 'strong', false);
    expect(out.angleTo(turned)).toBeLessThanOrEqual(STAB_PARAMS.strong.margin + 1e-6);
    // and catches up while the frame holds still
    for (let i = 0; i < 120; i++) s.update(turned, 1 / 60, 'strong', false);
    expect(s.q.angleTo(turned)).toBeLessThan(0.5 * DEG);
  });

  it('horizon lock removes roll but keeps where the camera looks', () => {
    const rolled = qe(-15, 40, 35);
    const lv = levelHorizon(rolled, new Quaternion());
    const fwdA = new Vector3(0, 0, -1).applyQuaternion(rolled);
    const fwdB = new Vector3(0, 0, -1).applyQuaternion(lv);
    expect(fwdA.angleTo(fwdB)).toBeLessThan(1e-6);
    const right = new Vector3(1, 0, 0).applyQuaternion(lv);
    expect(Math.abs(right.y)).toBeLessThan(1e-6);
    expect(new Vector3(0, 1, 0).applyQuaternion(lv).y).toBeGreaterThan(0);
  });
});
