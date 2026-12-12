import { Vector3 } from 'three';
import { icon, keycap } from './uiElements';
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
      device: 'キーボード',
      thrUp: 'W キーでスロットルを上げる',
      thrHold: 'W / S キーでスロットルを微調整して、高さを保ちます。',
      thrDown: 'S キーでスロットルを下げる（Space で即 0）',
      yaw: 'A / D キー',
      pitch: '↑ / ↓ キー',
      roll: '← / → キー',
      centerPitchRoll: '矢印キーを離す',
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
  const btn = (i: number, fallback: string) => (i < 0 ? fallback : pad.mapping === 'standard' && STD_BUTTON_NAMES[i] ? STD_BUTTON_NAMES[i] : `ボタン${i}`);
  const common = {
    yaw: '左スティックの左右',
    pitch: '右スティックの上下',
    roll: '右スティックの左右',
    centerPitchRoll: '右スティックを中央に戻す',
    next: p.buttons.next >= 0 ? `${btn(p.buttons.next, '')} / Enter` : 'Enter',
    reset: btn(p.buttons.reset, 'R キー'),
    mode: btn(p.buttons.mode, 'M キー'),
    tutorial: btn(p.buttons.tutorial, 'T キー'),
    demo: btn(p.buttons.demo, 'G キー'),
    turtle: btn(p.buttons.turtle, 'F キー'),
    cancel: p.buttons.menu >= 0 ? `${btn(p.buttons.menu, '')} / Esc` : 'Esc',
  };
  if (p.throttleMode === 'trigger') {
    return {
      device: 'ゲームパッド',
      thrUp: 'RT（右トリガー）を押し込む',
      thrHold: 'RT の押し込み量でスロットルを微調整して、高さを保ちます。',
      thrDown: 'RT をゆっくり離す',
      ...common,
    };
  }
  if (p.throttleMode === 'spring') {
    return {
      device: 'ゲームパッド',
      thrUp: '左スティックを上に倒す',
      thrHold: '左スティックを上に倒す量を微調整して、高さを保ちます。中央に戻すとスロットル入力は 0% です。',
      thrDown: '左スティックをゆっくり中央に戻す',
      ...common,
    };
  }
  return {
    device: '送信機',
    thrUp: 'スロットル（左スティック）を上げる',
    thrHold: 'スロットル（左スティック）を微調整して、高さを保ちます。',
    thrDown: 'スロットル（左スティック）をゆっくり下げる',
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
  title: string;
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
    title: 'ようこそ',
    info: true,
    text: (n) =>
      `これは FPV（一人称視点）ドローンのシミュレーターです。画面はドローンに載ったカメラの映像です。\n` +
      `いまは「${n.device}」で操作しています。この「アングル編」では、機体が自動で水平に戻るアングルモードで、離陸から着地、ゲート通過までを順番に練習します。\n` +
      `チュートリアル中は墜落しても壊れません。`,
  },
  {
    title: 'スティックの役割',
    info: true,
    text: (n) =>
      `● スロットル：プロペラの回転数。上げると上昇、下げると下降\n` +
      `● ヨー（${n.yaw}）：その場で左右に向きを変える\n` +
      `● ピッチ（${n.pitch}）：前後に傾けて、前進・後退する\n` +
      `● ロール（${n.roll}）：左右に傾けて、横に移動する\n\n` +
      `画面下にスティックの位置を表示しています。最初は「アングルモード」で、スティックを離すと機体が自動で水平に戻ります。`,
  },
  {
    title: '離陸',
    reset: true,
    mode: 'angle',
    text: (n) => `${n.thrUp}と、ドローンが浮き上がります。高度 2 m まで上昇してみましょう。`,
    tip: () => '右下の ALT が高度です。一気に上げすぎず、少しずつ。',
    check: (h) => h.quad.pos.y / 2,
  },
  {
    title: 'ホバリング',
    text: (n) => `高度 1.5〜5 m の範囲に 5 秒間とどまりましょう。\n${n.thrHold}`,
    tip: () => 'ドローンは「上がりすぎたら少し下げる、下がり始めたら少し上げる」の繰り返しで高さを保ちます。左下の THR が今のスロットル量です。',
    check: (h, s, dt) => {
      const y = h.quad.pos.y;
      s.hold = y >= 1.5 && y <= 5 ? s.hold + dt : Math.max(0, s.hold - dt * 2);
      return s.hold / 5;
    },
  },
  {
    title: '向きを変える（ヨー）',
    text: (n) => `高度を保ったまま、${n.yaw}でその場をぐるっと 1 回転してみましょう（左右どちらでも OK）。`,
    tip: () => '回転中も高度が下がらないように、スロットルは保ったままにします。',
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
    title: '前進（ピッチ）',
    text: (n) => `${n.pitch}を前（上）に倒すと、機体が前に傾いて進みます。15 m 前進してみましょう。`,
    tip: () => '機体を傾けると上向きの力が減るので、少しスロットルを足すと高度を保てます。止まるときは後ろに倒してブレーキ。',
    check: (h, s) => horizDist(h.quad.pos, s.startPos) / 15,
  },
  {
    title: '横移動（ロール）',
    text: (n) => `${n.roll}で機体を左右に傾けると、横に移動します。左右どちらかに 5 m 移動してみましょう。`,
    tip: () => '向きは変えずに、横へスライドするイメージです。',
    check: (h, s) => {
      _f.subVectors(h.quad.pos, s.startPos);
      return Math.abs(_f.dot(s.startRight)) / 5;
    },
  },
  {
    title: '左右に旋回',
    text: (n) =>
      `前に進みながら、${n.yaw}で左右に曲がってみましょう。左に 90°、右に 90°（順番は自由）曲がるとクリアです。`,
    tip: (n) =>
      `${n.pitch}で前に進みながら${n.yaw}を入れると、カーブを描いて曲がります。曲がる側に${n.roll}を少し添えると、外側に膨らまずにきれいに曲がれます。`,
    check: (h, s) => turnBothWays(h, s, Math.PI / 2, 2),
  },
  {
    title: 'ゲートを通過',
    reset: true,
    mode: 'angle',
    text: (n) => `正面にある緑に光るゲート（1 番）をくぐりましょう。離陸したら、${n.yaw}で向きを合わせて、${n.pitch}で前進します。`,
    tip: (n) => `ゲートの高さ（地面から 0.5〜2 m 程度）まで高度を下げてから近づくと通りやすいです。ぶつかったら ${n.reset} でやり直せます。`,
    check: (h, s) => {
      if (h.race.started) return 1;
      const g = h.race.gates[0];
      const d = horizDist(h.quad.pos, g.center);
      return Math.min(0.9, Math.max(0, 1 - d / s.startDist) * 0.9);
    },
  },
  {
    title: '着地',
    text: (n) => `最後は着地です。${n.thrDown}と、ゆっくり降下します。地面に静かに降りて、1 秒間止まりましょう。`,
    tip: (n) => `地面に近づいたら降下速度を落とすと、ふんわり着地できます。止まっていれば、スロットルが残っていてもクリアです。${n.reset} でリセットしたときは、一度離陸してから着地しましょう。`,
    check: (h, s, dt) => landed(h, s, dt, 30),
  },
  {
    title: 'アングル編 完了！',
    info: true,
    nextCourse: 'acro',
    text: (n) =>
      `おつかれさまでした！ アングルモードの基本操作はこれで全部です。\n\n` +
      `● ${n.reset}：リセット　● ${n.mode}：フライトモード切替\n` +
      `● C：視点切替（FPV / 追従 / 目視）　● Esc：設定メニュー　● ${n.demo}：自動操縦のお手本デモ\n\n` +
      `次は、実際の FPV レースやフリースタイルで使われる「アクロモード」を練習する「アクロ編」です。このまま進むか、「終了」でフリーフライトに戻って、番号順にゲートを回るレースに挑戦してみましょう。`,
  },
];

