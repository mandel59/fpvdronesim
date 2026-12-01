import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { airDensityRatio, Battery, lipoCellOcv, Quad } from '../src/quad';

describe('LiPo model', () => {
  it('has a plateau, a knee near empty and collapses when overdrawn', () => {
    expect(lipoCellOcv(1)).toBeCloseTo(4.2, 9);
    expect(lipoCellOcv(0.5) - lipoCellOcv(0.3)).toBeLessThan(0.1); // plateau
    expect(lipoCellOcv(0.1) - lipoCellOcv(0)).toBeGreaterThan(0.5); // knee
    expect(lipoCellOcv(-0.1)).toBeLessThan(1.5); // overdrawn
    let prev = 0;
    for (let s = -0.2; s <= 1; s += 0.01) {
      expect(lipoCellOcv(s)).toBeGreaterThanOrEqual(prev);
      prev = lipoCellOcv(s);
    }
  });

  it('sags more as it empties', () => {
    const b = new Battery();
    b.reset();
    b.update(0, 60);
    const fullSag = b.cells * b.cellOcv() - b.voltage;
    b.usedAh = 1.47;
    b.update(0, 60);
    const emptySag = b.cells * b.cellOcv() - b.voltage;
    expect(emptySag).toBeGreaterThan(fullSag * 2);
  });
});

describe('motor speed (sound pitch)', () => {
  it('follows the battery voltage at the same motor output', () => {
    const q = new Quad({ battery: true });
    q.reset(new Vector3(0, 10, 0), 0);
    q.motor.fill(0.5);
    q.battery.update(0, 10); // full pack
    const full = q.motorRpm(0);
    q.battery.usedAh = 1.4; // nearly empty
    q.battery.update(0, 10);
    const low = q.motorRpm(0);
    expect(low / full).toBeCloseTo(q.battery.voltage / (4 * 4.2 - 10 * 0.02), 1);
    expect(low).toBeLessThan(full * 0.9);
    // full throttle on a nominal pack is 1
    const n = new Quad({ battery: false });
    n.motor.fill(1);
    expect(n.motorRpm(0)).toBeCloseTo(1, 9);
  });
});

describe('energy limits', () => {
  it('a full-throttle climb runs the pack flat in about a minute and then comes down', () => {
    const q = new Quad({ turbulence: 0, battery: true });
    q.reset(new Vector3(0, 0.04, 0), 0);
    q.armed = true;
    const sp = new Vector3();
    let maxAlt = 0, tMax = 0, firstCurrent = 0, lateCurrent = 0;
    for (let i = 1; i <= 150000; i++) {
      q.step(0.001, 1, sp, null);
      if (q.pos.y > maxAlt) (maxAlt = q.pos.y), (tMax = i / 1000);
      if (i === 5000) firstCurrent = q.battery.current;
      if (i === 60000) lateCurrent = q.battery.current;
    }
    expect(tMax).toBeGreaterThan(45);
    expect(tMax).toBeLessThan(100);
    expect(maxAlt).toBeLessThan(2000);
    expect(q.vel.y).toBeLessThan(-3); // out of power, descending
    expect(q.battery.usedAh).toBeLessThan(q.battery.capacityAh * 1.2); // no more than the pack holds
    expect(lateCurrent).toBeLessThan(firstCurrent); // current falls with the voltage
  });

  it('hovers on a realistic current', () => {
    const q = new Quad({ turbulence: 0, battery: true });
    q.reset(new Vector3(0, 50, 0), 0);
    q.armed = true;
    for (let i = 0; i < 2000; i++) q.step(0.001, 0.24, new Vector3(), null);
    expect(q.battery.current).toBeGreaterThan(5);
    expect(q.battery.current).toBeLessThan(15);
  });

  it('thin air: standard atmosphere density and less thrust up high', () => {
    expect(airDensityRatio(0)).toBeCloseTo(1, 9);
    expect(airDensityRatio(2000)).toBeCloseTo(0.822, 2);
    const hi = new Quad({ battery: false, elevation: 3000 });
    hi.reset(new Vector3(0, 10, 0), 0);
    hi.step(0.001, 0, new Vector3(), null);
    expect(hi.thrustScale).toBeCloseTo(airDensityRatio(3010), 3);
  });
});
