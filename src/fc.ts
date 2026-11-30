/**
 * Flight-controller-side throttle processing, modelled on Betaflight:
 *   rc throttle -> thr_mid / thr_expo lookup -> throttle_limit (scale / clip) -> mixer.
 * vbat_sag_compensation is applied inside the mixer (Quad.step) since it scales the motor range.
 */

/** Betaflight also has OFF, which behaves exactly like either type at 100 %, so it is left out. */
export type ThrottleLimitType = 'scale' | 'clip';

export interface FcSettings {
  /** thr_mid, 0..1 (Betaflight 0..100) */
  thrMid: number;
  /** thr_expo, 0..1 (Betaflight 0..100) */
  thrExpo: number;
  throttleLimitType: ThrottleLimitType;
  /** throttle_limit_percent, 0.25..1 */
  throttleLimitPercent: number;
  /** vbat_sag_compensation, 0..1 (Betaflight 0..150 %, here 0..100 %) */
  vbatSagComp: number;
}

export function defaultFc(): FcSettings {
  return { thrMid: 0.5, thrExpo: 0, throttleLimitType: 'scale', throttleLimitPercent: 1, vbatSagComp: 0 };
}

/**
 * Throttle curve set by thr_mid / thr_expo: an expo curve on either side of thr_mid, each scaled to
 * the travel on its side. 0, thr_mid and 1 map to themselves; the slope at thr_mid is 1 - thr_expo.
 */
export function thrCurve(rc: number, fc: FcSettings): number {
  const mid = clamp(fc.thrMid, 0, 1);
  const expo = (x: number) => (1 - fc.thrExpo) * x + fc.thrExpo * x ** 3;
  if (rc > mid) return mid + (1 - mid) * expo(Math.min(1, (rc - mid) / (1 - mid)));
  if (rc < mid) return mid - mid * expo(Math.min(1, (mid - rc) / mid));
  return mid;
}

/** throttle_limit_type / throttle_limit_percent. */
export function throttleLimit(t: number, fc: FcSettings): number {
  return fc.throttleLimitType === 'clip' ? Math.min(t, fc.throttleLimitPercent) : t * fc.throttleLimitPercent;
}

/** rc throttle (0..1, after the transmitter) -> mixer throttle (0..1). */
export function fcThrottle(rc: number, fc: FcSettings): number {
  return throttleLimit(thrCurve(rc, fc), fc);
}

/** rc throttle that yields the mixer throttle `out` (bisection; the chain is monotonic). */
export function fcThrottleInverse(out: number, fc: FcSettings): number {
  let lo = 0, hi = 1;
  for (let i = 0; i < 30; i++) {
    const m = (lo + hi) / 2;
    if (fcThrottle(m, fc) < out) lo = m;
    else hi = m;
  }
  return hi;
}

/**
 * thr_mid that makes the throttle channel at thr_mid produce the mixer throttle `mixer`
 * (thr_mid maps to itself through thr_expo, then throttle_limit applies). Null if unreachable.
 */
export function thrMidForMixer(mixer: number, fc: FcSettings): number | null {
  let mid = mixer;
  if (fc.throttleLimitType === 'scale') mid = mixer / fc.throttleLimitPercent;
  else if (fc.throttleLimitType === 'clip' && mixer > fc.throttleLimitPercent) return null;
  return mid > 1 ? null : Math.max(0, mid);
}

/**
 * Betaflight vbat_sag_compensation: the motor range is attenuated while the battery is above the
 * warning voltage, so the same stick gives about the same thrust from full to empty.
 * Returns the factor the motor range (above idle) is multiplied by: the voltage above the warning
 * level is cut away, as a share of the full voltage. With full compensation a full pack is thus held
 * to what it could do at the warning voltage.
 */
export function sagMotorRange(vFiltered: number, cells: number, comp: number, fullCell = 4.1, warnCell = 3.5): number {
  const surplus = clamp(vFiltered / cells, warnCell, fullCell) - warnCell;
  return 1 - (Math.max(0, comp) * surplus) / fullCell;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
