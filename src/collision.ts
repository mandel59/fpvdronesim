import { Vector3 } from 'three';

/** Box rotated about the vertical axis by `yaw`. */
export interface BoxCollider {
  type: 'box';
  center: Vector3;
  half: Vector3;
  cos: number;
  sin: number;
  bound: number;
}

/** Vertical cylinder. */
export interface CylCollider {
  type: 'cyl';
  center: Vector3;
  y0: number;
  y1: number;
  r: number;
  bound: number;
}

export interface SphereCollider {
  type: 'sphere';
  center: Vector3;
  r: number;
  bound: number;
}

export type Collider = BoxCollider | CylCollider | SphereCollider;

export function boxCollider(center: Vector3, half: Vector3, yaw = 0): BoxCollider {
  return { type: 'box', center: center.clone(), half: half.clone(), cos: Math.cos(yaw), sin: Math.sin(yaw), bound: half.length() };
}

export function cylCollider(x: number, z: number, y0: number, y1: number, r: number): CylCollider {
  const center = new Vector3(x, (y0 + y1) / 2, z);
  return { type: 'cyl', center, y0, y1, r, bound: Math.hypot(r, (y1 - y0) / 2) };
}

export function sphereCollider(center: Vector3, r: number): SphereCollider {
  return { type: 'sphere', center: center.clone(), r, bound: r };
}

/**
 * Static collision world: a ground plane at y=0 plus primitive colliders.
 * `query` returns the penetration depth of a sphere and the contact normal.
 */
export class CollisionWorld {
  colliders: Collider[] = [];
  private active: Collider[] = [];

  add(c: Collider): void {
    this.colliders.push(c);
  }

  /** Selects colliders near `p` for subsequent queries (call once per frame). */
  broadphase(p: Vector3, radius: number): void {
    this.active.length = 0;
    for (const c of this.colliders) {
      const d = c.center.distanceTo(p);
      if (d < c.bound + radius) this.active.push(c);
    }
  }

  /** Returns penetration depth (> 0 when touching) and writes the outward normal into outN. */
  query(p: Vector3, r: number, outN: Vector3): number {
    let best = 0;
    const dg = r - p.y;
    if (dg > best) {
      best = dg;
      outN.set(0, 1, 0);
    }
    for (const c of this.active) {
      if (c.type === 'sphere') {
        const dx = p.x - c.center.x, dy = p.y - c.center.y, dz = p.z - c.center.z;
        const d = Math.hypot(dx, dy, dz);
        const depth = c.r + r - d;
        if (depth > best && d > 1e-9) {
          best = depth;
          outN.set(dx / d, dy / d, dz / d);
        }
      } else if (c.type === 'cyl') {
        const dx = p.x - c.center.x, dz = p.z - c.center.z;
        const rho = Math.hypot(dx, dz);
        const ux = rho > 1e-9 ? dx / rho : 1, uz = rho > 1e-9 ? dz / rho : 0;
        const inRadial = rho <= c.r;
        const inAxial = p.y >= c.y0 && p.y <= c.y1;
        let depth: number, nx: number, ny: number, nz: number;
        if (inRadial && inAxial) {
          const eSide = c.r - rho, eTop = c.y1 - p.y, eBot = p.y - c.y0;
          if (eSide <= eTop && eSide <= eBot) { depth = eSide + r; nx = ux; ny = 0; nz = uz; }
          else if (eTop <= eBot) { depth = eTop + r; nx = 0; ny = 1; nz = 0; }
          else { depth = eBot + r; nx = 0; ny = -1; nz = 0; }
        } else {
          const cr = Math.min(rho, c.r);
          const cy = Math.min(Math.max(p.y, c.y0), c.y1);
          const qx = p.x - (c.center.x + ux * cr), qy = p.y - cy, qz = p.z - (c.center.z + uz * cr);
          const d = Math.hypot(qx, qy, qz);
          if (d >= r || d < 1e-9) continue;
          depth = r - d; nx = qx / d; ny = qy / d; nz = qz / d;
        }
        if (depth > best) { best = depth; outN.set(nx, ny, nz); }
      } else {
        const dx = p.x - c.center.x, dy = p.y - c.center.y, dz = p.z - c.center.z;
        const lx = dx * c.cos - dz * c.sin;
        const ly = dy;
        const lz = dx * c.sin + dz * c.cos;
        const hx = c.half.x, hy = c.half.y, hz = c.half.z;
        const cx = Math.min(Math.max(lx, -hx), hx);
        const cy = Math.min(Math.max(ly, -hy), hy);
        const cz = Math.min(Math.max(lz, -hz), hz);
        let depth: number, nx = 0, ny = 0, nz = 0;
        if (cx === lx && cy === ly && cz === lz) {
          const ex = hx - Math.abs(lx), ey = hy - Math.abs(ly), ez = hz - Math.abs(lz);
          if (ex <= ey && ex <= ez) { depth = ex + r; nx = lx >= 0 ? 1 : -1; }
          else if (ey <= ez) { depth = ey + r; ny = ly >= 0 ? 1 : -1; }
          else { depth = ez + r; nz = lz >= 0 ? 1 : -1; }
        } else {
          const qx = lx - cx, qy = ly - cy, qz = lz - cz;
          const d = Math.hypot(qx, qy, qz);
          if (d >= r) continue;
          depth = r - d; nx = qx / d; ny = qy / d; nz = qz / d;
        }
        if (depth > best) {
          best = depth;
          // local -> world (rotation about Y by yaw)
          outN.set(c.cos * nx + c.sin * nz, ny, -c.sin * nx + c.cos * nz);
        }
      }
    }
    return best;
  }
}
