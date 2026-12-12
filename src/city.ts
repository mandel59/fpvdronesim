import * as THREE from 'three';
import { boxCollider, type CollisionWorld } from './collision';
import { Batch } from './geometry';
import { blocks, driveway, footway, skyline } from './cityPlan';
import { addStreets, lamps, parkedCar } from './streets';
import type { SceneryBox, SceneryItem } from './scenery';

/** A single draw for all towers. Filter the mullions, then fade unresolved
 * windows to the average of a row instead of leaving sparkling subpixels. */
function facadeMaterial() {
  const mat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = 'varying vec3 facade;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', `
      #include <begin_vertex>
      vec2 wall = abs(normal.x) > .5 ? position.zx : position.xz;
      facade = vec3(wall.x / 2.2, (position.y - 4.5) / 3.5, abs(normal.y) > .5 ? 0. : wall.y);
    `);
    shader.fragmentShader = 'varying vec3 facade;\n' + shader.fragmentShader.replace(
      '#include <color_fragment>', /* glsl */ `
      #include <color_fragment>
      // Quantise the face ID before hashing. Subpixel interpolation error
      // would otherwise flip lamps on and off as the camera moves.
      float id = floor(facade.z * 8. + .5) + floor(vColor.r * 100.);
      float style = fract(id * .371);
      vec2 grid = facade.xy * vec2(style < .33 ? 1.45 : .86, 1.);
      vec2 cell = floor(grid);
      vec2 uv = abs(fract(grid) - .5);
      vec2 pixel = max(fwidth(grid), vec2(.0001));
      vec2 extent = style < .28 ? vec2(.297,.31) : style < .65 ? vec2(.472,.33) : vec2(.44,.446);
      vec2 pane = clamp(.5 + (extent - uv) / pixel, 0., 1.);
      vec3 seed = fract(vec3(cell, id) * vec3(.1031,.11369,.13787));
      seed += dot(seed, seed.yzx + 19.19);
      float light = fract((seed.x + seed.y) * seed.z);
      float row = fract(.173*cell.y + .71*id);
      float lit = step(.36 + .36*row, light);
      vec3 tint = mix(diffuseColor.rgb, vec3(1.,.7,.36), .8 * step(.83,light));
      vec3 wall = mix(vec3(.068,.056,.067), vec3(.009,.017,.038), style) * (.86 + .25*row);
      float frame = smoothstep(.01, .01+pixel.x, uv.x) * smoothstep(.006,.006+pixel.y,abs(uv.y-.16));
      float transom = mix(1., frame, (1.-smoothstep(.016,.065,pixel.x)) * .82);
      vec3 glass = vec3(.02,.038,.085) + tint * lit * (.18 + .7*row) * transom * (.78+.45*fract(grid.y));
      vec3 windows = mix(wall, glass, pane.x * pane.y);
      windows += tint * lit * .045 * (1.-uv.x) * (1.-uv.y);
      windows *= 1. - .28 * smoothstep(.4,.48,uv.y);
      windows = mix(windows, wall + diffuseColor.rgb*.082, smoothstep(.28,.85,max(pixel.x,pixel.y)));
      if (facade.y < 0.) windows = vec3(.022,.029,.051);
      diffuseColor.rgb = facade.z == 0. ? vec3(.055,.066,.098) : windows;
    `);
  };
  return mat;
}

type Front = { x: number; z: number; nx: number; nz: number; width: number };

/** Only walls adjoining a public footway have doors, awnings and signage.
 * A corner parcel can have two frontages. Service alleys stay clear. */
function streetFaces(b: SceneryBox): Front[] {
  const block = blocks.find(p => b.x > p.west && b.x < p.east && b.z > p.north && b.z < p.south)!;
  const faces: Front[] = [];
  for (const side of [-1, 1]) {
    const x = b.x + side * b.w / 2, z = b.z + side * b.d / 2;
    if (Math.abs(x - (side < 0 ? block.west : block.east)) < footway + .1)
      faces.push({ x, z: b.z, nx: side, nz: 0, width: b.d });
    if (Math.abs(z - (side < 0 ? block.north : block.south)) < footway + .1)
      faces.push({ x: b.x, z, nx: 0, nz: side, width: b.w });
  }
  return faces;
}

