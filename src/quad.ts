import { Quaternion, Vector3 } from 'three';
import type { WindModel } from './wind';
import type { CollisionWorld } from './collision';
import { sagMotorRange } from './fc';
import type { Rng } from './rng';

/*
 * Body frame (same as three.js): +X right, +Y up (thrust axis), -Z forward.
 * Angular velocity `w` is expressed in the body frame (rad/s).
 */

export const G = 9.81;
/** Fraction of the thrust curve that is linear in motor output (rest is quadratic). */
const THRUST_LIN = 0.25;
/** Voltage at which the max thrust (TWR) is specified. */
const V_NOMINAL = 15.2;
/** Current of one motor of the reference quad (650 g, TWR 7: a 5-inch) at full throttle on a
 * nominal-voltage pack (A). */
const MOTOR_FULL_AMPS = 25;
/** Full-throttle thrust of one motor of that reference quad (N). Current is scaled from absolute
 * thrust against it, so the same weight on the same props costs the same power whatever the motors
 * could do: a lower-TWR (smaller-motor) quad hovers on the same current and simply tops out lower. */
const REF_MOTOR_THRUST = (7 * 0.65 * 9.81) / 4;
/** Axial airspeed at which a prop stops producing thrust, per unit of rpm (rpmAt = 1 is the
 * reference motor at full throttle on a nominal pack): pitch speed ~ prop pitch x rpm (m/s). */
const PITCH_SPEED = 68;
/** Blade tip speed at rpmAt = 1 (m/s): a 5x4.5x3 prop makes 6.8 N at 20,000 rpm, so the reference
 * motor's 11.2 N full-throttle thrust is ~25,600 rpm, i.e. 2,680 rad/s on a 63.5 mm radius. */
const TIP_SPEED = 170;
/** Measured descent thrust of a 5x4.5x3 prop at fixed rpm against the descent advance ratio
 * mu = v / (omega R) (Bogaerts 2023, TU Delft MSc thesis, Fig. A.4-A.6, 8,000-14,000 rpm): nearly
 * the static thrust at first, a dip of 10-15% in the vortex ring state around mu 0.12-0.14, then a
 * steep rise through the turbulent wake into the windmill brake state. */
const DESCENT_MU = [0, 0.05, 0.125, 0.16, 0.2];
const DESCENT_THRUST = [1, 1.02, 0.87, 1, 1.38];
/** Rise per unit mu beyond the last point (8.6: the same at 8,000, 10,000 and 12,000 rpm). */
const DESCENT_SLOPE = 8.6;
/** Thrust fluctuation (standard deviation / static thrust at the same rpm) of a rotor on a quad sinking
 * into its own wake, against mu (Bogaerts 2023, Fig. 11.11: a 5-inch quad in a roll / pitch gimbal at
 * 10-25 m/s descent and 3,000-17,000 rpm, fluctuations up to 80 Hz). Largest in the vortex ring state
 * (σ 0.13 N at hover rpm and 10 m/s, 0.4-0.7 N at 14,000 rpm), small again in the windmill state.
 * Below mu 0.1 it was not measured (the gimbal hit its stops); taken to grow from zero. */
const WAKE_MU = [0, 0.11, 0.15, 0.175, 0.2];
const WAKE_SIGMA = [0, 0.12, 0.075, 0.05, 0.04];
/** Correlation time of that fluctuation (s): gives the measured spectrum level below 20 Hz. */
const WAKE_TAU = 0.008;
/** "Turbulence" setting at which the dirty-air disturbances match the measurements above. */
const TURBULENCE_MEASURED = 0.5;

function wakeSigma(mu: number): number {
  const n = WAKE_MU.length;
  if (mu >= WAKE_MU[n - 1]) return WAKE_SIGMA[n - 1];
  let i = 1;
  while (mu > WAKE_MU[i]) i++;
  const f = (mu - WAKE_MU[i - 1]) / (WAKE_MU[i] - WAKE_MU[i - 1]);
  return WAKE_SIGMA[i - 1] + (WAKE_SIGMA[i] - WAKE_SIGMA[i - 1]) * Math.max(0, f);
}

/** Thrust relative to static at the same rpm for a prop descending at advance ratio mu (see above). */
export function descentThrust(mu: number): number {
  const n = DESCENT_MU.length;
  if (mu >= DESCENT_MU[n - 1]) return DESCENT_THRUST[n - 1] + DESCENT_SLOPE * (mu - DESCENT_MU[n - 1]);
  let i = 1;
  while (mu > DESCENT_MU[i]) i++;
  const f = (mu - DESCENT_MU[i - 1]) / (DESCENT_MU[i] - DESCENT_MU[i - 1]);
  return DESCENT_THRUST[i - 1] + (DESCENT_THRUST[i] - DESCENT_THRUST[i - 1]) * Math.max(0, f);
}

