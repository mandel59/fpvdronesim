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

describe('same props, different motors (absolute thrust, not fraction of max)', () => {
  const hover = (twr: number, elevation = 0) => {
    let lo = 0, hi = 1;
    for (let k = 0; k < 16; k++) {
      const m = (lo + hi) / 2;
      const q = new Quad({ turbulence: 0, battery: true, twr, elevation });
      q.reset(new Vector3(0, 50, 0), 0);
      q.armed = true;
      for (let i = 0; i < 400; i++) q.step(0.001, m, new Vector3(), null);
      if (q.vel.y > 0) hi = m;
      else lo = m;
    }
    const q = new Quad({ turbulence: 0, battery: true, twr, elevation });
    q.reset(new Vector3(0, 50, 0), 0);
    q.armed = true;
    for (let i = 0; i < 400; i++) q.step(0.001, lo, new Vector3(), null);
    return q;
  };

  it('the same weight hovers at the same prop rpm (and sound pitch)', () => {
    expect(hover(4).motorRpm(0)).toBeCloseTo(hover(7).motorRpm(0), 1);
  });

  it('a weaker airframe spins its props slower at full throttle, so its thrust fades sooner in a climb', () => {
    const full = (twr: number) => {
      const q = new Quad({ battery: false, twr });
      q.motor.fill(1);
      return q;
    };
    expect(full(4).rpmAt(1)).toBeLessThan(full(7).rpmAt(1) * 0.8);
    const climb = (twr: number) => {
      const q = new Quad({ turbulence: 0, battery: false, twr });
      q.reset(new Vector3(0, 50, 0), 0);
      q.armed = true;
      for (let i = 0; i < 8000; i++) q.step(0.001, 1, new Vector3(), null);
      return q.vel.y;
    };
    expect(climb(4)).toBeLessThan(climb(7));
  });

  it('thin air costs more power to hover', () => {
    const sea = hover(7).battery.current, high = hover(7, 3000).battery.current;
    expect(high / sea).toBeGreaterThan(1.1);
    expect(high / sea).toBeLessThan(1.25);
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
    expect(maxAlt).toBeLessThan(2500); // (~28 m/s up: the props unload, so it draws ~88 A, not the 106 A of a static full throttle)
    expect(q.vel.y).toBeLessThan(-3); // out of power, descending
    expect(q.battery.usedAh).toBeLessThan(q.battery.capacityAh * 1.2); // no more than the pack holds
    expect(lateCurrent).toBeLessThan(firstCurrent); // current falls with the voltage
  });

  it('hover current depends on the weight, not on how powerful the motors are', () => {
    const hoverAmps = (twr: number, mass = 0.65) => {
      let lo = 0, hi = 1;
      for (let k = 0; k < 16; k++) {
        const m = (lo + hi) / 2;
        const q = new Quad({ turbulence: 0, battery: true, twr, mass });
        q.reset(new Vector3(0, 50, 0), 0);
        q.armed = true;
        for (let i = 0; i < 400; i++) q.step(0.001, m, new Vector3(), null);
        if (q.vel.y > 0) hi = m;
        else lo = m;
      }
      const q = new Quad({ turbulence: 0, battery: true, twr, mass });
      q.reset(new Vector3(0, 50, 0), 0);
      q.armed = true;
      for (let i = 0; i < 400; i++) q.step(0.001, lo, new Vector3(), null);
      return q.battery.current;
    };
    const a4 = hoverAmps(4), a7 = hoverAmps(7), a10 = hoverAmps(10);
    expect(Math.abs(a4 - a7) / a7).toBeLessThan(0.1);
    expect(Math.abs(a10 - a7) / a7).toBeLessThan(0.1);
    expect(hoverAmps(7, 0.9)).toBeGreaterThan(a7 * 1.3); // heavier costs more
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
