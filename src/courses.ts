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
  /** height of the bottom of the opening above the course datum (m) */
  bottom: number;
  /** hang the gate from a structure at this height (m) instead of standing it on legs */
  hangTo?: number;
  /** height of the floor its legs stand on (m), for a gate on an upper floor or a sill (default 0) */
  base?: number;
}

/** Scenery sets the world builder knows how to make (see scenery.ts / world.ts). */
export type SceneryId = 'meadow' | 'factory' | 'canyon' | 'city' | 'stream';

import type { WindSpec } from './wind';

/** What covers the ground: grass catches arms and props, pavement does not. */
export type Surface = 'grass' | 'paved' | 'sand';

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
  /** Revision of the gate layout (default 1). Bump it whenever gates move: best laps are kept per
   * revision, so times set on the old layout stay stored but no longer count on the new one. */
  layout?: number;
  /** take-off pad; yaw 0 faces -Z. Put it on the approach line of the first gate, facing it. */
  start: { x: number; z: number; yaw: number };
  /** where the pilot stands for the line-of-sight view (eye height included) */
  pilot: { x: number; y: number; z: number };
}

/** Mountain road centreline, in metres above the river. The same survey points
 * set the grade, define the road bends and support the gates. */
export const MOUNTAIN_ROAD = [
  { x: 14, y: 0, z: -86 },
  { x: 40, y: 6, z: -86 },
  { x: 60, y: 13, z: -68 },
  { x: 48, y: 18, z: -44 },
  { x: 24, y: 12, z: -30 },
  { x: 16, y: 6.8, z: -6 },
  { x: 32, y: 9, z: 18 },
  { x: 56, y: 13, z: 38 },
  { x: 40, y: 7, z: 64 },
  { x: 10, y: 0, z: 80 },
];

