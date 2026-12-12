import * as THREE from 'three';
import { CollisionWorld } from './collision';
import { addSceneryColliders, sceneryItems, WINDSOCK_POLE, windsockSpots } from './scenery';
import { Batch } from './geometry';
import { addLandscape, racingLine } from './landscape';
import { Terrain } from './terrain';
import { addMeadow } from './meadow';
import { addFactory } from './factory';
import { addCanyon } from './canyon';
import type { Gate } from './race';
import type { Course } from './courses';
import type { WindModel } from './wind';
import { addGateColliders, BAR, buildGates, courseStart, gateParts, gateToWorld } from './track';

export interface World {
  course: Course;
  gateSize: number;
  root: THREE.Group;
  collision: CollisionWorld;
  gates: Gate[];
  setTarget: (next: number) => void;
  start: { pos: THREE.Vector3; yaw: number };
  pilot: THREE.Vector3;
  sun: THREE.DirectionalLight;
  updateLandscape: (altitude: number, seconds: number) => void;
  windsocks: THREE.Object3D[];
}

/** One atlas for all the double-sided number boards. */
function addNumbers(root: THREE.Group, gates: Gate[]) {
  const c = document.createElement('canvas');
  const columns = 4, rows = Math.ceil(gates.length / columns);
  c.width = columns * 128;
  c.height = rows * 128;
  const ctx = c.getContext('2d')!;
  ctx.font = 'bold 76px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const pos: number[] = [], uv: number[] = [], indices: number[] = [];
  gates.forEach((gate, i) => {
    const col = i % columns, row = Math.floor(i / columns);
    ctx.fillStyle = '#172536';
    ctx.fillRect(col * 128, row * 128, 128, 128);
    ctx.fillStyle = '#f6fafb';
    ctx.fillText(String(i + 1), col * 128 + 64, row * 128 + 67);
    for (const side of [-1, 1]) {
      const k = pos.length / 3;
      for (const y of [0, 1]) {
        for (const x of [0, 1]) {
          const p = gateToWorld(gate, (x - .5) * .76 * side, gate.halfH + BAR + .76 * y, .04 * side);
          pos.push(p.x, p.y, p.z);
          uv.push((col + .03 + .94 * x) / columns, 1 - (row + .97 - .94 * y) / rows);
        }
      }
      indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
  });
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setIndex(indices);
  root.add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map: tex, toneMapped: false })));
}

export function addGateFrames(root: THREE.Group, gates: Gate[]) {
  const frames = new Batch(), supports = new Batch();
  const ranges = gates.map((g) => {
    const start = frames.count;
    for (const part of gateParts(g)) {
      const p = gateToWorld(g, part.x, part.y, 0);
      if (part.leg || part.x === 0) {
        // Legs, suspension rods and the two horizontal rails.
        (part.leg ? supports : frames).box(p.x, p.y, p.z, part.w, part.h, part.d, 0x283744, g.yaw);
        continue;
      }
      // The guard and tape replace sections of the upright. Overlaying boxes would
      // fight for depth on the sides and, at a distance, even on the front and back.
      const section = (batch: Batch, a: number, b: number, color: number) =>
        batch.postSection(p.x, p.y + (a + b) / 2, p.z, part.w, Math.abs(b - a), color, g.yaw);
      const half = part.h / 2, guard = half - .175, tapeOuter = guard - .02, tapeInner = tapeOuter - .09;
      section(frames, -tapeInner, tapeInner, 0x283744);
      for (const end of [-1, 1]) {
        section(supports, end * guard, end * half, 0x172536);
        section(frames, end * tapeOuter, end * guard, 0x283744);
        section(supports, end * tapeInner, end * tapeOuter, 0xffffff);
      }
    }
    return [start, frames.count];
  });
  supports.build(root);
  const frame = frames.build(root, true, new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }));
  const colors = frame.geometry.getAttribute('color');
  let target = -1;
  return (next: number) => {
    if (target === next) return;
    target = next;
    ranges.forEach(([a, b], i) => {
      const color = new THREE.Color(i === next ? 0x3bff74 : i === (next + 1) % gates.length ? 0xffd622 : i === 0 ? 0xffffff : 0xff5420);
      for (let j = a; j < b; j++) colors.setXYZ(j, color.r, color.g, color.b);
    });
    colors.needsUpdate = true;
  };
}

