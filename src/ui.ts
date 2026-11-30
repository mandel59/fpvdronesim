import type { InputManager } from './input';
import { actualRate } from './rates';
import { fcThrottle, throttleLimit, type ThrottleLimitType } from './fc';
import { CURVE_POINTS, linearCurve, txThrottle } from './transmitter';
import {
  BUTTON_ACTIONS,
  CHANNELS,
  defaultSettings,
  INPUT_PRESETS,
  assignButton,
  saveSettings,
  STD_BUTTON_NAMES,
  type ButtonAction,
  type Channel,
  type InputProfile,
  type Settings,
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
  /** horizontal reference line */
  hline?: { y: number; label: string };
  /** editable points */
  points?: { x: number; y: number }[];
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
  g.fillStyle = '#111a';
  g.fillRect(0, 0, W, H);
  g.strokeStyle = '#444';
  g.lineWidth = 1;
  g.beginPath();
  for (let i = 0; i <= 4; i++) {
    g.moveTo(px(i / 4), py(0));
    g.lineTo(px(i / 4), py(1));
    g.moveTo(px(0), py(i / 4));
    g.lineTo(px(1), py(i / 4));
  }
  g.stroke();
  g.strokeStyle = '#666';
  g.setLineDash([2, 4]);
  g.beginPath();
  g.moveTo(px(0), py(0));
  g.lineTo(px(1), py(1));
  g.stroke();
  if (o.hline) {
    g.strokeStyle = '#fc6';
    g.setLineDash([6, 4]);
    g.beginPath();
    g.moveTo(px(0), py(o.hline.y));
    g.lineTo(px(1), py(o.hline.y));
    g.stroke();
  }
  g.setLineDash([]);
  g.strokeStyle = '#4fd1ff';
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
    g.fillStyle = '#4fd1ff';
    g.fillRect(px(p.x) - 5, py(p.y) - 5, 10, 10);
  }
  if (o.live !== undefined) {
    g.fillStyle = '#fff';
    g.beginPath();
    g.arc(px(o.live), py(f(o.live)), 5, 0, Math.PI * 2);
    g.fill();
  }
  g.font = '12px sans-serif';
  g.fillStyle = '#ccc';
  g.fillText(o.yLabel, 12, 20);
  g.textAlign = 'right';
  g.fillText(o.xLabel, W - 12, H - 14);
  g.textAlign = 'left';
  if (o.mid) {
    g.fillStyle = '#4fd1ff';
    g.fillText('○ 中点', 12, 36);
  }
  if (o.hline) {
    g.fillStyle = '#fc6';
    g.fillText(o.hline.label, 12, py(o.hline.y) - 6);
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
  open = false;
  onStartTutorial: () => void = () => {};
  onStartDemo: () => void = () => {};
  private refreshers: (() => void)[] = [];
  private live: (() => void)[] = [];
  private detect: Detect | null = null;
  private calibrating = false;
  private statusEl!: HTMLElement;
  private rateCanvas!: HTMLCanvasElement;
  private thrCanvas!: HTMLCanvasElement;
  /** latest hover-throttle measurement (after thr_mid/thr_expo), provided by the app */
  hoverMeasurement: () => { value: number; live: boolean } | null = () => null;
  private padSelect!: HTMLSelectElement;
  private placeholder: InputProfile = INPUT_PRESETS.gamepad.profile();
  private lastPadId = '';

  constructor(private s: Settings, private input: InputManager, private onChange: () => void) {
    this.root = el('div', { id: 'menu', className: 'hidden' });
    document.body.append(this.root);
    this.build();
    window.addEventListener('gamepadconnected', () => this.refreshPads());
    window.addEventListener('gamepaddisconnected', () => this.refreshPads());
  }

  toggle(force?: boolean): void {
    this.open = force ?? !this.open;
    this.root.classList.toggle('hidden', !this.open);
    if (this.open) {
      this.refreshPads();
      this.refreshAll();
    } else {
      this.detect = null;
      this.calibrating = false;
      this.input.suppressButtons = false;
    }
  }

  private changed(): void {
    saveSettings(this.s);
    this.onChange();
  }

  private refreshAll(): void {
    for (const r of this.refreshers) r();
    this.drawRates();
  }

  // ---------------------------------------------------------------- widgets
  private slider(label: string, min: number, max: number, step: number, get: () => number, set: (v: number) => void, fmt = (v: number) => String(v)): HTMLElement {
    const input = el('input', { type: 'range', min: String(min), max: String(max), step: String(step) });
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
    return el('div', { className: 'row' }, [el('label', { textContent: label }), input, val]);
  }

  private checkbox(label: string, get: () => boolean, set: (v: boolean) => void): HTMLElement {
    const input = el('input', { type: 'checkbox' });
    this.refreshers.push(() => (input.checked = get()));
    input.addEventListener('change', () => {
      set(input.checked);
      this.changed();
    });
    return el('div', { className: 'row' }, [el('label', { textContent: label }), input]);
  }

  private select<T extends string>(label: string, options: [T, string][], get: () => T, set: (v: T) => void): HTMLElement {
    const sel = el('select');
    for (const [v, t] of options) sel.append(el('option', { value: v, textContent: t }));
    this.refreshers.push(() => (sel.value = get()));
    sel.addEventListener('change', () => {
      set(sel.value as T);
      this.changed();
    });
    return el('div', { className: 'row' }, [el('label', { textContent: label }), sel]);
  }

  private button(text: string, onClick: () => void, cls = ''): HTMLButtonElement {
    const b = el('button', { textContent: text, className: cls });
    b.addEventListener('click', onClick);
    return b;
  }

  // ---------------------------------------------------------------- layout
  private build(): void {
    const tabs: [string, HTMLElement][] = [
      ['操作', this.buildControls()],
      ['FC (Betaflight)', this.buildRates()],
      ['機体', this.buildQuad()],
      ['シミュレーション', this.buildSim()],
      ['ヘルプ', this.buildHelp()],
    ];
    const bar = el('div', { className: 'tabs' });
    const body = el('div', { className: 'tabbody' });
    tabs.forEach(([name, page], i) => {
      const b = this.button(name, () => {
        bar.querySelectorAll('button').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        body.querySelectorAll('.page').forEach((p) => p.classList.add('hidden'));
        page.classList.remove('hidden');
        if (name === 'FC (Betaflight)') this.drawRates();
      });
      if (i === 0) b.classList.add('active');
      else page.classList.add('hidden');
      page.classList.add('page');
      bar.append(b);
      body.append(page);
    });
    const footer = el('div', { className: 'footer' }, [
      this.button('すべて初期化', () => {
        if (!confirm('すべての設定を初期値に戻しますか？')) return;
        Object.assign(this.s, defaultSettings());
        this.refreshAll();
        this.changed();
      }),
      this.button('閉じる (Esc)', () => this.toggle(false), 'primary'),
    ]);
    const panel = el('div', { className: 'panel' }, [el('h1', { textContent: 'FPV Drone Sim 設定' }), bar, body, footer]);
    this.root.append(panel);
  }

  /** Profile of the connected controller (or a throwaway placeholder when none). */
  private prof(): InputProfile {
    return this.input.activeProfile() ?? this.placeholder;
  }

  private buildControls(): HTMLElement {
    const page = el('div');
    this.padSelect = el('select');
    this.padSelect.addEventListener('change', () => {
      this.s.input.gamepadIndex = parseInt(this.padSelect.value, 10);
      this.changed();
      this.refreshAll();
    });
    page.append(
      this.select('入力', [['auto', 'ゲームパッド/送信機 (接続時)'], ['keyboard', 'キーボードのみ']], () => this.s.input.source, (v) => (this.s.input.source = v)),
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

    const presets = el('div', { className: 'row' }, [el('label', { textContent: 'プリセット' })]);
    for (const p of Object.values(INPUT_PRESETS)) {
      presets.append(
        this.button(p.label, () => {
          if (!this.input.activeProfile()) return;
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
      ),
    );

    // channel mapping table
    const table = el('table', { className: 'map' });
    table.append(el('tr', {}, ['チャンネル', '軸', '反転', '', '出力'].map((t) => el('th', { textContent: t }))));
    for (const ch of CHANNELS) {
      const axisSel = el('select');
      for (let i = 0; i < 10; i++) axisSel.append(el('option', { value: String(i), textContent: `Axis ${i}` }));
      axisSel.addEventListener('change', () => {
        this.prof().map[ch].axis = parseInt(axisSel.value, 10);
        this.changed();
      });
      const inv = el('input', { type: 'checkbox' });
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
    const calBtn = this.button('キャリブレーション開始', () => {
      if (!this.input.activeProfile()) return;
      if (!this.calibrating) {
        this.calibrating = true;
        this.prof().calibMin = [];
        this.prof().calibMax = [];
        calBtn.textContent = 'キャリブレーション完了';
        this.statusEl.textContent = '全てのスティックを端から端まで大きく回してから「完了」を押してください。';
      } else {
        this.calibrating = false;
        calBtn.textContent = 'キャリブレーション開始';
        this.statusEl.textContent = 'キャリブレーションを保存しました。';
        this.changed();
      }
    });
    const clearCal = this.button('キャリブレーション解除', () => {
      this.prof().calibMin = [];
      this.prof().calibMax = [];
      this.changed();
    });
    page.append(el('div', { className: 'row' }, [el('label', { textContent: 'キャリブレーション' }), calBtn, clearCal]));
    page.append(this.slider('デッドバンド', 0, 0.25, 0.005, () => this.prof().deadband, (v) => (this.prof().deadband = v), (v) => v.toFixed(3)));
    page.append(this.buildTx());

    // button assignments
    page.append(el('h3', { textContent: 'ボタン割り当て' }));
    const btable = el('table', { className: 'map' });
    for (const a of BUTTON_ACTIONS) {
      const lbl = el('span');
      this.refreshers.push(() => {
        const i = this.prof().buttons[a];
        lbl.textContent = i >= 0 ? `Button ${i}${STD_BUTTON_NAMES[i] ? ` (${STD_BUTTON_NAMES[i]})` : ''}` : 'なし';
      });
      const det = this.button('検出', () => this.startDetect({ kind: 'button', target: a }));
      const clr = this.button('解除', () => {
        this.prof().buttons[a] = -1;
        this.refreshAll();
        this.changed();
      });
      btable.append(el('tr', {}, [el('td', { textContent: ACTION_LABEL[a] }), el('td', {}, [lbl]), el('td', {}, [det, ' ', clr])]));
    }
    page.append(btable);

    const rumbleRow = this.checkbox('振動（クラッシュ時）', () => this.prof().rumble, (v) => (this.prof().rumble = v));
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
    this.input.suppressButtons = d.kind === 'button';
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
      const i = pad.buttons.findIndex((b, k) => (b.pressed || b.value > 0.5) && !d.startButtons[k]);
      if (i >= 0) {
        let msg = `Button ${i} を割り当てました。`;
        if (d.target === 'trigger') p.triggerButton = i;
        else if (d.target) {
          const removed = assignButton(p.buttons, d.target, i);
          if (removed.length) msg += `（「${removed.map((a) => ACTION_LABEL[a]).join('」「')}」から外しました）`;
        }
        this.statusEl.textContent = msg;
        this.finishDetect();
        this.refreshAll();
        this.changed();
      } else if (performance.now() > d.until) {
        this.statusEl.textContent = 'タイムアウトしました。';
        this.finishDetect();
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
      this.finishDetect();
    }
  }

  private finishDetect(): void {
    this.detect = null;
    // keep suppressing until the detected button is released
    setTimeout(() => (this.input.suppressButtons = false), 400);
  }

  private refreshPads(): void {
    const sel = this.padSelect;
    sel.innerHTML = '';
    sel.append(el('option', { value: '-1', textContent: '自動（最初のデバイス）' }));
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) if (p) sel.append(el('option', { value: String(p.index), textContent: `${p.index}: ${p.id}` }));
    sel.value = String(this.s.input.gamepadIndex);
    if (sel.selectedIndex < 0) sel.value = '-1';
  }

  /** Transmitter-side shaping (EdgeTX expo + 5-point throttle curve), stored per controller. */
  private buildTx(): HTMLElement {
    const box = el('div');
    box.append(
      el('h3', { textContent: '送信機（EdgeTX 相当）' }),
      el('p', {
        className: 'hint',
        textContent:
          '送信機の中でチャンネルを送り出す前に行う加工です（このコントローラー専用に保存。キーボードには適用されません）。' +
          'エクスポは k·x³ + (1−k)·x、スロットルは 5 点カーブです。点をドラッグして調整できます。',
      }),
    );
    const axes: ['roll' | 'pitch' | 'yaw', string][] = [['roll', 'ロール'], ['pitch', 'ピッチ'], ['yaw', 'ヨー']];
    for (const [ax, name] of axes) {
      box.append(this.slider(`エクスポ ${name}`, 0, 100, 1, () => this.prof().tx.expo[ax], (v) => (this.prof().tx.expo[ax] = v), (v) => `${v}%`));
    }

    const canvas = el('canvas', { width: 360, height: 220, className: 'ratecurve curveedit' });
    const values = el('div', { className: 'hint' });
    const pointX = (i: number) => i / (CURVE_POINTS - 1);
    const pointY = (v: number) => (v + 100) / 200;
    let drag = -1;
    const pick = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      return { x: ((e.clientX - r.left) / r.width) * canvas.width, y: ((e.clientY - r.top) / r.height) * canvas.height };
    };
    canvas.addEventListener('pointerdown', (e) => {
      const p = pick(e);
      let best = -1, bestD = 30;
      this.prof().tx.thrCurve.forEach((v, i) => {
        const d = Math.hypot(plotX(canvas, pointX(i)) - p.x, plotY(canvas, pointY(v)) - p.y);
        if (d < bestD) (best = i), (bestD = d);
      });
      if (best < 0) return;
      drag = best;
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (drag < 0) return;
      const p = pick(e);
      const y = (canvas.height - PLOT_M - p.y) / (canvas.height - 2 * PLOT_M);
      this.prof().tx.thrCurve[drag] = Math.round(Math.max(-100, Math.min(100, y * 200 - 100)));
    });
    const endDrag = () => {
      if (drag < 0) return;
      drag = -1;
      this.changed();
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);

    box.append(
      el('div', { className: 'row' }, [el('label', { textContent: 'スロットル カーブ' })]),
      canvas,
      values,
      this.checkbox('なめらか（Smooth）', () => this.prof().tx.thrSmooth, (v) => (this.prof().tx.thrSmooth = v)),
      el('div', { className: 'row' }, [
        this.button('直線に戻す', () => {
          this.prof().tx.thrCurve = linearCurve();
          this.prof().tx.thrSmooth = false;
          this.refreshAll();
          this.changed();
        }),
      ]),
    );
    this.live.push(() => {
      if (!canvas.offsetParent) return;
      const tx = this.prof().tx;
      const pad = this.input.getGamepad();
      plotCurve(canvas, (x) => txThrottle(x, tx), {
        live: pad ? this.input.channelValue(pad, 'throttle') : undefined,
        points: tx.thrCurve.map((v, i) => ({ x: pointX(i), y: pointY(v) })),
        xLabel: 'スティック →',
        yLabel: 'チャンネル出力',
      });
      values.textContent = `点（スティック -100 / -50 / 0 / 50 / 100 %）: ${tx.thrCurve.map((v) => Math.round(v)).join(' / ')}`;
    });
    return box;
  }

  private buildRates(): HTMLElement {
    const page = el('div');
    page.append(el('p', { className: 'hint', textContent: 'Betaflight の Actual Rates 形式です（アクロモード時に有効。ヨーは全モード）。' }));
    const axes: ['roll' | 'pitch' | 'yaw', string][] = [['roll', 'ロール'], ['pitch', 'ピッチ'], ['yaw', 'ヨー']];
    for (const [ax, name] of axes) {
      const r = this.s.rates;
      page.append(
        el('h3', { textContent: name }),
        this.slider('センター感度', 10, 400, 5, () => r[ax].center, (v) => (r[ax].center = v), (v) => `${v}°/s`),
        this.slider('最大レート', 100, 1800, 10, () => r[ax].max, (v) => (r[ax].max = v), (v) => `${v}°/s`),
        this.slider('エクスポ', 0, 1, 0.01, () => r[ax].expo, (v) => (r[ax].expo = v), (v) => v.toFixed(2)),
      );
    }
    this.rateCanvas = el('canvas', { width: 360, height: 220, className: 'ratecurve' });
    page.append(this.rateCanvas);

    const fc = this.s.fc;
    page.append(
      el('h3', { textContent: 'スロットル（フライトコントローラー）' }),
      el('p', {
        className: 'hint',
        textContent:
          'Betaflight の thr_mid / thr_expo / throttle_limit / vbat_sag_compensation に相当します。送信機から来たスロットル（「操作」タブの送信機カーブ適用後）をここで加工してミキサーに渡します。',
      }),
      this.slider('thr_mid', 0, 1, 0.01, () => fc.thrMid, (v) => (fc.thrMid = v), (v) => `${Math.round(v * 100)}`),
      this.slider('thr_expo', 0, 1, 0.01, () => fc.thrExpo, (v) => (fc.thrExpo = v), (v) => `${Math.round(v * 100)}`),
      this.select<ThrottleLimitType>(
        'throttle_limit_type',
        [
          ['off', 'OFF'],
          ['scale', 'SCALE（全体を縮める）'],
          ['clip', 'CLIP（上限で頭打ち）'],
        ],
        () => fc.throttleLimitType,
        (v) => (fc.throttleLimitType = v),
      ),
      this.slider('throttle_limit_percent', 0.25, 1, 0.01, () => fc.throttleLimitPercent, (v) => (fc.throttleLimitPercent = v), (v) => `${Math.round(v * 100)}`),
      this.slider('vbat_sag_compensation', 0, 1, 0.01, () => fc.vbatSagComp, (v) => (fc.vbatSagComp = v), (v) => `${Math.round(v * 100)}%`),
      el('p', {
        className: 'hint',
        textContent:
          'thr_expo を上げると thr_mid のまわりでカーブが寝て、高度の微調整がしやすくなります。thr_mid はホバリング時のスロットルに合わせるのが定番です。' +
          'vbat_sag_compensation は満充電時のモーター出力を絞り、電圧が下がるにつれて戻すことで、同じスティック位置で同じ推力を保ちます。',
      }),
    );

    // hover measurement (what pilots read from the OSD / blackbox)
    const measured = el('span', { className: 'val' });
    const applyBtn = this.button('thr_mid に設定', () => {
      const m = this.hoverMeasurement();
      if (!m) return;
      fc.thrMid = Math.round(m.value * 100) / 100;
      this.refreshAll();
      this.changed();
    });
    page.append(el('div', { className: 'row' }, [el('label', { textContent: 'ホバリング時のスロットル' }), measured, applyBtn]));
    this.live.push(() => {
      const m = this.hoverMeasurement();
      measured.textContent = m ? `${Math.round(m.value * 100)}%${m.live ? '（測定中）' : ''}` : '未測定：水平・一定高度で 2 秒以上ホバリングすると測れます';
      applyBtn.disabled = !m;
    });

    this.thrCanvas = el('canvas', { width: 360, height: 220, className: 'ratecurve' });
    page.append(this.thrCanvas);
    this.live.push(() => {
      if (!this.thrCanvas.offsetParent) return;
      const m = this.hoverMeasurement();
      plotCurve(this.thrCanvas, (x) => fcThrottle(x, fc), {
        live: this.input.sticks.throttle,
        mid: { x: fc.thrMid, y: fcThrottle(fc.thrMid, fc) },
        hline: m ? { y: throttleLimit(m.value, fc), label: `ホバリング ${Math.round(m.value * 100)}%` } : undefined,
        xLabel: 'スロットル チャンネル →',
        yLabel: 'ミキサーへ',
      });
    });
    return page;
  }

  private drawRates(): void {
    const c = this.rateCanvas;
    if (!c) return;
    const g = c.getContext('2d')!;
    const W = c.width, H = c.height;
    g.clearRect(0, 0, W, H);
    g.fillStyle = '#111a';
    g.fillRect(0, 0, W, H);
    const maxR = Math.max(this.s.rates.roll.max, this.s.rates.pitch.max, this.s.rates.yaw.max, 200);
    g.strokeStyle = '#444';
    g.beginPath();
    for (let i = 0; i <= 4; i++) {
      g.moveTo((i / 4) * W, 0);
      g.lineTo((i / 4) * W, H);
    }
    g.stroke();
    const cols: [keyof Settings['rates'], string][] = [['roll', '#f66'], ['pitch', '#6f6'], ['yaw', '#69f']];
    for (const [ax, col] of cols) {
      g.strokeStyle = col;
      g.lineWidth = 2;
      g.beginPath();
      for (let i = 0; i <= 100; i++) {
        const x = i / 100;
        const y = actualRate(x, this.s.rates[ax]);
        const px = x * W, py = H - (y / maxR) * (H - 10) - 5;
        if (i === 0) g.moveTo(px, py);
        else g.lineTo(px, py);
      }
      g.stroke();
    }
    g.fillStyle = '#ccc';
    g.font = '12px sans-serif';
    g.fillText(`${maxR}°/s`, 4, 14);
    g.fillText('スティック量 →', W - 90, H - 6);
  }

  private buildQuad(): HTMLElement {
    const q = this.s.quad;
    return el('div', {}, [
      this.slider('カメラ角度', 0, 70, 1, () => q.cameraTilt, (v) => (q.cameraTilt = v), (v) => `${v}°`),
      this.slider('視野角 (水平)', 60, 150, 1, () => q.fov, (v) => (q.fov = v), (v) => `${v}°`),
      this.slider('重量', 0.25, 1.5, 0.01, () => q.mass, (v) => (q.mass = v), (v) => `${Math.round(v * 1000)} g`),
      this.slider('推力重量比', 2, 14, 0.1, () => q.twr, (v) => (q.twr = v), (v) => v.toFixed(1)),
      this.slider('モーター応答', 0.005, 0.08, 0.001, () => q.motorTau, (v) => (q.motorTau = v), (v) => `${(v * 1000).toFixed(0)} ms`),
      this.slider('空気抵抗', 0.3, 2.5, 0.05, () => q.dragScale, (v) => (q.dragScale = v), (v) => `×${v.toFixed(2)}`),
    ]);
  }

  private buildSim(): HTMLElement {
    const m = this.s.sim;
    const gr = this.s.graphics;
    return el('div', {}, [
      this.select('フライトモード', [['acro', 'アクロ (Rate)'], ['angle', 'アングル (自動水平)']], () => m.mode, (v) => (m.mode = v)),
      this.slider('アングル最大傾き', 20, 85, 1, () => m.maxAngle, (v) => (m.maxAngle = v), (v) => `${v}°`),
      this.checkbox('スティック位置を表示', () => m.showSticks, (v) => (m.showSticks = v)),
      this.select('視点', [['fpv', 'FPV'], ['chase', '追従'], ['los', '目視 (LOS)']], () => m.view, (v) => (m.view = v)),
      this.checkbox('クラッシュ判定', () => m.crash, (v) => (m.crash = v)),
      this.slider('クラッシュ速度', 2, 25, 0.5, () => m.crashSpeed, (v) => (m.crashSpeed = v), (v) => `${v} m/s`),
      this.checkbox('バッテリー消耗・電圧降下', () => m.battery, (v) => (m.battery = v)),
      this.slider('乱気流', 0, 2, 0.05, () => m.turbulence, (v) => (m.turbulence = v), (v) => v.toFixed(2)),
      el('h3', { textContent: 'グラフィック' }),
      this.checkbox('影', () => gr.shadows, (v) => (gr.shadows = v)),
      this.slider('解像度スケール', 0.5, 2, 0.25, () => gr.pixelRatio, (v) => (gr.pixelRatio = v), (v) => `×${v}`),
      el('h3', { textContent: 'サウンド' }),
      this.checkbox('モーター音', () => this.s.audio.enabled, (v) => (this.s.audio.enabled = v)),
      this.slider('音量', 0, 1, 0.05, () => this.s.audio.volume, (v) => (this.s.audio.volume = v), (v) => `${Math.round(v * 100)}%`),
    ]);
  }

  private buildHelp(): HTMLElement {
    const rows: [string, string][] = [
      ['W / S', 'スロットル上げ / 下げ（キーボード）'],
      ['Space', 'スロットル 0'],
      ['A / D', 'ヨー 左 / 右'],
      ['↑ / ↓', 'ピッチ 前 / 後'],
      ['← / →', 'ロール 左 / 右'],
      ['R', 'リセット'],
      ['M', 'フライトモード切替 (アクロ / アングル)'],
      ['C', '視点切替 (FPV / 追従 / 目視)'],
      ['P', '一時停止'],
      ['N', 'モーター音 オン / オフ'],
      ['T', 'チュートリアル 開始 / 終了'],
      ['G', 'デモ（自動操縦） 開始 / 終了'],
      ['Esc / Tab', '設定メニュー'],
    ];
    const tutBtn = this.button('チュートリアルを開始 (T)', () => this.onStartTutorial(), 'primary');
    const demoBtn = this.button('デモを見る (G)', () => this.onStartDemo());
    const t = el('table', { className: 'help' });
    for (const [k, v] of rows) t.append(el('tr', {}, [el('td', {}, [el('kbd', { textContent: k })]), el('td', { textContent: v })]));
    return el('div', {}, [
      el('div', { className: 'row' }, [tutBtn, demoBtn]),
      t,
      el('p', {
        className: 'hint',
        textContent:
          'ゲームパッド（標準配置）: 左スティック = スロットル（上に倒した量）/ヨー、右スティック = ピッチ/ロール。A 次へ/決定、B リセット、X モード切替、Y 視点、RB 一時停止、Start 設定、Back チュートリアル、LB デモ。1 つのボタンには 1 つの役割だけが割り当たります。スロットル方式は「操作」タブでトリガー（RT）や全範囲にも変更できます。' +
          'RC 送信機は USB ジョイスティックモード (EdgeTX: USB → Joystick) で接続し、「検出」で各スティックを割り当ててください。リセットからスロットルを下げるとアームされます。番号付きゲートを順番に通過し、緑に光るのが次のゲートです。',
      }),
    ]);
  }

  /** Call every frame. */
  update(): void {
    if (!this.open) return;
    const padId = this.input.getGamepad()?.id ?? '';
    if (padId !== this.lastPadId) {
      this.lastPadId = padId;
      this.refreshPads();
      this.refreshAll();
    }
    this.updateDetect();
    const prof = this.input.activeProfile();
    if (this.calibrating && prof) {
      const axes = this.input.rawAxes();
      axes.forEach((v, i) => {
        const mn = prof.calibMin, mx = prof.calibMax;
        while (mn.length <= i) mn.push(Infinity);
        while (mx.length <= i) mx.push(-Infinity);
        mn[i] = Math.min(mn[i], v);
        mx[i] = Math.max(mx[i], v);
      });
    }
    for (const f of this.live) f();
  }
}
