/** Allow 10–20 fps to keep real time, bounding the work after a long stall. */
export function flightDelta(seconds: number): number {
  return Math.min(.1, Math.max(0, seconds));
}

/** Frame durations in seconds, sampled only during flight. Adjust the 3D buffer in
 * quarter steps, with a longer recovery window to avoid switching back and forth. */
export class FrameStats {
  p95 = 0;
  p99 = 0;
  private elapsed = 0;
  private fastWindows = 0;
  private samples: number[] = [];

  reset(): void {
    this.samples.length = 0;
    this.elapsed = this.fastWindows = this.p95 = this.p99 = 0;
  }

  sample(dt: number, ratio: number, ceiling: number, auto: boolean): number {
    if (dt <= 0) return ratio;
    this.elapsed += dt;
    this.samples.push(dt);
    if (this.elapsed < 2 || this.samples.length < 4) return ratio;
    const sorted = this.samples.sort((a, b) => a - b);
    this.p95 = sorted[Math.ceil(.95 * sorted.length) - 1];
    this.p99 = sorted[Math.ceil(.99 * sorted.length) - 1];
    const median = sorted[Math.floor(sorted.length / 2)];
    this.elapsed = this.samples.length = 0;
    if (!auto) return ceiling;
    this.fastWindows = this.p95 < .021 ? this.fastWindows + 1 : 0;
    // At less than 10 fps the simulation also runs slow. Recover more quickly.
    if (median > .035) {
      const drop = median > .1 ? .5 : .25;
      return Math.min(ceiling, Math.max(.5, ratio - drop));
    }
    if (this.fastWindows >= 3) {
      this.fastWindows = 0;
      return Math.min(ceiling, ratio + .25);
    }
    return ratio;
  }
}
