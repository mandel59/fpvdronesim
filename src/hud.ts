export interface HudInfo {
  mode: string;
  view: string;
  armed: boolean;
  crashed: boolean;
  needThrottleDown: boolean;
  paused: boolean;
  throttle: number;
  speedKmh: number;
  altitude: number;
  voltage: number;
  cells: number;
  mAh: number;
  current: number;
  batteryEnabled: boolean;
  flightTime: number;
  lapTime: number;
  lastLap?: number;
  bestLap: number;
  laps: number;
  nextGate: number;
  gateCount: number;
  raceStarted: boolean;
  flash: string;
  flashAge: number;
  inputSource: string;
  fps: number;
  soundHint: boolean;
  /** stick positions to visualize (Mode 2 layout), or null to hide */
  sticks: { throttle: number; yaw: number; pitch: number; roll: number } | null;
  /** persistent message shown near the bottom (e.g. demo instructions) */
  banner: string;
}

function fmtTime(t: number): string {
  if (!isFinite(t)) return '--:--.--';
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
}

/** Betaflight-style OSD drawn on a 2D canvas overlay. */
export class Hud {
  private ctx: CanvasRenderingContext2D;
  private scale = 1;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize(): void {
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(window.innerWidth * dpr);
    this.canvas.height = Math.round(window.innerHeight * dpr);
    this.scale = dpr * Math.max(0.7, Math.min(1.6, window.innerHeight / 800));
  }

  private text(s: string, x: number, y: number, align: CanvasTextAlign = 'left', size = 20, color = '#fff'): void {
    const g = this.ctx;
    g.font = `bold ${size * this.scale}px "Consolas", "Menlo", monospace`;
    g.textAlign = align;
    g.textBaseline = 'middle';
    g.lineWidth = 3.5 * this.scale;
    g.strokeStyle = 'rgba(0,0,0,0.85)';
    g.strokeText(s, x, y);
    g.fillStyle = color;
    g.fillText(s, x, y);
  }

  /** Two gimbal boxes: left = throttle (vertical) / yaw, right = pitch / roll. */
  private drawSticks(s: NonNullable<HudInfo['sticks']>, cx: number, cy: number): void {
    const g = this.ctx;
    const k = this.scale;
    const size = 64 * k;
    const gap = 64 * k;
    const boxes: [number, number, number, string, string][] = [
      [cx - gap / 2 - size, s.yaw, s.throttle * 2 - 1, 'スロットル', 'ヨー'],
      [cx + gap / 2, s.roll, s.pitch, 'ピッチ', 'ロール'],
    ];
    for (const [x, sx, sy, vLabel, hLabel] of boxes) {
      const y = cy - size / 2;
      g.fillStyle = 'rgba(0,0,0,0.35)';
      g.strokeStyle = 'rgba(255,255,255,0.6)';
      g.lineWidth = 1.5 * k;
      g.beginPath();
      g.roundRect(x, y, size, size, 8 * k);
      g.fill();
      g.stroke();
      g.strokeStyle = 'rgba(255,255,255,0.2)';
      g.beginPath();
      g.moveTo(x + size / 2, y + 4 * k);
      g.lineTo(x + size / 2, y + size - 4 * k);
      g.moveTo(x + 4 * k, y + size / 2);
      g.lineTo(x + size - 4 * k, y + size / 2);
      g.stroke();
      const r = size / 2 - 8 * k;
      g.fillStyle = '#4fd1ff';
      g.beginPath();
      g.arc(x + size / 2 + sx * r, y + size / 2 - sy * r, 6 * k, 0, Math.PI * 2);
      g.fill();
      this.text(`${vLabel}・${hLabel}`, x + size / 2, y + size + 12 * k, 'center', 11, '#ddd');
    }
  }

