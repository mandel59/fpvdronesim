import * as THREE from 'three';
import { Batch } from './geometry';
import { seededRng } from './rng';

/** One seamless bed sequence for the whole valley. The height coordinate is
 * warped in world space so neighbouring pinnacles share the same outcrops. */
function sandstone() {
  const rnd = seededRng(412);
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 512;
  const g = c.getContext('2d')!;
  const tones = ['#d47748', '#c16440', '#b95a39', '#e38759', '#dc7340', '#ae5036', '#dd8c59'];
  for (let y = 0; y < c.height;) {
    const h = Math.floor(5 + rnd() * 52);
    g.fillStyle = tones[Math.floor(rnd() * tones.length)];
    g.fillRect(0, y, 256, h);
    g.fillStyle = '#ffcd8e65';
    g.fillRect(0, y, 256, 2);
    g.fillStyle = '#451b1338';
    g.fillRect(0, y + h - 3, 256, 3);
    y += h;
  }
  for (let i = 0; i < 7000; i++) {
    g.fillStyle = rnd() > .5 ? '#ffc69123' : '#6629151f';
    g.fillRect(rnd() * 256, rnd() * 512, rnd() * 37, rnd() * 2);
  }
  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

export function addCanyon(root: THREE.Group, solids: Batch, geometry: THREE.BufferGeometry) {
  const mesh = new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({ map: sandstone(), vertexColors: true }));
  mesh.castShadow = mesh.receiveShadow = true;
  root.add(mesh);
  const rnd = seededRng(603);
  const scree = new Batch();
  // Rubble and dry scrub gather in fans at the feet of the escarpments.
  for (let i = 0; i < 94; i++) {
    const z = 60 - rnd() * 148;
    let x = (rnd() < .5 ? -78 : -38) + rnd() * 2;
    if (z > 10) x = rnd() * 156 - 84;
    else if (i % 4 === 0) x = 47 + rnd() * 7;
    const size = z < 10 ? .8 : .39;
    for (let k = 0; k < 8; k++) {
      const r = .08 + rnd() ** 3 * size;
      scree.clump(x + rnd() * 3, .18 * r, z + rnd() * 4, r, r * .65, r * .78, rnd() > .5 ? 0xb96540 : 0xd38758, true);
    }
    if (i % 3 === 0) {
      for (let j = 0; j < 8; j++) {
        const a = j * 2.4;
        scree.beam(x, .02, z, x + .42 * Math.cos(a), .24 + rnd() * .45, z + .42 * Math.sin(a), .096, 0x8e9149);
      }
    }
  }
  scree.build(root, false);
  for (const [x, z, h] of [[-76, 21, 3.7], [-39, 3, 2.6], [-47, -32, 4.1], [38, 22, 3.5], [5, 44, 2.1], [-71, 44, 3.9], [43, -6, 3.2]]) {
    solids.cylinder(x, h / 2, z, .22, h, 0x567445);
    for (const k of [-1, 1]) {
      const a = h * (k > 0 ? .53 : .32);
      solids.beam(x, a, z, x + k * .67, a + .16, z, .29, 0x537540);
      solids.cylinder(x + k * .67, a + .59, z, .15, .96, 0x72914f);
    }
  }
}
