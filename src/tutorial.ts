import { tr, type LabelKey, type Language } from './i18n';
import { Vector3 } from 'three';
import { icon, keycap, languageSelect } from './uiElements';
import type { Action, InputManager } from './input';
import { hoverThrottle, type Quad } from './quad';
import type { RaceTracker } from './race';
import { STD_BUTTON_NAMES, type FlightMode, type Settings } from './settings';
import { storage } from './storage';

export interface TutorialHost {
  quad: Quad;
  settings: Settings;
  race: RaceTracker;
  input: InputManager;
  resetDrone: () => void;
  applySettings: () => void;
  chime: () => void;
  /** turtle mode (flip over after crash) is engaged */
  turtleActive: () => boolean;
}

/** Control names for the current input device, used in instructions. */
interface Names {
  device: string;
  thrUp: string;
  thrHold: string;
  thrDown: string;
  yaw: string;
  pitch: string;
  roll: string;
  centerPitchRoll: string;
  next: string;
  reset: string;
  mode: string;
  tutorial: string;
  cancel: string;
  demo: string;
  turtle: string;
}

function names(input: InputManager): Names {
  const pad = input.source === 'gamepad' ? input.getGamepad() : null;
  if (!pad) {
    return {
      device: tr('keyboard'),
      thrUp: tr('keyThrottleUp'),
      thrHold: tr('keyThrottleHold'),
      thrDown: tr('keyThrottleDown'),
      yaw: 'A / D',
      pitch: '↑ / ↓',
      roll: '← / →',
      centerPitchRoll: tr('releaseArrows'),
      next: 'Enter',
      reset: 'R',
      mode: 'M',
      tutorial: 'T',
      cancel: 'Esc',
      demo: 'G',
      turtle: 'F',
    };
  }
  const p = input.profileFor(pad);
  const btn = (i: number, fallback: string) => (i < 0 ? fallback : pad.mapping === 'standard' && STD_BUTTON_NAMES[i] ? STD_BUTTON_NAMES[i] : tr('button', { index: i }));
  const common = {
    yaw: tr('leftX'),
    pitch: tr('rightY'),
    roll: tr('rightX'),
    centerPitchRoll: tr('centerRight'),
    next: p.buttons.next >= 0 ? `${btn(p.buttons.next, '')} / Enter` : 'Enter',
    reset: btn(p.buttons.reset, 'R'),
    mode: btn(p.buttons.mode, 'M'),
    tutorial: btn(p.buttons.tutorial, 'T'),
    demo: btn(p.buttons.demo, 'G'),
    turtle: btn(p.buttons.turtle, 'F'),
    cancel: p.buttons.menu >= 0 ? `${btn(p.buttons.menu, '')} / Esc` : 'Esc',
  };
  if (p.throttleMode === 'trigger') {
    return {
      device: tr('gamepad'),
      thrUp: tr('triggerUp'),
      thrHold: tr('triggerHold'),
      thrDown: tr('triggerDown'),
      ...common,
    };
  }
  if (p.throttleMode === 'spring') {
    return {
      device: tr('gamepad'),
      thrUp: tr('stickUp'),
      thrHold: tr('stickHold'),
      thrDown: tr('stickDown'),
      ...common,
    };
  }
  return {
    device: tr('transmitter'),
    thrUp: tr('radioUp'),
    thrHold: tr('radioHold'),
    thrDown: tr('radioDown'),
    ...common,
  };
}

interface StepState {
  startPos: Vector3;
  startRight: Vector3;
  yawAcc: number;
  /** heading change while flying along, left (+) and right, for the turn steps (rad) */
  leftTurn: number;
  rightTurn: number;
  /** has been up in the air since the step started or the last reset (landing needs a take-off first) */
  airborne: boolean;
  lastHeading: number;
  hold: number;
  startDist: number;
}

interface Step {
  title: LabelKey;
  text: (n: Names) => string;
  tip?: (n: Names) => string;
  /** info steps advance with the "next" button instead of an objective */
  info?: boolean;
  /** reset the drone to the start pad when entering the step */
  reset?: boolean;
  mode?: FlightMode;
  /** objective progress 0..1 (1 = done) */
  check?: (h: TutorialHost, s: StepState, dt: number) => number;
  /** last step of a course: "next" starts this course instead of ending */
  nextCourse?: TutorialCourseId;
}

