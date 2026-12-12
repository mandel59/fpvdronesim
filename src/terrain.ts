import * as THREE from 'three';
import { MOUNTAIN_ROAD, type SceneryId } from './courses';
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

/** River centre and banks on the valley floor, in metres. */
export function streamChannel(z: number) {
  const bend = smoothstep(Math.abs(z), 94, 181);
  const x = -6 + 7 * Math.sin((z - 5) * .055) + 53 * bend * Math.sign(z);
  return { x, width: 9.2 + 1.5 * Math.cos(z * .091) };
}

/** A road cut into the hillside. Project onto short segments to keep the
 * width constant around hairpins. The small landings are level across a gate. */
export function mountainRoad() {
  return new THREE.CatmullRomCurve3(MOUNTAIN_ROAD.map(p => new THREE.Vector3(p.x, p.y, p.z)), false, 'catmullrom');
}

function roadProfile(x: number, z: number, path: THREE.Vector3[]) {
  let best = Infinity, height = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i-1], b = path[i], dx = b.x - a.x, dz = b.z - a.z;
    const t = THREE.MathUtils.clamp(((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz), 0, 1);
    const d2 = (x - a.x - dx * t) ** 2 + (z - a.z - dz * t) ** 2;
    if (d2 >= best) continue;
    best = d2;
    height = lerp(a.y, b.y, t);
  }
  for (const p of MOUNTAIN_ROAD) {
    const d2 = (x - p.x) ** 2 + (z - p.z) ** 2;
    if (d2 < 49) height = lerp(p.y, height, smoothstep(d2, 12, 49));
  }
  return { distance: Math.sqrt(best), height };
}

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

/** Close-spaced foothills, broad ridges in the distance.
 * Collision samples the same indexed triangles as the renderer, including on steep slopes. */
export class Terrain {
  readonly geometry = new THREE.BufferGeometry();
  private readonly axis: number[] = [0];
  private readonly heights: Float32Array;
  private readonly flat: number;

  constructor(biome: SceneryId) {
    const desert = biome === 'canyon', coast = biome === 'factory';
    const stream = biome === 'stream', city = biome === 'city';
    this.flat = stream ? 0 : city ? 360 : desert ? 120 : coast ? 160 : 130;
    const noise = noiseField(desert ? 53 : 73);
    const axis = this.axis;
    // Non-uniform spacing concentrates vertices where parallax matters.
    const step = stream ? 2 : 14;
    for (let x = step; x < 2400; x += stream && x < 100 ? step : Math.max(step, Math.floor(x * 0.09))) {
      axis.push(x);
      axis.unshift(-x);
    }
    const n = axis.length;
    this.heights = new Float32Array(n * n);
    const positions: number[] = [], colors: number[] = [], indices: number[] = [], uv: number[] = [];
    const river: number[] = [];
    const path = stream ? mountainRoad().getPoints(24 * (MOUNTAIN_ROAD.length - 1)) : [];
    const low = new THREE.Color(desert ? 0xe3a16b : coast ? 0xa4a39b : 0x91ae4c);
    const woods = new THREE.Color(desert ? 0xc26840 : 0x34594d);
    const high = new THREE.Color(desert ? 0xffc581 : 0x9b9885);
    const snow = new THREE.Color(0xf3f5ed);
    const color = new THREE.Color();
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const x = axis[i], z = axis[j], d = Math.hypot(x, z), k = j * n + i;
        const foothills = smoothstep(d, this.flat + 22, city ? 620 : 360);
        const mountains = smoothstep(d, 350, 1230);
        const ridge = 1 - Math.abs(2 * noise(x / 380, z / 380) - 1);
        const a = noise(x / 160, z / 160), b = noise(x / 64, z / 64), c = noise(x / 27, z / 27);
        const detail = 0.58 * a + 0.3 * b + 0.12 * c;
        let y = desert
          ? foothills * (9 + 31 * detail + 68 * smoothstep(detail, 0.5, 0.62)) + mountains * (55 + 128 * a)
          : foothills * (5 + 65 * detail ** 2) + mountains * (ridge * 155 + 140 * detail);
        if (coast) y *= .56 * (1 - smoothstep(z, -190, 36));
        if (stream) {
          const channel = streamChannel(z);
          const road = x >= -8 && x <= 84 && Math.abs(z) < 112 ? roadProfile(x, z, path) : undefined;
          river.push(x - channel.x, channel.width, Math.min(24, road?.distance ?? 24));
          const slope = Math.max(channel.x - x - 20, x - channel.x - 14, Math.abs(z) - 242);
          y = smoothstep(slope, 0, 134) * (52 + 85 * detail + 30 * c)
            + mountains * (ridge * 210 + 165 * detail);
          if (road) {
            const shoulder = smoothstep(road.distance, 5, 19);
            const bank = road.height === 0 ? 1 : smoothstep(x - channel.x - channel.width, 1, 8);
            y = lerp(y, road.height, (1 - shoulder) * bank);
          }
        }
        y *= 1 - smoothstep(d, 1550, 2160);
        this.heights[k] = y;
        positions.push(x, y, z);
        uv.push(x / 400 + 0.5, 0.5 - z / 400);
        color.copy(low).lerp(woods, foothills * (0.5 + 0.5 * b))
          .lerp(high, smoothstep(y, desert ? 65 : 100, desert ? 150 : 235))
          .multiplyScalar(0.75 + 0.46 * c);
        if (!desert) color.lerp(snow, smoothstep(y + b * 70, 270, 325));
        if (stream && y < 160) color.setHex(0x315c48).lerp(woods, b).multiplyScalar(.65 + .8 * c);
        if (city) color.setHex(0x232338).multiplyScalar(.6 + b);
        colors.push(color.r, color.g, color.b);
        if (i && j) indices.push(k - n - 1, k - 1, k - n, k, k - n, k - 1);
      }
    }
    this.geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    this.geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    this.geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    if (stream) this.geometry.setAttribute('river', new THREE.Float32BufferAttribute(river, 3));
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
