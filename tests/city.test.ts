import { describe, expect, it } from 'vitest';
import { avenues, blocks, branch, carPark, cityBuildings, footway, onFootway, skyline, streets } from '../src/cityPlan';
import { courseById } from '../src/courses';
import { lamps } from '../src/streets';

describe('night city plan', () => {
  const buildings = cityBuildings().filter(b => b.mat !== 'deck');
  it('keeps every plot, including the skyline, off the roads and footways', () => {
    for (const b of [...buildings, ...skyline]) {
      const cross = b.z + b.d/2 > branch.start && b.z - b.d/2 < branch.end;
      for (const road of cross ? [...avenues, branch] : avenues) {
        expect(Math.abs(b.x - road.at) - b.w/2 - road.half).toBeGreaterThanOrEqual(footway - 1e-6);
      }
      for (const road of streets) {
        expect(Math.abs(b.z - road.at) - b.d/2 - road.half).toBeGreaterThanOrEqual(footway - 1e-6);
      }
    }
    for (const b of buildings) {
      expect(blocks.filter(p => b.x > p.west && b.x < p.east && b.z > p.north && b.z < p.south)).toHaveLength(1);
    }
  });

  it('lands both ends of each footbridge on opposite facades at the correct floor', () => {
    const decks = cityBuildings().filter(b => b.mat === 'deck');
    expect(decks).toHaveLength(2);
    for (const d of decks) for (const side of [-1, 1]) {
      const end = d.x + side*d.w/2;
      expect(buildings.some(b => Math.abs(b.x - side*b.w/2 - end) < 1e-6
        && Math.abs(b.z - d.z) + d.d/2 <= b.d/2 && b.h > d.y0 + d.h + 3)).toBe(true);
    }
  });

  it('puts the lamp bases on the pavement and the lights over the carriageway', () => {
    for (const l of lamps) {
      expect(onFootway(l.x, l.z)).toBe(true);
      expect(onFootway(l.x + l.dx, l.z + l.dz)).toBe(false);
    }
  });

  it('keeps street gates off the footway and the roof gate over the car park', () => {
    for (const gate of courseById('city').gates) {
      if (gate.base === carPark.h) {
        expect(Math.abs(gate.x - carPark.x)).toBeLessThan(carPark.w/2);
        expect(Math.abs(gate.z - carPark.z)).toBeLessThan(carPark.d/2);
      } else expect(onFootway(gate.x, gate.z), 'gate at ' + gate.x + ', ' + gate.z).toBe(false);
    }
  });
});
