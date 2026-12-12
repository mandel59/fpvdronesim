import * as THREE from 'three';
import type { WindModel } from './wind';

const MOUTH = .34, LENGTH = 1.5, FULL_SPEED = 7.7;
const SIDES = 16, BANDS = 5, STEPS = 4, SEGMENTS = BANDS * STEPS;
const circle = Array.from({ length: SIDES }, (_, j) => {
  const a = 2 * Math.PI * j / SIDES;
  // Displace both faces together so folds never invert a flattened cross-section.
  return { c: Math.cos(a), s: Math.sin(a), fold: Math.sin(3 * a) };
});

/** The swivel, lip and five sewn panels share one draw. Each panel has its own
 * edge vertices so the stripe colours stay sharp on both sides of the fabric. */
function makeSleeve() {
  const pos: number[] = [], colors: number[] = [], index: number[] = [];
  const color = new THREE.Color();
  function vertex(x: number, y: number, z: number) {
    pos.push(x, y, z);
    colors.push(color.r, color.g, color.b);
  }
  function ring(x: number, r: number, tint: number, join: boolean) {
    color.setHex(tint);
    const base = pos.length / 3;
    for (const { c, s } of circle) vertex(x, r * c, r * s);
    if (!join) return;
    for (let j = 0; j < SIDES; j++) {
      const a = base + j, b = base + (j + 1) % SIDES;
      index.push(a - SIDES, b - SIDES, a, a, b - SIDES, b);
    }
  }
  // Four narrow stays connect the bearing to a rolled, open intake hoop.
  color.setHex(0x344252);
  for (let j = 2; j < SIDES; j += 4) {
    const { c, s } = circle[j];
    const k = pos.length / 3;
    for (const [x, r] of [[.04, .035], [MOUTH - .02, .22]]) {
      for (const w of [-.009, .009]) vertex(x, r * c - w * s, r * s + w * c);
    }
    index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
  }
  ring(MOUTH, .207, 0x722119, false);
  ring(MOUTH - .031, .207, 0x952516, true);
  ring(MOUTH - .037, .225, 0xf54c20, true);
  ring(MOUTH - .022, .232, 0xff6028, true);
  ring(MOUTH, .22, 0xb62c18, true);

  const cloth = pos.length / 3;
  for (let band = 0; band < BANDS; band++) {
    for (let i = 0; i <= STEPS; i++) {
      ring(0, 0, band % 2 ? 0xfff9eb : 0xf33e16, i > 0);
    }
  }
  const geometry = new THREE.BufferGeometry();
  const position = new THREE.Float32BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', position);
  geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(pos.length), 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(index);
  // Allow the tail to swing through any heading without recomputing bounds every frame.
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), MOUTH + LENGTH + .25);
  return { geometry, position, cloth };
}

/** A vane with a flexible sleeve. Read the local flow without advancing the quad's gust state. */
export class Windsock {
  private readonly sleeve = makeSleeve();
  readonly mesh = new THREE.Mesh(this.sleeve.geometry, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
  private readonly flow = new THREE.Vector3();
  private initialized = false;
  private speed = 0;
  private tailSpeed = 0;
  private turn = 0;
  private updraft = 0;
  private time = 0;
  private readonly phase: number;

  constructor(index: number) {
    this.phase = index * 1.7;
    this.mesh.receiveShadow = true;
  }

  update(wind: Pick<WindModel, 'meanAt'>, dt: number) {
    if (this.initialized && dt === 0) return;
    const v = this.flow;
    const sigma = wind.meanAt(this.mesh.position, v);
    const mean = Math.hypot(v.x, v.z);
    if (this.initialized && mean === 0 && this.tailSpeed === 0) return;
    this.time += dt;
    const p = this.phase, t = this.time;
    const gust = Math.min(.45, sigma / Math.max(.5, mean));
    const speed = mean * (1 + gust * (.6 * Math.sin(1.8 * t + p) + .4 * Math.sin(3.1 * t - p)));
    const yaw = -Math.atan2(v.z, v.x) + gust * .62 * Math.sin(2.1 * t + p);
    const up = THREE.MathUtils.clamp(Math.atan2(v.y, Math.max(1, mean)), -.3, .3);
    if (!this.initialized) {
      this.speed = this.tailSpeed = speed;
      this.mesh.rotation.y = yaw;
      this.updraft = up;
      this.initialized = true;
    }
    // Take the short arc through the +/- pi boundary. The tail trails the bearing.
    const delta = yaw - this.mesh.rotation.y;
    const step = Math.atan2(Math.sin(delta), Math.cos(delta)) * (1 - Math.exp(-Math.min(6, speed * 1.4) * dt));
    this.mesh.rotation.y += step;
    this.turn = THREE.MathUtils.clamp(this.turn * Math.exp(-6 * dt) + step, -.65, .65);
    this.speed = THREE.MathUtils.damp(this.speed, speed, 8, dt);
    this.tailSpeed = THREE.MathUtils.damp(this.tailSpeed, this.speed, 5, dt);
    this.updraft = THREE.MathUtils.damp(this.updraft, up, 5, dt);
    if (!mean && this.tailSpeed < .002) this.speed = this.tailSpeed = this.turn = this.updraft = 0;
    this.deform(gust);
  }

  private deform(gust: number) {
    const { position, cloth, geometry } = this.sleeve;
    let x = MOUTH, y = 0, z = 0, k = cloth;
    for (let i = 0; i <= SEGMENTS; i++) {
      const u = i / SEGMENTS;
      const fill = Math.min(1, THREE.MathUtils.lerp(this.speed, this.tailSpeed, u) / FULL_SPEED);
      const bend = THREE.MathUtils.smoothstep(u, 0, .4);
      const slack = (1 - fill) * bend;
      const wave = this.time * 12 - u * 9 + this.phase;
      const flutter = u * u * fill * (.05 + .52 * gust);
      const drop = slack * 1.56 - this.updraft * fill * bend + flutter * Math.sin(wave);
      const sway = this.turn * u * fill + flutter * Math.sin(wave * .73);
      const cp = Math.cos(drop), sp = Math.sin(drop), ca = Math.cos(sway), sa = Math.sin(sway);
      // Walk a fixed length per segment, then sweep an oval across the local tangent.
      if (i > 0) {
        x += LENGTH / SEGMENTS * cp * ca;
        y -= LENGTH / SEGMENTS * sp;
        z += LENGTH / SEGMENTS * cp * sa;
      }
      // A slight bulge between seams and shallow lengthwise folds in slack cloth.
      const r = (.22 - .12 * u) * (1 + .035 * Math.abs(Math.sin(i * Math.PI / STEPS)));
      const crease = slack * (.14 + .07 * Math.sin(14 * u + this.phase));
      const width = 1 + .32 * slack + flutter * .5 * Math.cos(wave);
      for (const { c, s, fold } of circle) {
        const h = r * (c * (1 - .8 * slack) + fold * crease);
        const w = r * s * width;
        position.setXYZ(k++, x + h * sp * ca - w * sa, y + h * cp, z + h * sp * sa + w * ca);
      }
      if (i > 0 && i < SEGMENTS && i % STEPS === 0) {
        for (let j = 0; j < SIDES; j++, k++) position.copyAt(k, position, k - SIDES);
      }
    }
    position.needsUpdate = true;
    geometry.computeVertexNormals();
  }
}
