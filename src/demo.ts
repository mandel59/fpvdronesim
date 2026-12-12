import { tr } from './i18n';
import type { Vector3 } from 'three';
import { Autopilot } from './autopilot';
import type { InputManager } from './input';
import { speedForTilt, type Quad } from './quad';

/** How much further than the camera tilt the quad leans at cruise: the view looks a little below
 * the horizon, so the ground ahead stays in frame (as pilots fly). */
export const DEMO_EXTRA_TILT = 10;

/**
 * Demo top speed: the level-flight speed whose forward lean is the camera tilt + DEMO_EXTRA_TILT,
 * so the FPV view points where the quad is going (a low-tilt beginner camera means a slow demo).
 */
export function demoCruiseSpeed(quad: Quad, cameraTiltDeg: number): number {
  const v = speedForTilt(quad, ((cameraTiltDeg + DEMO_EXTRA_TILT) * Math.PI) / 180);
  return Math.max(5, Math.min(22, v));
}
import type { Gate, RaceTracker } from './race';

export interface DemoHost {
  quad: Quad;
  race: RaceTracker;
  input: InputManager;
  gates: Gate[];
  resetDrone: () => void;
  flash: (msg: string) => void;
  /** throttle-channel value that makes the FC output this mixer throttle */
  throttleToStick: (out: number) => number;
  /** FPV camera uptilt of the airframe (deg) */
  cameraTilt: () => number;
}

/**
 * Demo mode: the autopilot flies the course with the normal physics.
 * Moving the sticks (or pressing a flight key) hands control to the pilot mid-air.
 */
export class DemoMode {
  active = false;
  /** top speed of the current run (m/s) */
  get cruiseSpeed(): number {
    return this.autopilot.maxSpeed;
  }
  /** throttle the autopilot applied on the last step (for the OSD and smooth take-over) */
  throttle = 0;
  private autopilot = new Autopilot();
  private savedBest = Infinity;
  private startThrottle = 0;
  private crashedAt = -1;

  constructor(private h: DemoHost) {}

  start(): void {
    if (!this.active) this.savedBest = this.h.race.best;
    this.h.resetDrone();
    // cruise at the speed this airframe's camera is set up for
    this.autopilot.maxSpeed = demoCruiseSpeed(this.h.quad, this.h.cameraTilt());
    // fly a curve from the pad into the first gate rather than cutting across to the loop
    this.autopilot.reset(this.h.quad.pos);
    this.h.quad.armed = true;
    this.active = true;
    this.crashedAt = -1;
    this.startThrottle = this.h.input.sticks.throttle;
    this.h.flash('DEMO');
  }

  /**
   * @param takeover keep flying from the current state (pilot took control) instead of resetting
   */
  stop(takeover = false): void {
    if (!this.active) return;
    this.active = false;
    // demo laps never count toward the pilot's best
    this.h.race.best = this.savedBest;
    this.h.race.reset(takeover ? this.h.race.next : 0);
    if (takeover) {
      this.h.input.setKeyboardThrottle(this.h.throttleToStick(this.throttle));
      this.h.flash(tr('handover'));
    } else {
      this.h.resetDrone();
    }
  }

  /** Per physics step: writes the rate setpoint and returns the throttle. */
  control(dt: number, rateOut: Vector3): number {
    this.throttle = this.autopilot.compute(this.h.quad, this.h.gates, this.h.race.next, rateOut, dt);
    return this.throttle;
  }

  /** Per frame: pilot take-over and automatic restart after a crash. */
  update(): void {
    if (!this.active) return;
    const { input, quad } = this.h;
    const s = input.sticks;
    const stickMoved =
      input.source === 'gamepad'
        ? Math.abs(s.yaw) > 0.35 || Math.abs(s.pitch) > 0.35 || Math.abs(s.roll) > 0.35 || Math.abs(s.throttle - this.startThrottle) > 0.2
        : input.anyFlightKey();
    if (stickMoved && !quad.crashed) {
      this.stop(true);
      return;
    }
    // keep the keyboard throttle near the autopilot's so a keyboard take-over is smooth
    if (input.source === 'keyboard') input.setKeyboardThrottle(this.h.throttleToStick(this.throttle));
    if (quad.crashed) {
      if (this.crashedAt < 0) this.crashedAt = performance.now();
      else if (performance.now() - this.crashedAt > 1500) this.start();
    }
  }
}
