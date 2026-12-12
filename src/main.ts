import * as THREE from 'three';
import { applyLanguage, tr, type LabelKey } from './i18n';
import './style.css';
import './pause.css';
import { rateSetpoint } from './controller';
import { stickForRate } from './rates';
import { MotorAudio } from './audio';
import { AnalogNoise } from './analogNoise';
import { DemoMode } from './demo';
import { createDroneModel } from './droneModel';
import { fmtTime, Hud } from './hud';
import { createLayer, HEADSET_NAMES, Headset } from './headset';
import { InputManager } from './input';
import { keycap } from './uiElements';
import { PauseMenu } from './pause';
import { flightDelta, FrameStats } from './frames';
import { Quad } from './quad';
import { CameraStabilizer, stabFovScale } from './stabilizer';
import { ChaseHeading } from './chaseCam';
import { gateDirection } from './race';
import { courseById, type Course } from './courses';
import { recordKey } from './track';
import { RaceTracker } from './race';
import { BestLaps } from './records';
import { fcThrottle, fcThrottleInverse, thrCurve } from './fc';
import { FLIGHT_MODES, loadSettings, saveSettings, STD_BUTTON_NAMES, type ButtonAction, type FlightMode, type ViewMode } from './settings';
import { Tutorial, type TutorialCourseId } from './tutorial';
import { SettingsUI } from './ui';
import { buildWorld, disposeWorld, updateWorld } from './world';
import { indoorZones } from './scenery';
import { configureWind, effectiveWind, WindGrid, WindModel, type WindGridMessage } from './wind';

const PHYSICS_DT = 1 / 1000;
const frames = new FrameStats();
let resolutionLimit = 0;
let adaptive = false;
let renderDirty = true;
const VIEWS: ViewMode[] = ['fpv', 'chase', 'los'];

const settings = loadSettings();
applyLanguage(settings.language);

// ---------------------------------------------------------------- renderer & scene
// The FPV near plane is 2 cm from the lens. Keep centimetre-scale trim distinct
// across the site without clipping the ground or gate when flying close to it.
function createRenderer(): THREE.WebGLRenderer {
  try {
    return new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true, powerPreference: 'high-performance' });
  } catch (error) {
    const panel = document.createElement('section');
    panel.className = 'panel graphics-error';
    panel.setAttribute('role', 'alert');
    const title = document.createElement('h1');
    title.textContent = tr('webglTitle');
    const help = document.createElement('p');
    help.textContent = tr('webglHelp');
    const retry = document.createElement('button');
    retry.className = 'primary';
    retry.textContent = tr('retry');
    retry.onclick = () => location.reload();
    panel.append(title, help, retry);
    document.getElementById('app')!.replaceChildren(panel);
    throw error;
  }
}
const renderer = createRenderer();
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = .94;
document.getElementById('app')!.append(renderer.domElement);
const scene = new THREE.Scene();
const analogNoise = new AnalogNoise();
scene.add(analogNoise);
// the course decides the world, gates, start, pilot spot and elevation (air density)
let course = courseById(settings.courseId);
let world = buildWorld(scene, course, settings.sim.gateSize);
const bestLaps = new BestLaps();

const quad = new Quad();
// wind: the course's prevailing wind; the grid around the buildings is solved in a worker
const wind = new WindModel();
quad.wind = wind;
let windWorker: Worker | null = null;
/** course/direction of the field the worker is solving now ('' = none) */
let windPending = '';
/** (Re)configures the wind; asks the worker for a new field when the course or direction changes. */
function applyWind(): void {
  const spec = effectiveWind(course.wind, settings.wind);
  configureWind(wind, spec, indoorZones(course));
  const key = `${course.id}/${spec.from}`;
  if (wind.grid || windPending === key || spec.speed <= 0) return;
  windWorker ??= new Worker(new URL('./windWorker.ts', import.meta.url), { type: 'module' });
  windWorker.onmessage = (e: MessageEvent<{ courseId: string; grid: WindGridMessage }>) => {
    const g = WindGrid.fromMessage(e.data.grid);
    if (windPending === `${e.data.courseId}/${g.from}`) windPending = '';
    // a field for another course or direction (changed while it was solving) is dropped
    if (e.data.courseId === course.id && g.from === wind.from) wind.grid = g;
    else applyWind();
  };
  windPending = key;
  windWorker.postMessage({ courseId: course.id, from: spec.from });
}
const model = createDroneModel(quad.arm);
const droneRoot = new THREE.Group();
droneRoot.add(model.group);
scene.add(droneRoot);