/**
 * Level-flight speed (constant height and speed) of this quad leaning `tilt` (rad) forward, in still
 * sea-level air. Thrust acts along the body's up axis only, so along the body's forward axis the
 * component of the weight, m g sin(tilt), must balance the drag of the airflow along that axis
 * (v cos(tilt) of it). Along the up axis the thrust takes up the rest (weight and the top-surface
 * drag), which is why it does not enter. Balancing horizontal forces alone against m g tan(tilt)
 * would miss the vertical part of the drag on the tilted body.
 */
export function speedForTilt(q: Pick<Quad, 'dragScale' | 'dragLin' | 'dragQuad' | 'mass'>, tilt: number): number {
  const s = Math.sin(tilt), c = Math.cos(tilt);
  const forwardDrag = (v: number) => {
    const vz = v * c;
    return q.dragScale * (q.dragLin.z * vz + q.dragQuad.z * vz * vz);
  };
  const need = q.mass * G * s;
  let lo = 0, hi = 120;
  for (let i = 0; i < 50; i++) {
    const m = (lo + hi) / 2;
    if (forwardDrag(m) < need) lo = m;
    else hi = m;
  }
  return lo;
}

/** International Standard Atmosphere density relative to sea level (troposphere). */
export function airDensityRatio(altitude: number): number {
  const h = Math.max(-500, Math.min(11000, altitude));
  return Math.pow(1 - 2.25577e-5 * h, 4.2559);
}
/**
 * Thrust of a reversed (turtle mode) prop relative to forward. Kept low enough that the two
 * reversed motors (~0.7 of the weight at TWR 7) lift one side but cannot fly the quad away.
 */
const TURTLE_EFFICIENCY = 0.2;
/** Grass drag on an arm / motor bell fully in the grass: N per m/s, and its cap (N). */
const GRASS_DRAG = 0.3;
const GRASS_DRAG_MAX = 1.5;
/** Prop strike: force at full motor speed (N), the motor output below which props are too slow to
 * matter (idle is 0.05), and how fast a striking prop is braked (motor output per second at full bite). */
const PROP_STRIKE_FORCE = 6;
const PROP_STRIKE_MIN = 0.04;
const PROP_STRIKE_BRAKE = 8;
/** 5-inch props: disc radius and height above the motor's contact point (m). */
const PROP_RADIUS = 0.0635;
const PROP_HEIGHT = 0.015;
/** Grass the props catch above the ground (m). */
const GRASS_HEIGHT = 0.012;
/** Angular-acceleration noise per m/s of gust sd: the gust differs across the props (rad/s² per m/s). */
const GUST_TORQUE = 25;
/** Ground cover height on pavement: a hair of tolerance for the prop-strike test, no drag. */
const PAVED_HEIGHT = 0.002;

export function thrustCurve(u: number): number {
  return THRUST_LIN * u + (1 - THRUST_LIN) * u * u;
}

export function invThrustCurve(t: number): number {
  const a = 1 - THRUST_LIN, b = THRUST_LIN;
  const tc = Math.min(Math.max(t, 0), 1);
  return (-b + Math.sqrt(b * b + 4 * a * tc)) / (2 * a);
}

/**
 * LiPo cell open-circuit voltage against state of charge: a long plateau around 3.7-3.9 V and a
 * steep knee below ~10 %. Past 0 % (more drawn than the rated capacity) the voltage collapses.
 */
const OCV_TABLE: [soc: number, volts: number][] = [
  [0, 3.0],
  [0.03, 3.3],
  [0.06, 3.45],
  [0.1, 3.6],
  [0.2, 3.7],
  [0.4, 3.78],
  [0.6, 3.86],
  [0.8, 3.98],
  [0.9, 4.07],
  [1, 4.2],
];

export function lipoCellOcv(soc: number): number {
  if (soc <= 0) return Math.max(1, 3.0 + soc * 20); // overdrawn: ~0.2 V per 1 % past empty
  if (soc >= 1) return 4.2;
  for (let i = 1; i < OCV_TABLE.length; i++) {
    const [s1, v1] = OCV_TABLE[i];
    if (soc <= s1) {
      const [s0, v0] = OCV_TABLE[i - 1];
      return v0 + ((soc - s0) / (s1 - s0)) * (v1 - v0);
    }
  }
  return 4.2;
}

/** 4S LiPo: OCV curve, internal resistance sag that grows as the pack empties. */
export class Battery {
  cells = 4;
  capacityAh = 1.5;
  /** pack internal resistance when charged (ohm) */
  resistance = 0.02;
  usedAh = 0;
  current = 0;
  voltage = 16.8;

  reset(): void {
    this.usedAh = 0;
    this.current = 0;
    this.voltage = this.cells * 4.2;
    this.vFiltered = this.voltage;
  }

  /** State of charge; negative once more than the rated capacity has been drawn. */
  get soc(): number {
    return 1 - this.usedAh / this.capacityAh;
  }

  cellOcv(): number {
    return lipoCellOcv(this.soc);
  }

  /** Internal resistance rises steeply near empty (and keeps rising when overdrawn). */
  get packResistance(): number {
    const low = Math.max(0, 0.2 - this.soc) / 0.2;
    return this.resistance * (1 + 2 * low * low);
  }

