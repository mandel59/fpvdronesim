import * as THREE from 'three';
import { seededRng } from './rng';

const cube = new THREE.BoxGeometry();
// Only the four vertical faces. Adjacent sections of a post share an edge, with no internal caps.
const openPost = new THREE.BoxGeometry();
openPost.setIndex(Array.from(openPost.index!.array).filter((i) => openPost.attributes.normal.getY(i) === 0));
const pin = new THREE.CylinderGeometry(1, 1, 1, 6);
const pipe = new THREE.CylinderGeometry(1, 1, 1, 10);
const drum = new THREE.CylinderGeometry(1, 1, 1, 22);
const crown = new THREE.DodecahedronGeometry(1);
const stone = new THREE.IcosahedronGeometry(1);
const unit = new THREE.Vector3(0, 1, 0);

/** Indexed, vertex-coloured static scenery. Transform the reusable primitives straight
 * into one set of buffers instead of cloning geometry or creating a material per colour. */
export class Batch {
  private positions: number[] = [];
  private normals: number[] = [];
  private colors: number[] = [];
  private indices: number[] = [];
  private readonly rot = new THREE.Quaternion();
  private readonly euler = new THREE.Euler();
  private readonly pos = new THREE.Vector3();
  private readonly scale = new THREE.Vector3();
  private readonly v = new THREE.Vector3();
  private readonly color = new THREE.Color();

  get count() {
    return this.positions.length / 3;
  }

  private append(shape: THREE.BufferGeometry, tint: number, shading = 0) {
    const p = shape.attributes.position, n = shape.attributes.normal;
    const start = this.count;
    this.color.setHex(tint);
    for (let i = 0; i < p.count; i++) {
      const v = this.v.fromBufferAttribute(p, i).multiply(this.scale).applyQuaternion(this.rot).add(this.pos);
      this.positions.push(v.x, v.y, v.z);
      const light = 1 + shading * p.getY(i);
      this.colors.push(this.color.r * light, this.color.g * light, this.color.b * light);
      v.fromBufferAttribute(n, i).divide(this.scale).normalize().applyQuaternion(this.rot);
      this.normals.push(v.x, v.y, v.z);
    }
    if (shape.index) { for (const i of shape.index.array) this.indices.push(start + i); }
    else for (let i = 0; i < p.count; i++) this.indices.push(start + i);
  }

  box(x: number, y: number, z: number, w: number, h: number, d: number, tint: number, yaw = 0, pitch = 0, roll = 0) {
    this.rot.setFromEuler(this.euler.set(pitch, yaw, roll, 'YXZ'));
    this.pos.set(x, y, z);
    this.scale.set(w, h, d);
    this.append(cube, tint, 0.24);
  }

  postSection(x: number, y: number, z: number, width: number, height: number, tint: number, yaw: number) {
    this.rot.setFromAxisAngle(unit, yaw);
    this.pos.set(x, y, z);
    this.scale.set(width, height, width);
    this.append(openPost, tint, 0.24);
  }

  cylinder(x: number, y: number, z: number, r: number, h: number, tint: number, pitch = 0, roll = 0) {
    this.rot.setFromEuler(this.euler.set(pitch, 0, roll));
    this.pos.set(x, y, z);
    this.scale.set(r, h, r);
    this.append(r > 1.6 ? drum : r < .32 ? pin : pipe, tint, 0.22);
  }

  beam(x: number, y: number, z: number, x2: number, y2: number, z2: number, width: number, tint: number) {
    const delta = this.v.set(x2 - x, y2 - y, z2 - z);
    this.scale.set(width, delta.length(), width);
    this.rot.setFromUnitVectors(unit, delta.normalize());
    this.pos.set((x + x2) / 2, (y + y2) / 2, (z + z2) / 2);
    this.append(cube, tint);
  }

  clump(x: number, y: number, z: number, rx: number, ry: number, rz: number, tint: number, coarse = false) {
    this.rot.setFromEuler(this.euler.set(0, x + z, 0));
    this.pos.set(x, y, z);
    this.scale.set(rx, ry, rz);
    this.append(coarse ? stone : crown, tint, 0.42);
  }

  /** Small variations in albedo break up long flat walls without extra draws. */
  buildSolids(root: THREE.Object3D, industrial: boolean) {
    const random = seededRng(827);
    const size = 256;
    const pixels = new Uint8Array(size * size * 4);
    for (let x = 0; x < size; x++) {
      const seam = industrial && x % 16 < 2;
      const grime = 12 * random() + (seam ? 36 : 0);
      for (let y = 0; y < size; y++) {
        const i = (x + y * size) * 4;
        const level = 255 - grime * (.7 + .3 * Math.cos(y * .0245)) - random() * 18;
        pixels[i] = pixels[i + 1] = pixels[i + 2] = level;
        pixels[i + 3] = 255;
      }
    }
    const map = new THREE.DataTexture(pixels, size, size);
    map.generateMipmaps = true;
    map.magFilter = THREE.LinearFilter;
    map.minFilter = THREE.LinearMipmapLinearFilter;
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.needsUpdate = true;
    const uv = new Float32Array(this.count * 2);
    for (let i = 0; i < this.count; i++) {
      const x = this.positions[i * 3], y = this.positions[i * 3 + 1], z = this.positions[i * 3 + 2];
      const top = Math.abs(this.normals[i * 3 + 1]) > .7;
      uv[i * 2] = (Math.abs(this.normals[i * 3]) > .7 ? z : x) / 6;
      uv[i * 2 + 1] = (top ? z : y) / 6;
    }
    const mesh = this.build(root, true, new THREE.MeshLambertMaterial({ map, vertexColors: true }));
    mesh.geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  }

  build(root: THREE.Object3D, shadows = true, material: THREE.Material = new THREE.MeshLambertMaterial({ vertexColors: true })) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    geometry.setIndex(this.indices);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = shadows;
    mesh.receiveShadow = shadows;
    mesh.matrixAutoUpdate = false;
    root.add(mesh);
    return mesh;
  }
}
