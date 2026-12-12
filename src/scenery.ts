/**
 * Solid scenery of each course as plain data (DOM-free): the world builder renders it and the same
 * list makes the colliders. The canyon uses its detailed mesh for contacts and coarse wind proxies.
 */
import { Vector3 } from 'three';
import { boxCollider, cylCollider, type CollisionWorld } from './collision';
import type { Course } from './courses';
import { canyonGeometry, canyonWindShapes } from './rocks';

export type SceneryMaterial =
  | 'concrete'
  | 'brick'
  | 'barn'
  | 'timber'
  | 'fence'
  | 'hay'
  | 'mill'
  | 'gantry'
  | 'roof'
  | 'steel'
  | 'post'
  | 'hall'
  | 'hallTrim'
  | 'tank'
  | 'chimney'
  | 'pipe'
  | 'pallet'
  | 'machine'
  | 'rack'
  | 'gallery'
  | 'grating'
  | 'forklift'
  | 'rock'
  | 'tower'
  | 'deck'
  | 'pier'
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

/** Keep the uninterrupted fence footprint for placing trees, with open gaps for flight. */
export function fenceParts({ x, y0, z, w, h, d, yaw }: SceneryBox): SceneryBox[] {
  const parts: SceneryBox[] = [];
  const n = Math.ceil(w / 3.2);
  for (let i = 0; i <= n; i++) {
    const t = (i / n - .5) * w;
    parts.push(box(x + t * Math.cos(yaw), y0, z - t * Math.sin(yaw), .2, h, .2, yaw, 'timber'));
  }
  for (const y of [.43, .88]) parts.push(box(x, y0 + y * h - .07, z, w, .14, d, yaw, 'timber'));
  return parts;
}

const box = (x: number, y0: number, z: number, w: number, h: number, d: number, yaw: number, mat: SceneryMaterial): SceneryBox => ({
  kind: 'box', x, y0, z, w, h, d, yaw, mat,
});
const cyl = (x: number, z: number, y0: number, y1: number, r: number, mat: SceneryMaterial): SceneryCyl => ({ kind: 'cyl', x, z, y0, y1, r, mat });

/** The barn has open gable ends, with the gate suspended from its central tie beam.
 * The bridge follows the dry drainage ditch on the inside of the bend. */
function meadow(): SceneryItem[] {
  const s: SceneryItem[] = [
    cyl(32, -29, 0, 16, 3.8, 'mill'),
    cyl(32, -29, 16, 18.8, 2.3, 'roof'),
    box(51, 7, -72, 27, 0.32, 17, 0, 'roof'),
    box(66, 5, -8, 40, 0.55, 5.8, 0, 'timber'),
  ];
  for (const k of [-1, 1]) {
    s.push(box(51, 0, -72 + k * 7.6, 26, 7, 0.4, 0, 'barn'));
    for (const x of [38, 44.5, 51, 57.5, 64]) {
      s.push(box(x, 0, -72 + k * 7.2, 0.48, 7, 0.5, 0, 'timber'));
    }
    for (const x of [47, 56, 76, 85]) s.push(box(x, 0, -8 + 2 * k, 0.65, 5, 0.65, 0, 'timber'));
    s.push(box(66, 5.55, -8 + k * 2.8, 40, 1, 0.13, 0, 'fence'));
  }
  for (const x of [38, 44.5, 51, 57.5, 64]) s.push(box(x, 6.4, -72, 0.45, 0.6, 15, 0, 'timber'));
  // Pasture fences with gaps for the track and several haystacks.
  for (const [x, z, w, yaw] of [[-5, -60, 42, 0.8], [16, -11, 28, 0.85], [25, 55, 58, -0.12],
    [25, 16, 32, -0.2], [104, -37, 46, 1.5], [-42, 4, 43, 1.4], [35, -95, 56, 0.14]]) {
    s.push(box(x, 0, z, w, 1.3, 0.16, yaw, 'fence'));
  }
  for (const [x, z] of [[4, -52], [19, -39], [10, 16], [-19, 42], [-11, 43], [41, 24],
    [13, 51], [82, 8], [87, 14], [43, -66], [55, -78], [21, -91], [-38, -27]]) {
    for (const dx of [-1, 1]) s.push(cyl(x + dx, z, 0, 1.45, 0.98, 'hay'));
    s.push(cyl(x, z, 1.45, 2.9, 0.97, 'hay'));
  }
  return s;
}

