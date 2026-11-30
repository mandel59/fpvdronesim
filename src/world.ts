import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { boxCollider, CollisionWorld, cylCollider, sphereCollider } from './collision';
import type { Gate } from './race';
import type { Course } from './courses';
import { addGateColliders, BAR, buildGates, courseStart, GATE_H, gateParts } from './track';

export interface World {
  course: Course;
  collision: CollisionWorld;
  gates: Gate[];
  gateMeshes: THREE.MeshStandardMaterial[];
  start: { pos: THREE.Vector3; yaw: number };
  pilot: THREE.Vector3;
  sun: THREE.DirectionalLight;
  sky: Sky;
  sunDir: THREE.Vector3;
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
export function buildWorld(scene: THREE.Scene, renderer: THREE.WebGLRenderer, course: Course): World {
  const collision = new CollisionWorld();
  const rnd = mulberry32(1234);

  // ---------------- sky, fog, light
  const sky = new Sky();
  sky.scale.setScalar(4000);
  const sunDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - 38), THREE.MathUtils.degToRad(140));
  const u = sky.material.uniforms;
  u.turbidity.value = 2.5;
  u.rayleigh.value = 1.2;
  u.mieCoefficient.value = 0.003;
  u.mieDirectionalG.value = 0.85;
  if (u.cloudCoverage) u.cloudCoverage.value = 0.25;
  if (u.cloudDensity) u.cloudDensity.value = 0.3;
  u.sunPosition.value.copy(sunDir);
  scene.add(sky);
  scene.fog = new THREE.Fog(0xb8cbe0, 120, 1500);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.6;

  scene.add(new THREE.HemisphereLight(0xcfe3ff, 0x4a5a3a, 1.4));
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
  scene.add(sun, sun.target);

  // ---------------- ground
  const grass = grassTexture();
  grass.repeat.set(600, 600);
  grass.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(4000, 4000, 100, 100),
    new THREE.MeshLambertMaterial({ map: grass }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  // start pad
  const start = courseStart(course);
  const pad = new THREE.Mesh(
    new THREE.CylinderGeometry(1.5, 1.5, 0.01, 32),
    new THREE.MeshLambertMaterial({ color: 0x333338 }),
  );
  pad.position.set(start.pos.x, 0.0, start.pos.z);
  pad.receiveShadow = true;
  scene.add(pad);
  const padMark = new THREE.Mesh(new THREE.RingGeometry(0.9, 1.05, 32), new THREE.MeshBasicMaterial({ color: 0xffcc00 }));
  padMark.rotation.x = -Math.PI / 2;
  padMark.position.set(start.pos.x, 0.007, start.pos.z);
  scene.add(padMark);

  // ---------------- gates
  const gates = buildGates(course);
  addGateColliders(collision, gates);
  const gateMeshes: THREE.MeshStandardMaterial[] = [];
  const postMat = new THREE.MeshStandardMaterial({ color: 0x555a60, roughness: 0.6, metalness: 0.4 });
  const n = course.gates.length;
  gates.forEach((g, i) => {
    const mat = new THREE.MeshStandardMaterial({ color: i === 0 ? 0xffffff : 0xff6a00, roughness: 0.5, emissive: 0x000000 });
    gateMeshes.push(mat);
    const grp = new THREE.Group();
    grp.position.copy(g.center);
    grp.rotation.y = g.yaw;
    for (const p of gateParts(g)) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(p.w, p.h, p.d), p.leg ? postMat : mat);
      m.position.set(p.x, p.y, 0);
      m.castShadow = true;
      grp.add(m);
    }
    const plate = numberSprite(i + 1);
    plate.position.set(0, GATE_H / 2 + BAR + 0.45, 0);
    grp.add(plate);
    scene.add(grp);
  });
  // ---------------- scenery: buildings & structures (meadow)
  const concrete = new THREE.MeshStandardMaterial({ color: 0x9a9a94, roughness: 0.9 });
  const addBox = (x: number, y0: number, z: number, w: number, h: number, d: number, yaw: number, mat: THREE.Material) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y0 + h / 2, z);
    m.rotation.y = yaw;
    m.castShadow = m.receiveShadow = true;
    scene.add(m);
    collision.add(boxCollider(m.position, new THREE.Vector3(w / 2, h / 2, d / 2), yaw));
  };
  addBox(-60, 0, -55, 26, 9, 16, 0.35, new THREE.MeshStandardMaterial({ color: 0x8f6f55, roughness: 0.85 }));
  addBox(-60, 9, -55, 26, 0.4, 16.6, 0.35, new THREE.MeshStandardMaterial({ color: 0x505860, roughness: 0.6 }));
  addBox(130, 0, -30, 10, 32, 10, 0.1, concrete);
  addBox(40, 0, -20, 0.5, 14, 0.5, 0, postMat);
  addBox(60, 0, -40, 0.5, 18, 0.5, 0, postMat);
  // shipping containers
  const containerColors = [0x2f5fa3, 0xb33a2a, 0x3c8a4a, 0xd49a2a];
  for (let i = 0; i < 6; i++) {
    const mat = new THREE.MeshStandardMaterial({ color: containerColors[i % 4], roughness: 0.7, metalness: 0.3 });
    const stack = i % 3 === 0 ? 2 : 1;
    for (let s = 0; s < stack; s++) addBox(10 + i * 3, s * 2.6, -105 + (i % 2) * 0.6, 2.4, 2.6, 12, 0, mat);
  }
  // fly-through frame ("bando")
  const bx = -45, bz = 45, bs = 16, bh = 9;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) addBox(bx + sx * bs / 2, 0, bz + sz * bs / 2, 0.8, bh, 0.8, 0, concrete);
  for (const s of [-1, 1]) {
    addBox(bx + s * bs / 2, bh, bz, 0.8, 0.8, bs + 0.8, 0, concrete);
    addBox(bx, bh, bz + s * bs / 2, bs + 0.8, 0.8, 0.8, 0, concrete);
  }
  addBox(bx, 4, bz, bs, 0.4, 4, 0, concrete);

  // ---------------- trees (instanced)
  const trunks: THREE.Matrix4[] = [];
  const crowns: THREE.Matrix4[] = [];
  const crownColors: THREE.Color[] = [];
  // course line on the ground plan: trees and cones follow it
  const pts = course.gates.map((g) => [g.x, g.z]);
  const obstacles = [
    [-60, -55, 22],
    [130, -30, 12],
    [-45, 45, 14],
    [17, -105, 12],
  ];
  let placed = 0;
  for (let tries = 0; tries < 4000 && placed < 420; tries++) {
    const x = (rnd() - 0.5) * 420, z = (rnd() - 0.5) * 420;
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
  scene.add(trunkMesh, crownMesh);

  // ---------------- distant hills (horizon reference)
  const hillMat = new THREE.MeshStandardMaterial({ color: 0x5d7448, roughness: 1, flatShading: true });
  for (let i = 0; i < 46; i++) {
    const ang = (i / 46) * Math.PI * 2 + rnd() * 0.1;
    const dist = 650 + rnd() * 350;
    const r = 80 + rnd() * 140;
    const h = 30 + rnd() * 90;
    const hill = new THREE.Mesh(new THREE.ConeGeometry(r, h, 9, 1), hillMat);
    hill.position.set(Math.cos(ang) * dist, h / 2 - 2, Math.sin(ang) * dist);
    hill.rotation.y = rnd() * 6;
    scene.add(hill);
  }

  // marker cones along the track
  const coneMat = new THREE.MeshStandardMaterial({ color: 0xff7a1a, roughness: 0.6 });
  const coneGeo = new THREE.ConeGeometry(0.18, 0.5, 12);
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    for (let t = 0.25; t < 1; t += 0.25) {
      const c = new THREE.Mesh(coneGeo, coneMat);
      c.position.set(a[0] + (b[0] - a[0]) * t, 0.25, a[1] + (b[1] - a[1]) * t);
      c.castShadow = true;
      scene.add(c);
    }
  }

  const pilot = new THREE.Vector3(course.pilot.x, course.pilot.y, course.pilot.z);
  return { course, collision, gates, gateMeshes, start, pilot, sun, sky, sunDir };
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