const fpvMount = new THREE.Object3D();
fpvMount.position.set(0, 0.012, -0.085);
droneRoot.add(fpvMount);
// the FPV camera follows the mount each frame (through the stabilizer) instead of being parented to it
// near plane close to the nose contact sphere (2.5 cm) so the view does not cut into what the nose touches
const fpvCam = new THREE.PerspectiveCamera(80, 1, 0.02, 4000);
const _camN = new THREE.Vector3();
scene.add(fpvCam);
const stabilizer = new CameraStabilizer();
const _mountQ = new THREE.Quaternion();
const _euler = new THREE.Euler();
const extCam = new THREE.PerspectiveCamera(70, 1, 0.05, 4000);
scene.add(extCam);

const input = new InputManager(settings);
const race = new RaceTracker(world.gates);
race.best = bestLaps.get(recordKey(course, world.gateSize));
const hud = new Hud(document.getElementById('hud') as HTMLCanvasElement);
let headset: Headset | null = null;
let hudTime = -Infinity;
const audio = new MotorAudio();
const camPos = new THREE.Vector3();
/** per-motor speed for the motor sound (filled each frame) */
const motorRpm = [0, 0, 0, 0];

// ---------------------------------------------------------------- state
let lostDevice = '';
let simTime = 0;
let flightTime = 0;
let flash = '';
let flashAt = -1e9;
let fps = 60;
const rateSp = new THREE.Vector3();
const prevPos = new THREE.Vector3();
const tmp = new THREE.Vector3();
const chaseTarget = new THREE.Vector3();

function showFlash(msg: string): void {
  flash = msg;
  flashAt = performance.now();
}

function resetDrone(): void {
  renderDirty = true;
  quad.reset(world.start.pos, world.start.yaw);
  race.reset();
  flightTime = 0;
  input.resetKeyboardThrottle();
  extCam.position.copy(world.start.pos).add(new THREE.Vector3(0, 1, 3));
  stabilizer.reset();
  chaseHeading.reset(quad.q);
  turtleOn = false;
}

function applySettings(): void {
  // other gates: the gates (and their colliders and the demo's path) are rebuilt with the world
  if (world.gateSize !== settings.sim.gateSize) rebuildWorld(course);
  const battery = settings.sim.battery && !tutorial.active;
  if (quad.mass !== settings.quad.mass || quad.twr !== settings.quad.twr ||
      quad.motorTau !== settings.quad.motorTau || quad.dragScale !== settings.quad.dragScale ||
      quad.elevation !== course.elevation || quad.batteryEnabled !== battery ||
      quad.vbatSagComp !== settings.fc.vbatSagComp) {
    hover.value = NaN;
    hover.stable = 0;
  }
  quad.configure({ ...settings.quad, ...settings.sim, vbatSagComp: settings.fc.vbatSagComp, elevation: course.elevation, groundCover: course.surface });
  applyWind();
  const ov = tutorial.overrides;
  if (ov) quad.configure(ov);
  // the tutorial teaches the basics in still air
  if (ov) wind.speed = 0;
  fpvMount.rotation.set(THREE.MathUtils.degToRad(settings.quad.cameraTilt), 0, 0);
  stabilizer.reset();
  world.sun.castShadow = settings.graphics.shadows;
  if (resolutionLimit !== settings.graphics.pixelRatio || adaptive !== settings.graphics.adaptive) {
    resolutionLimit = settings.graphics.pixelRatio;
    adaptive = settings.graphics.adaptive;
    frames.reset();
    renderer.setPixelRatio(resolutionLimit);
  }
  onResize();
}

function onResize(): void {
  renderDirty = true;
  const w = window.innerWidth, h = window.innerHeight;
  if (!headset) renderer.setSize(w, h);
  hud.resize(headset?.aspect);
  hudTime = -Infinity;
  const aspect = headset?.aspect ?? w / h;
  const hfov = THREE.MathUtils.degToRad(settings.quad.fov);
  // electronic stabilization crops the image: the visible field of view shrinks
  const half = Math.tan(hfov / 2) * stabFovScale(settings.video.stabilizer);
  fpvCam.fov = THREE.MathUtils.radToDeg(2 * Math.atan(half / aspect));
  fpvCam.aspect = aspect;
  fpvCam.updateProjectionMatrix();
  extCam.aspect = aspect;
  extCam.updateProjectionMatrix();
}
window.addEventListener('resize', onResize);
renderer.domElement.addEventListener('webglcontextrestored', onResize);