/** An opening in a building wall: centre along the wall, width, and its bottom / top height. */
interface Opening {
  c: number;
  w: number;
  y0: number;
  y1: number;
}

/** Walls of a building (with openings), its roof and a band of trim at the eaves. */
function building(
  s: SceneryItem[],
  b: { x0: number; x1: number; z0: number; z1: number; h: number },
  openings: { n?: Opening[]; s?: Opening[]; w?: Opening[]; e?: Opening[] },
): void {
  const t = 0.4;
  // one wall from a to b along x (horizontal) or z, at the fixed coordinate k
  const wall = (alongX: boolean, a: number, bEnd: number, k: number, ops: Opening[] = []) => {
    const put = (c0: number, c1: number, y0: number, y1: number) => {
      if (c1 - c0 < 0.05 || y1 - y0 < 0.05) return;
      const c = (c0 + c1) / 2, len = c1 - c0;
      s.push(alongX ? box(c, y0, k, len, y1 - y0, t, 0, 'hall') : box(k, y0, c, t, y1 - y0, len, 0, 'hall'));
    };
    let cur = a;
    for (const o of [...ops].sort((p, q) => p.c - q.c)) {
      const o0 = o.c - o.w / 2, o1 = o.c + o.w / 2;
      put(cur, o0, 0, b.h);
      put(o0, o1, 0, o.y0);
      put(o0, o1, o.y1, b.h);
      // trim around the opening
      s.push(alongX ? box(o.c, o.y1, k, o.w + 0.6, 0.4, t + 0.3, 0, 'hallTrim') : box(k, o.y1, o.c, t + 0.3, 0.4, o.w + 0.6, 0, 'hallTrim'));
      cur = o1;
    }
    put(cur, bEnd, 0, b.h);
  };
  wall(true, b.x0, b.x1, b.z0, openings.n);
  wall(true, b.x0, b.x1, b.z1, openings.s);
  wall(false, b.z0, b.z1, b.x0, openings.w);
  wall(false, b.z0, b.z1, b.x1, openings.e);
  const cx = (b.x0 + b.x1) / 2, cz = (b.z0 + b.z1) / 2;
  s.push(box(cx, b.h, cz, b.x1 - b.x0 + 1, 0.5, b.z1 - b.z0 + 1, 0, 'roof'));
}

/**
 * The factory site. Route: yard -> A (assembly hall) through its roller door, between the columns,
 * climb over the mezzanine and out of a high window -> glazed conveyor gallery -> B (warehouse)
 * at the upper level, dive into the rack aisle, out of its door -> under the pipe rack -> through
 * the cross between four silos -> through the middle level of a steel process frame -> dive under
 * the quayside gantry and outdoor conveyor -> yard.
 */
export const FACTORY = {
  A: { x0: -100, x1: -30, z0: -110, z1: -50, h: 15, door: { c: -75, w: 10, y0: 0, y1: 8 } },
  B: { x0: 10, x1: 70, z0: -120, z1: -70, h: 14, door: { c: 60, w: 10, y0: 0, y1: 8 } },
  /** enclosed conveyor gallery from A's window to B, along z = galleryZ */
  galleryZ: -96,
  galleryFloor: 7.6,
  galleryRoof: 13.4,
  galleryHalfW: 3,
  mezzanine: { x0: -54, x1: -32, z0: -110, z1: -88, y: 6.2 },
  frame: { x0: 10, x1: 22, z0: -14, z1: -2, floors: [8.3, 16.3] },
};

