import { COURSES, courseById, DEFAULT_COURSE_ID } from './courses';
import { CoursePreview } from './coursePreview';
import { icon, keycap, type IconName } from './uiElements';
import { SettingsNavigation } from './settingsNavigation';
import { HEADSET_NAMES, type HeadsetMode } from './headset';
import { compassName } from './wind';
import { storage } from './storage';
import { GATE_SIZES } from './track';

/** Labels for the gate size choices. */
const GATE_NOTE: Record<number, string> = { 1.5: '（実機の標準・MultiGP 5 ft）', 1.8: '（従来の大きさ）', 2.4: '（大・既定）', 3: '（特大）' };
import { applyPreset, matchingPreset, PRESETS } from './presets';
import { airDensityRatio, hoverThrottle } from './quad';
import { Calibration, type InputManager } from './input';
import { actualRate } from './rates';
import { fcThrottle, fcThrottleInverse, thrMidForMixer, type ThrottleLimitType } from './fc';
import type { StabMode } from './stabilizer';
import { stickForMixer, throttlePath } from './throttlePath';
import { CURVE_POINTS, isMonotone, linearCurve, txExpo, txThrottle } from './transmitter';
import {
  BUTTON_ACTIONS,
  CHANNELS,
  defaultProfileFor,
  defaultSettings,
  GOGGLE_FOV,
  INPUT_PRESETS,
  assignButton,
  replaceInPlace,
  saveSettings,
  STD_BUTTON_NAMES,
  type ButtonAction,
  type Channel,
  type InputProfile,
  type Settings,
  type FlightMode,
  type SpeedUnit,
  type ThrottleMode,
} from './settings';

const ACTION_LABEL: Record<ButtonAction, string> = {
  next: '次へ / 決定',
  reset: 'リセット',
  mode: 'フライトモード切替',
  view: '視点切替',
  menu: '設定メニュー',
  pause: '一時停止',
  mute: 'サウンド オン/オフ',
  tutorial: 'チュートリアル 開始/終了',
  demo: 'デモ（自動操縦） 開始/終了',
  turtle: 'タートルモード（裏返ったら起こす）',
};

const CH_LABEL: Record<Channel, string> = { throttle: 'スロットル', yaw: 'ヨー', pitch: 'ピッチ', roll: 'ロール' };
const CH_PROMPT: Record<Channel, string> = {
  throttle: 'スロットルを一番下から一番上へ動かしてください',
  yaw: 'ヨーを右へ倒してください',
  pitch: 'ピッチを前（上）へ倒してください',
  roll: 'ロールを右へ倒してください',
};

type Props = Record<string, unknown>;

interface PlotOptions {
  /** current input (x); drawn as a dot on the curve */
  live?: number;
  /** curve centre marker */
  mid?: { x: number; y: number };
  /** Measured hover output and corresponding input, when reachable. */
  hoverY?: number;
  hoverX?: number;
  /** editable points */
  points?: { x: number; y: number }[];
  /** Transmitter output before FC processing. */
  channel?: (x: number) => number;
  xLabel: string;
  yLabel: string;
}

const PLOT_M = 8;
/** Maps 0..1 to canvas pixels for plotCurve's layout. */
function plotX(c: HTMLCanvasElement, x: number): number {
  return PLOT_M + x * (c.width - 2 * PLOT_M);
}
function plotY(c: HTMLCanvasElement, y: number): number {
  return c.height - PLOT_M - y * (c.height - 2 * PLOT_M);
}

/** Plots y = f(x) on 0..1 x 0..1 with a linear reference. */
function plotCurve(c: HTMLCanvasElement, f: (x: number) => number, o: PlotOptions): void {
  const g = c.getContext('2d')!;
  const W = c.width, H = c.height;
  const px = (x: number) => plotX(c, x), py = (y: number) => plotY(c, y);
  g.clearRect(0, 0, W, H);
  g.strokeStyle = '#2c4157';
  g.lineWidth = 1;
  g.beginPath();
  for (let i = 0; i <= 4; i++) {
    g.moveTo(px(i / 4), py(0));
    g.lineTo(px(i / 4), py(1));
    g.moveTo(px(0), py(i / 4));
    g.lineTo(px(1), py(i / 4));
  }
  g.stroke();
  g.strokeStyle = '#617e97';
  g.setLineDash([2, 4]);
  g.beginPath();
  g.moveTo(px(0), py(0));
  g.lineTo(px(1), py(1));
  g.stroke();
  if (o.hoverY !== undefined) {
    g.strokeStyle = '#ffca73';
    g.setLineDash([6, 4]);
    g.beginPath();
    g.moveTo(px(0), py(o.hoverY));
    g.lineTo(px(1), py(o.hoverY));
    g.stroke();
  }
  if (o.hoverX !== undefined) {
    g.strokeStyle = '#ffca73';
    g.setLineDash([2, 3]);
    g.beginPath();
    g.moveTo(px(o.hoverX), py(0));
    g.lineTo(px(o.hoverX), py(1));
    g.stroke();
  }
  g.setLineDash([]);
  if (o.channel) {
    g.strokeStyle = '#ffa05a';
    g.lineWidth = 1.5;
    g.beginPath();
    for (let i = 0; i <= 100; i++) {
      const x = i / 100;
      if (i === 0) g.moveTo(px(x), py(o.channel(x)));
      else g.lineTo(px(x), py(o.channel(x)));
    }
    g.stroke();
  }
  g.strokeStyle = '#74e2f2';
  g.lineWidth = 2;
  g.beginPath();
  for (let i = 0; i <= 200; i++) {
    const x = i / 200;
    if (i === 0) g.moveTo(px(x), py(f(x)));
    else g.lineTo(px(x), py(f(x)));
  }
  g.stroke();
  if (o.mid) {
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(px(o.mid.x), py(o.mid.y), 5, 0, Math.PI * 2);
    g.stroke();
  }
  for (const p of o.points ?? []) {
    g.fillStyle = '#74e2f2';
    g.fillRect(px(p.x) - 5, py(p.y) - 5, 10, 10);
  }
  if (o.live !== undefined) {
    g.fillStyle = '#fff';
    g.beginPath();
    g.arc(px(o.live), py(f(o.live)), 5, 0, Math.PI * 2);
    g.fill();
  }
  g.font = '12px sans-serif';
  g.fillStyle = '#c9d8e9';
  g.fillText(o.yLabel, 12, 20);
  g.textAlign = 'right';
  g.fillText(o.xLabel, W - 12, H - 14);
  g.textAlign = 'left';
  if (o.mid) {
    g.fillStyle = '#74e2f2';
    g.fillText('○ 中点', 12, 36);
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, children: (Node | string)[] = []): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  Object.assign(e, props);
  for (const c of children) e.append(c);
  return e;
}

interface Detect {
  kind: 'axis' | 'button';
  channel?: Channel;
  target?: ButtonAction | 'trigger';
  start: number[];
  startButtons: boolean[];
  best: number;
  bestDelta: number;
  until: number;
}

export class SettingsUI {
  root: HTMLElement;
  private navigation: SettingsNavigation;
  open = false;
  onStartTutorial: (course?: 'angle' | 'acro') => void = () => {};
  /** the course was changed (the app rebuilds the world in place) */
  onCourseChange: (id: string) => void = () => {};
  onStartDemo: () => void = () => {};
  onStartHeadset!: (mode: HeadsetMode) => Promise<string>;
  frameInfo = () => '';
  flightMode = () => this.s.sim.mode;
  setFlightMode = (mode: FlightMode) => { this.s.sim.mode = mode; };
  /** best lap on a course (seconds, Infinity when none), provided by the app */
  bestLap: (courseId: string) => number = () => Infinity;
  private refreshers: (() => void)[] = [];
  private live: (() => void)[] = [];
  private detect: Detect | null = null;
  private calibration: Calibration | null = null;
  private calBtn!: HTMLButtonElement;
  private statusEl!: HTMLElement;
  private licensesEl!: HTMLElement;
  private licensesLoaded = false;
  private rateCanvas!: HTMLCanvasElement;
  /** latest hover measurement as mixer throttle (independent of the TX/FC settings), provided by the app */
  hoverMeasurement: () => { mixer: number; live: boolean } | null = () => null;
  private padSelect!: HTMLSelectElement;
  private placeholder: InputProfile = INPUT_PRESETS.gamepad.profile();
  private lastPadId = '';

  constructor(private s: Settings, private input: InputManager, private onChange: () => void) {
    this.root = el('div', { id: 'menu', className: 'hidden', role: 'dialog', ariaLabel: '設定', ariaModal: 'true' });
    document.body.append(this.root);
    this.build();
    this.navigation = new SettingsNavigation(this.root, () => this.toggle(false));
    this.input.settingsMenu = this.navigation;
    window.addEventListener('gamepadconnected', () => this.refreshPads());
    window.addEventListener('gamepaddisconnected', () => {
      this.refreshPads();
      this.checkDevice();
    });
  }

