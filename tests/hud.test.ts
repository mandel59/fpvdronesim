import { afterEach, expect, it, vi } from 'vitest';
import { Hud, type HudInfo } from '../src/hud';
import { applyLanguage, tr } from '../src/i18n';

afterEach(() => {
  applyLanguage('ja');
  vi.unstubAllGlobals();
});

it('keeps flight instruments in English while simulator help follows the UI language', () => {
  vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720 });
  vi.stubGlobal('document', { documentElement: {} });
  vi.stubGlobal('navigator', { languages: ['ja'] });
  const drawn: string[] = [];
  const ctx = {
    clearRect() { drawn.length = 0; },
    strokeText() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
    fillText(text: string) { drawn.push(text); },
  };
  const hud = new Hud({ getContext: () => ctx } as unknown as HTMLCanvasElement);
  const info: HudInfo = {
    view: 'FPV', mode: 'ANGLE', armed: true, crashed: false, needThrottleDown: false, paused: false,
    throttle: .25, altitude: 4, hSpeed: null, vSpeed: null, speedUnit: 'kmh', flightTime: 10,
    batteryEnabled: true, voltage: 13.6, cells: 4, cellFiltered: 3.4, capAlarm: true,
    remainingPct: null, mAh: 900, current: 4, lapTime: 5, bestLap: 12, laps: 1,
    nextGate: 2, gateCount: 6, gateDirection: null, raceStarted: true, flash: '', flashAge: 0,
    inputSource: 'KEY', fps: 60, soundHint: true, sticks: null, banner: '', horizon: null,
    sidebars: false, crashHint: '', turtle: '',
  };

  applyLanguage('ja');
  hud.draw(info);
  expect(drawn).toEqual(expect.arrayContaining([
    'ARMED', 'THR 25%', 'LAP 2  0:05.00', 'GATE 3/6', 'LOW BATTERY', 'LAND SOON', tr('soundHint'),
  ]));

  hud.resize(4 / 3);
  applyLanguage('fr');
  hud.draw({ ...info, cellFiltered: 3.2, armed: false, needThrottleDown: true });
  expect(drawn).toEqual(expect.arrayContaining([
    'DISARMED', 'LOWER THROTTLE TO ARM', 'LAND NOW', 'GATE 3/6', tr('soundHint'),
  ]));
});