function factory(): SceneryItem[] {
  const s: SceneryItem[] = [];
  const { A, B, galleryZ: gz, galleryFloor: gf, galleryRoof: gr, galleryHalfW: gw, mezzanine: mz, frame: fr } = FACTORY;

  // ================= A: assembly hall
  building(s, A, {
    s: [A.door], // roller door from the yard
    e: [{ c: gz, w: 8, y0: 8, y1: 13 }], // high window onto the conveyor gallery
  });
  // a row of columns across the hall (the course threads between two of them)
  for (const x of [-88, -62, -36]) s.push(box(x, 0, -75, 0.8, A.h, 0.8, 0, 'steel'));
  // mezzanine (second floor) in the north-east corner, on columns, with a railing on its open side
  s.push(box((mz.x0 + mz.x1) / 2, mz.y - 0.4, (mz.z0 + mz.z1) / 2, mz.x1 - mz.x0, 0.4, mz.z1 - mz.z0, 0, 'concrete'));
  for (const x of [-52, -43, -34]) s.push(box(x, 0, mz.z1 + 0.5, 0.5, mz.y - 0.4, 0.5, 0, 'steel'));
  s.push(box((mz.x0 + mz.x1) / 2, mz.y, mz.z1 - 0.1, mz.x1 - mz.x0, 1.1, 0.1, 0, 'steel'));
  // storage under the mezzanine and things on it
  for (let x = -50; x <= -36; x += 7) s.push(box(x, 0, -100, 4, 2.5, 6, 0, 'pallet'));
  for (const x of [-50, -38]) s.push(box(x, mz.y, -107, 4, 2.2, 3, 0, 'steel'));
  // assembly line: a conveyor with machines along it, in the south-east of the hall
  s.push(box(-50, 0, -62, 30, 1.1, 1.4, 0, 'steel'));
  for (const x of [-62, -52, -42]) s.push(box(x, 0, -67, 4, 3 + ((x / 2) % 2 === 0 ? 1 : 0), 4, 0, 'machine'));
  s.push(box(-38, 0, -56, 5, 2.4, 3, 0, 'machine'));
  // presses along the west wall
  for (const z of [-62, -72, -84, -96]) s.push(box(-95, 0, z, 5, 5, 5, 0, 'machine'));
  // overhead crane bridge across the hall (well above the course)
  s.push(box(-66, 13.6, -80, 1.4, 1, A.z1 - A.z0 - 2, 0, 'steel'));
  for (const x of [-99, -31]) s.push(box(x + (x < -60 ? 0.6 : -0.6), 13, -80, 0.6, 0.6, A.z1 - A.z0 - 1, 0, 'steel'));

  // ================= enclosed conveyor gallery from A's window to B's west wall
  const gx0 = A.x1 + 0.2, gx1 = B.x0 - 0.2, gl = gx1 - gx0, gc = (gx0 + gx1) / 2;
  s.push(box(gc, gf - 0.4, gz, gl, 0.4, gw * 2 + 0.8, 0, 'concrete')); // floor
  s.push(box(gc, gr, gz, gl, 0.4, gw * 2 + 0.8, 0, 'roof')); // roof
  for (const k of [-1, 1]) s.push(box(gc, gf, gz + k * (gw + 0.2), gl, gr - gf, 0.4, 0, 'gallery')); // side walls
  s.push(box(gc, gf, gz - gw + 0.8, gl, 0.9, 0.9, 0, 'steel')); // the belt along one side
  for (let x = gx0 + 6; x < gx1 - 2; x += 12) for (const k of [-1, 1]) s.push(box(x, 0, gz + k * gw, 0.6, gf - 0.4, 0.6, 0, 'steel'));

  // ================= B: high-bay warehouse
  building(s, B, {
    w: [{ c: gz, w: gw * 2, y0: gf, y1: gr }], // the gallery comes in high up
    s: [B.door], // loading door
  });
  // pallet racks (10 m high) in rows along x; the course dives down the aisle at z = -96.
  // The rows south of it stop short so the turn towards the door stays clear.
  for (const [z, x1] of [[-114, 44], [-102, 44], [-90, 34], [-78, 34]] as const) {
    const x0 = 16;
    s.push(box((x0 + x1) / 2, 0, z, x1 - x0, 10, 2.4, 0, 'rack'));
  }
  // loading area: pallets, a forklift-sized box, dock levellers
  for (const [x, z] of [[62, -112], [66, -104], [64, -96], [50, -116]] as const) s.push(box(x, 0, z, 3, 1.6, 3, 0, 'pallet'));
  s.push(box(48, 0, -76, 1.6, 2.2, 3, 0.4, 'forklift'));

  // ================= outdoor plant
  // pipe rack along x south of the buildings: the course goes under it at x = 62
  const rz = -45;
  for (let x = -22; x <= 106; x += 8) {
    for (const dz of [-1.6, 1.6]) s.push(box(x, 0, rz + dz, 0.3, 5.4, 0.3, 0, 'steel'));
    s.push(box(x, 4.2, rz, 0.3, 0.3, 3.5, 0, 'steel'));
  }
  for (const [dz, y, r] of [[-1, 4.9, 0.3], [-0.2, 4.85, 0.25], [0.6, 4.95, 0.35], [1.25, 4.8, 0.18]] as const) {
    s.push(box(42, y - r, rz + dz, 128, r * 2, r * 2, 0, 'pipe'));
  }
  // four silos: the course crosses between them
  for (const [x, z] of [[50, -22], [78, -22], [50, 6], [78, 6]] as const) {
    s.push(cyl(x, z, 0, 20, 5, 'tank'));
    s.push(cyl(x, z, 20, 22.5, 3, 'tank'));
  }
  // steel process frame with two floors; the course flies through the middle level
  for (const x of [fr.x0, fr.x1]) for (const z of [fr.z0, fr.z1]) s.push(box(x, 0, z, 0.5, 24, 0.5, 0, 'steel'));
  for (const y of fr.floors) s.push(box((fr.x0 + fr.x1) / 2, y - 0.3, (fr.z0 + fr.z1) / 2, fr.x1 - fr.x0 + 0.5, 0.3, fr.z1 - fr.z0 + 0.5, 0, 'grating'));
  s.push(box((fr.x0 + fr.x1) / 2, 24, (fr.z0 + fr.z1) / 2, fr.x1 - fr.x0 + 0.5, 0.4, fr.z1 - fr.z0 + 0.5, 0, 'steel'));
  // process vessels and columns around it
  s.push(cyl(16, -22, 0, 38, 2.5, 'tank'));
  s.push(cyl(28, -24, 0, 28, 2, 'tank'));
  s.push(cyl(16, -8, 16.3, 21, 2, 'tank')); // vessel on the upper floor
  s.push(cyl(-5, 1, 0, 7, 3, 'tank'));
  // Ship-to-shore gantry. The approach from the process frame runs diagonally under the beam.
  for (const x of [-10, 14]) {
    for (const z of [20, 28]) s.push(box(x, 0, z, 1.2, 12, 1.2, 0, 'gantry'));
    s.push(box(x, 0, 24, 1.8, 1.1, 12, 0, 'steel'));
  }
  s.push(box(2, 12, 24, 31, 1.6, 4, 0, 'gantry'));
  // outdoor conveyor crossing the return leg; the course goes under it at z = 25
  s.push(box(-20, 5, 14, 2.4, 1.4, 52, 0, 'gallery'));
  for (const z of [-8, 36]) for (const dx of [-1, 1]) s.push(box(-20 + dx, 0, z, 0.4, 5, 0.4, 0, 'steel'));

  // ================= the rest of the site
  // chimney and boiler house behind B
  s.push(cyl(92, -100, 0, 50, 2.6, 'chimney'));
  s.push(box(92, 0, -86, 12, 8, 14, 0, 'brick'));
  s.push(box(92, 8, -86, 12.4, 0.3, 14.4, 0, 'roof'));
  // container stacks in the yard (west)
  const stack = (x: number, z: number, yaw: number, n: number, c: number) => {
    for (let k = 0; k < n; k++) s.push(box(x, k * 2.6, z, 2.4, 2.6, 12, yaw, `container${(c + k) % 4}` as SceneryMaterial));
  };
  for (let i = 0; i < 6; i++) stack(-122 + i * 3, -30, 0, 1 + (i % 3 === 0 ? 1 : 0), i);
  for (let i = 0; i < 5; i++) stack(-118 + i * 3, 0, 0, 2 - (i % 2), i + 1);
  for (let i = 0; i < 10; i++) stack(-14 + 3 * i, 47, 0, 1 + i % 3, i);
  // tank farm east
  for (const [x, z, r] of [[110, -40, 7], [110, -10, 7], [128, -25, 6]] as const) s.push(cyl(x, z, 0, 11, r, 'tank'));
  // office block by the gate to the site
  s.push(box(-78, 0, 34, 20, 12, 12, 0, 'concrete'));
  s.push(box(-78, 12, 34, 20.4, 0.4, 12.4, 0, 'roof'));
  // light masts
  for (const [x, z] of [[-62, 20], [0, -30], [40, 30], [-110, -60], [90, -60]]) s.push(box(x, 0, z, 0.4, 18, 0.4, 0, 'post'));
  return s;
}

