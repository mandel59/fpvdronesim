import ja from './locales/ja';
import en from './locales/en';
import fr from './locales/fr';
import es from './locales/es';
import zh from './locales/zh';
import ko from './locales/ko';

export const languages = {
  ja: '日本語', en: 'English', fr: 'Français', es: 'Español', zh: '简体中文', ko: '한국어',
} as const;
export type Locale = keyof typeof languages;
export type Language = Locale | 'auto';
type Key = keyof typeof ja;
export type LabelKey = { [K in Key]: Fields<(typeof ja)[K]> extends never ? K : never }[Key];
type Catalog = Record<Key, string>;
export const catalogs = { ja, en, fr, es, zh, ko } satisfies Record<Locale, Catalog>;

export function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && (value === 'auto' || Object.hasOwn(languages, value));
}

export function resolveLanguage(choice: Language, preferred: readonly string[]): Locale {
  if (choice !== 'auto') return choice;
  for (const tag of preferred) {
    const code = tag.toLowerCase().split('-')[0];
    if (isLanguage(code) && code !== 'auto') return code;
  }
  return 'en';
}

let messages: Catalog = ja;

export function applyLanguage(choice: Language): void {
  const locale = resolveLanguage(choice, navigator.languages ?? [navigator.language]);
  messages = catalogs[locale];
  document.documentElement.lang = locale === 'zh' ? 'zh-Hans' : locale;
}

type Fields<S extends string> = S extends `${string}{${infer Name}}${infer Rest}` ? Name | Fields<Rest> : never;
type FormatArgs<K extends Key> = [Fields<(typeof ja)[K]>] extends [never]
  ? [] : [values: Record<Fields<(typeof ja)[K]>, string | number>];

/** Substitute named fields once. Device names and other values are always plain text. */
export function tr<K extends Key>(key: K, ...args: FormatArgs<K>): string {
  const values: Record<string, string | number> | undefined = args[0];
  return values ? messages[key].replace(/\{(\w+)\}/g, (_, name) => String(values[name])) : messages[key];
}