export const COURSES: Course[] = [
  {
    id: 'meadow',
    name: '草原サーキット',
    description: '風車のある牧草地を巡る 11 ゲート。納屋を抜けて上昇し、木橋の下へ切り返します。最後は干し草の並ぶ丘のふもとを低空で戻ります。',
    layout: 2,
    elevation: 0,
    scenery: 'meadow',
    surface: 'grass',
    // a light breeze from the west-south-west over open grassland
    wind: { speed: 2.5, from: 250, shear: 0.14, turbulence: 0.12 },
    gates: [
      { x: 0, z: -30, bottom: 0.3 },
      { x: 22, z: -62, bottom: 0.3 },
      { x: 51, z: -72, bottom: 0.8, hangTo: 6.4 },
      { x: 80, z: -62, bottom: 5 },
      { x: 92, z: -32, bottom: 2 },
      { x: 66, z: -8, bottom: 0.45 },
      { x: 60, z: 21, bottom: 1 },
      { x: 32, z: 40, bottom: 5.4 },
      { x: 0, z: 32, bottom: 0.6 },
      { x: -26, z: 20, bottom: 0.3 },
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
      '組立棟から高架の渡り廊下を通り、倉庫の棚の間へ急降下する 14 ゲート。屋外では配管とサイロを抜け、鉄骨の中段から海に向かって旋回し、港のクレーンとコンベアをくぐります。',
    layout: 2,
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
      { x: 2, z: 24, bottom: 4, hangTo: 12 }, // under the cargo gantry
      { x: -20, z: 25, bottom: 0.4 }, // under the outdoor conveyor
    ],
    // on the racing line 22 m before gate 1, facing it
    start: { x: -40.4, z: -3.5, yaw: 0.725 },
    // to the left of the pad, clear of the line in from the last gate
    pilot: { x: -42.9, y: 1.7, z: 2.7 },
  },
  {
    id: 'canyon',
    name: '赤岩の荒野',
    description:
      '標高 1,300 m の荒野で、赤い砂岩の山を一周する 13 ゲート。砂地にそびえる岩柱の間を縫い、天然アーチをくぐって尾根を越えます。北の岩棚から S 字に曲がる細い谷を下り、岩の隙間から平地へ飛び出します。空気密度は海面の約 88% で、推力が落ちます。',
    elevation: 1300,
    scenery: 'canyon',
    surface: 'sand',
    // a southerly breeze blowing up the canyon from the open valley
    wind: { speed: 5, from: 190, shear: 0.18, turbulence: 0.15 },
    gates: [
      { x: -60, z: 18, bottom: 0.3 }, // into the wash
      { x: -48, z: 2, bottom: 0.5 }, // hoodoo slalom
      { x: -66, z: -18, bottom: 0.5 },
      { x: -57, z: -42, bottom: 1 }, // under the natural arch
      { x: -63, z: -63, bottom: 6, base: 4.5 }, // across the spine
      { x: -47, z: -84, bottom: 6.5 }, // round the north end of the wash
      { x: -4, z: -90, bottom: 8.5, base: 8 }, // on the ledge
      // off the ledge, at the apex of the turn for the slot: a ~20 m radius between the north wall
      // and the butte (closer to the ledge it was a 9 m hairpin taken while dropping off the ledge)
      { x: 18, z: -83, bottom: 5.5 },
      { x: 25, z: -60, bottom: 2 }, // diving into the slot
      { x: 29, z: -40, bottom: 1 }, // the S-bend
      { x: 25, z: -14, bottom: 0.3 }, // under the chockstone
      { x: 16, z: 27, bottom: 2.5 }, // out into the valley
      { x: -30, z: 45, bottom: 0.3 }, // the fast straight
    ],
    layout: 3,
    // on the racing line 22 m before gate 1, facing it
    start: { x: -51.5, z: 38.3, yaw: 0.397 },
    // behind and to the right of the pad, clear of the line in from the last gate
    pilot: { x: -46.8, y: 1.7, z: 41.8 },
  },
  {
    id: 'city',
    name: '夜の都市',
    layout: 2,
    description: '夜の市街地を巡る 14 ゲート。西の大通りで歩行者デッキをくぐり、立体駐車場の屋上へ。東のデッキを飛び越え、広場沿いの枝道を抜けて交差点を回ります。',
    elevation: 18,
    scenery: 'city',
    surface: 'paved',
    wind: { speed: 3, from: 220, shear: .28, turbulence: .16 },
    gates: [
      { x: -36, z: 22, bottom: .3 },
      { x: -36, z: -8, bottom: .7, hangTo: 7 },
      { x: -33, z: -39, bottom: 2.4 },
      { x: -30, z: -63, bottom: 7.4 },
      { x: 0, z: -72, bottom: 10, base: 7.5 },
      { x: 30, z: -63, bottom: 8 },
      { x: 35, z: -37, bottom: 5.6 },
      { x: 36, z: -8, bottom: 10, base: 8 },
      { x: 44, z: 18, bottom: 5.2 },
      { x: 60, z: 39, bottom: 1.2 },
      { x: 45, z: 62, bottom: .5 },
      { x: 13, z: 70, bottom: 2.5 },
      { x: -17, z: 64, bottom: .8 },
      { x: -36, z: 50, bottom: .4 },
    ],
    start: { x: -36, z: 44, yaw: 0 },
    pilot: { x: -32, y: 1.7, z: 48 },
  },
  {
    id: 'stream',
    name: '日本の谷川',
    description: '秋の渓流と山道を巡る 15 ゲート。朱塗りの橋をくぐって上流の岩場で折り返し、川面から 18 m の峠へ。橋のたもとまで下ってもう一度登り、杉林と紅葉の間を抜けて河原へ戻ります。',
    elevation: 620,
    scenery: 'stream',
    surface: 'sand',
    wind: { speed: 2, from: 165, shear: .2, turbulence: .1 },
    gates: [
      { x: -13, z: 28, bottom: .3 },
      { x: -13, z: -6, bottom: .5 },
      { x: -8, z: -34, bottom: .35 },
      { x: 1, z: -65, bottom: 1 },
      ...MOUNTAIN_ROAD.map(({ x, y, z }) => ({ x, z, base: y, bottom: y + 1 })),
      { x: -13, z: 65, bottom: .4 },
    ],
    start: { x: -13, z: 50, yaw: 0 },
    pilot: { x: -9, y: 1.7, z: 53 },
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
