import { Euler, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { CollisionWorld } from '../src/collision';
import { rateSetpoint } from '../src/controller';
import { Quad } from '../src/quad';
import { defaultSettings } from '../src/settings';

function run(o: { armed: boolean; throttle: number; vel: [number, number, number]; y: number; pitchDeg?: number; pitchStick?: number; secs: number; paved?: boolean }) {
  const s = defaultSettings();
  const q = new Quad({ turbulence: 0, battery: false, crash: false, groundCover: o.paved ? 'paved' : 'grass' });
  q.reset(new Vector3(0, o.y, 0), 0);
  if (o.pitchDeg) q.q.copy(new Quaternion().setFromEuler(new Euler((-o.pitchDeg * Math.PI) / 180, 0, 0, 'YXZ')));
  q.vel.set(...o.vel);
  q.armed = o.armed;
  const world = new CollisionWorld();
  const sp = new Vector3();
  let stopT = Infinity;
  for (let i = 0; i < o.secs * 1000; i++) {
    if (o.armed) rateSetpoint({ throttle: o.throttle, yaw: 0, pitch: o.pitchStick ?? 0, roll: 0 }, q, s, sp);
    else sp.set(0, 0, 0);
    q.step(0.001, o.throttle, sp, world);
    if (stopT === Infinity && Math.hypot(q.vel.x, q.vel.z) < 0.5) stopT = i / 1000;
  }
  return { q, stopT, dist: Math.hypot(q.pos.x, q.pos.z), up: q.upInBody(new Vector3()).y };
}

describe('ground contact', () => {
  it('an armed quad idling on the ground stays put (props clear of the grass)', () => {
    const r = run({ armed: true, throttle: 0, vel: [0, 0, 0], y: 0.03, secs: 2 });
    expect(r.dist).toBeLessThan(0.01);
    expect(r.up).toBeGreaterThan(0.99);
  });

  it('skimming the grass with hover thrust does not skate on (grass drag)', () => {
    const r = run({ armed: true, throttle: 0.24, vel: [0, 0, -10], y: 0.03, secs: 4 });
    expect(r.stopT).toBeLessThan(2);
    expect(r.dist).toBeLessThan(8);
  });

  it('on pavement there is no grass to catch it, so a skim carries on further', () => {
    const grass = run({ armed: true, throttle: 0.24, vel: [0, 0, -10], y: 0.03, secs: 4 });
    const paved = run({ armed: true, throttle: 0.24, vel: [0, 0, -10], y: 0.03, secs: 4, paved: true });
    expect(paved.dist).toBeGreaterThan(grass.dist * 1.5);
    // idling on pavement still sits still, props clear
    const idle = run({ armed: true, throttle: 0, vel: [0, 0, 0], y: 0.03, secs: 2, paved: true });
    expect(idle.dist).toBeLessThan(0.01);
    expect(idle.up).toBeGreaterThan(0.99);
  });

  it('flying nose-down into the ground strikes the props and trips the quad', () => {
    // (pushing on at 0.6 pitch stick: at 0.45 whether it trips or slides on nose-down on the grass
    // turned on details such as the props' torque / thrust ratio)
    const r = run({ armed: true, throttle: 0.2, vel: [0, -1, -12], y: 0.1, pitchDeg: 25, pitchStick: 0.6, secs: 3 });
    expect(r.stopT).toBeLessThan(2.5);
    expect(r.up).toBeLessThan(0.5); // tipped over
  });

  it('a disarmed slide stops within a few metres', () => {
    const r = run({ armed: false, throttle: 0, vel: [0, 0, -10], y: 0.03, secs: 3 });
    expect(r.dist).toBeLessThan(4);
  });
});
