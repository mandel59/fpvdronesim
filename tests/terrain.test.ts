import { describe, expect, it } from 'vitest';
import { Mesh, Raycaster, Triangle, Vector3 } from 'three';
import { canyonGeometry } from '../src/rocks';
import { CollisionWorld } from '../src/collision';
import { COURSES } from '../src/courses';
import { EARTH_RADIUS, horizonDip, noiseField, QUAY_Z, Terrain } from '../src/terrain';

describe('world horizon', () => {
  it('keeps the tangent ray perpendicular to the Earth radius from pad to high altitude', () => {
    expect(horizonDip(-1)).toBe(0);
    let last = 0;
    for (const height of [.04, 10, 200, 1500, 20000]) {
      const dip = horizonDip(height);
      expect(dip).toBeGreaterThan(last);
      expect(Math.sqrt(1 - dip * dip) * (EARTH_RADIUS + height)).toBeCloseTo(EARTH_RADIUS, 6);
      last = dip;
    }
  });

  it('wraps cloud noise continuously across tile boundaries', () => {
    const noise = noiseField(85);
    for (const size of [4, 8, 32, 128]) {
      expect(noise(-.21, 3.5, size)).toBeCloseTo(noise(size - .21, size + 3.5, size), 9);
    }
  });
});

describe('sandstone contacts', () => {
  it('uses the visible rock surface at the arch, shelves and slot', () => {
    const mesh = new Mesh(canyonGeometry());
    const world = new CollisionWorld();
    world.setSurface(mesh.geometry);
    const point = new Vector3(), normal = new Vector3();
    for (
      const [x, y, z, dx, dy, dz] of [
        [-57, 2, -42, 0, 1, 0], // under the arch
        [-63, 8, -63, 0, -1, 0],
        [-4, 11, -90, 0, -1, 0], // both shelves
        [29, 3, -40, -1, 0, 0],
        [29, 3, -40, 1, 0, 0], // both sides of the bend
        [25, 1, -14, 0, 1, 0], // chockstone
      ]
    ) {
      const ray = new Raycaster(new Vector3(x, y, z), new Vector3(dx, dy, dz));
      const [hit] = ray.intersectObject(mesh);
      expect(hit.distance).toBeGreaterThan(2);
      expect(hit.distance).toBeLessThan(15);
      // The centre ray through the arch hits a shared edge. Test the face
      // interior, where the surface has a unique contact normal.
      const { a, b, c, normal: outward } = hit.face!;
      const face = new Triangle().setFromAttributeAndIndices(mesh.geometry.attributes.position, a, b, c);
      const center = face.getMidpoint(new Vector3());
      world.broadphase(center, 1);
      point.copy(center).addScaledVector(outward, .12);
      expect(world.query(point, .04, normal)).toBe(0);
      point.copy(center).addScaledVector(outward, .02);
      expect(world.query(point, .04, normal)).toBeCloseTo(.02, 4);
      expect(normal.dot(outward)).toBeCloseTo(1, 4);
    }
  });
});

describe('course terrain', () => {
  it.each(COURSES)('leaves the $id course, start and pilot on level ground', (course) => {
    const terrain = new Terrain(course.scenery);
    for (const p of [...course.gates, course.start, course.pilot]) expect(terrain.heightAt(p.x, p.z)).toBe(0);
    if (course.scenery === 'factory') {
      for (const x of [-810, 0, 467]) for (const z of [QUAY_Z, 105, 600]) expect(terrain.heightAt(x, z)).toBe(0);
    }
  });

  it.each(COURSES)('collides on the same sloped triangles drawn around $id', (course) => {
    const terrain = new Terrain(course.scenery);
    const geometry = terrain.geometry;
    const world = new CollisionWorld(terrain);
    const a = new Vector3(), b = new Vector3(), c = new Vector3(), normal = new Vector3();
    const index = geometry.index!.array;
    let hits = 0;
    for (let i = 0; i < index.length; i += 3 * 43) {
      a.fromBufferAttribute(geometry.attributes.position, index[i]);
      b.fromBufferAttribute(geometry.attributes.position, index[i + 1]);
      c.fromBufferAttribute(geometry.attributes.position, index[i + 2]);
      const p = a.clone().add(b).add(c).multiplyScalar(1 / 3);
      if (p.y < 1) continue;
      const face = b.sub(a).cross(c.sub(a)).normalize();
      expect(world.query(p, .04, normal)).toBeCloseTo(.04, 5);
      expect(normal.dot(face)).toBeCloseTo(1, 6);
      expect(world.query(p.addScaledVector(face, .05), .04, normal)).toBe(0);
      hits++;
    }
    expect(hits).toBeGreaterThan(20);
  });
});
