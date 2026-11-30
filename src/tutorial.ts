import { Vector3 } from 'three';
import type { Action, InputManager } from './input';
import type { Quad } from './quad';
import type { RaceTracker } from './race';
import { saveSettings, STD_BUTTON_NAMES, type FlightMode, type Settings } from './settings';

export interface TutorialHost {
  quad: Quad;
  settings: Settings;
  race: RaceTracker;
  input: InputManager;
  resetDrone: () => void;
  applySettings: () => void;
  chime: () => void;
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
  next: string;
  reset: string;
  mode: string;
  tutorial: string;
  cancel: string;
  demo: string;
}

function names(input: InputManager): Names {
  const pad = input.source === 'gamepad' ? input.getGamepad() : null;
  if (!pad) {
    return {
      device: 'キーボード',
      thrUp: 'W キーでスロットルを上げる',
      thrHold: 'W / S キーでスロットルを細かく調整する',
      thrDown: 'S キーでスロットルを下げる（Space で即 0）',
      yaw: 'A / D キー',
      pitch: '↑ / ↓ キー',
      roll: '← / → キー',
      next: 'Enter',
      reset: 'R',
      mode: 'M',
      tutorial: 'T',
      cancel: 'Esc',
      demo: 'G',
    };
  }
  const p = input.profileFor(pad);
  const btn = (i: number, fallback: string) => (i < 0 ? fallback : pad.mapping === 'standard' && STD_BUTTON_NAMES[i] ? STD_BUTTON_NAMES[i] : `ボタン${i}`);
  const common = {
    yaw: '左スティックの左右',
    pitch: '右スティックの上下',
    roll: '右スティックの左右',
    next: p.buttons.next >= 0 ? `${btn(p.buttons.next, '')} / Enter` : 'Enter',
    reset: btn(p.buttons.reset, 'R キー'),
    mode: btn(p.buttons.mode, 'M キー'),
    tutorial: btn(p.buttons.tutorial, 'T キー'),
    demo: btn(p.buttons.demo, 'G キー'),
    cancel: p.buttons.menu >= 0 ? `${btn(p.buttons.menu, '')} / Esc` : 'Esc',
  };
  if (p.throttleMode === 'trigger') {
    return { device: 'ゲームパッド', thrUp: 'RT（右トリガー）を押し込む', thrHold: 'RT の押し込み量を細かく調整する', thrDown: 'RT をゆっくり離す', ...common };
  }
  if (p.throttleMode === 'spring') {
    return {
      device: 'ゲームパッド',
      thrUp: '左スティックを上に倒す',
      thrHold: '左スティックの上への倒し具合を細かく調整する（離すと 0%）',
      thrDown: '左スティックをゆっくり中央に戻す',
      ...common,
    };
  }
  return {
    device: '送信機',
    thrUp: 'スロットル（左スティック）を上げる',
    thrHold: 'スロットル（左スティック）を細かく調整する',
    thrDown: 'スロットル（左スティック）をゆっくり下げる',
    ...common,
  };
}

interface StepState {
  startPos: Vector3;
  startRight: Vector3;
  yawAcc: number;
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
}

const _f = new Vector3();

function heading(q: Quad): number {
  _f.set(0, 0, -1).applyQuaternion(q.q);
  return Math.atan2(-_f.x, -_f.z);
}

function horizDist(a: Vector3, b: Vector3): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

