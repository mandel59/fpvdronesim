import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { Autopilot } from '../src/autopilot';
import { CollisionWorld } from '../src/collision';
import { Quad } from '../src/quad';
import { RaceTracker } from '../src/race';
import { COURSES } from '../src/courses';
import { addGateColliders, buildGates, courseStart } from '../src/track';

const DT = 0.001;

function flyDemo(seconds: number, battery = false, vbatSagComp = 0, course = COURSES[0]) {
  const gates = buildGates(course);
  const START = courseStart(course);
  const world = new CollisionWorld();
  addGateColliders(world, gates);
  const quad = new Quad({ turbulence: 0.5, battery, crash: true, crashSpeed: 9, vbatSagComp, elevation: course.elevation });
  quad.reset(START.pos, START.yaw);
  quad.armed = true;
  const race = new RaceTracker(gates);
  const ap = new Autopilot();
  const sp = new Vector3();
  const prev = new Vector3();
  let gatesPassed = 0;
  let hardHits = 0;
  let t = 0;
  for (let i = 0; i < seconds / DT; i++) {
    if (i % 20 === 0) world.broadphase(quad.pos, 4);
    const thr = ap.compute(quad, gates, race.next, sp, 0.001);
    prev.copy(quad.pos);
    quad.step(DT, thr, sp, world);
    t += DT;
    if (quad.lastImpact > 2) hardHits++;
    quad.lastImpact = 0;
    const ev = race.update(prev, quad.pos, t);
    if (ev) gatesPassed++;
    if (quad.crashed) break;
  }
  return { race, quad, gatesPassed, hardHits };
}

describe('autopilot demo', () => {
  it.each(COURSES.map((c) => [c.id, c] as const))('flies multiple laps through every gate without crashing (%s)', (_id, course) => {
    const r = flyDemo(90, false, 0, course);
    console.log('laps', r.race.laps.map((l) => l.toFixed(2)), 'gates', r.gatesPassed, 'hard hits', r.hardHits);
    expect(r.quad.crashed).toBe(false);
    expect(r.hardHits).toBe(0);
    expect(r.race.laps.length).toBeGreaterThanOrEqual(3);
    expect(r.gatesPassed).toBeGreaterThanOrEqual(30);
  });

  it('still completes a lap with battery sag enabled', () => {
    const r = flyDemo(45, true);
    expect(r.quad.crashed).toBe(false);
    expect(r.race.laps.length).toBeGreaterThanOrEqual(1);
  });

  it('accounts for the FC sag compensation', () => {
    const r = flyDemo(45, true, 1);
    expect(r.quad.crashed).toBe(false);
    expect(r.hardHits).toBe(0);
    expect(r.race.laps.length).toBeGreaterThanOrEqual(1);
  });
});
