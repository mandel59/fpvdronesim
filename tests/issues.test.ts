import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { G, Quad, speedForTilt } from '../src/quad';
import { demoCruiseSpeed } from '../src/demo';
import { drydenScales, type WindModel } from '../src/wind';

const finite = (q: Quad) =>
  [q.battery.voltage, q.battery.current, ...q.motor, ...q.thrust, q.pos.x, q.pos.y, q.pos.z, q.vel.x, q.vel.y, q.vel.z, q.w.x, q.w.y, q.w.z, q.q.x, q.q.y, q.q.z, q.q.w].every(
    Number.isFinite,
  );

describe('battery under heavy load (#001)', () => {
  it('stays finite and steady at full throttle on a 1.5 kg, TWR 14 quad', () => {
    const q = new Quad({ mass: 1.5, twr: 14, battery: true, turbulence: 0, crash: false });
    q.reset(new Vector3(0, 1, 0), 0);
    q.armed = true;
    let maxSwing = 0, prev = q.battery.voltage;
    for (let i = 0; i < 2000; i++) {
      q.step(0.001, 1, new Vector3(), null);
      expect(finite(q)).toBe(true);
      // once the motors have spun up, the voltage must not leapfrog from step to step
      if (i > 100) maxSwing = Math.max(maxSwing, Math.abs(q.battery.voltage - prev));
      prev = q.battery.voltage;
    }
    expect(maxSwing).toBeLessThan(0.05);
    expect(q.battery.voltage).toBeGreaterThan(1);
    expect(q.battery.current).toBeGreaterThan(100); // badly overloaded, but a real number
  });

  it('integrates normally when there is no thrust available at all', () => {
    const q = new Quad({ battery: true, turbulence: 0, crash: false });
    q.reset(new Vector3(0, 10, 0), 0);
    q.armed = true;
    q.battery.cells = 0; // a dead pack: 0 V open circuit
    for (let i = 0; i < 500; i++) {
      q.step(0.001, 1, new Vector3(1, 0, 0), null);
      expect(finite(q)).toBe(true);
    }
    expect(q.battery.voltage).toBe(0);
    expect(q.vel.y).toBeLessThan(-4); // falls
    expect(q.throttleForThrust(q.mass * G)).toBe(1);
  });

  it('agrees with the plain fixed-current sag at light load', () => {
    const q = new Quad({ battery: true, turbulence: 0 });
    q.reset(new Vector3(0, 10, 0), 0);
    q.armed = true;
    for (let i = 0; i < 300; i++) q.step(0.001, 0.3, new Vector3(), null);
    const b = q.battery;
    expect(b.voltage).toBeCloseTo(b.cells * b.cellOcv() - b.current * b.packResistance, 3); // (the charge drawn this step moves the OCV a hair)
  });
});

/** a still uniform wind of the given velocity, without gusts */
function uniformWind(v: Vector3): WindModel {
  return { active: true, total: v.clone(), sigma: 0, update() {} } as unknown as WindModel;
}

/** thrust actually produced one step after commanding throttleForThrust(want) */
function roundTrip(q: Quad, want: number): number {
  const thr = q.throttleForThrust(want);
  q.motorTau = 1e-6; // motors at the command within the step
  q.step(0.001, thr, new Vector3(), null);
  return q.thrust.reduce((a, b) => a + b, 0);
}

describe('thrust inversion uses the airspeed (#002)', () => {
  const make = (vel: Vector3, wind: Vector3, q0 = new Quaternion()) => {
    const q = new Quad({ battery: false, turbulence: 0 });
    q.reset(new Vector3(0, 10, 0), 0);
    q.q.copy(q0);
    q.armed = true;
    q.vel.copy(vel);
    q.wind = uniformWind(wind);
    q.windVel.copy(wind);
    return q;
  };
  const W = 0.65 * G;

  it('returns the same command for the same axial airspeed', () => {
    const still = make(new Vector3(), new Vector3());
    const rising = make(new Vector3(0, 6, 0), new Vector3(0, 6, 0)); // carried up by the air
    expect(rising.throttleForThrust(W)).toBeCloseTo(still.throttleForThrust(W), 9);
    expect(roundTrip(still, W) / W).toBeCloseTo(1, 2);
    expect(roundTrip(rising, W) / W).toBeCloseTo(1, 2);
  });

  it('round-trips with a tilted quad in a horizontal wind', () => {
    const tilt = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -0.5); // nose down
    for (const wind of [new Vector3(0, 0, 8), new Vector3(0, 0, -8), new Vector3(6, 0, 0)]) {
      const q = make(new Vector3(), wind, tilt);
      expect(roundTrip(q, W) / W).toBeCloseTo(1, 2);
    }
  });

  it('meets what it can and saturates beyond it in strong inflow', () => {
    const q = make(new Vector3(0, 30, 0), new Vector3()); // climbing fast: props unloaded
    expect(roundTrip(q, W) / W).toBeCloseTo(1, 2);
    const q2 = make(new Vector3(0, 30, 0), new Vector3());
    expect(q2.throttleForThrust(W * 20)).toBe(1);
  });

  it('idles for a zero request even where full output makes no thrust', () => {
    const q = new Quad({ mass: 0.25, twr: 2, battery: false, turbulence: 0 });
    q.reset(new Vector3(0, 10, 0), 0);
    q.armed = true;
    q.vel.set(0, 25, 0); // climbing faster than the props can push at full output
    expect(q.throttleForThrust(0)).toBe(0);
    expect(q.throttleForThrust(-1)).toBe(0);
    expect(q.throttleForThrust(0.1)).toBe(1); // a positive request it cannot meet saturates
    const probe = new Quad({ mass: 0.25, twr: 2, battery: false, turbulence: 0 });
    probe.reset(new Vector3(0, 10, 0), 0);
    probe.armed = true;
    probe.motorTau = 1e-6;
    probe.vel.set(0, 25, 0);
    probe.step(0.001, 1, new Vector3(), null);
    expect(probe.thrust.reduce((a, b) => a + b, 0)).toBe(0); // full output: no thrust at all here
    const dead = new Quad({ battery: true, turbulence: 0 });
    dead.battery.cells = 0;
    expect(dead.throttleForThrust(0)).toBe(0);
  });
});

