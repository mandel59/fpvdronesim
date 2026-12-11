import { Quaternion, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { MotorAudio } from '../src/audio';
import { boxCollider, CollisionWorld } from '../src/collision';
import { climbThrust, descentThrust, G, Quad, speedForTilt, torqueFactor, type QuadConfig } from '../src/quad';
import { demoCruiseSpeed } from '../src/demo';
import { drydenScales, WindModel } from '../src/wind';
import { seededRng } from '../src/rng';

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
    expect(probe.thrust.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(0); // full output: no thrust here (the props windmill and drag)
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
    // ~2% at 20 rad/s: a prop's thrust hardly changes with a little axial inflow either way (measured,
    // Bogaerts 2023: within ~3% out to v / omega R = 0.06)
    expect((a.l - a.r) / ((a.l + a.r) / 2)).toBeGreaterThan(0.01);
  });
});

describe('descending into the own wake (#006)', () => {
  /** total thrust with the motors held at one output, sinking at `vDown` */
  const thrustSinking = (u: number, vDown: number) => {
    const q = new Quad({ battery: false, turbulence: 0 });
    q.reset(new Vector3(0, 50, 0), 0);
    q.motorTau = 1e9;
    q.motor.fill(u);
    q.vel.set(0, -vDown, 0);
    q.step(0.001, 0, new Vector3(), null);
    return q.thrust.reduce((a, b) => a + b, 0);
  };

  it('follows the measured 5x4.5x3 thrust against the descent advance ratio', () => {
    // Bogaerts 2023, Fig. A.4-A.5 (thrust ratio to static at the same rpm)
    expect(descentThrust(0)).toBe(1);
    expect(descentThrust(0.06)).toBeCloseTo(1.0, 1); // 10,000 rpm, 4 m/s: 1.03
    expect(descentThrust(0.125)).toBeCloseTo(0.87, 2); // 12,000 rpm, 10 m/s: 0.86
    expect(descentThrust(0.14)).toBeLessThan(0.95); // 14,000 rpm, 13 m/s: 0.90
    expect(descentThrust(0.24)).toBeCloseTo(1.73, 1); // 10,000 rpm, 16 m/s: 1.76
    expect(descentThrust(0.376)).toBeCloseTo(2.9, 1); // 10,000 rpm, 25 m/s: 2.9
    expect(descentThrust(0.47)).toBeCloseTo(3.7, 1); // 8,000 rpm, 25 m/s: 3.7
  });

  it('loses thrust in the vortex ring state at hover output, and brakes like a windmill when diving at idle', () => {
    const q = new Quad({ battery: false, turbulence: 0 });
    const hover = q.throttleForThrust(q.mass * G); // (level, still air)
    const u = q.idle + hover * (1 - q.idle);
    const still = thrustSinking(u, 0);
    expect(still / (q.mass * G)).toBeCloseTo(1, 2);
    // hovering output, sinking at 8 m/s: mu ~0.12 -> ~13% less thrust than hovering (was +15%)
    expect(thrustSinking(u, 8) / still).toBeLessThan(0.9);
    // idle props in a fast vertical dive push back hard (windmill brake state)
    const idleStill = thrustSinking(q.idle, 0);
    expect(thrustSinking(q.idle, 20) / idleStill).toBeGreaterThan(5);
  });
});

describe('propwash when sinking into the own wake (#006)', () => {
  /** standard deviation of one prop's thrust, motors held at hover output, flying at `vel` (body level) */
  const thrustSigma = (vel: Vector3, turbulence = 0.5, rpmScale = 1) => {
    const q = new Quad({ battery: false, turbulence });
    q.random = seededRng(7);
    q.reset(new Vector3(0, 100, 0), 0);
    q.motorTau = 1e9;
    const u = q.idle + q.throttleForThrust(q.mass * G * rpmScale) * (1 - q.idle);
    let s = 0, s2 = 0;
    const n = 4000;
    for (let i = 0; i < n; i++) {
      q.motor.fill(u);
      q.vel.copy(vel);
      q.q.identity();
      q.w.set(0, 0, 0);
      q.step(0.001, 0, new Vector3(), null);
      s += q.thrust[0];
      s2 += q.thrust[0] ** 2;
    }
    return Math.sqrt(Math.max(0, s2 / n - (s / n) ** 2));
  };

  it('matches the measured fluctuation at hover rpm, sinking 10 m/s (σ ~0.13 N)', () => {
    const s = thrustSigma(new Vector3(0, -10, 0));
    expect(s).toBeGreaterThan(0.08);
    expect(s).toBeLessThan(0.18);
  });

  it('grows with rpm at the same descent (the pull-out), and is absent level or climbing', () => {
    expect(thrustSigma(new Vector3(0, -10, 0), 0.5, 2)).toBeGreaterThan(2 * thrustSigma(new Vector3(0, -10, 0)));
    expect(thrustSigma(new Vector3(0, 0, -10))).toBeLessThan(0.01); // (the held motors drift a hair within each step)
    expect(thrustSigma(new Vector3(0, 5, 0))).toBeLessThan(0.01);
    expect(thrustSigma(new Vector3(0, -10, 0), 0)).toBeLessThan(0.01);
  });
});

