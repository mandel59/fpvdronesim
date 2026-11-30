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

/** Betaflight acro trainer: correction gain (1/s) and look-ahead (s) used to stop at the angle limit. */
const TRAINER_GAIN = 15;
const TRAINER_LOOKAHEAD = 0.1;

/**
 * Acro trainer on one axis: rates that would carry the projected angle past ±limit are replaced by a
 * correction back towards the limit; everything inside the limit is plain acro.
 */
export function trainerLimit(rate: number, angle: number, currentRate: number, limit: number): number {
  const projected = angle + currentRate * TRAINER_LOOKAHEAD;
  if (projected > limit) return Math.min(rate, -TRAINER_GAIN * (projected - limit));
  if (projected < -limit) return Math.max(rate, -TRAINER_GAIN * (projected + limit));
  return rate;
}

/** Converts stick input into a body-frame rate setpoint (rad/s), depending on flight mode. */
export function rateSetpoint(st: Sticks, quad: Quad, s: Settings, out: Vector3): Vector3 {
  const yawRate = actualRate(st.yaw, s.rates.yaw) * DEG;
  let rollRate: number, pitchRate: number;
  const mode = s.sim.mode;
  // attitude: roll right +, pitch nose-down (forward) +
  const up = quad.upInBody(_up);
  const roll = Math.atan2(-up.x, up.y);
  const pitch = Math.atan2(up.z, up.y);
  if (mode === 'acro' || mode === 'trainer') {
    rollRate = actualRate(st.roll, s.rates.roll) * DEG;
    pitchRate = actualRate(st.pitch, s.rates.pitch) * DEG;
    if (mode === 'trainer') {
      const lim = s.sim.trainerLimit * DEG;
      rollRate = trainerLimit(rollRate, roll, -quad.w.z, lim);
      pitchRate = trainerLimit(pitchRate, pitch, -quad.w.x, lim);
    }
  } else {
    // angle and altitude hold: the stick sets the tilt angle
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
