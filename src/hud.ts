import { tr } from './i18n';
import type { PauseDisplay } from './pause';

export interface HudInfo {
  mode: string;
  view: string;
  armed: boolean;
  crashed: boolean;
  needThrottleDown: boolean;
  paused: boolean;
  throttle: number;
  /** horizontal (ground) speed in m/s, or null to hide */
  hSpeed: number | null;
  /** vertical speed in m/s (+ up), or null to hide */
  vSpeed: number | null;
  speedUnit: 'kmh' | 'ms';
  altitude: number;
  voltage: number;
  cells: number;
  /** FC-filtered average cell voltage, used for the warnings (raw voltage dips on every punch-out) */
  cellFiltered: number;
  /** remaining charge from the mAh drawn (0..100), or null to hide */
  remainingPct: number | null;
  /** consumed-capacity alarm reached (LAND SOON) */
  capAlarm: boolean;
  mAh: number;
  current: number;
  batteryEnabled: boolean;
  flightTime: number;
  lapTime: number;
  lastLap?: number;
  bestLap: number;
  laps: number;
  nextGate: number;
  gateDirection: number | null;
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
  /** craft attitude for the artificial horizon (rad; roll right +, pitch nose-up +), or null to hide */
  horizon: { roll: number; pitch: number } | null;
  /** what to do after a crash (device-specific), shown under CRASHED */
  crashHint: string;
  /** turtle mode instructions, or empty when off */
  turtle: string;
  /** horizon sidebars (static brackets left / right of centre) */
  sidebars: boolean;
}

/** Battery warning thresholds per cell (Betaflight vbat_warning_cell_voltage / vbat_min_cell_voltage). */
const BATT_WARNING_CELL = 3.5;
const BATT_MIN_CELL = 3.3;

/** Betaflight osd_ahi_max_pitch: the horizon reaches the edge of its box at this pitch. */
const AHI_MAX_PITCH = (20 * Math.PI) / 180;

function fmtTime(t: number): string {
  if (!isFinite(t)) return '--:--.--';
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
}

/** Flight instruments and warnings use fixed English OSD labels in every view.
 * Simulator controls, menus and help follow the selected language. */
