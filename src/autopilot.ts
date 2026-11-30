import { Matrix4, Quaternion, Vector3 } from 'three';
import { G, invThrustCurve, type Quad } from './quad';
import type { Gate } from './race';

/**
 * Gate-racing autopilot used by the demo mode.
 *
 * It never moves the drone directly: every physics step it outputs a body-rate
 * setpoint and a throttle (what a pilot's sticks produce after the rate
 * mapping), so the demo flies with the same dynamics as manual flight.
 *
 * Planning: a closed Catmull-Rom spline through all gate centers (its
 * horizontal tangent at each gate equals the gate normal), sampled into a
 * polyline with tangent, curvature and a speed profile limited by lateral and
 * longitudinal acceleration.
 *
 * Tracking: closest point on the path -> desired velocity (path speed along the
 * tangent + cross-track correction) -> desired acceleration (centripetal
 * feed-forward + velocity feedback) -> thrust vector -> attitude -> body rates.
 */

interface PathPoint {
  p: Vector3;
  /** unit tangent */
  t: Vector3;
  /** curvature vector dT/ds (points toward the turn center, |k| = 1/radius) */
  k: Vector3;
  /** reference speed */
  v: number;
  /** segment index: point lies between gate seg and seg+1 */
  seg: number;
}

export interface AutopilotOptions {
  maxSpeed: number;
  latAccel: number;
  accel: number;
  decel: number;
}

const SAMPLES_PER_SEG = 120;

export class Autopilot {
  posGain = 3.5;
  posGainV = 4;
  velGain = 5;
  maxAccel = 26;
  maxTilt = (72 * Math.PI) / 180;
  attGain = 10;
  yawGain = 4;
  maxRate = 14;

  readonly path: PathPoint[] = [];
  private gatesRef: Gate[] | null = null;
  private idx = -1;
  /** integral of vertical velocity error (m/s^2), absorbs unmodelled thrust loss */
  private vertI = 0;
  private opts: AutopilotOptions;

  private readonly _acc = new Vector3();
  private readonly _vDes = new Vector3();
  private readonly _up = new Vector3();
  private readonly _back = new Vector3();
  private readonly _right = new Vector3();
  private readonly _head = new Vector3();
  private readonly _m = new Matrix4();
  private readonly _qDes = new Quaternion();
  private readonly _qErr = new Quaternion();
  private readonly _bodyUp = new Vector3();

  constructor(opts: Partial<AutopilotOptions> = {}) {
    // tuned in simulation: 18 m/s is reliable; around 22 m/s it starts to clip the first gate
    this.opts = { maxSpeed: 18, latAccel: 12, accel: 10, decel: 12, ...opts };
  }

  /** Forget the tracking state (call after a reset). */
  reset(): void {
    this.idx = -1;
    this.vertI = 0;
  }

  private build(gates: Gate[]): void {
    this.gatesRef = gates;
    this.path.length = 0;
    const n = gates.length;
    const c = (i: number) => gates[((i % n) + n) % n].center;
    const tmp = new Vector3();
    for (let i = 0; i < n; i++) {
      const p0 = c(i - 1), p1 = c(i), p2 = c(i + 1), p3 = c(i + 2);
      for (let j = 0; j < SAMPLES_PER_SEG; j++) {
        const u = j / SAMPLES_PER_SEG;
        const u2 = u * u, u3 = u2 * u;
        // Catmull-Rom (uniform)
        const p = new Vector3()
          .addScaledVector(p0, -0.5 * u3 + u2 - 0.5 * u)
          .addScaledVector(p1, 1.5 * u3 - 2.5 * u2 + 1)
          .addScaledVector(p2, -1.5 * u3 + 2 * u2 + 0.5 * u)
          .addScaledVector(p3, 0.5 * u3 - 0.5 * u2);
        this.path.push({ p, t: new Vector3(), k: new Vector3(), v: 0, seg: i });
      }
    }
    const N = this.path.length;
    const at = (i: number) => this.path[((i % N) + N) % N];
    for (let i = 0; i < N; i++) at(i).t.subVectors(at(i + 1).p, at(i - 1).p).normalize();
    for (let i = 0; i < N; i++) {
      const ds = at(i + 1).p.distanceTo(at(i - 1).p);
      at(i).k.subVectors(at(i + 1).t, at(i - 1).t).divideScalar(Math.max(ds, 1e-6));
    }
    // speed profile: lateral-acceleration limit, then accel/decel passes around the loop
    const { maxSpeed, latAccel, accel, decel } = this.opts;
    for (const pt of this.path) pt.v = Math.min(maxSpeed, Math.sqrt(latAccel / Math.max(pt.k.length(), 1e-6)));
    for (let pass = 0; pass < 2; pass++) {
      for (let i = N - 1; i >= 0; i--) {
        const ds = tmp.subVectors(at(i + 1).p, at(i).p).length();
        at(i).v = Math.min(at(i).v, Math.sqrt(at(i + 1).v ** 2 + 2 * decel * ds));
      }
      for (let i = 0; i < N; i++) {
        const ds = tmp.subVectors(at(i).p, at(i - 1).p).length();
        at(i).v = Math.min(at(i).v, Math.sqrt(at(i - 1).v ** 2 + 2 * accel * ds));
      }
    }
  }