/** Acro course: flying without self-levelling, step by step. */
const ACRO_STEPS: Step[] = [
  {
    title: 'アクロモードとは',
    info: true,
    text: (n) =>
      `ピッチとロールの操作は、モードによって変わります。\n` +
      `● アングルでは、機体をどれだけ傾けるかを決めます。${n.centerPitchRoll}と、機体は水平に戻ります。\n` +
      `● アクロでは、機体を傾ける速さを決めます。${n.centerPitchRoll}と、回転が止まり、そのときの傾きを保ちます。\n\n` +
      `アクロで水平に戻すには、機体が傾いた方向と逆に操作します。\n` +
      `このあと、離陸から旋回、ゲート通過、着地までを練習します。モードは ${n.mode} で切り替えられます。「アングル編へ」で基本操作を復習できます。`,
  },
  {
    title: 'アクロで離陸',
    reset: true,
    mode: 'acro',
    text: (n) => `${n.thrUp}と浮き上がります。傾けないように、真っ直ぐ高度 2 m まで上がりましょう。`,
    tip: (n) =>
      `例えば右に傾いたら、ロール（${n.roll}）を左に操作します。機体が水平になったところで${n.centerPitchRoll}と、回転が止まります。30° 以上傾いたらやり直しです。`,
    check: (h) => (tilt(h.quad) < (30 * Math.PI) / 180 ? h.quad.pos.y / 2 : 0),
  },
  {
    title: '水平を保ってホバリング',
    text: (n) => `高度 1.5〜5 m、傾き 15° 未満で 5 秒間ホバリングしましょう。\n${n.thrHold}`,
    tip: (n) =>
      `ピッチとロールで傾きを調整します。狙った角度で${n.centerPitchRoll}と、その傾きを保ちます。` +
      `右に流れたら、少し左に傾けて減速します。止まりかけたら、右に操作して機体を水平に戻しましょう。`,
    check: (h, s, dt) => {
      const y = h.quad.pos.y;
      const ok = y >= 1.5 && y <= 5 && tilt(h.quad) < (15 * Math.PI) / 180;
      s.hold = ok ? s.hold + dt : Math.max(0, s.hold - dt * 2);
      return s.hold / 5;
    },
  },
  {
    title: '前進して止まる',
    text: (n) => `ピッチ（${n.pitch}）で機体を少し前に傾け、20 m 前進しましょう。`,
    tip: (n) =>
      `前に傾けて${n.centerPitchRoll}と、その角度のまま前進します。高度が下がるときはスロットルを少し上げます。止まるには機体を後ろに傾け、減速したら水平に戻します。${n.reset} でやり直せます。`,
    check: (h, s) => (h.quad.pos.y > 0.3 ? horizDist(h.quad.pos, s.startPos) / 20 : 0),
  },
  {
    title: '左右にバンクターン',
    text: (n) =>
      `前に進みながら、左に 90°、右に 90°（順番は自由）曲がりましょう。${n.roll}で曲がる側に傾け、${n.pitch}を少し手前に引くと、曲がりながら進みます。`,
    tip: (n) =>
      `ヨー（${n.yaw}）だけで向きを変えると、勢いのまま横滑りします。実際の FPV では「ロールで傾けて、ピッチで引く」バンクターンが基本で、ヨーは少し添えるだけです。曲がり終えたら、反対側にロールを当てて傾きを戻します。`,
    check: (h, s) => turnBothWays(h, s, Math.PI / 2, 3),
  },
  {
    title: 'アクロでゲートを通過',
    reset: true,
    mode: 'acro',
    text: (n) => `正面の緑に光るゲート（1 番）を、アクロモードでくぐりましょう。離陸して高さを合わせたら、${n.pitch}で前に傾けて進みます。`,
    tip: (n) => `ゲートの手前で傾きを戻して、まっすぐ通り抜けるイメージで。ぶつかったら ${n.reset} でやり直せます。`,
    check: (h, s) => {
      if (h.race.started) return 1;
      const g = h.race.gates[0];
      const d = horizDist(h.quad.pos, g.center);
      return Math.min(0.9, Math.max(0, 1 - d / s.startDist) * 0.9);
    },
  },
  {
    title: 'アクロで着地',
    text: (n) => `機体を水平に保ったまま降下して（${n.thrDown}）、地面に静かに降りて 1 秒間止まりましょう。`,
    tip: (n) => `降下中も傾きの修正は続けます。地面の近くでは降下速度を落として、水平のまま接地します。${n.reset} でリセットしたときは、一度離陸してから着地しましょう。`,
    check: (h, s, dt) => landed(h, s, dt, 20),
  },
  {
    title: 'アクロ編 完了！',
    info: true,
    text: (n) =>
      `おつかれさまでした！ アクロで飛べるようになりました。\n\n` +
      `次は番号順にゲートを回るレースで練習しましょう。いきなりアクロが難しければ、傾きが一定以上にならない「アクロトレーナー」モード（${n.mode} で切替）を挟むのもおすすめです。` +
      `${n.demo} の自動操縦デモで、スティック位置の表示をオンにすると、お手本の操作も見られます。`,
  },
];