describe('rotor-local inflow (#005)', () => {
  /** thrust of the right (x > 0) and left rotors with the motors held at one output */
  const sides = (wz: number, vy = 0) => {
    const q = new Quad({ battery: false, turbulence: 0 });
    q.reset(new Vector3(0, 50, 0), 0);
    q.motorTau = 1e9; // motors hold their output
    q.motor.fill(0.35);
    q.w.set(0, 0, wz);
    q.vel.set(0, vy, 0);
    q.step(0.001, 0, new Vector3(), null);
    return { r: (q.thrust[0] + q.thrust[2]) / 2, l: (q.thrust[1] + q.thrust[3]) / 2 };
  };

  it('matches the old per-body inflow without rotation', () => {
    const s = sides(0, 3);
    expect(s.r).toBe(s.l);
    expect(s.r).toBeLessThan(sides(0).r); // climbing through the air still unloads all four
  });

  it('damps a roll: the rising side loses thrust, and it flips with the direction', () => {
    const a = sides(20), b = sides(-20);
    expect(a.r).toBeLessThan(a.l); // +z roll lifts the right side
    expect(b.r).toBeGreaterThan(b.l);
    expect(a.l - a.r).toBeCloseTo(b.r - b.l, 9);
    expect((a.l - a.r) / ((a.l + a.r) / 2)).toBeGreaterThan(0.05); // ~10% at 20 rad/s
  });
});

describe('Dryden scales in the right units (#003)', () => {
  it('matches MIL-F-8785C at 100 m', () => {
    const s = drydenScales(100);
    expect(s.Lu).toBeGreaterThan(258);
    expect(s.Lu).toBeLessThan(268);
    expect(s.Lw).toBe(100);
    // sigma_w / sigma_u = 1 / (0.177 + 0.000823 h_ft)^-0.4 with h = 328 ft
    expect(s.ratio).toBeCloseTo(Math.pow(0.177 + 0.000823 * 328.08, 0.4), 4);
    expect(s.ratio).toBeCloseTo(0.725, 2);
  });
});

describe('demo cruise speed (#004)', () => {
  it('balances the forces along and across the body in level flight', () => {
    const q = new Quad();
    const tilt = (35 * Math.PI) / 180;
    const v = speedForTilt(q, tilt);
    expect(v).toBeGreaterThan(21.9);
    expect(v).toBeLessThan(22.2);
    // fly it: lean 35°, hold the height with thrust, start at that speed -> it stays there
    const f = new Quad({ battery: false, turbulence: 0 });
    f.reset(new Vector3(0, 100, 0), 0);
    f.q.setFromAxisAngle(new Vector3(1, 0, 0), -tilt);
    f.armed = true;
    f.vel.set(0, 0, -v);
    f.elevation = -100; // sea-level density at 100 m up
    for (let i = 0; i < 3000; i++) {
      const up = new Vector3(0, 1, 0).applyQuaternion(f.q);
      f.step(0.001, f.throttleForThrust((f.mass * G - 2 * f.vel.y) / up.y), new Vector3(), null);
    }
    expect(Math.hypot(f.vel.x, f.vel.z)).toBeCloseTo(v, 0);
  });

  it('caps the demo at 22 m/s', () => {
    const q = new Quad();
    expect(demoCruiseSpeed(q, 25)).toBe(22); // 35° lean -> 22.05 m/s, capped
  });
});