export class Hud {
  private ctx: CanvasRenderingContext2D;
  private scale = 1;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    this.resize();
  }

  resize(headsetAspect?: number): void {
    if (headsetAspect !== undefined) {
      // Match the virtual display without stretching glyphs or the horizon.
      this.canvas.width = Math.round(720 * headsetAspect);
      this.canvas.height = 720;
      this.scale = 1.25;
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(window.innerWidth * dpr);
    this.canvas.height = Math.round(window.innerHeight * dpr);
    this.scale = dpr * Math.max(0.7, Math.min(1.6, window.innerHeight / 800));
  }

  /** Keep the bar above the bottom telemetry on the narrower 4:3 display. */
  drawPause(menu: PauseDisplay, mode: string, shortcut: string): void {
    const g = this.ctx;
    const { picking, labels, selected, hints } = menu;
    const panel = (x: number, y: number, w: number, h: number, color: string) => {
      g.fillStyle = color;
      g.beginPath();
      g.roundRect(x, y, w, h, 12);
      g.fill();
    };
    g.save();
    const center = this.canvas.width / 2;
    const top = picking ? 150 : this.canvas.width === 960 ? 426 : 454;
    const width = picking ? 520 : 904;
    const height = 114 + (picking ? labels.length : 1) * 54;
    const left = center - width / 2;
    panel(left, top, width, height, 'rgba(9,20,34,.94)');
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = 'bold 26px system-ui';
    g.fillStyle = '#f2f7fd';
    g.fillText(picking ? tr('chooseCourse') : `${tr('pause')} · ${mode}`, center, top + 31);
    const w = (width - 36) / (picking ? 1 : labels.length);
    labels.forEach((label, i) => {
      const x = left + 18 + (picking ? 0 : i * w);
      const y = top + 58 + (picking ? i * 54 : 0);
      panel(x + 4, y, w - 8, 46, i === selected ? '#74e2f2' : '#203249');
      g.fillStyle = i === selected ? '#062332' : '#f2f7fd';
      g.fillText(label, x + w / 2, y + 22, w - 24);
    });
    g.font = '22px system-ui';
    g.fillStyle = '#c9d8e9';
    g.fillText(picking ? hints : hints + shortcut, center, top + height - 30, width - 42);
    g.restore();
  }

  private text(s: string, x: number, y: number, align: CanvasTextAlign = 'left', size = 20, color = '#fff'): void {
    const g = this.ctx;
    g.font = `bold ${size * this.scale}px "Consolas", "Menlo", monospace`;
    g.textAlign = align;
    g.textBaseline = 'middle';
    g.lineWidth = 3.5 * this.scale;
    g.strokeStyle = 'rgba(0,0,0,0.85)';
    // round joins: the default miter join pokes sharp spikes out of letters like M, V, A
    g.lineJoin = 'round';
    // Keep long centred notices inside narrow browser panes.
    const maxWidth = this.canvas.width - 24 * this.scale;
    g.strokeText(s, x, y, maxWidth);
    g.fillStyle = color;
    g.fillText(s, x, y, maxWidth);
  }

  /** Two gimbal boxes: left = throttle (vertical) / yaw, right = pitch / roll. */
  private drawSticks(s: NonNullable<HudInfo['sticks']>, cx: number, cy: number): void {
    const g = this.ctx;
    const k = this.scale;
    const size = 64 * k;
    const gap = 64 * k;
    const boxes: [number, number, number, string, string][] = [
      [cx - gap / 2 - size, s.yaw, s.throttle * 2 - 1, 'THR', 'YAW'],
      [cx + gap / 2, s.roll, s.pitch, 'PITCH', 'ROLL'],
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
      this.text(`${vLabel} / ${hLabel}`, x + size / 2, y + size + 12 * k, 'center', 11, '#ddd');
    }
  }

  /**
   * Betaflight-style artificial horizon and sidebars. The box is sized like the analog OSD element
   * (sidebars ±7 of 30 columns, ±3 of 16 rows); the horizon follows the craft attitude, not the camera.
   */
  private drawHorizon(h: HudInfo, W: number, H: number): void {
    const g = this.ctx;
    const k = this.scale;
    const cx = W / 2, cy = H / 2;
    const halfW = Math.min(W * 0.23, H * 0.42);
    const halfH = Math.min(H * 0.19, halfW * 0.8);
    /** draws twice: a dark outline (so it reads on bright sky) then the colour */
    const outline = (draw: () => void, width: number, color: string, border = 3 * k) => {
      g.lineCap = 'round';
      g.lineJoin = 'round';
      g.strokeStyle = 'rgba(0,0,0,0.85)';
      g.lineWidth = width + border;
      draw();
      g.strokeStyle = color;
      g.lineWidth = width;
      draw();
    };

    if (h.sidebars) {
      const tick = 7 * k;
      outline(
        () => {
          g.beginPath();
          for (const side of [-1, 1]) {
            const x = cx + side * halfW;
            g.moveTo(x, cy - halfH);
            g.lineTo(x, cy + halfH);
            for (let i = -3; i <= 3; i++) {
              if (i === 0) continue;
              const y = cy + (i / 3) * halfH;
              g.moveTo(x, y);
              g.lineTo(x - side * tick * 0.6, y);
            }
            // centre arrow pointing inwards (the "<" ">" of the analog OSD)
            g.moveTo(x - side * tick * 1.6, cy);
            g.lineTo(x - side * tick * 0.4, cy - tick * 0.7);
            g.moveTo(x - side * tick * 1.6, cy);
            g.lineTo(x - side * tick * 0.4, cy + tick * 0.7);
          }
          g.stroke();
        },
        2 * k,
        'rgba(255,255,255,0.9)',
      );
    }

    if (h.horizon) {
      const { roll, pitch } = h.horizon;
      // nose up -> horizon moves down; the centre stops at the box edge like the analog element.
      // The line itself is not clipped: cut-off ends read as if something were in front of it.
      const dy = Math.max(-1, Math.min(1, pitch / AHI_MAX_PITCH)) * halfH;
      const len = halfW * 0.6;
      const c = Math.cos(roll), s = Math.sin(roll);
      const dash = len / 4.5;
      outline(
        () => {
          g.beginPath();
          // dashed like the row of "-" characters; rolling right turns the view clockwise, so the
          // world horizon (and this line) rises on the right
          for (let t = -len; t < len - 1e-6; t += dash) {
            const a = t + dash * 0.2, b = t + dash * 0.8;
            g.moveTo(cx + a * c, cy + dy - a * s);
            g.lineTo(cx + b * c, cy + dy - b * s);
          }
          g.stroke();
        },
        2.5 * k,
        '#fff',
        5 * k,
      );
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
    this.text(h.mode, pad, pad, 'left', 20, h.mode === 'ACRO' ? '#fff' : h.mode === 'TURTLE' ? '#fc6' : '#9ef');
    this.text(h.crashed ? 'CRASH' : h.armed ? 'ARMED' : 'DISARMED', pad, pad + line, 'left', 18, h.crashed ? '#f55' : h.armed ? '#6f6' : '#fc6');
    this.text(`${h.view}  ${h.inputSource}`, pad, pad + line * 2, 'left', 14, '#ccc');

    // top-center: lap timer
    if (h.raceStarted) {
      this.text(`LAP ${h.laps + 1}  ${fmtTime(h.lapTime)}`, W / 2, pad, 'center', 24);
      const sub = `LAST ${h.lastLap !== undefined ? fmtTime(h.lastLap) : '--:--.--'}   BEST ${fmtTime(h.bestLap)}`;
      this.text(sub, W / 2, pad + line, 'center', 16, '#ddd');
    } else {
      this.text(h.nextGate ? 'PRACTICE - START AT GATE 1' : 'PASS GATE 1 TO START', W / 2, pad, 'center', 20, '#ddd');
      if (isFinite(h.bestLap)) this.text(`BEST ${fmtTime(h.bestLap)}`, W / 2, pad + line, 'center', 16, '#ddd');
    }
    this.text(`GATE ${h.nextGate + 1}/${h.gateCount}`, W / 2, pad + line * 2, 'center', 16, '#6f6');
    if (h.gateDirection !== null) {
      const x = Math.cos(h.gateDirection), y = Math.sin(h.gateDirection);
      // Inset an ellipse to keep the cue clear of the telemetry in the corners.
      const radius = 1 / Math.hypot(x / (.44 * W), y / (.29 * H));
      const cx = W / 2 + x * radius, cy = H / 2 + y * radius;
      g.save();
      g.translate(cx, cy);
      g.rotate(h.gateDirection);
      g.scale(k, k);
      g.beginPath();
      g.moveTo(15, 0);
      g.lineTo(-11, 12);
      g.lineTo(-5, 0);
      g.lineTo(-11, -12);
      g.closePath();
      g.lineWidth = 4;
      g.strokeStyle = '#102431';
      g.fillStyle = '#66ff88';
      g.stroke();
      g.fill();
      g.restore();
      this.text(String(h.nextGate + 1), cx - 29 * k * x, cy - 29 * k * y, 'center', 19, '#80ff9c');
    }

    // top-right: battery
    if (h.batteryEnabled) {
      // Betaflight defaults: vbat_warning_cell_voltage 3.5 V, vbat_min_cell_voltage 3.3 V
      const cell = h.cellFiltered;
      const low = cell < BATT_WARNING_CELL;
      const vColor = low ? (blink ? '#f44' : '#fff') : cell < 3.7 ? '#fc6' : '#fff';
      this.text(`${h.voltage.toFixed(1)}V`, W - pad, pad, 'right', 22, vColor);
      // one decimal below 10 A: the ~0.5 A of FC / VTX / camera at rest would otherwise read "1A"
      const amps = h.current < 9.95 ? h.current.toFixed(1) : h.current.toFixed(0);
      this.text(`${amps}A ${h.mAh.toFixed(0)}mAh`, W - pad, pad + line, 'right', 16, '#ddd');
      // remaining charge from the mAh drawn: steadier than the voltage, which sags with the load
      let row = 2;
      if (h.remainingPct !== null) {
        const pct = Math.max(0, Math.round(h.remainingPct));
        // like Betaflight's "battery usage" element: a 10-segment gauge of the capacity left, plus the %
        const y = pad + line * row++;
        this.text(`${pct}%`, W - pad, y, 'right', 16, '#fff');
        const g = this.ctx;
        const seg = 7 * k, gap = 1.5 * k, segs = 10, bh = 9 * k;
        const x1 = W - pad - 40 * k; // right edge of the gauge, left of the "100%" field
        const x0 = x1 - segs * seg - (segs - 1) * gap;
        const filled = Math.ceil(Math.min(100, pct) / 10);
        g.lineWidth = 3 * this.scale;
        g.strokeStyle = 'rgba(0,0,0,0.85)';
        for (let i = 0; i < segs; i++) {
          const x = x0 + i * (seg + gap);
          g.strokeRect(x, y - bh / 2, seg, bh);
          g.fillStyle = i < filled ? '#fff' : 'rgba(255,255,255,0.25)';
          g.fillRect(x, y - bh / 2, seg, bh);
        }
      }
      // warnings: mAh alarm first (land with margin), then the voltage ones (protect the pack)
      if (cell < BATT_MIN_CELL) this.text('LAND NOW', W / 2, H / 2 + 34 * k, 'center', 30, blink ? '#f44' : '#fff');
      else if (low) this.text('LOW BATTERY', W - pad, pad + line * row++, 'right', 16, blink ? '#f44' : '#fff');
      if (h.capAlarm && cell >= BATT_MIN_CELL) this.text('LAND SOON', W - pad, pad + line * row++, 'right', 16, blink ? '#fc6' : '#fff');
    } else {
      this.text('BATT ∞', W - pad, pad, 'right', 18);
    }

    // bottom-left, DJI style: throttle, horizontal speed (H.S), vertical speed (V.S, always m/s)
    const rows = [`THR ${Math.round(h.throttle * 100)}%`];
    if (h.hSpeed !== null) rows.push(`H.S ${h.speedUnit === 'ms' ? `${h.hSpeed.toFixed(1)} m/s` : `${Math.round(h.hSpeed * 3.6)} km/h`}`);
    if (h.vSpeed !== null) {
      const v = Math.abs(h.vSpeed) < 0.05 ? 0 : h.vSpeed;
      rows.push(`V.S ${v > 0 ? '↑' : v < 0 ? '↓' : ' '}${Math.abs(v).toFixed(1)} m/s`);
    }
    rows.forEach((r, i) => this.text(r, pad, H - pad - line * (rows.length - 1 - i), 'left', 20));

    // bottom-right: altitude & time
    this.text(`ALT ${h.altitude.toFixed(1)}m`, W - pad, H - pad - line, 'right', 20);
    this.text(`FLY ${fmtTime(h.flightTime).slice(0, -3)}`, W - pad, H - pad, 'right', 20);
    this.text(`${Math.round(h.fps)} fps`, W - pad, H - pad - line * 2, 'right', 12, '#aaa');

    if (h.horizon || h.sidebars) this.drawHorizon(h, W, H);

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
    if (h.turtle) {
      this.text('TURTLE MODE', W / 2, H / 2 - 60 * k, 'center', 32, '#fc6');
      this.text(h.turtle, W / 2, H / 2 - 24 * k, 'center', 18);
    } else if (h.crashed) {
      this.text('CRASHED', W / 2, H / 2 - 60 * k, 'center', 40, '#f55');
      this.text(h.crashHint, W / 2, H / 2 - 20 * k, 'center', 18);
    } else if (h.needThrottleDown) {
      this.text('LOWER THROTTLE TO ARM', W / 2, H / 2 - 50 * k, 'center', 22, blink ? '#fc6' : '#fff');
    }
    // high enough that the labels stay clear of the hint bar at the bottom of the page
    if (h.sticks) this.drawSticks(h.sticks, W / 2, H - pad - 100 * k);
    // persistent notice (e.g. the demo): under the lap timer at the top, clear of the stick overlay
    if (h.banner) this.text(h.banner, W / 2, pad + line * 3.2, 'center', 15, blink ? '#9ef' : '#fff');
    // top centre under the race info (and under the demo notice when shown), clear of the stick overlay
    if (h.soundHint) this.text(tr('soundHint'), W / 2, pad + line * (h.banner ? 4.2 : 3.2), 'center', 14, '#ccc');
    if (h.paused) this.text(tr('pause'), W / 2, H / 2 + 60 * k, 'center', 32, '#9ef');
    if (h.flash && h.flashAge < 2.5) {
      const a = Math.max(0, 1 - h.flashAge / 2.5);
      g.globalAlpha = a;
      this.text(h.flash, W / 2, H * 0.3, 'center', 34, '#6f6');
      g.globalAlpha = 1;
    }
  }
}

export { fmtTime };