describe('sinking with speed across the disc leaves the wake behind (#006)', () => {
  /** mean and standard deviation of one prop's thrust at hover output, level, flying at `vel` */
  const thrustStats = (vel: Vector3) => {
    const q = new Quad({ battery: false, turbulence: 0.5 });
    q.random = seededRng(42);
    q.reset(new Vector3(0, 100, 0), 0);
    q.motorTau = 1e9;
    const u = q.idle + q.throttleForThrust(q.mass * G) * (1 - q.idle);
    let s = 0, s2 = 0;
    const n = 4000;
    for (let i = 0; i < n; i++) {
      q.motor.fill(u);
      q.vel.copy(vel);
      q.q.identity();
      q.w.set(0, 0, 0);
      q.step(0.001, 0, new Vector3(), null);
      s += q.thrust[0];
      s2 += q.thrust[0] ** 2;
    }
    return { mean: s / n, sigma: Math.sqrt(Math.max(0, s2 / n - (s / n) ** 2)) };
  };

  it('keeps the vortex ring loss only while the speed across is small against v_h (~7 m/s here)', () => {
    const still = thrustStats(new Vector3()).mean;
    const sink = (across: number) => thrustStats(new Vector3(across, -8, 0)).mean / still;
    expect(sink(0)).toBeLessThan(0.9); // straight down, mu ~0.12: the ring's loss
    expect(sink(3)).toBeGreaterThan(sink(0)); // fading
    expect(sink(3)).toBeLessThan(1.1);
    expect(sink(8)).toBeGreaterThan(1.3); // past v_h the ring is gone, and the sinking adds thrust
    expect(sink(20)).toBeGreaterThan(1.3);
  });

  it('gains thrust sinking with speed across, as measured in flight (NeuroBEM)', () => {
    // thrust / static at the same rpm, by descent ratio and speed across / v_h: the flights' means
    const still = thrustStats(new Vector3()).mean;
    const tip = 170 * Math.sqrt(still / 11.16), vh = (19 * tip) / 170;
    const at = (mu: number, edge: number) => thrustStats(new Vector3(edge * vh, -mu * tip, 0)).mean / still;
    for (const [mu, edge, measured] of [[0.05, 0.5, 1.1], [0.05, 0.75, 1.2], [0.07, 0.75, 1.27], [0.05, 1.1, 1.38]]) {
      expect(Math.abs(at(mu, edge) - measured), `mu ${mu}, ${edge} v_h`).toBeLessThan(0.09);
    }
    // level flight and straight descents are left as they were
    expect(at(0, 1.1)).toBeCloseTo(1, 1);
    expect(at(0.05, 0)).toBeCloseTo(1.02, 1);
    // no further gain than measured (mu 0.1) until the windmill brake passes it
    expect(at(0.2, 1.1)).toBeCloseTo(at(0.12, 1.1), 1);
    expect(at(0.4, 1.1)).toBeCloseTo(at(0.4, 0), 1);
  });

  it('the thrust inversion agrees with it', () => {
    const q = new Quad({ battery: false, turbulence: 0 });
    for (const [down, across] of [[3, 4], [6, 8], [10, 12], [15, 5]]) {
      for (const need of [2, 6, 12]) {
        q.reset(new Vector3(0, 100, 0), 0);
        q.vel.set(across, -down, 0);
        const u = q.idle + q.throttleForThrust(need) * (1 - q.idle);
        if (u <= q.idle + 1e-6) continue; // windmilling makes more than that already
        q.motorTau = 1e9;
        q.motor.fill(u);
        q.step(0.001, 0, new Vector3(), null);
        expect(q.thrust.reduce((a, b) => a + b, 0), `${down} down, ${across} across`).toBeCloseTo(need, 1);
      }
    }
  });

  it('fluctuates while the descent is steeper than ~20° to the disc, not shallower', () => {
    const at = (across: number) => thrustStats(new Vector3(across, -8, 0)).sigma;
    const straight = at(0);
    expect(straight).toBeGreaterThan(0.05);
    expect(at(12)).toBeCloseTo(straight, 2); // 34°: still in it (measured out to 1.5 v_h across)
    expect(at(20)).toBeLessThan(straight); // 22°: fading
    expect(at(20)).toBeGreaterThan(0.2 * straight);
    expect(at(40)).toBeLessThan(0.01); // 11°: clear
  });
});

