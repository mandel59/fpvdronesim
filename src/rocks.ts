import * as THREE from 'three';
import { noiseField } from './terrain';
import { seededRng } from './rng';
import type { SceneryItem } from './scenery';

/** Cross sections along the ridgeline. Each bank follows its own spline in plan
 * (x,z to x,z). The final ordinate is the local crest height, in metres. */
type Section = [number, number, number, number, number];
const ridges: Section[][] = [
  // Central butte, from its northern nose to the split tail. The eastern face
  // of this formation and the western face of the next one form the slot.
  [
    [-18, -76, -13, -77, 0],
    [-29, -70, 2, -74, 17],
    [-34, -65, 13, -68, 26],
    [-32, -54, 19, -60, 31],
    [-38, -44, 21, -49, 24],
    [-33, -36, 23.5, -40, 35],
    [-29, -27, 21, -31, 38],
    [-34, -16, 19, -20, 33],
    [-29, -6, 19.5, -12, 23],
    [-16, 0, 13, -3, 19],
    [-13, 6, 1, 4, 15],
    [-10, 8, -6, 9, 0],
  ],
  // East wall, with fluted promontories reaching into the valley.
  [
    [35, -117, 54, -127, 0],
    [40, -99, 75, -114, 28],
    [36, -86, 88, -97, 37],
    [32, -72, 79, -82, 27],
    [30.6, -59, 62, -63, 36],
    [33, -49, 76, -54, 43],
    [34.5, -39, 82, -42, 32],
    [32, -28, 64, -32, 26],
    [30, -17, 66, -23, 35],
    [32, -10, 81, -15, 33],
    [44, 1, 80, 1, 24],
    [54, 14, 92, 8, 25],
    [60, 32, 81, 27, 16],
    [66, 45, 74, 43, 0],
  ],
  // Western escarpment, eroded into a chain of alternating bays and spurs.
  [
    [-108, -114, -87, -111, 0],
    [-131, -95, -71, -89, 29],
    [-116, -81, -77, -72, 38],
    [-101, -67, -84, -61, 24],
    [-112, -54, -76, -48, 30],
    [-128, -43, -78, -33, 39],
    [-120, -27, -85, -21, 46],
    [-126, -9, -82, -9, 32],
    [-119, 5, -77, 3, 27],
    [-99, 21, -82, 15, 18],
    [-104, 37, -76, 29, 27],
    [-94, 53, -81, 45, 11],
    [-85, 62, -83, 58, 0],
  ],
  // Northern amphitheatre. The projecting shelf below it is the seventh gate.
  [
    [-119, -93, -120, -111, 0],
    [-98, -79, -107, -126, 23],
    [-80, -83, -88, -135, 38],
    [-64, -98, -69, -123, 32],
    [-51, -96, -56, -117, 26],
    [-34, -104, -46, -137, 37],
    [-18, -100, -26, -145, 44],
    [-5, -94, -7, -128, 35],
    [9, -100, 2, -120, 25],
    [21, -97, 19, -129, 30],
    [32, -88, 36, -138, 40],
    [54, -83, 70, -120, 27],
    [82, -91, 94, -108, 0],
  ],
];

// Centre, foot elevation, radii, relief. Irregular caps give the two elevated
// gates a level sill, and the chockstone bridges the exit without a lintel.
const shelves = [[-4, -95, 0, 10, 10, 8], [-63, -63, 0, 12, 5, 4.5]];
const spires = [[-58, 4, 11, 2.2], [-56, -20, 13, 2.4], [-73, 12, 9, 1.8], [-42, -30, 12, 2], [-74, -30, 10, 2]];
const boulders = [[35, 15, 3], [5, 23, 4], [26, 35, 5], [-22, 32, 3], [-5, 55, 2.5], [-70, 50, 3.5], [45, 48, 3], [60, 20, 4]];

