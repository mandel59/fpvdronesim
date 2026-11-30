import { Matrix4, Quaternion, Vector3 } from 'three';

export type StabMode = 'off' | 'normal' | 'strong';

/**
 * Electronic image stabilization (like RockSteady / HyperSmooth / Gyroflow): the image is cropped
 * and the crop window counter-rotates against fast camera motion. The correction can never exceed
 * the crop margin, so slow, deliberate moves still come through.
 *   tau    smoothing time constant (s)
 *   margin largest correction (rad), limited by the crop
 *   crop   fraction of the field of view given up for the margin
 */
export const STAB_PARAMS: Record<Exclude<StabMode, 'off'>, { tau: number; margin: number; crop: number }> = {
  normal: { tau: 0.06, margin: (6 * Math.PI) / 180, crop: 0.1 },
  strong: { tau: 0.18, margin: (14 * Math.PI) / 180, crop: 0.2 },
};

/** Fraction of the FOV that remains after the stabilizer's crop. */
export function stabFovScale(mode: StabMode): number {
  return mode === 'off' ? 1 : 1 - STAB_PARAMS[mode].crop;
}

const _f = new Vector3();
const _r = new Vector3();
const _u = new Vector3();
const _m = new Matrix4();
const UP = new Vector3(0, 1, 0);

/** Removes the roll of a camera orientation (keeps where it looks, makes the horizon level). */
export function levelHorizon(q: Quaternion, out: Quaternion): Quaternion {
  _f.set(0, 0, -1).applyQuaternion(q);
  _r.crossVectors(_f, UP);
  if (_r.lengthSq() < 1e-6) return out.copy(q); // looking straight up/down: roll is undefined
  _r.normalize();
  _u.crossVectors(_r, _f);
  _m.makeBasis(_r, _u, _f.negate());
  return out.setFromRotationMatrix(_m);
}

export class CameraStabilizer {
  /** stabilized camera orientation (world) */
  readonly q = new Quaternion();
  private goal = new Quaternion();
  private primed = false;

  /** Snap to the next target (after a reset or a mode change). */
  reset(): void {
    this.primed = false;
  }

  /**
   * @param target the camera's rigid orientation on the frame (world)
   */
  update(target: Quaternion, dt: number, mode: StabMode, horizonLock: boolean): Quaternion {
    if (horizonLock) levelHorizon(target, this.goal);
    else this.goal.copy(target);
    if (mode === 'off' || !this.primed) {
      this.q.copy(this.goal);
      this.primed = mode !== 'off';
      return this.q;
    }
    const p = STAB_PARAMS[mode];
    this.q.slerp(this.goal, 1 - Math.exp(-dt / p.tau));
    // the crop margin bounds how far the image can lag the frame
    if (this.q.angleTo(this.goal) > p.margin) {
      const held = this.q.clone();
      this.q.copy(this.goal).rotateTowards(held, p.margin);
    }
    return this.q;
  }
}
