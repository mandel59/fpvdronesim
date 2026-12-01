/**
 * Race courses (DOM-free data). Everything that differs between courses lives here, so adding a
 * course means adding an entry; the world, race tracking, autopilot path, air density (elevation)
 * and best-lap records are all derived from it.
 */

/** One gate: where its opening sits on the ground plan. It faces along the course (from the
 * previous gate towards the next), and is flown towards its local -Z. */
export interface GateSpec {
  x: number;
  z: number;
  /** height of the bottom of the opening above the ground (m) */
  bottom: number;
  /** hang the gate from a structure at this height (m) instead of standing it on legs */
  hangTo?: number;
  /** height of the floor its legs stand on (m), for a gate on an upper floor or a sill (default 0) */
  base?: number;
}

/** Scenery sets the world builder knows how to make (see scenery.ts / world.ts). */
export type SceneryId = 'meadow' | 'factory';

import type { WindSpec } from './wind';

/** What covers the ground: grass catches arms and props, pavement does not. */
export type Surface = 'grass' | 'paved';

export interface Course {
  /** stable id, used for settings and best-lap records */
  id: string;
  name: string;
  description: string;
  /** site elevation above sea level (m): sets the air density */
  elevation: number;
  scenery: SceneryId;
  surface: Surface;
  /** prevailing wind */
  wind: WindSpec;
  /** gates in race order (a lap ends back through the first one) */
  gates: GateSpec[];
  /** take-off pad; yaw 0 faces -Z. Put it on the approach line of the first gate, facing it. */
  start: { x: number; z: number; yaw: number };
  /** where the pilot stands for the line-of-sight view (eye height included) */
  pilot: { x: number; y: number; z: number };
}

export const COURSES: Course[] = [
  {
    id: 'meadow',
    name: '草原サーキット',
    description: '木立と建物の間を抜ける 10 ゲートの周回コース。高低差のあるゲートが 3 つあります。',
    elevation: 0,
    scenery: 'meadow',
    surface: 'grass',
    // a light breeze from the west-south-west over open grassland
    wind: { speed: 2.5, from: 250, shear: 0.14, turbulence: 0.12 },
    gates: [
      { x: 0, z: -30, bottom: 0.3 },
      { x: 22, z: -62, bottom: 0.3 },
      { x: 58, z: -74, bottom: 4 },
      { x: 92, z: -50, bottom: 0.3 },
      { x: 96, z: -12, bottom: 0.3 },
      { x: 70, z: 18, bottom: 7 },
      { x: 32, z: 34, bottom: 0.3 },
      { x: 2, z: 40, bottom: 2 },
      { x: -28, z: 22, bottom: 0.3 },
      { x: -22, z: -4, bottom: 0.3 },
    ],
    // on the racing line 22 m before gate 1, facing it: take off and fly straight into the first gate
    start: { x: -14.7, z: -13.7, yaw: -0.74 },
    // just behind and to the right of the pad, clear of the racing line
    pilot: { x: -14.4, y: 1.7, z: -8.0 },
  },
  {
    id: 'factory',
    name: '臨海工場',
    description:
      '大きな組立棟と倉庫棟、屋外プラントを行き来する 13 ゲートのコース。シャッターから組立棟に入り、柱の間を抜けて中 2 階の上へ上がり、高窓から渡り廊下（屋根付きのコンベア通路）を通って倉庫棟へ。棚の通路に急降下して外へ出たら、配管ラックの下、サイロの十字の隙間、鉄骨フレームの中段を抜けて、屋外コンベアの下をくぐって戻ります。',
    elevation: 5,
    scenery: 'factory',
    surface: 'paved',
    // sea breeze off the water to the south, over a built-up site
    wind: { speed: 6, from: 180, shear: 0.22, turbulence: 0.15 },
    gates: [
      { x: -55, z: -20, bottom: 0.3 }, // yard in front of hall A
      { x: -75, z: -50, bottom: 1.5 }, // A: roller door
      { x: -75, z: -75, bottom: 0.5 }, // A: between the columns
      { x: -69, z: -90, bottom: 5 }, // A: climbing turn towards the mezzanine
      { x: -46, z: -96, bottom: 8.5, base: 6.2 }, // A: level over the mezzanine
      { x: -30, z: -96, bottom: 8.5, base: 8 }, // A: high window onto the conveyor gallery
      { x: 10, z: -96, bottom: 8.5, base: 7.6 }, // into warehouse B at the gallery's end
      { x: 30, z: -96, bottom: 1 }, // B: down in the rack aisle
      { x: 60, z: -70, bottom: 1.5 }, // B: loading door
      { x: 62, z: -45, bottom: 0.3 }, // under the pipe rack
      { x: 64, z: -8, bottom: 0.3 }, // the cross between the silos
      { x: 16, z: -8, bottom: 10, base: 8.3 }, // middle level of the steel frame
      { x: -20, z: 12, bottom: 0.3 }, // under the outdoor conveyor
    ],
    // on the racing line 22 m before gate 1, facing it
    start: { x: -40.4, z: -3.5, yaw: 0.725 },
    // to the left of the pad, clear of the line in from the last gate
    pilot: { x: -42.9, y: 1.7, z: 2.7 },
  },
];

export const DEFAULT_COURSE_ID = COURSES[0].id;

/** Length of one lap on the ground plan: gate to gate, back to the first (m). */
export function lapLength(course: Course): number {
  const g = course.gates;
  let d = 0;
  for (let i = 0; i < g.length; i++) {
    const a = g[i], b = g[(i + 1) % g.length];
    d += Math.hypot(b.x - a.x, b.z - a.z);
  }
  return d;
}

/** The course with that id, or the default course when it is unknown (e.g. removed). */
export function courseById(id: string): Course {
  return COURSES.find((c) => c.id === id) ?? COURSES[0];
}
