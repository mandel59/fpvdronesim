import { avenues, blocks, branch, carPark, driveway, plaza, streets, type Street } from './cityPlan';
import { Batch } from './geometry';

const paint = '#b9bbc3';
const asphalt = '#303449';
type Lamp = { x: number; z: number; dx: number; dz: number; tint: number };
export const lamps: Lamp[] = [];

// Space fixtures between the crossing ramps. The arm always points into the road.
for (const b of blocks) {
  for (const side of [-1, 1]) {
    const x = side === 1 ? b.west + .68 : b.east - .68;
    const n = Math.ceil((b.south - b.north) / 22);
    for (let i = 0; i < n; i++) {
      const z = b.north + (b.south - b.north) * (i + .5) / n;
      if (Math.abs(z + 8) < 5) continue;
      lamps.push({ x, z, dx: -side * 2.1, dz: 0, tint: i % 2 ? 0xffcc94 : 0xbde2ff });
    }
    if (b === plaza) continue;
    const z = side === 1 ? b.north + .68 : b.south - .68;
    for (const f of [.27, .73]) {
      lamps.push({ x: b.west + (b.east - b.west) * f, z, dx: 0, dz: -side * 2.1, tint: 0xffcc94 });
    }
  }
}

/** Local coordinates run from one intersection to the next. Paint is interrupted
 * at the junctions, including the two T junctions on the shopping street. */
function paintLink(ctx: CanvasRenderingContext2D, road: Street, from: Street, to: Street, across: boolean) {
  const h = road.half, start = from.at + from.half, length = to.at - to.half - start;
  ctx.save();
  ctx.translate(across ? start : road.at, across ? road.at : start);
  if (across) ctx.rotate(-Math.PI / 2);
  const big = h > 6;
  const crossing = length > 14 ? 3.3 : 1.8;
  ctx.fillStyle = paint;
  for (const side of [-1, 1]) {
    ctx.fillRect(side * (h - .62) - .12, 1.3, .24, length - 2.6);
    const z = side < 0 ? 1.5 : length - 1.5 - crossing;
    for (let x = -h + 1; x < h - 1; x += .94) ctx.fillRect(x, z, .49, crossing);
    // Stop lines and arrows in the approaching lanes (left-hand traffic).
    const stop = side < 0 ? z + crossing + 1 : z - 1.35;
    ctx.fillRect(side < 0 ? -h+.6 : .1, stop, h-.7, .34);
    if (length > 27 && big) {
      const x = side * (h - 2.5), y = stop - side * 2;
      ctx.beginPath();
      ctx.moveTo(x-.63, y-side*1.6);
      ctx.lineTo(x, y);
      ctx.lineTo(x+.63, y-side*1.6);
      ctx.lineTo(x+.16, y-side*1.35);
      ctx.lineTo(x+.16, y-side*3.6);
      ctx.lineTo(x-.16, y-side*3.6);
      ctx.lineTo(x-.16, y-side*1.35);
      ctx.closePath();
      ctx.fill();
    }
  }
  if (big) {
    for (let z = 6; z < length - 7; z += 5) {
      for (const side of [-1, 1]) ctx.fillRect(side * h * .46 - .11, z, .22, 2.6);
    }
  }
  ctx.fillStyle = big ? '#e6aa46' : paint;
  ctx.fillRect(-.125, crossing + 1.5, .25, length - 2 * crossing - 3);
  ctx.restore();
}

export function paintStreets(ctx: CanvasRenderingContext2D) {
  ctx.fillStyle = '#202437';
  ctx.fillRect(-200, -200, 400, 400);
  ctx.fillStyle = asphalt;
  for (const a of avenues) ctx.fillRect(a.at - a.half, -200, a.half*2, 400);
  for (const s of streets) ctx.fillRect(-200, s.at - s.half, 400, s.half*2);
  ctx.fillRect(branch.at - branch.half, branch.start, branch.half*2, branch.end - branch.start);
  for (const a of avenues) {
    for (let j = 1; j < streets.length; j++) paintLink(ctx, a, streets[j-1], streets[j], false);
  }
  for (const s of streets) {
    const junctions = s.at === branch.start || s.at === branch.end
      ? [...avenues, branch].sort((a,b) => a.at - b.at) : avenues;
    for (let i = 1; i < junctions.length; i++) paintLink(ctx, s, junctions[i-1], junctions[i], true);
  }
  paintLink(ctx, branch, streets.find(s => s.at === branch.start)!, streets.find(s => s.at === branch.end)!, false);
  // Lighten instead of painting over road markings, which must remain legible.
  ctx.globalCompositeOperation = 'screen';
  for (const { x, z, dx, dz, tint } of lamps) {
    ctx.fillStyle = '#' + tint.toString(16) + '08';
    for (let i = 12; i > 0; i--) {
      ctx.beginPath();
      ctx.arc(x + dx, z + dz, i * .83, 0, 2 * Math.PI);
      ctx.fill();
    }
  }
  ctx.globalCompositeOperation = 'source-over';
}