  toggle(force?: boolean): void {
    this.open = force ?? !this.open;
    if (!this.open) this.navigation.stop();
    this.root.classList.toggle('hidden', !this.open);
    if (this.open) {
      this.refreshPads();
      this.refreshAll();
      this.navigation.start();
    } else {
      this.detect = null;
      this.cancelCalibration();
    }
  }

  private changed(): void {
    this.checkDevice();
    saveSettings(this.s);
    this.onChange();
  }

  private refreshAll(): void {
    for (const r of this.refreshers) r();
    this.drawRates();
  }

  // ---------------------------------------------------------------- widgets
  /**
   * "↺" button that puts one setting back to its default. Disabled while the value already is the default.
   * Returns an empty text node when no default is given.
   */
  private resetButton<T>(label: string, get: () => T, set: (v: T) => void, def: (() => T) | undefined, fmt: (v: T) => string): Node {
    if (!def) return document.createTextNode('');
    const b = el('button', { className: 'reset', textContent: '↺' });
    b.addEventListener('click', () => {
      set(def());
      this.refreshAll();
      this.changed();
    });
    this.live.push(() => {
      const same = get() === def();
      if (same && document.activeElement === b) this.navigation.move(-1);
      b.disabled = same;
      b.title = same ? `${label}: 初期値です` : `${label} を初期値（${fmt(def())}）に戻す`;
    });
    return b;
  }

  private slider(
    label: string,
    min: number,
    max: number,
    step: number,
    get: () => number,
    set: (v: number) => void,
    fmt = (v: number) => String(v),
    def?: () => number,
  ): HTMLElement {
    const input = el('input', { type: 'range', ariaLabel: label, min: String(min), max: String(max), step: String(step) });
    const val = el('span', { className: 'val' });
    const refresh = () => {
      input.value = String(get());
      val.textContent = fmt(get());
    };
    input.addEventListener('input', () => {
      set(parseFloat(input.value));
      refresh();
      this.drawRates();
      this.changed();
    });
    this.refreshers.push(refresh);
    return el('div', { className: 'row' }, [el('label', { textContent: label }), input, val, this.resetButton(label, get, set, def, fmt)]);
  }

  private checkbox(label: string, get: () => boolean, set: (v: boolean) => void, def?: () => boolean): HTMLElement {
    const input = el('input', { type: 'checkbox', ariaLabel: label });
    this.refreshers.push(() => (input.checked = get()));
    input.addEventListener('change', () => {
      set(input.checked);
      this.changed();
    });
    return el('div', { className: 'row' }, [
      el('label', { textContent: label }),
      input,
      this.resetButton(label, get, set, def, (v) => (v ? 'オン' : 'オフ')),
    ]);
  }

  private select<T extends string>(label: string, options: [T, string][], get: () => T, set: (v: T) => void, def?: () => T): HTMLElement {
    const sel = el('select', { ariaLabel: label });
    for (const [v, t] of options) sel.append(el('option', { value: v, textContent: t }));
    this.refreshers.push(() => (sel.value = get()));
    sel.addEventListener('change', () => {
      set(sel.value as T);
      this.changed();
    });
    const name = (v: T) => options.find(([o]) => o === v)?.[1] ?? v;
    return el('div', { className: 'row' }, [el('label', { textContent: label }), sel, this.resetButton(label, get, set, def, name)]);
  }

  /** Defaults of the global settings (fresh each call; cheap). */
  private get D(): Settings {
    return defaultSettings();
  }

  /** Default profile for the connected controller (what it would get on first connection). */
  private profDefault(): InputProfile {
    const pad = this.input.getGamepad();
    return pad ? defaultProfileFor(pad) : INPUT_PRESETS.gamepad.profile();
  }

  private button(text: string, onClick: () => void, cls = ''): HTMLButtonElement {
    const b = el('button', { textContent: text, className: cls });
    b.addEventListener('click', onClick);
    return b;
  }

  // ---------------------------------------------------------------- layout
  private build(): void {
    const tabs: [string, IconName, HTMLElement][] = [
      ['操作', 'controls', this.buildControls()],
      ['スロットル', 'throttle', this.buildThrottle()],
      ['レート', 'rates', this.buildRates()],
      ['機体', 'quad', this.buildQuad()],
      ['コース', 'course', this.buildCourse()],
      ['シミュレーション', 'sim', this.buildSim()],
      ['映像', 'video', this.buildVideo()],
      ['画面表示', 'osd', this.buildOsd()],
      ['ヘルプ', 'help', this.buildHelp()],
      ['アプリ情報', 'info', this.buildAbout()],
    ];
    const bar = el('div', { className: 'tabs' });
    const body = el('div', { className: 'tabbody' });
    tabs.forEach(([name, glyph, page], i) => {
      const b = this.button(name, () => {
        bar.querySelectorAll('button').forEach(x => {
          x.ariaPressed = String(x === b);
          x.tabIndex = x === b ? 0 : -1;
        });
        body.querySelectorAll('.page').forEach((p) => p.classList.add('hidden'));
        page.classList.remove('hidden');
        body.scrollTop = 0;
        if (name === 'レート') this.drawRates();
        if (name === 'アプリ情報') void this.loadLicenses();
      });
      b.prepend(icon(glyph));
      b.ariaPressed = String(i === 0);
      b.tabIndex = i === 0 ? 0 : -1;
      if (i !== 0) page.classList.add('hidden');
      page.classList.add('page');
      bar.append(b);
      body.append(page);
    });
    const storageWarning = el('span', { className: 'hint warn', textContent: '保存に失敗しました。未保存の変更はこのページを閉じると失われます。' });
    this.live.push(() => storageWarning.classList.toggle('hidden', storage.persistent));
    const close = this.button('閉じる', () => this.toggle(false), 'primary');
    close.prepend(keycap('Esc'));
    const footer = el('div', { className: 'footer' }, [
      this.button('すべて初期化', () => this.navigation.confirmReset(() => {
        const courseBefore = this.s.courseId;
        // in place: controls keep references to nested objects (rates, fc, quad, ...)
        replaceInPlace(this.s as unknown as Record<string, unknown>, defaultSettings() as unknown as Record<string, unknown>);
        if (this.s.courseId !== courseBefore) {
          const id = this.s.courseId;
          this.s.courseId = courseBefore;
          this.onCourseChange(id);
        }
        this.refreshAll();
        this.changed();
      })),
      storageWarning,
      close,
    ]);
    const title = el('h1', { className: 'panel-title' }, [icon('settings'), '設定']);
    const panel = el('div', { className: 'panel settings-panel' }, [title, bar, body, footer]);
    this.root.append(panel);
  }

  /** Profile of the connected controller (or a throwaway placeholder when none). */
  private prof(): InputProfile {
    return this.input.activeProfile() ?? this.placeholder;
  }

