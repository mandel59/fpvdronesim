import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnalogNoise } from '../src/analogNoise';
import { defaultSettings, loadSettings, saveSettings } from '../src/settings';
import { storage } from '../src/storage';

afterEach(() => vi.restoreAllMocks());

describe('analog video noise', () => {
  it('starts off, including for previous and invalid video settings', () => {
    expect(defaultSettings().video.analogNoise).toBe(0);
    for (const analogNoise of [undefined, -1, 2, 'invalid']) {
      vi.spyOn(storage, 'getItem').mockReturnValue(JSON.stringify({ video: { analogNoise, horizonLock: true } }));
      expect(loadSettings().video).toMatchObject({ analogNoise: 0, horizonLock: true });
    }
  });

  it('saves and loads the chosen intensity', () => {
    const set = vi.spyOn(storage, 'setItem').mockImplementation(() => {});
    const settings = defaultSettings();
    settings.video.analogNoise = .35;
    saveSettings(settings);
    vi.spyOn(storage, 'getItem').mockReturnValue(set.mock.calls[0][1]);
    expect(loadSettings().video.analogNoise).toBe(.35);
  });

  it('skips the draw when off and holds the same pattern while the simulation is paused', () => {
    const noise = new AnalogNoise();
    expect(noise.visible).toBe(false);
    noise.update(.45, 2.5, 16 / 9, false);
    expect(noise.visible).toBe(true);
    const u = noise.material.uniforms;
    expect(u.amount.value).toBe(.45);
    const field = u.field.value, roll = u.roll.value;
    noise.update(.45, 2.5, 16 / 9, true);
    expect(u.stereo.value).toBe(true);
    expect(u.field.value).toBe(field);
    expect(u.roll.value).toBe(roll);
    noise.update(.45, 2.6, 16 / 9, true);
    expect(u.field.value).not.toBe(field);
    expect(u.roll.value).not.toBe(roll);
    noise.update(0, 3, 1, false);
    expect(noise.visible).toBe(false);
  });
});
