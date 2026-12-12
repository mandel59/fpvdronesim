import * as THREE from 'three';
import type { SceneryId } from './courses';
import { seededRng } from './rng';

export const QUAY_Z = 70;
export const EARTH_RADIUS = 6_371_000;

/** Sine of the dip below the local horizontal. Evaluating 1 - (R/(R+h))²
 * directly loses the horizon at FPV heights in single precision. */
export function horizonDip(height: number): number {
  const h = Math.max(0, height);
  return Math.sqrt(h * (2 * EARTH_RADIUS + h)) / (EARTH_RADIUS + h);
}

const { smoothstep, lerp } = THREE.MathUtils;

/** Continuous periodic value noise. Also used for the small, mipmapped weather texture. */
export function noiseField(seed: number) {
  const random = seededRng(seed);
  const grid = Float32Array.from({ length: 256 * 256 }, random);
  const at = (x: number, z: number) => grid[(x & 255) + 256 * (z & 255)];
  return (x: number, z: number, period = 256) => {
    const i = Math.floor(x), j = Math.floor(z);
    const u = smoothstep(x - i, 0, 1), v = smoothstep(z - j, 0, 1);
    const x0 = i & (period - 1), x1 = (i + 1) & (period - 1);
    const z0 = j & (period - 1), z1 = (j + 1) & (period - 1);
    return lerp(lerp(at(x0, z0), at(x1, z0), u), lerp(at(x0, z1), at(x1, z1), u), v);
  };
}

/** Close-spaced foothills, broad ridges in the distance. Keep the racing site level.
 * Collision samples the same indexed triangles as the renderer, including on steep slopes. */
export class Terrain {
  readonly geometry = new THREE.BufferGeometry();
  private readonly axis: number[] = [0];
  private readonly heights: Float32Array;
  private readonly flat: number;

  constructor(biome: SceneryId) {
    const desert = biome === 'canyon', coast = biome === 'factory';
    this.flat = desert ? 120 : coast ? 160 : 130;
    const noise = noiseField(desert ? 53 : 73);
    const axis = this.axis;
    // Non-uniform spacing concentrates vertices where parallax matters.
    for (let x = 14; x < 2400; x += Math.max(14, Math.floor(x * 0.09))) {
      axis.push(x);
      axis.unshift(-x);
    }
    const n = axis.length;
    this.heights = new Float32Array(n * n);
    const positions: number[] = [], colors: number[] = [], indices: number[] = [], uv: number[] = [];
    const low = new THREE.Color(desert ? 0xe3a16b : coast ? 0xa4a39b : 0x91ae4c);
    const woods = new THREE.Color(desert ? 0xc26840 : 0x34594d);
    const high = new THREE.Color(desert ? 0xffc581 : 0x9b9885);
    const snow = new THREE.Color(0xf3f5ed);
    const color = new THREE.Color();
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const x = axis[i], z = axis[j], d = Math.hypot(x, z), k = j * n + i;
        const foothills = smoothstep(d, this.flat + 22, 360);
        const mountains = smoothstep(d, 350, 1230);
        const ridge = 1 - Math.abs(2 * noise(x / 380, z / 380) - 1);
        const a = noise(x / 160, z / 160), b = noise(x / 64, z / 64), c = noise(x / 27, z / 27);
        const detail = 0.58 * a + 0.3 * b + 0.12 * c;
        let y = desert
          ? foothills * (9 + 31 * detail + 68 * smoothstep(detail, 0.5, 0.62)) + mountains * (55 + 128 * a)
          : foothills * (5 + 65 * detail ** 2) + mountains * (ridge * 155 + 140 * detail);
        if (coast) y *= .56 * (1 - smoothstep(z, -190, 36));
        y *= 1 - smoothstep(d, 1550, 2160);
        this.heights[k] = y;
        positions.push(x, y, z);
        uv.push(x / 400 + 0.5, 0.5 - z / 400);
        color.copy(low).lerp(woods, foothills * (0.5 + 0.5 * b))
          .lerp(high, smoothstep(y, desert ? 65 : 100, desert ? 150 : 235))
          .multiplyScalar(0.75 + 0.46 * c);
        if (!desert) color.lerp(snow, smoothstep(y + b * 70, 270, 325));
        colors.push(color.r, color.g, color.b);
        if (i && j) indices.push(k - n - 1, k - 1, k - n, k, k - n, k - 1);
      }
    }
    this.geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    this.geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    this.geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    this.geometry.setIndex(indices);
    this.geometry.computeVertexNormals();
  }

  private cell(x: number): number {
    let lo = 0, hi = this.axis.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (x < this.axis[mid]) hi = mid;
      else lo = mid;
    }
    return lo;
  }

  heightAt(x: number, z: number, normal?: THREE.Vector3): number {
    normal?.set(0, 1, 0);
    const d2 = x * x + z * z;
    if (d2 <= this.flat ** 2 || d2 >= 2350 ** 2) return 0;
    const a = this.axis, h = this.heights, n = a.length;
    const i = this.cell(x), j = this.cell(z), k = i + j * n;
    const dx = a[i + 1] - a[i], dz = a[j + 1] - a[j];
    const u = (x - a[i]) / dx, v = (z - a[j]) / dz;
    const far = u + v > 1;
    const origin = far ? h[k + n + 1] : h[k];
    const sx = far ? origin - h[k + n] : h[k + 1] - origin;
    const sz = far ? origin - h[k + 1] : h[k + n] - origin;
    normal?.set(-sx / dx, 1, -sz / dz).normalize();
    return origin + sx * (far ? u - 1 : u) + sz * (far ? v - 1 : v);
  }
}
