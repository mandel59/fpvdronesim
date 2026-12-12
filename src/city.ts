import * as THREE from 'three';
import { boxCollider, type CollisionWorld } from './collision';
import { Batch } from './geometry';
import { seededRng } from './rng';
import type { SceneryItem } from './scenery';

// Both the luminous fixtures and their pools on the road use the same layout.
const lamps = [-36, 36, 60].flatMap((road) => [-1, 1].flatMap((side) =>
  (road === 60 ? [11, 30, 54] : [-87, -52, -27, 6, 29, 56]).map((z, i) => ({
    x: road + 8.5 * side, z, side, tint: (i + side + (road > 0 ? 1 : 0)) % 3 ? 0x57dfff : 0xff508b,
  }))));

/** Bake lights and paint into one mipmapped map. No transparent decals or point lights. */
export function paintStreets(ctx: CanvasRenderingContext2D) {
  ctx.fillStyle = '#151831';
  ctx.fillRect(-200, -200, 400, 400);
  ctx.fillStyle = '#31294b';
  ctx.fillRect(51, 0, 18, 70);
  for (const z of [9, 38]) {
    ctx.fillStyle = '#272642';
    ctx.fillRect(36, z-7, 42, 14);
    ctx.fillStyle = '#b7bacc';
    for (let k = -5; k <= 5; k++) ctx.fillRect(49, z+k-.29, 3.3, .58);
  }
  for (const x of [-36, 36]) {
    ctx.fillStyle = '#242843';
    ctx.fillRect(x - 8, -165, 16, 330);
    ctx.fillStyle = '#888da4';
    for (const side of [-1, 1]) ctx.fillRect(x + side * 7.4, -160, .24, 320);
    ctx.fillStyle = '#cb8d43';
    for (let z = -160; z < 160; z += 8) ctx.fillRect(x - .14, z, .28, 3);
    for (const z of [-58, 53]) {
      ctx.fillStyle = '#a3acc5';
      for (let k = -6; k <= 6; k++) ctx.fillRect(x + k - .31, z, .62, 3.6);
    }
  }
  for (const z of [-72, 69]) {
    ctx.fillStyle = '#262c47';
    ctx.fillRect(-165, z - 7, 330, 14);
    ctx.fillStyle = '#979cb0';
    for (let x = -160; x < 160; x += 8) ctx.fillRect(x, z - .16, 3.5, .32);
  }
  for (const { x, z, side, tint } of lamps) {
    ctx.fillStyle = '#' + tint.toString(16) + '11';
    for (let i = 14; i > 0; i--) {
      ctx.beginPath();
      ctx.arc(x - side * 2.4, z, i * .78, 0, 2 * Math.PI);
      ctx.fill();
    }
  }
}

/** A single draw for all towers. Filter the mullions, then fade unresolved
 * windows to the average of a row instead of leaving sparkling subpixels. */
function facadeMaterial() {
  const mat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = 'varying vec3 facade;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', `
      #include <begin_vertex>
      vec2 wall = abs(normal.x) > .5 ? position.zx : position.xz;
      facade = vec3(wall.x / 2.2, position.y / 3.5, abs(normal.y) > .5 ? 0. : wall.y);
    `);
    shader.fragmentShader = 'varying vec3 facade;\n' + shader.fragmentShader.replace(
      '#include <color_fragment>', /* glsl */ `
      #include <color_fragment>
      // Quantise the face ID before hashing. Subpixel interpolation error
      // would otherwise flip lamps on and off as the camera moves.
      float id = floor(facade.z * 8. + .5);
      float style = fract(id * .371);
      vec2 grid = facade.xy * vec2(style < .33 ? 1.45 : .86, 1.);
      vec2 cell = floor(grid);
      vec2 uv = abs(fract(grid) - .5);
      vec2 pixel = max(fwidth(grid), vec2(.0001));
      vec2 pane = clamp(.5 + (vec2(.34+.13*style,.33) - uv) / pixel, 0., 1.);
      vec3 seed = fract(vec3(cell, id) * vec3(.1031,.11369,.13787));
      seed += dot(seed, seed.yzx + 19.19);
      float light = fract((seed.x + seed.y) * seed.z);
      float row = fract(.173*cell.y + .71*id);
      float lit = step(.36 + .36*row, light);
      vec3 tint = mix(diffuseColor.rgb, vec3(1.,.7,.36), .8 * step(.83,light));
      vec3 wall = vec3(.014,.023,.055) * (.6 + .6*row);
      float frame = smoothstep(.01, .01+pixel.x, uv.x) * smoothstep(.006,.006+pixel.y,abs(uv.y-.16));
      float transom = mix(1., frame, (1.-smoothstep(.016,.065,pixel.x)) * .82);
      vec3 glass = vec3(.02,.038,.085) + tint * lit * (.18 + .7*row) * transom * (.78+.45*fract(grid.y));
      vec3 windows = mix(wall, glass, pane.x * pane.y);
      windows += tint * lit * .045 * (1.-uv.x) * (1.-uv.y);
      windows *= 1. - .28 * smoothstep(.4,.48,uv.y);
      windows = mix(windows, wall + diffuseColor.rgb*.082, smoothstep(.28,.85,max(pixel.x,pixel.y)));
      diffuseColor.rgb = facade.z == 0. ? vec3(.055,.066,.098) : windows;
    `);
  };
  return mat;
}

