import { applyLanguage, tr, type LabelKey, type Language } from './i18n';
import { COURSES, courseById, DEFAULT_COURSE_ID } from './courses';
import { CoursePreview } from './coursePreview';
import { icon, keycap, languageSelect, type IconName } from './uiElements';
import { SettingsNavigation } from './settingsNavigation';
import { HEADSET_NAMES, type HeadsetMode } from './headset';
import { compassName } from './wind';
import { storage } from './storage';
import { GATE_SIZES } from './track';

/** Labels for the gate size choices. */
const GATE_NOTE: Record<number, LabelKey> = { 1.5: 'raceSize', 1.8: 'legacySize', 2.4: 'largeSize', 3: 'hugeSize' };
import { applyPreset, matchingPreset, PRESETS } from './presets';
import { airDensityRatio, hoverThrottle } from './quad';
import { Calibration, connectedPads, type InputManager } from './input';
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

const ACTION_LABEL: Record<ButtonAction, LabelKey> = {
  next: 'nextAction',
  reset: 'reset',
  mode: 'changeMode',
  view: 'changeView',
  menu: 'settingsMenu',
  pause: 'pause',
  mute: 'toggleSound',
  tutorial: 'toggleLesson',
  demo: 'toggleDemo',
  turtle: 'toggleTurtle',
};

const CH_LABEL: Record<Channel, LabelKey> = { throttle: 'throttle', yaw: 'yaw', pitch: 'pitch', roll: 'roll' };
const CH_PROMPT: Record<Channel, LabelKey> = {
  throttle: 'moveThrottle',
  yaw: 'moveYaw',
  pitch: 'movePitch',
  roll: 'moveRoll',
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
    g.fillText(tr('midpoint'), 12, 36);
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, children: (Node | string)[] = []): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  Object.assign(e, props);
  for (const c of children) e.append(c);
  return e;
}

type DetectTarget = { kind: 'axis'; channel: Channel } | { kind: 'button'; target: ButtonAction | 'trigger' };

type Detect = DetectTarget & {
  start: number[];
  startButtons: boolean[];
  best: number;
  bestDelta: number;
  until: number;
};