function city(): SceneryItem[] {
  const items: SceneryItem[] = [];
  // Street blocks and the low roof in the north. Only local obstacles enter the wind grid.
  for (const [x, z, w, d, h] of [
    [-67,-65,29,36,54], [-70,-27,33,30,85], [-66,9,33,34,46], [-64,47,26,28,34],
    [-50,88,32,26,66], [-10,99,28,26,37], [28,100,38,30,57], [71,83,24,24,38],
    [93,48,28,32,45], [88,9,29,34,76], [67,-26,32,32,48], [64,-72,29,32,88],
    [22,-106,31,23,41], [-18,-110,33,26,65],
    [-12,-29,19,29,42], [11,-25,22,36,65], [-9,13,27,27,57],
    [15,14,16,23,30], [-1,41,33,22,22], [0,-72,26,17,7.5],
  ]) items.push(box(x, 0, z, w, h, d, 0, 'tower'));
  items.push(box(0, 7, -8, 104, 1, 6, 0, 'deck'));
  for (const x of [-46, -26, -10, 26, 46]) items.push(box(x, 0, -8, 1.6, 7, 3, 0, 'pier'));
  return items;
}

function stream(): SceneryItem[] {
  // The east approach ends at the retaining wall beside the mountain road.
  const items: SceneryItem[] = [box(9, 6, -6, 6, .8, 4.2, 0, 'deck')];
  for (const x of [-29, 5, 11]) items.push(box(x, 0, -6, 2, 6, 5, 0, 'pier'));
  return items;
}