const ui = new SettingsUI(settings, input, applySettings);
ui.frameInfo = () => {
  const timing = frames.p95 ? tr('frameTime', {
    p95: (frames.p95 * 1000).toFixed(1), p99: (frames.p99 * 1000).toFixed(1),
  }) : '';
  return tr('renderScale', { scale: renderer.getPixelRatio().toFixed(2) }) + timing;
};
const tutorial = new Tutorial({
  quad,
  settings,
  race,
  input,
  resetDrone,
  applySettings,
  chime: () => settings.audio.enabled && audio.chime(settings.audio.volume),
  turtleActive: () => turtleOn,
});
const demo = new DemoMode({
  quad,
  race,
  input,
  get gates() {
    return world.gates;
  },
  resetDrone,
  flash: showFlash,
  throttleToStick: (out) => fcThrottleInverse(out, settings.fc),
  cameraTilt: () => settings.quad.cameraTilt,
});
tutorial.onDemo = () => startDemo();
ui.flightMode = () => tutorial.mode ?? settings.sim.mode;
ui.setFlightMode = (mode) => {
  if (tutorial.active) tutorial.mode = mode;
  else settings.sim.mode = mode;
};
function startDemo(): void {
  if (tutorial.active) tutorial.stop();
  pause.close();
  lostDevice = '';
  demo.start();
}
/** Starts a tutorial course (default: angle until it is done, then acro). */
function startTutorial(course?: TutorialCourseId): void {
  demo.stop();
  pause.close();
  lostDevice = '';
  tutorial.start(course);
}
/**
 * Switches to another course in place: a new world, gates, records and wind, the drone back on the
 * new pad. Both the settings and pause menus use the same transition.
 */
function switchCourse(id: string): void {
  const next = courseById(id);
  if (next.id === course.id) return;
  wind.grid = null; // the old field belongs to the old buildings
  rebuildWorld(next);
  applySettings(); // elevation, ground cover, wind, shadows
}

/** Builds the world anew (another course, or other gates), with its gates, records and pad. */
function rebuildWorld(next: Course): void {
  demo.stop(); // (restores the pilot's best of what it was flying)
  disposeWorld(scene, world);
  course = next;
  settings.courseId = course.id;
  world = buildWorld(scene, course, settings.sim.gateSize);
  frames.reset();
  race.gates = world.gates;
  race.best = bestLaps.get(recordKey(course, world.gateSize));
  if (tutorial.active) tutorial.handleAction('reset'); // also rebase the step on the new gates
  else resetDrone();
  chaseHeading.reset(quad.q);
  if (import.meta.env.DEV) Object.assign(window, { __sim: { ...(window as unknown as { __sim: object }).__sim, world } });
}
ui.onCourseChange = switchCourse;
// Saved records only (demo laps never count).
ui.bestLap = (id) => bestLaps.get(recordKey(courseById(id), settings.sim.gateSize));
const pause = new PauseMenu(input, ui.bestLap, (id) => {
  switchCourse(id);
  saveSettings(settings);
  showFlash(tr(course.nameKey));
});
input.pauseMenu = pause;

// Keep a status and exit control on the PC even while SteamVR covers the view.
const xrStatus = document.createElement('div');
xrStatus.id = 'xr-status';
const xrLabel = document.createElement('strong');
const xrProgress = document.createElement('small');
let nextStatus = 0;
const xrExit = document.createElement('button');
xrExit.textContent = tr('exitVR');
tutorial.onLanguageChange = language => ui.setLanguage(language);
ui.onLanguageChange = () => {
  tutorial.refreshLanguage();
  xrExit.textContent = tr('exitVR');
  hintDevice = undefined;
  flash = '';
  renderDirty = true;
};
xrExit.onclick = exitHeadset;
xrStatus.append(xrLabel, xrProgress, xrExit);

function exitHeadset(): void {
  void headset?.session.end().catch(() => showFlash(tr('exitOnHeadset')));
}

function switchHeadset(): void {
  if (!headset) return;
  headset.switchMode();
  xrLabel.textContent = HEADSET_NAMES[headset.mode];
  showFlash(xrLabel.textContent);
  onResize();
}

function pauseHeadset(): void {
  wasRunning = false;
  if (!lostDevice && !pause.open) pause.show(course);
}

ui.onStartHeadset = async mode => {
  if (tutorial.active) return tr('endTutorialFirst');
  if (lostDevice) return tr('resumeFirst');
  let session: XRSession | undefined;
  try {
    // Keep requestSession in the trusted button event, before any awaits.
    session = await navigator.xr!.requestSession('immersive-vr');
    const space = await session.requestReferenceSpace('local');
    const layer = await createLayer(session, renderer.getContext(), fpvCam);
    if (!ui.open || lostDevice) {
      await session.end();
      return '';
    }
    headset = new Headset(renderer, scene, hud.canvas, mode, session, space, layer, settings.video);
    session.addEventListener('end', restoreDesktop, { once: true });
    renderer.setAnimationLoop(null);
    session.requestAnimationFrame(frame);
    ui.toggle(false);
    xrLabel.textContent = HEADSET_NAMES[mode];
    xrProgress.textContent = tr('waitingFrame');
    nextStatus = 0;
    document.body.append(xrStatus);
    pause.setExtraActions([[tr('switchDisplay'), switchHeadset], [tr('exitVR'), exitHeadset]]);
    pauseHeadset();
    session.addEventListener('visibilitychange', () => {
      if (session?.visibilityState !== 'visible') pauseHeadset();
    });
    space.addEventListener('reset', () => headset?.rig.recenter());
    frames.reset();
    onResize();
    return '';
  } catch (error) {
    await session?.end().catch(() => {});
    console.warn('WebXR startup failed', error);
    if (error instanceof DOMException && (error.name === 'SecurityError' || error.name === 'NotAllowedError')) {
      return tr('allowVR');
    }
    return tr('vrError');
  }
};

