import { fcThrottle, type FcSettings } from './fc';
import { txThrottle, type TxSettings } from './transmitter';

/**
 * The whole throttle path as one function: stick (0..1) -> transmitter -> FC -> mixer throttle.
 * `tx` is null for the keyboard (no transmitter in between).
 */
export function throttlePath(stick: number, tx: TxSettings | null, fc: FcSettings): { channel: number; mixer: number } {
  const channel = tx ? txThrottle(stick, tx) : stick;
  return { channel, mixer: fcThrottle(channel, fc) };
}

/** Lowest stick position whose mixer throttle reaches `mixer` (scan: the TX curve may be non-monotonic). */
export function stickForMixer(mixer: number, tx: TxSettings | null, fc: FcSettings): number | null {
  const N = 400;
  let prev = throttlePath(0, tx, fc).mixer;
  if (prev >= mixer) return 0;
  for (let i = 1; i <= N; i++) {
    const s = i / N;
    const y = throttlePath(s, tx, fc).mixer;
    if (y >= mixer) return s - (1 / N) * ((y - mixer) / Math.max(1e-9, y - prev));
    prev = y;
  }
  return null;
}