/** Coarse wind obstacles only. No triangle data is needed in the wind worker. */
export function canyonWindShapes(): SceneryItem[] {
  const shapes: SceneryItem[] = [];
  for (const ridge of ridges) {
    for (let i = 1; i < ridge.length; i++) {
      const a = ridge[i - 1], b = ridge[i];
      const dx = (a[2] + b[2] - a[0] - b[0]) / 2, dz = (a[3] + b[3] - a[1] - b[1]) / 2;
      const length = Math.hypot(b[0] + b[2] - a[0] - a[2], b[1] + b[3] - a[1] - a[3]) / 2;
      shapes.push({
        kind: 'box',
        mat: 'rock',
        x: (a[0] + b[0] + dx) / 2,
        z: (a[1] + b[1] + dz) / 2,
        y0: 0,
        w: Math.hypot(dx, dz) * .93,
        d: length + 1,
        h: (a[4] + b[4]) * .45,
        yaw: -Math.atan2(dz, dx),
      });
    }
  }
  for (const [x, z, h, r] of [...spires, [-70, -42, 14, 5], [-44, -42, 14, 5]]) {
    shapes.push({ kind: 'cyl', mat: 'rock', x, z, y0: 0, y1: h, r });
  }
  for (const [x, z, r] of boulders) shapes.push({ kind: 'cyl', mat: 'rock', x, z, y0: 0, y1: 1.35 * r, r });
  for (const [x, z, y0, rx, rz, h] of [...shelves, [-57, -42, 10, 10, 3, 4], [25, -14, 4.5, 7, 2.4, 3]]) {
    shapes.push({ kind: 'box', mat: 'rock', x, z, y0, w: 2 * rx, d: 2 * rz, h, yaw: 0 });
  }
  return shapes;
}

/** A single indexed surface for rendering and sphere contacts. Ridges are grids
 * over two independently sampled banks, smaller formations use closed rings. */