/** Axis-aligned box (m). */
export interface Aabb {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  z0: number;
  z1: number;
}

/** Air inside buildings: no wind there (only what comes in through the openings). */
export function indoorZones(course: Course): Aabb[] {
  if (course.scenery !== 'factory') return [];
  const { A, B, galleryZ: gz, galleryFloor: gf, galleryRoof: gr, galleryHalfW: gw } = FACTORY;
  const hall = (b: typeof A): Aabb => ({ x0: b.x0 + 0.2, x1: b.x1 - 0.2, y0: 0, y1: b.h, z0: b.z0 + 0.2, z1: b.z1 - 0.2 });
  return [hall(A), hall(B), { x0: A.x1, x1: B.x0, y0: gf, y1: gr, z0: gz - gw, z1: gz + gw }];
}

/** Windsocks (pole foot positions): one by the start pad, a few around the site. */
export const WINDSOCK_POLE = 4;
export function windsockSpots(course: Course): { x: number; y0: number; z: number }[] {
  // by the pad: 6 m to the side (away from the line-of-sight pilot) and 2 m ahead, where the pilot
  // sees it beside the pad, clear of the line the quad takes off along
  const { x, z, yaw } = course.start;
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  const side = course.scenery === 'factory' ? -6 : 6; // + = left of the take-off heading
  const pad = { x: x + fx * 2 + fz * side, y0: 0, z: z + fz * 2 - fx * side };
  if (course.scenery === 'factory') return [pad, { x: 10, y0: 0, z: 62 }, { x: 40, y0: FACTORY.B.h + 0.5, z: -110 }, { x: -110, y0: 0, z: -40 }];
  if (course.scenery === 'canyon') return [pad, { x: -42, y0: 0, z: 17 }, { x: -75, y0: 0, z: 30 }, { x: 40, y0: 0, z: 30 }];
  if (course.scenery === 'city') return [pad, { x: -6, y0: 7.5, z: -78 }, { x: 69, y0: 0, z: 42 }];
  if (course.scenery === 'stream') return [pad, { x: -15, y0: 0, z: -69 }, { x: -17, y0: 0, z: 23 }];
  return [pad, { x: -30, y0: 0, z: 45 }];
}