function shop(detail: Batch, light: Batch, face: Front, index: number, tint: number) {
  const { x, z, nx, nz, width } = face;
  const yaw = Math.atan2(nx, nz);
  // Local x runs along the shopfront. Local z points towards the street.
  const panel = (batch: Batch, u: number, y: number, out: number, w: number, h: number, d: number, color: number) =>
    batch.box(x + nz*u + nx*out, y, z - nx*u + nz*out, w, h, d, color, yaw);
  const stone = index % 2 ? 0xaaa7a1 : 0x586070;
  const bays = Math.max(3, 2 * Math.floor(width / 7) - 1), pitch = (width-1.1) / bays;
  const glass = [0x937758, 0x426882, 0x6e787e, 0xc7986c, 0x47526b][index%5];
  panel(detail, 0, 4.14, .67, width-.25, .48, 1.34, stone);
  panel(light, 0, 4.06, 1.36, width-.42, index%3 ? .07 : .28, .054, tint);
  for (let i = 0; i < bays; i++) {
    const u = (i - (bays-1)/2) * pitch, door = i === (bays-1)/2;
    const w = pitch-.24;
    panel(detail, u, 2.01, .068, w+.13, 3.7, .136, 0x29303c);
    panel(light, u, door ? 1.64 : 1.94, .15, w, door ? 2.87 : 2.27, .03, door ? 0x374656 : glass);
    panel(light, u, 3.48, .15, w, .49, .03, index%2 ? 0xffdaa6 : 0xafdaf3);
    panel(detail, u, 1.67, .19, .07, 2.98, .05, 0x414650);
    if (door) {
      for (const sign of [-1, 1]) panel(detail, u+sign*.19, 1.33, .226, .04, .68, .09, 0xd2d5ce);
    } else {
      panel(detail, u, .59, .32, w+.18, .13, .4, stone);
      panel(detail, u, 2.58, .19, w+.06, .054, .046, 0x484450);
    }
    if (i % 2 === 0) panel(detail, u-pitch/2, 2.03, .55, .28, 3.74, .5, stone);
  }
}

/** The course crosses the top floor of a parking structure. Its north wall
 * fronts a service street, with a driveway across the footway. */
function garage(detail: Batch, light: Batch, b: SceneryBox) {
  const { x, z, w, d, h } = b;
  detail.box(x, h/2, z, w, h, d, 0x828798);
  for (const side of [-1,1]) {
    const wall = z + side * d/2;
    for (const y of [2.45, 5.85]) {
      light.box(x, y, wall + side*.03, w-.8, 1.95, .085, 0x253047);
      light.box(x, y+.72, wall + side*.088, w-.95, .075, .045, 0xffe6bc);
    }
    for (let i = -3; i <= 3; i++) detail.box(x+i*6, 3.73, wall+side*.18, .51, 7.22, .44, 0xa6afc0);
    detail.box(x, h+.38, wall-side*.18, w, .76, .36, 0x919ba9);
    for (let i = -7; i <= 7; i++) {
      if (side < 0 && i >= 3 && i <= 5) continue; // stairwell
      light.box(x+2.62*i, h+.016, wall-side*3.35, .11, .032, 4.72, 0x8795b5);
    }
    for (const u of [-18, 18]) {
      detail.box(x+u, h+.78, wall-side*.87, .18, 1.56, .18, 0x788496);
      light.box(x+u, h+1.64, wall-side*.87, .27, .2, .27, 0xff5051);
    }
  }
  detail.box(x+10, h+1.75, z-d/2+4, 5.6, 3.5, 4.5, 0x828fa8);
  const north = z - d/2;
  parkedCar(detail, light, x-9.17, h, north+3.4, 1, 0x8e4336);
  parkedCar(detail, light, x+14.41, h, z+d/2-3.4, -1, 0xa9b5c4);
  detail.box(driveway.x, 1.81, driveway.z-.2, driveway.width, 3.34, .44, 0x101725);
  light.box(driveway.x, 3.62, driveway.z-.42, driveway.width-.15, .23, .14, 0x70f9c0);
}

// One atlas of vertical signs on selected frontages.
function addSigns(root: THREE.Group, faces: Front[]) {
  const names = ['星空', 'ミライ', '電脳館', '銀河', 'ホテル', '夜光', 'シネマ', '音楽堂'];
  const canvas = document.createElement('canvas');
  canvas.width = 128 * names.length;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.font = 'bold 92px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  names.forEach((name, i) => {
    const neon = ['#ff407e', '#49ebff', '#ffb648', '#9077ff'][i % 4];
    ctx.fillStyle = neon;
    ctx.fillRect(i * 128, 0, 128, 512);
    ctx.fillStyle = '#17142f';
    ctx.fillRect(i * 128 + 6, 6, 116, 500);
    ctx.fillStyle = neon;
    [...name].forEach((char, k) => ctx.fillText(char, i * 128 + 64, 256 + 140 * (k - (name.length - 1) / 2)));
  });
  const pos: number[] = [], uv: number[] = [], indices: number[] = [];
  let index = 0;
  for (const { x, z, nx, nz, width } of faces) {
    const u = index % names.length / names.length, v = u + 1 / names.length, start = pos.length / 3;
    for (const [offset, y] of [[-1.25, 5], [1.25, 5], [1.25, 15], [-1.25, 15]]) {
      const col = width/2 - 1.84 + offset;
      pos.push(x + nx*.06 + nz*col, y, z + nz*.06 - nx*col);
    }
    uv.push(u, 0, v, 0, v, 1, u, 1);
    indices.push(start, start+1, start+2, start, start+2, start+3);
    index++;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(indices);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  root.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map, toneMapped: false })));
}

