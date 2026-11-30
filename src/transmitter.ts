/**
 * Transmitter-side stick shaping (what EdgeTX does before the channel leaves the radio).
 * Values follow EdgeTX conventions: weights / curve points in -100..100 (%).
 */

export const CURVE_POINTS = 5;

export interface TxSettings {
  /** EdgeTX "expo" per stick, 0..100 % */
  expo: { roll: number; pitch: number; yaw: number };
  /** throttle curve: outputs (-100..100 %) at stick -100, -50, 0, 50, 100 % */
  thrCurve: number[];
  /** "smooth" curve (cubic through the points) instead of straight segments */
  thrSmooth: boolean;
}

export function defaultTx(): TxSettings {
  return { expo: { roll: 0, pitch: 0, yaw: 0 }, thrCurve: linearCurve(), thrSmooth: false };
}

export function linearCurve(): number[] {
  return Array.from({ length: CURVE_POINTS }, (_, i) => -100 + (200 * i) / (CURVE_POINTS - 1));
}

/** EdgeTX expo: k·x³ + (1−k)·x for x in -1..1, k = expo / 100. */
export function txExpo(x: number, expoPct: number): number {
  const k = clamp(expoPct, 0, 100) / 100;
  return k * x * x * x + (1 - k) * x;
}

/**
 * Evaluates a curve with evenly spaced points (x = -1..1, values in %) and returns -1..1.
 * Smooth mode is a cubic Hermite spline through the points (finite-difference tangents),
 * which, like EdgeTX's smooth curves, can overshoot between points; the result is clamped.
 */
export function evalCurve(x: number, points: readonly number[], smooth: boolean): number {
  const n = points.length;
  const t = ((clamp(x, -1, 1) + 1) / 2) * (n - 1);
  const i = Math.min(n - 2, Math.floor(t));
  const f = t - i;
  const p0 = points[i] / 100, p1 = points[i + 1] / 100;
  if (!smooth) return p0 + (p1 - p0) * f;
  const m = (k: number) => {
    // tangent per segment unit
    if (k <= 0) return (points[1] - points[0]) / 100;
    if (k >= n - 1) return (points[n - 1] - points[n - 2]) / 100;
    return (points[k + 1] - points[k - 1]) / 200;
  };
  const m0 = m(i), m1 = m(i + 1);
  const f2 = f * f, f3 = f2 * f;
  const y = (2 * f3 - 3 * f2 + 1) * p0 + (f3 - 2 * f2 + f) * m0 + (-2 * f3 + 3 * f2) * p1 + (f3 - f2) * m1;
  return clamp(y, -1, 1);
}

/** Throttle through the curve; throttle uses the 0..1 range here (stick bottom = 0). */
export function txThrottle(t01: number, tx: TxSettings): number {
  return (evalCurve(t01 * 2 - 1, tx.thrCurve, tx.thrSmooth) + 1) / 2;
}

/** True when the throttle never decreases as the stick goes up (sampled). */
export function isMonotone(tx: TxSettings): boolean {
  let prev = -Infinity;
  for (let i = 0; i <= 200; i++) {
    const y = txThrottle(i / 200, tx);
    if (y < prev - 1e-6) return false;
    prev = y;
  }
  return true;
}

/** Repairs a stored curve (wrong length / non-numbers) in place. */
export function sanitizeTx(tx: TxSettings): void {
  if (!Array.isArray(tx.thrCurve) || tx.thrCurve.length !== CURVE_POINTS) tx.thrCurve = linearCurve();
  tx.thrCurve = tx.thrCurve.map((v) => clamp(Number.isFinite(v) ? v : 0, -100, 100));
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