/** Solid scenery (coarse wind shapes for the canyon) with the windsock poles. */
export function sceneryItems(course: Course): SceneryItem[] {
  const builders = { factory, canyon: canyonWindShapes, meadow, city, stream };
  const items = builders[course.scenery]();
  for (const p of windsockSpots(course)) items.push(cyl(p.x, p.z, p.y0, p.y0 + WINDSOCK_POLE, 0.05, 'post'));
  return items;
}

/**
 * Bluff bodies for the wind's wake rules: the big things standing on the ground, each building as
 * a whole (not wall by wall); thin posts, things indoors and raised structures make no wake.
 */
export function windBodies(course: Course): SceneryItem[] {
  const indoor = indoorZones(course);
  const isIndoor = (x: number, z: number) => indoor.some((b) => x > b.x0 && x < b.x1 && z > b.z0 && z < b.z1);
  const bodies = sceneryItems(course).filter((it) => {
    if (it.y0 > 1 || it.mat === 'hall' || it.mat === 'hallTrim') return false;
    const height = it.kind === 'box' ? it.h : it.y1 - it.y0;
    const thin = it.kind === 'box' ? Math.min(it.w, it.d) < 1.5 : it.r < 0.75;
    return height >= 2.5 && !thin && !isIndoor(it.x, it.z);
  });
  if (course.scenery === 'factory') {
    for (const b of [FACTORY.A, FACTORY.B]) bodies.push(box((b.x0 + b.x1) / 2, 0, (b.z0 + b.z1) / 2, b.x1 - b.x0, b.h, b.z1 - b.z0, 0, 'hall'));
  }
  return bodies;
}

export function addSceneryColliders(collision: CollisionWorld, items: readonly SceneryItem[]) {
  const rocks = items.some((it) => it.mat === 'rock') ? canyonGeometry() : undefined;
  if (rocks) collision.setSurface(rocks);
  for (const it of items) {
    if (it.mat === 'rock') continue; // coarse cross sections are only for wind
    if (it.kind === 'cyl') {
      collision.add(cylCollider(it.x, it.z, it.y0, it.y1, it.r));
      continue;
    }
    for (const p of it.mat === 'fence' ? fenceParts(it) : [it]) {
      collision.add(boxCollider(new Vector3(p.x, p.y0 + p.h / 2, p.z), new Vector3(p.w / 2, p.h / 2, p.d / 2), p.yaw));
    }
  }
  return rocks;
}

/** Ground-plan footprints (x, z, radius) to keep random decoration (trees) away from. */
export function sceneryFootprints(items: readonly SceneryItem[]): [number, number, number][] {
  return items.map((it) => (it.kind === 'box' ? [it.x, it.z, Math.hypot(it.w, it.d) / 2 + 3] : [it.x, it.z, it.r + 3]));
}