function signal(detail: Batch, light: Batch, x: number, z: number, sx: number, sz: number) {
  // One far-side signal per approach in left-hand traffic. The other pair
  // faces the cross street and has the opposite phase. The backs are opaque.
  const avenue = sx === sz, dx = avenue ? -sx : 0, dz = avenue ? 0 : -sz;
  const red = avenue === (z > 54);
  detail.cylinder(x, 2.68, z, .086, 5.18, 0x879099);
  const yaw = avenue ? 0 : Math.PI/2;
  detail.box(x+dx, 5.12, z+dz, 2, .106, .11, 0x929ca5, yaw);
  const hx = x + 2*dx, hz = z + 2*dz;
  detail.box(hx, 4.8, hz, 1.55, .57, .38, 0x262d37, yaw);
  for (let i = -1; i <= 1; i++) {
    const color = i === (red ? 1 : -1) ? (red ? 0xff4335 : 0x25ebae) : 0x111728;
    const u = hx - (avenue ? .47*i*sz : .21*sx), v = hz + (avenue ? -.21*sz : .47*i*sx);
    light.cylinder(u, 4.8, v, .174, .08, color, avenue ? Math.PI/2 : 0, yaw);
  }
}

function tree(batch: Batch, x: number, z: number, scale: number) {
  batch.box(x, .33, z, 1.05, .34, 1.64, 0x979ca3);
  batch.box(x, .515, z, .93, .03, 1.52, 0x3a3327);
  batch.cylinder(x, 1.83, z, .105, 2.6, 0x674438);
  for (let j = 0; j < 5; j++) {
    const a = j * 2.4 + z, r = scale * (j === 4 ? .1 : .77);
    const xx = x + Math.cos(a)*r, zz = z + Math.sin(a)*r, y = 3.18 + j*.29;
    batch.beam(x, 2.45, z, xx, y, zz, .093, 0x594134);
    batch.clump(xx, y, zz, scale, scale*1.07, scale, j%2 ? 0x528957 : 0x335e4d, true);
  }
}

/** Parked vehicles share the same static contact mesh as street furniture. */
export function parkedCar(detail: Batch, light: Batch, x: number, y: number, z: number, dir: number, paint: number) {
  detail.box(x, y+.58, z, 1.82, .62, 4.46, paint);
  detail.box(x, y+.93, z, 1.76, .08, 4.18, paint);
  detail.box(x, y+1.21, z-dir*.18, 1.61, .55, 2.12, 0x233249);
  detail.box(x, y+1.51, z-dir*.18, 1.65, .075, 2.18, paint);
  for (const s of [-1, 1]) {
    detail.box(x, y+1.205, z-dir*.18+s*1.24, 1.59, .094, .79, 0x30465b, s*.835);
    detail.box(x+s*.812, y+1.235, z-dir*.26, .047, .51, .11, paint);
    detail.box(x+s*.928, y+1.035, z+dir*.9, .22, .113, .18, paint);
    for (const end of [-1, 1]) {
      detail.cylinder(x+s*.83, y+.318, z+end*1.41, .318, .24, 0x171922, 0, Math.PI/2);
      detail.cylinder(x+s*.961, y+.318, z+end*1.41, .177, .031, 0xa0a4ad, 0, Math.PI/2);
      light.box(x+s*.642, y+.714, z+end*2.243, .38, .145, .065, dir === end ? 0xadb8cc : 0xb33029);
    }
    detail.box(x, y+.48, z+s*2.247, .47, .226, .049, 0xcac5ad);
  }
}

export function addStreets(detail: Batch, light: Batch) {
  for (const b of blocks) {
    const { west, east, north, south } = b;
    const entrance = west < carPark.x && east > carPark.x && north < carPark.z && south > carPark.z;
    detail.pavement((west + east)/2, (north + south)/2, east - west, south - north, 0x8589a0, entrance ? driveway : undefined);
    // Tactile paving follows the clear path between shopfronts and kerb fixtures.
    for (const x of [west+1.52, east-1.52]) {
      detail.box(x, .171, (north+south)/2, .31, .022, south-north-4.8, 0xd7aa57);
    }
    if (b === plaza) continue;
    for (const z of [north, south]) {
      for (const x of [west, east]) {
        if (Math.abs(Math.abs(x)-36) !== 8.5 || Math.abs(z) > 80) continue;
        const side = x === west ? 1 : -1;
        const sz = z === north ? 1 : -1;
        signal(detail, light, x + side*.87, z + sz*3.1, side, sz);
      }
    }
  }
  for (const a of avenues.filter(a => Math.abs(a.at) === 36)) {
    for (const side of [-1, 1]) {
      const edge = a.at + side * (a.half + .72);
      for (const z of [-80, -25, 2]) tree(detail, edge, z, .92);
      parkedCar(detail, light, a.at + side * (a.half - 1.39), 0, side < 0 ? -29 : -19, -side,
        side < 0 ? 0xd7dae1 : 0x385674);
    }
  }
  // A pocket park on the narrow island instead of an unbuildable tower.
  const centre = (plaza.west + plaza.east) / 2;
  for (const z of [38, 45]) {
    tree(detail, centre, z, 1.37);
    for (const side of [-1, 1]) {
      const x = centre + side * 1.56;
      detail.box(x, .545, z, .54, .11, 2.45, 0xa77a52);
      detail.box(x-side*.23, .86, z, .09, .46, 2.35, 0x96704a);
      for (const end of [-1, 1]) detail.box(x, .325, z+end*.89, .38, .33, .14, 0x414951);
    }
  }
  for (const { x, z, dx, dz, tint } of lamps) {
    detail.cylinder(x, 3.2, z, .086, 6.08, 0x8291a0);
    detail.cylinder(x, .52, z, .178, .7, 0x374552);
    detail.beam(x, 6.14, z, x+dx, 6.8, z+dz, .109, 0x919db4);
    const yaw = dz ? Math.PI / 2 : 0;
    detail.box(x+dx, 6.77, z+dz, 1.12, .13, .53, 0x455466, yaw);
    light.box(x+dx, 6.655, z+dz, .96, .1, .43, tint, yaw);
  }
}