  /** Finds the path sample closest to p, searching near the previous one (or the segment leading to the next gate). */
  private locate(p: Vector3, nextGate: number): PathPoint {
    const N = this.path.length;
    const n = N / SAMPLES_PER_SEG;
    let best = -1, bestD = Infinity;
    if (this.idx < 0) {
      // segment (nextGate-1 -> nextGate)
      const start = (((nextGate - 1 + n) % n) * SAMPLES_PER_SEG);
      for (let j = 0; j < SAMPLES_PER_SEG; j++) {
        const i = (start + j) % N;
        const d = this.path[i].p.distanceToSquared(p);
        if (d < bestD) { bestD = d; best = i; }
      }
    } else {
      for (let j = -10; j < 80; j++) {
        const i = (this.idx + j + N) % N;
        const d = this.path[i].p.distanceToSquared(p);
        if (d < bestD) { bestD = d; best = i; }
      }
    }
    this.idx = best;
    return this.path[best];
  }

  /** Writes the body-rate setpoint into `rateOut` and returns throttle (0..1). */
  compute(quad: Quad, gates: Gate[], nextGate: number, rateOut: Vector3, dt: number): number {
    if (this.gatesRef !== gates) {
      this.build(gates);
      this.idx = -1;
    }
    const pt = this.locate(quad.pos, nextGate);
    // small lookahead on the reference so the drone leads the turn
    const N = this.path.length;
    const ahead = this.path[(this.idx + 6) % N];

    // desired velocity: along the path + cross-track correction.
    // Slow down while far from the path (e.g. right after take-off) so it can converge before a gate.
    const err = this._acc.subVectors(pt.p, quad.pos);
    const vRef = pt.v / (1 + err.length() / 1.5);
    const vDes = this._vDes.copy(ahead.t).multiplyScalar(vRef);
    vDes.x += err.x * this.posGain;
    vDes.z += err.z * this.posGain;
    vDes.y += err.y * this.posGainV;

    // desired acceleration: centripetal feed-forward + velocity feedback + drag compensation
    const acc = this._acc.copy(ahead.k).multiplyScalar(vRef * vRef);
    acc.addScaledVector(this._up.subVectors(vDes, quad.vel), this.velGain);
    const sp = quad.vel.length();
    acc.addScaledVector(quad.vel, ((0.03 * sp + 0.1) * quad.dragScale) / quad.mass);
    this.vertI = Math.max(-4, Math.min(12, this.vertI + (vDes.y - quad.vel.y) * 4 * dt));
    acc.y += this.vertI;
    const al = acc.length();
    if (al > this.maxAccel) acc.multiplyScalar(this.maxAccel / al);

    // thrust vector m * (a + g), with tilt limit
    const up = this._up.set(acc.x, acc.y + G, acc.z);
    if (up.y < 0.2 * G) up.y = 0.2 * G;
    const h = Math.hypot(up.x, up.z);
    const maxH = up.y * Math.tan(this.maxTilt);
    if (h > maxH) {
      up.x *= maxH / h;
      up.z *= maxH / h;
    }
    const thrustN = quad.mass * up.length();
    up.normalize();

    // collective on the current body axis
    this._bodyUp.set(0, 1, 0).applyQuaternion(quad.q);
    const cosErr = Math.max(0.3, this._bodyUp.dot(up));
    const perMotor = thrustN / cosErr / 4 / (quad.maxMotorThrust * quad.thrustScale);
    // compensate the thrust loss from axial inflow (same model as Quad.step)
    const vAxial = quad.vel.dot(this._bodyUp);
    let u = invThrustCurve(perMotor);
    for (let it = 0; it < 3; it++) {
      const inflow = Math.min(1.15, Math.max(0.25, 1 - vAxial / (60 * u + 10)));
      u = invThrustCurve(perMotor / inflow);
    }
    // undo the FC's sag-compensation range attenuation (applied in the mixer)
    const throttle = Math.max(0, Math.min(1, (u - quad.idle) / ((1 - quad.idle) * quad.motorRangeScale)));

    // desired attitude: body up = thrust direction, nose along the path
    const head = this._head.copy(ahead.t);
    head.y = 0;
    if (head.lengthSq() < 1e-4) head.set(0, 0, -1);
    head.normalize();
    const back = this._back.copy(head).multiplyScalar(-1);
    back.addScaledVector(up, -back.dot(up)).normalize();
    const right = this._right.crossVectors(up, back).normalize();
    this._m.makeBasis(right, up, back);
    this._qDes.setFromRotationMatrix(this._m);

    // attitude error (body frame) -> body rates
    const qe = this._qErr.copy(quad.q).invert().multiply(this._qDes);
    if (qe.w < 0) qe.set(-qe.x, -qe.y, -qe.z, -qe.w);
    const sinHalf = Math.hypot(qe.x, qe.y, qe.z);
    if (sinHalf > 1e-6) {
      const k = (2 * Math.atan2(sinHalf, qe.w)) / sinHalf;
      rateOut.set(qe.x * k * this.attGain, qe.y * k * this.yawGain, qe.z * k * this.attGain);
    } else {
      rateOut.set(0, 0, 0);
    }
    const rl = rateOut.length();
    if (rl > this.maxRate) rateOut.multiplyScalar(this.maxRate / rl);
    return throttle;
  }
}