const STEPS: Step[] = [
  {
    title: 'ようこそ',
    info: true,
    text: (n) =>
      `これは FPV（一人称視点）ドローンのシミュレーターです。画面はドローンに載ったカメラの映像です。\n` +
      `いまは「${n.device}」で操作しています。このチュートリアルでは、離陸から着地、ゲート通過までを順番に練習します。\n` +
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
    text: (n) => `${n.thrHold}ことで、高度 1.5〜5 m の範囲に 5 秒間とどまりましょう。`,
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
    tip: () => '地面に近づいたら降下速度を落とすと、ふんわり着地できます。',
    check: (h, s, dt) => {
      const q = h.quad;
      const still = q.grounded && q.vel.length() < 0.5 && h.input.sticks.throttle < 0.2;
      s.hold = still ? s.hold + dt : 0;
      return s.hold;
    },
  },
  {
    title: 'アクロモードとは',
    info: true,
    text: (n) =>
      `ここまでは「アングルモード」でした。実際の FPV レースやフリースタイルでは「アクロモード」が使われます。\n\n` +
      `● アングル：スティックの倒し量 = 機体の傾き。離すと水平に戻る\n` +
      `● アクロ：スティックの倒し量 = 回転する速さ。離すとその角度のまま止まる\n\n` +
      `アクロでは自分で水平に戻す必要がありますが、宙返りなど自由な飛行ができます。モードはいつでも ${n.mode} で切り替えられます。`,
  },
  {
    title: 'アクロに挑戦',
    reset: true,
    mode: 'acro',
    text: (n) => `アクロモードで離陸して、20 m 飛んでみましょう。前に傾けたら、${n.pitch}を少し後ろに入れて傾きを止めるのがコツです。`,
    tip: (n) => `機体が傾いたまま戻らなくても慌てずに。反対側に少しだけスティックを入れて水平に戻します。難しければ ${n.reset} でやり直し。`,
    check: (h, s) => (h.quad.pos.y > 0.3 ? horizDist(h.quad.pos, s.startPos) / 20 : 0),
  },
  {
    title: 'チュートリアル完了！',
    info: true,
    text: (n) =>
      `おつかれさまでした！ これで基本操作はすべてです。\n\n` +
      `● ${n.reset}：リセット　● ${n.mode}：アングル / アクロ切替\n` +
      `● C：視点切替（FPV / 追従 / 目視）　● Esc：設定メニュー\n` +
      `● ${n.tutorial}：このチュートリアルをもう一度　● ${n.demo}：自動操縦のお手本デモ\n\n` +
      `次は番号順に 10 個のゲートを回るレースに挑戦してみましょう。慣れないうちはアングルモード、慣れたらアクロでタイムを縮めましょう。`,
  },
];

const OFFERED_KEY = 'fpvdronesim.tutorialOffered';

export class Tutorial {
  active = false;
  offering = false;
  /** called when the pilot chooses to watch the demo from the welcome dialog */
  onDemo: () => void = () => {};
  private index = 0;
  private doneAt = -1;
  private progress = 0;
  private prevMode: FlightMode = 'angle';
  private state: StepState = { startPos: new Vector3(), startRight: new Vector3(), yawAcc: 0, lastHeading: 0, hold: 0, startDist: 1 };

  private panel: HTMLElement;
  private stepEl: HTMLElement;
  private titleEl: HTMLElement;
  private textEl: HTMLElement;
  private tipEl: HTMLElement;
  private warnEl: HTMLElement;
  private bar: HTMLElement;
  private nextEl: HTMLButtonElement;
  private welcome: HTMLElement;
  private lastSource = '';

  constructor(private h: TutorialHost) {
    this.panel = document.createElement('div');
    this.panel.id = 'tutorial';
    this.panel.className = 'hidden';
    this.panel.innerHTML = `
      <div class="tut-head"><span class="tut-step"></span><span class="tut-title"></span>
        <button class="tut-skip" title="この課題を飛ばす">スキップ</button><button class="tut-end">終了</button></div>
      <div class="tut-text"></div>
      <div class="tut-tip"></div>
      <div class="tut-warn hidden"></div>
      <div class="tut-bar"><div></div></div>
      <button class="tut-next primary"></button>`;
    document.body.append(this.panel);
    const q = <T extends HTMLElement>(s: string) => this.panel.querySelector(s) as T;
    this.stepEl = q('.tut-step');
    this.titleEl = q('.tut-title');
    this.textEl = q('.tut-text');
    this.tipEl = q('.tut-tip');
    this.warnEl = q('.tut-warn');
    this.bar = q('.tut-bar > div');
    this.nextEl = q('.tut-next');
    this.nextEl.addEventListener('click', () => this.next());
    q('.tut-skip').addEventListener('click', () => this.goto(this.index + 1));
    q('.tut-end').addEventListener('click', () => this.stop());

    this.welcome = document.createElement('div');
    this.welcome.id = 'welcome';
    this.welcome.className = 'hidden';
    this.welcome.innerHTML = `
      <div class="panel">
        <h1>FPV Drone Sim へようこそ</h1>
        <p class="hint">はじめての方は、チュートリアルで基本操作を練習しましょう。<br><span class="w-later"></span></p>
        <div class="footer"><button class="w-skip"></button><span><button class="w-demo"></button> <button class="w-start primary"></button></span></div>
      </div>`;
    document.body.append(this.welcome);
    (this.welcome.querySelector('.w-start') as HTMLElement).addEventListener('click', () => this.start());
    (this.welcome.querySelector('.w-skip') as HTMLElement).addEventListener('click', () => this.dismissOffer());
    (this.welcome.querySelector('.w-demo') as HTMLElement).addEventListener('click', () => {
      this.dismissOffer();
      this.onDemo();
    });
  }

