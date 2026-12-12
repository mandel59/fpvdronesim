import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { WindModel } from '../src/wind';
import { Windsock } from '../src/windsock';

function steady(speed: number, from = 270) {
  const wind = new WindModel();
  Object.assign(wind, { speed, from, shear: 0, turbulence: 0 });
  return wind;
}

/** Centre of the open tail ring, relative to the bearing in world axes. */
function tip(sock: Windsock) {
  const pos = sock.mesh.geometry.attributes.position;
  const p = new Vector3(), sum = new Vector3();
  for (let i = pos.count - 16; i < pos.count; i++) sum.add(p.fromBufferAttribute(pos, i));
  return sum.divideScalar(16).applyQuaternion(sock.mesh.quaternion);
}

describe('windsock', () => {
  it('hangs in calm air and lifts progressively to horizontal at 7.7 m/s', () => {
    const tips = [0, 2.5, 5, 7.7].map((speed) => {
      const sock = new Windsock(0);
      sock.update(steady(speed), 0);
      return tip(sock);
    });
    expect(tips[0].y).toBeLessThan(-1.2);
    for (let i = 1; i < tips.length; i++) {
      expect(tips[i].x).toBeGreaterThan(tips[i - 1].x);
      expect(tips[i].y).toBeGreaterThan(tips[i - 1].y);
    }
    expect(tips[3].x).toBeCloseTo(.34 + 1.5, 2);
    expect(Math.abs(tips[3].y)).toBeLessThan(.03);
  });

  it('trails a change of direction and settles downwind at different frame rates', () => {
    for (const fps of [30, 120]) {
      const sock = new Windsock(0);
      const wind = steady(8);
      sock.update(wind, 0);
      wind.from = 0;
      for (let i = 0; i < fps / 6; i++) sock.update(wind, 1 / fps);
      const p = tip(sock);
      expect(p.z).toBeGreaterThan(0);
      expect(Math.atan2(p.z, p.x)).toBeLessThan(-sock.mesh.rotation.y);
      for (let i = 0; i < fps; i++) sock.update(wind, 1 / fps);
      expect(tip(sock).z).toBeGreaterThan(1.8);
      wind.speed = 0;
      for (let i = 0; i < 3 * fps; i++) sock.update(wind, 1 / fps);
      expect(tip(sock).y).toBeLessThan(-1.2);
      const resting = tip(sock);
      sock.update(wind, 1 / fps);
      expect(tip(sock)).toEqual(resting);
    }
  });

  it('takes the short turn through the yaw wrap and freezes while paused', () => {
    const sock = new Windsock(1);
    const wind = steady(8, 89);
    sock.update(wind, 0);
    const yaw = sock.mesh.rotation.y;
    wind.from = 91;
    sock.update(wind, .05);
    expect(Math.abs(sock.mesh.rotation.y - yaw)).toBeLessThan(.02);
    const before = tip(sock);
    wind.from = 0;
    sock.update(wind, 0);
    expect(tip(sock)).toEqual(before);
  });

  it('samples the wind at each pole without advancing flight turbulence', () => {
    const wind = steady(5);
    wind.turbulence = .2;
    wind.indoor = [{ x0: -1, x1: 1, y0: 0, y1: 5, z0: -1, z1: 1 }];
    const sheltered = new Windsock(0), exposed = new Windsock(1);
    sheltered.mesh.position.set(0, 3.9, 0);
    exposed.mesh.position.set(5, 3.9, 0);
    sheltered.update(wind, .02);
    exposed.update(wind, .02);
    expect(tip(sheltered).y).toBeLessThan(-1.2);
    expect(tip(exposed).y).toBeGreaterThan(-1);
    expect(wind.total.length()).toBe(0);
    expect(wind.sigma).toBe(0);
  });
});