function restoreDesktop(): void {
  headset?.dispose();
  headset = null;
  xrStatus.remove();
  pause.close();
  pause.setExtraActions([]);
  if (!ui.open) pauseHeadset();
  frames.reset();
  onResize();
  renderer.setAnimationLoop(frame);
}

ui.onStartTutorial = (course) => {
  ui.toggle(false);
  startTutorial(course);
};
ui.onStartDemo = () => {
  ui.toggle(false);
  startDemo();
};

input.flightEnabled = () => !pause.open && !lostDevice && !ui.open && !tutorial.offering &&
  (headset ? headset.session.visibilityState === 'visible' : !document.hidden);
input.onDeviceLost = (name) => {
  if (tutorial.offering) return;
  pause.close();
  lostDevice = name || tr('controller');
};
input.onAction = (a) => {
  if (lostDevice && a !== 'menu' && a !== 'pause') return;
  if (headset) {
    if (a === 'menu') return exitHeadset();
    if (a === 'view') return switchHeadset();
    if (a === 'tutorial') return showFlash(tr('afterVR'));
    if (a === 'next' && headset.mode === 'stereo') {
      headset.rig.recenter();
      return showFlash(tr('recentered'));
    }
  }
  if (!ui.open && tutorial.handleAction(a)) return;
  if (a === 'menu') {
    ui.toggle();
    return;
  }
  if (ui.open) return;
  switch (a) {
    case 'tutorial':
      if (tutorial.active) tutorial.stop();
      else startTutorial();
      break;
    case 'demo':
      if (demo.active) demo.stop();
      else startDemo();
      break;
    case 'reset':
      if (demo.active) demo.stop();
      else resetDrone();
      break;
    case 'mode': {
      const from = ui.flightMode();
      const mode = FLIGHT_MODES[(FLIGHT_MODES.indexOf(from) + 1) % FLIGHT_MODES.length];
      ui.setFlightMode(mode);
      if (!tutorial.active) saveSettings(settings);
      showFlash(MODE_OSD[mode]);
      break;
    }
    case 'turtle':
      if (demo.active) break;
      if (turtleOn) {
        setTurtle(false);
        showFlash(tr('turtleOff'));
      } else if (quad.grounded) {
        setTurtle(true); // the HUD shows TURTLE MODE and how to use it
      } else showFlash(tr('landFirst'));
      break;
    case 'view':
      settings.sim.view = VIEWS[(VIEWS.indexOf(settings.sim.view) + 1) % VIEWS.length];
      saveSettings(settings);
      break;
    case 'pause':
      if (lostDevice && settings.input.source === 'auto' && settings.input.gamepadIndex >= 0 && !input.getGamepad()) {
        showFlash(tr('chooseInput'));
        break;
      }
      if (lostDevice && input.source === 'gamepad' && !input.neutral()) {
        showFlash(tr('neutral'));
        break;
      }
      if (lostDevice) lostDevice = '';
      else pause.show(course);
      break;
    case 'mute':
      settings.audio.enabled = !settings.audio.enabled;
      saveSettings(settings);
      showFlash(tr(settings.audio.enabled ? 'soundOn' : 'soundOff'));
      break;
  }
};

/** OSD names of the flight modes. */
const MODE_OSD: Record<FlightMode, string> = { angle: 'ANGLE', trainer: 'TRAINER', acro: 'ACRO' };
/** mixer throttle of the last physics step (what the motors were asked for) */
let lastMixerThrottle = 0;
/** turtle mode (flip over after crash) engaged */
let turtleOn = false;
/** time the crashed quad has been resting upright */
let crashRest = 0;
/** time the crashed quad has been at rest (any orientation); the crash hint waits for it */
let crashStill = 0;
/** time an armed quad has been lying tipped over */
let tippedRest = 0;

function setTurtle(on: boolean): void {
  turtleOn = on;
  quad.armed = false;
  if (!on) quad.turtle = null;
}

/** "key" on the keyboard, or the button assigned to the action on the active controller. */
function control(a: ButtonAction, key: string): string {
  const pad = input.source === 'gamepad' ? input.getGamepad() : null;
  if (!pad) return key;
  const i = input.profileFor(pad).buttons[a];
  return i < 0 ? tr('unassigned') : (pad.mapping === 'standard' && STD_BUTTON_NAMES[i]) || tr('button', { index: i });
}

