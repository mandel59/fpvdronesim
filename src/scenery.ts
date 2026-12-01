/**
 * Solid scenery of each course as plain data (DOM-free): the world builder renders it and the same
 * list makes the colliders, so tests can fly the demo through the real obstacles. Decoration that
 * needs no collision (trees are placed at random around the course line, ground markings, the sea)
 * stays in world.ts.
 */
import { Vector3 } from 'three';
import { boxCollider, cylCollider, type CollisionWorld } from './collision';
import type { Course } from './courses';

export type SceneryMaterial =
  | 'concrete'
  | 'brick'
  | 'roof'
  | 'steel'
  | 'post'
  | 'hall'
  | 'hallTrim'
  | 'tank'
  | 'chimney'
  | 'pipe'
  | 'pallet'
  | 'container0'
  | 'container1'
  | 'container2'
  | 'container3';

/** Box standing on y0, rotated about the vertical axis by yaw. */
export interface SceneryBox {
  kind: 'box';
  x: number;
  y0: number;
  z: number;
  w: number;
  h: number;
  d: number;
  yaw: number;
  mat: SceneryMaterial;
}

/** Vertical cylinder from y0 to y1. */
export interface SceneryCyl {
  kind: 'cyl';
  x: number;
  z: number;
  y0: number;
  y1: number;
  r: number;
  mat: SceneryMaterial;
}

export type SceneryItem = SceneryBox | SceneryCyl;

const box = (x: number, y0: number, z: number, w: number, h: number, d: number, yaw: number, mat: SceneryMaterial): SceneryBox => ({
  kind: 'box', x, y0, z, w, h, d, yaw, mat,
});
const cyl = (x: number, z: number, y0: number, y1: number, r: number, mat: SceneryMaterial): SceneryCyl => ({ kind: 'cyl', x, z, y0, y1, r, mat });

function meadow(): SceneryItem[] {
  const s: SceneryItem[] = [
    box(-60, 0, -55, 26, 9, 16, 0.35, 'brick'),
    box(-60, 9, -55, 26, 0.4, 16.6, 0.35, 'roof'),
    box(130, 0, -30, 10, 32, 10, 0.1, 'concrete'),
    box(40, 0, -20, 0.5, 14, 0.5, 0, 'post'),
    box(60, 0, -40, 0.5, 18, 0.5, 0, 'post'),
  ];
  // shipping containers
  for (let i = 0; i < 6; i++) {
    const stack = i % 3 === 0 ? 2 : 1;
    for (let k = 0; k < stack; k++) s.push(box(10 + i * 3, k * 2.6, -105 + (i % 2) * 0.6, 2.4, 2.6, 12, 0, `container${i % 4}` as SceneryMaterial));
  }
  // fly-through frame ("bando")
  const bx = -45, bz = 45, bs = 16, bh = 9;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) s.push(box(bx + (sx * bs) / 2, 0, bz + (sz * bs) / 2, 0.8, bh, 0.8, 0, 'concrete'));
  for (const k of [-1, 1]) {
    s.push(box(bx + (k * bs) / 2, bh, bz, 0.8, 0.8, bs + 0.8, 0, 'concrete'));
    s.push(box(bx, bh, bz + (k * bs) / 2, bs + 0.8, 0.8, 0.8, 0, 'concrete'));
  }
  s.push(box(bx, 4, bz, bs, 0.4, 4, 0, 'concrete'));
  return s;
}

/** Factory hall: walls along x = HALL.x0..x1, z = HALL.z0..z1, doors in both end walls. */
export const HALL = { x0: -30, x1: 30, z0: -62, z1: -38, h: 10, doorW: 8, doorH: 6, wall: 0.4 };

