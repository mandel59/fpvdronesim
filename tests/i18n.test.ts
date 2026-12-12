import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyLanguage, catalogs, languages, resolveLanguage, tr, type Locale } from '../src/i18n';
import { defaultSettings, loadSettings, saveSettings } from '../src/settings';

afterEach(() => vi.unstubAllGlobals());

describe('language preferences', () => {
  it('matches browser languages in priority order, including regional variants', () => {
    expect(resolveLanguage('auto', ['de-DE', 'fr-CA', 'ja'])).toBe('fr');
    expect(resolveLanguage('auto', ['zh-Hant-TW'])).toBe('zh');
    expect(resolveLanguage('auto', ['es-419'])).toBe('es');
    expect(resolveLanguage('auto', ['ko-KR'])).toBe('ko');
    expect(resolveLanguage('auto', ['de'])).toBe('en');
    expect(resolveLanguage('ja', ['en-US'])).toBe('ja');
  });

  it('preserves other settings when loading old or invalid language preferences', () => {
    for (const language of [undefined, 'unknown', '__proto__', null, 42]) {
      vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ language, audio: { volume: .23 } }) });
      expect(loadSettings()).toMatchObject({ language: 'auto', audio: { volume: .23 } });
    }
  });

  it('persists the choice independently of the browser language', () => {
    let raw = '';
    vi.stubGlobal('localStorage', { getItem: () => raw, setItem: (_: string, v: string) => { raw = v; } });
    const s = defaultSettings();
    s.language = 'fr';
    saveSettings(s);
    expect(loadSettings().language).toBe('fr');
  });

  it('changes document language and interpolates plain text without reinterpreting values', () => {
    vi.stubGlobal('document', { documentElement: { lang: '' } });
    vi.stubGlobal('navigator', { languages: ['zh-CN'] });
    try {
      applyLanguage('auto');
      expect(document.documentElement.lang).toBe('zh-Hans');
      expect(tr('language')).toBe('语言');
      applyLanguage('es');
      expect(document.documentElement.lang).toBe('es');
      expect(tr('language')).toBe('Idioma');
      expect(tr('lostPad', { name: '{name} $&' })).toContain('{name} $&');
    } finally {
      applyLanguage('ja');
    }
  });
});

describe('translation coverage', () => {
  const fields = (message: string) => [...new Set(message.match(/\{\w+\}/g))].sort();
  for (const locale of Object.keys(languages) as Locale[]) {
    it(`has every message and placeholder in ${locale}`, () => {
      const table = catalogs[locale];
      expect(Object.keys(table).sort()).toEqual(Object.keys(catalogs.ja).sort());
      for (const key of Object.keys(catalogs.ja) as (keyof typeof catalogs.ja)[]) {
        const msg = table[key];
        expect(msg.trim(), key).not.toBe('');
        expect(fields(msg), key).toEqual(fields(catalogs.ja[key]));
        if (locale !== 'ja') expect(msg, key).not.toMatch(/[ぁ-んァ-ヺ]/);
      }
    });
  }
});
