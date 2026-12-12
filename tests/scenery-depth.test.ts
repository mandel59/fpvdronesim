import { afterEach, describe, expect, it, vi } from 'vitest';
import { Box3, Group, InstancedMesh, Mesh, Raycaster, Scene, Vector3 } from 'three';
import { COURSES } from '../src/courses';
import { Batch } from '../src/geometry';
import { DEFAULT_GATE_SIZE } from '../src/track';
import { WindModel } from '../src/wind';
import { buildWorld, disposeWorld } from '../src/world';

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
  afterEach(() => vi.unstubAllGlobals());

  it.each(COURSES)('has no overlapping coplanar scenery faces in $id', (course) => {
    // Texture painting needs a 2D context, but the geometry is independent of its pixels.
    const noop = () => {};
    const ctx = {
      scale: noop, translate: noop, rotate: noop, save: noop, restore: noop,
      beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop, arc: noop,
      fill: noop, stroke: noop, fillRect: noop, fillText: noop,
    };
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
    const scene = new Scene();
    const world = buildWorld(scene, course, DEFAULT_GATE_SIZE);
    const wind = new WindModel();
    for (const sock of world.windsocks) sock.update(wind, 0);
    try {
      checkSurfaces(world.root);
    } finally {
      disposeWorld(scene, world);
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
