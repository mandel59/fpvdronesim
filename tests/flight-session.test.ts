import { afterEach, describe, expect, it, vi } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { Calibration, InputManager } from '../src/input';
import { SettingsPad } from '../src/settingsNavigation';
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

describe('settings input', () => {
  it('keeps keyboard control when Permissions Policy blocks the gamepad API', () => {
    const { input, key } = controls();
    vi.stubGlobal('navigator', { getGamepads() { throw new DOMException('Denied', 'SecurityError'); } });
    expect(input.getGamepad()).toBeNull();
    key('KeyW');
    input.update(.1);
    expect(input.source).toBe('keyboard');
    expect(input.sticks.throttle).toBeGreaterThan(0);
  });

  it('pauses for a lost pad if gamepad access is revoked during flight', () => {
    const { input } = controls([pad(0, 0)]);
    input.onDeviceLost = vi.fn();
    input.update(.01);
    vi.stubGlobal('navigator', { getGamepads() { throw new DOMException('Denied', 'SecurityError'); } });
    input.update(.01);
    expect(input.onDeviceLost).toHaveBeenCalledWith('pad 0');
    expect(input.source).toBe('keyboard');
  });

  function sample(buttons: number[], y = 0, index = 0): Gamepad {
    return {
      ...pad(index, y), axes: [y, y, -y, -y],
      buttons: Array.from({ length: 16 }, (_, i) => ({
        pressed: buttons.includes(i), touched: buttons.includes(i), value: Number(buttons.includes(i)),
      })),
    };
  }

  it('leaves Tab alone in flight and gives the open menu exclusive keyboard input', () => {
    const { input, key } = controls();
    const menu = { open: false, keydown: vi.fn() };
    input.settingsMenu = menu;
    input.onAction = vi.fn();
    const tab = Object.assign(new Event('keydown', { cancelable: true }), { code: 'Tab' });
    window.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);
    expect(input.onAction).not.toHaveBeenCalled();
    key('Escape');
    expect(input.onAction).toHaveBeenCalledExactlyOnceWith('menu');
    menu.open = true;
    for (const code of ['Tab', 'KeyR', 'ArrowRight', 'Space', 'Enter', 'Escape']) key(code);
    expect(menu.keydown).toHaveBeenCalledTimes(6);
    expect(input.onAction).toHaveBeenCalledTimes(1);
    expect(input.anyFlightKey()).toBe(false);
  });

  it('keeps all four axes live without using them as menu input or triggering flight commands', () => {
    const pads = [sample([])];
    const { input } = controls(pads);
    const menu = { open: false, keydown: vi.fn() };
    input.settingsMenu = menu;
    const actions: string[] = [];
    input.onAction = a => {
      actions.push(a);
      if (a === 'menu') menu.open = true;
    };
    input.flightEnabled = () => !menu.open;
    const nav = new SettingsPad();
    const poll = (buttons: number[], y = 0) => {
      pads[0] = sample(buttons, y);
      input.update(.016);
      return menu.open ? nav.poll(pads[0], 8, false, 0) : null;
    };
    poll([]);
    expect(poll([8, 0])).toBeNull();
    expect(poll([], -1)).toBeNull();
    expect(input.sticks).toEqual({ throttle: 1, yaw: -1, pitch: -1, roll: 1 });
    expect(poll([], 1)).toBeNull();
    expect(poll([12])).toBe('up');
    expect(poll([13])).toBe('down');
    expect(poll([14])).toBe('left');
    expect(poll([15])).toBe('right');
    expect(poll([4])).toBe('previousTab');
    expect(poll([5])).toBe('nextTab');
    expect(poll([0])).toBe('select');
    expect(poll([1])).toBe('back');
    expect(poll([8, 13])).toBe('close');
    menu.open = false;
    poll([8, 13]);
    expect(actions).toEqual(['menu']);
  });

  it('repeats only directions and ignores captures and held buttons on replacement pads', () => {
    const nav = new SettingsPad();
    const poll = (t: number, buttons: number[], capture = false, index = 0) =>
      nav.poll(sample(buttons, 0, index), 8, capture, t);
    expect(poll(0, [8])).toBeNull();
    expect(poll(20, [15])).toBe('right');
    expect(poll(300, [15])).toBeNull();
    expect(poll(420, [15])).toBe('right');
    expect(poll(421, [15])).toBeNull();
    expect(poll(540, [15])).toBe('right');
    expect(poll(600, [0])).toBe('select');
    expect(poll(1200, [0])).toBeNull();
    expect(poll(1300, [1], true)).toBeNull();
    expect(poll(2100, [1])).toBeNull();
    expect(poll(2200, [13], false, 1)).toBeNull();
    expect(poll(3000, [13], false, 1)).toBeNull();
  });
});

