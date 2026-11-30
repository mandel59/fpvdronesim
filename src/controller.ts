import { Vector3 } from 'three';
import type { Quad } from './quad';
import { actualRate } from './rates';
import type { Settings } from './settings';

export interface Sticks {
  throttle: number; // 0..1
  yaw: number; // -1..1, + = right
  pitch: number; // -1..1, + = forward (nose down)
  roll: number; // -1..1, + = right
}

const DEG = Math.PI / 180;
const ANGLE_GAIN = 8;
const ANGLE_RATE_LIMIT = 12;
const _up = new Vector3();

/** Converts stick input into a body-frame rate setpoint (rad/s), depending on flight mode. */
export function rateSetpoint(st: Sticks, quad: Quad, s: Settings, out: Vector3): Vector3 {
  const yawRate = actualRate(st.yaw, s.rates.yaw) * DEG;
  let rollRate: number, pitchRate: number;
  if (s.sim.mode === 'acro') {
    rollRate = actualRate(st.roll, s.rates.roll) * DEG;
    pitchRate = actualRate(st.pitch, s.rates.pitch) * DEG;
  } else {
    const up = quad.upInBody(_up);
    const roll = Math.atan2(-up.x, up.y);
    const pitch = Math.atan2(up.z, up.y);
    const maxA = s.sim.maxAngle * DEG;
    rollRate = clamp(ANGLE_GAIN * (st.roll * maxA - roll), -ANGLE_RATE_LIMIT, ANGLE_RATE_LIMIT);
    pitchRate = clamp(ANGLE_GAIN * (st.pitch * maxA - pitch), -ANGLE_RATE_LIMIT, ANGLE_RATE_LIMIT);
  }
  // pitch forward = -X rotation, yaw right = -Y rotation, roll right = -Z rotation
  return out.set(-pitchRate, -yawRate, -rollRate);
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
