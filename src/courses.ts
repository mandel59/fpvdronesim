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
}

/** Scenery sets the world builder knows how to make. */
export type SceneryId = 'meadow';

export interface Course {
  /** stable id, used for settings and best-lap records */
  id: string;
  name: string;
  description: string;
  /** site elevation above sea level (m): sets the air density */
  elevation: number;
  scenery: SceneryId;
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