function addCourse(root: THREE.Group, course: Course, gates: Gate[]) {
  addNumbers(root, gates);
  const line = racingLine(course);
  const cones = new Batch();
  for (let i = 0; i < gates.length; i++) {
    const a = gates[i], b = gates[(i + 1) % gates.length];
    // Paired markers at the sides of the flight line, clear of the propellers.
    if (a.base || b.base || a.hangTo || b.hangTo) continue;
    for (const f of [.25, .5, .75]) {
      const t = (i + f) / gates.length, p = line.getPoint(t), dir = line.getTangent(t);
      for (const side of [-2.5, 2.5]) {
        const x = p.x + dir.z * side, z = p.z - dir.x * side;
        cones.box(x, .035, z, .32, .07, .32, 0x243342);
        cones.box(x, .16, z, .19, .24, .19, 0xff601a);
        cones.box(x, .235, z, .2, .055, .2, 0xfffaf2);
      }
    }
  }
  cones.build(root, false);
  return addGateFrames(root, gates);
}

export function buildWorld(scene: THREE.Scene, renderer: THREE.WebGLRenderer, course: Course, gateSize: number): World {
  const root = new THREE.Group();
  root.name = 'world';
  scene.add(root);
  const terrain = new Terrain(course.scenery);
  const collision = new CollisionWorld(terrain);
  const gates = buildGates(course, gateSize);
  const items = sceneryItems(course);
  const start = courseStart(course);
  addGateColliders(collision, gates);
  const rocks = addSceneryColliders(collision, items);

  const desert = course.scenery === 'canyon';
  const solar = new THREE.Vector3(desert ? .48 : -.68, desert ? 1 : .85, .51).normalize();
  scene.fog = new THREE.FogExp2(desert ? 0xffd5ab : 0xc3e0f4, desert ? .0025 : .00195);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = .94;
  root.add(new THREE.HemisphereLight(0xd9edff, desert ? 0xec9978 : 0xcac2a0, 1.72));
  const sun = new THREE.DirectionalLight(desert ? 0xffdfb9 : 0xffeed1, 3.05);
  sun.castShadow = true;
  // The sun and site are stationary. Cover the whole circuit with a stable texel grid
  // and reuse the depth pass in FPV, including when looking back across the site.
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = sc.bottom = -148;
  sc.right = sc.top = 148;
  sc.near = 1;
  sc.far = 490;
  sun.target.position.set(course.scenery === 'meadow' ? 32 : 0, 5, -32);
  sun.position.copy(sun.target.position).addScaledVector(solar, 250);
  sun.shadow.bias = -.00015;
  sun.shadow.normalBias = .055;
  sun.shadow.autoUpdate = false;
  sun.shadow.needsUpdate = true;
  root.add(sun, sun.target);

  const updateLandscape = addLandscape(root, course, items, terrain, solar, rocks);
  const solids = new Batch();
  for (const p of windsockSpots(course)) solids.cylinder(p.x, p.y0 + WINDSOCK_POLE / 2, p.z, .05, WINDSOCK_POLE, 0x404955);
  switch (course.scenery) {
    case 'meadow':
      addMeadow(root, solids, course, items, collision, terrain);
      break;
    case 'factory':
      addFactory(root, solids, items);
      break;
    case 'canyon':
      addCanyon(root, solids, rocks!);
      break;
  }
  solids.cylinder(start.pos.x, 0, start.pos.z, 1.5, .01, 0x263544);
  solids.buildSolids(root, course.scenery === 'factory');
  const padMark = new THREE.Mesh(new THREE.RingGeometry(.9, 1.05, 40), new THREE.MeshBasicMaterial({ color: 0xffcc00 }));
  padMark.rotation.x = -Math.PI / 2;
  padMark.position.set(start.pos.x, .007, start.pos.z);
  padMark.material.polygonOffset = true;
  padMark.material.polygonOffsetFactor = -1;
  root.add(padMark);
  const setTarget = addCourse(root, course, gates);
  setTarget(0);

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
    pivot.add(sock);
    root.add(pivot);
    windsocks.push(pivot);
  }

  const pilot = new THREE.Vector3(course.pilot.x, course.pilot.y, course.pilot.z);
  return { course, gateSize, root, collision, gates, setTarget, start, pilot, sun, updateLandscape, windsocks };
}

export function updateWorld(w: World, camPos: THREE.Vector3, seconds: number, external: boolean): void {
  w.updateLandscape(camPos.y, seconds);
  // Refresh the moving quad's shadow in external views and clear it on return to FPV.
  const shadow = w.sun.shadow;
  if (shadow.autoUpdate !== external) {
    shadow.autoUpdate = external;
    shadow.needsUpdate = true;
  }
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
    if (o instanceof THREE.InstancedMesh) o.dispose();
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
