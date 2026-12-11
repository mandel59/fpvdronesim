import { Matrix4, Quaternion, Vector3 } from 'three';
import { G, type Quad } from './quad';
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
 * Entry: when started from the pad (reset(startPos)), a separate Hermite curve leads from the
 * take-off point into the first gate with the loop's tangent and speed there, then hands over to
 * the loop. Without it the drone starts far off the loop and weaves its way onto it.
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
/** Tilt limit at the autopilot's minimum thrust (see compute). */
const MIN_DIVE_TILT = (35 * Math.PI) / 180;

/**
 * Deceleration to plan with on a stretch of the given slope (tangent's y). Braking means pitching
 * back, and the airflow on the belly then lifts the quad (about half its weight at 20 m/s) and the props
 * gain thrust sinking through clean air (EDGE_DESCENT_SLOPE in quad.ts), so going
 * down while braking hard is not possible even at minimum throttle. Descending, brake gently (and
 * so earlier, before the drop); level or climbing, the lift even helps.
 */
function descentDecel(decel: number, slope: number): number {
  return decel * Math.max(0.2, Math.min(1, 1 + 5 * slope));
}
/** Time constant of the thrust direction at the autopilot's minimum thrust (s); none from half a g up. */
const FLOOR_SMOOTHING = 0.12;
/** How far ahead a coming descent already limits the planned braking (m). */
const SLOPE_LOOKAHEAD = 24;
/** Entry curve control points, as fractions of the start-to-join distance (see buildEntry). */
const ENTRY_LEAVE = 0.3;
const ENTRY_ALIGN = 0.4;
/** The entry joins the loop at least this far from the start (m). */
const ENTRY_MIN_RUN = 8;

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
  /** take-off -> first gate, flown before the loop (empty when not started from a point) */
  readonly entry: PathPoint[] = [];
  private gatesRef: Gate[] | null = null;
  private idx = -1;
  private entryIdx = 0;
  private entryFrom: Vector3 | null = null;
  /** loop sample where the entry curve ends */
  private entryJoin = 0;
  /** integral of vertical velocity error (m/s^2), absorbs unmodelled thrust loss */
  private vertI = 0;
  private opts: AutopilotOptions;

  private readonly _acc = new Vector3();
  private readonly _air = new Vector3();
  private readonly _qInv = new Quaternion();
  private readonly _vDes = new Vector3();
  private readonly _up = new Vector3();
  private readonly _back = new Vector3();
  private readonly _right = new Vector3();
  private readonly _head = new Vector3();
  private readonly _m = new Matrix4();
  private readonly _qDes = new Quaternion();
  private readonly _qErr = new Quaternion();
  private readonly _bodyUp = new Vector3();
  /** thrust direction asked for at the last step (zero after a reset) */
  private readonly _upPrev = new Vector3();

  constructor(opts: Partial<AutopilotOptions> = {}) {
    // tuned in simulation: 18 m/s is reliable; around 22 m/s it starts to clip the first gate
    // decel: what the drone really manages while also turning or climbing (planning with more
    // makes it arrive at corners too fast and run wide)
    this.opts = { maxSpeed: 18, latAccel: 12, accel: 10, decel: 7, ...opts };
  }

  /** Top speed on the straights (m/s); the path's speed profile is rebuilt with it. */
  get maxSpeed(): number {
    return this.opts.maxSpeed;
  }
  set maxSpeed(v: number) {
    if (v === this.opts.maxSpeed) return;
    this.opts.maxSpeed = v;
    this.gatesRef = null; // rebuild on the next compute
  }

  /**
   * Forget the tracking state (call after a reset).
   * @param startPos where the drone starts (e.g. the pad): fly an entry curve from there into the
   *   first gate instead of cutting across to the loop
   */
  reset(startPos?: Vector3): void {
    this.idx = -1;
    this.vertI = 0;
    this._upPrev.set(0, 0, 0);
    this.entry.length = 0;
    this.entryIdx = 0;
    this.entryFrom = startPos ? startPos.clone() : null;
  }

  /**
   * Curve from the start (climbing out) that joins the loop some way before gate 0, so the first
   * gate is flown exactly like on every later lap. The join point is the loop sample before gate 0
   * (at least ENTRY_MIN_RUN away) whose tangent best matches the bearing from the start, which keeps
   * the turn onto the loop small; joining at the gate itself left a curvature jump there.
   */
  private buildEntry(from: Vector3): void {
    const p0 = from.clone().add(new Vector3(0, 1.2, 0));
    const N = this.path.length;
    const bearing = new Vector3();
    let join = 0, bestCost = Infinity;
    // candidates: the segment leading into gate 0 (and the start of the one before it)
    for (let back = 10; back <= SAMPLES_PER_SEG * 1.5; back++) {
      const i = (N - back) % N;
      const c = this.path[i];
      bearing.subVectors(c.p, p0);
      bearing.y = 0;
      const dist = bearing.length();
      if (dist < ENTRY_MIN_RUN) continue;
      const ht = new Vector3(c.t.x, 0, c.t.z).normalize();
      if (bearing.dot(ht) <= 0) continue; // behind the start (would mean flying backwards)
      const cost = bearing.normalize().angleTo(ht) + 0.002 * dist; // small turn, then short run
      if (cost < bestCost) { bestCost = cost; join = i; }
    }
    this.entryJoin = join;
    const end = this.path[join];
    const p1 = end.p;
    const L = p0.distanceTo(p1);
    // cubic Bezier: leaves the start towards the join point, arrives along the loop tangent
    const toGate = new Vector3().subVectors(p1, p0);
    toGate.y = 0;
    const d0 = toGate.lengthSq() > 1e-6 ? toGate.normalize() : end.t.clone();
    const c1 = p0.clone().addScaledVector(d0, L * ENTRY_LEAVE);
    const c2 = p1.clone().addScaledVector(end.t, -L * ENTRY_ALIGN);
    const e = this.entry;
    e.length = 0;
    const M = Math.max(40, Math.round(L * 4));
    for (let j = 0; j <= M; j++) {
      const u = j / M, w = 1 - u;
      const p = new Vector3()
        .addScaledVector(p0, w * w * w)
        .addScaledVector(c1, 3 * w * w * u)
        .addScaledVector(c2, 3 * w * u * u)
        .addScaledVector(p1, u * u * u);
      e.push({ p, t: new Vector3(), k: new Vector3(), v: 0, seg: -1 });
    }
    const at = (i: number) => e[Math.max(0, Math.min(e.length - 1, i))];
    for (let i = 0; i < e.length; i++) at(i).t.subVectors(at(i + 1).p, at(i - 1).p).normalize();
    for (let i = 0; i < e.length; i++) {
      const ds = at(i + 1).p.distanceTo(at(i - 1).p);
      at(i).k.subVectors(at(i + 1).t, at(i - 1).t).divideScalar(Math.max(ds, 1e-6));
    }
    // speed: from standstill, curvature-limited, arriving at the loop's speed at the join
    const { maxSpeed, latAccel, accel, decel } = this.opts;
    for (const pt of e) pt.v = Math.min(maxSpeed, Math.sqrt(latAccel / Math.max(pt.k.length(), 1e-6)));
    e[e.length - 1].v = Math.min(e[e.length - 1].v, end.v);
    for (let i = e.length - 2; i >= 0; i--) e[i].v = Math.min(e[i].v, Math.sqrt(e[i + 1].v ** 2 + 2 * decel * e[i].p.distanceTo(e[i + 1].p)));
    e[0].v = Math.min(e[0].v, 2);
    for (let i = 1; i < e.length; i++) e[i].v = Math.min(e[i].v, Math.sqrt(e[i - 1].v ** 2 + 2 * accel * e[i].p.distanceTo(e[i - 1].p)));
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
    const slope = this.slopeAhead(this.path);
    for (let pass = 0; pass < 2; pass++) {
      for (let i = N - 1; i >= 0; i--) {
        const ds = tmp.subVectors(at(i + 1).p, at(i).p).length();
        at(i).v = Math.min(at(i).v, Math.sqrt(at(i + 1).v ** 2 + 2 * descentDecel(decel, slope[i]) * ds));
      }
      for (let i = 0; i < N; i++) {
        const ds = tmp.subVectors(at(i).p, at(i - 1).p).length();
        at(i).v = Math.min(at(i).v, Math.sqrt(at(i - 1).v ** 2 + 2 * accel * ds));
      }
    }
  }

  /**
   * Steepest descent (most negative tangent y) from each sample over the next SLOPE_LOOKAHEAD metres:
   * braking on the level just before a drop lifts the quad as much as braking on the drop, and it
   * then starts down too high.
   */
  private slopeAhead(loop: PathPoint[]): number[] {
    const n = loop.length;
    const out = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      let s = loop[i].t.y;
      for (let j = i + 1, d = 0; d < SLOPE_LOOKAHEAD && j < i + n; j++) {
        const b = loop[j % n];
        d += loop[(j - 1) % n].p.distanceTo(b.p);
        s = Math.min(s, b.t.y);
      }
      out[i] = s;
    }
    return out;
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

  private readonly _ptI: PathPoint = { p: new Vector3(), t: new Vector3(), k: new Vector3(), v: 0, seg: 0 };
  private readonly _aheadI: PathPoint = { p: new Vector3(), t: new Vector3(), k: new Vector3(), v: 0, seg: 0 };
  private readonly _ahead2I: PathPoint = { p: new Vector3(), t: new Vector3(), k: new Vector3(), v: 0, seg: 0 };
  private readonly _seg = new Vector3();
  private readonly _rel = new Vector3();

  /** Closest point to `pos` near sample i as a fractional index (projection onto the adjacent segments). */
  private fractionalIndex(arr: PathPoint[], i: number, closed: boolean, pos: Vector3): number {
    const n = arr.length;
    const get = (j: number) => (closed ? arr[((j % n) + n) % n] : arr[Math.max(0, Math.min(n - 1, j))]);
    const proj = (a: PathPoint, b: PathPoint) => {
      this._seg.subVectors(b.p, a.p);
      const l2 = this._seg.lengthSq();
      return l2 < 1e-12 ? 0 : this._rel.subVectors(pos, a.p).dot(this._seg) / l2;
    };
    const fwd = proj(get(i), get(i + 1));
    if (fwd > 0) return i + Math.min(1, fwd);
    return i - 1 + Math.max(0, Math.min(1, proj(get(i - 1), get(i))));
  }

  /** Path state at a fractional index (linear interpolation of position, tangent, curvature, speed). */
  private pointAt(arr: PathPoint[], fi: number, closed: boolean, out: PathPoint): PathPoint {
    const n = arr.length;
    let i = Math.floor(fi), f = fi - i;
    if (!closed && i >= n - 1) (i = n - 1), (f = 0);
    if (!closed && i < 0) (i = 0), (f = 0);
    const a = arr[((i % n) + n) % n], b = arr[(((i + 1) % n) + n) % n];
    out.p.lerpVectors(a.p, b.p, f);
    out.t.lerpVectors(a.t, b.t, f).normalize();
    out.k.lerpVectors(a.k, b.k, f);
    out.v = a.v + (b.v - a.v) * f;
    out.seg = a.seg;
    return out;
  }

  /** Writes the body-rate setpoint into `rateOut` and returns throttle (0..1). */
  compute(quad: Quad, gates: Gate[], nextGate: number, rateOut: Vector3, dt: number): number {
    if (this.gatesRef !== gates) {
      this.build(gates);
      this.idx = -1;
    }
    if (this.entryFrom) {
      this.buildEntry(this.entryFrom);
      this.entryFrom = null;
    }
    let pt: PathPoint, ahead: PathPoint, ahead2: PathPoint;
    if (this.entry.length) {
      // follow the entry curve; hand over to the loop at its end or once gate 0 is behind us
      const e = this.entry;
      let best = this.entryIdx, bestD = Infinity;
      for (let j = this.entryIdx; j < Math.min(e.length, this.entryIdx + 40); j++) {
        const d = e[j].p.distanceToSquared(quad.pos);
        if (d < bestD) { bestD = d; best = j; }
      }
      this.entryIdx = best;
      if (best >= e.length - 2) {
        this.entry.length = 0;
        this.idx = this.entryJoin; // carry on along the loop from where the entry joined it
      }
    }
    // Reference point interpolated between samples (continuous closest point), so the targets do not
    // step every time the drone passes a sample (~0.3 m apart): those steps showed up as stick jitter.
    if (this.entry.length) {
      const fi = this.fractionalIndex(this.entry, this.entryIdx, false, quad.pos);
      pt = this.pointAt(this.entry, fi, false, this._ptI);
      ahead = this.pointAt(this.entry, fi + 3, false, this._aheadI);
      ahead2 = this.pointAt(this.entry, fi + 5, false, this._ahead2I);
    } else {
      this.locate(quad.pos, nextGate);
      const fi = this.fractionalIndex(this.path, this.idx, true, quad.pos);
      pt = this.pointAt(this.path, fi, true, this._ptI);
      // small lookahead on the reference so the drone leads the turn
      ahead = this.pointAt(this.path, fi + 6, true, this._aheadI);
      ahead2 = this.pointAt(this.path, fi + 8, true, this._ahead2I);
    }

    // desired velocity: along the path + cross-track correction.
    // Slow down while far from the path (e.g. right after take-off) so it can converge before a gate.
    const err = this._acc.subVectors(pt.p, quad.pos);
    err.addScaledVector(pt.t, -err.dot(pt.t)); // cross-track only: the along-track part is the speed's job
    const errY = err.y;
    // (horizontal error only: slowing down for a height error flares the nose up, and the belly
    // meeting the airflow then lifts the drone further above the path)
    const vRef = pt.v / (1 + Math.hypot(err.x, err.z) / 1.5);
    const vDes = this._vDes.copy(ahead.t).multiplyScalar(vRef);
    vDes.x += err.x * this.posGain;
    vDes.z += err.z * this.posGain;
    vDes.y += err.y * this.posGainV;

    // desired acceleration: centripetal feed-forward + velocity feedback + drag compensation
    const acc = this._acc.copy(ahead.k).multiplyScalar(vRef * vRef);
    // ... and the braking of the speed profile (v dv/ds where it slows down): braking for a corner
    // starts when the plan does, not once the speed error has built up (which arrived ~3 m/s too
    // fast). Speeding up is left to the feedback: fed forward off the pad, before the quad has turned
    // onto its heading, it showed up as a hard bank.
    const dsAhead = ahead2.p.distanceTo(ahead.p);
    if (dsAhead > 1e-6) {
      const f = pt.v > 1e-6 ? vRef / pt.v : 1;
      acc.addScaledVector(ahead.t, Math.min(0, (ahead2.v ** 2 - ahead.v ** 2) / (2 * dsAhead)) * f * f);
    }
    acc.addScaledVector(this._up.subVectors(vDes, quad.vel), this.velGain);
    // drag compensation with the quad's own anisotropic body drag at its current attitude, so it
    // stays right if that changes; drag goes with the velocity through the air, so this also leans
    // into the wind. The top-surface part matters: braking hard, the quad pitches back and the
    // airflow on its belly lifts it (by half its weight at 20 m/s) -- leaving that out, the drone
    // balloons over the next gate even at minimum throttle.
    const air = this._air.subVectors(quad.vel, quad.windVel).applyQuaternion(this._qInv.copy(quad.q).invert());
    const ds = (quad.dragScale * quad.airDensity) / quad.mass;
    air.set(
      ds * (quad.dragLin.x * air.x + quad.dragQuad.x * Math.abs(air.x) * air.x),
      ds * (quad.dragLin.y * air.y + quad.dragQuad.y * Math.abs(air.y) * air.y),
      ds * (quad.dragLin.z * air.z + quad.dragQuad.z * Math.abs(air.z) * air.z),
    ).applyQuaternion(quad.q);
    acc.add(air);
    // integrate only in the air and near the path height: winding up during take-off overshoots the climb
    if (!quad.grounded && Math.abs(errY) < 1) this.vertI = Math.max(-4, Math.min(12, this.vertI + (vDes.y - quad.vel.y) * 4 * dt));
    acc.y += this.vertI;
    const al = acc.length();
    if (al > this.maxAccel) acc.multiplyScalar(this.maxAccel / al);

    // thrust vector m * (a + g), with tilt limit
    const up = this._up.set(acc.x, acc.y + G, acc.z);
    if (up.y < 0.2 * G) up.y = 0.2 * G;
    const h = Math.hypot(up.x, up.z);
    // Diving near minimum thrust the tilt buys next to no horizontal force, but the attitude still
    // sets the drag: leaned far back at speed the belly catches the air and lifts the quad. So the
    // closer to the thrust floor, the less tilt (down to 35°). (Allowing the full tilt for the turn
    // alone was tried: with the thrust vector this short, small changes in the lateral demand swung
    // the bank from side to side.)
    const floorBlend = Math.max(0, Math.min(1, (up.y - 0.2 * G) / (0.3 * G)));
    const tiltLimit = MIN_DIVE_TILT + (this.maxTilt - MIN_DIVE_TILT) * floorBlend;
    const maxH = up.y * Math.tan(tiltLimit);
    if (h > maxH) {
      up.x *= maxH / h;
      up.z *= maxH / h;
    }
    const thrustN = quad.mass * up.length();
    up.normalize();
    // Near the floor the thrust vector is short, so small changes in the horizontal demand swing its
    // direction a long way -- for next to no horizontal force. Swinging the attitude round costs lift
    // instead (air mode raises the collective to turn the quad, and the props meet the air at an angle),
    // so smooth the direction there.
    const smooth = FLOOR_SMOOTHING * (1 - floorBlend);
    if (this._upPrev.lengthSq() > 0 && smooth > 0) up.lerp(this._upPrev, smooth / (smooth + dt)).normalize();
    this._upPrev.copy(up);

    // collective: the wanted thrust vector projected on the current body axis (as PX4 does). Dividing
    // by the attitude error instead (to hold the component along the wanted direction) pushes hard
    // along the wrong axis while the attitude swings round -- up, mostly, ballooning over gates.
    this._bodyUp.set(0, 1, 0).applyQuaternion(quad.q);
    const cosErr = Math.max(0, this._bodyUp.dot(up));
    const throttle = quad.throttleForThrust(thrustN * cosErr);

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
