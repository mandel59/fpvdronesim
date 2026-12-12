import { describe, expect, it } from 'vitest';
import { Group, Raycaster, Vector3 } from 'three';
import { avenues, blocks, branch, carPark, cityBuildings, footway, onFootway, skyline, streets, surfaceParking } from '../src/cityPlan';
import { courseById } from '../src/courses';
import { Batch } from '../src/geometry';
import { addStreets, lamps } from '../src/streets';

describe('night city plan', () => {
  const buildings = cityBuildings().filter(b => b.mat !== 'deck');
  it('fits the parking bays and drive in a vacant plot behind the footway', () => {
    const { block, west, east, north, south, entry, bayWidth, start, count, depth, rows } = surfaceParking;
    expect(west - block.west).toBeCloseTo(footway);
    expect(north - block.north).toBeCloseTo(footway);
    for (const b of buildings) {
      expect(b.x+b.w/2 <= west || b.x-b.w/2 >= east || b.z+b.d/2 <= north || b.z-b.d/2 >= south).toBe(true);
    }
    expect(rows[1].z - rows[0].z - depth).toBeGreaterThan(6);
    expect(entry.x - entry.width/2).toBeGreaterThan(start + count*bayWidth);
    expect(entry.x + entry.width/2).toBeLessThan(east);
    expect(lamps.some(l => Math.abs(l.x-entry.x) < entry.width/2+.2 && l.z >= block.north && l.z < north)).toBe(false);
  });

  it('moves all four kerbside cars into marked bays with clear access from the north', () => {
    const detail = new Batch();
    addStreets(detail, new Batch());
    const mesh = detail.build(new Group());
    const height = (x: number, z: number) =>
      new Raycaster(new Vector3(x, 2.5, z), new Vector3(0,-1,0)).intersectObject(mesh)[0]?.point.y ?? 0;
    for (const x of [-36, 36]) {
      expect(height(x-7.11, -29)).toBe(0);
      expect(height(x+7.11, -19)).toBe(0);
    }
    const { start, count, bayWidth, entry, rows, block } = surfaceParking;
    const aisle = (rows[0].z + rows[1].z)/2;
    expect(height(entry.x, block.north+.5)).toBeLessThan(.06);
    for (let z = block.north; z < aisle; z += .5) expect(height(entry.x, z)).toBeLessThan(.21);
    expect(rows.reduce((sum, r) => sum + r.cars.size, 0)).toBe(4);
    for (const { z, cars } of rows) for (const bay of cars.keys()) {
      expect(bay).toBeLessThan(count);
      const x = start + (bay+.5)*bayWidth;
      expect(height(x, z)).toBeGreaterThan(1.6);
      expect(height(x, aisle)).toBeCloseTo(.18);
    }
  });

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