/** After a crash: turtle mode ends once upright, and a quad resting upright can be re-armed. */
function updateRecovery(dt: number): void {
  const upright = quad.upInBody(_up).y > 0.85 && quad.grounded && quad.w.length() < 1.5;
  if (turtleOn && upright) {
    setTurtle(false);
    quad.crashed = false;
    showFlash(tr('upright'));
  }
  const still = quad.grounded && quad.vel.length() < 0.3 && quad.w.length() < 1;
  // tipped over and stuck without a crash (a soft flip, or left armed): there is no disarm switch, so
  // treat it like a crash instead of letting the motors fight the ground; turtle / reset hints follow
  const tipped = quad.upInBody(_up).y < Math.cos(THREE.MathUtils.degToRad(25));
  tippedRest = !quad.crashed && !turtleOn && !demo.active && tipped && still ? tippedRest + dt : 0;
  if (tippedRest > 0.7) {
    quad.armed = false;
    quad.crashed = true;
    tippedRest = 0;
  }
  crashStill = quad.crashed && still ? crashStill + dt : 0;
  crashRest = quad.crashed && !turtleOn && !demo.active && upright && quad.vel.length() < 0.3 ? crashRest + dt : 0;
  if (crashRest > 0.8) {
    quad.crashed = false; // disarmed: lower the throttle to re-arm
    crashRest = 0;
  }
}

// ---------------------------------------------------------------- loop
/** consumed-capacity alarm: on once the mAh drawn reaches the setting (0 = off) */
function capAlarmOn(): boolean {
  const a = settings.osd.capAlarmMah;
  return quad.batteryEnabled && a > 0 && quad.battery.usedAh * 1000 >= a;
}
let capAlarmShown = false;
/** Flash LAND SOON once when the alarm trips (the OSD line then stays on). */
function checkCapAlarm(): void {
  const on = capAlarmOn();
  if (on && !capAlarmShown && !demo.active) showFlash(tr('landSoon'));
  capAlarmShown = on;
}

function stepPhysics(dt: number): void {
  world.collision.broadphase(quad.pos, 3 + quad.vel.length() * dt * 2);
  let acc = dt;
  while (acc > 1e-9) {
    const h = Math.min(PHYSICS_DT, acc);
    let throttle: number;
    if (demo.active) throttle = demo.control(h, rateSp);
    else {
      rateSetpoint(input.sticks, quad, settings, rateSp, tutorial.mode ?? settings.sim.mode);
      throttle = tutorial.unlimited ? thrCurve(input.sticks.throttle, settings.fc) : fcThrottle(input.sticks.throttle, settings.fc);
    }
    lastMixerThrottle = throttle;
    // turtle: stick direction in the body frame (right = +x, forward = -z)
    quad.turtle = turtleOn ? { x: input.sticks.roll, z: -input.sticks.pitch } : null;
    prevPos.copy(quad.pos);
    const faults = quad.faults;
    quad.step(h, throttle, rateSp, world.collision);
    if (quad.faults !== faults) console.warn('physics: state or command was not finite, dropped', { throttle, rateSp: rateSp.toArray(), pos: quad.pos.toArray() });
    simTime += h;
    acc -= h;
    if (!quad.crashed) {
      const ev = race.update(prevPos, quad.pos, simTime, !tutorial.active);
      if (ev?.kind === 'start') showFlash(tr('goRace'));
      else if (ev?.kind === 'lap') {
        if (demo.active) showFlash(tr('demoLapTime', { time: fmtTime(ev.time) }));
        else {
          showFlash(tr('lapTime', { time: fmtTime(ev.time) }) + (ev.best ? `  ${tr('newBest')}` : ''));
          if (ev.best) bestLaps.submit(recordKey(course, world.gateSize), ev.time);
        }
      }
    }
  }
}

/** chase camera heading that does not swing round in flips */
const chaseHeading = new ChaseHeading();
let lastView: ViewMode | '' = '';

/**
 * Rendering only: if the near plane would poke into the ground or a collider (nose on the ground,
 * resting against a gate, upside down after a crash), slide the camera out along the contact
 * normal. The clearance is the distance to the near plane's corners, where the frustum is widest.
 */
function keepCameraOutside(cam: THREE.PerspectiveCamera): void {
  const tv = Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2);
  // Allow room for a displaced eye as well as the near plane when looking sideways.
  const clearance = headset?.mode === 'stereo' ? .085 :
    cam.near * Math.sqrt(1 + tv * tv * (1 + cam.aspect * cam.aspect)) + 0.002;
  for (let i = 0; i < 3; i++) {
    const depth = world.collision.query(cam.position, clearance, _camN);
    if (depth <= 0) break;
    cam.position.addScaledVector(_camN, depth);
  }
}

