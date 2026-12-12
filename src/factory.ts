import * as THREE from 'three';
import { Batch } from './geometry';
import { FACTORY, type SceneryBox, type SceneryItem, type SceneryMaterial } from './scenery';
import { QUAY_Z } from './terrain';
import { seededRng } from './rng';

const blue = 0x246184, dark = 0x283e4c, yellow = 0xffb721, cream = 0xe5e2cc, rust = 0xd74723;
const paint: Partial<Record<SceneryMaterial, number>> = {
  hall: 0xb6c7c8,
  brick: 0x994c35,
  steel: 0x536677,
  roof: 0x496072,
  post: dark,
  grating: 0x727e83,
  pipe: yellow,
  tank: 0xe2e5df,
  chimney: rust,
  gantry: rust,
  hallTrim: yellow,
  gallery: blue,
  machine: 0x287688,
  pallet: 0xc49053,
  forklift: yellow,
  container0: 0x286c98,
  container1: 0xc34b2e,
  container2: 0x2a827a,
  container3: 0xd5962f,
};

/** Raised seams, enamel skirting, clerestory frames and panes on both sides of the wall. */
function cladding(b: Batch, wall: SceneryBox) {
  const { x, z, w, d, h, y0 } = wall;
  const across = w > d, span = Math.max(w, d);
  const panel = (u: number, y: number, length: number, height: number, depth: number, tint: number) =>
    b.box(x + (across ? u : 0), y, z + (across ? 0 : u), across ? length : depth, height, across ? depth : length, tint);
  if (y0 === 0) panel(0, 1.15, span, 2.3, .47, blue);
  const bays = Math.ceil(span / 5.5), width = span / bays;
  for (let i = 0; i < bays; i++) {
    const u = (i + .5) * width - span / 2;
    panel(u - width / 2, y0 + h / 2, .22, h, .59, dark);
    if (h < 5 || width < 2) continue;
    const y = y0 + h - 2.75;
    panel(u, y, width - .55, 2.85, .46, dark);
    panel(u, y, width - .83, 2.48, .5, 0x70a3b8);
    panel(u, y, .1, 2.6, .53, dark);
    panel(u, y - .3, width - .66, .12, .53, cream);
    panel(u, y - 1.48, width - .25, .18, .8, blue);
  }
}

function racks(b: Batch, rack: SceneryBox, random: () => number) {
  const { x, z, w } = rack;
  const bays = Math.round(w / 3);
  for (let j = 0; j <= bays; j++) {
    for (const k of [-1, 1]) {
      b.box(x - w / 2 + w * j / bays, 5, z + k * 1.13, .15, 10, .15, blue);
    }
  }
  for (let level = 0; level < 5; level++) {
    const y = 2 * level;
    b.box(x, y + .11, z, w, .22, 2.48, 0xe26624);
    for (let j = 0; j < bays; j++) {
      const h = 1.5 + random() * .26;
      const u = x - w / 2 + w * (j + .5) / bays;
      b.box(u, y + .22 + h / 2, z, w / bays - .3, h, 2.12, random() > .35 ? 0xc59b69 : 0xf4dca3);
      b.box(u, y + .22 + h / 2, z, .12, h, 2.17, 0x805938);
    }
  }
}

/** Identification enamel above the service bays, inset into the wall ribs. */
function signs(root: THREE.Group, b: Batch) {
  for (const [building, code, x, reverse] of [[FACTORY.A, 'A 01', -63, false], [FACTORY.B, 'B 02', 49, true]] as const) {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#17364e';
    ctx.fillRect(0, 0, 512, 256);
    ctx.fillStyle = '#fff9df';
    ctx.font = 'bold 146px Arial';
    ctx.fillText(code, 80, 161);
    ctx.fillStyle = '#ffb524';
    for (let i = 0; i < 8; i++) {
      ctx.beginPath();
      ctx.moveTo(45 + i * 55, 230);
      ctx.lineTo(69 + i * 55, 194);
      ctx.lineTo(97 + i * 55, 194);
      ctx.lineTo(73 + i * 55, 230);
      ctx.fill();
    }
    const map = new THREE.CanvasTexture(c);
    map.colorSpace = THREE.SRGBColorSpace;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(7, 3.5), new THREE.MeshLambertMaterial({ map }));
    sign.position.set(x, 6.4, building.z1 + (reverse ? -.52 : .52));
    if (reverse) sign.rotation.y = Math.PI;
    sign.receiveShadow = true;
    b.box(x, 6.4, building.z1, 7.32, 3.8, .98, cream);
    root.add(sign);
  }
}

