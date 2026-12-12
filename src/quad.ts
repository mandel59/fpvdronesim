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
const MOTOR_IDLE = 0.05;
/** Voltage at which the max thrust (TWR) is specified. */
const V_NOMINAL = 15.2;
/** Full-throttle thrust of one motor of the reference quad (650 g, TWR 7: a 5-inch) on a nominal pack
 * (N). Prop rpm follows the absolute thrust against it (see rpmAt), so the same weight on the same
 * props spins them as fast and costs the same power whatever the motors could do: a lower-TWR quad
 * hovers on the same current and simply tops out lower. */
const REF_MOTOR_THRUST = (7 * 0.65 * 9.81) / 4;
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
/**
 * Sinking while also moving through the air across the disc, the wake is left behind. Measured on a
 * tilted motor + prop in a wind tunnel (Talaeizadeh et al. 2019, arXiv 1909.09069, Fig. 8): thrust
 * fluctuations of 10% or more wherever the descent is steeper than ~20° to the disc plane (out to
 * 1.5x the hover induced velocity across it), and not below. The fluctuation fades in over 15-25°.
 */
const WAKE_ANGLE_LO = Math.tan((15 * Math.PI) / 180);
const WAKE_ANGLE_HI = Math.tan((25 * Math.PI) / 180);
/**
 * Mean thrust while sinking with speed across the disc: the props meet clean air from below and gain
 * thrust instead of losing it to the vortex ring. From the NeuroBEM flights of a 5-inch quad (Bauersfeld
 * et al. 2021; 7 flights, body rates under 3 rad/s, thrust at the measured rpm): 1 + 7 mu in full,
 * coming in with the square of the speed across up to v_h. Fitted with each flight left out in turn the
 * slope stays at 6.5-7.5 (the windmill brake's is 8.6, DESCENT_SLOPE). Measured up to mu 0.1 only: held
 * there until the axial curve passes it.
 */
const EDGE_DESCENT_SLOPE = 7;
const EDGE_DESCENT_MU_MAX = 0.1;
/** Hover induced velocity v_h = sqrt(T / 2 rho A) of a 5-inch prop at rpmAt = 1 (m/s). It goes with rpm:
 * thrust ~ density x rpm², so the density cancels. */
const INDUCED_VEL = Math.sqrt(REF_MOTOR_THRUST / (2 * 1.225 * Math.PI * 0.0635 ** 2));

/**
 * Prop torque. Static torque / thrust of the 5x4.5x3: 76 mN·m at 6.8 N (20,000 rpm), 44 at 3.8
 * (15,000), 19.5 at 1.7 (10,000) (Bogaerts 2023, Fig. A.2 / A.8). The same torque turns the quad in yaw
 * and loads the motor.
 */
const TORQUE_PER_THRUST = 0.0113;
/** Torque relative to static at the same rpm, climbing (inflow from above), against v / (omega R)
 * (Fig. A.7-A.8, 10,000-20,000 rpm): falls much later than the thrust does, so the prop's efficiency
 * rises with the inflow. Normalised by the 4 m/s point: the climb runs (rotor turned round on the
 * stand) read a steady ~8% low against the static run at every rpm. Past ~0.38 the air drives it. */
const TORQUE_CLIMB_MU = [0, 0.1, 0.15, 0.2, 0.25, 0.3, 0.376];
const TORQUE_CLIMB = [1, 0.98, 0.9, 0.78, 0.58, 0.38, 0];
/** ... descending (Fig. A.8-A.9): flat through the vortex ring, then rising with the thrust (2.8x at
 * mu 0.38 at 10,000 rpm, 5.8x at 0.75 at 5,000 rpm): the prop still takes power, it is not windmilling. */
const TORQUE_DESCENT_MU = [0, 0.06, 0.13, 0.2, 0.38];
const TORQUE_DESCENT = [1, 1.08, 0.98, 1.1, 2.8];
/**
 * Thrust relative to static at the same rpm, climbing (inflow from above), against v / (omega R)
 * (Fig. A.1-A.2, 10,000-20,000 rpm, the same runs as TORQUE_CLIMB): hardly any loss at first, none
 * left near 0.29, then the prop windmills and drags. Paired with the torque, the prop's efficiency
 * T v / (Q omega) = (R / (Q/T)) λ fT / fQ peaks at ~0.69 near λ 0.2 (RMIT measured 0.70 for a 5x4.3
 * at 15,000 rpm and 20 m/s), and windmilling it takes more power from the air than it gives the shaft.
 */
