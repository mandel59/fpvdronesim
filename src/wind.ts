/**
 * Wind (DOM-free, so it runs in a worker and in tests).
 *
 * Mean flow: a mass-consistent diagnostic wind model, the kind used for urban dispersion (QUIC-URB,
 * WindNinja). On a grid over the course:
 *   1. an initial field from empirical rules: the power-law wind profile over the ground, and around
 *      each bluff body the Röckle zones - a stagnant displacement zone in front, a recirculating
 *      cavity behind it and a far wake that recovers further downstream; still air indoors;
 *   2. the smallest correction that makes it divergence-free with the solid cells as walls
 *      (a pressure-like Poisson solve, conjugate gradients on a MAC grid).
 * Step 2 is what makes the air speed up through the gap between two silos or over a roof and pour
 * through a door, without any rule for those places.
 *
 * Gusts: Dryden-like turbulence (MIL-F-8785C low-altitude scales) as time-correlated noise on top of
 * the mean, its strength taken from the grid (stronger in wakes, none indoors).
 *
 * The grid is solved for a 1 m/s wind at 10 m height from one direction; the flow scales linearly
 * with the speed, so only a change of direction needs a new solve.
 */
import { tr } from './i18n';
import { Vector3 } from 'three';
import type { Course } from './courses';
import type { Rng } from './rng';
import { indoorZones, sceneryItems, windBodies, type Aabb, type SceneryItem } from './scenery';

/** A course's prevailing wind. */
export interface WindSpec {
  /** mean speed at 10 m above the ground (m/s) */
  speed: number;
  /** compass direction it blows FROM, degrees (0 = north = -Z, 90 = east = +X) */
  from: number;
  /** power-law exponent of the wind profile (0.14 open ground ... 0.25 built-up) */
  shear: number;
  /** turbulence intensity in open air (gust sd / mean speed), ~0.1-0.2 near the ground */
  turbulence: number;
}

/** Unit vector (x, z) the wind blows towards. */
export function windToward(fromDeg: number): { x: number; z: number } {
  const a = (fromDeg * Math.PI) / 180;
  return { x: -Math.sin(a), z: Math.cos(a) };
}

/** Mean speed at height y relative to the speed at 10 m (power law, floored near the ground). */
export function profile(y: number, shear: number): number {
  return Math.pow(Math.max(y, 0.5) / 10, shear);
}

const COMPASS = ['north', 'northEast', 'east', 'southEast', 'south', 'southWest', 'west', 'northWest'] as const;
/** Localized compass name of a direction (nearest of 8). */
export function compassName(deg: number): string {
  return tr(COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8]);
}

// ---------------------------------------------------------------- grid

/** Cell-centred wind for a 1 m/s reference wind: velocity and gust sd per unit reference speed. */
export class WindGrid {
  constructor(
    readonly from: number,
    readonly x0: number,
    readonly z0: number,
    readonly h: number,
    readonly nx: number,
    readonly ny: number,
    readonly nz: number,
    readonly u: Float32Array,
    readonly v: Float32Array,
    readonly w: Float32Array,
    readonly sig: Float32Array,
    /** open-air turbulence intensity the gust sd was computed with */
    readonly ti: number,
  ) {}

  get top(): number {
    return this.ny * this.h;
  }

  contains(x: number, y: number, z: number): boolean {
    return x >= this.x0 && x <= this.x0 + this.nx * this.h && z >= this.z0 && z <= this.z0 + this.nz * this.h && y <= this.top;
  }

