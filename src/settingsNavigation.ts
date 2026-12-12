import { tr } from './i18n';
import { keycap } from './uiElements';

type Direction = 'up' | 'down' | 'left' | 'right';
type Command = Direction | 'previousTab' | 'nextTab' | 'select' | 'back' | 'close';
const directions: Direction[] = ['up', 'down', 'left', 'right'];

/** Use physical controls in settings so editing a flight binding cannot
 * remove the pilot's means of navigating back to it. Never read the axes. */
export class SettingsPad {
  private device = '';
  private previous: boolean[] = [];
  private repeat = -1;
  private next = 0;

  reset(): void { this.device = ''; }
  stopRepeat(): void { this.repeat = -1; }

  poll(pad: Gamepad | null, menu: number, detecting: boolean, now: number): Command | null {
    const device = pad ? `${pad.index}/${pad.id}` : '';
    const changed = this.device !== device;
    this.device = device;
    const prev = this.previous;
    const pressed = this.previous = pad ? pad.buttons.map(b => b.pressed) : [];
    if (changed || !pad || detecting) {
      this.repeat = -1;
      return null;
    }
    const hit = (i: number) => pressed[i] && !prev[i];
    if (pad.mapping !== 'standard') return hit(menu) ? 'close' : null;
    if ([0, 1, 4, 5, 8, menu].some(hit)) this.repeat = -1;
    if (hit(8)) return 'close';
    if (hit(1)) return 'back';
    if (hit(4)) return 'previousTab';
    if (hit(5)) return 'nextTab';
    if (hit(0)) return 'select';
    for (let i = 12; i <= 15; i++) {
      if (!hit(i)) continue;
      this.repeat = i;
      this.next = now + 390;
      return directions[i-12];
    }
    if (hit(menu)) return 'close';
    if (!pressed[this.repeat]) this.repeat = -1;
    if (this.repeat >= 0 && now >= this.next) {
      this.next = now + 85;
      return directions[this.repeat-12];
    }
    return null;
  }
}

const focusable = 'button:enabled, input:enabled, select:enabled, a[href], [tabindex="0"]';

/** Keep one focus for the keyboard and D-pad. Moving a native control fires
 * the same input/change handlers as using it with a mouse. */
export class SettingsNavigation {
  private pad = new SettingsPad();
  private help = document.createElement('div');
  private prompt = document.createElement('span');
  private closeKey: HTMLElement;
  private usingPad?: boolean;
  private confirm = document.createElement('dialog');

  constructor(private root: HTMLElement, private close: () => void) {
    this.help.className = 'settings-keys';
    const closeButton = root.querySelector('.footer .primary')!;
    this.closeKey = closeButton.querySelector('kbd')!;
    this.prompt.className = 'settings-prompt';
    this.prompt.setAttribute('role', 'status');
    closeButton.before(this.help, this.prompt);
    this.confirm.className = 'panel reset-confirm';
    this.confirm.setAttribute('aria-labelledby', 'confirm-title');
    this.confirm.innerHTML = `
      <h2 id="confirm-title" class="panel-title">${tr('confirmReset')}</h2>
      <div class="footer"><button>${tr('cancel')}</button><button>${tr('acceptReset')}</button></div>`;
    this.confirm.querySelector('button')!.onclick = () => this.confirm.close();
    root.append(this.confirm);
    root.onpointerdown = () => root.classList.remove('navigating');
  }

  get open(): boolean { return !this.root.classList.contains('hidden'); }

  private get tab(): HTMLButtonElement {
    return this.root.querySelector('.tabs [aria-pressed="true"]')!;
  }

  start(): void {
    this.pad.reset();
    this.usingPad = undefined;
    this.focus(this.tab);
  }