function yard(b: Batch, glass: Batch, items: SceneryItem[]) {
  const random = seededRng(891);
  const { galleryZ, galleryFloor, galleryRoof } = FACTORY;
  for (const it of items) {
    const { x, z, y0, mat } = it;
    const color = paint[mat] ?? 0x949b9c;
    if (it.kind === 'cyl') {
      if (mat === 'post') continue;
      const { y1, r } = it;
      b.cylinder(x, (y0 + y1) / 2, z, r, y1 - y0, color);
      if (mat === 'chimney') {
        for (let y = 22; y < 50; y += 10) b.cylinder(x, y, z, r + .03, 4.8, cream);
        b.cylinder(x, y1, z, r + .3, 1, dark);
      } else {
        for (let y = y0 + .27; y < y1; y += 4) b.cylinder(x, y, z, r + .06, .16, 0x7f8b91);
        b.cylinder(x, y1 - .6, z, r + .08, .85, blue);
        for (const dx of [-.46, .46]) b.cylinder(x + dx, (y0 + y1) / 2, z + r + .1, .065, y1 - y0, yellow);
        for (let y = y0 + .42; y < y1; y += .55) b.box(x, y, z + r + .1, .94, .07, .08, dark);
      }
      continue;
    }
    const { w, d, h, yaw } = it;
    const y = y0 + h / 2;
    if (mat === 'rack') {
      racks(b, it, random);
    } else if (mat === 'pipe') {
      b.cylinder(x, y, z, h / 2, w, z < -45 ? yellow : 0xb7c5c9, 0, Math.PI / 2);
      for (let u = x - w / 2; u < x + w / 2; u += 8) b.cylinder(u, y, z, h / 2 + .075, .17, dark, 0, Math.PI / 2);
    } else if (mat === 'gallery' && z < -80) {
      for (const offset of [0, h - 1]) b.box(x, y0 + offset + .5, z, w, 1, d, blue);
      glass.box(x, y, z, w, h - 2, .07, 0xaed6e5);
      for (let u = x - w / 2; u < x + w / 2; u += 5) {
        b.box(u, y, z, .22, h, d + .14, dark);
        b.beam(u, y0 + 1, z, u + 5, y0 + h - 1, z, .28, cream);
      }
    } else {
      b.box(x, y, z, w, h, d, color, yaw);
      if (mat === 'hall') cladding(b, it);
      if (mat === 'machine' || mat === 'pallet' || mat.startsWith('container')) {
        for (const dy of [-1, 1]) b.box(x, y + dy * (h / 2 - .1), z, w + .09, .16, d + .07, dark);
        if (mat.startsWith('container')) {
          for (let u = -5.5; u < 6; u += .75) b.box(x, y, z + u, w + .08, h - .32, .19, color);
          for (const dx of [-.72, .72]) b.box(x + dx, y, z, .08, h - .16, d + .09, cream);
        }
      }
      if (mat === 'post') b.box(x, y0 + h, z, 3.5, .45, 1, dark);
      if (mat === 'roof' && d >= 40) {
        for (let u = x - w / 2 + 4; u < x + w / 2; u += 9) {
          b.box(u, y0 - .44, z, .42, .88, d - 1, dark);
          b.box(u, y0 - .81, z, .85, .15, d - 1, dark);
          b.box(u, y0 + .62, z, 2.6, .34, d - 10, 0x82acbf);
          for (let a = z - d / 2 + 6; a < z + d / 2 - 5; a += 6) b.box(u, y0 + .64, a, 2.71, .38, .17, cream);
        }
      }
    }
  }
  // Recessed glazing on the two-storey port office, boiler lines and louvres.
  for (const y of [3.5, 8.3]) {
    for (const k of [-1, 1]) {
      for (let u = -86; u < -68; u += 3.2) {
        b.box(u, y, 34 + k * 6, 2.67, 2.44, .28, dark);
        b.box(u, y, 34 + k * 6.14, 2.42, 2.18, .08, 0x5f8ba3);
        b.box(u, y + 1.3, 34 + k * 6, 2.97, .16, 1.3, cream);
      }
      b.box(-78 + 10 * k, y, 34, .2, 2.15, 10, dark);
    }
  }
  for (const x of [89, 92, 95]) b.cylinder(x, 4, -78.7, .3, 8, yellow);
  for (let i = 0; i < 9; i++) b.box(85.9, 3 + i * .34, -86, .38, .18, 9, dark);

  // Conveyor, side rails, and the two high doors to the enclosed bridge.
  for (let u = -29; u < 10; u += 2) b.box(u, galleryFloor + .93, galleryZ - 2.2, .14, .09, .95, yellow);
  for (const u of [-29.6, 9.6]) for (const k of [-1, 1]) b.box(u, 10.4, galleryZ + k * 2.85, .4, galleryRoof - galleryFloor, .22, yellow);
  for (const [x, z] of [[-75, -50], [60, -70]]) {
    for (const k of [-1, 1]) {
      b.box(x + k * 5.18, 4, z, .36, 8, 1.1, dark);
      for (let y = .5; y < 8; y += 1) b.box(x + k * 5.18, y, z, .39, .45, 1.14, yellow);
    }
    b.cylinder(x, 8.45, z + .25, .46, 11.3, blue, 0, Math.PI / 2);
  }
  for (const k of [-1, 1]) {
    const z = 24 + 4 * k;
    for (let j = 0; j < 6; j++) {
      const u = -10 + j * 4;
      b.beam(u, 12, z, u + 2, 14.1, z, .3, rust);
      b.beam(u + 2, 14.1, z, u + 4, 12, z, .3, rust);
    }
    b.box(2, 12, z, 27, .52, .5, rust);
    b.box(2, 14.1, z, 27, .5, .5, rust);
  }
  for (const x of [-10, 14]) b.box(x, 12, 24, 1.25, .7, 9, rust);
}