  /** Trilinear sample of velocity (into out) and gust sd (returned), per unit reference speed. */
  sample(x: number, y: number, z: number, out: Vector3): number {
    const { h, nx, ny, nz } = this;
    const fx = Math.min(Math.max((x - this.x0) / h - 0.5, 0), nx - 1.001);
    const fy = Math.min(Math.max(y / h - 0.5, 0), ny - 1.001);
    const fz = Math.min(Math.max((z - this.z0) / h - 0.5, 0), nz - 1.001);
    const i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz);
    const ax = fx - i, ay = fy - j, az = fz - k;
    let u = 0, v = 0, w = 0, s = 0;
    for (let c = 0; c < 8; c++) {
      const di = c & 1, dj = (c >> 1) & 1, dk = (c >> 2) & 1;
      const wt = (di ? ax : 1 - ax) * (dj ? ay : 1 - ay) * (dk ? az : 1 - az);
      if (wt === 0) continue;
      const id = i + di + nx * (j + dj + ny * (k + dk));
      u += this.u[id] * wt;
      v += this.v[id] * wt;
      w += this.w[id] * wt;
      s += this.sig[id] * wt;
    }
    out.set(u, v, w);
    return s;
  }

  /** Plain arrays for postMessage (transferable buffers). */
  toMessage(): WindGridMessage {
    const { from, x0, z0, h, nx, ny, nz, u, v, w, sig, ti } = this;
    return { from, x0, z0, h, nx, ny, nz, u, v, w, sig, ti };
  }

  static fromMessage(m: WindGridMessage): WindGrid {
    return new WindGrid(m.from, m.x0, m.z0, m.h, m.nx, m.ny, m.nz, m.u, m.v, m.w, m.sig, m.ti);
  }
}

export interface WindGridMessage {
  from: number;
  x0: number;
  z0: number;
  h: number;
  nx: number;
  ny: number;
  nz: number;
  u: Float32Array;
  v: Float32Array;
  w: Float32Array;
  sig: Float32Array;
  ti: number;
}

/** Does an item's solid intersect the axis-aligned cell (strictly, so touching faces don't count)? */
function intersects(it: SceneryItem, cx0: number, cx1: number, cy0: number, cy1: number, cz0: number, cz1: number): boolean {
  const e = 1e-3;
  if (it.kind === 'box') {
    if (it.y0 + it.h <= cy0 + e || it.y0 >= cy1 - e) return false;
    // 2D separating axes: world x, world z, the box's own axes
    const c = Math.cos(it.yaw), s = Math.sin(it.yaw);
    const ax = [c, -s], az = [s, c]; // box local x and z axes in world (x, z)
    const hw = it.w / 2, hd = it.d / 2;
    const rcx = (cx0 + cx1) / 2, rcz = (cz0 + cz1) / 2, rhx = (cx1 - cx0) / 2, rhz = (cz1 - cz0) / 2;
    const dx = it.x - rcx, dz = it.z - rcz;
    // world axes
    if (Math.abs(dx) >= rhx + hw * Math.abs(ax[0]) + hd * Math.abs(az[0]) - e) return false;
    if (Math.abs(dz) >= rhz + hw * Math.abs(ax[1]) + hd * Math.abs(az[1]) - e) return false;
    // box axes
    if (Math.abs(dx * ax[0] + dz * ax[1]) >= hw + rhx * Math.abs(ax[0]) + rhz * Math.abs(ax[1]) - e) return false;
    if (Math.abs(dx * az[0] + dz * az[1]) >= hd + rhx * Math.abs(az[0]) + rhz * Math.abs(az[1]) - e) return false;
    return true;
  }
  if (it.y1 <= cy0 + e || it.y0 >= cy1 - e) return false;
  const qx = Math.min(Math.max(it.x, cx0), cx1), qz = Math.min(Math.max(it.z, cz0), cz1);
  return Math.hypot(it.x - qx, it.z - qz) < it.r - e;
}

/** Ground-plan extent of an item. */
function footprint(it: SceneryItem): { x0: number; x1: number; z0: number; z1: number; top: number } {
  if (it.kind === 'cyl') return { x0: it.x - it.r, x1: it.x + it.r, z0: it.z - it.r, z1: it.z + it.r, top: it.y1 };
  const c = Math.abs(Math.cos(it.yaw)), s = Math.abs(Math.sin(it.yaw));
  const ex = (it.w / 2) * c + (it.d / 2) * s, ez = (it.w / 2) * s + (it.d / 2) * c;
  return { x0: it.x - ex, x1: it.x + ex, z0: it.z - ez, z1: it.z + ez, top: it.y0 + it.h };
}