// One atlas of vertical shop signs, with independent quads on the street faces.
function addSigns(root: THREE.Group, items: SceneryItem[]) {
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
  for (const b of items) {
    if (b.mat !== 'tower' || b.kind !== 'box' || b.h < 20) continue;
    const side = Math.sign(b.x) * (Math.abs(b.x) > 36 ? -1 : 1);
    const x = b.x + side * (b.w / 2 + .045), z = b.z + b.d * .31;
    const u = index % names.length / names.length, v = u + 1 / names.length, start = pos.length / 3;
    pos.push(x, 5, z + side * 1.5, x, 5, z - side * 1.5, x, 17, z - side * 1.5, x, 17, z + side * 1.5);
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
  const points = new THREE.BufferGeometry().setFromPoints(lamps.map(({x,z,side}) => new THREE.Vector3(x - side*2.5, 6.57, z)));
  points.setAttribute('color', new THREE.Float32BufferAttribute(lamps.flatMap(l => new THREE.Color(l.tint).toArray()), 3));
  root.add(new THREE.Points(points, new THREE.PointsMaterial({
    size: 8, map, vertexColors: true, blending: THREE.AdditiveBlending, transparent: true,
    depthWrite: false, toneMapped: false,
  })));
}

export function addCity(root: THREE.Group, solids: Batch, items: SceneryItem[], collision: CollisionWorld) {
  const towers = new Batch(), neon = new Batch(), detail = new Batch();
  const rng = seededRng(721);
  const windows = [0x85bbff, 0xf3c3a1, 0x72e4f8, 0xb8b4fa, 0xe2edff];
  const trim = [0xff377c, 0x41edff, 0xffad46, 0xa878ff];
  let i = 0;
  for (const b of items) {
    if (b.kind !== 'box') continue;
    const { x, y0, z, w, h, d } = b;
    if (b.mat === 'tower') {
      const tint = trim[i % trim.length];
      towers.box(x, h / 2, z, w, h, d, windows[i++ % windows.length]);
      // Overhanging canopies and lit fascias above the storefronts.
      detail.box(x, 4.23, z, w + 1.8, .46, d + 1.8, 0x38415f);
      neon.postSection(x, 4.26, z, w + 1.84, .19, tint, 0, d + 1.84);
      neon.postSection(x, h - .56, z, w + .14, .32, tint, 0, d + .14);
      // Raised kerb and a colonnade around the ground floor.
      detail.box(x, .065, z, w + 1.96, .19, d + 1.96, 0x767894);
      for (const side of [-1, 1]) {
        const px = x + side * (w/2+.48);
        for (let j = -2; j <= 2; j++) detail.box(px, 2.08, z + j*d*.22, .41, 3.84, .48, 0x57607b);
      }
      if (h > 10) {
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
    } else if (b.mat === 'pier') {
      solids.box(x, h / 2, z, w, h, d, 0x536886);
      neon.postSection(x, 1.3, z, w+.06, .35, 0xffba57, 0, d+.06);
    }
  }
  for (const { x, z, side, tint } of lamps) {
    detail.cylinder(x, 3.1, z, .095, 6.2, 0x8795aa);
    detail.beam(x, 6.1, z, x - side * 2.5, 6.8, z, .15, 0x919db4);
    neon.box(x - side * 2.5, 6.71, z, 1.45, .17, .55, tint);
  }
  // Secondary streets recede into the haze. Keep the distant towers out of the
  // wind solver but give each a solid footprint for free flight.
  for (let a = -9; a <= 9; a++) for (let b = -9; b <= 9; b++) {
    if (Math.max(Math.abs(a), Math.abs(b)) < 4 || a*a + b*b > 85 || rng() < .14) continue;
    const x = 36*a + 5*rng(), z = 36*b + 5*rng(), w = 15 + 14*rng(), d = 15 + 14*rng();
    const h = 18 + 114*rng()**2;
    towers.box(x, h/2, z, w, h, d, windows[Math.floor(rng()*windows.length)]);
    collision.add(boxCollider(new THREE.Vector3(x,h/2,z), new THREE.Vector3(w/2,h/2,d/2)));
    if (h > 83) neon.postSection(x, h-.9, z, w+.23, .64, trim[a*a%4], 0, d+.23);
  }
  towers.build(root, true, facadeMaterial());
  addSigns(root, items);
  lampGlows(root);
  neon.build(root, false, new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }));
  collision.setSurface(detail.build(root).geometry);
}
