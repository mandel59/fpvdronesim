import { Vector3 } from 'three';
import { boxCollider, type CollisionWorld } from './collision';
import { makeGate, type Gate } from './race';

/** Race course definition (DOM-free so it can be used in tests). */

export const GATE_W = 1.8;
export const GATE_H = 1.8;
export const BAR = 0.12;

/** [x, z, elevation of opening bottom] */
export const TRACK: [number, number, number][] = [
  [0, -30, 0.3],
  [22, -62, 0.3],
  [58, -74, 4],
  [92, -50, 0.3],
  [96, -12, 0.3],
  [70, 18, 7],
  [32, 34, 0.3],
  [2, 40, 2],
  [-28, 22, 0.3],
  [-22, -4, 0.3],
];

export const START = { pos: new Vector3(0, 0.04, 6), yaw: 0 };

/** Gates oriented along the course tangent (flown toward their local -Z). */
export function buildGates(): Gate[] {
  const n = TRACK.length;
  return TRACK.map(([x, z, elev], i) => {
    const [px, pz] = TRACK[(i - 1 + n) % n];
    const [nx, nz] = TRACK[(i + 1) % n];
    const yaw = Math.atan2(-(nx - px), -(nz - pz));
    return makeGate(new Vector3(x, elev + GATE_H / 2 + BAR, z), yaw, GATE_W, GATE_H);
  });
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
  const ow = GATE_W / 2 + BAR / 2, oh = GATE_H / 2 + BAR / 2;
  const parts: GatePart[] = [
    { x: 0, y: oh, w: GATE_W + BAR * 2, h: BAR, d: BAR, leg: false },
    { x: 0, y: -oh, w: GATE_W + BAR * 2, h: BAR, d: BAR, leg: false },
    { x: -ow, y: 0, w: BAR, h: GATE_H, d: BAR, leg: false },
    { x: ow, y: 0, w: BAR, h: GATE_H, d: BAR, leg: false },
  ];
  const legH = g.center.y - oh;
  if (legH > 0.05) {
    for (const sx of [-ow, ow]) parts.push({ x: sx, y: -oh - legH / 2, w: 0.08, h: legH, d: 0.08, leg: true });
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
    for (const p of gateParts(g)) {
      collision.add(boxCollider(gateToWorld(g, p.x, p.y, 0), new Vector3(p.w / 2, p.h / 2, p.d / 2), g.yaw));
    }
  }
}