export interface SolveStats {
  cells: number;
  iterations: number;
  /** max |divergence| * h after the solve, relative to the reference speed */
  residual: number;
  ms: number;
}

/**
 * Solves the mean wind over a course for a 1 m/s reference wind from `from` degrees.
 * h: cell size (m).
 */
export function solveWindGrid(course: Course, from: number, h = 2, stats?: SolveStats): WindGrid {
  const t0 = performance.now();
  const items = sceneryItems(course);
  const indoor = indoorZones(course);
  const bodies = windBodies(course);
  const shear = course.wind.shear, ti = course.wind.turbulence;
  const dir = windToward(from);

  // ---- domain: everything solid plus the gates, with room around it
  let xmin = Infinity, xmax = -Infinity, zmin = Infinity, zmax = -Infinity, top = 0;
  for (const it of items) {
    const f = footprint(it);
    xmin = Math.min(xmin, f.x0); xmax = Math.max(xmax, f.x1); zmin = Math.min(zmin, f.z0); zmax = Math.max(zmax, f.z1);
    top = Math.max(top, f.top);
  }
  for (const g of course.gates) {
    xmin = Math.min(xmin, g.x); xmax = Math.max(xmax, g.x); zmin = Math.min(zmin, g.z); zmax = Math.max(zmax, g.z);
  }
  const margin = 24;
  const x0 = Math.floor((xmin - margin) / h) * h, z0 = Math.floor((zmin - margin) / h) * h;
  const nx = Math.ceil((xmax + margin - x0) / h), nz = Math.ceil((zmax + margin - z0) / h);
  // high enough over the tall things to let the air go over them (tall thin chimneys are clipped)
  const ny = Math.ceil(Math.min(48, Math.max(20, Math.min(top, 30) + 14)) / h);
  const N = nx * ny * nz;
  const id = (i: number, j: number, k: number) => i + nx * (j + ny * k);

  // ---- solid cells
  const solid = new Uint8Array(N);
  // Line-like things (posts, poles, pipes, beams: thin in two directions) are left out: on a 2 m grid
  // they would turn into 2 m wide pillars and walls of still air, while in reality the air streams
  // past them. Walls and floors (thin in one direction only) do block it and stay.
  const lineLike = (it: SceneryItem) => {
    if (it.kind === 'cyl') return it.r < 0.4;
    const dims = [it.w, it.h, it.d].sort((a, b) => a - b);
    return dims[1] < 0.8;
  };
  for (const it of items) {
    if (lineLike(it)) continue;
    const f = footprint(it);
    const y0 = it.y0, y1 = f.top;
    const i0 = Math.max(0, Math.floor((f.x0 - x0) / h)), i1 = Math.min(nx - 1, Math.floor((f.x1 - x0) / h));
    const k0 = Math.max(0, Math.floor((f.z0 - z0) / h)), k1 = Math.min(nz - 1, Math.floor((f.z1 - z0) / h));
    const j0 = Math.max(0, Math.floor(y0 / h)), j1 = Math.min(ny - 1, Math.floor(y1 / h));
    for (let k = k0; k <= k1; k++)
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const c = id(i, j, k);
          if (solid[c]) continue;
          if (intersects(it, x0 + i * h, x0 + (i + 1) * h, j * h, (j + 1) * h, z0 + k * h, z0 + (k + 1) * h)) solid[c] = 1;
        }
  }

  // ---- initial field (cell centres) and gust sd
  const u0 = new Float32Array(N), sig = new Float32Array(N);
  const inside = (b: Aabb, x: number, y: number, z: number) => x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1 && z > b.z0 && z < b.z1;
  // bodies in wind coordinates: s along the wind, n across it
  const B = bodies.map((it) => {
    const pts: [number, number][] =
      it.kind === 'cyl'
        ? [[it.x - it.r, it.z], [it.x + it.r, it.z], [it.x, it.z - it.r], [it.x, it.z + it.r], [it.x + it.r * 0.7, it.z + it.r * 0.7], [it.x - it.r * 0.7, it.z - it.r * 0.7], [it.x + it.r * 0.7, it.z - it.r * 0.7], [it.x - it.r * 0.7, it.z + it.r * 0.7]]
        : (() => {
            const c = Math.cos(it.yaw), s = Math.sin(it.yaw);
            return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [it.x + (a * it.w) / 2 * c + (b * it.d) / 2 * s, it.z - (a * it.w) / 2 * s + (b * it.d) / 2 * c] as [number, number]);
          })();
    let smin = Infinity, smax = -Infinity, nmin = Infinity, nmax = -Infinity;
    for (const [x, z] of pts) {
      const s = x * dir.x + z * dir.z, n = -x * dir.z + z * dir.x;
      smin = Math.min(smin, s); smax = Math.max(smax, s); nmin = Math.min(nmin, n); nmax = Math.max(nmax, n);
    }
    const H = it.kind === 'cyl' ? it.y1 : it.y0 + it.h;
    const W = nmax - nmin, L = smax - smin;
    // Röckle / Fackrell: front eddy length and cavity length behind
    const Lf = (2 * W) / (1 + (0.8 * W) / H);
    const Lr = (1.8 * W) / (Math.pow(Math.max(L / H, 0.3), 0.3) * (1 + (0.24 * W) / H));
    return { smin, smax, nc: (nmin + nmax) / 2, hw: W / 2, H, Lf, Lr };
  });

  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const c = id(i, j, k);
        if (solid[c]) continue;
        const x = x0 + (i + 0.5) * h, y = (j + 0.5) * h, z = z0 + (k + 0.5) * h;
        if (indoor.some((b) => inside(b, x, y, z))) continue; // still air indoors, no gusts
        const U = profile(y, shear);
        let f = 1, s2 = ti * U;
        const s = x * dir.x + z * dir.z, n = -x * dir.z + z * dir.x;
        for (const b of B) {
          if (y >= b.H * 1.2) continue;
          const dn = Math.abs(n - b.nc) / b.hw;
          if (dn >= 1) continue;
          const lat = Math.sqrt(1 - dn * dn), UH = profile(b.H, shear);
          if (s < b.smin) {
            // displacement zone in front: the air slows and rises over the obstacle
            const d = b.smin - s, zr = y / (0.6 * b.H);
            if (zr < 1 && d < b.Lf * Math.sqrt(1 - zr * zr) * lat) f = Math.min(f, 0.4 * (d / b.Lf));
          } else if (s > b.smax && y < b.H) {
            const d = s - b.smax, zr = y / b.H;
            const Lc = b.Lr * Math.sqrt(1 - zr * zr) * lat;
            if (d < Lc) {
              // recirculating cavity: weak reversed flow, very gusty
              f = Math.min(f, -0.35 * (UH / U) * (1 - (d / Lc) ** 2));
              s2 = Math.max(s2, 0.35 * UH);
            } else if (d < 3 * b.Lr) {
              // far wake recovering towards the free stream
              f = Math.min(f, 1 - Math.pow(Lc / d, 1.5));
              s2 = Math.max(s2, 0.3 * UH * Math.sqrt(Lc / d));
            }
          }
        }
        u0[c] = f * U;
        sig[c] = s2;
      }

  // ---- MAC faces from the initial field (solid faces and the ground stay closed)
  const fx = (i: number, j: number, k: number) => i + (nx + 1) * (j + ny * k);
  const fy = (i: number, j: number, k: number) => i + nx * (j + (ny + 1) * k);
  const fz = (i: number, j: number, k: number) => i + nx * (j + ny * k);
  const UX = new Float64Array((nx + 1) * ny * nz), UY = new Float64Array(nx * (ny + 1) * nz), UZ = new Float64Array(nx * ny * (nz + 1));
  const open = (i: number, j: number, k: number) => i < 0 || i >= nx || k < 0 || k >= nz || j >= ny; // outside: open air
  const fluid = (i: number, j: number, k: number) => !open(i, j, k) && j >= 0 && !solid[id(i, j, k)];
  const val = (i: number, j: number, k: number) => (fluid(i, j, k) ? u0[id(i, j, k)] : NaN);
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i <= nx; i++) {
        const a = i > 0 ? val(i - 1, j, k) : NaN, b = i < nx ? val(i, j, k) : NaN;
        if ((i > 0 && !fluid(i - 1, j, k) && !open(i - 1, j, k)) || (i < nx && !fluid(i, j, k) && !open(i, j, k))) continue;
        const m = isNaN(a) ? b : isNaN(b) ? a : (a + b) / 2;
        UX[fx(i, j, k)] = (isNaN(m) ? profile((j + 0.5) * h, shear) : m) * dir.x;
      }
  for (let k = 0; k <= nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const a = k > 0 ? val(i, j, k - 1) : NaN, b = k < nz ? val(i, j, k) : NaN;
        if ((k > 0 && !fluid(i, j, k - 1) && !open(i, j, k - 1)) || (k < nz && !fluid(i, j, k) && !open(i, j, k))) continue;
        const m = isNaN(a) ? b : isNaN(b) ? a : (a + b) / 2;
        UZ[fz(i, j, k)] = (isNaN(m) ? profile((j + 0.5) * h, shear) : m) * dir.z;
      }
  // (vertical faces start at zero: the solve makes the up- and downdrafts)

  // ---- Poisson solve: L p = div, Dirichlet p = 0 in the open air outside, Neumann at walls/ground
  const div = new Float64Array(N);
  const diag = new Float64Array(N);
  const nb = (i: number, j: number, k: number): number => (open(i, j, k) ? -1 : j < 0 || solid[id(i, j, k)] ? -2 : id(i, j, k));
  // neighbour table: index, -1 open (Dirichlet), -2 wall
  const NB = new Int32Array(N * 6);
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const c = id(i, j, k);
        if (solid[c]) continue;
        const ns = [nb(i - 1, j, k), nb(i + 1, j, k), nb(i, j - 1, k), nb(i, j + 1, k), nb(i, j, k - 1), nb(i, j, k + 1)];
        let d = 0;
        for (let q = 0; q < 6; q++) {
          NB[c * 6 + q] = ns[q];
          if (ns[q] !== -2) d++;
        }
        diag[c] = d + 1e-6;
        div[c] = UX[fx(i + 1, j, k)] - UX[fx(i, j, k)] + UY[fy(i, j + 1, k)] - UY[fy(i, j, k)] + UZ[fz(i, j, k + 1)] - UZ[fz(i, j, k)];
      }
  // in units where h = 1 (p absorbs h): A p = -L p (positive definite), A p = -div
  const Ap = (p: Float64Array, out: Float64Array) => {
    for (let c = 0; c < N; c++) {
      if (solid[c]) { out[c] = 0; continue; }
      let s = diag[c] * p[c];
      const o = c * 6;
      for (let q = 0; q < 6; q++) {
        const n = NB[o + q];
        if (n >= 0) s -= p[n];
      }
      out[c] = s;
    }
  };
  const p = new Float64Array(N), r = new Float64Array(N), z = new Float64Array(N), d = new Float64Array(N), q = new Float64Array(N);
  let rz = 0;
  for (let c = 0; c < N; c++) {
    if (solid[c]) continue;
    r[c] = -div[c];
    z[c] = r[c] / diag[c];
    d[c] = z[c];
    rz += r[c] * z[c];
  }
  let it = 0;
  const tol = 5e-4; // m/s per 1 m/s of wind: far below anything the quad can feel
  for (; it < 1500; it++) {
    let rmax = 0;
    for (let c = 0; c < N; c++) rmax = Math.max(rmax, Math.abs(r[c]));
    if (rmax < tol) break;
    Ap(d, q);
    let dq = 0;
    for (let c = 0; c < N; c++) dq += d[c] * q[c];
    const alpha = rz / dq;
    let rzNew = 0;
    for (let c = 0; c < N; c++) {
      if (solid[c]) continue;
      p[c] += alpha * d[c];
      r[c] -= alpha * q[c];
      z[c] = r[c] / diag[c];
      rzNew += r[c] * z[c];
    }
    const beta = rzNew / rz;
    rz = rzNew;
    for (let c = 0; c < N; c++) if (!solid[c]) d[c] = z[c] + beta * d[c];
  }

  // ---- project: subtract the gradient on every face that is not a wall
  const P = (i: number, j: number, k: number) => (open(i, j, k) ? 0 : p[id(i, j, k)]);
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i <= nx; i++) {
        const a = i - 1, b = i;
        const aw = a >= 0 && solid[id(a, j, k)], bw = b < nx && solid[id(b, j, k)];
        if (aw || bw) continue;
        UX[fx(i, j, k)] -= P(b, j, k) - P(a, j, k);
      }
  for (let k = 0; k < nz; k++)
    for (let j = 1; j <= ny; j++) // j = 0 is the ground
      for (let i = 0; i < nx; i++) {
        const aw = solid[id(i, j - 1, k)], bw = j < ny && solid[id(i, j, k)];
        if (aw || bw) continue;
        UY[fy(i, j, k)] -= P(i, j, k) - P(i, j - 1, k);
      }
  for (let k = 0; k <= nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const a = k - 1, b = k;
        const aw = a >= 0 && solid[id(i, j, a)], bw = b < nz && solid[id(i, j, b)];
        if (aw || bw) continue;
        UZ[fz(i, j, k)] -= P(i, j, b) - P(i, j, a);
      }

  // ---- cell-centred result
  const U = new Float32Array(N), V = new Float32Array(N), Wz = new Float32Array(N);
  let res = 0;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const c = id(i, j, k);
        if (solid[c]) { sig[c] = 0; continue; }
        U[c] = (UX[fx(i, j, k)] + UX[fx(i + 1, j, k)]) / 2;
        V[c] = (UY[fy(i, j, k)] + UY[fy(i, j + 1, k)]) / 2;
        Wz[c] = (UZ[fz(i, j, k)] + UZ[fz(i, j, k + 1)]) / 2;
        res = Math.max(res, Math.abs(UX[fx(i + 1, j, k)] - UX[fx(i, j, k)] + UY[fy(i, j + 1, k)] - UY[fy(i, j, k)] + UZ[fz(i, j, k + 1)] - UZ[fz(i, j, k)]));
      }
  if (stats) Object.assign(stats, { cells: N, iterations: it, residual: res, ms: performance.now() - t0 });
  return new WindGrid(from, x0, z0, h, nx, ny, nz, U, V, Wz, sig, ti);
}

