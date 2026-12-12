import { Vector3 } from 'three';
import { boxCollider, type CollisionWorld } from './collision';
import type { Course } from './courses';
import { makeGate, type Gate } from './race';

/** Gate geometry and course -> gates / start (DOM-free so it can be used in tests). */

/** Gate opening sizes on offer (square, m). 1.5 m is about the MultiGP standard 5 ft gate. */
export const GATE_SIZES = [1.5, 1.8, 2.4, 3.0] as const;
/** The size the courses were first made with (records at this size keep the plain course key). */
export const CLASSIC_GATE_SIZE = 1.8;
export const DEFAULT_GATE_SIZE = 2.4;
export const BAR = 0.12;
export const BOARD = { size: .76, depth: .08 };

/** Height of the quad's origin when resting on the start pad. */
const START_HEIGHT = 0.04;

/** Gates oriented along the course tangent (flown toward their local -Z). */
export function buildGates(course: Course, size: number = DEFAULT_GATE_SIZE): Gate[] {
  const specs = course.gates;
  const n = specs.length;
  return specs.map(({ x, z, bottom, hangTo, base }, i) => {
    const prev = specs[(i - 1 + n) % n];
    const next = specs[(i + 1) % n];
    const yaw = Math.atan2(-(next.x - prev.x), -(next.z - prev.z));
    return makeGate(new Vector3(x, bottom + size / 2 + BAR, z), yaw, size, size, hangTo, base);
  });
}

/** Take-off position (on the pad) and heading of a course. */
export function courseStart(course: Course): { pos: Vector3; yaw: number } {
  const { x, z, yaw } = course.start;
  return { pos: new Vector3(x, START_HEIGHT, z), yaw };
}

/** A box part of a gate, in gate-local coordinates (center + size). */
export interface GatePart {
  x: number;
  y: number;
  w: number;
  h: number;
  d: number;
  leg: boolean;
}

export function gateParts(g: Gate): GatePart[] {
  const W = g.halfW * 2, H = g.halfH * 2;
  const ow = W / 2 + BAR / 2, oh = H / 2 + BAR / 2;
  const parts: GatePart[] = [
    { x: 0, y: oh, w: W + BAR * 2, h: BAR, d: BAR, leg: false },
    { x: 0, y: -oh, w: W + BAR * 2, h: BAR, d: BAR, leg: false },
    { x: -ow, y: 0, w: BAR, h: H, d: BAR, leg: false },
    { x: ow, y: 0, w: BAR, h: H, d: BAR, leg: false },
  ];
  if (g.hangTo !== undefined) {
    // hanging: two rods from the top bar up to the structure it hangs from
    const rodH = g.hangTo - (g.center.y + oh + BAR / 2);
    if (rodH > 0.05) for (const sx of [-ow, ow]) parts.push({ x: sx, y: oh + BAR / 2 + rodH / 2, w: 0.05, h: rodH, d: 0.05, leg: true });
    return parts;
  }
  // legs down to the floor it stands on (the ground, an upper floor or a window sill)
  const legH = g.center.y - oh - BAR / 2 - (g.base ?? 0);
  if (legH > 0.05) {
    for (const sx of [-ow, ow]) parts.push({ x: sx, y: -oh - BAR / 2 - legH / 2, w: 0.08, h: legH, d: 0.08, leg: true });
  }
  return parts;
}

/** Local gate point -> world. */
export function gateToWorld(g: Gate, x: number, y: number, z: number, out = new Vector3()): Vector3 {
  // rotation about Y by yaw
  return out.set(g.center.x + g.cos * x + g.sin * z, g.center.y + y, g.center.z - g.sin * x + g.cos * z);
}

export function addGateColliders(collision: CollisionWorld, gates: Gate[]): void {
  for (const g of gates) {
    const sign = gateToWorld(g, 0, g.halfH + BAR + BOARD.size / 2, 0);
    collision.add(boxCollider(sign, new Vector3(BOARD.size / 2, BOARD.size / 2, BOARD.depth / 2), g.yaw));
    for (const p of gateParts(g)) {
      collision.add(boxCollider(gateToWorld(g, p.x, p.y, 0), new Vector3(p.w / 2, p.h / 2, p.d / 2), g.yaw));
    }
  }
}

/** Best-lap key for a course flown with a gate size: bigger gates are easier, so each size keeps its
 * own record (the original 1.8 m gates keep the plain course id, so old records stay where they were).
 * A revised gate layout starts afresh under `id#layout`; the first layout keeps the plain id. */
export function recordKey(course: Pick<Course, 'id' | 'layout'>, gateSize: number): string {
  const layout = course.layout ?? 1;
  const id = layout > 1 ? `${course.id}#${layout}` : course.id;
  return gateSize === CLASSIC_GATE_SIZE ? id : `${id}@${gateSize}`;
}
