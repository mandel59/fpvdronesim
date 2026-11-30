import type { InputManager } from './input';
import { actualRate } from './rates';
import { CHANNELS, defaultSettings, INPUT_PRESETS, saveSettings, type Channel, type Settings } from './settings';

const CH_LABEL: Record<Channel, string> = { throttle: 'スロットル', yaw: 'ヨー', pitch: 'ピッチ', roll: 'ロール' };
const CH_PROMPT: Record<Channel, string> = {
  throttle: 'スロットルを一番下から一番上へ動かしてください',
  yaw: 'ヨーを右へ倒してください',
  pitch: 'ピッチを前（上）へ倒してください',
  roll: 'ロールを右へ倒してください',
};

type Props = Record<string, unknown>;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, children: (Node | string)[] = []): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  Object.assign(e, props);
  for (const c of children) e.append(c);
  return e;
}

interface Detect {
  kind: 'axis' | 'button';
  channel?: Channel;
  start: number[];
  best: number;
  bestDelta: number;
  until: number;
}

export class SettingsUI {
  root: HTMLElement;
  open = false;
  private refreshers: (() => void)[] = [];
  private live: (() => void)[] = [];
  private detect: Detect | null = null;
  private calibrating = false;
  private statusEl!: HTMLElement;
  private rateCanvas!: HTMLCanvasElement;
  private padSelect!: HTMLSelectElement;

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
      ['レート', this.buildRates()],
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
        if (name === 'レート') this.drawRates();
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