export type TutorialCourseId = 'angle' | 'acro';

/** Tilt from level (rad). */
function tilt(q: Quad): number {
  return Math.acos(Math.max(-1, Math.min(1, q.upInBody(_up).y)));
}
const _up = new Vector3();

const _f = new Vector3();

function heading(q: Quad): number {
  _f.set(0, 0, -1).applyQuaternion(q.q);
  return Math.atan2(-_f.x, -_f.z);
}

/**
 * Turn objective: left and right heading change, counted only while flying along (so spinning on
 * the spot with yaw does not count). Progress is half per direction, each up to `each` radians.
 */
function turnBothWays(h: TutorialHost, s: StepState, each: number, minSpeed: number): number {
  const hd = heading(h.quad);
  let d = hd - s.lastHeading;
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  s.lastHeading = hd;
  if (h.quad.pos.y > 0.5 && Math.hypot(h.quad.vel.x, h.quad.vel.z) > minSpeed) {
    if (d > 0) s.leftTurn += d;
    else s.rightTurn -= d;
  }
  return (Math.min(each, s.leftTurn) + Math.min(each, s.rightTurn)) / (2 * each);
}

/**
 * Landing objective: resting on the ground, still and within `maxTiltDeg` of level for 1 s. The
 * throttle position does not matter (a quad sitting still is landed), and righting it with turtle
 * mode and letting it settle counts too. It has to have flown first: sitting on the pad after a
 * reset is not a landing.
 */
function landed(h: TutorialHost, s: StepState, dt: number, maxTiltDeg: number): number {
  const q = h.quad;
  if (!q.grounded && q.pos.y > 0.5) s.airborne = true;
  if (!s.airborne) return 0; // still sitting where it was reset: take off first
  const ok = q.grounded && q.vel.length() < 0.5 && q.w.length() < 1 && tilt(q) < (maxTiltDeg * Math.PI) / 180 && !h.turtleActive();
  s.hold = ok ? s.hold + dt : 0;
  return s.hold;
}

function horizDist(a: Vector3, b: Vector3): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

/** Angle course: the basics with self-levelling. */
const ANGLE_STEPS: Step[] = [
  {
    title: 'welcome',
    info: true,
    text: n => tr('welcomeLesson', n),
  },
  {
    title: 'stickRoles',
    info: true,
    text: n => tr('stickLesson', n),
  },
  {
    title: 'takeoff',
    reset: true,
    mode: 'angle',
    text: n => tr('takeoffTask', n),
    tip: () => tr('altHint'),
    check: (h) => h.quad.pos.y / 2,
  },
  {
    title: 'hover',
    text: n => tr('hoverTask', n),
    tip: () => tr('hoverTip'),
    check: (h, s, dt) => {
      const y = h.quad.pos.y;
      s.hold = y >= 1.5 && y <= 5 ? s.hold + dt : Math.max(0, s.hold - dt * 2);
      return s.hold / 5;
    },
  },
  {
    title: 'turnYaw',
    text: n => tr('yawTask', n),
    tip: () => tr('yawTip'),
    check: (h, s) => {
      const hd = heading(h.quad);
      let d = hd - s.lastHeading;
      if (d > Math.PI) d -= Math.PI * 2;
      if (d < -Math.PI) d += Math.PI * 2;
      s.lastHeading = hd;
      if (h.quad.pos.y > 0.3) s.yawAcc += d;
      return Math.abs(s.yawAcc) / (Math.PI * 2);
    },
  },
  {
    title: 'forward',
    text: n => tr('forwardTask', n),
    tip: () => tr('forwardTip'),
    check: (h, s) => horizDist(h.quad.pos, s.startPos) / 15,
  },
  {
    title: 'sideways',
    text: n => tr('sideTask', n),
    tip: () => tr('sideTip'),
    check: (h, s) => {
      _f.subVectors(h.quad.pos, s.startPos);
      return Math.abs(_f.dot(s.startRight)) / 5;
    },
  },
  {
    title: 'turnBoth',
    text: n => tr('turnTask', n),
    tip: n => tr('turnTip', n),
    check: (h, s) => turnBothWays(h, s, Math.PI / 2, 2),
  },
  {
    title: 'passGate',
    reset: true,
    mode: 'angle',
    text: n => tr('gateTask', n),
    tip: n => tr('gateTip', n),
    check: (h, s) => {
      if (h.race.started) return 1;
      const g = h.race.gates[0];
      const d = horizDist(h.quad.pos, g.center);
      return Math.min(0.9, Math.max(0, 1 - d / s.startDist) * 0.9);
    },
  },
  {
    title: 'landing',
    text: n => tr('landTask', n),
    tip: n => tr('landTip', n),
    check: (h, s, dt) => landed(h, s, dt, 30),
  },
  {
    title: 'angleDone',
    info: true,
    nextCourse: 'acro',
    text: n => tr('angleSummary', n),
  },
];

