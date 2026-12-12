import * as THREE from 'three';
import type { CollisionWorld } from './collision';
import type { Course } from './courses';
import { Batch } from './geometry';
import { racingLine } from './landscape';
import { seededRng } from './rng';
import type { SceneryItem } from './scenery';
import { mountainRoad, streamChannel, type Terrain } from './terrain';

const red = 0xc63716, lacquer = 0xe34b1c, slate = 0x293335;

function bridge(batch: Batch, items: SceneryItem[]) {
  for (const b of items) {
    if (b.kind !== 'box') continue;
    const { x, y0, z, w, h, d } = b;
    batch.box(x, y0 + h/2, z, w, h, d, b.mat === 'deck' ? 0x733523 : 0x817a6e);
    if (b.mat === 'pier') batch.box(x, 5.7, z, w+.48, .4, d+.4, 0x4d4844);
  }
  const arch = (t: number) => 6.8 + 2.3 * 4*t*(1-t);
  for (let i = 0; i <= 18; i++) {
    const x = 2*i - 30, y = arch(i/18), next = arch((i+1)/18);
    if (i < 18) batch.span(x, y-.4, x+2, next-.4, -6, .8, 4.2, 0x753825);
    for (const side of [-1, 1]) {
      const z = -6 + side * 1.96;
      if (i < 18) {
        batch.span(x, y-.45, x+2, next-.45, z, .98, .54, red);
        for (const h of [.35,.68,1.06]) batch.span(x, y+h, x+2, next+h, z, .13, .16, lacquer);
      }
      batch.box(x, y+.53, z, .24, 1.36, .24, red);
      batch.cylinder(x, y+1.22, z, .167, .12, slate);
      if (i % 3 === 0) batch.clump(x, y+1.38, z, .14,.22,.14, 0xb48942);
    }
  }
  for (const side of [-1, 1]) {
    const z = -6 + side*1.96;
    // End fittings close the open cross sections of the arched girders.
    for (const x of [-30, 6]) batch.box(x, 6.35, z, .19, 1.05, .59, 0x542f22);
    for (let x = 8; x <= 12; x += 2) {
      batch.box(x, 7.33, z, .24, 1.36, .24, red);
      batch.cylinder(x, 8.02, z, .167, .12, slate);
    }
    for (const h of [.35,.68,1.06]) batch.box(9, 6.8+h, z, 6, .13, .16, lacquer);
    for (const x of [-27,-22,-17,-12,-7,-2,3]) {
      const deck = arch((x+30)/36);
      batch.box(x,deck-.96,z, .28,.27,.55,0x602e1a);
      batch.beam(x,deck-1.05,z,x+1.55,deck-.32,z,.18,red);
    }
  }
  // The western steps descend to the forest. The other end meets the road.
  for (let k = 0; k < 17; k++) {
    const h = 6.8 - .4*k;
    batch.box(-30.5-k, h/2, -6, 1, h, 5.6, 0x90897c);
  }
}

/** Reflectors along the drop, with cable barriers on the exposed bends.
 * Position every footing on the same triangles used for ground contacts. */
function roadEdges(batch: Batch, terrain: Terrain) {
  const road = mountainRoad();
  const count = Math.ceil(road.getLength() / 4);
  let last: THREE.Vector3 | undefined;
  for (let i = 0; i <= count; i++) {
    const p = road.getPointAt(i / count), dir = road.getTangentAt(i / count);
    const side = new THREE.Vector3(-dir.z, 0, dir.x).normalize();
    const edge = p.clone().addScaledVector(side, 4.15);
    if (Math.abs(edge.z + 6) < 4 || p.y < 1.4) {
      last = undefined;
      continue;
    }
    const { x, z } = edge;
    const y = edge.y = terrain.heightAt(x, z);
    batch.bandedCylinder(x, z, .105, y-.24, y+1.06, 0xdedbce, [
      [y+.63, y+.71, 0x33383c], [y+.71, y+.84, 0xff9814], [y+.84, y+.93, 0x33383c],
    ]);
    if (last && p.y > 5) {
      for (const h of [.4, .64]) batch.beam(last.x, last.y+h, last.z, x, y+h, z, .056, 0x696962);
    }
    last = edge;
    // The opposite side is cut into broken rock, leaving the road crown clear.
    const rock = p.addScaledVector(side, -6.6);
    const r = 1.85 + .93 * Math.sin(i*2.2);
    batch.clump(rock.x, terrain.heightAt(rock.x, rock.z), rock.z, r, 1.54*r, .95*r, i%2 ? 0x777769 : 0x59625b);
  }
}

