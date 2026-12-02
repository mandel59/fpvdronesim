import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { Autopilot } from '../src/autopilot';
import { demoCruiseSpeed } from '../src/demo';
import { PRESETS } from '../src/presets';
import { CollisionWorld } from '../src/collision';
import { Quad } from '../src/quad';
import { RaceTracker, type Gate } from '../src/race';
import { COURSES } from '../src/courses';
import { addGateColliders, buildGates, courseStart } from '../src/track';
import { addSceneryColliders, indoorZones, sceneryItems } from '../src/scenery';
import { configureWind, solveWindGrid, WindModel } from '../src/wind';
import { seededRng } from '../src/rng';
import type { Course } from '../src/courses';

// every demo test flies in the course's own wind, with the wind field around the buildings
const grids = new Map(COURSES.map((c) => [c.id, solveWindGrid(c, c.wind.from)]));
function courseWind(course: Course, seed = 1): WindModel {
  const m = new WindModel();
  m.random = seededRng(seed);
  configureWind(m, course.wind, indoorZones(course));
  m.grid = grids.get(course.id)!;
  return m;
}

const DT = 0.001;

/**
 * A race tracker that also counts gates missed on the first approach: flying through the next gate's
 * plane close to it without the race taking it (over, under or beside the opening). A lap completed by
 * coming round again for the gate would hide those (#008).
 */
function watchGates(gates: Gate[]) {
  const race = new RaceTracker(gates);
  const ahead = (g: Gate, p: Vector3) => (p.x - g.center.x) * g.sin + (p.z - g.center.z) * g.cos;
  let misses = 0;
  return {
    race,
    get misses() {
      return misses;
    },
    update(prev: Vector3, cur: Vector3, t: number) {
      const g = gates[race.next];
      const ev = race.update(prev, cur, t);
      if (!ev && ahead(g, prev) > 0 && ahead(g, cur) <= 0 && prev.distanceTo(g.center) < 8) misses++;
      return ev;
    },
  };
}

function flyDemo(seconds: number, battery = false, vbatSagComp = 0, course = COURSES[0], seed = 1) {
  const gates = buildGates(course);
  const START = courseStart(course);
  const world = new CollisionWorld();
  addGateColliders(world, gates);
  addSceneryColliders(world, sceneryItems(course));
  const quad = new Quad({ turbulence: 0.5, battery, crash: true, crashSpeed: 9, vbatSagComp, elevation: course.elevation, groundCover: course.surface });
  quad.wind = courseWind(course, seed);
  quad.random = seededRng(seed + 1);
  quad.reset(START.pos, START.yaw);
  quad.armed = true;
  const tracker = watchGates(gates);
  const race = tracker.race;
  const ap = new Autopilot();
  ap.reset(START.pos); // like the demo: entry curve from the pad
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
    const ev = tracker.update(prev, quad.pos, t);
    if (ev) gatesPassed++;
    if (quad.crashed) break;
  }
  return { race, quad, gatesPassed, hardHits, misses: tracker.misses };
}

