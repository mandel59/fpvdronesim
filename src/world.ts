import * as THREE from 'three';
import { CollisionWorld } from './collision';
import { addSceneryColliders, sceneryItems, WINDSOCK_POLE, windsockSpots } from './scenery';
import { Batch } from './geometry';
import { addLandscape, racingLine } from './landscape';
import { Terrain } from './terrain';
import { addMeadow } from './meadow';
import { addFactory } from './factory';
import { addCanyon } from './canyon';
import { addCity } from './city';
import { onFootway } from './cityPlan';
import { addStream } from './stream';
import type { Gate } from './race';
import type { Course } from './courses';
import { Windsock } from './windsock';
import { addGateColliders, BAR, BOARD, buildGates, courseStart, gateParts, gateToWorld } from './track';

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
  windsocks: Windsock[];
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
    const front = pos.length / 3;
    for (const side of [-1, 1]) {
      const k = pos.length / 3;
      for (const y of [0, 1]) {
        for (const x of [0, 1]) {
          const p = gateToWorld(gate, (x - .5) * BOARD.size * side, gate.halfH + BAR + BOARD.size * y, BOARD.depth / 2 * side);
          pos.push(p.x, p.y, p.z);
          uv.push((col + .03 + .94 * x) / columns, 1 - (row + .97 - .94 * y) / rows);
        }
      }
      indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
    // Close the exposed edges with the atlas border. The lower edge rests on the rail.
    for (const [a, b, c, d] of [[0, 2, 7, 5], [4, 6, 3, 1], [2, 3, 6, 7]]) {
      const k = pos.length / 3;
      for (const j of [a, b, c, d]) {
        const offset = (front + j) * 3;
        pos.push(pos[offset], pos[offset + 1], pos[offset + 2]);
        uv.push((col + .06) / columns, 1 - (row + .06) / rows);
      }
      indices.push(k, k + 1, k + 2, k, k + 2, k + 3);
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
  if (course.scenery === 'stream') return addGateFrames(root, gates);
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
        if (course.scenery === 'city' && onFootway(x, z)) continue;
        cones.box(x, .035, z, .32, .07, .32, 0x243342);
        cones.postSection(x, .135, z, .19, .13, 0xff601a, 0);
        cones.postSection(x, .2275, z, .19, .055, 0xfffaf2, 0);
        cones.box(x, .2675, z, .19, .025, .19, 0xff601a);
      }
    }
  }
  cones.build(root, false, course.scenery === 'city' ? new THREE.MeshBasicMaterial({ vertexColors: true }) : undefined);
  return addGateFrames(root, gates);
}

export function buildWorld(scene: THREE.Scene, course: Course, gateSize: number): World {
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
  const night = course.scenery === 'city', stream = course.scenery === 'stream';
  const solar = night ? new THREE.Vector3(.16, .84, -1).normalize()
    : new THREE.Vector3(desert ? .48 : -.68, desert ? 1 : .85, .51).normalize();
  scene.fog = night ? new THREE.FogExp2(0x524273, .0042)
    : stream ? new THREE.FogExp2(0xffeed4, .0032)
    : new THREE.FogExp2(desert ? 0xffd5ab : 0xc3e0f4, desert ? .0025 : .00195);
  root.add(night ? new THREE.HemisphereLight(0xa9caff, 0xbd76df, 1.2)
    : new THREE.HemisphereLight(0xd9edff, desert ? 0xec9978 : 0xcac2a0, 1.72));
  const sun = night ? new THREE.DirectionalLight(0x94c6ff, 1.2)
    : new THREE.DirectionalLight(desert ? 0xffdfb9 : 0xffeed1, 3.05);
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
  const windsocks = windsockSpots(course).map(({ x, y0, z }, i) => {
    const top = y0 + WINDSOCK_POLE;
    solids.cylinder(x, y0 + WINDSOCK_POLE / 2, z, .05, WINDSOCK_POLE, 0x404955);
    solids.cylinder(x, top - .1, z, .072, .13, 0x8795a0);
    solids.cylinder(x, top - .018, z, .062, .034, 0x263646);
    const sock = new Windsock(i);
    sock.mesh.position.set(x, top - .1, z);
    root.add(sock.mesh);
    return sock;
  });
  switch (course.scenery) {
    case 'meadow':
      addMeadow(root, solids, course, items, collision, terrain);
      break;
    case 'factory':
      collision.setSurface(addFactory(root, solids, items));
      break;
    case 'canyon':
      addCanyon(root, solids, rocks!);
      break;
    case 'city':
      addCity(root, solids, items, collision);
      break;
    case 'stream':
      addStream(root, course, items, collision, terrain);
      break;
  }
  solids.buildSolids(root, course.scenery === 'factory');
  const setTarget = addCourse(root, course, gates);
  setTarget(0);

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