export function canyonGeometry(): THREE.BufferGeometry {
  const pos: number[] = [], uv: number[] = [], colors: number[] = [], indices: number[] = [];
  const rnd = seededRng(829), noise = noiseField(51);
  const vertex = (x: number, y: number, z: number, light: number) => {
    const strata = y + 1.6 * Math.sin(x * .08 + z * .065) + .36 * Math.cos(z * .34) + .3 * Math.sin(.37 * x + .26 * z);
    const tint = light * (.79 + .35 * noise((x + z) * .35, y * .24));
    pos.push(x, y, z);
    colors.push(tint, tint, tint);
    uv.push((x + .8 * z) / 13, strata / 27);
  };

  // Connect consecutive strips, choosing winding to face out of the rock.
  const stitch = (base: number, width: number, closed: boolean, flip: boolean) => {
    for (let i = 0; i < (closed ? width : width - 1); i++) {
      const a = base + i, b = base + (i + 1) % width;
      if (flip) indices.push(a, b, a + width, b, b + width, a + width);
      else indices.push(a, a + width, b, b, a + width, b + width);
    }
  };
  // The shoulders of the softer layers recede, leaving harder beds projecting.
  const slope = [
    [0, 1],
    [.07, .96],
    [.15, .92],
    [.23, .93],
    [.32, .88],
    [.4, .89],
    [.53, .85],
    [.62, .8],
    [.69, .83],
    [.77, .8],
    [.85, .77],
    [.91, .73],
    [.96, .61],
    [.99, .39],
    [1, .19],
  ];
  const cross = [...slope.map(([y, u]) => [y, -u]), [1, 0], ...slope.slice().reverse()];
  for (const ridge of ridges) {
    const bank = (i: 0 | 2) => new THREE.CatmullRomCurve3(ridge.map((s) => new THREE.Vector3(s[i], s[4], s[i + 1])));
    const left = bank(0), right = bank(2);
    const count = (ridge.length - 1) * 6;
    const a = ridge[0], b = ridge[1];
    const flip = (b[3] - a[3]) * (a[2] - a[0]) - (b[2] - a[2]) * (a[3] - a[1]) < 0;
    for (let j = 0; j <= count; j++) {
      const t = j / count, l = left.getPoint(t), r = right.getPoint(t);
      const start = pos.length / 3;
      for (const [v, u] of cross) {
        const x = THREE.MathUtils.lerp(l.x, r.x, (u + 1) / 2);
        const z = THREE.MathUtils.lerp(l.z, r.z, (u + 1) / 2);
        const h = THREE.MathUtils.lerp(l.y, r.y, (u + 1) / 2);
        const flank = noise(x / 6, z / 6);
        const band = noise(.15 * (x + z), .22 * h * v);
        const width = .88 + .12 * flank + .055 * band;
        const relief = 1 + .135 * (noise(x / 14, z / 14) - .5) + .11 * (flank - .5) + .052 * (band - .5);
        const y = -.25 + v * h * relief;
        vertex(
          x + u * (r.x - l.x) * (width - 1) * .5 + .7 * Math.sin(.61 * y + z * .29),
          y,
          z + u * (r.z - l.z) * (width - 1) * .5 + .84 * Math.sin(.38 * y + x * .41),
          (.85 + .31 * v + .14 * (band - .5)) * (v === 0 ? .57 : 1),
        );
      }
      if (j) stitch(start - cross.length, cross.length, false, flip);
    }
  }

  // A continuous sandstone arch, curving in plan as well as elevation. Sweep
  // elliptical cross sections along the span and flare the roots into the wash.
  const sections = 34, sides = 16;
  for (let i = 0; i <= sections; i++) {
    const t = i / sections, a = Math.PI * t;
    const start = pos.length / 3;
    const x = -57 - 13.4 * Math.cos(a), y = 14.1 * Math.sin(a) - 1.2;
    const z = -42 + 1.35 * Math.sin(2 * a + .45);
    for (let j = 0; j < sides; j++) {
      const q = 2 * Math.PI * j / sides;
      const r = (2.34 + 2.9 * Math.cos(a) ** 2) * (.86 + .32 * noise(x * .4 + Math.sin(q), y * .44 + Math.cos(q)));
      vertex(x - r * Math.cos(a) * Math.cos(q), y + r * Math.sin(a) * Math.cos(q), z + (r + .9) * Math.sin(q), .91 + .16 * Math.cos(q));
    }
    if (i) stitch(start - sides, sides, true, true);
  }

  // Profiles are (normalised height, radius). Closed at the poles, with the
  // flat-topped shelf kept distinct from the undercut hoodoos and tumbled rocks.
  const lump = (x: number, z: number, y0: number, rx: number, rz: number, h: number, profile: number[][]) => {
    const phase = rnd() * 6.28;
    const n = 14;
    for (let j = 0; j < profile.length; j++) {
      const start = pos.length / 3;
      const [v, w] = profile[j];
      for (let i = 0; i < n; i++) {
        const a = 2 * Math.PI * i / n;
        const r = w * (1 + .09 * Math.sin(3 * a + phase) + .065 * Math.sin(5 * a - 3 * v) + .04 * (rnd() - .5));
        vertex(
          x + rx * r * Math.cos(a) + .19 * rx * Math.sin(3 * v + phase),
          y0 + v * h,
          z + rz * r * Math.sin(a) + .12 * rz * Math.cos(4 * v + phase),
          .72 + .42 * v,
        );
      }
      if (j) stitch(start - n, n, true, false);
    }
  };
  // Weathered fins and outlying mesas run into the sand. All feet extend
  // below y=0 so they also intersect sloping terrain on the far side of a crest.
  const mesa = [[0, 1.3], [.23, 1], [.49, .84], [.67, .86], [.85, .69], [.95, .65], [1, .49], [1, 0]];
  for (
    const [x, z, rx, rz, h] of [
      [-118, 35, 19, 35, 17],
      [-125, -12, 26, 32, 31],
      [-135, -65, 18, 43, 27],
      [-80, -134, 30, 20, 35],
      [-17, -140, 25, 20, 31],
      [58, -105, 38, 23, 28],
      [81, -62, 29, 19, 28],
      [95, -23, 27, 26, 23],
      [79, 37, 12, 31, 14],
      [-94, 84, 21, 29, 24],
      [-52, 116, 22, 14, 16],
      [32, 102, 18, 14, 22],
      [61, 98, 26, 13, 14],
      [-74, -39, 5, 9, 16],
      [-35, -49, 6, 7, 19],
      [-81, -19, 6, 9, 24],
      [-29, -9, 7, 6, 14],
      [48, 6, 10, 10, 14],
      [-10, 3, 9, 7, 13],
      [52, -76, 12, 13, 28],
    ]
  ) lump(x, z, -1, rx, rz, h, mesa);
  for (let i = 0; i < 31; i++) {
    const a = i * 2.4, r = 164 + 98 * rnd();
    lump(Math.cos(a) * r, Math.sin(a) * r, -2, 13 + 24 * rnd(), 10 + 18 * rnd(), 12 + 42 * rnd(), mesa);
  }
  const round = [[0, 0], [.12, .62], [.38, 1], [.63, .96], [.9, .6], [1, 0]];
  lump(25, -14, 4.48, 10, 3.1, 5.3, round);
  for (const [x, z, r] of boulders) lump(x, z, -r * .34, r * 1.35, r, 1.65 * r, round);
  for (const [x, z, y, rx, rz, h] of shelves) {
    lump(x, z, y, rx, rz, h, [[0, 1.2], [.31, 1], [.71, .89], [.92, .94], [1, .71], [1, 0]]);
  }
  for (const [x, z, h, r] of spires) {
    const neck = .62 + .29 * rnd(), cap = 1 + .37 * rnd();
    lump(x, z, -.08, r, r * .88, h, [
      [0, 1.63],
      [.14, 1.22],
      [.28, 1],
      [.4, 1.09],
      [.58, .81],
      [.72, .93],
      [.82, neck],
      [.85, cap * .86],
      [.92, cap],
      [.98, cap * .81],
      [1, 0],
    ]);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}
