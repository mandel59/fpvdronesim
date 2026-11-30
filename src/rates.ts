/** Betaflight "Actual" rates: center sensitivity, max rate (deg/s) and expo (0..1). */
export interface RateAxis {
  center: number;
  max: number;
  expo: number;
}

/**
 * Converts a stick deflection (-1..1) into a rotation rate in deg/s. The same curve both ways from
 * the centre: a straight line with the centre sensitivity as its slope, plus a bend that is flat at
 * the centre and adds what is missing to the max rate at full stick. The bend goes as a² without
 * expo and as a⁶ with full expo (a = deflection), which moves it towards the end of the travel.
 */
export function actualRate(stick: number, r: RateAxis): number {
  const a = Math.min(1, Math.abs(stick));
  const bend = a ** 2 * (1 - r.expo * (1 - a ** 4));
  const rate = r.center * a + Math.max(0, r.max - r.center) * bend;
  return stick < 0 ? -rate : rate;
}

/** Stick deflection (-1..1) that gives the rate (deg/s); clamps to full stick beyond the max rate. */
export function stickForRate(rate: number, r: RateAxis): number {
  const target = Math.abs(rate);
  if (target >= actualRate(1, r)) return Math.sign(rate);
  let lo = 0, hi = 1; // actualRate is monotonic in the stick
  for (let i = 0; i < 30; i++) {
    const m = (lo + hi) / 2;
    if (actualRate(m, r) < target) lo = m;
    else hi = m;
  }
  return Math.sign(rate) * hi;
}
