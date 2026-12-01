import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CollisionWorld, cylCollider, sphereCollider } from './collision';
import { addSceneryColliders, FACTORY, sceneryFootprints, sceneryItems, WINDSOCK_POLE, windsockSpots, type SceneryMaterial } from './scenery';
import type { Gate } from './race';
import type { Course } from './courses';
import type { WindModel } from './wind';
import { addGateColliders, BAR, buildGates, courseStart, gateParts } from './track';

export interface World {
  course: Course;
  /** gate opening size it was built with (m) */
  gateSize: number;
  /** everything built for this course (removed by disposeWorld) */
  root: THREE.Group;
  collision: CollisionWorld;
  gates: Gate[];
  gateMeshes: THREE.MeshStandardMaterial[];
  start: { pos: THREE.Vector3; yaw: number };
  pilot: THREE.Vector3;
  sun: THREE.DirectionalLight;
  sky: Sky;
  sunDir: THREE.Vector3;
  /** windsock pivots (at the pole tops); the sock points along their local +X */
  windsocks: THREE.Object3D[];
}

/**
 * Collects static shapes and draws all those sharing a material as one merged mesh: hundreds of
 * boxes cost one draw call per material instead of one each (twice, with the shadow pass).
 */
class MeshBatch {
  private parts = new Map<THREE.Material, THREE.BufferGeometry[]>();
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly p = new THREE.Vector3();
  private readonly sc = new THREE.Vector3();

  /**
   * @param worldUV metres per texture repeat: texture coordinates from the world position (side
   *   faces get height as v), so rock strata run level and continuous across every block
   */
  constructor(private shadows: { cast: boolean; receive: boolean }, private worldUV = 0) {}

  /** Adds geo (copied) placed by a matrix. */
  addMatrix(geo: THREE.BufferGeometry, mat: THREE.Material, matrix: THREE.Matrix4): void {
    let list = this.parts.get(mat);
    if (!list) this.parts.set(mat, (list = []));
    // non-indexed copies so every shape merges with every other regardless of how it was built
    const g = (geo.index ? geo.toNonIndexed() : geo.clone()).applyMatrix4(matrix);
    for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal' && name !== 'uv') g.deleteAttribute(name);
    if (this.worldUV > 0) {
      const p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv, k = 1 / this.worldUV;
      for (let i = 0; i < p.count; i++) {
        const nx = Math.abs(n.getX(i)), ny = Math.abs(n.getY(i)), nz = Math.abs(n.getZ(i));
        if (ny > 0.7) uv.setXY(i, p.getX(i) * k, p.getZ(i) * k);
        else uv.setXY(i, (nx > nz ? p.getZ(i) : p.getX(i)) * k, p.getY(i) * k);
      }
    }
    list.push(g);
  }

  /** Adds geo at a position, rotation (x, y, z Euler) and scale. */
  add(geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1): void {
    this.q.setFromEuler(this.e.set(rx, ry, rz));
    this.addMatrix(geo, mat, this.m.compose(this.p.set(x, y, z), this.q, this.sc.set(sx, sy, sz)));
  }