  private buildControls(): HTMLElement {
    const page = el('div');
    this.padSelect = el('select', { ariaLabel: 'デバイス' });
    this.padSelect.addEventListener('change', () => {
      this.s.input.gamepadIndex = parseInt(this.padSelect.value, 10);
      this.changed();
      this.refreshAll();
    });
    page.append(
      this.select('入力', [['auto', 'ゲームパッド/送信機 (接続時)'], ['keyboard', 'キーボードのみ']], () => this.s.input.source, (v) => (this.s.input.source = v), () => this.D.input.source),
      el('div', { className: 'row' }, [el('label', { textContent: 'デバイス' }), this.padSelect]),
    );
    const devInfo = el('div', { className: 'hint' });
    this.refreshers.push(() => {
      const pad = this.input.getGamepad();
      devInfo.textContent = pad
        ? `設定はこのデバイス専用に保存されます（${pad.mapping === 'standard' ? '標準ゲームパッド配置' : '独自配置'}）`
        : 'コントローラー未接続：何かボタンを押すとブラウザーが認識します。';
    });
    page.append(devInfo);

    const presets = el('div', { className: 'row presets' }, [el('label', { textContent: 'プリセット' })]);
    for (const p of Object.values(INPUT_PRESETS)) {
      presets.append(
        this.button(p.label, () => {
          if (!this.input.activeProfile()) return;
          this.cancelCalibration();
          Object.assign(this.prof(), p.profile());
          this.refreshAll();
          this.changed();
        }),
      );
    }
    page.append(presets);
    this.statusEl = el('div', { className: 'status', textContent: '「検出」を押してから、指示どおりにスティックやボタンを操作してください。' });
    page.append(this.statusEl);

    page.append(
      this.select<ThrottleMode>(
        'スロットル方式',
        [
          ['spring', 'センター = 0%（ゲームパッドのスティック）'],
          ['absolute', '全範囲（送信機のスロットル）'],
          ['trigger', 'トリガー（RT など）'],
        ],
        () => this.prof().throttleMode,
        (v) => {
          this.prof().throttleMode = v;
          this.refreshAll();
        },
        () => this.profDefault().throttleMode,
      ),
    );

    // channel mapping table
    const table = el('table', { className: 'map' });
    table.append(el('tr', {}, ['チャンネル', '軸', '反転', '', '出力'].map((t) => el('th', { textContent: t }))));
    for (const ch of CHANNELS) {
      const axisSel = el('select', { ariaLabel: CH_LABEL[ch] + 'の軸' });
      for (let i = 0; i < 10; i++) axisSel.append(el('option', { value: String(i), textContent: `Axis ${i}` }));
      axisSel.addEventListener('change', () => {
        this.prof().map[ch].axis = parseInt(axisSel.value, 10);
        this.changed();
      });
      const inv = el('input', { type: 'checkbox', ariaLabel: CH_LABEL[ch] + 'を反転' });
      inv.addEventListener('change', () => {
        this.prof().map[ch].invert = inv.checked;
        this.changed();
      });
      const det = this.button('検出', () => this.startDetect({ kind: 'axis', channel: ch }));
      this.refreshers.push(() => {
        const p = this.prof();
        axisSel.value = String(p.map[ch].axis);
        inv.checked = p.map[ch].invert;
        const viaTrigger = ch === 'throttle' && p.throttleMode === 'trigger';
        axisSel.disabled = inv.disabled = det.disabled = viaTrigger;
      });
      const meter = el('div', { className: 'meter' }, [el('div', { className: 'fill' })]);
      const fill = meter.firstChild as HTMLElement;
      this.live.push(() => {
        const pad = this.input.getGamepad();
        const v = pad ? this.input.channelValue(pad, ch) : this.input.sticks[ch];
        const n = ch === 'throttle' ? v : (v + 1) / 2;
        fill.style.width = `${(n * 100).toFixed(1)}%`;
      });
      table.append(el('tr', {}, [el('td', { textContent: CH_LABEL[ch] }), el('td', {}, [axisSel]), el('td', {}, [inv]), el('td', {}, [det]), el('td', {}, [meter])]));
    }
    page.append(table);

    const trigLbl = el('span', { className: 'val' });
    const trigRow = el('div', { className: 'row' }, [
      el('label', { textContent: 'スロットル トリガー' }),
      trigLbl,
      this.button('検出', () => this.startDetect({ kind: 'button', target: 'trigger' })),
    ]);
    this.refreshers.push(() => {
      const p = this.prof();
      trigLbl.textContent = `Button ${p.triggerButton}`;
      trigRow.classList.toggle('hidden', p.throttleMode !== 'trigger');
    });
    page.append(trigRow);

    // calibration
    this.calBtn = this.button('キャリブレーション開始', () => {
      const pad = this.input.getGamepad(), profile = this.input.activeProfile();
      if (this.calibration) {
        const saved = this.calibration.commit(pad, profile);
        this.cancelCalibration();
        if (!saved) return;
        this.statusEl.textContent = 'キャリブレーションを保存しました。';
        this.changed();
      } else if (pad && profile) {
        this.calibration = new Calibration(pad, profile);
        this.calibration.sample(pad, profile);
        this.calBtn.textContent = 'キャリブレーション完了';
        this.statusEl.textContent = '全てのスティックを端から端まで大きく回してから「完了」を押してください。';
      }
    });
    const clearCal = this.button('キャリブレーション解除', () => {
      this.cancelCalibration();
      this.prof().calibMin = [];
      this.prof().calibMax = [];
      this.statusEl.textContent = 'キャリブレーションを解除しました。';
      this.changed();
    });
    page.append(el('div', { className: 'row' }, [el('label', { textContent: 'キャリブレーション' }), this.calBtn, clearCal]));
    page.append(this.slider('デッドバンド', 0, 0.25, 0.005, () => this.prof().deadband, (v) => (this.prof().deadband = v), (v) => v.toFixed(3), () => this.profDefault().deadband));

    // button assignments
    page.append(el('h3', { textContent: 'ボタン割り当て' }));
    const btable = el('table', { className: 'map' });
    for (const a of BUTTON_ACTIONS) {
      const lbl = el('span');
      const btnName = (i: number) => (i >= 0 ? `Button ${i}${STD_BUTTON_NAMES[i] ? ` (${STD_BUTTON_NAMES[i]})` : ''}` : 'なし');
      this.refreshers.push(() => {
        const i = this.prof().buttons[a];
        lbl.textContent = btnName(i);
      });
      const det = this.button('検出', () => this.startDetect({ kind: 'button', target: a }));
      const clr = this.button('解除', () => {
        this.prof().buttons[a] = -1;
        this.refreshAll();
        this.changed();
      });
      const rst = this.resetButton(
        ACTION_LABEL[a],
        () => this.prof().buttons[a],
        (v) => {
          // keep one action per button: the default may take a button another action uses now
          const removed = assignButton(this.prof().buttons, a, v);
          this.statusEl.textContent = removed.length
            ? `${ACTION_LABEL[a]} を初期値に戻しました（${removed.map((r) => ACTION_LABEL[r]).join('、')} からは外れました）`
            : `${ACTION_LABEL[a]} を初期値に戻しました`;
        },
        () => this.profDefault().buttons[a],
        btnName,
      );
      btable.append(el('tr', {}, [el('td', { textContent: ACTION_LABEL[a] }), el('td', {}, [lbl]), el('td', {}, [det, ' ', clr, ' ', rst])]));
    }
    page.append(btable);

    const rumbleRow = this.checkbox('振動（クラッシュ時）', () => this.prof().rumble, (v) => (this.prof().rumble = v), () => this.profDefault().rumble);
    rumbleRow.append(this.button('テスト', () => this.input.rumble(0.8, 300, true)));
    page.append(rumbleRow);

    // raw axes & buttons
    const raw = el('div', { className: 'raw' });
    const rawButtons = el('div', { className: 'raw' });
    page.append(el('h3', { textContent: '生の入力値' }), raw, rawButtons);
    this.live.push(() => {
      const pad = this.input.getGamepad();
      const axes = pad?.axes ?? [];
      if (axes.length && raw.firstChild?.nodeType === Node.TEXT_NODE) raw.textContent = '';
      while (raw.children.length < axes.length) {
        raw.append(el('div', { className: 'rawrow' }, [el('span'), el('div', { className: 'meter' }, [el('div', { className: 'fill' })])]));
      }
      while (raw.children.length > axes.length) raw.lastChild!.remove();
      axes.forEach((v, i) => {
        const row = raw.children[i];
        (row.firstChild as HTMLElement).textContent = `Axis ${i}: ${v.toFixed(2)}`;
        ((row.lastChild as HTMLElement).firstChild as HTMLElement).style.width = `${(((v + 1) / 2) * 100).toFixed(1)}%`;
      });
      if (!axes.length) raw.textContent = '（コントローラー未接続）';
      const pressed = pad ? pad.buttons.map((b, i) => (b.pressed || b.value > 0.05 ? `${i}${b.value > 0 && b.value < 1 ? `:${b.value.toFixed(2)}` : ''}` : '')).filter(Boolean) : [];
      rawButtons.textContent = pad ? `押されているボタン: ${pressed.join(', ') || 'なし'}` : '';
    });
    return page;
  }

  private startDetect(d: { kind: 'axis'; channel: Channel } | { kind: 'button'; target: ButtonAction | 'trigger' }): void {
    const pad = this.input.getGamepad();
    if (!pad) {
      this.statusEl.textContent = 'コントローラーが見つかりません。ボタンを押して認識させてください。';
      return;
    }
    this.detect = {
      kind: d.kind,
      channel: d.kind === 'axis' ? d.channel : undefined,
      target: d.kind === 'button' ? d.target : undefined,
      start: [...pad.axes],
      startButtons: pad.buttons.map((b) => b.pressed || b.value > 0.5),
      best: -1,
      bestDelta: 0,
      until: performance.now() + (d.kind === 'axis' ? 3000 : 5000),
    };
    this.statusEl.textContent =
      d.kind === 'axis'
        ? CH_PROMPT[d.channel]
        : d.target === 'trigger'
          ? 'スロットルに使うトリガーを押し込んでください'
          : `「${ACTION_LABEL[d.target]}」に割り当てるボタンを押してください`;
  }