  /** Draws a fixed current for dt. */
  update(dt: number, current: number): void {
    this.solve(dt, () => current);
  }

  /**
   * Draws for dt a load whose current depends on the terminal voltage (`load(v)`, A, non-decreasing
   * in v), finding the voltage and current that agree with each other: v = OCV - load(v) R. Taking
   * the current from the previous step's voltage instead makes the two leapfrog each other under
   * heavy load (low voltage -> little current -> high voltage -> ...) until they blow up.
   */
  solve(dt: number, load: (v: number) => number): void {
    const ocv = this.cells * this.cellOcv(), r = this.packResistance;
    let lo = 0, hi = ocv;
    for (let i = 0; i < 40; i++) {
      const m = (lo + hi) / 2;
      if (ocv - load(m) * r > m) lo = m;
      else hi = m;
    }
    const current = load(lo);
    this.current = current;
    this.usedAh += (current * dt) / 3600;
    this.voltage = Math.max(0, lo);
    // the FC's low-pass filtered voltage reading (used by sag compensation)
    this.vFiltered += (this.voltage - this.vFiltered) * (1 - Math.exp(-dt / 0.3));
  }

  /** Low-pass filtered voltage as the flight controller sees it. */
  vFiltered = 16.8;
}

export interface QuadConfig {
  mass: number;
  twr: number;
  motorTau: number;
  dragScale: number;
  crash: boolean;
  crashSpeed: number;
  battery: boolean;
  turbulence: number;
  /** Betaflight vbat_sag_compensation, 0..1 */
  vbatSagComp: number;
  /** take-off site elevation (m) */
  elevation: number;
  /** what covers the ground: grass catches arms and props, pavement does not */
  groundCover: 'grass' | 'paved' | 'sand';
}

interface Motor {
  x: number;
  z: number;
  /** yaw reaction torque direction */
  s: number;
}

interface ContactSphere {
  o: Vector3;
  r: number;
}

// Scratch objects (avoid per-step allocations)
const _qInv = new Quaternion();
const _vb = new Vector3();
const _fb = new Vector3();
const _fw = new Vector3();
const _tau = new Vector3();
const _tmp = new Vector3();
const _tmp2 = new Vector3();
const _err = new Vector3();
const _alpha = new Vector3();
const _iw = new Vector3();
const _n = new Vector3();
const _nb = new Vector3();
const _rw = new Vector3();
const _pc = new Vector3();
const _ww = new Vector3();
const _vp = new Vector3();
const _vt = new Vector3();
const _rxn = new Vector3();
const _dq = new Quaternion();
const _axis = new Vector3();
const _bodyUp = new Vector3();

function gauss(rand: Rng): number {
  return (rand() + rand() + rand() - 1.5) * 2;
}

export class Quad {
  // ---- parameters
  mass = 0.65;
  arm = 0.08;
  inertia = new Vector3(0.0028, 0.005, 0.0028);
  twr = 7;
  motorTau = 0.02;
  idle = 0.05;
  /** Prop drag torque / thrust ratio (m) */
  yawCoef = 0.016;
  /**
   * Body-frame drag, F = lin v + quad v|v| per axis (x side, y top, z front), N per m/s and N per (m/s)².
   * Calibrated to a 5-inch quad: frontal CdA ~0.015 m² (quad.z 0.009), top ~0.033 m² with the props
   * (quad.y 0.02), plus a linear rotor-drag term. Gives ~137 km/h level top speed at TWR 7, ~106 km/h
   * full-throttle climb and ~16 m/s flat free fall.
   */
  dragLin = new Vector3(0.04, 0.07, 0.04);
  dragQuad = new Vector3(0.009, 0.02, 0.009);
  dragScale = 1;
  angularDamping = 0.0004;
  kp = new Vector3(25, 25, 25);
  ki = new Vector3(40, 40, 40);
  iLimit = 60;
  crashEnabled = true;
  crashSpeed = 9;
  batteryEnabled = true;
  turbulence = 0.5;
  vbatSagComp = 0;
  /** wind field (null = still air); its total is the air velocity at the quad */
  wind: WindModel | null = null;
  /** air velocity at the quad at the last step (m/s, world): mean wind + gust */
  readonly windVel = new Vector3();
  /** take-off site elevation above sea level (m); air density follows elevation + height */
  elevation = 0;
  /** height of what covers the ground (grass, or next to nothing on pavement) */
  coverHeight = GRASS_HEIGHT;
  /** air density relative to sea level, updated every step */
  airDensity = 1;
  /**
   * Turtle mode (Betaflight "flip over after crash"): while disarmed, the stick direction in the body
   * frame (x = right, z = back). Motors on the far side spin in reverse, lifting that side so the quad
   * rolls over towards the stick. Null = off.
   */
  turtle: { x: number; z: number } | null = null;
  /** random source of the dirty-air noise (seed it for repeatable runs) */
  random: Rng = Math.random;