// ---------------------------------------------------------------- runtime

function gauss(rand: Rng): number {
  let u = 0;
  while (u === 0) u = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

/**
 * Dryden low-altitude turbulence scales (MIL-F-8785C), for a height h above ground in metres:
 * L_u = L_v = h / (0.177 + 0.000823 h)^1.2, L_w = h, sigma_w / sigma_u = (0.177 + 0.000823 h)^0.4,
 * where h inside the brackets is in FEET (the 0.000823 is per foot). Returns lengths in metres.
 * Valid below 1000 ft; h is clamped to 1..300 m.
 */
export function drydenScales(h: number): { Lu: number; Lw: number; ratio: number } {
  const hm = Math.min(300, Math.max(1, h));
  const a = 0.177 + 0.000823 * (hm / 0.3048);
  return { Lu: hm / Math.pow(a, 1.2), Lw: hm, ratio: Math.pow(a, 0.4) };
}

/** Wind as the quad feels it: mean flow (grid or plain profile) plus Dryden-like gusts. */
export class WindModel {
  /** mean speed at 10 m (m/s) */
  speed = 0;
  /** direction it blows from (deg) */
  from = 0;
  shear = 0.14;
  /** open-air turbulence intensity (gust sd / mean) */
  turbulence = 0.12;
  /** solved grid for the current direction, or null (plain profile until it arrives) */
  grid: WindGrid | null = null;
  /** still air indoors, also before the grid arrives */
  indoor: Aabb[] = [];

  /** mean wind at the last update (m/s, world) */
  readonly mean = new Vector3();
  /** gust part at the last update */
  readonly gust = new Vector3();
  /** mean + gust: the air velocity at the quad */
  readonly total = new Vector3();
  /** gust sd at the last update (m/s): also drives the gust torques */
  sigma = 0;
  /** random source of the gusts (seed it for repeatable runs) */
  random: Rng = Math.random;

  private n = [0, 0, 0];

  get active(): boolean {
    return this.speed > 0;
  }

  /** Starts the gusts afresh (they build on their last values); the wind itself stays as set. */
  reset(): void {
    this.n.fill(0);
    this.mean.set(0, 0, 0);
    this.gust.set(0, 0, 0);
    this.total.set(0, 0, 0);
    this.sigma = 0;
  }

  /** Mean wind at a point (out, m/s); returns the gust sd there (m/s). */
  meanAt(p: Vector3, out: Vector3): number {
    if (this.speed <= 0) {
      out.set(0, 0, 0);
      return 0;
    }
    const g = this.grid;
    if (g && g.from === this.from && g.contains(p.x, p.y, p.z)) {
      const s = g.sample(p.x, p.y, p.z, out);
      out.multiplyScalar(this.speed);
      return s * this.speed * (this.turbulence / Math.max(1e-6, g.ti));
    }
    if (this.indoor.some((b) => p.x > b.x0 && p.x < b.x1 && p.y > b.y0 && p.y < b.y1 && p.z > b.z0 && p.z < b.z1)) {
      out.set(0, 0, 0);
      return 0;
    }
    const d = windToward(this.from), U = profile(p.y, this.shear) * this.speed;
    out.set(d.x * U, 0, d.z * U);
    return this.turbulence * U;
  }

  /**
   * Advances the gusts by dt at position p for a craft moving through the air at airSpeed (m/s)
   * and updates mean / gust / total / sigma.
   */
  update(p: Vector3, airSpeed: number, dt: number): void {
    this.sigma = this.meanAt(p, this.mean);
    if (this.speed <= 0) {
      this.gust.set(0, 0, 0);
      this.total.set(0, 0, 0);
      return;
    }
    // Dryden low-altitude scales; frozen turbulence carried past at the airspeed
    const { Lu, Lw, ratio } = drydenScales(p.y);
    const V = Math.max(1, airSpeed);
    const Ts = [Lu / V, Lu / V, Lw / V];
    for (let i = 0; i < 3; i++) {
      const k = Math.min(1, dt / Ts[i]);
      this.n[i] += -this.n[i] * k + Math.sqrt(2 * k) * gauss(this.random);
    }
    const su = this.sigma, sw = su * ratio;
    // along / across the mean wind (or the prevailing direction where the mean is ~0)
    const m = Math.hypot(this.mean.x, this.mean.z);
    const d = m > 0.2 ? { x: this.mean.x / m, z: this.mean.z / m } : windToward(this.from);
    this.gust.set(d.x * su * this.n[0] - d.z * su * this.n[1], sw * this.n[2], d.z * su * this.n[0] + d.x * su * this.n[1]);
    this.total.copy(this.mean).add(this.gust);
  }
}

/** The wind a course gets with the user's settings applied. */
export function effectiveWind(spec: WindSpec, w: { strength: number; direction: number; gust: number }): WindSpec {
  return {
    speed: spec.speed * Math.max(0, w.strength),
    from: w.direction >= 0 ? w.direction : spec.from,
    shear: spec.shear,
    turbulence: spec.turbulence * Math.max(0, w.gust),
  };
}

/** Sets a model's wind (keeps the grid only if it was solved for the same direction). */
export function configureWind(m: WindModel, spec: WindSpec, indoor: Aabb[]): void {
  m.speed = spec.speed;
  m.from = spec.from;
  m.shear = spec.shear;
  m.turbulence = spec.turbulence;
  m.indoor = indoor;
  if (m.grid && m.grid.from !== spec.from) m.grid = null;
}