function updateCameras(dt: number): THREE.PerspectiveCamera {
  const view = headset ? 'fpv' : settings.sim.view;
  const prevView = lastView;
  lastView = view;
  model.group.visible = view !== 'fpv';
  if (view === 'fpv') {
    droneRoot.updateMatrixWorld();
    fpvMount.getWorldPosition(fpvCam.position);
    fpvMount.getWorldQuaternion(_mountQ);
    fpvCam.quaternion.copy(stabilizer.update(_mountQ, dt, settings.video.stabilizer, settings.video.horizonLock));
    keepCameraOutside(fpvCam);
    return fpvCam;
  }
  stabilizer.reset();
  if (view === 'chase') {
    if (prevView !== 'chase') chaseHeading.reset(quad.q);
    const fwd = chaseHeading.update(quad.q, dt);
    chaseTarget.copy(quad.pos).addScaledVector(fwd, -2.2).add(new THREE.Vector3(0, 0.8, 0));
    chaseTarget.y = Math.max(chaseTarget.y, 0.3);
    extCam.position.lerp(chaseTarget, dt === 0 ? 1 : 1 - Math.exp(-dt * 10));
    extCam.fov = 75;
    extCam.lookAt(quad.pos);
  } else {
    extCam.position.copy(world.pilot);
    const d = world.pilot.distanceTo(quad.pos);
    extCam.fov = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(2 * Math.atan(4 / Math.max(d, 0.1))), 15, 75);
    extCam.lookAt(quad.pos);
  }
  extCam.updateProjectionMatrix();
  return extCam;
}

const HINT_ACTIONS: [ButtonAction, string, LabelKey][] = [
  ['pause', 'P', 'pauseCourse'],
  ['menu', 'Esc', 'settings'],
  ['reset', 'R', 'reset'],
  ['tutorial', 'T', 'tutorial'],
  ['demo', 'G', 'demo'],
  ['mode', 'M', 'mode'],
  ['view', 'C', 'view'],
];
const hintEl = document.createElement('div');
hintEl.id = 'hint';
let hintDevice: string | null | undefined;

/** Mount only after rendering the first flight frame. Bindings may change
 * in settings, but a steady flight needs no DOM updates. */
function updateHint(): void {
  if (ui.open) {
    hintDevice = undefined;
    return;
  }
  const device = input.source === 'gamepad' ? input.gamepadName : null;
  if (device === hintDevice) return;
  hintDevice = device;
  const pad = device !== null ? input.getGamepad() : null;
  const bindings = pad && input.profileFor(pad).buttons;
  const add = (key: string, label: string) => {
    const item = document.createElement('span');
    item.append(keycap(key), label);
    hintEl.append(item);
  };
  hintEl.replaceChildren();
  for (const [action, key, label] of HINT_ACTIONS) {
    if (bindings && bindings[action] < 0) continue;
    add(control(action, key), tr(label));
  }
  if (!pad) {
    add('W S', tr('throttle'));
    add('A D', tr('yaw'));
    add('← ↑ ↓ →', tr('pitchRoll'));
  }
  if (!hintEl.childElementCount) add('Esc', tr('bindHint'));
  if (!hintEl.isConnected) document.body.append(hintEl);
}

/**
 * What the autopilot "does with the sticks": its rate setpoint mapped back through the pilot's rates
 * (as in acro) and its throttle back through the FC throttle curve, so the overlay shows the inputs
 * a pilot would make to fly the same line.
 */
const _demoSticks = { throttle: 0, yaw: 0, pitch: 0, roll: 0 };
function demoSticks(): typeof _demoSticks {
  const DEG = 180 / Math.PI;
  // rate setpoint is body (x, y, z) = (-pitch, -yaw, -roll) in rad/s
  _demoSticks.pitch = stickForRate(-rateSp.x * DEG, settings.rates.pitch);
  _demoSticks.yaw = stickForRate(-rateSp.y * DEG, settings.rates.yaw);
  _demoSticks.roll = stickForRate(-rateSp.z * DEG, settings.rates.roll);
  _demoSticks.throttle = fcThrottleInverse(demo.throttle, settings.fc);
  return _demoSticks;
}

function demoBanner(): string {
  const pad = input.source === 'gamepad' ? input.getGamepad() : null;
  const head = tr('demoHead');
  if (!pad) return `${head} — ${tr('keyboardHandover')}`;
  const p = input.profileFor(pad);
  const name = (i: number) => (i < 0 ? '' : (pad.mapping === 'standard' && STD_BUTTON_NAMES[i]) || tr('button', { index: i }));
  const parts = [`${head} — ${tr('padHandover')}`];
  if (p.buttons.demo >= 0) parts.push(tr('endDemo', { key: name(p.buttons.demo) }));
  if (p.buttons.view >= 0) parts.push(tr('demoView', { key: name(p.buttons.view) }));
  return parts.join(' · ');
}

/**
 * Hover throttle as a pilot would read it from the blackbox: the mixer throttle (after the transmitter and FC
 * throttle processing), averaged while the quad holds altitude level and still. Being downstream of all
 * the shaping, it stays valid when those settings change.
 */