  // contact model
  contactK = 4000;
  contactC = 30;
  friction = 0.7;
  frictionC = 40;
  restitution = 0.25;

  // ---- state
  pos = new Vector3();
  vel = new Vector3();
  q = new Quaternion();
  w = new Vector3();
  /** normalized motor output (0..1) after motor lag */
  motor = [0, 0, 0, 0];
  thrust = [0, 0, 0, 0];
  armed = false;
  crashed = false;
  grounded = false;
  lastImpact = 0;
  battery = new Battery();

  private motors: Motor[] = [];
  private contacts: ContactSphere[] = [];
  private integ = new Vector3();
  private spFilt = new Vector3();
  private spPrev = new Vector3();
  private noise = new Vector3();
  /** per-rotor wake fluctuation, unit variance (see WAKE_SIGMA) */
  private wakeNoise = [0, 0, 0, 0];

  constructor(cfg?: Partial<QuadConfig>) {
    this.layout();
    if (cfg) this.configure(cfg);
  }

  private layout(): void {
    const a = this.arm;
    // Diagonal pairs spin the same direction.
    this.motors = [
      { x: a, z: a, s: 1 }, // rear right
      { x: -a, z: a, s: -1 }, // rear left
      { x: a, z: -a, s: -1 }, // front right
      { x: -a, z: -a, s: 1 }, // front left
    ];
    this.contacts = [
      ...this.motors.map((m) => ({ o: new Vector3(m.x, 0, m.z), r: 0.03 })),
      { o: new Vector3(0, 0.01, 0), r: 0.04 },
      { o: new Vector3(0, 0.005, -0.085), r: 0.025 },
    ];
  }

  configure(cfg: Partial<QuadConfig>): void {
    if (cfg.mass !== undefined) {
      const k = cfg.mass / 0.65;
      this.mass = cfg.mass;
      this.inertia.set(0.0028, 0.005, 0.0028).multiplyScalar(k);
    }
    if (cfg.twr !== undefined) this.twr = cfg.twr;
    if (cfg.motorTau !== undefined) this.motorTau = cfg.motorTau;
    if (cfg.dragScale !== undefined) this.dragScale = cfg.dragScale;
    if (cfg.crash !== undefined) this.crashEnabled = cfg.crash;
    if (cfg.crashSpeed !== undefined) this.crashSpeed = cfg.crashSpeed;
    if (cfg.battery !== undefined) this.batteryEnabled = cfg.battery;
    if (cfg.turbulence !== undefined) this.turbulence = cfg.turbulence;
    if (cfg.vbatSagComp !== undefined) this.vbatSagComp = cfg.vbatSagComp;
    if (cfg.elevation !== undefined) this.elevation = cfg.elevation;
    if (cfg.groundCover !== undefined) this.coverHeight = cfg.groundCover === 'grass' ? GRASS_HEIGHT : PAVED_HEIGHT;
  }

  /**
   * Mixer throttle (0..1) that makes the four motors produce `thrustN` along the body axis right now,
   * accounting for battery voltage, axial inflow and the FC's sag-compensation range. Used by the
   * autopilot and altitude hold, which command thrust rather than stick position.
   */
  throttleForThrust(thrustN: number): number {
    // asking for nothing is idle, even where full output would not make any thrust either
    if (!(thrustN > 0)) return 0;
    const cap = this.maxMotorThrust * this.thrustScale;
    if (!(cap > 0)) return 1;
    const perMotor = thrustN / 4 / cap;
    // the props feel the air moving through them: airspeed along the thrust axis, as in step()
    _bodyUp.set(0, 1, 0).applyQuaternion(this.q);
    const vAxial = _tmp.subVectors(this.vel, this.windVel).dot(_bodyUp);
    // thrust fraction at output u (rises with u), solved by bisection; saturates past full output
    const f = (u: number) => thrustCurve(u) * this.inflowFactor(vAxial, this.rpmAt(u), 0);
    let u = 1;
    if (f(1) > perMotor) {
      let lo = 0, hi = 1;
      for (let it = 0; it < 30; it++) {
        const m = (lo + hi) / 2;
        if (f(m) < perMotor) lo = m;
        else hi = m;
      }
      u = (lo + hi) / 2;
    }
    return Math.max(0, Math.min(1, (u - this.idle) / ((1 - this.idle) * this.motorRangeScale)));
  }

  /**
   * Prop speed at motor output u, relative to the reference motor (650 g / TWR 7 quad) at full
   * throttle on a nominal pack. All quads here swing the same 5-inch props, so rpm follows the
   * absolute static thrust (thrust ~ rpm²) — a weaker airframe spins its props slower at full
   * throttle and the same weight hovers at the same rpm. Duty x battery voltage sets the rpm, so it
   * also sags with the pack. (Air density changes the thrust at a given rpm, not the rpm.)
   */
  rpmAt(u: number): number {
    const v = this.batteryEnabled ? this.battery.voltage / V_NOMINAL : 1;
    return Math.sqrt((thrustCurve(u) * this.maxMotorThrust) / REF_MOTOR_THRUST) * v;
  }