  private updateDetect(): void {
    const d = this.detect;
    if (!d) return;
    const pad = this.input.getGamepad();
    if (!pad) return;
    const p = this.prof();
    if (d.kind === 'button') {
      // A can both start detection and, after release, be the button to bind.
      pad.buttons.forEach((b, i) => {
        if (!b.pressed && b.value <= .5) d.startButtons[i] = false;
      });
      const i = pad.buttons.findIndex((b, k) => (b.pressed || b.value > 0.5) && !d.startButtons[k]);
      if (i >= 0) {
        let msg = `Button ${i} を割り当てました。`;
        if (d.target === 'trigger') p.triggerButton = i;
        else if (d.target) {
          const removed = assignButton(p.buttons, d.target, i);
          if (removed.length) msg += `（「${removed.map((a) => ACTION_LABEL[a]).join('」「')}」から外しました）`;
        }
        this.statusEl.textContent = msg;
        this.detect = null;
        this.refreshAll();
        this.changed();
      } else if (performance.now() > d.until) {
        this.statusEl.textContent = 'タイムアウトしました。';
        this.detect = null;
      }
      return;
    }
    pad.axes.forEach((v, i) => {
      const delta = v - (d.start[i] ?? 0);
      if (Math.abs(delta) > Math.abs(d.bestDelta)) {
        d.bestDelta = delta;
        d.best = i;
      }
    });
    if (performance.now() > d.until) {
      if (d.best >= 0 && Math.abs(d.bestDelta) > 0.3 && d.channel) {
        p.map[d.channel] = { axis: d.best, invert: d.bestDelta < 0 };
        this.statusEl.textContent = `${CH_LABEL[d.channel]} → Axis ${d.best}${d.bestDelta < 0 ? '（反転）' : ''}`;
        this.refreshAll();
        this.changed();
      } else {
        this.statusEl.textContent = '動きを検出できませんでした。もう一度試してください。';
      }
      this.detect = null;
    }
  }