export function addStream(root: THREE.Group, course: Course, items: SceneryItem[], collision: CollisionWorld, terrain: Terrain) {
  const near = new Batch(), random = seededRng(631);
  bridge(near, items);
  roadEdges(near, terrain);
  const line = racingLine(course).getPoints(320);
  const clear = (x: number, z: number, r: number) =>
    !line.some(p => (p.x-x)**2 + (p.z-z)**2 < (r+3.4)**2)
    && Math.hypot(course.start.x-x,course.start.z-z) > r+5
    && Math.hypot(course.pilot.x-x,course.pilot.z-z) > r+2
    && !items.some(i => (i.x-x)**2 + (i.z-z)**2 < (r+1)**2);
  const granite = [0x746f65, 0x545958, 0x9b9381, 0x697368, 0x474f50];
  // Place broken outcrops on the margins, with smaller washed stones in the shallows.
  for (let i = 0; i < 510; i++) {
    const z = random()*264 - 132, channel = streamChannel(z);
    const side = random() < .5 ? -1 : 1;
    const x = channel.x + side * (channel.width - 4 + 15*random());
    const r = .22 + 3.9 * random()**3;
    if (!clear(x,z,r) || Math.abs(z+6) < 3+r) continue;
    const y = terrain.heightAt(x,z), h = r * (.4 + .85*random());
    near.clump(x,y,z,r,h,r*(.7+.4*random()),granite[i%5],r<1);
    if (r > 2) near.clump(x,y+h*.56,z,r*.83,h*.38,r*.7,0x687139,true);
  }
  const maples = [0xb72b0f, 0xe2510f, 0xff9e17, 0xc83811, 0xeab22e, 0xc55119];
  const cedars = [0x214f3b, 0x1a493c, 0x386542, 0x254535];
  for (let i = 0; i < 1260; i++) {
    const z = (random()-.5)*348;
    const channel = streamChannel(z);
    const offset = channel.width + 3.8 + 127*random()**1.45;
    const x = channel.x + (random() < .5 ? -offset : offset);
    const local = Math.abs(x) < 73 && Math.abs(z) < 115;
    if (local && (!clear(x,z,4.6) || (Math.abs(z+6)<6 && x>-48 && x<19))) continue;
    const y = terrain.heightAt(x,z);
    const h = 8 + 16*random();
    const trunk = 0x4f3424;
    if (local && random() < .49) {
      const size = h*.37;
      near.cylinder(x,y+size*.34,z,.22,size*.84,trunk);
      const tint = Math.floor(random()*maples.length);
      for (let j = 0; j < 6; j++) {
        const a = j*2.4, r = .7 + .25*size;
        const cx = x+Math.cos(a)*r, cz = z+Math.sin(a)*r, cy = y+size*(.6+j*.09);
        near.beam(x,y+size*.38,z,cx,cy,cz,.19,trunk);
        near.clump(cx,cy,cz,r*1.21,r*.8,r*1.17,maples[(tint + j%2) % maples.length],true);
      }
    } else {
      const radius = 1.55 + h*.104, tint = cedars[i%cedars.length];
      if (local) near.cylinder(x,y+.2*h,z,.24,.54*h,trunk);
      const tiers = local ? 4 : 2;
      for (let j = 0; j < tiers; j++) {
        const f = j / tiers, length = h * (local ? .42 : .86);
        near.cone(x, y + h * (.16 + .69*f) + length*.5 - (local ? 0 : 4), z, radius*(1-.66*f), length, tint);
      }
    }
  }
  // Fallen stones and clusters of ferns break up the long edges of the banks
  // and the trail without adding a draw call per plant.
  for (let i = 0; i < 640; i++) {
    const z = 220*random()-110, channel = streamChannel(z);
    const side = random() < .5 ? -1 : 1;
    const x = i % 3 === 0 ? 42*random() : channel.x + side * (channel.width + random()*6 - 1);
    const y = terrain.heightAt(x,z);
    if (Math.abs(z+6) < 3.2 || !clear(x,z,.7)) continue;
    const r = .12 + .54*random();
    if (Math.abs(x-channel.x) < channel.width + 2) {
      near.clump(x,y,z,r,r*.55,r*.92,granite[i%5],true);
    } else {
      const tint = [0x618035,0x758938,0x597533,0x979338][i%4];
      for (let j = 0; j < 3; j++) {
        const a = j*2.1 + z;
        near.clump(x+r*.72*Math.sin(a), y+.18*r, z+r*.72*Math.cos(a), r*.92, r*(.55+.6*random()), r*.8, tint, true);
      }
    }
  }
  // The bridge, boulders, trunks and canopies share the actual render triangles.
  collision.setSurface(near.build(root).geometry);
}
