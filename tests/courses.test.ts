import { describe, expect, it } from 'vitest';
import { COURSES, courseById, DEFAULT_COURSE_ID } from '../src/courses';
import { BestLaps, type KeyValueStore } from '../src/records';
import { buildGates, courseStart } from '../src/track';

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
