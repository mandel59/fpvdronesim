import type { Vector3 } from 'three';
import { Autopilot } from './autopilot';
import type { InputManager } from './input';
import type { Quad } from './quad';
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
}

/**
 * Demo mode: the autopilot flies the course with the normal physics.
 * Moving the sticks (or pressing a flight key) hands control to the pilot mid-air.
 */
export class DemoMode {
  active = false;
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
    this.h.race.reset();
    if (takeover) {
      this.h.input.setKeyboardThrottle(this.h.throttleToStick(this.throttle));
      this.h.flash('YOU HAVE CONTROL');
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
