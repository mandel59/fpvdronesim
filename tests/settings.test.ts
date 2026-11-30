import { describe, expect, it } from 'vitest';
import { defaultSettings, replaceInPlace } from '../src/settings';

describe('reset all settings', () => {
  it('keeps nested object identity so controls bound to them keep working', () => {
    const s = defaultSettings();
    const rates = s.rates, roll = s.rates.roll, fc = s.fc;
    s.rates.roll.max = 999;
    s.fc.thrMid = 0.3;
    s.input.profiles['pad'] = {} as never;
    replaceInPlace(s as unknown as Record<string, unknown>, defaultSettings() as unknown as Record<string, unknown>);
    expect(s.rates).toBe(rates);
    expect(s.rates.roll).toBe(roll);
    expect(s.fc).toBe(fc);
    expect(s.rates.roll.max).toBe(670);
    expect(s.fc.thrMid).toBe(0.5);
    expect(s.input.profiles).toEqual({});
    // later edits through the old references are visible
    rates.roll.max = 800;
    expect(s.rates.roll.max).toBe(800);
  });
});
import { assignButton, BUTTON_ACTIONS, INPUT_PRESETS, profileFromSaved } from '../src/settings';

const STD_ID = 'Xbox Controller (STANDARD GAMEPAD Vendor: 045e Product: 028e)';

function noDuplicates(buttons: Record<string, number>): boolean {
  const used = Object.values(buttons).filter((b) => b >= 0);
  return new Set(used).size === used.length;
}

describe('button bindings', () => {
  it('default gamepad layout has one action per button, with separate next and reset', () => {
    const b = INPUT_PRESETS.gamepad.profile().buttons;
    expect(noDuplicates(b)).toBe(true);
    for (const a of BUTTON_ACTIONS.filter((a) => a !== 'mute')) expect(b[a]).toBeGreaterThanOrEqual(0);
    expect(b.next).not.toBe(b.reset);
  });

  it('assignButton removes the button from other actions', () => {
    const b = INPUT_PRESETS.gamepad.profile().buttons;
    const removed = assignButton(b, 'reset', b.next);
    expect(removed).toEqual(['next']);
    expect(b.next).toBe(-1);
    expect(noDuplicates(b)).toBe(true);
  });

  it('migrates untouched legacy defaults (A = reset) to the new layout', () => {
    const saved = { buttons: { reset: 0, mode: 1, view: 3, menu: 9, pause: 8, mute: -1, tutorial: 2 } };
    const p = profileFromSaved(STD_ID, saved);
    expect(p.buttons).toEqual(INPUT_PRESETS.gamepad.profile().buttons);
  });

  it('keeps customized legacy bindings and does not create a conflicting next button', () => {
    const saved = { buttons: { reset: 0, mode: 4, view: 3, menu: 9, pause: -1, mute: -1, tutorial: 2 } };
    const p = profileFromSaved(STD_ID, saved);
    expect(p.buttons.reset).toBe(0);
    expect(p.buttons.mode).toBe(4);
    expect(p.buttons.next).toBe(-1);
    expect(noDuplicates(p.buttons)).toBe(true);
  });

  it('keeps current-format profiles as saved', () => {
    const buttons = { ...INPUT_PRESETS.gamepad.profile().buttons, view: 4 };
    expect(profileFromSaved(STD_ID, { buttons }).buttons).toEqual(buttons);
  });
});