  /** Speed of motor i (see rpmAt): drives the motor sound pitch. */
  motorRpm(i: number): number {
    return this.rpmAt(this.motor[i]);
  }

  /** Thrust factor from air flowing through the prop disc along its axis, for a prop at the given
   * rpm: climbing / fast flight lowers it; descending into its own wake see descentThrust. */
  private inflowFactor(vAxial: number, rpm: number, lo: number): number {
    if (vAxial < 0) return descentThrust(-vAxial / Math.max(TIP_SPEED * rpm, 1e-6));
    return clamp(1 - vAxial / (PITCH_SPEED * rpm + 2), lo, 1);
  }

  /** Motor range factor applied by the FC's sag compensation (1 = none). */
  get motorRangeScale(): number {
    if (!this.batteryEnabled) return 1;
    return sagMotorRange(this.battery.vFiltered, this.battery.cells, this.vbatSagComp);
  }

  /** Max thrust of one motor at nominal voltage (N). */
  get maxMotorThrust(): number {
    return (this.twr * this.mass * G) / 4;
  }

  /** Max thrust factor from battery voltage (thrust ~ V^2 at full throttle) and air density. */
  get thrustScale(): number {
    if (!this.batteryEnabled) return this.airDensity;
    const v = this.battery.voltage / V_NOMINAL;
    return v * v * this.airDensity;
  }

  reset(pos: Vector3, yaw: number): void {
    this.pos.copy(pos);
    this.vel.set(0, 0, 0);
    this.q.setFromAxisAngle(_axis.set(0, 1, 0), yaw);
    this.w.set(0, 0, 0);
    this.motor.fill(0);
    this.thrust.fill(0);
    this.integ.set(0, 0, 0);
    this.spFilt.set(0, 0, 0);
    this.spPrev.set(0, 0, 0);
    this.noise.set(0, 0, 0);
    this.armed = false;
    this.crashed = false;
    this.grounded = false;
    this.lastImpact = 0;
    this.turtle = null;
    this.battery.reset();
  }

  /** World "up" vector expressed in the body frame. */
  upInBody(out: Vector3): Vector3 {
    _qInv.copy(this.q).invert();
    return out.set(0, 1, 0).applyQuaternion(_qInv);
  }

