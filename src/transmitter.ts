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
 * Slope of the smooth curve at point k, in % per segment: the mean of the straight segments on both
 * sides, held to what keeps the cubic between two points from leaving their range (Fritsch & Carlson
 * 1980, monotone cubic interpolation): level at a peak, a dip or next to a level segment, and at most
 * three times as steep as the flatter neighbour.
 */
function smoothSlope(points: readonly number[], k: number): number {
  const rise = (segment: number) => points[segment + 1] - points[segment];
  if (k === 0) return rise(0);
  if (k === points.length - 1) return rise(k - 1);
  const before = rise(k - 1), after = rise(k);
  if (before * after <= 0) return 0;
  const steepest = 3 * Math.min(Math.abs(before), Math.abs(after));
  return clamp((before + after) / 2, -steepest, steepest);
}

/**
 * Evaluates a curve with evenly spaced points (x = -1..1, values in %) and returns -1..1.
 * Smooth mode is a monotone cubic through the points, as on EdgeTX: between two points it stays
 * between their values.
 */
export function evalCurve(x: number, points: readonly number[], smooth: boolean): number {
  const n = points.length;
  const t = ((clamp(x, -1, 1) + 1) / 2) * (n - 1);
  const i = Math.min(n - 2, Math.floor(t));
  const f = t - i;
  const p0 = points[i] / 100, p1 = points[i + 1] / 100;
  if (!smooth) return p0 + (p1 - p0) * f;
  const m0 = smoothSlope(points, i) / 100, m1 = smoothSlope(points, i + 1) / 100;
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
