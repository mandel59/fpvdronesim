import { Quaternion, Vector3 } from 'three';

const UP = new Vector3(0, 1, 0);
const _f = new Vector3();
const _r = new Vector3();
const _c = new Vector3();
const _sum = new Vector3();

/**
 * Horizontal heading for a chase camera that stays put through flips.
 *
 * Projecting the nose onto the ground breaks in a flip: when the nose passes vertical the
 * projection reverses and the camera swings round to the other side. Two cues are combined:
 *   - the nose (forward) projected on the ground: stable through rolls, degenerate in pitch flips
 *   - the heading implied by the right wing (up x right): stable through pitch flips, degenerate in rolls
 * Each is weighted by how horizontal it is, and its sign is chosen to agree with the current heading,
 * so being upside down never turns the camera around; ordinary yaw still turns it smoothly.
 */
export class ChaseHeading {
  /** unit horizontal vector the camera sits behind */
  readonly dir = new Vector3(0, 0, -1);

  reset(q: Quaternion): void {
    this.estimate(q, true);
    if (_sum.lengthSq() > 1e-6) this.dir.copy(_sum).normalize();
  }

  /**
   * @param rate how fast the camera swings to a new heading (1/s)
   */
  update(q: Quaternion, dt: number, rate = 4): Vector3 {
    this.estimate(q, false);
    if (_sum.lengthSq() < 1e-6) return this.dir; // no usable cue (e.g. tumbling): hold
    _sum.normalize();
    this.dir.lerp(_sum, 1 - Math.exp(-dt * rate));
    this.dir.y = 0;
    if (this.dir.lengthSq() < 1e-8) this.dir.copy(_sum);
    return this.dir.normalize();
  }

  /** Weighted heading estimate into _sum. With `free`, signs are taken as-is (upright assumption). */
  private estimate(q: Quaternion, free: boolean): void {
    _sum.set(0, 0, 0);
    _f.set(0, 0, -1).applyQuaternion(q);
    _r.set(1, 0, 0).applyQuaternion(q);
    // cue 1: nose on the ground
    _c.set(_f.x, 0, _f.z);
    this.add(_c, free);
    // cue 2: up x right (forward when level), on the ground
    _c.crossVectors(UP, _r);
    _c.y = 0;
    this.add(_c, free);
  }

  private add(c: Vector3, free: boolean): void {
    const w = c.lengthSq(); // horizontal-ness squared: fades a cue out as it goes vertical
    if (w < 1e-8) return;
    c.normalize();
    if (!free && c.dot(this.dir) < 0) c.negate();
    _sum.addScaledVector(c, w);
  }
}