  /**
   * Advances the simulation by dt.
   * @param throttle 0..1
   * @param rateSp body-frame angular rate setpoint (rad/s)
   */
  step(dt: number, throttle: number, rateSp: Vector3, world: CollisionWorld | null): void {
    const I = this.inertia;
    const active = this.armed && !this.crashed;
    this.airDensity = airDensityRatio(this.elevation + this.pos.y);
    const tMax = this.maxMotorThrust * this.thrustScale;
    _qInv.copy(this.q).invert();

    // ---------------- flight controller: rate PID (in angular-acceleration space)
    this.spFilt.lerp(rateSp, 1 - Math.exp(-dt / 0.01));
    _alpha.subVectors(this.spFilt, this.spPrev).divideScalar(dt); // feed-forward
    this.spPrev.copy(this.spFilt);
    _err.subVectors(this.spFilt, this.w);
    if (active && !(this.grounded && throttle < 0.05)) {
      this.integ.x = clamp(this.integ.x + _err.x * this.ki.x * dt, -this.iLimit, this.iLimit);
      this.integ.y = clamp(this.integ.y + _err.y * this.ki.y * dt, -this.iLimit, this.iLimit);
      this.integ.z = clamp(this.integ.z + _err.z * this.ki.z * dt, -this.iLimit, this.iLimit);
    } else {
      this.integ.set(0, 0, 0);
    }
    _alpha.x += this.kp.x * _err.x + this.integ.x;
    _alpha.y += this.kp.y * _err.y + this.integ.y;
    _alpha.z += this.kp.z * _err.z + this.integ.z;
    // desired torque = I*alpha + w x (I w)
    _iw.set(I.x * this.w.x, I.y * this.w.y, I.z * this.w.z);
    _tau.set(I.x * _alpha.x, I.y * _alpha.y, I.z * _alpha.z).add(_tmp.crossVectors(this.w, _iw));

    // ---------------- mixer (thrust space, airmode)
    const cmd = [0, 0, 0, 0];
    if (active && !(tMax > 1e-9)) cmd.fill(this.idle); // no thrust to share out (dead pack)
    else if (active) {
      const uBase = this.idle + (1 - this.idle) * clamp(throttle, 0, 1);
      const tBase = thrustCurve(uBase) * tMax;
      const tMin = thrustCurve(this.idle) * tMax;
      const a2 = 4 * this.arm * this.arm;
      const dT = this.motors.map((m) => (-m.z * _tau.x + m.x * _tau.z) / a2 + (m.s * _tau.y) / (4 * this.yawCoef));
      let lo = Math.min(...dT), hi = Math.max(...dT);
      const range = tMax - tMin;
      if (hi - lo > range) {
        const k = range / (hi - lo);
        for (let i = 0; i < 4; i++) dT[i] *= k;
        lo *= k;
        hi *= k;
      }
      let shift = 0;
      if (tBase + hi > tMax) shift = tMax - (tBase + hi);
      else if (tBase + lo < tMin) shift = tMin - (tBase + lo);
      // vbat_sag_compensation: attenuate the motor range above idle (Betaflight does this after mixing)
      const rs = this.motorRangeScale;
      for (let i = 0; i < 4; i++) {
        const u = invThrustCurve((tBase + dT[i] + shift) / tMax);
        cmd[i] = this.idle + (u - this.idle) * rs;
      }
    }

    // turtle mode: reversed motors on the side away from the stick (no PID, disarmed)
    const turtle = !active && this.turtle;
    if (turtle) {
      const { x, z } = turtle;
      const mag = Math.min(1, Math.hypot(x, z));
      if (mag > 0.15) {
        for (let i = 0; i < 4; i++) {
          const m = this.motors[i];
          const side = (m.x * x + m.z * z) / (this.arm * Math.hypot(x, z));
          if (side < -0.1) cmd[i] = mag * Math.min(1, -side);
        }
      }
    }

    // ---------------- motors & forces
    const kLag = 1 - Math.exp(-dt / this.motorTau);
    // the air moves too: drag and prop inflow work on the velocity through the air
    if (this.wind?.active) {
      this.wind.update(this.pos, _vb.subVectors(this.vel, this.windVel).length(), dt);
      this.windVel.copy(this.wind.total);
    } else this.windVel.set(0, 0, 0);
    _vb.subVectors(this.vel, this.windVel).applyQuaternion(_qInv);
    _fb.set(0, 0, 0);
    _tau.set(0, 0, 0);
    for (let i = 0; i < 4; i++) this.motor[i] += (cmd[i] - this.motor[i]) * kLag;
    // electrical load: power ~ thrust^1.3 (prop + motor efficiency, between ideal 1.5 and real low-load
    // losses), current = power / voltage. Thrust is taken in newtons against the reference motor, so
    // hover current depends on the weight, not on how much spare power the airframe has; and the
    // current falls with the voltage instead of staying at 100 A on an empty pack. Thrust at a given
    // output goes as voltage², so current = k (v / V_NOMINAL)^1.6: solved together with the sag.
    if (this.batteryEnabled) {
      // thinner air needs more power for the same thrust (induced power ~ T^1.5 / sqrt(density))
      const densityPower = 1 / Math.sqrt(this.airDensity);
      const tNominal = this.maxMotorThrust * this.airDensity;
      let k = 0;
      for (let i = 0; i < 4; i++) k += Math.pow((thrustCurve(this.motor[i]) * tNominal) / REF_MOTOR_THRUST, 1.3);
      k *= MOTOR_FULL_AMPS * densityPower;
      this.battery.solve(dt, (v) => 0.5 + k * Math.pow(v / V_NOMINAL, 1.6));
    }
    // thrust at this step's voltage
    const tNow = this.maxMotorThrust * this.thrustScale;
    const wakeA = Math.exp(-dt / WAKE_TAU);
    const wakeB = Math.sqrt(1 - wakeA * wakeA);
    for (let i = 0; i < 4; i++) {
      const m = this.motors[i];
      const u = this.motor[i];
      // axial airspeed at this rotor: the body's, plus (w x r).y from rolling / pitching -- the rotor
      // moving up meets more inflow and loses thrust, the one moving down gains: prop damping
      const vAxial = _vb.y + this.w.z * m.x - this.w.x * m.z;
      const rpm = this.rpmAt(u);
      const inflow = this.inflowFactor(vAxial, rpm, 0);
      const tStatic = thrustCurve(u) * tNow;
      // props spinning backwards push the other way, and much less efficiently
      let t = turtle ? -TURTLE_EFFICIENCY * tStatic : tStatic * inflow;
      // sinking into its own wake, each prop's thrust fluctuates on its own (propwash)
      if (this.turbulence > 0) {
        this.wakeNoise[i] = wakeA * this.wakeNoise[i] + wakeB * gauss(this.random);
        if (vAxial < 0 && !turtle) {
          const mu = -vAxial / Math.max(TIP_SPEED * rpm, 1e-6);
          t += tStatic * wakeSigma(mu) * (this.turbulence / TURBULENCE_MEASURED) * this.wakeNoise[i];
        }
      }
      this.thrust[i] = t;
      _fb.y += t;
      _tau.x += -m.z * t;
      _tau.z += m.x * t;
      _tau.y += m.s * this.yawCoef * t;
    }

    // aerodynamic drag (body frame, anisotropic)
    const ds = this.dragScale * this.airDensity;
    _fb.x -= ds * (this.dragLin.x * _vb.x + this.dragQuad.x * Math.abs(_vb.x) * _vb.x);
    _fb.y -= ds * (this.dragLin.y * _vb.y + this.dragQuad.y * Math.abs(_vb.y) * _vb.y);
    _fb.z -= ds * (this.dragLin.z * _vb.z + this.dragQuad.z * Math.abs(_vb.z) * _vb.z);

    _fw.copy(_fb).applyQuaternion(this.q);
    _fw.y -= this.mass * G;

    _tau.addScaledVector(this.w, -this.angularDamping);

    // turbulence / dirty air
    if (this.turbulence > 0) {
      const k = dt / 0.04;
      this.noise.x += (gauss(this.random) - this.noise.x) * k;
      this.noise.y += (gauss(this.random) - this.noise.y) * k;
      this.noise.z += (gauss(this.random) - this.noise.z) * k;
      // dirty air (prop wash, the frame's own wake) plus the gusts' uneven push across the props. Sinking
      // along the thrust axis is left to the per-prop wake fluctuation above: counted here as well, it
      // came out 2-3x the measured disturbance in fast descents, where the props are past the vortex ring.
      const gustTorque = this.wind?.active ? GUST_TORQUE * this.wind.sigma : 0;
      _bodyUp.set(0, 1, 0).applyQuaternion(this.q);
      const sink = Math.min(0, this.vel.dot(_bodyUp));
      const speed = Math.sqrt(Math.max(0, this.vel.lengthSq() - sink * sink));
      const amp = (this.turbulence * (60 + 6 * speed) + gustTorque) * (active ? 1 : 0.2);
      _tau.x += I.x * this.noise.x * amp;
      _tau.y += I.y * this.noise.y * amp * 0.5;
      _tau.z += I.z * this.noise.z * amp;
    }

    // ---------------- contacts
    this.grounded = false;
    if (world) this.solveContacts(world, _fw, _tau, dt);

    // ---------------- integrate (semi-implicit Euler)
    this.vel.addScaledVector(_fw, dt / this.mass);
    this.pos.addScaledVector(this.vel, dt);

    _iw.set(I.x * this.w.x, I.y * this.w.y, I.z * this.w.z);
    _tau.sub(_tmp.crossVectors(this.w, _iw));
    this.w.x += (_tau.x / I.x) * dt;
    this.w.y += (_tau.y / I.y) * dt;
    this.w.z += (_tau.z / I.z) * dt;
    const wl = this.w.length();
    if (wl > 1e-9) {
      _dq.setFromAxisAngle(_axis.copy(this.w).divideScalar(wl), wl * dt);
      this.q.multiply(_dq).normalize();
    }
  }