  draw(h: HudInfo): void {
    const g = this.ctx;
    const W = this.canvas.width, H = this.canvas.height, k = this.scale;
    g.clearRect(0, 0, W, H);
    const pad = 28 * k;
    const line = 26 * k;
    const blink = Math.floor(performance.now() / 400) % 2 === 0;

    // top-left: mode / status
    this.text(h.mode, pad, pad, 'left', 20, h.mode === 'ACRO' ? '#fff' : '#9ef');
    this.text(h.crashed ? 'CRASH' : h.armed ? 'ARMED' : 'DISARMED', pad, pad + line, 'left', 18, h.crashed ? '#f55' : h.armed ? '#6f6' : '#fc6');
    this.text(`${h.view}  ${h.inputSource}`, pad, pad + line * 2, 'left', 14, '#ccc');

    // top-center: lap timer
    if (h.raceStarted) {
      this.text(`LAP ${h.laps + 1}  ${fmtTime(h.lapTime)}`, W / 2, pad, 'center', 24);
      const sub = `LAST ${h.lastLap !== undefined ? fmtTime(h.lastLap) : '--:--.--'}   BEST ${fmtTime(h.bestLap)}`;
      this.text(sub, W / 2, pad + line, 'center', 16, '#ddd');
    } else {
      this.text('ゲート1を通過でスタート', W / 2, pad, 'center', 20, '#ddd');
      if (isFinite(h.bestLap)) this.text(`BEST ${fmtTime(h.bestLap)}`, W / 2, pad + line, 'center', 16, '#ddd');
    }
    this.text(`GATE ${h.nextGate + 1}/${h.gateCount}`, W / 2, pad + line * 2, 'center', 16, '#6f6');

    // top-right: battery
    if (h.batteryEnabled) {
      const cell = h.voltage / h.cells;
      const low = cell < 3.5;
      const vColor = low ? (blink ? '#f44' : '#fff') : cell < 3.7 ? '#fc6' : '#fff';
      this.text(`${h.voltage.toFixed(1)}V`, W - pad, pad, 'right', 22, vColor);
      this.text(`${h.current.toFixed(0)}A ${h.mAh.toFixed(0)}mAh`, W - pad, pad + line, 'right', 16, '#ddd');
      if (low) this.text('LOW BATTERY', W - pad, pad + line * 2, 'right', 16, blink ? '#f44' : '#fff');
    } else {
      this.text('BATT ∞', W - pad, pad, 'right', 18);
    }

    // bottom-left: throttle & speed
    this.text(`THR ${Math.round(h.throttle * 100)}%`, pad, H - pad - line, 'left', 20);
    this.text(`${Math.round(h.speedKmh)} km/h`, pad, H - pad, 'left', 20);

    // bottom-right: altitude & time
    this.text(`ALT ${h.altitude.toFixed(1)}m`, W - pad, H - pad - line, 'right', 20);
    this.text(`FLY ${fmtTime(h.flightTime).slice(0, -3)}`, W - pad, H - pad, 'right', 20);
    this.text(`${Math.round(h.fps)} fps`, W - pad, H - pad - line * 2, 'right', 12, '#aaa');

    // crosshair
    if (h.view === 'FPV') {
      const cx = W / 2, cy = H / 2, s = 10 * k;
      g.strokeStyle = 'rgba(255,255,255,0.75)';
      g.lineWidth = 2 * k;
      g.beginPath();
      g.moveTo(cx - s * 2, cy);
      g.lineTo(cx - s * 0.6, cy);
      g.moveTo(cx + s * 0.6, cy);
      g.lineTo(cx + s * 2, cy);
      g.moveTo(cx, cy - s * 0.6);
      g.lineTo(cx, cy - s * 1.4);
      g.stroke();
    }

    // center messages
    if (h.crashed) {
      this.text('CRASHED', W / 2, H / 2 - 60 * k, 'center', 40, '#f55');
      this.text('R / リセットボタンで再スタート', W / 2, H / 2 - 20 * k, 'center', 18);
    } else if (h.needThrottleDown) {
      this.text('スロットルを下げるとアーム', W / 2, H / 2 - 50 * k, 'center', 22, blink ? '#fc6' : '#fff');
    }
    if (h.sticks) this.drawSticks(h.sticks, W / 2, H - pad - 70 * k);
    if (h.banner) this.text(h.banner, W / 2, H - pad - line * 1.6, 'center', 15, blink ? '#9ef' : '#fff');
    if (h.soundHint) this.text('クリックまたはキー入力でサウンド開始', W / 2, H - pad - line * 2, 'center', 14, '#ccc');
    if (h.paused) this.text('PAUSED', W / 2, H / 2 + 60 * k, 'center', 32, '#9ef');
    if (h.flash && h.flashAge < 2.5) {
      const a = Math.max(0, 1 - h.flashAge / 2.5);
      g.globalAlpha = a;
      this.text(h.flash, W / 2, H * 0.3, 'center', 34, '#6f6');
      g.globalAlpha = 1;
    }
  }
}

export { fmtTime };
