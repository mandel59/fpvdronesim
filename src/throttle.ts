export interface ThrottleCurve {
  /** stick position around which the curve is flattened (0..1) */
  mid: number;
  /** 0 = linear, 1 = flattest around mid */
  expo: number;
  /** output scale at full stick (0..1) */
  limit: number;
}

/**
 * Throttle curve set by mid / expo (Betaflight's thr_mid / thr_expo), with the output scaled by limit.
 * Maps stick 0..1 to motor command 0..1: an expo curve on either side of mid, each scaled to the
 * travel on its side. Before the limit 0, mid and 1 map to themselves; the slope at mid is 1 - expo.
 */
export function throttleCurve(stick: number, c: ThrottleCurve): number {
  const mid = Math.min(0.95, Math.max(0.05, c.mid));
  const expo = (x: number) => (1 - c.expo) * x + c.expo * x ** 3;
  const out =
    stick > mid
      ? mid + (1 - mid) * expo(Math.min(1, (stick - mid) / (1 - mid)))
      : mid - mid * expo(Math.min(1, (mid - stick) / mid));
  return out * c.limit;
}

/**
 * Curve mid that puts the flat part of the curve exactly on the hover output.
 * The curve always passes through (mid, mid * limit) whatever the expo, so mid = hover / limit.
 * Returns null when the limit is too low to hover inside the adjustable mid range.
 */
export function midForHover(hoverOutput: number, limit: number): number | null {
  const m = hoverOutput / limit;
  return m > 0.95 ? null : Math.max(0.05, m);
}

/** Motor command (curve output) that holds a hover for the given thrust-to-weight ratio (linear curve). */
export function hoverThrottle(twr: number, idle = 0.05): number {
  // thrust curve 0.25u + 0.75u^2 = 1/twr
  const t = 1 / twr;
  const u = (-0.25 + Math.sqrt(0.0625 + 3 * t)) / 1.5;
  return Math.min(1, Math.max(0, (u - idle) / (1 - idle)));
}