  stop(): void {
    this.confirm.close();
    if (this.root.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  }

  confirmReset(reset: () => void): void {
    const [cancel, accept] = this.confirm.querySelectorAll('button');
    accept.onclick = () => {
      this.confirm.close();
      reset();
      this.focus(this.tab);
    };
    this.confirm.showModal();
    this.focus(cancel);
  }

  private focus(item: HTMLElement): void {
    this.root.classList.add('navigating');
    item.focus({ preventScroll: true });
    item.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  private hints(gamepad: boolean): void {
    if (gamepad === this.usingPad) return;
    this.usingPad = gamepad;
    this.closeKey.textContent = gamepad ? 'Back' : 'Esc';
    const items = gamepad
      ? [['LB RB', tr('tabs')], ['↑ ↓', tr('move')], ['← →', tr('change')], ['A', tr('select')], ['B', tr('back')]]
      : [['↑ ↓', tr('tabs')], ['Tab', tr('move')], ['← →', tr('change')], ['Enter', tr('select')]];
    this.help.replaceChildren(...items.map(([key, label]) => {
      const item = document.createElement('span');
      item.append(keycap(key), label);
      return item;
    }));
  }

  update(pad: Gamepad | null, menu: number, detecting: boolean, prompt: string): void {
    if (this.prompt.textContent !== prompt) this.prompt.textContent = prompt;
    const action = this.pad.poll(pad, menu, detecting, performance.now());
    if (this.usingPad === undefined || action || !pad) this.hints(pad?.mapping === 'standard');
    // Holding Right to enter a page must not then change the first setting.
    if (action && (this.confirm.open ||
        ((action === 'left' || action === 'right') && !document.activeElement?.matches('input[type="range"]')))) {
      this.pad.stopRepeat();
    }
    if (action) this.command(action);
  }

  keydown(e: KeyboardEvent): void {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    this.hints(false);
    const active = document.activeElement;
    const onTab = active?.closest('.tabs');
    const key = e.code;
    if (e.repeat && (key === 'Enter' || key === 'Space')) {
      e.preventDefault();
      return;
    }
    if (key === 'Escape') {
      if (!e.repeat) this.command('close');
    } else if ((key === 'PageUp' || key === 'PageDown') && !this.confirm.open && !active?.matches('input,select')) {
      const body = this.root.querySelector('.tabbody')!;
      body.scrollTop += (key === 'PageUp' ? -1 : 1) * body.clientHeight * .8;
    } else if (key === 'Tab') {
      this.move(e.shiftKey ? -1 : 1);
    } else if (onTab && (key === 'Enter' || key === 'Space' || key === 'ArrowRight')) {
      if (!e.repeat) this.command('select');
    } else if (key === 'ArrowUp' || key === 'ArrowDown') {
      // Preserve native list choices and range adjustments.
      if (active?.matches('select,input[type="range"]')) return;
      this.command(key === 'ArrowUp' ? 'up' : 'down');
    } else if (key === 'ArrowLeft' || key === 'ArrowRight') {
      if (active?.matches('input[type="range"]')) return;
      this.command(key === 'ArrowLeft' ? 'left' : 'right');
    } else if (key === 'Enter' && active?.matches('input[type="checkbox"]')) {
      if (!e.repeat) this.command('select');
    } else return; // native activation, including Space on a focused button
    e.preventDefault();
  }

  move(step: number, readPage = false): void {
    const scope = this.confirm.open ? this.confirm : this.root;
    const items = [...scope.querySelectorAll<HTMLElement>(focusable)]
      .filter(el => el.tabIndex >= 0 && el.getClientRects().length);
    const i = items.indexOf(document.activeElement as HTMLElement);
    const next = i < 0 ? items[0] : items[(i + step + items.length) % items.length];
    // Help, licences and live stick readings extend beyond the last control.
    const body = items[i]?.closest('.tabbody');
    if (readPage && body && !body.contains(next)) {
      const before = body.scrollTop;
      body.scrollTop += step * body.clientHeight * .8;
      if (body.scrollTop !== before) return;
    }
    this.focus(next);
  }

  private changeTab(step: number): void {
    const tabs = [...this.root.querySelectorAll<HTMLButtonElement>('.tabs button')];
    const next = tabs[(tabs.indexOf(this.tab) + step + tabs.length) % tabs.length];
    next.click();
    this.focus(next);
  }

  private command(action: Command): void {
    this.root.classList.add('navigating');
    const active = document.activeElement as HTMLElement;
    const onTab = !!active.closest('.tabs');
    if (action === 'back' || action === 'close') {
      if (this.confirm.open) this.confirm.close();
      else if (action === 'back' && !onTab) this.focus(this.tab);
      else this.close();
      return;
    }
    const step = action === 'up' || action === 'left' || action === 'previousTab' ? -1 : 1;
    if (this.confirm.open) {
      if (action === 'select') active.click();
      else if (action !== 'previousTab' && action !== 'nextTab') this.move(step);
      return;
    }
    if (action === 'previousTab' || action === 'nextTab' || (onTab && (action === 'up' || action === 'down'))) {
      this.changeTab(step);
    } else if (onTab) {
      if (action !== 'left') this.move(1);
    } else if (action === 'up' || action === 'down') {
      this.move(step, true);
    } else if (active instanceof HTMLSelectElement) {
      const next = action === 'select' ? (active.selectedIndex + 1) % active.length : active.selectedIndex + step;
      if (next >= 0 && next < active.length && !active.options[next].disabled && next !== active.selectedIndex) {
        active.selectedIndex = next;
        active.dispatchEvent(new Event('change', { bubbles: true }));
      }
    } else if (active instanceof HTMLInputElement && active.type === 'range') {
      if (action === 'select') return;
      const old = active.value;
      if (step > 0) active.stepUp();
      else active.stepDown();
      if (old !== active.value) active.dispatchEvent(new Event('input', { bubbles: true }));
    } else if (active instanceof HTMLInputElement && active.type === 'checkbox') {
      if (action === 'select' || active.checked !== (step > 0)) active.click();
    } else if (action === 'select') active.click();
    else if (action === 'left') this.focus(this.tab);
    else this.move(1);
  }
}