/** Acro course: flying without self-levelling, step by step. */
const ACRO_STEPS: Step[] = [
  {
    title: 'whatAcro',
    info: true,
    text: n => tr('acroIntro', n),
  },
  {
    title: 'acroUp',
    reset: true,
    mode: 'acro',
    text: n => tr('acroUpTask', n),
    tip: n => tr('acroUpTip', n),
    check: (h) => (tilt(h.quad) < (30 * Math.PI) / 180 ? h.quad.pos.y / 2 : 0),
  },
  {
    title: 'levelHover',
    text: n => tr('levelTask', n),
    tip: n => tr('levelTip', n),
    check: (h, s, dt) => {
      const y = h.quad.pos.y;
      const ok = y >= 1.5 && y <= 5 && tilt(h.quad) < (15 * Math.PI) / 180;
      s.hold = ok ? s.hold + dt : Math.max(0, s.hold - dt * 2);
      return s.hold / 5;
    },
  },
  {
    title: 'brake',
    text: n => tr('brakeTask', n),
    tip: n => tr('brakeTip', n),
    check: (h, s) => (h.quad.pos.y > 0.3 ? horizDist(h.quad.pos, s.startPos) / 20 : 0),
  },
  {
    title: 'bank',
    text: n => tr('bankTask', n),
    tip: n => tr('bankTip', n),
    check: (h, s) => turnBothWays(h, s, Math.PI / 2, 3),
  },
  {
    title: 'acroGate',
    reset: true,
    mode: 'acro',
    text: n => tr('acroGateTask', n),
    tip: n => tr('acroGateTip', n),
    check: (h, s) => {
      if (h.race.started) return 1;
      const g = h.race.gates[0];
      const d = horizDist(h.quad.pos, g.center);
      return Math.min(0.9, Math.max(0, 1 - d / s.startDist) * 0.9);
    },
  },
  {
    title: 'acroLand',
    text: n => tr('acroLandTask', n),
    tip: n => tr('acroLandTip', n),
    check: (h, s, dt) => landed(h, s, dt, 20),
  },
  {
    title: 'acroDone',
    info: true,
    text: n => tr('acroSummary', n),
  },
];

export const TUTORIAL_COURSES: Record<TutorialCourseId, { name: LabelKey; steps: Step[] }> = {
  angle: { name: 'angleCourse', steps: ANGLE_STEPS },
  acro: { name: 'acroCourse', steps: ACRO_STEPS },
};

/** Courses the pilot has finished (localStorage), to pick where "T" starts. */
const DONE_KEY = 'fpvdronesim.tutorialDone';

const OFFERED_KEY = 'fpvdronesim.tutorialOffered';

export class Tutorial {
  active = false;
  offering = false;
  /** called when the pilot chooses to watch the demo from the welcome dialog */
  onDemo: () => void = () => {};
  private index = 0;
  private course: TutorialCourseId = 'angle';
  private doneAt = -1;
  private progress = 0;
  mode: FlightMode | null = null;
  unlimited = false;
  private state: StepState = { startPos: new Vector3(), startRight: new Vector3(), yawAcc: 0, leftTurn: 0, rightTurn: 0, airborne: false, lastHeading: 0, hold: 0, startDist: 1 };