const THRUST_CLIMB_MU = [0, 0.06, 0.1, 0.15, 0.2, 0.25, 0.29];
const THRUST_CLIMB = [1, 0.97, 0.88, 0.7, 0.48, 0.22, 0];
const THRUST_CLIMB_SLOPE = -5.5;
/** Windmilling: down to -3.5x the static thrust (5,000 rpm at 25 m/s: -1.2 N against 0.38 N) and -2x
 * the static torque. */
const THRUST_CLIMB_MIN = -3.5;
const TORQUE_CLIMB_MIN = -2;
/** Prop shaft speed at rpmAt = 1 (rad/s). */
const OMEGA_REF = TIP_SPEED / 0.0635;
/**
 * Motor and ESC behind the battery current: the reference quad's motor is a 2207-size 2400 kV (speed
 * constant in rad/s per V, winding resistance, no-load current), with an ESC efficiency. Input power =
 * shaft power (torque x speed) + no-load loss (I0 x back EMF) + copper loss (I² R). At full throttle
 * on a nominal pack: 338 W on the shaft at 2,680 rad/s, 33 A in the winding needing 12.9 V (85% of
 * the 15.2 V supply), ~118 A from the pack. Other airframes get motors rated for their thrust: see
 * motorKv.
 */
const MOTOR_KV = (2400 * 2 * Math.PI) / 60;
const MOTOR_R = 0.07;
const MOTOR_I0 = 1.2;
const ESC_EFFICIENCY = 0.95;

/** Piecewise-linear table lookup, with a straight line past the last point. */
function lookup(xs: number[], ys: number[], x: number, slopeBeyond: number): number {
  const n = xs.length;
  if (x >= xs[n - 1]) return ys[n - 1] + slopeBeyond * (x - xs[n - 1]);
  let i = 1;
  while (x > xs[i]) i++;
  const f = Math.max(0, (x - xs[i - 1]) / (xs[i] - xs[i - 1]));
  return ys[i - 1] + (ys[i] - ys[i - 1]) * f;
}

function wakeSigma(mu: number): number {
  return lookup(WAKE_MU, WAKE_SIGMA, mu, 0);
}

/** Thrust relative to static at the same rpm for a prop descending at advance ratio mu (see above). */
export function descentThrust(mu: number): number {
  return lookup(DESCENT_MU, DESCENT_THRUST, mu, DESCENT_SLOPE);
}

/** Prop torque relative to static at the same rpm, for axial airspeed vAxial (> 0: from above). */
export function torqueFactor(vAxial: number, rpm: number): number {
  const mu = Math.abs(vAxial) / Math.max(TIP_SPEED * rpm, 1e-6);
  return vAxial >= 0 ? Math.max(TORQUE_CLIMB_MIN, lookup(TORQUE_CLIMB_MU, TORQUE_CLIMB, mu, -5)) : lookup(TORQUE_DESCENT_MU, TORQUE_DESCENT, mu, DESCENT_SLOPE);
}

/** Prop thrust relative to static at the same rpm, climbing at vAxial (> 0: inflow from above). */
export function climbThrust(vAxial: number, rpm: number): number {
  const mu = vAxial / Math.max(TIP_SPEED * rpm, 1e-6);
  return Math.max(THRUST_CLIMB_MIN, lookup(THRUST_CLIMB_MU, THRUST_CLIMB, mu, THRUST_CLIMB_SLOPE));
}