  private buildControls(): HTMLElement {
    const page = el('div');
    this.padSelect = el('select');
    this.padSelect.addEventListener('change', () => {
      this.s.input.gamepadIndex = parseInt(this.padSelect.value, 10);
      this.changed();
    });
    page.append(
      this.select('入力', [['auto', 'ゲームパッド/送信機 (接続時)'], ['keyboard', 'キーボードのみ']], () => this.s.input.source, (v) => (this.s.input.source = v)),
      el('div', { className: 'row' }, [el('label', { textContent: 'デバイス' }), this.padSelect]),
    );
    const presets = el('div', { className: 'row' }, [el('label', { textContent: 'プリセット' })]);
    for (const p of Object.values(INPUT_PRESETS)) {
      presets.append(
        this.button(p.label, () => {
          this.s.input.map = structuredClone(p.map);
          this.refreshAll();
          this.changed();
        }),
      );
    }
    page.append(presets);
    this.statusEl = el('div', { className: 'status', textContent: 'ボタンを押すとブラウザーがコントローラーを認識します。' });
    page.append(this.statusEl);

    // channel mapping table
    const table = el('table', { className: 'map' });
    table.append(el('tr', {}, ['チャンネル', '軸', '反転', '', '出力'].map((t) => el('th', { textContent: t }))));
    for (const ch of CHANNELS) {
      const axisSel = el('select');
      for (let i = 0; i < 8; i++) axisSel.append(el('option', { value: String(i), textContent: `Axis ${i}` }));
      axisSel.addEventListener('change', () => {
        this.s.input.map[ch].axis = parseInt(axisSel.value, 10);
        this.changed();
      });
      const inv = el('input', { type: 'checkbox' });
      inv.addEventListener('change', () => {
        this.s.input.map[ch].invert = inv.checked;
        this.changed();
      });
      this.refreshers.push(() => {
        axisSel.value = String(this.s.input.map[ch].axis);
        inv.checked = this.s.input.map[ch].invert;
      });
      const meter = el('div', { className: 'meter' }, [el('div', { className: 'fill' })]);
      const fill = meter.firstChild as HTMLElement;
      this.live.push(() => {
        const axes = this.input.rawAxes();
        const v = axes.length ? this.input.channelValue(axes, ch) : this.input.sticks[ch];
        const n = ch === 'throttle' ? v : (v + 1) / 2;
        fill.style.width = `${(n * 100).toFixed(1)}%`;
      });
      const det = this.button('検出', () => this.startDetect({ kind: 'axis', channel: ch }));
      table.append(el('tr', {}, [el('td', { textContent: CH_LABEL[ch] }), el('td', {}, [axisSel]), el('td', {}, [inv]), el('td', {}, [det]), el('td', {}, [meter])]));
    }
    page.append(table);

    // calibration
    const calBtn = this.button('キャリブレーション開始', () => {
      if (!this.calibrating) {
        this.calibrating = true;
        this.s.input.calibMin = [];
        this.s.input.calibMax = [];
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
      this.s.input.calibMin = [];
      this.s.input.calibMax = [];
      this.changed();
    });
    page.append(el('div', { className: 'row' }, [el('label', { textContent: 'キャリブレーション' }), calBtn, clearCal]));
    page.append(this.slider('デッドバンド', 0, 0.15, 0.005, () => this.s.input.deadband, (v) => (this.s.input.deadband = v), (v) => v.toFixed(3)));

    const resetLbl = el('span', { className: 'val' });
    const modeLbl = el('span', { className: 'val' });
    this.refreshers.push(() => {
      resetLbl.textContent = this.s.input.resetButton >= 0 ? `Button ${this.s.input.resetButton}` : 'なし';
      modeLbl.textContent = this.s.input.modeButton >= 0 ? `Button ${this.s.input.modeButton}` : 'なし';
    });
    page.append(
      el('div', { className: 'row' }, [el('label', { textContent: 'リセットボタン' }), resetLbl, this.button('検出', () => this.startDetect({ kind: 'button', channel: undefined }, 'reset'))]),
      el('div', { className: 'row' }, [el('label', { textContent: 'モード切替ボタン' }), modeLbl, this.button('検出', () => this.startDetect({ kind: 'button', channel: undefined }, 'mode'))]),
    );

    // raw axes
    const raw = el('div', { className: 'raw' });
    page.append(el('h3', { textContent: '生の軸の値' }), raw);
    this.live.push(() => {
      const axes = this.input.rawAxes();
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
    });
    return page;
  }

  private detectTarget: 'reset' | 'mode' = 'reset';

  private startDetect(d: { kind: 'axis' | 'button'; channel?: Channel }, target: 'reset' | 'mode' = 'reset'): void {
    const pad = this.input.getGamepad();
    if (!pad) {
      this.statusEl.textContent = 'コントローラーが見つかりません。ボタンを押して認識させてください。';
      return;
    }
    this.detectTarget = target;
    this.detect = {
      kind: d.kind,
      channel: d.channel,
      start: [...pad.axes],
      best: -1,
      bestDelta: 0,
      until: performance.now() + (d.kind === 'axis' ? 3000 : 5000),
    };
    this.statusEl.textContent = d.kind === 'axis' ? CH_PROMPT[d.channel!] : '割り当てるボタンを押してください';
  }

  private updateDetect(): void {
    const d = this.detect;
    if (!d) return;
    const pad = this.input.getGamepad();
    if (!pad) return;
    if (d.kind === 'button') {
      const i = pad.buttons.findIndex((b) => b.pressed);
      if (i >= 0) {
        if (this.detectTarget === 'reset') this.s.input.resetButton = i;
        else this.s.input.modeButton = i;
        this.statusEl.textContent = `Button ${i} を割り当てました。`;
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
        this.s.input.map[d.channel] = { axis: d.best, invert: d.bestDelta < 0 };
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
    sel.value = String(this.s.input.gamepadIndex);
    if (sel.selectedIndex < 0) sel.value = '-1';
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
      ['Esc / Tab', '設定メニュー'],
    ];
    const t = el('table', { className: 'help' });
    for (const [k, v] of rows) t.append(el('tr', {}, [el('td', {}, [el('kbd', { textContent: k })]), el('td', { textContent: v })]));
    return el('div', {}, [
      t,
      el('p', {
        className: 'hint',
        textContent:
          'RC 送信機は USB ジョイスティックモード (EdgeTX: USB → Joystick) で接続し、「検出」で各スティックを割り当ててください。リセットからスロットルを下げるとアームされます。番号付きゲートを順番に通過し、緑に光るのが次のゲートです。',
      }),
    ]);
  }

  /** Call every frame. */
  update(): void {
    if (!this.open) return;
    this.updateDetect();
    if (this.calibrating) {
      const axes = this.input.rawAxes();
      axes.forEach((v, i) => {
        const mn = this.s.input.calibMin, mx = this.s.input.calibMax;
        while (mn.length <= i) mn.push(Infinity);
        while (mx.length <= i) mx.push(-Infinity);
        mn[i] = Math.min(mn[i], v);
        mx[i] = Math.max(mx[i], v);
      });
    }
    for (const f of this.live) f();
  }
}