  private solveContacts(world: CollisionWorld, fw: Vector3, tau: Vector3, dt: number): void {
    const I = this.inertia;
    for (let ci = 0; ci < this.contacts.length; ci++) {
      const c = this.contacts[ci];
      _rw.copy(c.o).applyQuaternion(this.q);
      _pc.addVectors(this.pos, _rw);
      const depth = world.query(_pc, c.r, _n);
      if (depth <= 0) continue;
      this.grounded = true;

      // velocity of the contact point
      _ww.copy(this.w).applyQuaternion(this.q);
      _vp.crossVectors(_ww, _rw).add(this.vel);
      const vn = _vp.dot(_n);

      if (vn < -0.3) {
        const impact = -vn;
        this.lastImpact = Math.max(this.lastImpact, impact);
        if (this.crashEnabled && impact > this.crashSpeed && !this.crashed) {
          this.crashed = true;
          this.armed = false;
        }
        // normal impulse
        _nb.copy(_n).applyQuaternion(_qInv);
        _rxn.crossVectors(c.o, _nb);
        _tmp.set(_rxn.x / I.x, _rxn.y / I.y, _rxn.z / I.z);
        const kN = 1 / this.mass + _nb.dot(_tmp2.crossVectors(_tmp, c.o));
        const j = (-(1 + this.restitution) * vn) / kN;
        this.vel.addScaledVector(_n, j / this.mass);
        this.w.addScaledVector(_tmp, j);
        // friction impulse
        _vt.copy(_vp).addScaledVector(_n, -vn);
        const vtl = _vt.length();
        if (vtl > 1e-6) {
          _vt.divideScalar(vtl);
          _nb.copy(_vt).applyQuaternion(_qInv);
          _rxn.crossVectors(c.o, _nb);
          _tmp.set(_rxn.x / I.x, _rxn.y / I.y, _rxn.z / I.z);
          const kT = 1 / this.mass + _nb.dot(_tmp2.crossVectors(_tmp, c.o));
          const jt = Math.min(this.friction * j, vtl / kT);
          this.vel.addScaledVector(_vt, -jt / this.mass);
          this.w.addScaledVector(_tmp, -jt);
        }
        _ww.copy(this.w).applyQuaternion(this.q);
        _vp.crossVectors(_ww, _rw).add(this.vel);
      }

      // penalty spring-damper (resting contact)
      const vn2 = _vp.dot(_n);
      const fn = Math.max(0, this.contactK * depth - this.contactC * vn2);
      _tmp.copy(_n).multiplyScalar(fn);
      _vt.copy(_vp).addScaledVector(_n, -vn2);
      const vtl = _vt.length();
      if (vtl > 1e-6) {
        const ft = Math.min(this.friction * fn, this.frictionC * vtl);
        _tmp.addScaledVector(_vt, -ft / vtl);
      }
      fw.add(_tmp);
      _tmp.applyQuaternion(_qInv);
      tau.add(_tmp2.crossVectors(c.o, _tmp));
      if (this.crashed) tau.addScaledVector(this.w, -0.002);

      // positional correction against deep penetration (tunnelling)
      if (depth > c.r * 0.5) this.pos.addScaledVector(_n, depth - c.r * 0.5);
    }
    this.grassDrag(fw, tau);
    this.propStrikes(world, fw, tau, dt);
  }

