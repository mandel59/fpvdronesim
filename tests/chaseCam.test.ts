import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { ChaseHeading } from '../src/chaseCam';

const DEG = Math.PI / 180;
const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);
const axisAngle = (axis: Vector3, deg: number) => new Quaternion().setFromAxisAngle(axis, deg * DEG);

/** Runs a body-frame rotation (deg/s about a body axis) from a yawed start and returns the max heading change. */
function maneuver(startYawDeg: number, bodyAxis: Vector3, totalDeg: number, seconds: number) {
  const q = axisAngle(Y, startYawDeg);
  const h = new ChaseHeading();
  h.reset(q);
  const start = h.dir.clone();
  const dt = 1 / 60;
  const steps = Math.round(seconds / dt);
  let maxDev = 0;
  for (let i = 0; i < steps; i++) {
    q.multiply(axisAngle(bodyAxis, totalDeg / steps)); // body-frame rotation
    h.update(q, dt);
    maxDev = Math.max(maxDev, h.dir.angleTo(start) / DEG);
  }
  for (let i = 0; i < 60; i++) h.update(q, dt);
  return { maxDev, end: h.dir.angleTo(start) / DEG, dir: h.dir.clone() };
}

describe('chase camera heading', () => {
  it('stays behind through a front flip and a back flip', () => {
    for (const deg of [360, -360]) {
      const r = maneuver(30, X, deg, 0.6);
      expect(r.maxDev).toBeLessThan(5);
      expect(r.end).toBeLessThan(1);
    }
  });

  it('stays behind through a roll', () => {
    const r = maneuver(-70, Z, 360, 0.5);
    expect(r.maxDev).toBeLessThan(5);
  });

  it('does not turn around while flying inverted after half a flip', () => {
    const r = maneuver(0, X, 180, 0.4);
    expect(r.end).toBeLessThan(1);
  });

  it('follows an ordinary yaw turn', () => {
    const r = maneuver(0, Y, 90, 1.5);
    expect(Math.abs(r.end - 90)).toBeLessThan(2);
  });

  it('follows yaw while pitched forward (banked cruise)', () => {
    const q = axisAngle(Y, 0).multiply(axisAngle(X, -40));
    const h = new ChaseHeading();
    h.reset(q);
    for (let i = 0; i < 120; i++) {
      q.premultiply(axisAngle(Y, 1)); // world-frame yaw, 1°/frame
      h.update(q, 1 / 60);
    }
    for (let i = 0; i < 60; i++) h.update(q, 1 / 60);
    const nose = new Vector3(0, 0, -1).applyQuaternion(q).setY(0).normalize();
    expect(h.dir.angleTo(nose) / DEG).toBeLessThan(2);
  });
});