  /** Builds one mesh per material into the scene. */
  flush(scene: THREE.Object3D): void {
    for (const [mat, list] of this.parts) {
      const merged = mergeGeometries(list, false);
      for (const g of list) g.dispose();
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = this.shadows.cast;
      mesh.receiveShadow = this.shadows.receive;
      mesh.matrixAutoUpdate = false;
      scene.add(mesh);
    }
    this.parts.clear();
  }
}

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function grassTexture(): THREE.CanvasTexture {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  g.fillStyle = '#4f7a35';
  g.fillRect(0, 0, size, size);
  const rnd = mulberry32(7);
  for (let i = 0; i < 26000; i++) {
    const x = rnd() * size, y = rnd() * size;
    const l = 30 + rnd() * 25;
    const h = 85 + rnd() * 30;
    g.fillStyle = `hsl(${h}, ${35 + rnd() * 20}%, ${l}%)`;
    g.fillRect(x, y, 1 + rnd() * 2, 1 + rnd() * 3);
  }
  for (let i = 0; i < 60; i++) {
    const x = rnd() * size, y = rnd() * size, r = 10 + rnd() * 40;
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(${rnd() < 0.5 ? '120,100,60' : '40,70,30'},0.18)`);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Concrete / asphalt yard: grey with speckle, stains and expansion joints. */
function pavedTexture(): THREE.CanvasTexture {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  g.fillStyle = '#76746f';
  g.fillRect(0, 0, size, size);
  const rnd = mulberry32(11);
  for (let i = 0; i < 30000; i++) {
    const l = 38 + rnd() * 20;
    g.fillStyle = `hsl(40, 4%, ${l}%)`;
    g.fillRect(rnd() * size, rnd() * size, 1 + rnd() * 1.5, 1 + rnd() * 1.5);
  }
  for (let i = 0; i < 40; i++) {
    const x = rnd() * size, y = rnd() * size, r = 8 + rnd() * 40;
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(${rnd() < 0.6 ? '40,38,36' : '150,145,135'},0.16)`);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // joints every quarter of the tile (the tile spans ~16 m, so slabs of ~4 m)
  g.strokeStyle = 'rgba(40,40,40,0.45)';
  g.lineWidth = 1.5;
  for (let k = 0; k <= 4; k++) {
    const p = (k * size) / 4;
    g.beginPath();
    g.moveTo(p, 0);
    g.lineTo(p, size);
    g.moveTo(0, p);
    g.lineTo(size, p);
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Red sandstone strata: level bands of colour (v = height), streaked along them. */
function strataTexture(): THREE.CanvasTexture {
  const W = 128, H = 512;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  const rnd = mulberry32(31);
  const tones = ['#b5563a', '#c8714a', '#a34a33', '#d39a6a', '#8c3f2c', '#bf6440', '#e0b088'];
  for (let y = 0; y < H; ) {
    const h = 6 + rnd() * 40;
    g.fillStyle = tones[Math.floor(rnd() * tones.length)];
    g.fillRect(0, y, W, h + 1);
    y += h;
  }
  for (let i = 0; i < 3000; i++) {
    const l = 25 + rnd() * 35;
    g.fillStyle = `hsla(${12 + rnd() * 16}, 45%, ${l}%, 0.35)`;
    g.fillRect(rnd() * W, rnd() * H, 2 + rnd() * 18, 1 + rnd() * 2);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Desert sand and grit with faint wind ripples. */
function sandTexture(): THREE.CanvasTexture {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  g.fillStyle = '#c08458';
  g.fillRect(0, 0, size, size);
  const rnd = mulberry32(13);
  for (let i = 0; i < 26000; i++) {
    g.fillStyle = `hsl(${18 + rnd() * 14}, ${35 + rnd() * 20}%, ${38 + rnd() * 22}%)`;
    g.fillRect(rnd() * size, rnd() * size, 1 + rnd() * 1.5, 1 + rnd() * 1.5);
  }
  g.strokeStyle = 'rgba(90,45,25,0.12)';
  g.lineWidth = 2;
  for (let y = 0; y < size; y += 10 + rnd() * 8) {
    g.beginPath();
    for (let x = 0; x <= size; x += 16) g.lineTo(x, y + Math.sin(x * 0.05 + y) * 3);
    g.stroke();
  }
  for (let i = 0; i < 50; i++) {
    const x = rnd() * size, y = rnd() * size, r = 10 + rnd() * 40;
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(${rnd() < 0.5 ? '120,60,35' : '220,170,120'},0.18)`);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Materials for the scenery data (scenery.ts). */
function sceneryMaterials(): Record<SceneryMaterial, THREE.Material> {
  const std = (color: number, roughness = 0.85, metalness = 0) => new THREE.MeshStandardMaterial({ color, roughness, metalness });
  const containers = [0x2f5fa3, 0xb33a2a, 0x3c8a4a, 0xd49a2a];
  return {
    concrete: std(0x9a9a94, 0.9),
    brick: std(0x8f6f55),
    roof: std(0x505860, 0.6),
    steel: std(0x6a7078, 0.5, 0.5),
    post: std(0x555a60, 0.6, 0.4),
    hall: std(0xb9bec4, 0.7, 0.2),
    hallTrim: std(0x3d6f9e, 0.6, 0.3),
    tank: std(0xd8d8d2, 0.5, 0.3),
    chimney: std(0xa04a3a, 0.9),
    pipe: std(0xc8a040, 0.5, 0.4),
    pallet: std(0x9a7a50, 0.95),
    machine: std(0x4f7d9c, 0.6, 0.3),
    rack: std(0xd06a28, 0.7, 0.3),
    gallery: std(0x8a929a, 0.7, 0.3),
    grating: std(0x707a70, 0.6, 0.5),
    forklift: std(0xe0b020, 0.6),
    rock: new THREE.MeshStandardMaterial({ map: strataTexture(), roughness: 0.95, flatShading: true }),
    container0: std(containers[0], 0.7, 0.3),
    container1: std(containers[1], 0.7, 0.3),
    container2: std(containers[2], 0.7, 0.3),
    container3: std(containers[3], 0.7, 0.3),
  };
}

const MEADOW_KEEP_OUT: [number, number, number][] = [
  [-60, -55, 22],
  [130, -30, 12],
  [-45, 45, 14],
  [17, -105, 12],
];

/** Where the factory's quay ends and the sea starts (z). */
const SEA_Z = 70;

/** Factory decoration without collision: sea, quay edge, road markings, hall floor and lights. */
function addFactoryDecor(scene: THREE.Object3D, rnd: () => number): void {
  // painted on the ground: drawn in front of it by depth offset rather than by height, which
  // z-fights in the distance; layer 2 (lines) goes over layer 1 (floors, stains)
  const flats = new MeshBatch({ cast: false, receive: true });
  const solids = new MeshBatch({ cast: true, receive: true });
  const glows = new MeshBatch({ cast: false, receive: false });
  const flatMats = new Map<string, THREE.MeshLambertMaterial>();
  const unitPlane = new THREE.PlaneGeometry(1, 1);
  const flat = (x: number, z: number, w: number, d: number, color: number, y = 0.006, yaw = 0, layer = 2, opacity = 1) => {
    const key = `${color}/${layer}/${opacity}`;
    let mat = flatMats.get(key);
    if (!mat) {
      mat = new THREE.MeshLambertMaterial({ color, polygonOffset: true, polygonOffsetFactor: -2 * layer, polygonOffsetUnits: -4 * layer });
      if (opacity < 1) (mat.transparent = true), (mat.opacity = opacity), (mat.depthWrite = false);
      flatMats.set(key, mat);
    }
    flats.add(unitPlane, mat, x, y, z, -Math.PI / 2, 0, yaw, w, d, 1);
  };
  // the sea beyond the quay
  const sea = new THREE.Mesh(
    new THREE.PlaneGeometry(4000, 2000),
    new THREE.MeshStandardMaterial({ color: 0x24506e, roughness: 0.25, metalness: 0.2 }),
  );
  sea.rotation.x = -Math.PI / 2;
  sea.position.set(0, 0, SEA_Z + 1000); // starts where the land plane ends
  scene.add(sea);
  flat(0, SEA_Z - 0.6, 4000, 1.2, 0xd8c040, 0.035); // quay edge stripe
  // bollards along the quay (low, decorative)
  const bollardMat = new THREE.MeshStandardMaterial({ color: 0x303438, roughness: 0.6, metalness: 0.4 });
  const bollard = new THREE.CylinderGeometry(0.25, 0.3, 0.6, 10);
  for (let x = -150; x <= 150; x += 15) solids.add(bollard, bollardMat, x, 0.3, SEA_Z - 2);
  const { A, B, galleryZ: gz, galleryRoof: gr, mezzanine: mz } = FACTORY;
  // painted floors in the halls, with yellow walkway lines
  flat((A.x0 + A.x1) / 2, (A.z0 + A.z1) / 2, A.x1 - A.x0 - 0.4, A.z1 - A.z0 - 0.4, 0x5d7f6a, 0.004, 0, 1);
  flat((B.x0 + B.x1) / 2, (B.z0 + B.z1) / 2, B.x1 - B.x0 - 0.4, B.z1 - B.z0 - 0.4, 0x8a8f86, 0.004, 0, 1);
  for (const x of [-78, -72]) flat(x, -64, 0.15, 28, 0xe0c030);
  flat(-66, -82, 64, 0.15, 0xe0c030);
  for (const z of [-99, -93]) flat(30, z, 40, 0.15, 0xe0c030);
  // yard roads: white lane edges and a few parking bays by the office
  for (const [x, z, w, d] of [[-62, -20, 0.2, 60], [-10, -36, 160, 0.2], [0, 22, 200, 0.2], [40, -60, 0.2, 20]] as const) flat(x, z, w, d, 0xe8e8e0);
  for (let i = 0; i < 8; i++) flat(-90 + i * 3, 46, 0.15, 5, 0xe8e8e0);
  // oil stains and patches
  for (let i = 0; i < 40; i++) {
    const x = (rnd() - 0.5) * 240, z = (rnd() - 0.5) * 160 - 30, w = 1 + rnd() * 4, d = 1 + rnd() * 3;
    flat(x, z, w, d, rnd() < 0.5 ? 0x4e4c48 : 0x6a6862, 0.005, rnd() * 3, 1, 0.5);
  }
  // light panels under the roofs and in the gallery
  const lamp = new THREE.MeshBasicMaterial({ color: 0xfff6dc });
  const panel = new THREE.BoxGeometry(3, 0.08, 0.5);
  const lampAt = (x: number, y: number, z: number) => glows.add(panel, lamp, x, y, z);
  for (let x = A.x0 + 8; x < A.x1 - 4; x += 12) for (const z of [-60, -72, -88, -102]) lampAt(x, A.h - 0.2, z);
  for (let x = mz.x0 + 4; x < mz.x1; x += 8) lampAt(x, A.h - 0.2, -96);
  for (let x = B.x0 + 8; x < B.x1 - 4; x += 12) for (const z of [-108, -96, -84, -74]) lampAt(x, B.h - 0.2, z);
  for (let x = A.x1 + 4; x < B.x0 - 2; x += 8) lampAt(x, gr - 0.1, gz);
  // the roofs keep the sun out, so the halls get their own (shadowless) lights; few of them, as
  // every light costs on every surface
  const bulb = (x: number, y: number, z: number, cd: number, range: number) => {
    const l = new THREE.PointLight(0xfff2dc, cd, range, 2);
    l.position.set(x, y, z);
    scene.add(l);
  };
  for (const x of [-85, -65, -45]) bulb(x, A.h - 1.5, -80, 260, 55);
  bulb((A.x1 + B.x0) / 2, gr - 0.6, gz, 60, 30);
  for (const x of [25, 55]) bulb(x, B.h - 1.5, -95, 220, 50);
  // crane hook under the bridge
  solids.add(new THREE.BoxGeometry(0.8, 0.8, 1.2), new THREE.MeshStandardMaterial({ color: 0xe0b020, roughness: 0.6 }), -66, 11.6, -62);
  flats.flush(scene);
  solids.flush(scene);
  glows.flush(scene);
}

function distToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax, dz = bz - az;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

/**
 * Builds the scene for a course: shared ground / sky / light, the course (start pad, gates, cones)
 * and its scenery set (only "meadow" so far: buildings, containers, a bando frame and trees that keep
 * clear of the course line).
 */
export function buildWorld(scene: THREE.Scene, renderer: THREE.WebGLRenderer, course: Course, gateSize: number): World {
  // everything of this course goes under one group, so switching courses can drop it in one go
  const root = new THREE.Group();
  root.name = 'world';
  scene.add(root);
  const collision = new CollisionWorld();
  const rnd = mulberry32(1234);

  // ---------------- sky, fog, light
  const sky = new Sky();
  sky.scale.setScalar(4000);
  const sunDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - 38), THREE.MathUtils.degToRad(140));
  const desert = course.scenery === 'canyon';
  const u = sky.material.uniforms;
  // the canyon: dry, dusty desert air (more haze, warmer)
  u.turbidity.value = desert ? 5 : 2.5;
  u.rayleigh.value = desert ? 0.9 : 1.2;
  u.mieCoefficient.value = desert ? 0.006 : 0.003;
  u.mieDirectionalG.value = 0.85;
  if (u.cloudCoverage) u.cloudCoverage.value = 0.25;
  if (u.cloudDensity) u.cloudDensity.value = 0.3;
  u.sunPosition.value.copy(sunDir);
  root.add(sky);
  scene.fog = desert ? new THREE.Fog(0xd9c2a2, 150, 1400) : new THREE.Fog(0xb8cbe0, 120, 1500);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.6;

  // sky light from above, light bounced off the ground from below (red sand bounces warm light)
  root.add(desert ? new THREE.HemisphereLight(0xf0e2d0, 0x8a5a3a, 1.3) : new THREE.HemisphereLight(0xcfe3ff, 0x4a5a3a, 1.4));
  const sun = new THREE.DirectionalLight(0xfff1dd, 3.2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = sc.bottom = -45;
  sc.right = sc.top = 45;
  sc.near = 1;
  sc.far = 400;
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.03;
  root.add(sun, sun.target);

  // ---------------- ground
  const paved = course.surface !== 'grass';
  const groundTex = course.surface === 'sand' ? sandTexture() : paved ? pavedTexture() : grassTexture();
  // the land ends at the quay where there is a sea, so the two never overlap (no z-fighting)
  const landEnd = course.scenery === 'factory' ? SEA_Z : 2000;
  const landDepth = landEnd + 2000;
  groundTex.repeat.set(paved ? 250 : 600, ((paved ? 250 : 600) * landDepth) / 4000);
  groundTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(4000, landDepth, 100, Math.max(1, Math.round((100 * landDepth) / 4000))),
    new THREE.MeshLambertMaterial({ map: groundTex }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.z = landEnd - landDepth / 2;
  ground.receiveShadow = true;
  root.add(ground);

  // start pad
  const start = courseStart(course);
  const pad = new THREE.Mesh(
    new THREE.CylinderGeometry(1.5, 1.5, 0.01, 32),
    new THREE.MeshLambertMaterial({ color: 0x333338 }),
  );
  pad.position.set(start.pos.x, 0.0, start.pos.z);
  pad.receiveShadow = true;
  root.add(pad);
  const padMark = new THREE.Mesh(new THREE.RingGeometry(0.9, 1.05, 32), new THREE.MeshBasicMaterial({ color: 0xffcc00 }));
  padMark.rotation.x = -Math.PI / 2;
  padMark.position.set(start.pos.x, 0.007, start.pos.z);
  root.add(padMark);

  // ---------------- gates
  const gates = buildGates(course, gateSize);
  addGateColliders(collision, gates);
  const gateMeshes: THREE.MeshStandardMaterial[] = [];
  const postMat = new THREE.MeshStandardMaterial({ color: 0x555a60, roughness: 0.6, metalness: 0.4 });
  const n = course.gates.length;
  // each gate's frame is one mesh (its own material lights up as the next gate); all legs are one
  const gateBatch = new MeshBatch({ cast: true, receive: false });
  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  const gm = new THREE.Matrix4(), lm = new THREE.Matrix4();
  gates.forEach((g, i) => {
    const mat = new THREE.MeshStandardMaterial({ color: i === 0 ? 0xffffff : 0xff6a00, roughness: 0.5, emissive: 0x000000 });
    gateMeshes.push(mat);
    gm.makeRotationY(g.yaw).setPosition(g.center);
    for (const p of gateParts(g)) {
      lm.makeScale(p.w, p.h, p.d).setPosition(p.x, p.y, 0).premultiply(gm);
      gateBatch.addMatrix(unitBox, p.leg ? postMat : mat, lm);
    }
    const plate = numberSprite(i + 1);
    plate.position.set(0, g.halfH + BAR + 0.45, 0).applyMatrix4(gm);
    root.add(plate);
  });
  gateBatch.flush(root);
  // ---------------- scenery: buildings & structures (data in scenery.ts, shared with the colliders)
  const items = sceneryItems(course);
  addSceneryColliders(collision, items);
  const mats = sceneryMaterials();
  const unitCyl = new THREE.CylinderGeometry(1, 1, 1, 24);
  const sceneryBatch = new MeshBatch({ cast: true, receive: true });
  const rockBatch = new MeshBatch({ cast: true, receive: true }, 24);
  for (const it of items) {
    const batch = it.mat === 'rock' ? rockBatch : sceneryBatch;
    if (it.kind === 'box') batch.add(unitBox, mats[it.mat], it.x, it.y0 + it.h / 2, it.z, 0, it.yaw, 0, it.w, it.h, it.d);
    else batch.add(unitCyl, mats[it.mat], it.x, (it.y0 + it.y1) / 2, it.z, 0, 0, 0, it.r, it.y1 - it.y0, it.r);
  }
  sceneryBatch.flush(root);
  rockBatch.flush(root);
  if (course.scenery === 'factory') addFactoryDecor(root, rnd);

  // ---------------- trees (instanced): a forest around the meadow, a few planted ones at the factory
  const trunks: THREE.Matrix4[] = [];
  const crowns: THREE.Matrix4[] = [];
  const crownColors: THREE.Color[] = [];
  // course line on the ground plan: trees and cones follow it
  const pts = course.gates.map((g) => [g.x, g.z]);
  const factory = course.scenery === 'factory';
  // keep-out circles for trees (the meadow keeps its hand-made ones so its forest stays as it was)
  const obstacles = factory ? sceneryFootprints(items) : MEADOW_KEEP_OUT;
  // (no trees in the desert canyon)
  const maxTrees = desert ? 0 : factory ? 40 : 420;
  let placed = 0;
  for (let tries = 0; tries < 4000 && placed < maxTrees; tries++) {
    const x = (rnd() - 0.5) * 420, z = (rnd() - 0.5) * 420;
    // the factory: trees only along the outer edge of the site (and not in the sea)
    if (factory && ((x > -140 && x < 145 && z > -140 && z < 55) || z > SEA_Z - 10)) continue;
    let ok = Math.hypot(x - start.pos.x, z - start.pos.z) > 14;
    for (let i = 0; ok && i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      if (distToSegment(x, z, a[0], a[1], b[0], b[1]) < 9) ok = false;
    }
    for (const [ox, oz, r] of obstacles) if (ok && Math.hypot(x - ox, z - oz) < r) ok = false;
    if (!ok) continue;
    placed++;
    const trunkH = 1.5 + rnd() * 2.5;
    const trunkR = 0.15 + rnd() * 0.2;
    const crownH = 4 + rnd() * 7;
    const crownR = 1.3 + rnd() * 2.2;
    trunks.push(new THREE.Matrix4().compose(new THREE.Vector3(x, trunkH / 2, z), new THREE.Quaternion(), new THREE.Vector3(trunkR, trunkH, trunkR)));
    crowns.push(
      new THREE.Matrix4().compose(
        new THREE.Vector3(x, trunkH + crownH / 2, z),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * 6),
        new THREE.Vector3(crownR, crownH, crownR),
      ),
    );
    crownColors.push(new THREE.Color().setHSL(0.27 + rnd() * 0.08, 0.45 + rnd() * 0.2, 0.18 + rnd() * 0.1));
    collision.add(cylCollider(x, z, 0, trunkH + crownH * 0.2, trunkR));
    collision.add(sphereCollider(new THREE.Vector3(x, trunkH + crownH * 0.28, z), crownR * 0.72));
    collision.add(sphereCollider(new THREE.Vector3(x, trunkH + crownH * 0.62, z), crownR * 0.38));
  }
  const trunkMesh = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(1, 1, 1, 7),
    new THREE.MeshStandardMaterial({ color: 0x5a4030, roughness: 1 }),
    trunks.length,
  );
  trunks.forEach((m, i) => trunkMesh.setMatrixAt(i, m));
  trunkMesh.castShadow = true;
  const crownGeo = new THREE.ConeGeometry(1, 1, 8, 1);
  const crownMesh = new THREE.InstancedMesh(crownGeo, new THREE.MeshStandardMaterial({ roughness: 0.95, flatShading: true }), crowns.length);
  crowns.forEach((m, i) => {
    crownMesh.setMatrixAt(i, m);
    crownMesh.setColorAt(i, crownColors[i]);
  });
  crownMesh.castShadow = true;
  crownMesh.receiveShadow = true;
  root.add(trunkMesh, crownMesh);

  // ---------------- distant hills (horizon reference)
  // (round hills; flat-topped red mesas around the canyon)
  const hillMat = new THREE.MeshStandardMaterial({ color: desert ? 0x9c5236 : factory ? 0x66745e : 0x5d7448, roughness: 1, flatShading: true });
  const hills = new MeshBatch({ cast: false, receive: false });
  const hillCone = desert ? new THREE.CylinderGeometry(0.72, 1, 1, 7, 1) : new THREE.ConeGeometry(1, 1, 9, 1);
  for (let i = 0; i < 46; i++) {
    const ang = (i / 46) * Math.PI * 2 + rnd() * 0.1;
    if (factory && Math.sin(ang) > 0.2) continue; // open sea to the south
    const dist = 650 + rnd() * 350;
    const r = 80 + rnd() * 140;
    const h = 30 + rnd() * 90;
    hills.add(hillCone, hillMat, Math.cos(ang) * dist, h / 2 - 2, Math.sin(ang) * dist, 0, rnd() * 6, 0, r, h, r);
  }
  hills.flush(root);

  // marker cones along the track
  const coneMat = new THREE.MeshStandardMaterial({ color: 0xff7a1a, roughness: 0.6 });
  const coneGeo = new THREE.ConeGeometry(0.18, 0.5, 12);
  const cones = new MeshBatch({ cast: true, receive: false });
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    for (let t = 0.25; t < 1; t += 0.25) cones.add(coneGeo, coneMat, a[0] + (b[0] - a[0]) * t, 0.25, a[1] + (b[1] - a[1]) * t);
  }
  cones.flush(root);

  // windsocks: a striped cone on a swivel at the top of each pole (the poles are scenery)
  const windsocks: THREE.Object3D[] = [];
  const sockGeo = new THREE.CylinderGeometry(0.1, 0.22, 1.5, 12, 5, true); // wide mouth at the pole
  sockGeo.rotateZ(-Math.PI / 2).translate(0.75, 0, 0); // along +X from the pivot
  // red / white bands, as on airfield windsocks
  const sockColors: number[] = [];
  const pos = sockGeo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const band = Math.min(4, Math.floor((pos.getX(i) / 1.5) * 5 - 1e-6));
    const c = new THREE.Color(band % 2 === 0 ? 0xe0401c : 0xf2f2ee);
    sockColors.push(c.r, c.g, c.b);
  }
  sockGeo.setAttribute('color', new THREE.Float32BufferAttribute(sockColors, 3));
  const sockMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide, flatShading: true });
  for (const p of windsockSpots(course)) {
    const pivot = new THREE.Group();
    pivot.position.set(p.x, p.y0 + WINDSOCK_POLE - 0.1, p.z);
    const sock = new THREE.Mesh(sockGeo, sockMat);
    sock.castShadow = true;
    pivot.add(sock);
    root.add(pivot);
    windsocks.push(pivot);
  }

  const pilot = new THREE.Vector3(course.pilot.x, course.pilot.y, course.pilot.z);
  return { course, gateSize, root, collision, gates, gateMeshes, start, pilot, sun, sky, sunDir, windsocks };
}

function numberSprite(num: number): THREE.Sprite {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = 'rgba(0,0,0,0.65)';
  g.beginPath();
  g.arc(64, 64, 60, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#fff';
  g.font = 'bold 76px sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(String(num), 64, 68);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false }));
  s.scale.set(0.7, 0.7, 0.7);
  return s;
}

/** Keeps the shadow frustum and sky centered on the viewer. */
export function updateWorld(w: World, focus: THREE.Vector3, camPos: THREE.Vector3): void {
  w.sun.target.position.copy(focus);
  w.sun.position.copy(focus).addScaledVector(w.sunDir, 150);
  w.sky.position.copy(camPos);
}

/** Highlights the next gate in green and the one after in yellow. */
export function highlightGates(w: World, next: number): void {
  const n = w.gateMeshes.length;
  w.gateMeshes.forEach((m, i) => {
    if (i === next) {
      m.emissive.setHex(0x22ff55);
      m.emissiveIntensity = 1.2;
    } else if (i === (next + 1) % n) {
      m.emissive.setHex(0xffcc00);
      m.emissiveIntensity = 0.35;
    } else {
      m.emissive.setHex(0x000000);
    }
  });
}

const _sockWind = new THREE.Vector3();
/**
 * Points the windsocks downwind. A windsock fills out fully at about 15 kt (7.7 m/s) and hangs
 * limp in calm air; each one flutters a little with the local gustiness.
 */
export function updateWindsocks(w: World, wind: WindModel, t: number): void {
  w.windsocks.forEach((pivot, i) => {
    const sig = wind.meanAt(pivot.position, _sockWind);
    const ph = i * 1.7;
    const flutter = 1 + (sig / Math.max(0.5, _sockWind.length())) * 0.8 * Math.sin(t * 1.3 + ph) * Math.sin(t * 0.37 + ph * 2);
    const vx = _sockWind.x * flutter, vz = _sockWind.z * flutter;
    const sp = Math.hypot(vx, vz);
    const lift = Math.min(1, sp / 7.7);
    if (sp > 0.05) pivot.rotation.y = Math.atan2(-vz, vx) + 0.08 * Math.sin(t * 2.1 + ph) * (sig > 0 ? 1 : 0);
    // droop from hanging down (calm) to straight out (15 kt)
    pivot.rotation.z = -(1 - lift) * 1.45;
    pivot.rotation.order = 'YZX';
  });
}

/** Removes a course's world from the scene and frees its GPU resources. */
export function disposeWorld(scene: THREE.Scene, w: World): void {
  scene.remove(w.root);
  const mats = new Set<THREE.Material>();
  w.root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.geometry) m.geometry.dispose();
    const mat = m.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((x) => mats.add(x));
    else if (mat) mats.add(mat);
    if ((o as THREE.DirectionalLight).isDirectionalLight) (o as THREE.DirectionalLight).shadow.dispose();
  });
  for (const m of mats) {
    for (const v of Object.values(m)) if (v && (v as THREE.Texture).isTexture) (v as THREE.Texture).dispose();
    m.dispose();
  }
}