  /**
   * Arms and motor bells dragging through the grass (GRASS_HEIGHT tall), in proportion to how deep
   * they are in it. Unlike Coulomb friction this does not need weight on the ground, so a quad
   * skimming with its thrust carrying it still slows down; acting below the CG it also trips it.
   */
  private grassDrag(fw: Vector3, tau: Vector3): void {
    if (this.coverHeight < GRASS_HEIGHT) return; // paved
    for (const c of this.contacts) {
      _rw.copy(c.o).applyQuaternion(this.q);
      _pc.addVectors(this.pos, _rw);
      const immersion = (GRASS_HEIGHT - (_pc.y - c.r)) / GRASS_HEIGHT;
      if (immersion <= 0) continue;
      _ww.copy(this.w).applyQuaternion(this.q);
      _vp.crossVectors(_ww, _rw).add(this.vel);
      _vp.y = 0;
      const v = _vp.length();
      if (v < 1e-6) continue;
      const drag = Math.min(GRASS_DRAG_MAX, GRASS_DRAG * v) * Math.min(1, immersion);
      _tmp.copy(_vp).multiplyScalar(-drag / v);
      fw.add(_tmp);
      _tmp.applyQuaternion(_qInv);
      tau.add(_tmp2.crossVectors(c.o, _tmp));
    }
  }

  /**
   * Prop strike. Each prop is a disc (PROP_RADIUS) PROP_HEIGHT above its motor; its lowest point is
   * tested against the world, with GRASS_HEIGHT of grass on the ground. Resting level the discs are
   * well clear; they reach the ground when the quad is tilted (e.g. the front props when flying
   * forward low). A spinning prop that bites brakes hard against the motion of that point, kicks
   * along the blade direction and loses speed itself, so the quad trips, flips or cartwheels.
   */
  private propStrikes(world: CollisionWorld, fw: Vector3, tau: Vector3, dt: number): void {
    _bodyUp.set(0, 1, 0).applyQuaternion(this.q);
    for (let i = 0; i < 4; i++) {
      const spin = this.motor[i];
      if (spin < PROP_STRIKE_MIN) continue;
      const m = this.motors[i];
      // disc centre (world offset from the CG) and its lowest rim point
      _rw.set(m.x, PROP_HEIGHT, m.z).applyQuaternion(this.q);
      _tmp2.set(0, -1, 0).addScaledVector(_bodyUp, _bodyUp.y); // world down projected onto the disc plane
      if (_tmp2.lengthSq() < 1e-8) continue; // disc horizontal (upside down level): rim all at one height
      _rw.addScaledVector(_tmp2.normalize(), PROP_RADIUS);
      _pc.addVectors(this.pos, _rw);
      const depth = world.query(_pc, this.coverHeight, _n);
      if (depth <= 0) continue;
      const bite = Math.min(1, depth / 0.004);
      const f = PROP_STRIKE_FORCE * spin * bite;
      // velocity of the rim point, tangential to the surface
      _ww.copy(this.w).applyQuaternion(this.q);
      _vp.crossVectors(_ww, _rw).add(this.vel);
      _vt.copy(_vp).addScaledVector(_n, -_vp.dot(_n));
      const vtl = _vt.length();
      _tmp.set(0, 0, 0);
      if (vtl > 1e-6) _tmp.addScaledVector(_vt, -Math.min(f, PROP_STRIKE_FORCE * vtl) / vtl);
      // blade velocity at the rim point (spin about the body axis, sense m.s), along the surface
      _vb.crossVectors(_bodyUp, _tmp2).multiplyScalar(m.s);
      _vb.addScaledVector(_n, -_vb.dot(_n));
      if (_vb.lengthSq() > 1e-8) _tmp.addScaledVector(_vb.normalize(), f * 0.4);
      // the blade also bats the quad away from the surface a little
      _tmp.addScaledVector(_n, f * 0.3);
      fw.add(_tmp);
      _tmp.applyQuaternion(_qInv);
      _nb.copy(_rw).applyQuaternion(_qInv);
      tau.add(_tmp2.crossVectors(_nb, _tmp));
      this.motor[i] = Math.max(0, spin - PROP_STRIKE_BRAKE * bite * dt);
      this.lastImpact = Math.max(this.lastImpact, 1.5 * bite); // audible tick / rumble
    }
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
