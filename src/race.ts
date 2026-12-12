import { Vector3, type PerspectiveCamera } from 'three';

export interface Gate {
  center: Vector3;
  yaw: number;
  cos: number;
  sin: number;
  halfW: number;
  halfH: number;
  /** hung from a structure at this height (m) instead of standing on legs */
  hangTo?: number;
  /** height of the floor its legs stand on (m) */
  base?: number;
}

export function makeGate(center: Vector3, yaw: number, w: number, h: number, hangTo?: number, base?: number): Gate {
  return { center: center.clone(), yaw, cos: Math.cos(yaw), sin: Math.sin(yaw), halfW: w / 2, halfH: h / 2, hangTo, base };
}

export type RaceEvent = { kind: 'start' } | { kind: 'gate'; index: number } | { kind: 'lap'; time: number; best: boolean };

/** Tracks gate order and lap times. Gate 0 is the start/finish gate. Gates are flown through toward their local -Z. */
export class RaceTracker {
  next = 0;
  started = false;
  lapStart = 0;
  laps: number[] = [];
  best = Infinity;

  constructor(public gates: Gate[]) {}

  /** Keep an optional practice target after handover. Timing always starts at gate 1. */
  reset(practiceTarget = 0): void {
    this.next = practiceTarget;
    this.started = false;
    this.lapStart = 0;
    this.laps = [];
  }

  get last(): number | undefined {
    return this.laps[this.laps.length - 1];
  }

  currentLap(t: number): number {
    return this.started ? t - this.lapStart : 0;
  }

  update(prev: Vector3, cur: Vector3, t: number, eligible = true): RaceEvent | null {
    // During practice the pilot can also return straight to the start.
    if (!this.started && this.next !== 0 && crosses(this.gates[0], prev, cur)) this.next = 0;
    const g = this.gates[this.next];
    if (!g || !crosses(g, prev, cur)) return null;
    const idx = this.next;
    this.next = (this.next + 1) % this.gates.length;
    if (idx !== 0) return { kind: 'gate', index: idx };
    if (!this.started) {
      this.started = true;
      this.lapStart = t;
      return { kind: 'start' };
    }
    const time = t - this.lapStart;
    this.laps.push(time);
    this.lapStart = t;
    const isBest = eligible && time < this.best;
    if (isBest) this.best = time;
    return { kind: 'lap', time, best: isBest };
  }
}

function toLocal(g: Gate, p: Vector3, out: Vector3): Vector3 {
  const dx = p.x - g.center.x, dy = p.y - g.center.y, dz = p.z - g.center.z;
  return out.set(dx * g.cos - dz * g.sin, dy, dx * g.sin + dz * g.cos);
}

const _a = new Vector3();
const _b = new Vector3();

/** Screen-space angle in radians, clockwise from the right. Projecting a point
 * behind the camera would reverse the turn direction, so use camera space. */
export function gateDirection(gate: Gate, camera: PerspectiveCamera): number | null {
  const { x, y, z } = _a.copy(gate.center).applyMatrix4(camera.matrixWorldInverse);
  const p = camera.projectionMatrix.elements;
  if (z < 0 && Math.abs(x * p[0]) <= -z && Math.abs(y * p[5]) <= -z) return null;
  if (z >= 0 && Math.hypot(x, y) < 1e-6) return 0;
  return Math.atan2(-y, x);
}

export function crosses(g: Gate, prev: Vector3, cur: Vector3): boolean {
  const a = toLocal(g, prev, _a);
  const b = toLocal(g, cur, _b);
  if (!(a.z > 0 && b.z <= 0)) return false;
  const t = a.z / (a.z - b.z);
  const x = a.x + (b.x - a.x) * t;
  const y = a.y + (b.y - a.y) * t;
  return Math.abs(x) <= g.halfW && Math.abs(y) <= g.halfH;
}