describe('pause menu input', () => {
  function controller(mapping: GamepadMappingType = 'standard') {
    const pads: (Gamepad | null)[] = [{ ...pad(0, 0), mapping }];
    const { input } = controls(pads);
    const actions: string[] = [];
    const menu = {
      open: false,
      command(action: string) {
        actions.push(action);
        if (action === 'resume') this.open = false;
      },
    };
    input.pauseMenu = menu;
    input.flightEnabled = () => !menu.open;
    input.onAction = action => {
      actions.push('flight:' + action);
      if (action === 'pause') menu.open = true;
    };
    const poll = (pressed: number[] = [], left = 0, right = 0, roll = 0) => {
      pads[0] = {
        ...pads[0]!, axes: [0, left, roll, right],
        buttons: Array.from({ length: 16 }, (_, i) => ({
          pressed: pressed.includes(i), touched: pressed.includes(i), value: Number(pressed.includes(i)),
        })),
      };
      input.update(.016);
    };
    poll();
    return { input, menu, actions, poll, pads };
  }

  it('consumes menu presses once and keeps them out of flight and tutorial controls', () => {
    const { poll, actions } = controller();
    poll([9, 0]); // simultaneous Start and A
    poll([9]);
    poll([13]);
    poll([13]);
    poll([0]);
    poll([0]);
    poll([12]);
    poll([1]);
    poll([8]);
    poll([2, 3, 14]); // left, no mode, view or mute changes
    poll([15]); // right, no turtle mode
    poll([9, 1]);
    poll([9, 1]); // still held after closing
    expect(actions).toEqual(['flight:pause', 'down', 'select', 'up', 'back', 'back', 'up', 'down', 'resume']);
    poll();
    poll([1]);
    expect(actions.at(-1)).toBe('flight:reset');
  });

  it('requires centring before navigation and between stick moves', () => {
    const { poll, actions } = controller();
    poll([9], -.9);
    poll([], -.9);
    poll();
    poll([], .9);
    poll([], .5);
    poll([], .95);
    poll();
    poll([], 0, -.9);
    expect(actions).toEqual(['flight:pause', 'down', 'up']);
  });

  it('lets the right stick navigate horizontally while the left holds throttle', () => {
    const { poll, actions } = controller();
    poll([9], -.8);
    poll([], -.8);
    poll([], -.8, 0, .9);
    poll([0], -.8, 0, .9);
    poll([], -.8);
    poll([], -.8, -.9);
    expect(actions).toEqual(['flight:pause', 'down', 'select', 'up']);
  });

  it('uses the pilot’s reassigned buttons and reports disconnects while paused', () => {
    const { input, poll, actions, pads } = controller();
    Object.assign(input.activeProfile()!.buttons, { pause: 5, next: 4, reset: 6 });
    poll([5]);
    poll([4]);
    poll([6]);
    expect(actions).toEqual(['flight:pause', 'select', 'back']);
    input.onDeviceLost = vi.fn();
    pads[0] = null;
    input.update(.016);
    expect(input.onDeviceLost).toHaveBeenCalledExactlyOnceWith('pad 0');
  });

  it('allows a transmitter with only a pause switch to select using pitch', () => {
    const { input, poll, actions } = controller('');
    input.activeProfile()!.buttons.pause = 2;
    poll([2]);
    poll();
    poll([], -1);
    poll([2]);
    expect(actions).toEqual(['flight:pause', 'down', 'select']);
  });

  it('routes keys exclusively to the menu without zeroing throttle on Space', () => {
    const { input, key } = controls();
    const command = vi.fn();
    input.pauseMenu = { open: true, command };
    input.onAction = vi.fn();
    input.flightEnabled = () => false;
    input.setKeyboardThrottle(.42);
    for (const code of ['ArrowDown', 'Enter', 'KeyW', 'Space', 'Escape', 'KeyR', 'KeyG', 'KeyP']) key(code);
    key('Enter', 'keydown', true);
    input.update(.2);
    expect(command.mock.calls.flat()).toEqual(['down', 'select', 'up', 'select', 'back', 'resume']);
    expect(input.onAction).not.toHaveBeenCalled();
    expect(input.sticks.throttle).toBe(.42);
  });
});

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