/** One depth-tested point sprite per lamp. No bloom pass. */
function lampGlows(root: THREE.Group) {
  const pixels = new Uint8Array(64*64*4);
  for (let i = 0; i < 64*64; i++) {
    const r = Math.hypot(i%64 - 31.5, Math.floor(i/64) - 31.5) / 32;
    pixels.set([255, 255, 255, 200 * Math.max(0, 1-r)**4], i*4);
  }
  const map = new THREE.DataTexture(pixels, 64, 64);
  map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  const points = new THREE.BufferGeometry().setFromPoints(lamps.map(({x,z,dx,dz}) => new THREE.Vector3(x + dx, 6.57, z + dz)));
  points.setAttribute('color', new THREE.Float32BufferAttribute(lamps.flatMap(l => new THREE.Color(l.tint).toArray()), 3));
  root.add(new THREE.Points(points, new THREE.PointsMaterial({
    size: 5, map, vertexColors: true, blending: THREE.AdditiveBlending, transparent: true,
    depthWrite: false, toneMapped: false,
  })));
}

export function addCity(root: THREE.Group, solids: Batch, items: SceneryItem[], collision: CollisionWorld) {
  const towers = new Batch(), neon = new Batch(), detail = new Batch();
  const signs: Front[] = [];
  addStreets(detail, neon);
  const windows = [0x85bbff, 0xf3c3a1, 0x72e4f8, 0xb8b4fa, 0xe2edff];
  const trim = [0xff377c, 0x41edff, 0xffad46, 0xa878ff];
  let i = 0;
  for (const b of items) {
    if (b.kind !== 'box') continue;
    const { x, y0, z, w, h, d } = b;
    if (b.mat === 'garage') {
      garage(detail, neon, b);
    } else if (b.mat === 'tower') {
      const tint = trim[i % trim.length];
      const faces = streetFaces(b);
      for (const face of faces) shop(detail, neon, face, i, tint);
      if (i % 3 !== 1 && faces.length) signs.push(faces[0]);
      towers.box(x, h / 2, z, w, h, d, windows[i++ % windows.length]);
      if (i % 3 === 1) neon.postSection(x, h - .52, z, w + .14, .18, tint, 0, d + .14);
      if (i % 2 === 0) {
        detail.box(x, h + 1.75, z, w*.57, 3.5, d*.64, 0x3c496a);
        detail.cylinder(x, h + 6.5, z, .2, 6, 0x7a7792);
        neon.cylinder(x, h + 9.7, z, .28, .4, 0xff3848);
      }
    } else if (b.mat === 'deck') {
      solids.box(x, y0 + h / 2, z, w, h, d, 0x667796);
      for (const side of [-1, 1]) {
        neon.box(x, 7.55, z+side*3.04, w-.1, .14, .13, 0x6ee8ff);
        detail.box(x, 8.78, z+side*2.84, w, .12, .13, 0x8591a5);
        for (let j = 1-w/2; j < w/2; j += 2) detail.box(x+j, 8.36, z+side*2.84, .1, .72, .1, 0x627291);
      }
      // Portals set into the second floors at the ends of the footbridge.
      for (const side of [-1, 1]) {
        const end = x + side * (w/2 - .13);
        detail.box(end, 9.7, z, .25, 3.4, 4.6, 0x424656);
        neon.box(end - side * .145, 9.53, z, .05, 3.02, 4.15, 0x7294a8);
        detail.box(end - side * .21, 9.53, z, .11, 3.06, .09, 0x51546a);
        for (const offset of [-2.42, 2.42]) {
          detail.beam(end, 4.72, z+offset, end-side*3.6, 7, z+offset, .32, 0x626d81);
        }
      }
    }
  }
  for (const { x, z, w, d, h } of skyline) {
    towers.box(x, h/2, z, w, h, d, windows[i++ % windows.length]);
    collision.add(boxCollider(new THREE.Vector3(x,h/2,z), new THREE.Vector3(w/2,h/2,d/2)));
    if (h > 83) neon.postSection(x, h-.9, z, w+.23, .48, trim[i%4], 0, d+.23);
  }
  towers.build(root, true, facadeMaterial());
  addSigns(root, signs);
  lampGlows(root);
  neon.build(root, false, new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }));
  collision.setSurface(detail.build(root).geometry);
}
