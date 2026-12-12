import { seededRng } from './rng';
import type { SceneryBox } from './scenery';

// Road centres and kerb-to-kerb half widths. The space between two roads is
// always a block, including the footway. No building is placed independently.
export type Street = { at: number; half: number };
export type Block = { west: number; east: number; north: number; south: number };
export const avenues: Street[] = [-340, -276, -212, -154, -96, -36, 36, 102, 158, 220, 282, 340]
  .map(at => ({ at, half: Math.abs(at) === 36 ? 8.5 : 5.5 }));
export const streets: Street[] = [-340, -280, -220, -162, -104, -52, 22, 68, 122, 180, 232, 284, 340]
  .map(at => ({ at, half: [-52, 22, 68].includes(at) ? 7.5 : 5.5 }));
export const branch = { at: 60, half: 4.5, start: 22, end: 68 };
export const footway = 3.6;
export const blocks: Block[] = [];
export const skyline: SceneryBox[] = [];
const buildings: SceneryBox[] = [];
let parkingSite!: Block & { block: Block };
const rng = seededRng(483);

function lot(x0: number, x1: number, z0: number, z1: number, h: number, type: 'tower' | 'garage' | 'distant' = 'tower') {
  (type === 'distant' ? skyline : buildings).push({
    kind: 'box', mat: type === 'garage' ? 'garage' : 'tower', x: (x0 + x1) / 2, z: (z0 + z1) / 2, y0: 0,
    w: x1 - x0, d: z1 - z0, h, yaw: 0,
  });
}

function subdivide(block: Block, local: boolean) {
  const west = block.west + footway, east = block.east - footway;
  const north = block.north + footway, south = block.south - footway;
  const midX = (west + east) / 2, midZ = (north + south) / 2;
  if (!local) {
    if (Math.hypot(midX, midZ) > 340) return;
    const gap = 1 + rng() * 3;
    lot(west, midX - gap, north, south - 8*rng(), 16 + 112*rng()**2, 'distant');
    lot(midX + gap, east, north + 9*rng(), south, 19 + 81*rng()**2, 'distant');
    return;
  }
  blocks.push(block);
  if (block.east - block.west < 16) return; // pedestrian plaza by the branch
  if (west < 0 && east > 0 && south < -50) {
    // A two-storey car park with its entrance on the north service street.
    lot(-21, 21, north + 2, south - 1, 7.5, 'garage');
    return;
  }
  const split = midX + (rng() - .5) * 5;
  const rows = south - north > 40 ? [[north, -24], [-21, south]] : [[north, south]];
  for (const [a, b] of rows) {
    // A service alley separates the backs of the two street frontages.
    const streetWall = a === -21;
    const height = () => 4.5 + 3.5 * (4 + Math.floor(rng() * (streetWall ? 17 : 12)));
    // Leave the corner between the west avenue and the north cross street
    // open, keeping the same parcel divisions on the rest of the block.
    const westHeight = height();
    if (west < 0 && east > 0 && b === -24) {
      parkingSite = { block, west, east: split - 1.5, north: a, south: b };
    } else lot(west, split - 1.5, a, b, westHeight);
    lot(split + 1.5, east, a, b, height());
  }
}

for (let i = 1; i < avenues.length; i++) for (let j = 1; j < streets.length; j++) {
  const left = avenues[i-1], right = avenues[i], top = streets[j-1], bottom = streets[j];
  const block = {
    west: left.at + left.half, east: right.at - right.half,
    north: top.at + top.half, south: bottom.at - bottom.half,
  };
  const local = left.at >= -96 && right.at <= 102 && top.at >= -104 && bottom.at <= 122;
  if (block.west < branch.at && block.east > branch.at && top.at === branch.start) {
    subdivide({ ...block, east: branch.at - branch.half }, true);
    subdivide({ ...block, west: branch.at + branch.half }, true);
  } else subdivide(block, local);
}

export const plaza = blocks.find(b => b.east === branch.at - branch.half)!;
export const carPark = buildings.find(b => b.mat === 'garage')!;
export const driveway = { x: carPark.x - 3, width: 5.3, z: carPark.z - carPark.d / 2 };

/** Two ranks face a common manoeuvring aisle. Keep the east end clear
 * for the turn from the lowered kerb on the north street. */
function planParking(site: typeof parkingSite) {
  const entry = { x: site.east - 3, width: 5.3, z: site.north };
  const bayWidth = 2.62, depth = 5.1, start = site.west + .55;
  const count = Math.floor((entry.x - entry.width / 2 - start) / bayWidth);
  const rows = [
    { z: site.north + .3 + depth/2, dir: 1, cars: new Map([[1, 0xd7dae1], [4, 0x385674]]) },
    { z: site.south - .3 - depth/2, dir: -1, cars: new Map([[0, 0x324560], [3, 0xb8babe]]) },
  ];
  return { ...site, entry, bayWidth, depth, start, count, rows };
}
export const surfaceParking = planParking(parkingSite);

/** Along the 2 m chamfers the carriageway extends up to the diagonal kerb. */
export function onFootway(x: number, z: number) {
  return blocks.some(({ west, east, north, south }) => {
    const dx = Math.min(x - west, east - x), dz = Math.min(z - north, south - z);
    return dx >= 0 && dz >= 0 && dx + dz >= 2;
  });
}

/** Two footbridges join the second floors, with no piers in traffic lanes. */
export function cityBuildings(): SceneryBox[] {
  const items = buildings.slice();
  for (const { at, half } of avenues.filter(a => Math.abs(a.at) === 36)) {
    items.push({
      kind: 'box', x: at, y0: 7, z: -8, w: 2 * (half + footway), h: 1, d: 6, yaw: 0, mat: 'deck',
    });
  }
  return items;
}