/** How much of the sinking-into-the-wake fluctuation a prop sees, sinking at vDown with vEdge across. */
function wakeWeight(vDown: number, vEdge: number): number {
  if (vEdge < 1e-6) return 1;
  return clamp((vDown / vEdge - WAKE_ANGLE_LO) / (WAKE_ANGLE_HI - WAKE_ANGLE_LO), 0, 1);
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

/** Level hover at the pad in still air, with nominal voltage as in the tutorial. */
export function hoverThrottle(twr: number, elevation: number): number {
  const u = invThrustCurve(1 / (twr * airDensityRatio(elevation)));
  return (u - MOTOR_IDLE) / (1 - MOTOR_IDLE);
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

  /** Unloaded, with the given charge drawn. */
  rest(usedAh: number): void {
    this.usedAh = usedAh;
    this.current = 0;
    this.voltage = this.cells * this.cellOcv();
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
const _rate = new Vector3();
const _axis = new Vector3();
const _bodyUp = new Vector3();
const _vAxial = [0, 0, 0, 0];
const _torqueF = [0, 0, 0, 0];

function gauss(rand: Rng): number {
  return (rand() + rand() + rand() - 1.5) * 2;
}

export class Quad {
  // ---- parameters
  mass = 0.65;
  arm = 0.08;
  /** Moments of inertia (kg·m²). Pitch (x) and roll (z) are equal: precess() relies on it. */
  inertia = new Vector3(0.0028, 0.005, 0.0028);
  twr = 7;
  motorTau = 0.02;
  idle = MOTOR_IDLE;
  /** Prop drag torque / thrust ratio, static (m): see TORQUE_PER_THRUST */
  yawCoef = TORQUE_PER_THRUST;
  /** Drag torque of each prop this step (N·m; the reaction on the frame takes the spin direction's sign) */
  readonly torque = [0, 0, 0, 0];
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
  /** steps and commands thrown away because they were not finite; stays 0 unless there is a bug */
  faults = 0;
  /** the last state known to be finite, to go back to (see recover) */
  private good = { pos: new Vector3(), q: new Quaternion(), usedAh: 0 };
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
    _tmp.subVectors(this.vel, this.windVel);
    const vAxial = _tmp.dot(_bodyUp);
    const vEdge = Math.sqrt(Math.max(0, _tmp.lengthSq() - vAxial * vAxial));
    // thrust fraction at output u (rises with u), solved by bisection; saturates past full output
    const f = (u: number) => thrustCurve(u) * this.inflowFactor(vAxial, this.rpmAt(u), vEdge);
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

  /** Shaft speed of prop i (rad/s). */
  propOmega(i: number): number {
    return this.rpmAt(this.motor[i]) * OMEGA_REF;
  }

  /** Speed of motor i (see rpmAt): drives the motor sound pitch. */
  motorRpm(i: number): number {
    return this.rpmAt(this.motor[i]);
  }

  /** Thrust factor from air flowing through the prop disc along its axis, for a prop at the given
   * rpm: climbing / fast flight lowers it (climbThrust; past ~0.29 the prop windmills and drags);
   * descending into its own wake see descentThrust, and with airspeed across the disc (vEdge) out of
   * the wake see EDGE_DESCENT_SLOPE. */
  private inflowFactor(vAxial: number, rpm: number, vEdge = 0): number {
    if (vAxial < 0) {
      const mu = -vAxial / Math.max(TIP_SPEED * rpm, 1e-6);
      const axial = descentThrust(mu);
      const clean = Math.max(axial, 1 + EDGE_DESCENT_SLOPE * Math.min(mu, EDGE_DESCENT_MU_MAX));
      const out = Math.min(1, vEdge / Math.max(INDUCED_VEL * rpm, 1e-6));
      return axial + out * out * (clean - axial);
    }
    return climbThrust(vAxial, rpm);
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

  /**
   * The thrust-to-weight setting picks motors rated for it, not a harder push on the same ones: the
   * same props reach the set full thrust at sqrt(thrust ratio) x the reference speed, so each airframe
   * gets a motor wound for that speed, sized so that full throttle on a nominal pack needs the same
   * share of the supply voltage (85%) and loses the same shares in copper and no-load losses as the
   * reference 2400 kV motor: speed constant ~ full-throttle speed, resistance ~ (thrust ratio)^-1.5,
   * no-load current ~ (thrust ratio)^1.5. (A fixed 2400 kV motor cannot spin a 14:1 quad's props
   * that fast: its back EMF alone would exceed the pack.) Speed constant in rad/s per V.
   */
  get motorKv(): number {
    return MOTOR_KV * Math.sqrt(this.maxMotorThrust / REF_MOTOR_THRUST);
  }

  /** Winding resistance of this airframe's motors (ohm): see motorKv. */
  get motorResistance(): number {
    return MOTOR_R * Math.pow(this.maxMotorThrust / REF_MOTOR_THRUST, -1.5);
  }

  /** No-load current of this airframe's motors (A): see motorKv. */
  get motorNoLoadCurrent(): number {
    return MOTOR_I0 * Math.pow(this.maxMotorThrust / REF_MOTOR_THRUST, 1.5);
  }

  /** Voltage motor i needs at its terminals for its present speed and prop torque (V): back EMF plus
   * the resistive drop of the winding current. */
  motorVoltageNeeded(i: number): number {
    const kv = this.motorKv;
    return this.propOmega(i) / kv + this.motorResistance * (Math.max(0, this.torque[i]) * kv + this.motorNoLoadCurrent);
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
    this.armed = false;
    this.crashed = false;
    this.turtle = null;
    this.clearMemory();
    this.battery.reset();
    if (this.isFinite()) this.saveGood();
  }

  /**
   * Clears everything a step takes over from the one before, other than the motion itself, the motors
   * and the battery: the FC's filters, the noise, the air around the quad and the wind's gusts. A NaN
   * left in any of them would come back with the next step (#011).
   */
  private clearMemory(): void {
    this.thrust.fill(0);
    this.torque.fill(0);
    this.integ.set(0, 0, 0);
    this.spFilt.set(0, 0, 0);
    this.spPrev.set(0, 0, 0);
    this.noise.set(0, 0, 0);
    this.wakeNoise.fill(0);
    this.windVel.set(0, 0, 0);
    this.wind?.reset();
    this.airDensity = airDensityRatio(this.elevation + this.pos.y);
    this.grounded = false;
    this.lastImpact = 0;
  }

  /**
   * Everything the next step takes over from this one is a finite number: also what does not show in the
   * motion yet, like the FC's filters while disarmed.
   */
  private isFinite(): boolean {
    const { q, battery: b, motor: m, wakeNoise: n } = this;
    let sum = q.x + q.y + q.z + q.w + b.usedAh + b.voltage + b.vFiltered;
    for (let i = 0; i < 4; i++) sum += m[i] + n[i];
    sum += total(this.pos) + total(this.vel) + total(this.w) + total(this.windVel);
    sum += total(this.spFilt) + total(this.spPrev) + total(this.integ) + total(this.noise);
    return Number.isFinite(sum);
  }

  private saveGood(): void {
    this.good.pos.copy(this.pos);
    this.good.q.copy(this.q);
    this.good.usedAh = this.battery.usedAh;
  }

  /**
   * Safety net: the state is NaN or infinite, from a step or put in from outside. Stops the quad where it
   * last was finite, crashed (if crashes are on), so that the pilot sees it and can reset or flip it over.
   */
  private recover(): void {
    this.faults++;
    this.pos.copy(this.good.pos);
    this.q.copy(this.good.q);
    this.vel.set(0, 0, 0);
    this.w.set(0, 0, 0);
    this.motor.fill(0);
    this.clearMemory();
    this.battery.rest(this.good.usedAh);
    if (this.crashEnabled) {
      this.crashed = true;
      this.armed = false;
    }
  }

  /**
   * Turns the spin as a body does with no torque on it: dω/dt = -I⁻¹ (ω x I ω). With equal pitch and
   * roll inertia the yaw rate stays and the (x, z) part goes round at (Iy - Ix) / Ix ωy, so this is
   * exact at any speed. Taking the term at the start of the step instead adds energy every time: the
   * wobble of a crashed quad grew by e^(dt/2 (that rate)² t) until the numbers overflowed (#011).
   */
  private precess(dt: number): void {
    const { inertia: I, w } = this;
    const angle = ((I.y - I.x) / I.x) * w.y * dt;
    const c = Math.cos(angle), s = Math.sin(angle);
    w.set(c * w.x + s * w.z, w.y, c * w.z - s * w.x);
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
    if (!this.isFinite()) {
      this.recover();
      return;
    }
    this.saveGood();
    // a command that is not a number is as good as none: kept out of the FC's filters, where it would stay
    if (!Number.isFinite(throttle + total(rateSp))) {
      this.faults++;
      throttle = 0;
      rateSp = _rate.set(0, 0, 0);
    }
    this.advance(dt, throttle, rateSp, world);
    if (!this.isFinite()) this.recover();
  }

  private advance(dt: number, throttle: number, rateSp: Vector3, world: CollisionWorld | null): void {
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
    // airflow at each rotor: along the axis the body's, plus (w x r).y from rolling / pitching -- the
    // rotor moving up meets more inflow and loses thrust, the one moving down gains: prop damping
    const vEdge = Math.hypot(_vb.x, _vb.z);
    for (let i = 0; i < 4; i++) {
      const m = this.motors[i];
      _vAxial[i] = _vb.y + this.w.z * m.x - this.w.x * m.z;
      _torqueF[i] = turtle ? 1 : torqueFactor(_vAxial[i], this.rpmAt(this.motor[i]));
    }
    // electrical load: each motor's input power for its prop torque and speed (see motorKv; torque
    // constant = 1 / speed constant; air driving a prop is not fed back), current = power / voltage. Torque and thrust go as voltage² and speed as voltage at a given
    // output, so the current falls with the voltage (no 100 A on an empty pack): solved together with
    // the sag. Rpm follows the absolute thrust, so hover current depends on the weight, not on how much
    // spare power the airframe has; thinner air needs more rpm, hence power, for the same thrust.
    if (this.batteryEnabled) {
      const tNominal = this.maxMotorThrust * this.airDensity;
      const kv = this.motorKv, res = this.motorResistance, i0 = this.motorNoLoadCurrent;
      let a = 0, b = 0, c = 0; // current = (a s² + b + c s³) / V_NOMINAL with s = v / V_NOMINAL
      for (let i = 0; i < 4; i++) {
        const tc = thrustCurve(this.motor[i]);
        const q0 = Math.max(0, this.yawCoef * tc * tNominal * _torqueF[i]);
        const w0 = Math.sqrt((tc * this.maxMotorThrust) / REF_MOTOR_THRUST) * OMEGA_REF;
        a += q0 * w0;
        b += (i0 * w0) / kv;
        c += (q0 * kv) ** 2 * res;
      }
      const k = 1 / (ESC_EFFICIENCY * V_NOMINAL);
      this.battery.solve(dt, (v) => {
        const s = v / V_NOMINAL;
        return 0.5 + (a * s * s + b + c * s * s * s) * k;
      });
    }
    // thrust at this step's voltage
    const tNow = this.maxMotorThrust * this.thrustScale;
    const wakeA = Math.exp(-dt / WAKE_TAU);
    const wakeB = Math.sqrt(1 - wakeA * wakeA);
    for (let i = 0; i < 4; i++) {
      const m = this.motors[i];
      const u = this.motor[i];
      const vAxial = _vAxial[i];
      const rpm = this.rpmAt(u);
      const inflow = this.inflowFactor(vAxial, rpm, vEdge);
      const tStatic = thrustCurve(u) * tNow;
      // props spinning backwards push the other way, and much less efficiently
      let t = turtle ? -TURTLE_EFFICIENCY * tStatic : tStatic * inflow;
      let q = turtle ? this.yawCoef * t : this.yawCoef * tStatic * _torqueF[i];
      // sinking into its own wake, each prop's thrust (and torque) fluctuates on its own: propwash
      if (this.turbulence > 0) {
        this.wakeNoise[i] = wakeA * this.wakeNoise[i] + wakeB * gauss(this.random);
        if (vAxial < 0 && !turtle) {
          const mu = -vAxial / Math.max(TIP_SPEED * rpm, 1e-6);
          const dT = tStatic * wakeSigma(mu) * wakeWeight(-vAxial, vEdge) * (this.turbulence / TURBULENCE_MEASURED) * this.wakeNoise[i];
          t += dT;
          q += this.yawCoef * dT;
        }
      }
      this.thrust[i] = t;
      this.torque[i] = q;
      _fb.y += t;
      _tau.x += -m.z * t;
      _tau.z += m.x * t;
      _tau.y += m.s * q;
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

    this.precess(dt);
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

/** Sum of the components: not finite if one of them is not. */
function total(v: Vector3): number {
  return v.x + v.y + v.z;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