  /** Shows the welcome dialog on the very first visit. */
  offerIfFirstVisit(): void {
    if (localStorage.getItem(OFFERED_KEY)) return;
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
    q('.w-start').textContent = `チュートリアルを始める (${n.next})`;
    q('.w-skip').textContent = `スキップ (${n.cancel})`;
    q('.w-demo').textContent = `デモを見る (${n.demo})`;
    q('.w-later').textContent = `あとからでも ${n.tutorial} や設定メニューの「ヘルプ」タブでいつでも始められます。`;
  }

  private dismissOffer(): void {
    this.offering = false;
    this.welcome.classList.add('hidden');
    localStorage.setItem(OFFERED_KEY, '1');
  }

  start(): void {
    this.dismissOffer();
    if (!this.active) this.prevMode = this.h.settings.sim.mode;
    this.active = true;
    this.panel.classList.remove('hidden');
    this.h.applySettings();
    this.goto(0);
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    this.panel.classList.add('hidden');
    this.h.settings.sim.mode = this.prevMode;
    saveSettings(this.h.settings);
    this.h.applySettings();
    this.h.resetDrone();
  }

  /** Quad overrides while the tutorial runs. */
  get overrides(): { crash: boolean; battery: boolean } | null {
    return this.active ? { crash: false, battery: false } : null;
  }

  private get step(): Step {
    return STEPS[this.index];
  }

  private goto(i: number): void {
    if (i >= STEPS.length) {
      this.stop();
      return;
    }
    this.index = i;
    this.doneAt = -1;
    this.progress = 0;
    const st = this.step;
    if (st.mode) {
      this.h.settings.sim.mode = st.mode;
      saveSettings(this.h.settings);
    }
    if (st.reset) this.h.resetDrone();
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
    s.lastHeading = heading(q);
    s.hold = 0;
    s.startDist = Math.max(1, horizDist(q.pos, this.h.race.gates[0].center));
  }

  private next(): void {
    if (this.step.info) this.goto(this.index + 1);
  }

  /** Returns true when the tutorial consumed the action. */
  handleAction(a: Action): boolean {
    if (this.offering) {
      if (a === 'next' || a === 'tutorial') this.start();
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
    this.stepEl.textContent = `${this.index + 1} / ${STEPS.length}`;
    this.titleEl.textContent = st.title;
    this.textEl.textContent = st.text(n);
    this.tipEl.textContent = st.tip ? `ヒント：${st.tip(n)}` : '';
    this.tipEl.classList.toggle('hidden', !st.tip);
    this.bar.parentElement!.classList.toggle('hidden', !!st.info);
    this.nextEl.classList.toggle('hidden', !st.info);
    this.nextEl.textContent = this.index === STEPS.length - 1 ? `フリーフライトへ (${n.next})` : `次へ (${n.next})`;
    this.panel.classList.remove('done');
  }

  /** Call every frame while the simulation runs. */
  update(dt: number, running: boolean): void {
    if (this.offering) this.renderWelcome();
    if (!this.active) return;
    const n = names(this.h.input);
    if (n.device !== this.lastSource) this.render();
    const st = this.step;
    // Safety interlock: after a reset the motors stay off until the throttle is lowered.
    const needLow = !st.info && !this.h.quad.armed && !this.h.quad.crashed && this.h.input.sticks.throttle >= 0.05;
    this.warnEl.classList.toggle('hidden', !needLow);
    if (needLow) this.warnEl.textContent = `⚠ まずスロットルを 0 に戻してください（${n.thrDown}）。安全のため、リセット直後はスロットルを下げるまでモーターが回りません。`;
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
