import { afterEach, describe, expect, it, vi } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { Calibration, InputManager } from '../src/input';
import { defaultSettings, INPUT_PRESETS } from '../src/settings';
import { DemoMode } from '../src/demo';
import { gateDirection, RaceTracker } from '../src/race';
import { buildGates, gateToWorld } from '../src/track';
import { COURSES } from '../src/courses';
import { G, hoverThrottle, Quad } from '../src/quad';
import { BestLaps } from '../src/records';
import { BrowserStorage } from '../src/storage';
import { flightDelta, FrameStats } from '../src/frames';

afterEach(() => vi.unstubAllGlobals());

function pad(index: number, y: number, button = false): Gamepad {
  return { index, connected: true, id: 'pad ' + index, axes: [0, y, 0, 0], mapping: 'standard',
    timestamp: 0, hapticActuators: [], vibrationActuator: {} as GamepadHapticActuator,
    buttons: [{ pressed: button, touched: button, value: Number(button) }] };
}

function controls(pads: (Gamepad | null)[] = []) {
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('navigator', { getGamepads: () => pads });
  vi.stubGlobal('localStorage', { setItem: vi.fn() });
  const settings = defaultSettings();
  const input = new InputManager(settings);
  const key = (code: string, type = 'keydown', repeat = false) =>
    window.dispatchEvent(Object.assign(new Event(type), { code, repeat }));
  return { settings, input, key };
}

describe('flight input', () => {
  it.each([0, .42])('preserves %s throttle through paused keyboard input', (throttle) => {
    const { input, key } = controls();
    input.setKeyboardThrottle(throttle);
    input.flightEnabled = () => false;
    key('KeyW');
    key('ArrowUp');
    input.update(.84);
    expect(input.sticks.throttle).toBe(throttle);
    key('Space');
    input.update(.1);
    input.flightEnabled = () => true;
    key('KeyW', 'keydown', true);
    input.update(.1);
    expect(input.sticks).toEqual({ throttle, yaw: 0, roll: 0, pitch: 0 });
    key('KeyW', 'keyup');
    key('KeyW');
    input.update(.1);
    expect(input.sticks.throttle).toBeCloseTo(throttle + .07);
  });

  it('never substitutes a different pad for an explicitly chosen one', () => {
    const pads: (Gamepad | null)[] = [pad(0, 0), pad(1, -1, true)];
    const { settings, input } = controls(pads);
    settings.input.gamepadIndex = 0;
    input.onDeviceLost = vi.fn();
    input.onAction = vi.fn();
    input.update(.016);
    pads[0] = null;
    input.update(.016);
    input.update(.016);
    expect(input.getGamepad()).toBeNull();
    expect(input.onDeviceLost).toHaveBeenCalledExactlyOnceWith('pad 0');
    expect(input.onAction).not.toHaveBeenCalled();
    expect(input.sticks.throttle).toBe(0);
  });

  it('reports an automatic change before dispatching buttons on a replacement pad', () => {
    const pads: (Gamepad | null)[] = [pad(0, 0), pad(1, -1, true)];
    const { input } = controls(pads);
    input.onDeviceLost = vi.fn();
    input.onAction = vi.fn();
    input.update(.016);
    pads[0] = null;
    input.update(.016);
    expect(input.onDeviceLost).toHaveBeenCalledExactlyOnceWith('pad 0');
    expect(input.onAction).not.toHaveBeenCalled();
  });

  it('keeps calibration private until confirmed on the same pad and preserves unswept axes', () => {
    const p = INPUT_PRESETS.gamepad.profile();
    p.calibMin = [-.8, -.8];
    p.calibMax = [.8, .8];
    const sweep = new Calibration(pad(0, 0), p);
    sweep.sample(pad(0, -.9), p);
    sweep.sample(pad(0, .95), p);
    expect(sweep.commit(null, null)).toBe(false);
    expect(sweep.commit(pad(1, 0), p)).toBe(false);
    expect(p.calibMin).toEqual([-.8, -.8]);
    expect(p.calibMax).toEqual([.8, .8]);
    expect(sweep.commit(pad(0, 0), p)).toBe(true);
    expect(p.calibMin).toEqual([-.8, -.9]);
    expect(p.calibMax).toEqual([.8, .95]);
  });
});