const hover = { value: NaN, avg: 0, stable: 0 };
const _up = new THREE.Vector3();
function measureHover(dt: number): void {
  const level = quad.upInBody(_up).y > Math.cos(THREE.MathUtils.degToRad(10));
  const steady =
    quad.armed && !quad.crashed && !demo.active && !quad.grounded && quad.pos.y > 0.5 && Math.abs(quad.vel.y) < 0.3 && quad.vel.length() < 2 && level;
  if (!steady) {
    hover.stable = 0;
    return;
  }
  const v = lastMixerThrottle;
  // restart the average at the start of each steady stretch, keep the last good value meanwhile
  hover.avg = hover.stable === 0 ? v : hover.avg + (v - hover.avg) * (1 - Math.exp(-dt / 1.0));
  hover.stable += dt;
  if (hover.stable > 2) hover.value = hover.avg;
}
ui.hoverMeasurement = () => (isFinite(hover.value) ? { mixer: hover.value, live: hover.stable > 2 } : null);

function prepareFlight(dt: number): THREE.PerspectiveCamera {
  droneRoot.position.copy(quad.pos);
  droneRoot.quaternion.copy(quad.q);
  model.props.forEach((p, i) => {
    const dir = i === 0 || i === 3 ? 1 : -1;
    p.rotation.y += dir * quad.motor[i] * dt * 300;
    p.visible = quad.motor[i] < 0.15;
    const disc = model.discs[i];
    (disc.material as THREE.MeshBasicMaterial).opacity = Math.min(0.35, quad.motor[i] * 1.2);
    disc.visible = quad.motor[i] > 0.05;
  });
  world.setTarget(race.next);
  const cam = updateCameras(dt);
  analogNoise.update(cam === fpvCam ? settings.video.analogNoise : 0, simTime, cam.aspect, headset?.mode === 'stereo');
  cam.updateMatrixWorld();
  cam.getWorldPosition(camPos);
  updateWorld(world, camPos, simTime, model.group.visible);
  for (const sock of world.windsocks) sock.update(wind, dt);
  renderDirty = false;
  return cam;
}

let last = performance.now();
let wasRunning = false;
document.addEventListener('visibilitychange', () => {
  last = performance.now();
  wasRunning = false;
  renderDirty = true;
});
function frame(now: number, xrFrame?: XRFrame): void {
  let pose: XRViewerPose | null = null;
  if (xrFrame) {
    if (!headset) return;
    headset.session.requestAnimationFrame(frame);
    pose = xrFrame.getViewerPose(headset.space) ?? null;
    if (!pose?.views.length) {
      xrProgress.textContent = tr('waitingPose');
      pauseHeadset();
      return;
    }
  }
  const rawDt = (now - last) / 1000;
  last = now;
  const dt = wasRunning ? flightDelta(rawDt) : 0;

  input.update(dt);
  ui.update();
  const running = input.flightEnabled();
  if (running) demo.update();

  // arming: lower throttle to arm after reset
  // like Betaflight's small_angle check: no arming while tilted more than 25° (e.g. upside down)
  const level = quad.upInBody(_up).y > Math.cos(THREE.MathUtils.degToRad(25));
  const canArm = running && !demo.active && !quad.armed && !quad.crashed && !turtleOn && level;
  const needThrottleDown = canArm && input.sticks.throttle >= 0.05;
  // auto-arm (stands in for the arm switch): throttle low and the other sticks centred, so a stick
  // still held over (e.g. from turtle mode) can't make airmode tumble the quad the moment it arms
  if (canArm && input.neutral()) quad.armed = true;

  if (running) {
    if (wasRunning && rawDt > 0) {
      fps += (1 / rawDt - fps) * 0.05;
      const ratio = renderer.getPixelRatio();
      const next = frames.sample(rawDt, ratio, resolutionLimit, adaptive);
      if (!headset && next !== ratio) renderer.setPixelRatio(next);
    }
    stepPhysics(dt);
    if (quad.armed) flightTime += dt;
    measureHover(dt);
    checkCapAlarm();
    updateRecovery(dt);
  }
  tutorial.update(dt, running);

  // Only the tracked view changes during an immersive pause.
  const view = headset ? 'fpv' : settings.sim.view;
  const changed = running || renderDirty || lastView !== view;
  let cam = view === 'fpv' ? fpvCam : extCam;
  if (changed) cam = prepareFlight(running ? dt : 0);
  if (!headset) {
    if (changed) renderer.render(scene, cam);
    updateHint();
  }
  wasRunning = running;

  // sound
  const fpv = view === 'fpv';
  const dist = fpv ? 0 : camPos.distanceTo(quad.pos);
  const radial = dist > 0.01 ? tmp.subVectors(quad.pos, camPos).dot(quad.vel) / dist : 0;
  for (let i = 0; i < 4; i++) motorRpm[i] = quad.motorRpm(i);
  audio.update({
    rpm: motorRpm,
    speed: quad.vel.length(),
    distance: dist,
    radialVelocity: fpv ? 0 : radial,
    volume: settings.audio.enabled ? settings.audio.volume : 0,
    active: running,
  });
  if (quad.lastImpact > 0) {
    if (settings.audio.enabled) audio.impact(quad.lastImpact, dist);
    if (quad.lastImpact > 2) input.rumble(quad.crashed ? 1 : quad.lastImpact / 10, quad.crashed ? 400 : 120);
    quad.lastImpact = 0;
  }

  if (headset && pose) {
    const guide = headset.prepare(fpvCam, pose);
    // The telemetry texture need not be repainted and uploaded at headset rate.
    const refresh = now - hudTime >= 1000 / 36 - 1;
    if (refresh) {
      drawHud(guide, needThrottleDown);
      if (pause.open) {
        const shortcut = headset.mode === 'stereo' ? '   ' + tr('centerView', { key: control('next', 'Enter') }) : '';
        hud.drawPause(pause.display(), HEADSET_NAMES[headset.mode], shortcut);
      }
      hudTime = now;
    }
    headset.render(fpvCam, changed, refresh);
    if (now >= nextStatus) {
      const layer = headset.session.renderState.baseLayer;
      xrProgress.textContent = `${tr('rendering')}   ${layer?.framebufferWidth} × ${layer?.framebufferHeight}   ${pause.open ? tr('pause') : Math.round(fps) + ' fps'}`;
      nextStatus = now + 500;
    }
  } else if (!pause.open || changed) drawHud(cam, needThrottleDown);
}

