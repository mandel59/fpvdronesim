import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { CollisionWorld } from '../src/collision';
import { rateSetpoint, type Sticks } from '../src/controller';
import { Quad } from '../src/quad';
import { defaultSettings, type FlightMode } from '../src/settings';

const DT = 0.001;
const DEG = Math.PI / 180;

function setup(mode: FlightMode, y = 0.04) {
  const s = defaultSettings();
  s.sim.mode = mode;
  const q = new Quad({ turbulence: 0.5, battery: true });
  q.reset(new Vector3(0, y, 0), 0);
  q.armed = true;
  return { s, q, world: new CollisionWorld(), sp: new Vector3() };
}

describe('acro trainer', () => {
  it('stops the tilt near the limit with full stick, and plain acro does not', () => {
    for (const mode of ['trainer', 'acro'] as const) {
      const { s, q, sp } = setup(mode, 50);
      q.turbulence = 0;
      const sticks: Sticks = { throttle: 0.3, yaw: 0, pitch: 0, roll: 1 };
      let maxRoll = 0;
      for (let i = 0; i < 1 / DT; i++) {
        rateSetpoint(sticks, q, s, sp);
        q.step(DT, 0.3, sp, null);
        const up = q.upInBody(new Vector3());
        maxRoll = Math.max(maxRoll, Math.abs(Math.atan2(-up.x, up.y)) / DEG);
      }
      if (mode === 'trainer') expect(maxRoll).toBeLessThan(s.sim.trainerLimit + 6);
      else expect(maxRoll).toBeGreaterThan(150);
    }
  });

  it('lets the stick bring it back from the limit', () => {
    const { s, q, sp } = setup('trainer', 50);
    q.turbulence = 0;
    const sticks: Sticks = { throttle: 0.3, yaw: 0, pitch: 0, roll: 1 };
    for (let i = 0; i < 0.5 / DT; i++) {
      rateSetpoint(sticks, q, s, sp);
      q.step(DT, 0.3, sp, null);
    }
    sticks.roll = -1;
    for (let i = 0; i < 0.15 / DT; i++) {
      rateSetpoint(sticks, q, s, sp);
      q.step(DT, 0.3, sp, null);
    }
    const up = q.upInBody(new Vector3());
    expect(Math.atan2(-up.x, up.y) / DEG).toBeLessThan(0);
  });
});

describe('turtle mode', () => {
  it('flips an upside-down quad back over towards the stick', () => {
    for (const dir of [{ x: 1, z: 0 }, { x: 0, z: -1 }]) {
      const q = new Quad({ turbulence: 0, battery: true });
      q.reset(new Vector3(0, 0.1, 0), 0);
      q.q.copy(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI)); // upside down
      q.armed = false;
      const world = new CollisionWorld();
      const sp = new Vector3();
      for (let i = 0; i < 1 / DT; i++) q.step(DT, 0, sp, world); // settle
      expect(q.upInBody(new Vector3()).y).toBeLessThan(-0.9);
      q.turtle = dir;
      let upright = false;
      let maxY = 0;
      for (let i = 0; i < 4 / DT && !upright; i++) {
        q.step(DT, 0, sp, world);
        maxY = Math.max(maxY, q.pos.y);
        upright = q.upInBody(new Vector3()).y > 0.8 && q.grounded;
      }
      expect(maxY).toBeLessThan(0.4); // rolls over on the ground, does not fly off
      q.turtle = null;
      for (let i = 0; i < 1 / DT; i++) q.step(DT, 0, sp, world);
      expect(upright).toBe(true);
      expect(q.upInBody(new Vector3()).y).toBeGreaterThan(0.9);
      expect(q.pos.y).toBeLessThan(0.2);
    }
  });
});
