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
}

/** Scenery sets the world builder knows how to make (see scenery.ts / world.ts). */
export type SceneryId = 'meadow' | 'factory';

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
      'コンテナヤードのスラロームから工場棟の中を突き抜け、煙突のヘアピン、配管ラックのくぐり、タンクの間の高ゲートからのダイブまで、11 ゲートのテクニカルなコース。',
    elevation: 5,
    scenery: 'factory',
    surface: 'paved',
    gates: [
      { x: -50, z: 2, bottom: 0.3 }, // yard entrance
      { x: -62, z: -24, bottom: 0.3 }, // container slalom
      { x: -52, z: -46, bottom: 1 },
      { x: -30, z: -50, bottom: 1.5 }, // west roller door
      { x: 0, z: -50, bottom: 4, hangTo: 8.6 }, // hung from the crane girder
      { x: 30, z: -50, bottom: 1.5 }, // east roller door
      { x: 64, z: -56, bottom: 0.3 }, // hairpin around the chimney
      { x: 64, z: -24, bottom: 0.3 },
      { x: 40, z: -6, bottom: 0.3 }, // under the pipe rack
      { x: 8, z: -6, bottom: 10 }, // high between the tanks
      { x: -28, z: 10, bottom: 0.3 }, // after the dive
    ],
    // on the racing line 22 m before gate 1, facing it
    start: { x: -34.4, z: 17.6, yaw: 0.785 },
    // behind and to the right of the pad, at the edge of the yard
    pilot: { x: -29.5, y: 1.7, z: 18.3 },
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