  private panel: HTMLElement;
  private stepEl: HTMLElement;
  private titleEl: HTMLElement;
  private textEl: HTMLElement;
  private tipEl: HTMLElement;
  private warnEl: HTMLElement;
  private limitButton: HTMLButtonElement;
  private bar: HTMLElement;
  private nextEl: HTMLButtonElement;
  private courseEl: HTMLButtonElement;
  private welcome: HTMLElement;
  private lastSource = '';

  constructor(private h: TutorialHost) {
    this.panel = document.createElement('div');
    this.panel.id = 'tutorial';
    this.panel.className = 'hidden';
    this.panel.innerHTML = `
      <div class="tut-head"><span class="tut-step"></span><span class="tut-title"></span>
        <button class="tut-course"></button><button class="tut-skip"></button><button class="tut-end"></button></div>
      <div class="tut-text"></div>
      <div class="tut-tip"></div>
      <div class="tut-warn hidden"></div>
      <button class="tut-limit hidden"></button>
      <div class="tut-bar"><div></div></div>
      <button class="tut-next primary"></button>`;
    document.body.append(this.panel);
    const q = <T extends HTMLElement>(s: string) => this.panel.querySelector(s) as T;
    this.stepEl = q('.tut-step');
    this.titleEl = q('.tut-title');
    this.textEl = q('.tut-text');
    this.tipEl = q('.tut-tip');
    this.warnEl = q('.tut-warn');
    this.limitButton = q('.tut-limit');
    this.limitButton.addEventListener('click', () => {
      this.unlimited = true;
      this.goto(this.steps.findIndex((step) => step.reset));
    });
    this.bar = q('.tut-bar > div');
    this.nextEl = q('.tut-next');
    this.nextEl.addEventListener('click', () => this.next());
    q('.tut-skip').addEventListener('click', () => this.goto(this.index + 1));
    q('.tut-end').addEventListener('click', () => this.stop());
    this.courseEl = q('.tut-course');
    this.courseEl.addEventListener('click', () => this.switchCourse(this.otherCourse));

    this.welcome = document.createElement('div');
    this.welcome.id = 'welcome';
    this.welcome.className = 'hidden';
    this.welcome.innerHTML = `
      <div class="panel">
        <h1 class="panel-title"></h1>
        <p class="hint"><span class="w-intro"></span><br><span class="w-later"></span></p>
        <div class="footer"><button class="w-skip"></button><span><button class="w-demo"></button> <button class="w-acro"></button> <button class="w-start primary"></button></span></div>
      </div>`;
    this.refreshLanguage();
    document.body.append(this.welcome);
    (this.welcome.querySelector('.w-start') as HTMLElement).addEventListener('click', () => this.start('angle'));
    (this.welcome.querySelector('.w-acro') as HTMLElement).addEventListener('click', () => this.start('acro'));
    (this.welcome.querySelector('.w-skip') as HTMLElement).addEventListener('click', () => this.dismissOffer());
    (this.welcome.querySelector('.w-demo') as HTMLElement).addEventListener('click', () => {
      this.dismissOffer();
      this.onDemo();
    });
  }

  onLanguageChange: (lang: Language) => void = () => {};

  /** Refresh copy without restarting a step, resetting the quad or changing progress. */
  refreshLanguage(): void {
    const skip = this.panel.querySelector<HTMLButtonElement>('.tut-skip')!;
    skip.title = tr('skipTask');
    skip.textContent = tr('skip');
    this.panel.querySelector('.tut-end')!.textContent = tr('exit');
    this.limitButton.textContent = tr('retryFull');
    const title = this.welcome.querySelector('h1')!;
    title.replaceChildren(icon('quad'), tr('welcomeTitle'));
    this.welcome.querySelector('.w-intro')!.textContent = tr('welcomeHelp');
    const old = this.welcome.querySelector('select');
    const select = languageSelect(this.h.settings.language, lang => this.onLanguageChange(lang));
    const focused = old && document.activeElement === old;
    old?.remove();
    title.after(select);
    if (focused) select.focus();
    this.welcomeKey = '';
    if (this.offering) this.renderWelcome();
    if (this.active) this.render();
  }

  /** Shows the welcome dialog on the very first visit. */
  offerIfFirstVisit(): void {
    if (storage.getItem(OFFERED_KEY)) return;
    this.offering = true;
    this.welcome.classList.remove('hidden');
    this.renderWelcome();
  }

