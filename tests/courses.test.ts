import { describe, expect, it } from 'vitest';
import { COURSES, courseById, DEFAULT_COURSE_ID } from '../src/courses';
import { BestLaps, type KeyValueStore } from '../src/records';
import { Group, Raycaster, Vector3 } from 'three';
import { CollisionWorld } from '../src/collision';
import { addSceneryColliders, sceneryItems } from '../src/scenery';
import { BAR, buildGates, courseStart, gateParts, gateToWorld, GATE_SIZES, recordKey } from '../src/track';
import { addGateFrames } from '../src/world';

class MemoryStore implements KeyValueStore {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
}

describe('courses', () => {
  it('have unique ids and usable data', () => {
    expect(new Set(COURSES.map((c) => c.id)).size).toBe(COURSES.length);
    for (const c of COURSES) {
      expect(c.gates.length).toBeGreaterThanOrEqual(3);
      expect(c.elevation).toBeGreaterThanOrEqual(-500);
      expect(buildGates(c)).toHaveLength(c.gates.length);
      // the start pad is not inside the first gate
      const s = courseStart(c).pos;
      expect(Math.hypot(s.x - c.gates[0].x, s.z - c.gates[0].z)).toBeGreaterThan(5);
    }
  });

  it('keeps scenery out of every gate opening and off the start pad', () => {
    for (const c of COURSES) {
      const world = new CollisionWorld();
      addSceneryColliders(world, sceneryItems(c));
      const n = new Vector3();
      for (const g of buildGates(c)) {
        world.broadphase(g.center, 4);
        // a 1 m ball in the opening touches nothing (the gate itself is not in this world)
        const p = g.center.clone();
        expect(world.query(p, 1, n), `${c.id} gate at ${g.center.x},${g.center.z}`).toBe(0);
      }
      const s = courseStart(c).pos.clone().setY(3.01);
      world.broadphase(s, 4);
      expect(world.query(s, 3, n), `${c.id} start`).toBe(0);
    }
  });

  it('keeps every gate size clear of the scenery across the whole opening', () => {
    for (const c of COURSES) {
      const world = new CollisionWorld();
      addSceneryColliders(world, sceneryItems(c));
      const n = new Vector3(), p = new Vector3();
      for (const size of GATE_SIZES) {
        for (const g of buildGates(c, size)) {
          world.broadphase(g.center, size + 2);
          // 3 x 3 points over the opening, out to its edges, each with a little room around it
          for (const a of [-0.9, 0, 0.9])
            for (const b of [-0.9, 0, 0.9]) {
              p.set(g.center.x + g.cos * a * g.halfW, g.center.y + b * g.halfH, g.center.z - g.sin * a * g.halfW);
              expect(world.query(p, 0.2, n), `${c.id} ${size} m gate at ${g.center.x},${g.center.z}`).toBe(0);
            }
        }
      }
    }
  });

  it('keeps a best lap per gate size (the original size under the plain course id)', () => {
    expect(recordKey({ id: 'meadow' }, 1.8)).toBe('meadow');
    expect(recordKey({ id: 'meadow' }, 2.4)).toBe('meadow@2.4');
    expect(recordKey(courseById('factory'), 1.5)).not.toBe(recordKey(courseById('factory'), 3));
  });

  it('starts fresh records on a revised layout and keeps the old ones (#009)', () => {
    const store = new MemoryStore();
    const old: Record<string, number> = { canyon: 21, 'canyon@2.4': 20 };
    for (const [key, t] of [['meadow', 25], ['factory', 29], ['canyon#2', 28], ['city', 30]] as const) {
      old[key] = t;
      old[key + '@2.4'] = t - 1;
    }
    store.setItem('fpvdronesim.bestLaps', JSON.stringify(old));
    const laps = new BestLaps(store);
    const keys: Record<string, string> = { meadow: 'meadow#2', factory: 'factory#2', canyon: 'canyon#3', city: 'city#2' };
    for (const course of COURSES) {
      const id = keys[course.id] ?? course.id;
      expect(recordKey(course, 1.8)).toBe(id);
      expect(recordKey(course, 2.4)).toBe(id + '@2.4');
      expect(laps.get(id + '@2.4')).toBe(Infinity);
      expect(laps.submit(id + '@2.4', 31.5)).toBe(true);
      const reloaded = new BestLaps(store);
      expect(reloaded.get(id + '@2.4')).toBe(31.5);
      expect(reloaded.get(id)).toBe(Infinity);
      for (const [key, t] of Object.entries(old)) expect(reloaded.get(key)).toBe(t);
    }
  });

  it.each(GATE_SIZES)('draws a single surface on each side of the %s m gate posts', (size) => {
    const [g] = buildGates(courseById('canyon'), size);
    const root = new Group();
    const setTarget = addGateFrames(root, [g]);
    setTarget(0);
    for (const side of [-1, 1]) {
      for (const end of [-1, 1]) {
        // Sample the guard, gap, tape and bare post away from triangle edges.
        for (const offset of [.07, .182, .23, .36]) {
          const x = side * (g.halfW + BAR / 2), y = end * (g.halfH - offset);
          const center = gateToWorld(g, x, y, 0);
          for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const origin = gateToWorld(g, x + dx, y, dz);
            const ray = new Raycaster(origin, center.clone().sub(origin).normalize(), 0, 1);
            const hits = ray.intersectObject(root);
            expect(hits).toHaveLength(1);
            expect(hits[0].distance).toBeCloseTo(1 - BAR / 2, 5);
          }
        }
      }
    }
  });

  it('hangs a gate from above, or stands it on an upper floor', () => {
    const course = { ...courseById('factory'), gates: [
      { x: 0, z: 0, bottom: 4, hangTo: 8.6 },
      { x: 20, z: 0, bottom: 8.5, base: 6.2 },
      { x: 10, z: 20, bottom: 0.3 },
    ] };
    const [hung, upstairs, ground] = buildGates(course);
    const top = (g: typeof hung, l: { y: number; h: number }) => g.center.y + l.y + l.h / 2;
    const bottom = (g: typeof hung, l: { y: number; h: number }) => g.center.y + l.y - l.h / 2;
    const rods = gateParts(hung).filter((p) => p.leg);
    expect(rods).toHaveLength(2);
    for (const r of rods) {
      expect(r.y - r.h / 2).toBeGreaterThan(hung.halfH); // above the opening
      expect(top(hung, r)).toBeCloseTo(8.6, 6); // up to the girder
    }
    for (const l of gateParts(upstairs).filter((p) => p.leg)) expect(bottom(upstairs, l)).toBeCloseTo(6.2, 6);
    for (const l of gateParts(ground).filter((p) => p.leg)) expect(bottom(ground, l)).toBeCloseTo(0, 6);
  });

  it('falls back to the default course for unknown ids', () => {
    expect(courseById('no-such-course').id).toBe(DEFAULT_COURSE_ID);
    expect(courseById(DEFAULT_COURSE_ID)).toBe(COURSES[0]);
  });
});