/** A second working pier across the channel, beyond the racing site. */
function harbor(b: Batch) {
  b.box(6, .5, 384, 460, 1.1, 85, 0x6c7479);
  for (const x of [-175, -72, 40, 146]) {
    for (const k of [-1, 1]) {
      const u = x + k * 9;
      b.beam(u, 0, 351, u, 48, 357, 2, rust);
      b.beam(u, 0, 381, u, 31, 367, 2.5, rust);
      b.box(u, 31, 344, 2, 2.8, 110, rust);
      for (const z of [291, 310, 397]) b.beam(u, 48, 357, u, 32, z, .55, dark);
    }
    b.box(x, 32, 382, 23, 6, 14, cream);
    b.box(x, 30, 318, 20, 3, 4, dark);
    b.box(x, 48, 357, 21, 2, 2, rust);
  }
  // Silos and utility stacks occupy the inland side of the port.
  for (const x of [-207, -171, -135, -99, -63, 18, 61, 108, 166]) {
    const z = x < -170 ? -65 : -172;
    const h = 18 + 9 * Math.sin(x);
    for (const u of [x, x + 14]) {
      b.cylinder(u, h / 2, z, 6.8, h, 0x84949f);
      b.cylinder(u, h - 1.82, z, 6.94, 2, blue);
      b.cylinder(u, h, z, 6.97, .7, cream);
    }
    b.box(x + 6, 4, z + 17, 28, 8, 14, 0x687c89);
    if (x < -110 || x > 90) {
      b.cylinder(x - 6, 22, z - 19, 2.6, 44, rust);
      for (let y = 23; y < 43; y += 8) b.cylinder(x - 6, y, z - 19, 2.71, 3.8, cream);
    }
  }
  // Container ship alongside.
  b.box(-60, 3.3, 311, 157, 6.7, 28, dark);
  b.box(-60, 1.1, 311, 158, 2.3, 28.5, rust);
  b.box(-121, 12, 311, 16, 12, 22, cream);
  b.box(-121, 17, 311, 19, 2, 27, blue);
  for (let i = 0; i < 9; i++) {
    for (let j = 0; j < 3; j++) {
      b.box(-104 + i * 13, 8 + 2.6 * j, 311, 12, 2.55, 24, [blue, rust, yellow, 0x4c948e][(7 * i + j) % 4]);
    }
  }
}

export function addFactory(root: THREE.Group, solids: Batch, items: SceneryItem[]) {
  const glass = new Batch(), lights = new Batch(), stripes = new Batch(), far = new Batch();
  yard(solids, glass, items);
  signs(root, solids);
  harbor(far);
  far.build(root, false);
  glass.build(root, false, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: .19, depthWrite: false }));
  // Luminous panels complement the sky fill. No per-fragment loop over point lights.
  for (const b of [FACTORY.A, FACTORY.B]) {
    for (let x = b.x0 + 8; x < b.x1; x += 9) {
      for (let z = b.z0 + 5; z < b.z1; z += 10) {
        lights.box(x, b.h - .38, z, 3.8, .16, .62, 0xfff4ce);
      }
    }
  }
  for (let x = -26; x < 10; x += 6) lights.box(x, 13.3, -96, 3, .14, .45, 0xfff4ce);
  lights.build(root, false, new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }));
  const line = (x: number, z: number, w: number, d: number, color = yellow, yaw = 0) => stripes.box(x, .004, z, w, .004, d, color, yaw);
  for (const x of [-79, -71]) line(x, -60, .19, 66);
  for (const z of [-100, -92]) line(34, z, 44, .2);
  for (const x of [56, 66]) line(x, -58, .2, 56);
  for (const z of [-34, -25, 35, 61]) line(0, z, 258, .18, cream);
  for (let x = -134; x < 135; x += 7) {
    line(x, -29.5, 3, .22, cream);
    line(x, 46, .12, 14, cream);
    line(x, QUAY_Z - 2, 2.6, 1.5, yellow, .58);
    solids.cylinder(x, .33, QUAY_Z - 1, .29, .66, dark);
  }
  for (const x of [-85, -65, 50, 70]) for (let i = 0; i < 6; i++) line(x - 2 + i, x < 0 ? -47 : -67, .42, 3.5, yellow, .48);
  const material = new THREE.MeshLambertMaterial({
    vertexColors: true,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  stripes.build(root, false, material).receiveShadow = true;
}