  private welcomeKey = '';

  /** Updates the welcome dialog's button labels for the current input device. */
  private renderWelcome(): void {
    const n = names(this.h.input);
    const key = `${n.next}|${n.cancel}|${n.tutorial}|${n.demo}`;
    if (key === this.welcomeKey) return;
    this.welcomeKey = key;
    const q = (s: string) => this.welcome.querySelector(s) as HTMLElement;
    q('.w-start').replaceChildren(keycap(n.next), tr('startAngle'));
    q('.w-acro').textContent = tr('acroCourse');
    q('.w-skip').replaceChildren(keycap(n.cancel), tr('skip'));
    q('.w-demo').replaceChildren(keycap(n.demo), tr('watchDemo'));
    q('.w-later').textContent = tr('later', { key: n.tutorial });
  }

  private dismissOffer(): void {
    this.offering = false;
    this.welcome.classList.add('hidden');
    storage.setItem(OFFERED_KEY, '1');
  }

  /** The course "T" starts: acro once the angle course is done, otherwise angle. */
  get suggestedCourse(): TutorialCourseId {
    return this.done.includes('angle') ? 'acro' : 'angle';
  }

  private get done(): TutorialCourseId[] {
    try {
      const v = JSON.parse(storage.getItem(DONE_KEY) ?? '[]');
      return Array.isArray(v) ? v.filter((x): x is TutorialCourseId => x === 'angle' || x === 'acro') : [];
    } catch {
      return [];
    }
  }

  private markDone(c: TutorialCourseId): void {
    const d = this.done;
    if (!d.includes(c)) storage.setItem(DONE_KEY, JSON.stringify([...d, c]));
  }

  start(course: TutorialCourseId = this.suggestedCourse): void {
    this.dismissOffer();
    this.active = true;
    this.course = course;
    this.panel.classList.remove('hidden');
    this.h.applySettings();
    this.goto(0);
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    this.unlimited = false;
    this.panel.classList.add('hidden');
    this.mode = null;
    this.h.applySettings();
    this.h.resetDrone();
  }

  /** Quad overrides while the tutorial runs. */
  get overrides(): { crash: boolean; battery: boolean } | null {
    return this.active ? { crash: false, battery: false } : null;
  }

  private get otherCourse(): TutorialCourseId {
    return this.course === 'angle' ? 'acro' : 'angle';
  }

  /** Jumps to the start of another course without leaving the tutorial. */
  switchCourse(c: TutorialCourseId): void {
    if (!this.active) return this.start(c);
    this.course = c;
    this.goto(0);
  }

  private get steps(): Step[] {
    return TUTORIAL_COURSES[this.course].steps;
  }

  private get step(): Step {
    return this.steps[this.index];
  }

  private goto(i: number): void {
    if (i >= this.steps.length) {
      this.markDone(this.course);
      this.stop();
      return;
    }
    if (i === this.steps.length - 1) this.markDone(this.course); // reached the last (info) step
    this.index = i;
    this.doneAt = -1;
    this.progress = 0;
    const st = this.step;
    if (i === 0) this.mode = this.course;
    if (st.mode) this.mode = st.mode;
    if (i === 0 || st.reset) this.h.resetDrone();
    this.initState();
    this.render();
  }

  private initState(): void {
    const q = this.h.quad;
    const s = this.state;
    s.startPos.copy(q.pos);
    s.startRight.set(1, 0, 0).applyQuaternion(q.q);
    s.startRight.y = 0;
    s.startRight.normalize();
    s.yawAcc = 0;
    s.leftTurn = 0;
    s.rightTurn = 0;
    s.airborne = !q.grounded && q.pos.y > 0.3; // entering the landing step mid-flight counts as flown
    s.lastHeading = heading(q);
    s.hold = 0;
    s.startDist = Math.max(1, horizDist(q.pos, this.h.race.gates[0].center));
  }

  private next(): void {
    if (!this.step.info) return;
    const nc = this.step.nextCourse;
    if (nc) {
      this.course = nc;
      this.goto(0);
    } else this.goto(this.index + 1);
  }

