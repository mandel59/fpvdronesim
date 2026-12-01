import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { courseById } from '../src/courses';
import { Quad } from '../src/quad';
import { indoorZones } from '../src/scenery';
import { compassName, configureWind, effectiveWind, profile, solveWindGrid, windToward, WindGrid, WindModel, type SolveStats } from '../src/wind';

const factory = courseById('factory');
const stats = {} as SolveStats;
const grid = solveWindGrid(factory, 180, 2, stats); // sea breeze from the south: blows towards -Z
const at = (x: number, y: number, z: number) => {
  const v = new Vector3();
  const sig = grid.sample(x, y, z, v);
  return { v, h: Math.hypot(v.x, v.z), sig };
};

describe('wind basics', () => {
  it('blows from the named direction and grows with height', () => {
    const s = windToward(180); // from the south (+Z) towards the north (-Z)
    expect(s.x).toBeCloseTo(0, 9);
    expect(s.z).toBeCloseTo(-1, 9);
    expect(windToward(90).x).toBeCloseTo(-1, 9); // from the east blows west
    expect(compassName(180)).toBe('南');
    expect(profile(10, 0.2)).toBeCloseTo(1, 9);
    expect(profile(40, 0.2)).toBeGreaterThan(1.3);
    expect(profile(2, 0.2)).toBeLessThan(0.8);
  });

  it('settings scale and turn the course wind', () => {
    const w = effectiveWind(factory.wind, { strength: 0.5, direction: 90, gust: 2 });
    expect(w.speed).toBeCloseTo(factory.wind.speed / 2, 9);
    expect(w.from).toBe(90);
    expect(w.turbulence).toBeCloseTo(factory.wind.turbulence * 2, 9);
    expect(effectiveWind(factory.wind, { strength: 1, direction: -1, gust: 1 }).from).toBe(factory.wind.from);
  });
});

describe('mass-consistent wind field (factory, sea breeze)', () => {
  it('solves to a divergence-free field in a few seconds', () => {
    console.log('wind solve', JSON.stringify(stats));
    expect(stats.residual).toBeLessThan(2e-3);
    expect(stats.ms).toBeLessThan(15000);
  });

  it('is open-air wind away from the buildings', () => {
    const y = at(-40, 3, 20);
    expect(y.h).toBeCloseTo(profile(3, factory.wind.shear), 1);
    expect(y.v.z).toBeLessThan(0); // towards the north
  });

  it('is still air inside the halls and the gallery', () => {
    expect(at(-70, 4, -80).h).toBeLessThan(0.05);
    expect(at(40, 6, -96).h).toBeLessThan(0.05);
    expect(at(-10, 9.5, -96).h).toBeLessThan(0.1);
    expect(at(-70, 4, -80).sig).toBe(0);
  });

  it('is sheltered and gusty behind a building, faster over its roof', () => {
    const open = at(-40, 3, 20);
    const lee = at(-65, 3, -118); // just north of hall A
    expect(lee.h).toBeLessThan(open.h * 0.4);
    expect(lee.sig).toBeGreaterThan(open.sig * 2);
    expect(at(-65, 17, -80).h).toBeGreaterThan(profile(17, factory.wind.shear));
    // stagnant in front of the windward wall
    expect(at(-65, 3, -46).h).toBeLessThan(open.h * 0.4);
  });

  it('round-trips through a worker message', () => {
    const g = WindGrid.fromMessage(grid.toMessage());
    const a = new Vector3(), b = new Vector3();
    grid.sample(10, 5, -20, a);
    g.sample(10, 5, -20, b);
    expect(b.distanceTo(a)).toBe(0);
  });
});

describe('the quad in the wind', () => {
  const model = () => {
    const m = new WindModel();
    configureWind(m, { speed: 6, from: 270, shear: 0.14, turbulence: 0 }, []); // from the west: towards +X
    return m;
  };

  it('drifts downwind with the controls held level', () => {
    const q = new Quad({ turbulence: 0, battery: false });
    q.wind = model();
    q.reset(new Vector3(0, 10, 0), 0);
    q.armed = true;
    for (let i = 0; i < 3000; i++) q.step(0.001, q.throttleForThrust(q.mass * 9.81), new Vector3(), null);
    expect(q.vel.x).toBeGreaterThan(1.5); // carried towards +X
    expect(q.pos.x).toBeGreaterThan(1.5);
    expect(Math.abs(q.vel.z)).toBeLessThan(0.3);
  });

  it('feels no wind indoors, even before the grid is solved', () => {
    const m = model();
    m.indoor = indoorZones(factory);
    m.update(new Vector3(-70, 4, -80), 0, 0.01);
    expect(m.total.length()).toBe(0);
    m.update(new Vector3(-40, 4, 20), 0, 0.01);
    expect(m.total.x).toBeGreaterThan(3);
  });

  it('gusts scale with the turbulence and have about the right spread', () => {
    const m = model();
    m.turbulence = 0.2;
    const p = new Vector3(0, 10, 0);
    let s = 0, s2 = 0, n = 0;
    for (let i = 0; i < 200000; i++) {
      m.update(p, 6, 0.01);
      s += m.gust.x;
      s2 += m.gust.x ** 2;
      n++;
    }
    const sd = Math.sqrt(s2 / n - (s / n) ** 2);
    expect(sd).toBeGreaterThan(0.2 * 6 * 0.6);
    expect(sd).toBeLessThan(0.2 * 6 * 1.4);
  });
});
