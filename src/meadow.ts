import * as THREE from 'three';
import type { Course } from './courses';
import { boxCollider, type CollisionWorld, cylCollider, sphereCollider } from './collision';
import { sceneryFootprints, type SceneryItem } from './scenery';
import { Batch } from './geometry';
import { racingLine } from './landscape';
import { seededRng } from './rng';
import type { Terrain } from './terrain';

const wood = 0x784128, trim = 0xffebc3, red = 0xb03626;

/** The mill's four fixed sails face the start field. */
function mill(b: Batch, collision: CollisionWorld) {
  const x = 32, z = -29;
  b.bandedCylinder(x, z, 3.8, 0, 16, 0xe8d5a7, [[.81, 1.19, wood], [10.21, 10.59, wood], [15.61, 15.99, wood]]);
  for (let i = 0; i < 12; i++) {
    const a = i * Math.PI / 6;
    const dx = Math.sin(a), dz = Math.cos(a);
    if (i % 2 === 0) {
      for (const y of [4.5, 8.5]) {
        b.box(x + dx * 3.8, y, z + dz * 3.8, 1.3, 2, .2, trim, a);
        b.box(x + dx * 3.9, y, z + dz * 3.9, 1, 1.7, .1, 0x294155, a);
        b.box(x + dx * 4, y, z + dz * 4, 1.1, .1, .1, trim, a);
      }
    }
  }
  for (let i = 0; i < 6; i++) b.cylinder(x, 16.28 + i * .5, z, 4 - i * .57, .56, red);
  // Mount the rotor diagonally so the whole silhouette is readable from the pad.
  const yaw = -.94, co = Math.cos(yaw), si = Math.sin(yaw);
  b.beam(x + si * 3, 13, z + co * 3, x + si * 5.2, 13, z + co * 5.2, .84, wood);
  for (let i = 0; i < 4; i++) {
    const a = .52 + i * Math.PI / 2, dx = Math.cos(a), dy = Math.sin(a);
    const sail = (r: number, offset: number, w: number, h: number, depth: number, color: number) =>
      b.box(
        x + co * (r * dx - offset * dy) + si * depth,
        13 + r * dy + offset * dx,
        z - si * (r * dx - offset * dy) + co * depth,
        w,
        h,
        .16,
        color,
        yaw,
        0,
        a,
      );
    sail(5.03, 0, 9.54, .29, 4.65, wood);
    sail(6.4, 1, 6.6, 1.85, 4.56, trim);
    sail(6.4, 1.95, 6.8, .14, 4.7, wood);
    for (let r = 3.1; r < 10; r += 1.1) sail(r, 1, .12, 2.2, 4.82, wood);
    for (let r = .3; r < 10; r += .45) {
      const offset = r < 3 ? 0 : 1, u = r * dx - offset * dy;
      collision.add(
        boxCollider(
          new THREE.Vector3(x + co * u + si * 4.6, 13 + r * dy + offset * dx, z - si * u + co * 4.6),
          new THREE.Vector3(.25 + Math.abs(dy) * offset, .25 + Math.abs(dx) * offset, .14),
          yaw,
        ),
      );
    }
  }
}

function farm(b: Batch, items: SceneryItem[], collision: CollisionWorld) {
  mill(b, collision);
  for (const it of items) {
    if (it.kind === 'cyl') {
      if (it.mat === 'hay') {
        b.bandedCylinder(it.x, it.z, it.r, it.y0, it.y1, 0xe9b54a, [
          [it.y0 + .2225, it.y0 + .2975, 0x9d702d],
          [it.y1 - .2975, it.y1 - .2225, 0x9d702d],
        ]);
      }
      continue;
    }
    const { x, y0, z, w, h, d, yaw } = it;
    if (it.mat === 'timber' && d < .2) {
      const n = Math.ceil(w / 3.2);
      for (let i = 0; i <= n; i++) {
        const t = (i / n - .5) * w;
        b.box(x + t * Math.cos(yaw), y0 + h / 2, z - t * Math.sin(yaw), .2, h, .2, wood, yaw);
      }
      for (const y of [.43, .88]) b.box(x, y0 + y * h, z, w, .14, d, 0xbe8950, yaw);
    } else if (it.mat === 'barn' || (y0 === 0 && h > Math.max(w, d))) {
      // Both ends of the barn walls and upright posts are already enclosed.
      b.postSection(x, h / 2, z, w, h, it.mat === 'barn' ? red : wood, yaw, d);
    } else {
      b.box(x, y0 + h / 2, z, w, h, d, wood, yaw);
    }
  }
  // Pitched roof, gable boards, truss webs and raised battens on both walls.
  const pitch = .36, roofY = 8.76, gableBase = 7.32;
  for (const x of [37.8, 64.2]) b.box(x, 6.74, -72, .55, .48, 16, trim);
  b.box(51, roofY + 4.3 * Math.tan(pitch) + .06, -72, 27.66, .22, .42, 0x364857);
  for (const k of [-1, 1]) {
    b.box(51, roofY, -72 + k * 4.3, 27.6, .24, 9.06, 0x364857, 0, k * pitch);
    b.box(51, 7.05, -72 + k * 8.6, 27.8, .38, .3, trim);
    for (let i = 0; i < 16; i++) {
      // Fit the outer (lower) edge of every board under the roof skin.
      const h = roofY + (4.3 - .5 * (i + 1)) * Math.tan(pitch) - gableBase;
      const y = gableBase + h / 2, z = -72 + k * (.25 + .5 * i);
      b.box(51, y, z, 26.4, h, .5, i % 2 ? red : 0x993222);
      collision.add(boxCollider(new THREE.Vector3(51, y, z), new THREE.Vector3(13.2, h / 2, .25)));
    }
    for (let x = 38; x <= 64; x++) b.box(x, 3.47, -72 + k * 7.85, .1, 6.9, .12, 0x8e3023);
    for (const x of [37.8, 64.2]) {
      b.postSection(x, 3.4, -72 + k * 7.25, .38, 6.8, trim, 0, .7);
      b.beam(x, 7, -72 + k * 8.6, x, 10.28, -72 + k * .1, .36, trim);
    }
    for (const x of [38, 44.5, 51, 57.5, 64]) b.beam(x, 4.3, -72 + k * 7.2, x, 6.6, -72 + k * 4.9, .26, 0xc68a53);
    for (const x of [47, 56, 76, 85]) {
      for (const sign of [-1, 1]) {
        b.beam(x + .18 * sign, 2.32, -8 + 2 * k, x + 2.5 * sign, 5.12, -8 + 2 * k, .38, 0xa67042);
      }
    }
  }
  for (let x = 46; x < 86; x += .65) b.box(x, 5.52, -8, .57, .12, 5.9, 0xc28b55);
}