function drawHud(guide: THREE.PerspectiveCamera, needThrottleDown: boolean): void {
  const b = quad.battery;
  // craft attitude for the OSD horizon (body: -Z forward, +X right)
  _euler.setFromQuaternion(quad.q, 'YXZ');
  const fpvView = !!headset || settings.sim.view === 'fpv';
  hud.draw({
    horizon: fpvView && settings.osd.horizon ? { roll: -_euler.z, pitch: _euler.x } : null,
    sidebars: fpvView && settings.osd.sidebars,
    mode: demo.active ? 'DEMO' : turtleOn ? 'TURTLE' : MODE_OSD[ui.flightMode()],
    // decided once the quad has come to rest, so it does not flicker while it tumbles. Resting upright
    // re-arms by itself (updateRecovery); on its back or side it needs turtle mode or a reset.
    crashHint:
      quad.crashed && crashStill > 0.5 && quad.upInBody(_up).y < 0.85
        ? tr('recover', { flip: control('turtle', 'F'), reset: control('reset', 'R') })
        : '',
    turtle: turtleOn ? tr('flipStick', { key: control('turtle', 'F') }) : '',
    view: headset ? (headset.mode === 'stereo' ? 'VR' : 'FPV') : settings.sim.view.toUpperCase(),
    armed: quad.armed,
    crashed: quad.crashed,
    needThrottleDown,
    paused: !!lostDevice,
    // like Betaflight's OSD: the throttle channel (after the transmitter), not the motor command
    throttle: demo.active ? fcThrottleInverse(demo.throttle, settings.fc) : input.sticks.throttle,
    hSpeed: settings.osd.hSpeed ? Math.hypot(quad.vel.x, quad.vel.z) : null,
    vSpeed: settings.osd.vSpeed ? quad.vel.y : null,
    speedUnit: settings.osd.speedUnit,
    altitude: quad.pos.y,
    voltage: b.voltage,
    cells: b.cells,
    cellFiltered: b.vFiltered / b.cells,
    remainingPct: settings.osd.batteryPct ? (1 - b.usedAh / b.capacityAh) * 100 : null,
    capAlarm: capAlarmOn(),
    mAh: b.usedAh * 1000,
    current: b.current,
    batteryEnabled: quad.batteryEnabled,
    flightTime,
    lapTime: race.currentLap(simTime),
    lastLap: race.last,
    bestLap: race.best,
    laps: race.laps.length,
    nextGate: race.next,
    gateDirection: settings.sim.gateGuide ? gateDirection(world.gates[race.next], guide) : null,
    gateCount: world.gates.length,
    raceStarted: race.started,
    flash,
    flashAge: (performance.now() - flashAt) / 1000,
    inputSource: input.source === 'gamepad' ? 'PAD' : 'KEY',
    fps,
    soundHint: settings.audio.enabled && !audio.started,
    sticks: tutorial.active || settings.sim.showSticks ? (demo.active ? demoSticks() : input.sticks) : null,
    banner: lostDevice ? tr('lostPad', { name: lostDevice.slice(0, 22) }) : demo.active ? demoBanner() : '',
  });
}

applySettings();
resetDrone();
tutorial.offerIfFirstVisit();
if (import.meta.env.DEV) Object.assign(window, { __sim: { quad, settings, race, fpvCam, world, scene, model, audio, tutorial, demo, input, ui, renderer, wind } });
renderer.setAnimationLoop(frame);