function detectPrompt(d: DetectTarget): string {
  if (d.kind === 'axis') return tr(CH_PROMPT[d.channel]);
  if (d.target === 'trigger') return tr('pressTrigger');
  return tr('pressButton', { action: tr(ACTION_LABEL[d.target]) });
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
    this.root = el('div', { id: 'menu', className: 'hidden', role: 'dialog', ariaLabel: tr('settings'), ariaModal: 'true' });
    document.body.append(this.root);
    this.navigation = this.build();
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
      b.title = same ? tr('defaultValue', { label }) : tr('resetValue', { label, value: fmt(def()) });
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
      this.resetButton(label, get, set, def, (v) => (v ? tr('on') : tr('off'))),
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
  onLanguageChange = () => {};

  /** Rebuild only the settings controls, retaining the flight and lesson state. */
  setLanguage(language: Language): void {
    this.s.language = language;
    saveSettings(this.s);
    applyLanguage(language);
    const active = this.root.querySelector<HTMLElement>('[aria-pressed="true"][data-tab]')?.dataset.tab;
    this.navigation.stop();
    this.root.replaceChildren();
    this.root.ariaLabel = tr('settings');
    this.refreshers = [];
    this.live = [];
    this.licensesLoaded = false;
    this.navigation = this.build();
    if (this.open) {
      this.root.querySelector<HTMLButtonElement>(`[data-tab="${active}"]`)?.click();
      this.toggle(true);
      if (active === 'language') this.root.querySelector<HTMLSelectElement>('.language-select')?.focus();
    }
    this.onLanguageChange();
  }

  private buildLanguage(): HTMLElement {
    const select = languageSelect(this.s.language, lang => this.setLanguage(lang));
    return el('div', { className: 'language-page' }, [
      el('h3', { textContent: tr('language') }),
      select,
      el('p', { className: 'hint', textContent: tr('languageHint') }),
    ]);
  }

  private build(): SettingsNavigation {
    const tabs: [string, IconName, HTMLElement][] = [
      [tr('controls'), 'controls', this.buildControls()],
      [tr('throttle'), 'throttle', this.buildThrottle()],
      [tr('rates'), 'rates', this.buildRates()],
      [tr('quad'), 'quad', this.buildQuad()],
      [tr('course'), 'course', this.buildCourse()],
      [tr('simulation'), 'sim', this.buildSim()],
      [tr('video'), 'video', this.buildVideo()],
      [tr('osd'), 'osd', this.buildOsd()],
      [tr('language'), 'language', this.buildLanguage()],
      [tr('help'), 'help', this.buildHelp()],
      [tr('about'), 'info', this.buildAbout()],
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
        if (glyph === 'rates') this.drawRates();
        if (glyph === 'info') void this.loadLicenses();
      });
      b.dataset.tab = glyph;
      b.prepend(icon(glyph));
      b.ariaPressed = String(i === 0);
      b.tabIndex = i === 0 ? 0 : -1;
      if (i !== 0) page.classList.add('hidden');
      page.classList.add('page');
      bar.append(b);
      body.append(page);
    });
    const storageWarning = el('span', { className: 'hint warn', textContent: tr('storageWarning') });
    this.live.push(() => storageWarning.classList.toggle('hidden', storage.persistent));
    const close = this.button(tr('close'), () => this.toggle(false), 'primary');
    close.prepend(keycap('Esc'));
    const footer = el('div', { className: 'footer' }, [
      this.button(tr('resetAll'), () => this.navigation.confirmReset(() => {
        const courseBefore = this.s.courseId;
        const languageBefore = this.s.language;
        // in place: controls keep references to nested objects (rates, fc, quad, ...)
        replaceInPlace(this.s as unknown as Record<string, unknown>, defaultSettings() as unknown as Record<string, unknown>);
        if (this.s.courseId !== courseBefore) {
          const id = this.s.courseId;
          this.s.courseId = courseBefore;
          this.onCourseChange(id);
        }
        if (languageBefore !== this.s.language) this.setLanguage(this.s.language);
        else this.refreshAll();
        this.changed();
      })),
      storageWarning,
      close,
    ]);
    const title = el('h1', { className: 'panel-title' }, [icon('settings'), tr('settings')]);
    const panel = el('div', { className: 'panel settings-panel' }, [title, bar, body, footer]);
    this.root.append(panel);
    const navigation = new SettingsNavigation(this.root, () => this.toggle(false));
    this.input.settingsMenu = navigation;
    return navigation;
  }

  /** Profile of the connected controller (or a throwaway placeholder when none). */
  private prof(): InputProfile {
    return this.input.activeProfile() ?? this.placeholder;
  }

  private buildControls(): HTMLElement {
    const page = el('div');
    this.padSelect = el('select', { ariaLabel: tr('device') });
    this.padSelect.addEventListener('change', () => {
      this.s.input.gamepadIndex = parseInt(this.padSelect.value, 10);
      this.changed();
      this.refreshAll();
    });
    page.append(
      this.select(tr('input'), [['auto', tr('padWhenConnected')], ['keyboard', tr('keyboardOnly')]], () => this.s.input.source, (v) => (this.s.input.source = v), () => this.D.input.source),
      el('div', { className: 'row' }, [el('label', { textContent: tr('device') }), this.padSelect]),
    );
    const devInfo = el('div', { className: 'hint' });
    this.refreshers.push(() => {
      const pad = this.input.getGamepad();
      devInfo.textContent = pad
        ? tr('savedDevice', { layout: pad.mapping === 'standard' ? tr('standardLayout') : tr('customLayout') })
        : tr('noController');
    });
    page.append(devInfo);

    const presets = el('div', { className: 'row presets' }, [el('label', { textContent: tr('preset') })]);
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
    const prompt = this.detect ? detectPrompt(this.detect) : tr(this.calibration ? 'howCal' : 'detectHelp');
    this.statusEl = el('div', { className: 'status', textContent: prompt });
    page.append(this.statusEl);

    page.append(
      this.select<ThrottleMode>(
        tr('throttleMode'),
        [
          ['spring', tr('spring')],
          ['absolute', tr('absolute')],
          ['trigger', tr('trigger')],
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
    table.append(el('tr', {}, [tr('channel'), tr('axis'), tr('invert'), '', tr('output')].map((t) => el('th', { textContent: t }))));
    for (const ch of CHANNELS) {
      const axisSel = el('select', { ariaLabel: tr('channelAxis', { channel: tr(CH_LABEL[ch]) }) });
      for (let i = 0; i < 10; i++) axisSel.append(el('option', { value: String(i), textContent: tr('axisIndex', { index: i }) }));
      axisSel.addEventListener('change', () => {
        this.prof().map[ch].axis = parseInt(axisSel.value, 10);
        this.changed();
      });
      const inv = el('input', { type: 'checkbox', ariaLabel: tr('invertChannel', { channel: tr(CH_LABEL[ch]) }) });
      inv.addEventListener('change', () => {
        this.prof().map[ch].invert = inv.checked;
        this.changed();
      });
      const det = this.button(tr('detect'), () => this.startDetect({ kind: 'axis', channel: ch }));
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
      table.append(el('tr', {}, [el('td', { textContent: tr(CH_LABEL[ch]) }), el('td', {}, [axisSel]), el('td', {}, [inv]), el('td', {}, [det]), el('td', {}, [meter])]));
    }
    page.append(table);

    const trigLbl = el('span', { className: 'val' });
    const trigRow = el('div', { className: 'row' }, [
      el('label', { textContent: tr('triggerThrottle') }),
      trigLbl,
      this.button(tr('detect'), () => this.startDetect({ kind: 'button', target: 'trigger' })),
    ]);
    this.refreshers.push(() => {
      const p = this.prof();
      trigLbl.textContent = tr('button', { index: p.triggerButton });
      trigRow.classList.toggle('hidden', p.throttleMode !== 'trigger');
    });
    page.append(trigRow);

    // calibration
    this.calBtn = this.button(tr(this.calibration ? 'finishCal' : 'beginCal'), () => {
      const pad = this.input.getGamepad(), profile = this.input.activeProfile();
      if (this.calibration) {
        const saved = this.calibration.commit(pad, profile);
        this.cancelCalibration();
        if (!saved) return;
        this.statusEl.textContent = tr('savedCal');
        this.changed();
      } else if (pad && profile) {
        this.calibration = new Calibration(pad, profile);
        this.calibration.sample(pad, profile);
        this.calBtn.textContent = tr('finishCal');
        this.statusEl.textContent = tr('howCal');
      }
    });
    const clearCal = this.button(tr('clearCal'), () => {
      this.cancelCalibration();
      this.prof().calibMin = [];
      this.prof().calibMax = [];
      this.statusEl.textContent = tr('clearedCal');
      this.changed();
    });
    page.append(el('div', { className: 'row' }, [el('label', { textContent: tr('calibration') }), this.calBtn, clearCal]));
    page.append(this.slider(tr('deadband'), 0, 0.25, 0.005, () => this.prof().deadband, (v) => (this.prof().deadband = v), (v) => v.toFixed(3), () => this.profDefault().deadband));

    // button assignments
    page.append(el('h3', { textContent: tr('bindings') }));
    const btable = el('table', { className: 'map' });
    for (const a of BUTTON_ACTIONS) {
      const lbl = el('span');
      const btnName = (i: number) => i < 0 ? tr('none') : tr('button', { index: i }) + (STD_BUTTON_NAMES[i] ? ` (${STD_BUTTON_NAMES[i]})` : '');
      this.refreshers.push(() => {
        const i = this.prof().buttons[a];
        lbl.textContent = btnName(i);
      });
      const det = this.button(tr('detect'), () => this.startDetect({ kind: 'button', target: a }));
      const clr = this.button(tr('clear'), () => {
        this.prof().buttons[a] = -1;
        this.refreshAll();
        this.changed();
      });
      const rst = this.resetButton(
        tr(ACTION_LABEL[a]),
        () => this.prof().buttons[a],
        (v) => {
          // keep one action per button: the default may take a button another action uses now
          const removed = assignButton(this.prof().buttons, a, v);
          this.statusEl.textContent = tr('bindingReset', { action: tr(ACTION_LABEL[a]) }) +
            (removed.length ? tr('bindingRemoved', { actions: removed.map(r => tr(ACTION_LABEL[r])).join(', ') }) : '');
        },
        () => this.profDefault().buttons[a],
        btnName,
      );
      btable.append(el('tr', {}, [el('td', { textContent: tr(ACTION_LABEL[a]) }), el('td', {}, [lbl]), el('td', {}, [det, ' ', clr, ' ', rst])]));
    }
    page.append(btable);

    const rumbleRow = this.checkbox(tr('rumble'), () => this.prof().rumble, (v) => (this.prof().rumble = v), () => this.profDefault().rumble);
    rumbleRow.append(this.button(tr('test'), () => this.input.rumble(0.8, 300, true)));
    page.append(rumbleRow);

    // raw axes & buttons
    const raw = el('div', { className: 'raw' });
    const rawButtons = el('div', { className: 'raw' });
    page.append(el('h3', { textContent: tr('raw') }), raw, rawButtons);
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
        (row.firstChild as HTMLElement).textContent = `${tr('axisIndex', { index: i })} · ${v.toFixed(2)}`;
        ((row.lastChild as HTMLElement).firstChild as HTMLElement).style.width = `${(((v + 1) / 2) * 100).toFixed(1)}%`;
      });
      if (!axes.length) raw.textContent = tr('noPad');
      const pressed = pad ? pad.buttons.map((b, i) => (b.pressed || b.value > 0.05 ? `${i}${b.value > 0 && b.value < 1 ? `:${b.value.toFixed(2)}` : ''}` : '')).filter(Boolean) : [];
      rawButtons.textContent = pad ? tr('pressed', { buttons: pressed.join(', ') || tr('none') }) : '';
    });
    return page;
  }

  private startDetect(d: DetectTarget): void {
    const pad = this.input.getGamepad();
    if (!pad) {
      this.statusEl.textContent = tr('noController');
      return;
    }
    this.detect = {
      ...d,
      start: [...pad.axes],
      startButtons: pad.buttons.map((b) => b.pressed || b.value > 0.5),
      best: -1,
      bestDelta: 0,
      until: performance.now() + (d.kind === 'axis' ? 3000 : 5000),
    };
    this.statusEl.textContent = detectPrompt(d);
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
        let msg = tr('assigned', { index: i });
        if (d.target === 'trigger') p.triggerButton = i;
        else {
          const removed = assignButton(p.buttons, d.target, i);
          if (removed.length) msg += tr('bindingRemoved', { actions: removed.map(a => tr(ACTION_LABEL[a])).join(', ') });
        }
        this.statusEl.textContent = msg;
        this.detect = null;
        this.refreshAll();
        this.changed();
      } else if (performance.now() > d.until) {
        this.statusEl.textContent = tr('timeout');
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
      if (d.best >= 0 && Math.abs(d.bestDelta) > 0.3) {
        p.map[d.channel] = { axis: d.best, invert: d.bestDelta < 0 };
        this.statusEl.textContent = `${tr(CH_LABEL[d.channel])} → ${tr('axisIndex', { index: d.best })}${d.bestDelta < 0 ? tr('reversed') : ''}`;
        this.refreshAll();
        this.changed();
      } else {
        this.statusEl.textContent = tr('noMovement');
      }
      this.detect = null;
    }
  }

  private refreshPads(): void {
    const sel = this.padSelect;
    sel.innerHTML = '';
    sel.append(el('option', { value: '-1', textContent: tr('autoDevice') }));
    const pads = connectedPads();
    for (const p of pads) if (p) sel.append(el('option', { value: String(p.index), textContent: `${p.index}: ${p.id}` }));
    const index = this.s.input.gamepadIndex;
    if (index >= 0 && !pads[index]) sel.append(el('option', { value: String(index), textContent: tr('disconnected', { index }) }));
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
    const channelStage = el('span', {}, [tr('channel'), channelLevel]);
    page.append(el('div', { className: 'flow' }, [
      el('span', {}, [inputName, inputLevel]), channelStage, el('span', {}, [tr('mixer'), mixerLevel]),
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
    const comp = plot(tr('mixerPlot'));
    const compTitle = el('span');
    const legend = el('small', { className: 'channel-key', textContent: tr('radioOnly') });
    const response = el('div', { className: 'col' }, [el('h3', {}, [compTitle, legend]), comp]);

    // ---- hover measurement & the two ways to put it where you want
    const status = el('small');
    const measured = el('div', { className: 'hint' });
    const toMid = this.button(tr('alignMid'), () => {
      const m = this.hoverMeasurement();
      const mid = m && thrMidForMixer(m.mixer, fc);
      if (mid === null || mid === undefined) return;
      fc.thrMid = Math.round(mid * 100) / 100;
      this.refreshAll();
      this.changed();
    });
    toMid.title = tr('alignMidHint');
    const toCenter = this.button(tr('alignStick'), () => {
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
    toCenter.title = tr('alignStickHint');
    const hoverHint = el('div', { className: 'hint' });
    const hover = el('div', { className: 'col hover-panel' }, [
      el('h3', {}, [tr('hover'), status]),
      el('div', { className: 'hover-settings' }, [measured, toMid, toCenter, hoverHint]),
    ]);
    page.append(el('div', { className: 'pair' }, [response, hover]));

    // ---- the two stages side by side
    const txCanvas = plot(tr('radioCurve'));
    txCanvas.classList.add('curveedit');
    const fcCanvas = plot(tr('fcCurve'));
    const txCol = el('div', { className: 'col' });
    const fcCol = el('div', { className: 'col' });
    page.append(el('div', { className: 'pair' }, [txCol, fcCol]));

    // transmitter column
    const txNote = el('p', { className: 'hint warn' });
    // Each drag point is also a native slider for keyboard and D-pad use.
    const txValues = el('div', { className: 'curve-points' });
    const controls = Array.from({ length: CURVE_POINTS }, (_, i) => {
      const label = `${100 * i / (CURVE_POINTS-1)}%`;
      const point = el('input', { type: 'range', min: '-100', max: '100', step: '1', ariaLabel: tr('pointOutput', { point: label }) });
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
      tr('smooth'),
      () => tx()?.thrSmooth ?? false,
      (v) => {
        const t = tx();
        if (t) t.thrSmooth = v;
      },
      () => this.profDefault().tx.thrSmooth,
    );
    smooth.append(this.button(tr('linear'), () => {
      const t = tx();
      if (!t) return;
      t.thrCurve = linearCurve();
      t.thrSmooth = false;
      this.refreshAll();
      this.changed();
    }));
    txCol.append(
      el('h3', {}, [tr('radioTitle'), el('small', { textContent: tr('perDevice') })]),
      txCanvas, txValues, smooth, txNote,
    );
    this.curveEditor(txCanvas, () => tx()?.thrCurve ?? null);

    // FC column
    fcCol.append(
      el('h3', {}, [tr('fcTitle'), el('small', { textContent: tr('droneSettings') })]),
      fcCanvas,
      this.slider('thr_mid', 0, 1, 0.01, () => fc.thrMid, (v) => (fc.thrMid = v), (v) => `${Math.round(v * 100)}`, () => this.D.fc.thrMid),
      this.slider('thr_expo', 0, 1, 0.01, () => fc.thrExpo, (v) => (fc.thrExpo = v), (v) => `${Math.round(v * 100)}`, () => this.D.fc.thrExpo),
      this.select<ThrottleLimitType>(
        'throttle_limit_type',
        [
          ['scale', tr('scale')],
          ['clip', tr('clip')],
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
      inputName.textContent = connected ? tr('stick') : tr('keyboard');
      compTitle.textContent = connected ? tr('combinedCurve') : tr('inputCurve');
      hoverHint.textContent = connected
        ? tr('setFcFirst')
        : tr('keyboardBypass');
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
        ? tr('lowLimit', { required: pct(required) })
        : tr('expoHelp'));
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
        xLabel: (t ? tr('stick') : tr('input')) + ' →',
        yLabel: tr('mixer'),
      });

      updateText(status, !m ? tr('noReading') : m.live ? tr('measuring') : tr('measured'));
      measured.classList.toggle('warn', !!m);
      const position = hoverStick === null ? tr('outOfRange') : `${t ? tr('stick') : tr('input')} ${pct(hoverStick)}`;
      updateText(measured, m
        ? `${tr('mixer')} ${pct(m.mixer)}   ${position}`
        : tr('measureHelp'));
      toMid.disabled = !m || thrMidForMixer(m.mixer, fc) === null;
      toCenter.disabled = !m || !t || m.mixer > fc.throttleLimitPercent;
      if (!t) return;
      plotCurve(txCanvas, (x) => txThrottle(x, t), {
        live: s,
        points: t.thrCurve.map((v, i) => ({ x: i / (CURVE_POINTS - 1), y: (v + 100) / 200 })),
        xLabel: tr('stick') + ' →',
        yLabel: tr('channel'),
      });
      plotCurve(fcCanvas, (x) => fcThrottle(x, fc), {
        live: now.channel, mid, hoverY: m?.mixer,
        xLabel: tr('channel') + ' →',
        yLabel: tr('mixer'),
      });
      controls.forEach(({ point, value }, i) => {
        const v = String(Math.round(t.thrCurve[i]));
        if (value.value !== v) point.value = value.value = v;
      });
      updateText(txNote, isMonotone(t) ? '' : tr('fallingCurve'));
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
          tr('rateHelp'),
      }),
    );
    const notes = el('p', { className: 'hint warn' });
    page.append(notes);
    this.rateCanvas = el('canvas', { width: 700, height: 240, className: 'ratecurve' });
    page.append(this.rateCanvas);

    const axes: ['roll' | 'pitch' | 'yaw', string][] = [['roll', tr('roll')], ['pitch', tr('pitch')], ['yaw', tr('yaw')]];
    const cols: HTMLElement[] = [];
    for (const [ax, name] of axes) {
      const r = this.s.rates;
      const col = el('div', { className: 'col' }, [
        el('h3', { textContent: name }),
        this.slider(tr('radioExpo'), 0, 100, 1, () => this.prof().tx.expo[ax], (v) => (this.prof().tx.expo[ax] = v), (v) => `${v}%`, () => this.profDefault().tx.expo[ax]),
        this.slider(tr('centerSensitivity'), 10, 400, 5, () => r[ax].center, (v) => (r[ax].center = v), (v) => `${v}°/s`, () => this.D.rates[ax].center),
        this.slider(tr('maxRate'), 100, 1800, 10, () => r[ax].max, (v) => (r[ax].max = v), (v) => `${v}°/s`, () => this.D.rates[ax].max),
        this.slider(tr('expo'), 0, 1, 0.01, () => r[ax].expo, (v) => (r[ax].expo = v), (v) => v.toFixed(2), () => this.D.rates[ax].expo),
      ]);
      cols.push(col);
    }
    page.append(el('div', { className: 'pair three' }, cols));

    this.live.push(() => {
      if (!this.rateCanvas.offsetParent) return;
      const pad = this.input.getGamepad();
      const n: string[] = [];
      if (!pad) n.push(tr('noRadioExpo'));
      else if (pad.mapping !== 'standard')
        n.push(tr('doubleExpo'));
      if (this.flightMode() === 'angle') n.push(tr('angleRates'));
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
    const axes: [keyof Settings['rates'], string, string][] = [['roll', '#ff8186', tr('roll')], ['pitch', '#76e7b3', tr('pitch')], ['yaw', '#80b6ff', tr('yaw')]];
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
      g.fillText(tr('rateLabel', { axis: name, value: Math.round(composite(ax, 1)) }), 12, 36 + k * 16);
    });
    g.fillStyle = '#c9d8e9';
    g.font = '12px sans-serif';
    g.fillText(`${maxR}°/s`, 12, 18);
    g.textAlign = 'right';
    g.fillText(tx ? tr('curveLegend') : tr('stickInput'), W - 12, H - 14);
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
      el('h3', { textContent: tr('dronePresets') }),
      el('div', { className: 'row' }, [el('label', { textContent: tr('preset') }), ...buttons, current]),
      desc,
    );
    this.live.push(() => {
      const m = matchingPreset(this.s);
      current.textContent = tr('currentPreset', { name: m ? m.name : tr('custom') });
      buttons.forEach((b, i) => b.classList.toggle('primary', PRESETS[i] === m));
      desc.textContent =
        PRESETS.map((p) => `${p.name} — ${p.description}`).concat(tr('presetScope')).join('\n');
    });
    return box;
  }

  private buildQuad(): HTMLElement {
    const q = this.s.quad;
    const sim = this.s.sim;
    return el('div', {}, [
      this.buildPresets(),
      el('h3', { textContent: tr('quad') }),
      this.slider(tr('weight'), 0.25, 1.5, 0.01, () => q.mass, (v) => (q.mass = v), (v) => `${Math.round(v * 1000)} g`, () => this.D.quad.mass),
      this.slider(tr('twr'), 2, 14, 0.1, () => q.twr, (v) => (q.twr = v), (v) => v.toFixed(1), () => this.D.quad.twr),
      this.slider(tr('response'), 0.005, 0.08, 0.001, () => q.motorTau, (v) => (q.motorTau = v), (v) => `${(v * 1000).toFixed(0)} ms`, () => this.D.quad.motorTau),
      this.slider(tr('drag'), 0.3, 2.5, 0.05, () => q.dragScale, (v) => (q.dragScale = v), (v) => `×${v.toFixed(2)}`, () => this.D.quad.dragScale),
      this.slider(tr('tilt'), 0, 70, 1, () => q.cameraTilt, (v) => (q.cameraTilt = v), (v) => `${v}°`, () => this.D.quad.cameraTilt),
      el('p', { className: 'hint', textContent: tr('tiltHint') }),
      el('h3', { textContent: tr('flightMode') }),
      this.select<FlightMode>(
        tr('mode'),
        [
          ['angle', tr('angle')],
          ['trainer', tr('trainer')],
          ['acro', tr('acro')],
        ],
        () => this.flightMode(),
        (v) => this.setFlightMode(v),
        () => this.D.sim.mode,
      ),
      el('p', {
        className: 'hint',
        textContent:
          tr('trainerHint'),
      }),
      this.slider(tr('angleLimit'), 20, 85, 1, () => sim.maxAngle, (v) => (sim.maxAngle = v), (v) => `${v}°`, () => this.D.sim.maxAngle),
      this.slider(tr('trainerLimit'), 10, 80, 1, () => sim.trainerLimit, (v) => (sim.trainerLimit = v), (v) => `${v}°`, () => this.D.sim.trainerLimit),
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
      const b = this.button(tr('startHeadset', { mode: HEADSET_NAMES[mode] }), async () => {
        modes.forEach(x => x.disabled = true);
        status.textContent = tr('connecting');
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
      status.textContent = !window.isSecureContext ? tr('secure')
        : tr('noXR');
    }
    this.live.push(() => {
      if (stats.parentElement?.classList.contains('hidden')) return;
      const text = this.frameInfo();
      if (stats.textContent !== text) stats.textContent = text;
    });
    return el('div', {}, [
      this.select(tr('view'), [['fpv', 'FPV'], ['chase', tr('chase')], ['los', tr('los')]], () => m.view, (x) => (m.view = x), () => this.D.sim.view),
      el('h3', { textContent: tr('headset') }),
      el('div', { className: 'row headset-modes' }, modes),
      el('p', { className: 'hint', textContent: tr('headsetHint') }),
      status,
      el('h3', { textContent: tr('goggles') }),
      this.select(tr('aspect'), [['4:3', '4:3'], ['16:9', '16:9']],
        () => v.goggleAspect, x => v.goggleAspect = x, () => this.D.video.goggleAspect),
      this.slider(tr('diagonalFov'), GOGGLE_FOV.min, GOGGLE_FOV.max, 1,
        () => v.goggleFov, x => v.goggleFov = x, x => `${x}°`, () => this.D.video.goggleFov),
      el('p', { className: 'hint', textContent: tr('diagonalHelp') }),
      el('h3', { textContent: tr('camera') }),
      this.slider(tr('horizontalFov'), 60, 150, 1, () => q.fov, (x) => (q.fov = x), (x) => `${x}°`, () => this.D.quad.fov),
      this.slider(tr('noise'), 0, 1, .05, () => v.analogNoise, x => v.analogNoise = x,
        x => x ? `${Math.round(x * 100)}%` : tr('off'), () => this.D.video.analogNoise),
      el('p', { className: 'hint', textContent: tr('noiseHelp') }),
      this.select<StabMode>(
        tr('stabilizer'),
        [
          ['off', tr('off')],
          ['normal', tr('normalCrop')],
          ['strong', tr('strongCrop')],
        ],
        () => v.stabilizer,
        (x) => (v.stabilizer = x),
        () => this.D.video.stabilizer,
      ),
      el('p', {
        className: 'hint',
        textContent:
          tr('stabilizerHelp'),
      }),
      this.checkbox(tr('horizonLock'), () => v.horizonLock, (x) => (v.horizonLock = x), () => this.D.video.horizonLock),
      el('p', {
        className: 'hint',
        textContent: tr('horizonHint'),
      }),
      el('h3', { textContent: tr('graphics') }),
      this.checkbox(tr('shadows'), () => gr.shadows, (x) => (gr.shadows = x), () => this.D.graphics.shadows),
      this.slider(tr('resolution'), 0.5, 2, 0.25, () => gr.pixelRatio, (x) => (gr.pixelRatio = x), (x) => `×${x}`, () => this.D.graphics.pixelRatio),
      this.checkbox(tr('adaptive'), () => gr.adaptive, (x) => (gr.adaptive = x), () => this.D.graphics.adaptive),
      el('p', { className: 'hint', textContent: tr('adaptiveHelp') }),
      stats,
    ]);
  }

  /** On-screen display: OSD elements (Betaflight / DJI style) and practice overlays. */
  private buildOsd(): HTMLElement {
    const m = this.s.sim;
    return el('div', {}, [
      el('h3', { textContent: tr('instruments') }),
      this.checkbox(tr('horizon'), () => this.s.osd.horizon, (x) => (this.s.osd.horizon = x), () => this.D.osd.horizon),
      el('p', {
        className: 'hint',
        textContent:
          tr('horizonHelp'),
      }),
      this.checkbox(tr('sidebars'), () => this.s.osd.sidebars, (x) => (this.s.osd.sidebars = x), () => this.D.osd.sidebars),
      el('p', { className: 'hint', textContent: tr('sidebarsHelp') }),
      this.checkbox(tr('hSpeed'), () => this.s.osd.hSpeed, (x) => (this.s.osd.hSpeed = x), () => this.D.osd.hSpeed),
      this.checkbox(tr('vSpeed'), () => this.s.osd.vSpeed, (x) => (this.s.osd.vSpeed = x), () => this.D.osd.vSpeed),
      el('p', {
        className: 'hint',
        textContent: tr('speedHint'),
      }),
      this.select<SpeedUnit>(
        tr('speedUnit'),
        [
          ['kmh', 'km/h'],
          ['ms', 'm/s'],
        ],
        () => this.s.osd.speedUnit,
        (x) => (this.s.osd.speedUnit = x),
        () => this.D.osd.speedUnit,
      ),
      el('h3', { textContent: tr('battery') }),
      this.checkbox(tr('remaining'), () => this.s.osd.batteryPct, (x) => (this.s.osd.batteryPct = x), () => this.D.osd.batteryPct),
      el('p', { className: 'hint', textContent: tr('batteryHelp') }),
      this.slider(tr('mahAlarm'), 0, 1500, 50, () => this.s.osd.capAlarmMah, (x) => (this.s.osd.capAlarmMah = x), (x) => (x > 0 ? `${x} mAh` : tr('off')), () => this.D.osd.capAlarmMah),
      el('p', {
        className: 'hint',
        textContent:
          tr('alarmHelp'),
      }),
      el('h3', { textContent: tr('practice') }),
      this.checkbox(tr('showSticks'), () => m.showSticks, (x) => (m.showSticks = x), () => this.D.sim.showSticks),
      this.checkbox(tr('showGate'), () => m.gateGuide, (x) => (m.gateGuide = x), () => this.D.sim.gateGuide),
    ]);
  }

  /** Course choice and information. Switching rebuilds the world in place. */
  private buildCourse(): HTMLElement {
    const page = el('div');
    page.append(
      this.select(
        tr('course'),
        COURSES.map((c) => [c.id, tr(c.nameKey)] as [string, string]),
        () => this.s.courseId,
        (id) => {
          if (id === this.s.courseId) return;
          this.onCourseChange(id);
          this.refreshAll(); // course info, wind defaults
        },
        () => DEFAULT_COURSE_ID,
      ),
      this.select(
        tr('gateSize'),
        GATE_SIZES.map((g) => [String(g), tr('gateDimensions', { size: g, note: tr(GATE_NOTE[g]) })] as [string, string]),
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
          tr('sizeHelp'),
      }),
    );
    const info = el('table', { className: 'help' });
    const preview = new CoursePreview();
    page.append(preview.element, info);
    this.refreshers.push(() => {
      const c = courseById(this.s.courseId);
      preview.update(c, this.bestLap(c.id));
      const rows: [string, string][] = [
        [tr('elevation'), tr('density', { height: c.elevation, percent: Math.round(airDensityRatio(c.elevation) * 100) })],
        [tr('wind'), tr('courseWind', { direction: compassName(c.wind.from), speed: c.wind.speed })],
        [tr('ground'), c.scenery === 'stream' ? tr('gravel')
          : c.surface === 'sand' ? tr('sand')
          : c.surface === 'grass' ? tr('grass')
          : tr('paved')],
        [tr('highest'), tr('bottom', { height: Math.max(...c.gates.map((g) => g.bottom)) })],
      ];
      info.replaceChildren(...rows.map(([k, v]) => el('tr', {}, [el('td', { textContent: k }), el('td', { textContent: v })])));
    });
    page.append(
      el('p', {
        className: 'hint',
        textContent: tr('densityHelp'),
      }),
    );
    return page;
  }

  private buildSim(): HTMLElement {
    const m = this.s.sim;
    return el('div', {}, [
      this.checkbox(tr('crash'), () => m.crash, (v) => (m.crash = v), () => this.D.sim.crash),
      this.slider(tr('crashSpeed'), 2, 25, 0.5, () => m.crashSpeed, (v) => (m.crashSpeed = v), (v) => `${v} m/s`, () => this.D.sim.crashSpeed),
      this.checkbox(tr('simulateBattery'), () => m.battery, (v) => (m.battery = v), () => this.D.sim.battery),
      this.slider(tr('turbulence'), 0, 2, 0.05, () => m.turbulence, (v) => (m.turbulence = v), (v) => v.toFixed(2), () => this.D.sim.turbulence),
      el('p', { className: 'hint', textContent: tr('turbulenceHint') }),
      ...this.buildWind(),
      el('h3', { textContent: tr('sound') }),
      this.checkbox(tr('motorSound'), () => this.s.audio.enabled, (v) => (this.s.audio.enabled = v), () => this.D.audio.enabled),
      this.slider(tr('volume'), 0, 1, 0.05, () => this.s.audio.volume, (v) => (this.s.audio.volume = v), (v) => `${Math.round(v * 100)}%`, () => this.D.audio.volume),
    ]);
  }

  /** Wind: the course's prevailing wind, scaled and turned. */
  private buildWind(): HTMLElement[] {
    const w = this.s.wind;
    const course = () => courseById(this.s.courseId).wind;
    const directionHint = el('p', { className: 'hint' });
    this.refreshers.push(() => {
      directionHint.textContent = tr('directionHint', { dir: compassName(course().from) });
    });
    const dirs: [string, string][] = [['-1', tr('defaultWind')], ...[0, 45, 90, 135, 180, 225, 270, 315].map((d) => [String(d), tr('windFrom', { dir: compassName(d) })] as [string, string])];
    return [
      el('h3', { textContent: tr('wind') }),
      this.slider(tr('strength'), 0, 2.5, 0.05, () => w.strength, (v) => (w.strength = v),
        v => v === 0 ? tr('calm') : tr('windAmount', { speed: (course().speed * v).toFixed(1), percent: Math.round(v * 100) }), () => this.D.wind.strength),
      el('p', {
        className: 'hint',
        textContent:
          tr('windHelp'),
      }),
      this.select(
        tr('direction'),
        dirs,
        () => String(w.direction) as string,
        (v) => (w.direction = Number(v)),
        () => String(this.D.wind.direction),
      ),
      directionHint,
      this.slider(tr('gusts'), 0, 2, 0.05, () => w.gust, (v) => (w.gust = v), (v) => (v === 0 ? tr('none') : `×${v.toFixed(2)}`), () => this.D.wind.gust),
      el('p', { className: 'hint', textContent: tr('gustHelp') }),
    ];
  }

  private buildAbout(): HTMLElement {
    this.licensesEl = el('pre', { className: 'licenses' });
    return el('div', {}, [
      el('h3', { textContent: tr('developer') }),
      el('p', { textContent: 'Ryusei Yamaguchi (mandel59)' }),
      el('h3', { textContent: tr('repository') }),
      el('a', {
        href: 'https://github.com/mandel59/fpvdronesim',
        target: '_blank',
        rel: 'noopener noreferrer',
        textContent: 'mandel59/fpvdronesim',
      }),
      el('h3', { textContent: tr('licenses') }),
      el('p', { textContent: tr('licenseInfo') }),
      this.licensesEl,
    ]);
  }

  /** Fills in the licenses of the bundled packages when the tab is opened (again after a failure). */
  private async loadLicenses(): Promise<void> {
    if (this.licensesLoaded) return;
    this.licensesEl.textContent = tr('loading');
    try {
      // written by the build, made up by the dev server (see vite.config.ts); were it missing, the
      // deployed site would answer with index.html
      const res = await fetch('/third-party-licenses.txt');
      if (!res.ok || !res.headers.get('Content-Type')?.startsWith('text/plain')) throw new Error('no license file');
      this.licensesEl.textContent = await res.text();
      this.licensesLoaded = true;
    } catch {
      this.licensesEl.textContent = tr('licenseError');
    }
  }

  private buildHelp(): HTMLElement {
    const rows: [string, string][] = [
      ['W / S', tr('raiseLower')],
      ['Space', tr('zeroThrottle')],
      ['A / D', tr('yawHelp')],
      ['↑ / ↓', tr('pitchHelp')],
      ['← / →', tr('rollHelp')],
      ['R', tr('reset')],
      ['M', tr('modeHelp')],
      ['F', tr('turtleHelp')],
      ['C', tr('viewHelp')],
      ['P', tr('pauseHelp')],
      [tr('whilePaused'), tr('navigatePause')],
      ['N', tr('muteHelp')],
      ['T', tr('lessonHelp')],
      ['G', tr('toggleDemo')],
      ['Esc', tr('openSettings')],
      [tr('inSettings'), tr('settingsKeys')],
      [tr('gamepad'), tr('settingsPad')],
    ];
    const tutBtn = this.button(tr('angleLesson'), () => this.onStartTutorial('angle'), 'primary');
    const acroBtn = this.button(tr('acroLesson'), () => this.onStartTutorial('acro'));
    const demoBtn = this.button(tr('watchDemo'), () => this.onStartDemo());
    demoBtn.prepend(keycap('G'));
    const t = el('table', { className: 'help' });
    for (const [k, v] of rows) t.append(el('tr', {}, [el('td', {}, [keycap(k)]), el('td', { textContent: v })]));
    return el('div', {}, [
      el('div', { className: 'row' }, [tutBtn, acroBtn, demoBtn]),
      t,
      el('p', {
        className: 'hint',
        textContent:
          tr('padHelp') + ' ' + tr('rcHelp'),
      }),
    ]);
  }

  private cancelCalibration(): void {
    if (!this.calibration) return;
    this.calibration = null;
    this.calBtn.textContent = tr('beginCal');
    this.statusEl.textContent = tr('cancelledCal');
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