/** A small fan of actual blades per tuft. No alpha-blended cards or per-blade draws. */
function pasture(root: THREE.Group, nearLine: (x: number, z: number, r: number) => boolean) {
  const random = seededRng(56);
  const geo = new THREE.BufferGeometry(), pos: number[] = [], colors: number[] = [];
  for (let i = 0; i < 7; i++) {
    const a = i * 2.4, x = Math.sin(a), z = Math.cos(a);
    pos.push(.45 * x - .16 * z, 0, .45 * z + .16 * x, .45 * x + .16 * z, 0, .45 * z - .16 * x, .93 * x, .5 + random(), .93 * z);
    colors.push(.26, .4, .16, .26, .4, .16, 1, 1, .78);
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const clusters = 360;
  const tufts = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), clusters * 7);
  const matrix = new THREE.Matrix4(), color = new THREE.Color();
  let count = 0;
  for (let i = 0; i < clusters; i++) {
    const x = random() * 176 - 55, z = random() * 164 - 96;
    if (nearLine(x, z, 5) || (x > 34 && x < 65 && z > -84 && z < -64)) continue;
    for (let j = 0; j < 7; j++) {
      const size = .14 + random() * .38;
      tufts.setMatrixAt(count, matrix.makeScale(size, size, size).setPosition(x + random() * 4, 0, z + random() * 4));
      tufts.setColorAt(count++, color.setHex(random() < .3 ? 0xd2bc54 : 0x98b840));
    }
  }
  tufts.count = count;
  root.add(tufts);
}

export function addMeadow(
  root: THREE.Group,
  solids: Batch,
  course: Course,
  items: SceneryItem[],
  collision: CollisionWorld,
  terrain: Terrain,
) {
  farm(solids, items, collision);
  const line = racingLine(course).getPoints(180);
  const nearLine = (x: number, z: number, r: number) => line.some((p) => (x - p.x) ** 2 + (z - p.z) ** 2 < r * r);
  pasture(root, nearLine);
  const rnd = seededRng(401), obstacles = sceneryFootprints(items);
  const woods = new Batch();
  const leaves = [0x527e38, 0x688e39, 0x397144, 0x97ad37, 0x437c49, 0x9aab42];
  for (let i = 0; i < 460; i++) {
    const x = rnd() * 314 - 134, z = rnd() * 284 - 164;
    if (
      Math.hypot(x - 32, z + 29) < 15 || nearLine(x, z, 9) || Math.hypot(x - course.start.x, z - course.start.z) < 17 ||
      obstacles.some(([ox, oz, r]) => (x - ox) ** 2 + (z - oz) ** 2 < r * r)
    ) continue;
    const y = terrain.heightAt(x, z), r = 1.7 + rnd() * 2.7, h = 2.3 + rnd() * 3;
    const tint = leaves[Math.floor(rnd() * leaves.length)];
    const near = Math.hypot(x - 23, z + 12) < 112;
    const b = near ? solids : woods;
    b.beam(x, y - .45, z, x, y + h + 1, z, r * .21, 0x69432b);
    b.clump(x, y + h + r * .65, z, r, r * 1.15, r, tint, !near);
    collision.add(cylCollider(x, z, y, y + h, r * .12));
    collision.add(sphereCollider(new THREE.Vector3(x, y + h + r * .65, z), r));
    if (near) {
      for (let j = 0; j < 3; j++) {
        const a = x + j * 2.1, dx = Math.sin(a) * r * .7, dz = Math.cos(a) * r * .7;
        b.beam(x, y + h * .6, z, x + dx, y + h + .35, z + dz, .16, 0x6e4931);
        b.clump(x + dx, y + h + rnd(), z + dz, .68 * r, .7 * r, .65 * r, tint, true);
      }
    }
    obstacles.push([x, z, r * 1.5]);
  }
  // Tree groups up the foothills give the distant terrain a scale reference.
  for (let i = 0; i < 420; i++) {
    const a = rnd() * Math.PI * 2, d = 180 + rnd() * 270;
    const x = Math.sin(a) * d, z = Math.cos(a) * d;
    const r = 4 + rnd() * 7;
    woods.clump(x, terrain.heightAt(x, z) + 2, z, r, r, r, rnd() > .5 ? 0x3a6c49 : 0x477446, true);
  }
  woods.build(root, false);
}