function factory(): SceneryItem[] {
  const s: SceneryItem[] = [];
  const { x0, x1, z0, z1, h, doorW, doorH, wall } = HALL;
  const zc = (z0 + z1) / 2, len = x1 - x0, dep = z1 - z0;
  // ---- the hall: long walls, end walls with a roller-door opening, roof
  s.push(box((x0 + x1) / 2, 0, z0, len, h, wall, 0, 'hall'));
  s.push(box((x0 + x1) / 2, 0, z1, len, h, wall, 0, 'hall'));
  for (const x of [x0, x1]) {
    const side = (dep - doorW) / 2;
    s.push(box(x, 0, z0 + side / 2, wall, h, side, 0, 'hall'));
    s.push(box(x, 0, z1 - side / 2, wall, h, side, 0, 'hall'));
    s.push(box(x, doorH, zc, wall, h - doorH, doorW, 0, 'hall'));
    // door frame trim and the rolled-up shutter box
    s.push(box(x, doorH, zc, wall + 0.3, 0.5, doorW + 0.6, 0, 'hallTrim'));
  }
  s.push(box((x0 + x1) / 2, h, zc, len + 1, 0.4, dep + 1, 0, 'roof'));
  // columns in two rows, clear of the centre aisle
  for (let x = x0 + 10; x < x1; x += 10) {
    for (const z of [z0 + 4, z1 - 4]) s.push(box(x, 0, z, 0.6, h, 0.6, 0, 'steel'));
  }
  // overhead crane: runway beams along the columns and a bridge girder across the hall at x = 0;
  // the hanging gate hangs from it
  for (const z of [z0 + 4, z1 - 4]) s.push(box((x0 + x1) / 2, 8, z, len - 2, 0.6, 0.5, 0, 'steel'));
  s.push(box(0, 8.6, zc, 1.2, 0.8, dep - 7, 0, 'steel'));
  // pallets and machines along the walls
  for (let x = x0 + 5; x < x1 - 2; x += 7) {
    s.push(box(x, 0, z0 + 1.6, 3, 1.4 + ((x * 7) % 3) * 0.5, 2, 0, 'pallet'));
    s.push(box(x + 2.5, 0, z1 - 1.8, 2.2, 1.8, 2.4, 0, 'steel'));
  }

  // ---- container yard (west): stacks that make the slalom between gates 1-3
  const stack = (x: number, z: number, yaw: number, n: number, c: number) => {
    for (let k = 0; k < n; k++) s.push(box(x, k * 2.6, z, 2.4, 2.6, 12, yaw, `container${(c + k) % 4}` as SceneryMaterial));
  };
  stack(-45, -12, 0.15, 2, 0);
  stack(-42, -15, 0.15, 1, 1);
  stack(-72, -27, -0.3, 2, 2);
  stack(-75, -29, -0.3, 1, 3);
  stack(-42, -32, 0.5, 2, 1);
  for (let i = 0; i < 5; i++) stack(-88 + i * 3, 10, 0, 1 + (i % 2), i);
  for (let i = 0; i < 4; i++) stack(-80 + i * 3, -60, 0, 2 - (i % 2), i + 2);

  // ---- east: chimney the hairpin wraps around, and a small boiler house at its foot
  s.push(cyl(80, -40, 0, 40, 2.2, 'chimney'));
  s.push(box(88, 0, -40, 8, 6, 10, 0, 'brick'));
  s.push(box(88, 6, -40, 8.4, 0.3, 10.4, 0, 'roof'));

  // ---- pipe rack crossing the return leg (pipes 3.6-4.6 m up), gate 9 goes under it
  const rx = 40, rz0 = -34, rz1 = 22, bent = 8;
  for (let z = rz0; z <= rz1; z += bent) {
    for (const dx of [-1.6, 1.6]) s.push(box(rx + dx, 0, z, 0.3, 4.8, 0.3, 0, 'steel'));
    s.push(box(rx, 3.4, z, 3.5, 0.3, 0.3, 0, 'steel'));
  }
  for (const [dx, y, r] of [[-1, 3.9, 0.25], [-0.3, 3.85, 0.2], [0.4, 3.95, 0.3], [1.1, 3.8, 0.15]] as const) {
    s.push(box(rx + dx, y - r, (rz0 + rz1) / 2, r * 2, r * 2, rz1 - rz0, 0, 'pipe'));
  }

  // ---- storage tanks: gate 10 is high between them, then a dive
  s.push(cyl(8, -21, 0, 12, 6, 'tank'));
  s.push(cyl(8, 9, 0, 12, 6, 'tank'));
  s.push(cyl(-6, -26, 0, 9, 4, 'tank'));

  // ---- office block south-west of the yard, and light masts
  s.push(box(-78, 0, 34, 20, 12, 12, 0, 'concrete'));
  s.push(box(-78, 12, 34, 20.4, 0.4, 12.4, 0, 'roof'));
  for (const [x, z] of [[-30, 26], [-64, -40], [52, -4], [20, -76], [64, -72]]) s.push(box(x, 0, z, 0.4, 16, 0.4, 0, 'post'));
  return s;
}

/** The solid scenery of a course. */
export function sceneryItems(course: Course): SceneryItem[] {
  return course.scenery === 'factory' ? factory() : meadow();
}

export function addSceneryColliders(collision: CollisionWorld, items: readonly SceneryItem[]): void {
  for (const it of items) {
    if (it.kind === 'box') collision.add(boxCollider(new Vector3(it.x, it.y0 + it.h / 2, it.z), new Vector3(it.w / 2, it.h / 2, it.d / 2), it.yaw));
    else collision.add(cylCollider(it.x, it.z, it.y0, it.y1, it.r));
  }
}

/** Ground-plan footprints (x, z, radius) to keep random decoration (trees) away from. */
export function sceneryFootprints(items: readonly SceneryItem[]): [number, number, number][] {
  return items.map((it) => (it.kind === 'box' ? [it.x, it.z, Math.hypot(it.w, it.d) / 2 + 3] : [it.x, it.z, it.r + 3]));
}