describe('prop torque and motor power (#007)', () => {
  it('has the measured static torque / thrust of a 5-inch prop', () => {
    const q = new Quad({ battery: false, turbulence: 0 });
    q.reset(new Vector3(0, 50, 0), 0);
    q.motorTau = 1e9;
    q.motor.fill(0.5);
    q.step(0.001, 0, new Vector3(), null);
    expect(q.torque[0] / q.thrust[0]).toBeCloseTo(0.0113, 4); // 76 mN·m at 6.8 N (Bogaerts 2023)
  });

  it('draws more from the pack than it puts on the shafts, held still at any throttle', () => {
    for (const thr of [0.3, 0.7, 1]) {
      const q = new Quad({ battery: true, turbulence: 0 });
      q.reset(new Vector3(0, 50, 0), 0);
      q.armed = true;
      for (let i = 0; i < 1000; i++) {
        q.pos.set(0, 50, 0);
        q.vel.set(0, 0, 0);
        q.q.identity();
        q.w.set(0, 0, 0);
        q.step(0.001, thr, new Vector3(), null);
      }
      let shaft = 0;
      for (let i = 0; i < 4; i++) shaft += Math.abs(q.torque[i]) * q.propOmega(i);
      const pack = q.battery.voltage * q.battery.current;
      expect(shaft / pack, `throttle ${thr}`).toBeLessThan(0.85);
      expect(shaft / pack, `throttle ${thr}`).toBeGreaterThan(0.5);
    }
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

describe('thrust and torque as a pair in axial flow (#007)', () => {
  /** a quad held level and still in an axial airflow (vAxial > 0: climbing), after 1 s at the throttle */
  const held = (throttle: number, vAxial: number, mass = 0.65, twr = 7) => {
    const q = new Quad({ mass, twr, battery: true, turbulence: 0 });
    q.reset(new Vector3(0, 0, 0), 0);
    q.armed = true;
    for (let i = 0; i < 1000; i++) {
      q.pos.set(0, 0, 0);
      q.q.identity();
      q.w.set(0, 0, 0);
      q.vel.set(0, vAxial, 0);
      q.step(0.001, throttle, new Vector3(), null);
    }
    const useful = q.thrust.reduce((a, t) => a + t * vAxial, 0);
    let shaft = 0;
    for (let i = 0; i < 4; i++) shaft += q.torque[i] * q.propOmega(i);
    return { q, useful, shaft, pack: q.battery.voltage * q.battery.current };
  };

  it('never puts more power into the air than the shafts deliver (T v <= sum Q omega)', () => {
    for (const v of [0, 10, 15, 20, 24, 25, 27, 30]) {
      const r = held(0.24, v);
      expect(r.useful, `${v} m/s`).toBeLessThanOrEqual(r.shaft + 1e-9);
      expect(r.shaft, `${v} m/s`).toBeLessThanOrEqual(r.pack);
    }
  });

  it('peaks at a realistic prop efficiency (RMIT: 0.70 at 15,000 rpm, 20 m/s)', () => {
    // the pair of curves alone, over the whole range including windmilling
    const R = 0.0635, c = 0.0113, rpm = 0.586; // 15,000 rpm
    let best = 0;
    for (let lam = 0.005; lam < 1.2; lam += 0.005) {
      const v = lam * 170 * rpm;
      const ratio = (R / c) * lam * climbThrust(v, rpm);
      expect(ratio, `lambda ${lam.toFixed(3)}`).toBeLessThanOrEqual(torqueFactor(v, rpm) + 1e-12);
      if (torqueFactor(v, rpm) > 0) best = Math.max(best, ratio / torqueFactor(v, rpm));
    }
    expect(best).toBeGreaterThan(0.6);
    expect(best).toBeLessThan(0.8);
    const at20 = (R / c) * (20 / (170 * rpm)) * climbThrust(20, rpm) / torqueFactor(20, rpm);
    expect(at20).toBeCloseTo(0.7, 1);
  });
});

describe('motors that can drive the props (#010)', () => {
  it('needs no more than the pack gives at full throttle, for every airframe the settings allow', () => {
    for (const [mass, twr] of [[0.65, 7], [0.65, 14], [1.5, 14], [0.25, 2], [0.25, 14], [1.5, 2]]) {
      const q = new Quad({ mass, twr, battery: true, turbulence: 0 });
      q.reset(new Vector3(0, 0, 0), 0);
      q.armed = true;
      for (let i = 0; i < 1000; i++) {
        q.pos.set(0, 0, 0);
        q.q.identity();
        q.w.set(0, 0, 0);
        q.vel.set(0, 0, 0);
        q.step(0.001, 1, new Vector3(), null);
      }
      const need = q.motorVoltageNeeded(0);
      expect(Number.isFinite(need) && Number.isFinite(q.battery.current), `${mass} kg, ${twr}:1`).toBe(true);
      expect(need, `${mass} kg, ${twr}:1`).toBeLessThan(q.battery.voltage * 0.9);
    }
  });

  it('keeps that margin on a low pack, at full throttle and in a hover', () => {
    for (const [mass, twr] of [[0.65, 7], [0.65, 14], [1.5, 14]]) {
      for (const soc of [0.3, 0.1]) {
        for (const full of [true, false]) {
          const q = new Quad({ mass, twr, battery: true, turbulence: 0 });
          q.reset(new Vector3(0, 0, 0), 0);
          q.armed = true;
          q.battery.usedAh = q.battery.capacityAh * (1 - soc);
          for (let i = 0; i < 1000; i++) {
            q.pos.set(0, 0, 0);
            q.q.identity();
            q.w.set(0, 0, 0);
            q.vel.set(0, 0, 0);
            q.step(0.001, full ? 1 : q.throttleForThrust(q.mass * G), new Vector3(), null);
          }
          const label = `${mass} kg, ${twr}:1, ${soc * 100}% left, ${full ? 'full throttle' : 'hover'}`;
          expect(Number.isFinite(q.motorVoltageNeeded(0)), label).toBe(true);
          expect(q.motorVoltageNeeded(0), label).toBeLessThan(q.battery.voltage * 0.9);
        }
      }
    }
  });

  it('keeps the reference 2400 kV motor on the standard airframe', () => {
    const q = new Quad({ mass: 0.65, twr: 7 });
    expect((q.motorKv * 60) / (2 * Math.PI)).toBeCloseTo(2400, 6);
    expect(q.motorResistance).toBeCloseTo(0.07, 9);
  });
});

describe('hitting a wall (#011)', () => {
  /** A light wind with gusts, which build on their last values (uniformWind has none). */
  function gusty(seed = 1): WindModel {
    const w = new WindModel();
    w.speed = 2.5;
    w.random = seededRng(seed);
    return w;
  }

  /** A quad thrown at a building in a random attitude, flown as the app does for 3 s. */
  function crash(speed: number, seed: number, cfg: Partial<QuadConfig> = {}) {
    const rnd = seededRng(seed);
    const q = new Quad({ turbulence: 0.5, battery: true, ...cfg });
    q.wind = gusty(seed + 1);
    q.random = seededRng(seed + 2);
    const world = new CollisionWorld();
    world.add(boxCollider(new Vector3(0, 5, -5), new Vector3(20, 5, 5)));
    q.reset(new Vector3(0, 1.5 + rnd() * 3, 0.4), 0);
    const a = (rnd() - 0.5) * 1.6;
    q.vel.set(Math.sin(a), (rnd() - 0.5) * 0.6, -Math.cos(a)).normalize().multiplyScalar(speed);
    q.q.set(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize();
    q.w.set((rnd() - 0.5) * 20, (rnd() - 0.5) * 20, (rnd() - 0.5) * 20);
    q.motor.fill(0.4);
    q.armed = true;
    let spin = 0, v = 0;
    for (let i = 0; i < 3000; i++) {
      if (i % 17 === 0) world.broadphase(q.pos, 3 + q.vel.length() * 0.034);
      q.step(0.001, 0.5, new Vector3(), world);
      spin = Math.max(spin, q.w.length());
      v = Math.max(v, q.vel.length());
    }
    return { q, spin, v };
  }

  it('a free spin neither grows nor fades by itself, however fast', () => {
    for (const wy of [20, 100, 300, 2000]) {
      const q = new Quad({ turbulence: 0, battery: false, dragScale: 0 });
      q.reset(new Vector3(0, 100, 0), 0);
      q.angularDamping = 0;
      q.w.set(10, wy, 0);
      for (let i = 0; i < 1000; i++) q.step(0.001, 0, new Vector3(), null);
      expect(Math.hypot(q.w.x, q.w.z), `yaw ${wy} rad/s`).toBeCloseTo(10, 6);
      expect(q.w.y).toBeCloseTo(wy, 6);
    }
  });

  it('wobbles at the rate and in the direction of a torque-free body', () => {
    // against the equations of motion in very small steps
    const q = new Quad({ turbulence: 0, battery: false, dragScale: 0 });
    q.reset(new Vector3(0, 100, 0), 0);
    q.angularDamping = 0;
    q.w.set(10, 50, 4);
    const I = q.inertia, w = q.w.clone(), n = 200;
    for (let i = 0; i < 20 * n; i++) {
      const g = new Vector3().crossVectors(w, new Vector3(I.x * w.x, I.y * w.y, I.z * w.z));
      w.set(w.x - (g.x / I.x) * (0.001 / n), w.y - (g.y / I.y) * (0.001 / n), w.z - (g.z / I.z) * (0.001 / n));
    }
    for (let i = 0; i < 20; i++) q.step(0.001, 0, new Vector3(), null);
    expect(q.w.distanceTo(w)).toBeLessThan(0.02);
  });

  it('stays finite and gains no speed or spin from a crash at top speed', () => {
    for (const cfg of [{}, { crash: false }, { mass: 1.5, twr: 14 }, { mass: 0.25 }]) {
      for (let k = 0; k < 60; k++) {
        const r = crash(38, 1000 + k * 7, cfg);
        const label = `${JSON.stringify(cfg)} seed ${1000 + k * 7}`;
        expect(r.spin, label).toBeLessThan(600); // 38 m/s at an arm's length: ~470 rad/s
        expect(r.v, label).toBeLessThan(55); // a 14:1 quad without crashes flies on under power
        expect(r.q.faults, label).toBe(0);
      }
    }
  });

  it('reset gets rid of NaN wherever it was, wind included', () => {
    const q = new Quad({ turbulence: 0.5, battery: true });
    q.wind = gusty();
    const world = new CollisionWorld(), sp = new Vector3();
    const start = new Vector3(0, 0.04, 0);
    for (const v of [q.pos, q.vel, q.w, q.windVel, q.wind.mean, q.wind.gust, q.wind.total]) v.set(NaN, NaN, NaN);
    q.q.set(NaN, NaN, NaN, NaN);
    q.motor.fill(NaN);
    q.battery.usedAh = NaN;
    for (let i = 0; i < 100; i++) {
      q.wind.update(q.pos, NaN, 0.001); // gets into the gusts' memory
      q.step(0.001, 0, sp, world);
    }
    q.reset(start, 0);
    const before = q.faults;
    for (let i = 0; i < 1000; i++) q.step(0.001, 0, sp, world);
    expect(q.faults).toBe(before);
    expect(q.pos.distanceTo(start)).toBeLessThan(0.05);
    expect(q.vel.length()).toBeLessThan(0.05);
    expect(Number.isFinite(q.wind.total.length() + q.battery.voltage + q.battery.current)).toBe(true);
  });

  /** Armed and hovering about 20 m up, in gusts. */
  function hovering(): Quad {
    const q = new Quad({ turbulence: 0.5, battery: true });
    q.wind = gusty();
    q.reset(new Vector3(0, 20, 0), 0);
    q.armed = true;
    for (let i = 0; i < 500; i++) q.step(0.001, 0.4, new Vector3(), null);
    return q;
  }

  it('drops a step that is not finite and stops there, crashed', () => {
    const q = hovering();
    const pos = q.pos.clone(), used = q.battery.usedAh;
    q.vel.set(1e200, 0, 0); // finite, but its drag overflows
    q.step(0.001, 0.4, new Vector3(), null);
    expect(q.faults).toBe(1);
    expect(q.crashed && !q.armed).toBe(true);
    expect(q.pos.distanceTo(pos)).toBe(0);
    expect(q.battery.usedAh).toBe(used);
    for (let i = 0; i < 500; i++) q.step(0.001, 0, new Vector3(), null);
    expect(q.faults).toBe(1);
    expect(q.pos.y).toBeLessThan(pos.y - 0.5); // falls on from there
  });

  it('gets back from a NaN put into any of its state, once, without a reset', () => {
    const spoil: [string, (q: Quad) => void][] = [
      ['position', (q) => (q.pos.x = NaN)],
      ['velocity', (q) => (q.vel.y = NaN)],
      ['attitude', (q) => q.q.set(NaN, 0, 0, 1)],
      ['spin', (q) => (q.w.z = Infinity)],
      ['motor', (q) => (q.motor[2] = NaN)],
      ['charge', (q) => (q.battery.usedAh = NaN)],
      ['filtered voltage', (q) => (q.battery.vFiltered = NaN)],
      ['air', (q) => (q.windVel.x = NaN)],
      ['gusts', (q) => q.wind!.update(q.pos, NaN, 0.001)],
    ];
    for (const [name, put] of spoil) {
      for (const flown of [true, false]) {
        const label = `${name}, ${flown ? 'in flight' : 'right after a reset'}`;
        const q = hovering();
        if (!flown) q.reset(new Vector3(0, 20, 0), 0);
        const pos = q.pos.clone(), used = q.battery.usedAh;
        put(q);
        for (let i = 0; i < 1000; i++) q.step(0.001, 0, new Vector3(), null);
        expect(q.faults, label).toBe(1);
        expect(finite(q), label).toBe(true);
        expect(Math.hypot(q.pos.x - pos.x, q.pos.z - pos.z), label).toBeLessThan(3); // drifts with the wind
        expect(q.pos.y, label).toBeLessThan(pos.y - 1);
        expect(q.battery.usedAh, label).toBeGreaterThanOrEqual(used);
      }
    }
  });

  it('each quad goes back to its own last good state', () => {
    const a = hovering(), b = new Quad({ turbulence: 0, battery: false });
    b.reset(new Vector3(50, 5, 0), 0);
    b.step(0.001, 0, new Vector3(), null);
    const y = a.pos.y;
    a.pos.x = NaN;
    a.step(0.001, 0, new Vector3(), null);
    expect(a.pos.x).toBeLessThan(5);
    expect(a.pos.y).toBeCloseTo(y, 1);
  });

  it('ignores a command that is not finite, armed or not', () => {
    for (const [thr, rate] of [[0, NaN], [0, Infinity], [NaN, 0]]) {
      // disarmed: nothing of it may be left when arming later
      const q = new Quad({ turbulence: 0.5, battery: true });
      q.wind = gusty();
      q.reset(new Vector3(0, 20, 0), 0);
      q.step(0.001, thr, new Vector3(rate, 0, 0), null);
      for (let i = 0; i < 1000; i++) q.step(0.001, 0, new Vector3(), null);
      q.armed = true;
      for (let i = 0; i < 100; i++) q.step(0.001, 0.3, new Vector3(), null);
      expect(q.crashed, `disarmed, ${thr} ${rate}`).toBe(false);
      expect(q.armed && finite(q)).toBe(true);
      expect(q.faults).toBe(1); // counted once, for the warning
      // in flight: carries on
      const f = hovering();
      f.step(0.001, thr, new Vector3(rate, 0, 0), null);
      for (let i = 0; i < 100; i++) f.step(0.001, 0.4, new Vector3(), null);
      expect(f.crashed, `armed, ${thr} ${rate}`).toBe(false);
      expect(f.armed && finite(f) && f.w.length() < 3).toBe(true);
    }
  });

  it('the sound ignores NaN instead of throwing', () => {
    vi.stubGlobal('window', { addEventListener: () => {} });
    const audio = new MotorAudio();
    vi.unstubAllGlobals();
    const p = { rpm: [0, 0, 0, 0], speed: 0, distance: 0, radialVelocity: 0, volume: 1, active: true };
    for (const bad of [{ rpm: [0, NaN, 0, 0] }, { speed: Infinity }, { distance: NaN }, { radialVelocity: NaN }]) {
      expect(() => audio.apply({ ...p, ...bad }, 0)).not.toThrow();
    }
  });
});