  private refreshPads(): void {
    const sel = this.padSelect;
    sel.innerHTML = '';
    sel.append(el('option', { value: '-1', textContent: '自動（最初のデバイス）' }));
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) if (p) sel.append(el('option', { value: String(p.index), textContent: `${p.index}: ${p.id}` }));
    const index = this.s.input.gamepadIndex;
    if (index >= 0 && !pads[index]) sel.append(el('option', { value: String(index), textContent: `${index}（未接続）` }));
    sel.value = String(index);
  }

  /**
   * One place to tune the whole throttle path. Settings still live where they do on real gear
   * (curve in the transmitter profile, thr_mid & co. in the FC), but the composite is shown live.
   */
  private buildThrottle(): HTMLElement {
    const page = el('div', { className: 'throttle' });
    const fc = this.s.fc;
    /** transmitter settings of the active controller (null = keyboard: no transmitter) */
    const tx = () => this.input.activeProfile()?.tx ?? null;
    const stick = () => {
      const pad = this.input.getGamepad();
      return pad ? this.input.channelValue(pad, 'throttle') : this.input.sticks.throttle;
    };

    const inputName = el('span');
    const inputLevel = el('strong');
    const channelLevel = el('strong');
    const mixerLevel = el('strong');
    const channelStage = el('span', {}, ['チャンネル', channelLevel]);
    page.append(el('div', { className: 'flow' }, [
      el('span', {}, [inputName, inputLevel]), channelStage, el('span', {}, ['ミキサー', mixerLevel]),
    ]));

    // Keep canvas coordinates in CSS pixels for the labels and draggable points.
    const resize = new ResizeObserver(entries => {
      for (const { target, contentRect } of entries) {
        if (!contentRect.width || !contentRect.height) continue;
        const canvas = target as HTMLCanvasElement;
        canvas.width = Math.round(contentRect.width);
        canvas.height = Math.round(contentRect.height);
      }
    });
    const plot = (label: string) => {
      const canvas = el('canvas', { className: 'ratecurve', ariaLabel: label });
      resize.observe(canvas);
      return canvas;
    };
    const comp = plot('入力とミキサー出力の関係');
    const compTitle = el('span');
    const legend = el('small', { className: 'channel-key', textContent: '送信機のみ' });
    const response = el('div', { className: 'col' }, [el('h3', {}, [compTitle, legend]), comp]);

    // ---- hover measurement & the two ways to put it where you want
    const status = el('small');
    const measured = el('div', { className: 'hint' });
    const toMid = this.button('FC の thr_mid を合わせる', () => {
      const m = this.hoverMeasurement();
      const mid = m && thrMidForMixer(m.mixer, fc);
      if (mid === null || mid === undefined) return;
      fc.thrMid = Math.round(mid * 100) / 100;
      this.refreshAll();
      this.changed();
    });
    toMid.title = 'ホバリング付近で高度を微調整しやすいように thr_mid を設定します。';
    const toCenter = this.button('送信機のスティック中央に合わせる', () => {
      const m = this.hoverMeasurement();
      const t = tx();
      if (!m || !t || m.mixer > fc.throttleLimitPercent) return;
      // classic hover-throttle curve: straight from bottom to the hover point at centre, then to the top
      const c = Math.floor(CURVE_POINTS / 2);
      const hoverPt = fcThrottleInverse(m.mixer, fc) * 200 - 100;
      const n = CURVE_POINTS - 1;
      t.thrCurve = t.thrCurve.map((_, i) =>
        Math.round(i <= c ? -100 + (hoverPt + 100) * (i / c) : hoverPt + (100 - hoverPt) * ((i - c) / (n - c))),
      );
      this.refreshAll();
      this.changed();
    });
    toCenter.title = '送信機カーブを「下端 → 中央 = ホバリング → 上端」の折れ線にします（固定値。バッテリー消耗でずれます）';
    const hoverHint = el('div', { className: 'hint' });
    const hover = el('div', { className: 'col hover-panel' }, [
      el('h3', {}, ['ホバリング', status]),
      el('div', { className: 'hover-settings' }, [measured, toMid, toCenter, hoverHint]),
    ]);
    page.append(el('div', { className: 'pair' }, [response, hover]));

    // ---- the two stages side by side
    const txCanvas = plot('送信機の5点カーブ');
    txCanvas.classList.add('curveedit');
    const fcCanvas = plot('FC のスロットルカーブ');
    const txCol = el('div', { className: 'col' });
    const fcCol = el('div', { className: 'col' });
    page.append(el('div', { className: 'pair' }, [txCol, fcCol]));

    // transmitter column
    const txNote = el('p', { className: 'hint warn' });
    // Each drag point is also a native slider for keyboard and D-pad use.
    const txValues = el('div', { className: 'curve-points' });
    const controls = Array.from({ length: CURVE_POINTS }, (_, i) => {
      const label = `${100 * i / (CURVE_POINTS-1)}%`;
      const point = el('input', { type: 'range', min: '-100', max: '100', step: '1', ariaLabel: 'スロットル ' + label + ' の出力' });
      const value = el('output');
      point.addEventListener('input', () => {
        const profile = tx();
        if (!profile) return;
        profile.thrCurve[i] = point.valueAsNumber;
        this.changed();
      });
      txValues.append(el('label', {}, [label, point, value]));
      return { point, value };
    });
    const smooth = this.checkbox(
      'なめらか（Smooth）',
      () => tx()?.thrSmooth ?? false,
      (v) => {
        const t = tx();
        if (t) t.thrSmooth = v;
      },
      () => this.profDefault().tx.thrSmooth,
    );
    smooth.append(this.button('直線に戻す', () => {
      const t = tx();
      if (!t) return;
      t.thrCurve = linearCurve();
      t.thrSmooth = false;
      this.refreshAll();
      this.changed();
    }));
    txCol.append(
      el('h3', {}, ['送信機（EdgeTX）', el('small', { textContent: 'コントローラーごとに保存' })]),
      txCanvas, txValues, smooth, txNote,
    );
    this.curveEditor(txCanvas, () => tx()?.thrCurve ?? null);

    // FC column
    fcCol.append(
      el('h3', {}, ['FC（Betaflight）', el('small', { textContent: '機体の設定' })]),
      fcCanvas,
      this.slider('thr_mid', 0, 1, 0.01, () => fc.thrMid, (v) => (fc.thrMid = v), (v) => `${Math.round(v * 100)}`, () => this.D.fc.thrMid),
      this.slider('thr_expo', 0, 1, 0.01, () => fc.thrExpo, (v) => (fc.thrExpo = v), (v) => `${Math.round(v * 100)}`, () => this.D.fc.thrExpo),
      this.select<ThrottleLimitType>(
        'throttle_limit_type',
        [
          ['scale', 'SCALE（縮小）'],
          ['clip', 'CLIP（頭打ち）'],
        ],
        () => fc.throttleLimitType,
        (v) => (fc.throttleLimitType = v),
        () => this.D.fc.throttleLimitType,
      ),
      this.slider('throttle_limit_%', 0.25, 1, 0.01, () => fc.throttleLimitPercent, (v) => (fc.throttleLimitPercent = v), (v) => `${Math.round(v * 100)}`, () => this.D.fc.throttleLimitPercent),
      this.slider('vbat_sag_comp', 0, 1, 0.01, () => fc.vbatSagComp, (v) => (fc.vbatSagComp = v), (v) => `${Math.round(v * 100)}%`, () => this.D.fc.vbatSagComp),
    );
    const fcHint = el('div', { className: 'hint' });
    page.append(fcHint);

    // Without a transmitter the composite is the FC curve. Show it once, including its midpoint.
    this.refreshers.push(() => {
      const connected = !!tx();
      for (const item of [channelStage, toCenter, txCol, fcCanvas]) item.classList.toggle('hidden', !connected);
      inputName.textContent = connected ? 'スティック' : 'キーボード';
      compTitle.textContent = connected ? '合成カーブ' : '入力カーブ';
      hoverHint.textContent = connected
        ? '両方使う場合は FC → 送信機の順に設定します。'
        : 'キーボードの入力は送信機を通りません。';
    });

    const pct = (v: number) => `${Math.round(v * 100)}%`;
    const updateText = (item: HTMLElement, text: string) => {
      if (item.textContent !== text) item.textContent = text;
    };
    this.live.push(() => {
      if (!comp.offsetParent) return;
      const t = tx();
      const s = stick();
      const now = throttlePath(s, t, fc);
      const required = hoverThrottle(this.s.quad.twr, courseById(this.s.courseId).elevation);
      const limited = fc.throttleLimitPercent <= required;
      fcHint.classList.toggle('warn', limited);
      updateText(fcHint, limited
        ? `出力上限が低く、離陸できない場合があります。throttle_limit_% を上げてください（ホバリングの目安は約${pct(required)}）。`
        : 'thr_expo を上げると thr_mid 付近を微調整しやすくなります。vbat_sag_comp は電圧低下による推力の変化を抑えます。');
      const m = this.hoverMeasurement();
      const hoverStick = m ? stickForMixer(m.mixer, t, fc) : null;
      updateText(inputLevel, pct(s));
      updateText(channelLevel, pct(now.channel));
      updateText(mixerLevel, pct(now.mixer));

      const mid = { x: fc.thrMid, y: fcThrottle(fc.thrMid, fc) };
      // With a linear FC response the two curves would coincide.
      const channel = t && (fc.thrExpo > 0 || fc.throttleLimitPercent < 1) ? (x: number) => txThrottle(x, t) : undefined;
      legend.hidden = !channel;
      plotCurve(comp, (x) => throttlePath(x, t, fc).mixer, {
        live: s, channel,
        mid: t ? undefined : mid,
        hoverY: m?.mixer, hoverX: hoverStick ?? undefined,
        xLabel: t ? 'スティック →' : '入力 →',
        yLabel: 'ミキサー',
      });

      updateText(status, !m ? '未測定' : m.live ? '測定中' : '測定済み');
      measured.classList.toggle('warn', !!m);
      const position = hoverStick === null ? '現在の設定では届きません' : `${t ? 'スティック' : '入力'} ${pct(hoverStick)}`;
      updateText(measured, m
        ? `ミキサー ${pct(m.mixer)}　${position}`
        : '水平・一定高度で 2 秒以上ホバリングすると測定します。');
      toMid.disabled = !m || thrMidForMixer(m.mixer, fc) === null;
      toCenter.disabled = !m || !t || m.mixer > fc.throttleLimitPercent;
      if (!t) return;
      plotCurve(txCanvas, (x) => txThrottle(x, t), {
        live: s,
        points: t.thrCurve.map((v, i) => ({ x: i / (CURVE_POINTS - 1), y: (v + 100) / 200 })),
        xLabel: 'スティック →',
        yLabel: 'チャンネル',
      });
      plotCurve(fcCanvas, (x) => fcThrottle(x, fc), {
        live: now.channel, mid, hoverY: m?.mixer,
        xLabel: 'チャンネル →',
        yLabel: 'ミキサー',
      });
      controls.forEach(({ point, value }, i) => {
        const v = String(Math.round(t.thrCurve[i]));
        if (value.value !== v) point.value = value.value = v;
      });
      updateText(txNote, isMonotone(t) ? '' : 'スティックを上げると出力が下がる区間があります。');
    });
    return page;
  }

  /** Makes a canvas drawn by plotCurve edit evenly spaced curve points (-100..100) by vertical drag. */
  private curveEditor(canvas: HTMLCanvasElement, points: () => number[] | null): void {
    let drag = -1;
    const pick = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      return { x: ((e.clientX - r.left) / r.width) * canvas.width, y: ((e.clientY - r.top) / r.height) * canvas.height };
    };
    canvas.addEventListener('pointerdown', (e) => {
      const pts = points();
      if (!pts) return;
      const p = pick(e);
      let best = -1, bestD = 30;
      pts.forEach((v, i) => {
        const d = Math.hypot(plotX(canvas, i / (pts.length - 1)) - p.x, plotY(canvas, (v + 100) / 200) - p.y);
        if (d < bestD) (best = i), (bestD = d);
      });
      if (best < 0) return;
      drag = best;
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      const pts = points();
      if (drag < 0 || !pts) return;
      const p = pick(e);
      const y = (canvas.height - PLOT_M - p.y) / (canvas.height - 2 * PLOT_M);
      pts[drag] = Math.round(Math.max(-100, Math.min(100, y * 200 - 100)));
    });
    const end = () => {
      if (drag < 0) return;
      drag = -1;
      this.changed();
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
  }

  /**
   * Stick -> ① transmitter expo (per controller) -> ② FC Actual Rates -> rotation rate.
   * Like the throttle tab, each setting stays where it lives on real gear, but the composite is shown.
   */
  private buildRates(): HTMLElement {
    const page = el('div');
    page.append(
      el('p', {
        className: 'hint',
        textContent:
          'スティック → ① 送信機（EdgeTX）のエクスポ → ② FC（Betaflight）の Actual Rates → 回転速度 の順に加工されます。' +
          '① はコントローラーごと、② は機体の設定として保存されます。グラフは両方を合成した結果です。',
      }),
    );
    const notes = el('p', { className: 'hint warn' });
    page.append(notes);
    this.rateCanvas = el('canvas', { width: 700, height: 240, className: 'ratecurve' });
    page.append(this.rateCanvas);

    const axes: ['roll' | 'pitch' | 'yaw', string][] = [['roll', 'ロール'], ['pitch', 'ピッチ'], ['yaw', 'ヨー']];
    const cols: HTMLElement[] = [];
    for (const [ax, name] of axes) {
      const r = this.s.rates;
      const col = el('div', { className: 'col' }, [
        el('h3', { textContent: name }),
        this.slider('① 送信機 エクスポ', 0, 100, 1, () => this.prof().tx.expo[ax], (v) => (this.prof().tx.expo[ax] = v), (v) => `${v}%`, () => this.profDefault().tx.expo[ax]),
        this.slider('② センター感度', 10, 400, 5, () => r[ax].center, (v) => (r[ax].center = v), (v) => `${v}°/s`, () => this.D.rates[ax].center),
        this.slider('② 最大レート', 100, 1800, 10, () => r[ax].max, (v) => (r[ax].max = v), (v) => `${v}°/s`, () => this.D.rates[ax].max),
        this.slider('② エクスポ', 0, 1, 0.01, () => r[ax].expo, (v) => (r[ax].expo = v), (v) => v.toFixed(2), () => this.D.rates[ax].expo),
      ]);
      cols.push(col);
    }
    page.append(el('div', { className: 'pair three' }, cols));

    this.live.push(() => {
      if (!this.rateCanvas.offsetParent) return;
      const pad = this.input.getGamepad();
      const n: string[] = [];
      if (!pad) n.push('コントローラー未接続：① 送信機エクスポはキーボードには適用されません。');
      else if (pad.mapping !== 'standard')
        n.push('RC 送信機を接続中：送信機本体のエクスポやカーブはすでに反映されているので、① は 0 のままにするのがおすすめです（二重にかかります）。');
      if (this.flightMode() === 'angle') n.push('いまはアングルモード：ロール・ピッチの ② レートは効きません（スティック量で傾き角が決まります）。ヨーと ① は効きます。');
      notes.textContent = n.join(' ');
      this.drawRates();
    });
    return page;
  }

  private drawRates(): void {
    const c = this.rateCanvas;
    if (!c || !c.offsetParent) return;
    const g = c.getContext('2d')!;
    const W = c.width, H = c.height, m = PLOT_M;
    const pad = this.input.getGamepad();
    const tx = pad ? this.prof().tx : null;
    const rates = this.s.rates;
    const maxR = Math.max(rates.roll.max, rates.pitch.max, rates.yaw.max, 200);
    const px = (x: number) => m + x * (W - 2 * m);
    const py = (y: number) => H - m - (y / maxR) * (H - 2 * m);
    g.clearRect(0, 0, W, H);
    g.strokeStyle = '#2c4157';
    g.lineWidth = 1;
    g.beginPath();
    for (let i = 0; i <= 4; i++) {
      g.moveTo(px(i / 4), py(0));
      g.lineTo(px(i / 4), py(maxR));
      g.moveTo(px(0), py((maxR * i) / 4));
      g.lineTo(px(1), py((maxR * i) / 4));
    }
    g.stroke();
    const axes: [keyof Settings['rates'], string, string][] = [['roll', '#ff8186', 'ロール'], ['pitch', '#76e7b3', 'ピッチ'], ['yaw', '#80b6ff', 'ヨー']];
    const composite = (ax: keyof Settings['rates'], x: number) => actualRate(tx ? txExpo(x, tx.expo[ax]) : x, rates[ax]);
    axes.forEach(([ax, col, name], k) => {
      const curve = (f: (x: number) => number, dash: number[]) => {
        g.strokeStyle = col;
        g.setLineDash(dash);
        g.beginPath();
        for (let i = 0; i <= 120; i++) {
          const x = i / 120;
          if (i === 0) g.moveTo(px(x), py(f(x)));
          else g.lineTo(px(x), py(f(x)));
        }
        g.stroke();
      };
      // FC rates alone (dashed) when the transmitter expo changes the result
      if (tx && tx.expo[ax] > 0) {
        g.lineWidth = 1;
        curve((x) => actualRate(x, rates[ax]), [4, 4]);
      }
      g.lineWidth = 2;
      curve((x) => composite(ax, x), []);
      g.setLineDash([]);
      // live stick (absolute deflection, before the transmitter)
      const raw = pad ? Math.abs(this.input.channelValue(pad, ax)) : Math.abs(this.input.sticks[ax]);
      g.fillStyle = col;
      g.beginPath();
      g.arc(px(raw), py(composite(ax, raw)), 4, 0, Math.PI * 2);
      g.fill();
      g.font = '12px sans-serif';
      g.fillText(`${name} 最大 ${Math.round(composite(ax, 1))}°/s`, 12, 36 + k * 16);
    });
    g.fillStyle = '#c9d8e9';
    g.font = '12px sans-serif';
    g.fillText(`${maxR}°/s`, 12, 18);
    g.textAlign = 'right';
    g.fillText(tx ? '実線 = ①+② 合成 / 点線 = ② のみ　スティック量 →' : 'スティック量 →', W - 12, H - 14);
    g.textAlign = 'left';
  }

  /** One-click airframe presets: they set exactly the airframe items below them. */
  private buildPresets(): HTMLElement {
    const box = el('div');
    const current = el('span', { className: 'val wide' });
    const buttons = PRESETS.map((p) => {
      const b = this.button(p.name, () => {
        applyPreset(this.s, p);
        this.refreshAll();
        this.changed();
      });
      b.title = p.description;
      return b;
    });
    const desc = el('p', { className: 'hint pre' });
    box.append(
      el('h3', { textContent: '機体プリセット' }),
      el('div', { className: 'row' }, [el('label', { textContent: 'プリセット' }), ...buttons, current]),
      desc,
    );
    this.live.push(() => {
      const m = matchingPreset(this.s);
      current.textContent = m ? `現在：${m.name}` : '現在：カスタム';
      buttons.forEach((b, i) => b.classList.toggle('primary', PRESETS[i] === m));
      desc.textContent =
        PRESETS.map((p) => `${p.name}：${p.description}`).join('\n') + '\nこのタブの「機体」の項目だけを切り替えます。';
    });
    return box;
  }

  private buildQuad(): HTMLElement {
    const q = this.s.quad;
    const sim = this.s.sim;
    return el('div', {}, [
      this.buildPresets(),
      el('h3', { textContent: '機体' }),
      this.slider('重量', 0.25, 1.5, 0.01, () => q.mass, (v) => (q.mass = v), (v) => `${Math.round(v * 1000)} g`, () => this.D.quad.mass),
      this.slider('推力重量比', 2, 14, 0.1, () => q.twr, (v) => (q.twr = v), (v) => v.toFixed(1), () => this.D.quad.twr),
      this.slider('モーター応答', 0.005, 0.08, 0.001, () => q.motorTau, (v) => (q.motorTau = v), (v) => `${(v * 1000).toFixed(0)} ms`, () => this.D.quad.motorTau),
      this.slider('空気抵抗', 0.3, 2.5, 0.05, () => q.dragScale, (v) => (q.dragScale = v), (v) => `×${v.toFixed(2)}`, () => this.D.quad.dragScale),
      this.slider('カメラ角度', 0, 70, 1, () => q.cameraTilt, (v) => (q.cameraTilt = v), (v) => `${v}°`, () => this.D.quad.cameraTilt),
      el('p', { className: 'hint', textContent: 'FPV カメラを機体に取り付ける上向きの角度です。速く飛ぶ機体ほど大きくします（前傾して飛ぶので）。' }),
      el('h3', { textContent: 'フライトモード' }),
      this.select<FlightMode>(
        'モード',
        [
          ['angle', 'アングル（自動水平）'],
          ['trainer', 'アクロトレーナー（傾き制限つきアクロ）'],
          ['acro', 'アクロ（Rate）'],
        ],
        () => this.flightMode(),
        (v) => this.setFlightMode(v),
        () => this.D.sim.mode,
      ),
      el('p', {
        className: 'hint',
        textContent:
          'アクロトレーナー：アクロと同じ操作感で、傾きが制限角を超えないように止めます（Betaflight の Acro Trainer）。モードは M キー / X ボタンで順に切り替わります。',
      }),
      this.slider('アングル最大傾き', 20, 85, 1, () => sim.maxAngle, (v) => (sim.maxAngle = v), (v) => `${v}°`, () => this.D.sim.maxAngle),
      this.slider('トレーナー制限角', 10, 80, 1, () => sim.trainerLimit, (v) => (sim.trainerLimit = v), (v) => `${v}°`, () => this.D.sim.trainerLimit),
    ]);
  }

  /** Video: what you see (view, FPV camera, image stabilization) and rendering quality. */
  private buildVideo(): HTMLElement {
    const m = this.s.sim;
    const q = this.s.quad;
    const v = this.s.video;
    const gr = this.s.graphics;
    const stats = el('p', { className: 'hint' });
    const status = el('p', { className: 'hint warn', role: 'status' });
    const modes = (['goggles', 'stereo'] as const).map(mode => {
      const b = this.button(HEADSET_NAMES[mode] + ' を開始', async () => {
        modes.forEach(x => x.disabled = true);
        status.textContent = 'ヘッドセットに接続しています…';
        try {
          status.textContent = await this.onStartHeadset(mode);
        } finally {
          modes.forEach(x => x.disabled = false);
        }
      });
      return b;
    });
    if (!window.isSecureContext || !navigator.xr) {
      modes.forEach(x => x.disabled = true);
      status.textContent = !window.isSecureContext ? 'HTTPS または localhost で開いてください。'
        : 'このブラウザーでは WebXR を利用できません。PC では Chrome または Edge をお試しください。';
    }
    this.live.push(() => {
      if (stats.parentElement?.classList.contains('hidden')) return;
      const text = this.frameInfo();
      if (stats.textContent !== text) stats.textContent = text;
    });
    return el('div', {}, [
      this.select('視点', [['fpv', 'FPV'], ['chase', '追従'], ['los', '目視 (LOS)']], () => m.view, (x) => (m.view = x), () => this.D.sim.view),
      el('h3', { textContent: 'ヘッドセット（WebXR）' }),
      el('div', { className: 'row headset-modes' }, modes),
      el('p', { className: 'hint', textContent: 'FPV ゴーグルは機体の映像を正面に固定します。立体視 VR では頭を回して周囲を見渡せます。どちらも一時停止から始まり、飛行中は C で切り替えられます。' }),
      status,
      el('h3', { textContent: 'FPV ゴーグル' }),
      this.select('アスペクト比', [['4:3', '4:3'], ['16:9', '16:9']],
        () => v.goggleAspect, x => v.goggleAspect = x, () => this.D.video.goggleAspect),
      this.slider('視野角 (対角)', GOGGLE_FOV.min, GOGGLE_FOV.max, 1,
        () => v.goggleFov, x => v.goggleFov = x, x => `${x}°`, () => this.D.video.goggleFov),
      el('p', { className: 'hint', textContent: '対角視野角を大きくすると、ゴーグル内の画面が大きく見えます。カメラが映す範囲は下の「視野角 (水平)」で調整できます。' }),
      el('h3', { textContent: 'FPV カメラ' }),
      this.slider('視野角 (水平)', 60, 150, 1, () => q.fov, (x) => (q.fov = x), (x) => `${x}°`, () => this.D.quad.fov),
      this.slider('アナログ映像ノイズ', 0, 1, .05, () => v.analogNoise, x => v.analogNoise = x,
        x => x ? `${Math.round(x * 100)}%` : 'オフ', () => this.D.video.analogNoise),
      el('p', { className: 'hint', textContent: 'FPV 視点と VR で映像に砂嵐や横筋を加えます。強くすると、帯状の乱れも目立つようになります。' }),
      this.select<StabMode>(
        'スタビライザー',
        [
          ['off', 'オフ'],
          ['normal', '標準（クロップ 10%）'],
          ['strong', '強（クロップ 20%）'],
        ],
        () => v.stabilizer,
        (x) => (v.stabilizer = x),
        () => this.D.video.stabilizer,
      ),
      el('p', {
        className: 'hint',
        textContent:
          '電子式手ブレ補正（DJI RockSteady / GoPro HyperSmooth / Gyroflow と同じ考え方）です。映像の周りを切り詰めて（視野が狭くなります）、' +
          'その余白の範囲で細かい揺れを打ち消します。大きく速い動きは余白を超えるので、そのまま映ります。' +
          'リアルタイムでかけるぶん映像が少し遅れるため、実機の FPV でも操縦用の映像にはかけず、録画にだけかけるのが一般的です。',
      }),
      this.checkbox('水平維持', () => v.horizonLock, (x) => (v.horizonLock = x), () => this.D.video.horizonLock),
      el('p', {
        className: 'hint',
        textContent: 'ホライズンロックとも呼ばれます。機体がロールしても地平線を水平に保ちます（見やすい反面、機体の傾きが映像から分からなくなります）。',
      }),
      el('h3', { textContent: 'グラフィック' }),
      this.checkbox('影', () => gr.shadows, (x) => (gr.shadows = x), () => this.D.graphics.shadows),
      this.slider('解像度スケール', 0.5, 2, 0.25, () => gr.pixelRatio, (x) => (gr.pixelRatio = x), (x) => `×${x}`, () => this.D.graphics.pixelRatio),
      this.checkbox('解像度の自動調整', () => gr.adaptive, (x) => (gr.adaptive = x), () => this.D.graphics.adaptive),
      el('p', { className: 'hint', textContent: '飛行中に描画が重くなると、指定した倍率を上限に3D映像の解像度を下げます。計器の解像度は変わりません。' }),
      stats,
    ]);
  }

  /** On-screen display: OSD elements (Betaflight / DJI style) and practice overlays. */
  private buildOsd(): HTMLElement {
    const m = this.s.sim;
    return el('div', {}, [
      el('h3', { textContent: 'OSD（計器）' }),
      this.checkbox('人工水平儀', () => this.s.osd.horizon, (x) => (this.s.osd.horizon = x), () => this.D.osd.horizon),
      el('p', {
        className: 'hint',
        textContent:
          'Betaflight の OSD と同じく、機体の傾きに合わせて水平線が回転・上下します（ピッチ ±20° で枠の端）。カメラの傾きは考慮しないので、水平にホバリングしているときは画面中央に来ます。FPV 視点で表示されます。',
      }),
      this.checkbox('サイドバー', () => this.s.osd.sidebars, (x) => (this.s.osd.sidebars = x), () => this.D.osd.sidebars),
      el('p', { className: 'hint', textContent: '人工水平儀を読むときの基準になる、左右の目盛りです。FPV 視点で表示されます。' }),
      this.checkbox('水平速度（H.S）', () => this.s.osd.hSpeed, (x) => (this.s.osd.hSpeed = x), () => this.D.osd.hSpeed),
      this.checkbox('垂直速度（V.S）', () => this.s.osd.vSpeed, (x) => (this.s.osd.vSpeed = x), () => this.D.osd.vSpeed),
      el('p', {
        className: 'hint',
        textContent: 'DJI のゴーグルと同じく、水平方向の速さ（H.S）と上昇・下降の速さ（V.S、↑ 上昇 / ↓ 下降、m/s）を分けて表示します。',
      }),
      this.select<SpeedUnit>(
        '水平速度の単位',
        [
          ['kmh', 'km/h'],
          ['ms', 'm/s'],
        ],
        () => this.s.osd.speedUnit,
        (x) => (this.s.osd.speedUnit = x),
        () => this.D.osd.speedUnit,
      ),
      el('h3', { textContent: 'バッテリー' }),
      this.checkbox('残量 %', () => this.s.osd.batteryPct, (x) => (this.s.osd.batteryPct = x), () => this.D.osd.batteryPct),
      el('p', { className: 'hint', textContent: '使った mAh から計算した残量を、10 目盛りのバーと % で表示します（Betaflight OSD の「Battery usage」に相当）。負荷で上下する電圧より安定した目安になります。' }),
      this.slider('消費 mAh 警告', 0, 1500, 50, () => this.s.osd.capAlarmMah, (x) => (this.s.osd.capAlarmMah = x), (x) => (x > 0 ? `${x} mAh` : 'オフ'), () => this.D.osd.capAlarmMah),
      el('p', {
        className: 'hint',
        textContent:
          '使った mAh がこの値に達すると「LAND SOON」を表示します（初期値 1,200 mAh = 容量 1,500 mAh の 80%）。実機でも、電圧の警告（LOW BATTERY 3.5 V / LAND NOW 3.3 V）は電池を守るための最後の線で、着陸の目安には使った mAh を見るのが一般的です。0 でオフ。',
      }),
      el('h3', { textContent: '練習用' }),
      this.checkbox('スティック位置を表示', () => m.showSticks, (x) => (m.showSticks = x), () => this.D.sim.showSticks),
      this.checkbox('画面外のゲート方向を表示', () => m.gateGuide, (x) => (m.gateGuide = x), () => this.D.sim.gateGuide),
    ]);
  }

  /** Course choice and information. Switching rebuilds the world in place. */
  private buildCourse(): HTMLElement {
    const page = el('div');
    page.append(
      this.select(
        'コース',
        COURSES.map((c) => [c.id, c.name] as [string, string]),
        () => this.s.courseId,
        (id) => {
          if (id === this.s.courseId) return;
          this.onCourseChange(id);
          this.refreshAll(); // course info, wind defaults
        },
        () => DEFAULT_COURSE_ID,
      ),
      this.select(
        'ゲートの大きさ',
        GATE_SIZES.map((g) => [String(g), `${g} m 角${GATE_NOTE[g] ?? ''}`] as [string, string]),
        () => String(this.s.sim.gateSize),
        (v) => {
          this.s.sim.gateSize = Number(v);
          this.refreshAll();
        },
        () => String(this.D.sim.gateSize),
      ),
      el('p', {
        className: 'hint',
        textContent:
          'ゲートの開口の大きさです（位置と下端の高さは変わりません）。実際のレースでは 1.5 m 角前後が標準です。大きいほど通りやすいので、ベストラップは大きさごとに別に記録します。',
      }),
    );
    const info = el('table', { className: 'help' });
    const preview = new CoursePreview();
    page.append(preview.element, info);
    this.refreshers.push(() => {
      const c = courseById(this.s.courseId);
      preview.update(c, this.bestLap(c.id));
      const rows: [string, string][] = [
        ['標高', `${c.elevation} m（空気の密度 海面の ${Math.round(airDensityRatio(c.elevation) * 100)}%）`],
        ['風', `${compassName(c.wind.from)}から ${c.wind.speed} m/s（高さ 10 m、シミュレーションタブで変更できます）`],
        ['地面', c.scenery === 'stream' ? '砂利と水面（接地判定は砂地と共通）'
          : c.surface === 'sand' ? '砂地'
          : c.surface === 'grass' ? '草地（低く飛ぶとアームやプロペラが草に引っかかる）'
          : '舗装（草の抵抗がないので、接地すると草地より滑りやすい）'],
        ['最も高いゲート', `下端 ${Math.max(...c.gates.map((g) => g.bottom))} m`],
      ];
      info.replaceChildren(...rows.map(([k, v]) => el('tr', {}, [el('td', { textContent: k }), el('td', { textContent: v })])));
    });
    page.append(
      el('p', {
        className: 'hint',
        textContent: '空気の密度は標高と飛行高度で決まり（国際標準大気）、推力・空気抵抗・消費電流が変わります。',
      }),
    );
    return page;
  }

  private buildSim(): HTMLElement {
    const m = this.s.sim;
    return el('div', {}, [
      this.checkbox('クラッシュ判定', () => m.crash, (v) => (m.crash = v), () => this.D.sim.crash),
      this.slider('クラッシュ速度', 2, 25, 0.5, () => m.crashSpeed, (v) => (m.crashSpeed = v), (v) => `${v} m/s`, () => this.D.sim.crashSpeed),
      this.checkbox('バッテリー消耗・電圧降下', () => m.battery, (v) => (m.battery = v), () => this.D.sim.battery),
      this.slider('機体まわりの乱れ', 0, 2, 0.05, () => m.turbulence, (v) => (m.turbulence = v), (v) => v.toFixed(2), () => this.D.sim.turbulence),
      el('p', { className: 'hint', textContent: '風とは別に、プロペラの後流や機体自身の乱流で受ける細かな揺れです。' }),
      ...this.buildWind(),
      el('h3', { textContent: 'サウンド' }),
      this.checkbox('モーター音', () => this.s.audio.enabled, (v) => (this.s.audio.enabled = v), () => this.D.audio.enabled),
      this.slider('音量', 0, 1, 0.05, () => this.s.audio.volume, (v) => (this.s.audio.volume = v), (v) => `${Math.round(v * 100)}%`, () => this.D.audio.volume),
    ]);
  }

  /** Wind: the course's prevailing wind, scaled and turned. */
  private buildWind(): HTMLElement[] {
    const w = this.s.wind;
    const course = () => courseById(this.s.courseId).wind;
    const directionHint = el('p', { className: 'hint' });
    this.refreshers.push(() => {
      directionHint.textContent = `風が吹いてくる方角です。コースの既定は「${compassName(course().from)}から」。スタート台の横などにある吹き流しで、その場所の風向きと強さが分かります（約 7.7 m/s でまっすぐに伸びます）。`;
    });
    const dirs: [string, string][] = [['-1', 'コースの既定'], ...[0, 45, 90, 135, 180, 225, 270, 315].map((d) => [String(d), `${compassName(d)}から`] as [string, string])];
    return [
      el('h3', { textContent: '風' }),
      this.slider('風の強さ', 0, 2.5, 0.05, () => w.strength, (v) => (w.strength = v), (v) => (v === 0 ? '無風' : `${(course().speed * v).toFixed(1)} m/s（コース既定の ${Math.round(v * 100)}%）`), () => this.D.wind.strength),
      el('p', {
        className: 'hint',
        textContent:
          '高さ 10 m での平均風速です。地面に近いほど弱く、高いほど強くなります。建物やタンクの風下は風が弱まって乱れ、屋根の上や建物の間では強まり、屋内は無風です（コースの建物から風の流れを計算しています）。空気抵抗とプロペラに当たる風は機体の対気速度で計算するので、風に流され、ホバリングには風上へ傾ける必要があります。',
      }),
      this.select(
        '風向',
        dirs,
        () => String(w.direction) as string,
        (v) => (w.direction = Number(v)),
        () => String(this.D.wind.direction),
      ),
      directionHint,
      this.slider('突風', 0, 2, 0.05, () => w.gust, (v) => (w.gust = v), (v) => (v === 0 ? 'なし' : `×${v.toFixed(2)}`), () => this.D.wind.gust),
      el('p', { className: 'hint', textContent: '平均風速に対する風の揺らぎの大きさです。建物の風下では特に強くなります。' }),
    ];
  }

  private buildAbout(): HTMLElement {
    this.licensesEl = el('pre', { className: 'licenses' });
    return el('div', {}, [
      el('h3', { textContent: '開発者' }),
      el('p', { textContent: 'Ryusei Yamaguchi (mandel59)' }),
      el('h3', { textContent: '開発リポジトリ' }),
      el('a', {
        href: 'https://github.com/mandel59/fpvdronesim',
        target: '_blank',
        rel: 'noopener noreferrer',
        textContent: 'mandel59/fpvdronesim',
      }),
      el('h3', { textContent: 'ライセンス' }),
      el('p', { textContent: 'このアプリのコードは MIT-0 です。3D 描画に three.js（MIT License）を使用しています。' }),
      this.licensesEl,
    ]);
  }

  /** Fills in the licenses of the bundled packages when the tab is opened (again after a failure). */
  private async loadLicenses(): Promise<void> {
    if (this.licensesLoaded) return;
    this.licensesEl.textContent = '読み込み中…';
    try {
      // written by the build, made up by the dev server (see vite.config.ts); were it missing, the
      // deployed site would answer with index.html
      const res = await fetch('./third-party-licenses.txt');
      if (!res.ok || !res.headers.get('Content-Type')?.startsWith('text/plain')) throw new Error('no license file');
      this.licensesEl.textContent = await res.text();
      this.licensesLoaded = true;
    } catch {
      this.licensesEl.textContent = '使用ライブラリのライセンスを読み込めませんでした。';
    }
  }

  private buildHelp(): HTMLElement {
    const rows: [string, string][] = [
      ['W / S', 'スロットル上げ / 下げ（キーボード）'],
      ['Space', 'スロットル 0'],
      ['A / D', 'ヨー 左 / 右'],
      ['↑ / ↓', 'ピッチ 前 / 後'],
      ['← / →', 'ロール 左 / 右'],
      ['R', 'リセット'],
      ['M', 'フライトモード切替（アングル → アクロトレーナー → アクロ）'],
      ['F', 'タートルモード（裏返ったとき、倒した方向に起き上がる）'],
      ['C', '視点切替 (FPV / 追従 / 目視)'],
      ['P', '一時停止・コース選択 / 再開'],
      ['ポーズ中', '矢印キーで移動、Enter で決定、Esc で戻る。標準ゲームパッドは Start で開き、十字キーまたはスティックで移動、A で決定、B で戻る。'],
      ['N', 'モーター音 オン / オフ'],
      ['T', 'チュートリアル 開始 / 終了（アングル編を修了するとアクロ編から）'],
      ['G', 'デモ（自動操縦） 開始 / 終了'],
      ['Esc', '設定を開く / 閉じる'],
      ['設定中', 'タブを ↑↓ で選び、Tab / Shift+Tab で項目を移動します。←→ で値を変更し、Enter または Space で決定します。'],
      ['ゲームパッド', '設定では LB / RB でタブ切替、十字キーの上下で移動、左右で値を変更、A で決定、B で戻ります。スティックは入力確認に使えます。'],
    ];
    const tutBtn = this.button('チュートリアル：アングル編', () => this.onStartTutorial('angle'), 'primary');
    const acroBtn = this.button('チュートリアル：アクロ編', () => this.onStartTutorial('acro'));
    const demoBtn = this.button('デモを見る', () => this.onStartDemo());
    demoBtn.prepend(keycap('G'));
    const t = el('table', { className: 'help' });
    for (const [k, v] of rows) t.append(el('tr', {}, [el('td', {}, [keycap(k)]), el('td', { textContent: v })]));
    return el('div', {}, [
      el('div', { className: 'row' }, [tutBtn, acroBtn, demoBtn]),
      t,
      el('p', {
        className: 'hint',
        textContent:
          'ゲームパッド（標準配置）: 左スティック = スロットル（上に倒した量）/ヨー、右スティック = ピッチ/ロール。A 次へ/決定、B リセット、X モード切替、Y 視点、Start 一時停止、Back 設定（ダイアログでは閉じる）、十字↑ チュートリアル、十字↓ デモ、十字← サウンド、十字→ タートルモード。LB/RB は飛行中に指が触れやすいので初期状態では空けてあります。1 つのボタンには 1 つの役割だけが割り当たります。スロットル方式は「操作」タブでトリガー（RT）や全範囲にも変更できます。' +
          'RC 送信機は USB ジョイスティックモード (EdgeTX: USB → Joystick) で接続し、「検出」で各スティックを割り当ててください。リセットからスロットルを下げるとアームされます。番号付きゲートを順番に通過し、緑に光るのが次のゲートです。',
      }),
    ]);
  }

  private cancelCalibration(): void {
    if (!this.calibration) return;
    this.calibration = null;
    this.calBtn.textContent = 'キャリブレーション開始';
    this.statusEl.textContent = 'キャリブレーションを中止しました。';
  }

  private checkDevice(): void {
    const pad = this.input.getGamepad();
    const padId = pad ? `${pad.index}/${pad.id}` : '';
    if (padId !== this.lastPadId) {
      this.lastPadId = padId;
      this.cancelCalibration();
      this.detect = null;
      this.refreshPads();
      this.refreshAll();
    }
  }

  /** Call every frame. */
  update(): void {
    if (!this.open) return;
    this.checkDevice();
    const pad = this.input.getGamepad();
    const prompt = this.detect || this.calibration ? this.statusEl.textContent ?? '' : '';
    this.navigation.update(pad, pad ? this.input.profileFor(pad).buttons.menu : -1, !!this.detect, prompt);
    if (!this.open) return;
    this.updateDetect();
    if (this.calibration && !this.calibration.sample(this.input.getGamepad(), this.input.activeProfile())) this.cancelCalibration();
    for (const f of this.live) f();
  }
}
