import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { boxCollider, CollisionWorld } from '../src/collision';
import { Quad, invThrustCurve, thrustCurve } from '../src/quad';
import { actualRate, stickForRate } from '../src/rates';
import { makeGate, RaceTracker } from '../src/race';

const DT = 0.001;

function run(q: Quad, seconds: number, throttle: number, sp: Vector3, world: CollisionWorld | null) {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) q.step(DT, throttle, sp, world);
}

function airborne(): Quad {
  const q = new Quad({ turbulence: 0, battery: false });
  q.reset(new Vector3(0, 100, 0), 0);
  q.armed = true;
  return q;
}

describe('rates', () => {
  const r = { center: 70, max: 670, expo: 0.54 };
  it('maps center and full deflection', () => {
    expect(actualRate(0, r)).toBe(0);
    expect(actualRate(1, r)).toBeCloseTo(670);
    expect(actualRate(-1, r)).toBeCloseTo(-670);
  });
  it('has center sensitivity as slope at zero', () => {
    expect(actualRate(0.001, r) / 0.001).toBeCloseTo(70, 0);
  });
  it('inverts to a stick deflection, clamped at full stick', () => {
    for (const s of [-0.9, -0.3, 0, 0.2, 0.75]) expect(stickForRate(actualRate(s, r), r)).toBeCloseTo(s, 6);
    expect(stickForRate(2000, r)).toBe(1);
    expect(stickForRate(-2000, r)).toBe(-1);
  });
});

describe('thrust curve', () => {
  it('inverts', () => {
    for (const u of [0, 0.1, 0.3, 0.7, 1]) expect(invThrustCurve(thrustCurve(u))).toBeCloseTo(u, 6);
  });
});

describe('quad physics', () => {
  it('falls freely when disarmed', () => {
    const q = airborne();
    q.armed = false;
    run(q, 1, 0, new Vector3(), null);
    expect(q.vel.y).toBeLessThan(-7.5); // drag slows it slightly
    expect(q.vel.y).toBeGreaterThan(-9.9);
  });

  it('can hover near the expected throttle', () => {
    const q = airborne();
    // find hover throttle by bisection on vertical acceleration
    let lo = 0, hi = 1;
    for (let k = 0; k < 20; k++) {
      const mid = (lo + hi) / 2;
      const t = airborne();
      run(t, 0.5, mid, new Vector3(), null);
      if (t.vel.y > 0) hi = mid;
      else lo = mid;
    }
    expect(lo).toBeGreaterThan(0.15);
    expect(lo).toBeLessThan(0.4);
    run(q, 2, lo, new Vector3(), null);
    // (sinking slowly hardly adds thrust -- measured: +2% at 4 m/s -- so a slight error drifts)
    expect(Math.abs(q.vel.y)).toBeLessThan(0.7);
  });

  it('tracks a roll rate setpoint', () => {
    const q = airborne();
    const sp = new Vector3(0, 0, -8);
    run(q, 0.3, 0.4, sp, null);
    expect(q.w.z).toBeCloseTo(-8, 0);
    expect(Math.abs(q.w.x)).toBeLessThan(0.3);
  });

  it('tracks yaw and pitch setpoints', () => {
    const q = airborne();
    run(q, 0.4, 0.4, new Vector3(3, -4, 0), null);
    expect(q.w.x).toBeCloseTo(3, 0);
    expect(q.w.y).toBeCloseTo(-4, 0);
  });

  it('comes to rest on the ground', () => {
    const q = new Quad({ turbulence: 0 });
    q.reset(new Vector3(0, 0.5, 0), 0);
    const world = new CollisionWorld();
    run(q, 3, 0, new Vector3(), world);
    expect(q.pos.y).toBeGreaterThan(0);
    expect(q.pos.y).toBeLessThan(0.08);
    expect(q.vel.length()).toBeLessThan(0.05);
    expect(q.crashed).toBe(false);
  });

  it('crashes on a hard wall impact', () => {
    const q = new Quad({ turbulence: 0, crashSpeed: 8 });
    q.reset(new Vector3(0, 3, 0), 0);
    q.vel.set(0, 0, -20);
    const world = new CollisionWorld();
    world.add(boxCollider(new Vector3(0, 3, -3), new Vector3(5, 5, 0.5)));
    world.broadphase(q.pos, 20);
    run(q, 0.3, 0, new Vector3(), world);
    expect(q.crashed).toBe(true);
    expect(q.pos.z).toBeGreaterThan(-2.6);
  });
});

describe('race', () => {
  it('counts gates in order and laps', () => {
    const g0 = makeGate(new Vector3(0, 1, 0), 0, 2, 2); // fly toward -z
    const g1 = makeGate(new Vector3(0, 1, -20), Math.PI, 2, 2); // fly toward +z
    const race = new RaceTracker([g0, g1]);
    expect(race.update(new Vector3(0, 1, 1), new Vector3(0, 1, -1), 1)?.kind).toBe('start');
    // wrong direction through g1 does nothing
    expect(race.update(new Vector3(0, 1, -19), new Vector3(0, 1, -21), 2)).toBeNull();
    expect(race.update(new Vector3(0, 1, -21), new Vector3(0, 1, -19), 3)?.kind).toBe('gate');
    // outside the opening
    expect(race.update(new Vector3(5, 1, 1), new Vector3(5, 1, -1), 4)).toBeNull();
    const ev = race.update(new Vector3(0, 1, 1), new Vector3(0, 1, -1), 11);
    expect(ev).toEqual({ kind: 'lap', time: 10, best: true });
  });
});
