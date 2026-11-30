import { Vector3 } from 'three';
import { G, type Quad } from './quad';

/** Stick band around centre that means "hold" (fraction of half travel). */
export const ALT_DEADBAND = 0.15;
/** Climb / descent rate at full stick (m/s). */
export const MAX_CLIMB = 2.5;
export const MAX_DESCENT = 2;

function gauss(): number {
  return (Math.random() + Math.random() + Math.random() - 1.5) * 2;
}

const _up = new Vector3();

/**
 * Altitude hold (like Betaflight 4.6 ALTHOLD / DJI N mode): attitude as in angle mode, the throttle
 * stick commands vertical speed around centre and holds the altitude inside the dead band.
 *
 * Altitude comes from a simulated barometer: the true height plus a slowly wandering error (pressure
 * drift, prop wash), so the hold bobs a little like the real thing. Vertical speed is taken as known
 * (an FC fuses the accelerometer for it), with a little noise.
 */
export class AltHold {
  /** altitude being held (barometer frame, m) */
  target = 0;
  holding = false;
  /** barometer error (m) */
  private baroErr = 0;
  private integ = 0;

  reset(): void {
    this.holding = false;
    this.integ = 0;
    this.baroErr = 0;
  }

  /** Barometric altitude estimate (m). */
  baroAltitude(quad: Quad): number {
    return quad.pos.y + this.baroErr;
  }

  /**
   * @param climb throttle stick relative to centre, -1 (full down) .. +1 (full up)
   * @returns mixer throttle 0..1
   */
  compute(quad: Quad, climb: number, dt: number): number {
    // slowly wandering barometer error (~±0.15 m, a few seconds correlation)
    this.baroErr += (gauss() * 0.15 - this.baroErr) * Math.min(1, dt / 2.5);
    const alt = this.baroAltitude(quad);
    const vz = quad.vel.y + gauss() * 0.03;

    const db = ALT_DEADBAND;
    const c = Math.abs(climb) <= db ? 0 : (climb - Math.sign(climb) * db) / (1 - db);
    // on the ground with no climb command: stay down (motors at idle)
    if (quad.grounded && c <= 0) {
      this.holding = false;
      this.integ = 0;
      return 0;
    }

    let vCmd: number;
    if (c !== 0) {
      vCmd = c > 0 ? c * MAX_CLIMB : c * MAX_DESCENT;
      this.holding = false;
    } else {
      if (!this.holding) {
        // stick back to centre: hold where the climb would stop
        this.target = alt + vz * 0.3;
        this.holding = true;
      }
      vCmd = Math.max(-1.5, Math.min(1.5, 1.5 * (this.target - alt)));
    }

    const err = vCmd - vz;
    this.integ = Math.max(-4, Math.min(4, this.integ + err * 1.2 * dt));
    const aCmd = Math.max(-0.7 * G, Math.min(1.5 * G, 4 * err + this.integ));
    // tilt compensation: more collective when banked (angle mode limits the tilt anyway)
    const cosTilt = Math.max(0.5, _up.set(0, 1, 0).applyQuaternion(quad.q).y);
    return quad.throttleForThrust((quad.mass * (G + aCmd)) / cosTilt);
  }
}
