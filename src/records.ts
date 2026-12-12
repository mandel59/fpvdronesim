import { DEFAULT_COURSE_ID } from './courses';
import { storage } from './storage';

/** The parts of Storage the records need (localStorage in the app, a stub in tests). */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const KEY = 'fpvdronesim.bestLaps';
/** Single best lap stored before there were several courses (it was set on the first course). */
const LEGACY_KEY = 'fpvdronesim.bestLap';

/** Best lap per course id (seconds), persisted as one JSON object. */
export class BestLaps {
  private laps: Record<string, number> = {};

  constructor(private store: KeyValueStore = storage) {
    try {
      const raw = JSON.parse(store.getItem(KEY) ?? '{}');
      if (raw && typeof raw === 'object') {
        for (const [id, t] of Object.entries(raw)) if (typeof t === 'number' && t > 0 && isFinite(t)) this.laps[id] = t;
      }
    } catch {
      // corrupt: start fresh
    }
    try {
      const legacy = Number(store.getItem(LEGACY_KEY));
      if (legacy > 0 && isFinite(legacy)) {
        if (legacy < this.get(DEFAULT_COURSE_ID)) this.laps[DEFAULT_COURSE_ID] = legacy;
        store.setItem(KEY, JSON.stringify(this.laps));
        store.removeItem(LEGACY_KEY);
      }
    } catch {
      // Retry the migration on the next visit.
    }
  }

  /** Best lap on the course, Infinity when none yet. */
  get(courseId: string): number {
    return this.laps[courseId] ?? Infinity;
  }

  /** Records a lap; returns true if it is a new best for the course. */
  submit(courseId: string, time: number): boolean {
    if (!(time > 0) || time >= this.get(courseId)) return false;
    this.laps[courseId] = time;
    this.save();
    return true;
  }

  private save(): void {
    try {
      this.store.setItem(KEY, JSON.stringify(this.laps));
    } catch {
      // storage unavailable
    }
  }
}
