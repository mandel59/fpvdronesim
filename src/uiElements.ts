import { isLanguage, languages, tr, type Language } from './i18n';

export function languageSelect(value: Language, change: (next: Language) => void): HTMLSelectElement {
  const select = document.createElement('select');
  select.ariaLabel = tr('language');
  select.className = 'language-select';
  select.append(new Option(tr('autoLanguage'), 'auto'));
  for (const [code, name] of Object.entries(languages)) {
    const option = new Option(name, code);
    option.lang = code === 'zh' ? 'zh-Hans' : code;
    select.append(option);
  }
  select.value = value;
  select.addEventListener('change', () => {
    if (isLanguage(select.value)) change(select.value);
  });
  return select;
}

export function keycap(key: string): HTMLElement {
  const cap = document.createElement('kbd');
  cap.textContent = key;
  return cap;
}

/** Small outline icons for the simulator's navigation and panel headings. */
const paths = {
  language: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M3 12h18M5 7h14M5 17h14M12 3c-5 5-5 13 0 18 5-5 5-13 0-18Z',
  settings: 'M3 6h3m5 0h10M3 12h10m5 0h3M3 18h5m5 0h8M6 4h5v4H6zM13 10h5v4h-5zM8 16h5v4H8z',
  controls: 'M8 6h8q4 0 5 6l1 5q-1 4-4 1l-3-3H9l-3 3q-3 3-4-1l1-5q1-6 5-6ZM6 11h4m-2-2v4m7-1h.5m2-2h.5',
  throttle: 'M4 18a9 9 0 1 1 16 0H4Zm8-4 5-6M6 13h1m5-6v1m5 5h1',
  rates: 'M4 3v17h17M7 16C16 15 14 6 20 5',
  quad: 'M7 7l10 10M7 17 17 7M9 6a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0m13 0a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0M9 18a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0m13 0a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
  course: 'M5 21V4q4-2 7 0t8 0v10q-4 2-8 0t-7 0',
  sim: 'M3 9h10a3 3 0 1 0-3-3M3 13h15a3 3 0 1 0-3-3M5 17h6a2.5 2.5 0 1 1-2.5 2.5',
  video: 'M3 6h12v12H3zM15 10l6-3v10l-6-3',
  osd: 'M3 9V5h5m8 0h5v4M3 15v4h5m8 0h5v-4M6 12h4l2 2 2-2h4',
  help: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M9 9a3 3 0 1 1 5 2.2q-2 1.2-2 2.8m0 3v.1',
  info: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5m0-9v.4',
};

export type IconName = keyof typeof paths;

export function icon(name: IconName) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('icon');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}