export const TUTORIAL_COURSES: Record<TutorialCourseId, { name: string; steps: Step[] }> = {
  angle: { name: 'アングル編', steps: ANGLE_STEPS },
  acro: { name: 'アクロ編', steps: ACRO_STEPS },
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
        <button class="tut-course"></button><button class="tut-skip" title="この課題を飛ばす">スキップ</button><button class="tut-end">終了</button></div>
      <div class="tut-text"></div>
      <div class="tut-tip"></div>
      <div class="tut-warn hidden"></div>
      <button class="tut-limit hidden">練習中だけ出力上限を100%にしてやり直す</button>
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
        <h1 class="panel-title">FPV Drone Sim へようこそ</h1>
        <p class="hint">はじめての方は、チュートリアルの「アングル編」で基本操作を練習しましょう。アングルモードに慣れている方は「アクロ編」から始められます。<br><span class="w-later"></span></p>
        <div class="footer"><button class="w-skip"></button><span><button class="w-demo"></button> <button class="w-acro"></button> <button class="w-start primary"></button></span></div>
      </div>`;
    this.welcome.querySelector('h1')!.prepend(icon('quad'));
    document.body.append(this.welcome);
    (this.welcome.querySelector('.w-start') as HTMLElement).addEventListener('click', () => this.start('angle'));
    (this.welcome.querySelector('.w-acro') as HTMLElement).addEventListener('click', () => this.start('acro'));
    (this.welcome.querySelector('.w-skip') as HTMLElement).addEventListener('click', () => this.dismissOffer());
    (this.welcome.querySelector('.w-demo') as HTMLElement).addEventListener('click', () => {
      this.dismissOffer();
      this.onDemo();
    });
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
    q('.w-start').replaceChildren(keycap(n.next), 'アングル編から始める');
    q('.w-acro').textContent = 'アクロ編';
    q('.w-skip').replaceChildren(keycap(n.cancel), 'スキップ');
    q('.w-demo').replaceChildren(keycap(n.demo), 'デモを見る');
    q('.w-later').textContent = `あとからでも ${n.tutorial} や設定メニューの「ヘルプ」タブでいつでも始められます。`;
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
    this.stepEl.textContent = `${TUTORIAL_COURSES[this.course].name} ${this.index + 1} / ${this.steps.length}`;
    this.courseEl.textContent = `${TUTORIAL_COURSES[this.otherCourse].name}へ`;
    this.courseEl.title = `${TUTORIAL_COURSES[this.otherCourse].name}の最初から始める`;
    this.titleEl.textContent = st.title;
    this.textEl.textContent = st.text(n);
    this.tipEl.textContent = st.tip ? `ヒント：${st.tip(n)}` : '';
    this.tipEl.classList.toggle('hidden', !st.tip);
    this.bar.parentElement!.classList.toggle('hidden', !!st.info);
    this.nextEl.classList.toggle('hidden', !st.info);
    const next = st.nextCourse
      ? `${TUTORIAL_COURSES[st.nextCourse].name}へ進む`
      : this.index === this.steps.length - 1 ? 'フリーフライトへ' : '次へ';
    this.nextEl.replaceChildren(keycap(n.next), next);
    this.panel.classList.remove('done');
  }

  /** What keeps the pilot from flying right now (and what to do), or '' when nothing does. */
  private blocker(n: Names): string {
    const q = this.h.quad;
    const s = this.h.input.sticks;
    if (this.h.turtleActive()) return `↻ タートルモード中：${n.pitch}・${n.roll}で起こしたい方向へ操作すると起き上がります。起き上がったら、スロットルを 0 にしてスティックを離すと再びアームします。`;
    // tipped over on the ground (whether or not it has been flagged as a crash yet)
    if (q.grounded && tilt(q) > (25 * Math.PI) / 180) {
      return `⚠ 機体が倒れています。${n.turtle} でタートルモードにして起こすか、${n.reset} でやり直してください。`;
    }
    if (q.crashed) return '⚠ 墜落しました。止まるまで待つと、再びアームできます。';
    if (q.armed) return '';
    if (s.throttle >= 0.05) return `⚠ まずスロットルを 0 に戻してください（${n.thrDown}）。安全のため、スロットルを下げるまでモーターが回りません。`;
    if (Math.max(Math.abs(s.roll), Math.abs(s.pitch), Math.abs(s.yaw)) >= 0.2) return '⚠ スティックを中央に戻すとアームします（倒したままだと、アームした瞬間に機体が傾くため）。';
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
      ? `出力上限が${Math.round(limit * 100)}%のため上昇できません。ホバリングには約${Math.round(required * 100)}%の出力が必要です。`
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
      this.titleEl.textContent = `${st.title} — クリア！`;
      this.h.chime();
    }
  }
}
