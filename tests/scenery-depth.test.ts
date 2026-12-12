import { describe, expect, it } from 'vitest';
import { Box3, Group, InstancedMesh, Mesh, Raycaster, Vector3 } from 'three';
import { COURSES } from '../src/courses';
import { Batch } from '../src/geometry';
import { BAR, BOARD, gateToWorld } from '../src/track';
import { WindModel } from '../src/wind';
import { renderedWorld } from './renderedWorld';

type Face = { points: Vector3[]; bounds: Box3 };

// For coplanar faces with the same winding, each edge points outwards when
// crossed with the face normal. Sharing an edge or a vertex is fine.
function separated(a: Face, b: Face, normal: Vector3) {
  const axis = new Vector3();
  for (let i = 0; i < 3; i++) {
    const p = a.points[i];
    axis.subVectors(a.points[(i + 1) % 3], p).cross(normal).normalize();
    if (b.points.every((q) => q.dot(axis) >= p.dot(axis) - .00005)) return true;
  }
  return false;
}

function checkSurfaces(root: Group) {
  const planes = new Map<string, Face[]>();
  root.updateMatrixWorld(true);
  root.traverse((mesh) => {
    // The sky has no depth writes. The grass uses instanced blades in local space.
    if (!(mesh instanceof Mesh) || mesh instanceof InstancedMesh || !mesh.material.depthWrite) return;
    const { index, attributes: { position } } = mesh.geometry;
    const point = (i: number) => new Vector3().fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(mesh.matrixWorld);
    const edge = new Vector3(), normal = new Vector3();
    for (let i = 0; i < (index?.count ?? position.count); i += 3) {
      const points = [point(i), point(i + 1), point(i + 2)];
      const [a, b, c] = points;
      normal.subVectors(b, a).cross(edge.subVectors(c, a));
      if (normal.lengthSq() < 1e-11) continue;
      normal.normalize();
      const distance = normal.dot(a);
      const key = [normal.x, normal.y, normal.z, distance].map((v) => Math.round(500 * v)).join(',');
      const candidates = planes.get(key) ?? [];
      const face = { points, bounds: new Box3().setFromPoints(points) };
      for (const other of candidates) {
        if (!face.bounds.intersectsBox(other.bounds)) continue;
        if (other.points.some((p) => Math.abs(normal.dot(p) - distance) > .00005)) continue;
        if (separated(face, other, normal) || separated(other, face, normal)) continue;
        const where = face.bounds.intersect(other.bounds).getCenter(new Vector3());
        throw new Error('Overlapping scenery faces near ' + where.toArray().join(', '));
      }
      candidates.push(face);
      planes.set(key, candidates);
    }
  });
}

describe('scenery depth', () => {
  it.each(COURSES)('has no overlapping coplanar scenery faces in $id', (course) => {
    const world = renderedWorld(course);
    const wind = new WindModel();
    for (const sock of world.windsocks) sock.update(wind, 0);
    checkSurfaces(world.root);
  });

  it.each(COURSES)('matches the visible obstacles and gaps in $id', (course) => {
    const { collision, gates, root } = renderedWorld(course);
    root.updateMatrixWorld(true);
    function check(point: Vector3, direction: Vector3, solid: boolean) {
      collision.broadphase(point, 3);
      const ray = new Raycaster(point.clone().addScaledVector(direction, .45), direction.clone().negate(), 0, .9);
      expect(ray.intersectObject(root).length > 0, 'mesh at ' + point.toArray()).toBe(solid);
      expect(collision.query(point, .08, new Vector3()) > 0, 'collision at ' + point.toArray()).toBe(solid);
    }
    for (const g of gates) {
      const n = new Vector3(g.sin, 0, g.cos);
      check(gateToWorld(g, 0, g.halfH + BAR + BOARD.size / 2, BOARD.depth / 2), n, true);
      check(g.center, n, false);
    }
    if (course.id === 'meadow') {
      const n = new Vector3(Math.sin(.8), 0, Math.cos(.8));
      const fence = (y: number) => new Vector3(-5 + 1.5 * n.z, y, -60 - 1.5 * n.x);
      check(fence(.3), n, false);
      check(fence(.559), n, true);
      check(fence(.852), n, false);
      check(new Vector3(-5, .3, -60), n, true);
    }
    if (course.id === 'factory') {
      const n = new Vector3(0, 0, 1);
      check(new Vector3(-135, 6, -172 + 6.8), n, true);
      check(new Vector3(-141, 6, -191 + 2.6), n, true);
      check(new Vector3(92, 6, -100 + 2.6), n, true);
    }
    if (course.id === 'city') {
      const up = new Vector3(0, 1, 0);
      check(new Vector3(-36, 7, -8), up.clone().negate(), true);
      check(new Vector3(36, 8, -8), up, true);
      check(new Vector3(0, 7.5, -69), up, true);
      check(new Vector3(0, 10, -69), up, false);
    }
    if (course.id === 'stream') {
      const south = new Vector3(0, 0, 1);
      check(new Vector3(-12, 9.1, -6), new Vector3(0, 1, 0), true);
      check(new Vector3(-12, 5, -6), south, false);
      check(new Vector3(48, 18, -44), new Vector3(0, 1, 0), true);
      check(new Vector3(48, 18.6, -44), south, false);
    }
  });

  it('keeps chimney paint on the same single wall as the rest of the stack', () => {
    const batch = new Batch();
    batch.bandedCylinder(0, 0, 2.6, 0, 50, 0xd74723, [[19.6, 24.4, 0xe5e2cc]]);
    const mesh = batch.build(new Group());
    for (const y of [19.57, 19.63, 22, 24.37, 24.43]) {
      const ray = new Raycaster(new Vector3(.17, y, 10), new Vector3(0, 0, -1));
      const hits = ray.intersectObject(mesh);
      expect(hits).toHaveLength(1);
      const green = mesh.geometry.attributes.color.getY(hits[0].face!.a);
      expect(green > .5).toBe(y > 19.6 && y < 24.4);
    }
  });
});