it('hides the guide for visible gates and points toward gates behind the camera', () => {
  const camera = new PerspectiveCamera(90, 2, .02, 4000);
  const [gate] = buildGates(COURSES[0]);
  gate.center.set(15, 0, -10);
  expect(gateDirection(gate, camera)).toBeNull();
  gate.center.set(0, 15, -10);
  expect(gateDirection(gate, camera)).toBeCloseTo(-Math.PI / 2);
  gate.center.set(-5, 0, 10);
  expect(Math.abs(gateDirection(gate, camera)!)).toBeCloseTo(Math.PI);
  camera.rotation.y = Math.PI;
  camera.updateMatrixWorld();
  expect(gateDirection(gate, camera)).toBeNull();
});

it('continues demo guidance on takeover and times only the next unassisted lap', () => {
  const { input } = controls();
  const gates = buildGates(COURSES[0]);
  const race = new RaceTracker(gates);
  const quad = new Quad();
  const demo = new DemoMode({ input, quad, gates, race, resetDrone: () => race.reset(),
    cameraTilt: () => 12, throttleToStick: (v) => v, flash: () => {} });
  const cross = (i: number, t: number, eligible = true) =>
    race.update(gateToWorld(gates[i], 0, 0, .1), gateToWorld(gates[i], 0, 0, -.1), t, eligible);
  race.best = 50;
  demo.start();
  cross(0, 1);
  cross(1, 3);
  demo.stop(true);
  expect(race.next).toBe(2);
  expect(race.started).toBe(false);
  expect(cross(2, 5)?.kind).toBe('gate');
  expect(cross(0, 10)?.kind).toBe('start');
  expect(race.laps).toEqual([]);
  for (let i = 1; i < gates.length; i++) cross(i, 10 + i);
  expect(cross(0, 42)).toEqual({ kind: 'lap', time: 32, best: true });
  for (let i = 1; i < gates.length; i++) cross(i, 42 + i);
  expect(cross(0, 65, false)).toEqual({ kind: 'lap', time: 23, best: false });
  expect(race.best).toBe(32);
});

it.each(COURSES)('matches the hover warning to the tutorial physics on $id', (course) => {
  for (const twr of [4, 7]) {
    const quad = new Quad({ twr, battery: false, elevation: course.elevation });
    quad.reset(new Vector3(), 0);
    const required = hoverThrottle(twr, course.elevation);
    expect(required).toBeCloseTo(quad.throttleForThrust(quad.mass * G), 7);
    expect(required).toBeGreaterThan(.25);
    expect(required).toBeLessThan(1);
  }
});

it('keeps records and progress in memory when storage is blocked', () => {
  const deny = () => { throw new Error('storage disabled'); };
  const disabled = { getItem: deny, setItem: deny, removeItem: deny };
  vi.stubGlobal('localStorage', disabled);
  const store = new BrowserStorage();
  expect(new BestLaps(disabled).submit('test', 32)).toBe(true);
  expect(new BestLaps(store).submit('test', 30)).toBe(true);
  expect(new BestLaps(store).get('test')).toBe(30);
  store.setItem('progress', '1');
  expect(store.getItem('progress')).toBe('1');
  expect(store.persistent).toBe(false);
});

it('preserves the old record on disk if migration exceeds quota', () => {
  const removeItem = vi.fn();
  vi.stubGlobal('localStorage', { getItem: (key: string) => key.endsWith('bestLap') ? '23' : null,
    setItem: () => { throw new Error('quota'); }, removeItem });
  expect(new BestLaps(new BrowserStorage()).get(COURSES[0].id)).toBe(23);
  expect(removeItem).not.toHaveBeenCalled();
});

it('reduces severe sustained load promptly but ignores a single stall', () => {
  const frames = new FrameStats();
  let ratio = 2;
  for (const dt of [1, .016, .016, .016, .016, .016, .016]) ratio = frames.sample(dt, ratio, 2, true);
  expect(ratio).toBe(2);
  frames.reset();
  for (let i = 0; i < 4; i++) ratio = frames.sample(1, ratio, 2, true);
  expect(ratio).toBe(1.5);
});

it('keeps time at 15 fps, bounds stalls and restores resolution after sustained recovery', () => {
  expect(flightDelta(1 / 15) * 15).toBeCloseTo(1);
  expect(flightDelta(15)).toBe(.1);
  const frames = new FrameStats();
  let ratio = 1;
  const run = (n: number, hz: number, auto = true) => {
    for (let i = 0; i < n; i++) ratio = frames.sample(1 / hz, ratio, 1, auto);
  };
  run(40, 20);
  expect(ratio).toBe(.75);
  expect(frames.p95).toBeCloseTo(.05);
  expect(frames.p99).toBeCloseTo(.05);
  run(200, 20);
  expect(ratio).toBe(.5);
  run(800, 60);
  expect(ratio).toBe(1);
  run(200, 15, false);
  expect(ratio).toBe(1);
});