  /** Returns true when the tutorial consumed the action. */
  handleAction(a: Action): boolean {
    if (this.offering) {
      if (a === 'next') this.start('angle');
      else if (a === 'tutorial') this.start();
      else if (a === 'menu') this.dismissOffer();
      else if (a === 'demo') {
        this.dismissOffer();
        this.onDemo();
      }
      return true;
    }
    if (!this.active) return false;
    if (a === 'next') {
      this.next();
      return true;
    }
    if (a === 'reset') {
      this.h.resetDrone();
      this.initState();
      return true;
    }
    return false;
  }

  private render(): void {
    const st = this.step;
    const n = names(this.h.input);
    this.lastSource = n.device;
    this.stepEl.textContent = `${tr(TUTORIAL_COURSES[this.course].name)} ${this.index + 1} / ${this.steps.length}`;
    this.courseEl.textContent = tr('switchLesson', { name: tr(TUTORIAL_COURSES[this.otherCourse].name) });
    this.courseEl.title = tr('restartLesson', { name: tr(TUTORIAL_COURSES[this.otherCourse].name) });
    this.titleEl.textContent = this.doneAt >= 0 ? tr('complete', { title: tr(st.title) }) : tr(st.title);
    this.textEl.textContent = st.text(n);
    this.tipEl.textContent = st.tip ? tr('tip', { text: st.tip(n) }) : '';
    this.tipEl.classList.toggle('hidden', !st.tip);
    this.bar.parentElement!.classList.toggle('hidden', !!st.info);
    this.nextEl.classList.toggle('hidden', !st.info);
    const next = st.nextCourse
      ? tr('continueLesson', { name: tr(TUTORIAL_COURSES[st.nextCourse].name) })
      : this.index === this.steps.length - 1 ? tr('freeFlight') : tr('next');
    this.nextEl.replaceChildren(keycap(n.next), next);
    this.panel.classList.toggle('done', this.doneAt >= 0);
  }

  /** What keeps the pilot from flying right now (and what to do), or '' when nothing does. */
  private blocker(n: Names): string {
    const q = this.h.quad;
    const s = this.h.input.sticks;
    if (this.h.turtleActive()) return tr('flipHelp', n);
    // tipped over on the ground (whether or not it has been flagged as a crash yet)
    if (q.grounded && tilt(q) > (25 * Math.PI) / 180) {
      return tr('tipped', n);
    }
    if (q.crashed) return tr('crashedWait');
    if (q.armed) return '';
    if (s.throttle >= 0.05) return tr('zeroFirst', n);
    if (Math.max(Math.abs(s.roll), Math.abs(s.pitch), Math.abs(s.yaw)) >= 0.2) return tr('centerFirst');
    return '';
  }

  /** Call every frame while the simulation runs. */
  update(dt: number, running: boolean): void {
    if (this.offering) this.renderWelcome();
    if (!this.active) return;
    const n = names(this.h.input);
    if (n.device !== this.lastSource) this.render();
    const st = this.step;
    // Safety interlock: after a reset the motors stay off until the throttle is lowered.
    const { twr, elevation } = this.h.quad;
    const required = hoverThrottle(twr, elevation);
    const limit = this.h.settings.fc.throttleLimitPercent;
    const limited = !st.info && !this.unlimited && limit <= required;
    this.limitButton.classList.toggle('hidden', !limited);
    const warn = limited
      ? tr('noLift', { limit: Math.round(limit * 100), required: Math.round(required * 100) })
      : st.info ? '' : this.blocker(n);
    this.warnEl.classList.toggle('hidden', !warn);
    if (warn && this.warnEl.textContent !== warn) this.warnEl.textContent = warn;
    if (!running || st.info || !st.check) return;
    if (this.doneAt >= 0) {
      if (performance.now() - this.doneAt > 1300) this.goto(this.index + 1);
      return;
    }
    this.progress = Math.max(0, Math.min(1, st.check(this.h, this.state, dt)));
    this.bar.style.width = `${(this.progress * 100).toFixed(1)}%`;
    if (this.progress >= 1) {
      this.doneAt = performance.now();
      this.panel.classList.add('done');
      this.titleEl.textContent = tr('complete', { title: tr(st.title) });
      this.h.chime();
    }
  }
}