describe('best laps per course', () => {
  it('keeps one record per course and only improves', () => {
    const store = new MemoryStore();
    const b = new BestLaps(store);
    expect(b.get('a')).toBe(Infinity);
    expect(b.submit('a', 30)).toBe(true);
    expect(b.submit('a', 31)).toBe(false);
    expect(b.submit('b', 45)).toBe(true);
    expect(b.submit('a', 29.5)).toBe(true);
    const again = new BestLaps(store); // persisted
    expect(again.get('a')).toBe(29.5);
    expect(again.get('b')).toBe(45);
  });

  it('moves the old single best lap to the default course', () => {
    const store = new MemoryStore();
    store.setItem('fpvdronesim.bestLap', '27.25');
    const b = new BestLaps(store);
    expect(b.get(DEFAULT_COURSE_ID)).toBe(27.25);
    expect(store.getItem('fpvdronesim.bestLap')).toBeNull();
    expect(new BestLaps(store).get(DEFAULT_COURSE_ID)).toBe(27.25);
  });

  it('ignores corrupt data', () => {
    const store = new MemoryStore();
    store.setItem('fpvdronesim.bestLaps', '{oops');
    expect(new BestLaps(store).get(DEFAULT_COURSE_ID)).toBe(Infinity);
    store.setItem('fpvdronesim.bestLaps', JSON.stringify({ meadow: 'x', other: -3 }));
    expect(new BestLaps(store).get(DEFAULT_COURSE_ID)).toBe(Infinity);
  });
});