describe('autopilot demo', () => {
  it('flies from the pad into the first gate without weaving', () => {
    for (const course of COURSES) {
      const gates = buildGates(course);
      const start = courseStart(course);
      const quad = new Quad({ turbulence: 0, battery: false, elevation: course.elevation });
      quad.reset(start.pos, start.yaw);
      quad.armed = true;
      const race = new RaceTracker(gates);
      const ap = new Autopilot();
      ap.reset(start.pos);
      const sp = new Vector3(), prev = new Vector3(), up = new Vector3();
      let t = 0, maxRoll = 0;
      while (race.next === 0 && t < 10) {
        const thr = ap.compute(quad, gates, race.next, sp, DT);
        prev.copy(quad.pos);
        quad.step(DT, thr, sp, null);
        t += DT;
        race.update(prev, quad.pos, t);
        // bank during the first half of the run-in (before lining up with the gate)
        if (t < 2) maxRoll = Math.max(maxRoll, Math.abs(Math.atan2(-quad.upInBody(up).x, up.y)));
      }
      expect(race.next).toBe(1); // went through gate 1
      expect(t).toBeLessThan(5);
      expect((maxRoll * 180) / Math.PI).toBeLessThan(25); // no hard S-turns off the pad
    }
  });
  it.each(COURSES.map((c) => [c.id, c] as const))('flies multiple laps through every gate without crashing (%s)', (_id, course) => {
    // 3 laps of up to ~30 s (factory, canyon) plus the run from the pad: 90 s was right at the edge
    const r = flyDemo(110, false, 0, course);
    console.log('laps', r.race.laps.map((l) => l.toFixed(2)), 'gates', r.gatesPassed, 'hard hits', r.hardHits);
    expect(r.quad.crashed).toBe(false);
    expect(r.hardHits).toBe(0);
    expect(r.misses).toBe(0);
    expect(r.race.laps.length).toBeGreaterThanOrEqual(3);
    expect(r.gatesPassed).toBeGreaterThanOrEqual(30);
  });

  // the gusts are random: a few more draws where they are strongest (the canyon's lee, round the ledge)
  it.each([11, 12, 13, 14])('flies the canyon cleanly in other gusts (seed %s)', (seed) => {
    const r = flyDemo(65, false, 0, COURSES.find((c) => c.id === 'canyon'), seed);
    expect(r.quad.crashed).toBe(false);
    expect(r.hardHits).toBe(0);
    expect(r.misses).toBe(0);
    expect(r.race.laps.length).toBeGreaterThanOrEqual(2);
  });

  it.each(COURSES.flatMap((c) => [1.5, 3].map((s) => [c.id, s, c] as const)))('flies the %s course through %s m gates', (_id, size, course) => {
    const gates = buildGates(course, size);
    const start = courseStart(course);
    const world = new CollisionWorld();
    addGateColliders(world, gates);
    addSceneryColliders(world, sceneryItems(course));
    const quad = new Quad({ turbulence: 0.5, battery: false, crash: true, crashSpeed: 9, elevation: course.elevation, groundCover: course.surface });
    quad.wind = courseWind(course);
    quad.random = seededRng(2);
    quad.reset(start.pos, start.yaw);
    quad.armed = true;
    const tracker = watchGates(gates);
    const race = tracker.race;
    const ap = new Autopilot();
    ap.reset(start.pos);
    const sp = new Vector3(), prev = new Vector3();
    let hits = 0, t = 0;
    while (race.laps.length < 1 && t < 80 && !quad.crashed) {
      world.broadphase(quad.pos, 4);
      const thr = ap.compute(quad, gates, race.next, sp, DT);
      prev.copy(quad.pos);
      quad.step(DT, thr, sp, world);
      t += DT;
      if (quad.lastImpact > 2) hits++;
      quad.lastImpact = 0;
      tracker.update(prev, quad.pos, t);
    }
    expect(quad.crashed).toBe(false);
    expect(hits).toBe(0);
    expect(tracker.misses).toBe(0);
    expect(race.laps.length).toBe(1);
  });

  // standard demo on a full pack (more thrust at idle than nominal): these gusts used to send it
  // braking hard on the ledge, ballooning, then running wide into gate 7 or over it (#008; seed 110 went
  // over it and came round for it a lap later, which a completed lap alone does not show)
  it.each([
    [2.4, 45],
    [1.5, 45],
    [1.5, 76],
    [2.4, 76],
    [1.5, 110],
    [2.4, 110],
  ])('flies the canyon on a full pack in the gusts that crashed it (%s m gates, wind seed %s)', (size, seed) => {
    const course = COURSES.find((c) => c.id === 'canyon')!;
    const v = PRESETS.find((p) => p.id === 'standard')!.values;
    const gates = buildGates(course, size);
    const start = courseStart(course);
    const world = new CollisionWorld();
    addGateColliders(world, gates);
    addSceneryColliders(world, sceneryItems(course));
    const quad = new Quad({ turbulence: 0.5, battery: true, crash: true, crashSpeed: 9, twr: v.twr, mass: v.mass, dragScale: v.dragScale, motorTau: v.motorTau, elevation: course.elevation, groundCover: course.surface });
    quad.wind = courseWind(course, seed);
    quad.random = seededRng(seed + 1);
    quad.reset(start.pos, start.yaw);
    quad.armed = true;
    const ap = new Autopilot({ maxSpeed: demoCruiseSpeed(quad, v.cameraTilt) });
    expect(ap.maxSpeed).toBe(22);
    ap.reset(start.pos);
    const tracker = watchGates(gates);
    const race = tracker.race;
    const sp = new Vector3(), prev = new Vector3();
    let contacts = 0, passed = 0, t = 0;
    while (race.laps.length < 1 && t < 60 && !quad.crashed) {
      world.broadphase(quad.pos, 4);
      const thr = ap.compute(quad, gates, race.next, sp, DT);
      prev.copy(quad.pos);
      quad.step(DT, thr, sp, world);
      t += DT;
      if (quad.lastImpact > 0) contacts++;
      quad.lastImpact = 0;
      if (tracker.update(prev, quad.pos, t)) passed++;
    }
    expect(quad.crashed).toBe(false);
    expect(contacts).toBe(0);
    expect(tracker.misses).toBe(0); // through every gate on the first approach
    expect(race.laps.length).toBe(1);
    expect(passed).toBe(gates.length + 1); // every gate in order, and through the first again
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

  it.each(PRESETS.flatMap((p) => COURSES.map((c) => [p.id, c.id, p, c] as const)))('laps at the camera-matched demo speed (%s airframe, %s)', (_id, _cid, preset, course) => {
    const v = preset.values;
    const gates = buildGates(course);
    const start = courseStart(course);
    const world = new CollisionWorld();
    addGateColliders(world, gates);
    addSceneryColliders(world, sceneryItems(course));
    const quad = new Quad({ turbulence: 0.5, battery: true, crash: true, crashSpeed: 9, twr: v.twr, mass: v.mass, dragScale: v.dragScale, motorTau: v.motorTau, elevation: course.elevation, groundCover: course.surface });
    quad.wind = courseWind(course);
    quad.random = seededRng(2);
    quad.reset(start.pos, start.yaw);
    quad.armed = true;
    const cruise = demoCruiseSpeed(quad, v.cameraTilt);
    // a low beginner camera means a slow demo, the standard camera a faster one
    if (preset.id === 'beginner') expect(cruise).toBeLessThan(17);
    else expect(cruise).toBeGreaterThan(17);
    const tracker = watchGates(gates);
    const race = tracker.race;
    const ap = new Autopilot({ maxSpeed: cruise });
    ap.reset(start.pos);
    const sp = new Vector3(), prev = new Vector3();
    let hits = 0, t = 0;
    while (race.laps.length < 1 && t < 80 && !quad.crashed) {
      world.broadphase(quad.pos, 4);
      const thr = ap.compute(quad, gates, race.next, sp, DT);
      prev.copy(quad.pos);
      quad.step(DT, thr, sp, world);
      t += DT;
      if (quad.lastImpact > 2) hits++;
      quad.lastImpact = 0;
      tracker.update(prev, quad.pos, t);
    }
    expect(quad.crashed).toBe(false);
    expect(hits).toBe(0);
    expect(tracker.misses).toBe(0);
    expect(race.laps.length).toBe(1);
  });
});