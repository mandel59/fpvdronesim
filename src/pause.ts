import { tr } from './i18n';
import { COURSES, type Course } from './courses';
import { CoursePreview } from './coursePreview';
import { icon } from './uiElements';
import { pauseBindings, type InputManager, type PauseCommand, type PauseControls } from './input';
import { STD_BUTTON_NAMES } from './settings';

export interface PauseDisplay {
  picking: boolean;
  labels: string[];
  selected: number;
  hints: string;
}

export class PauseMenu implements PauseControls {
  private bar = document.querySelector<HTMLElement>('#pause-bar')!;
  private actions = [...this.bar.querySelectorAll('button')];
  private extra: (() => void)[] = [];
  private dialog = document.querySelector<HTMLDialogElement>('#course-picker')!;
  private preview = new CoursePreview();
  private courses = COURSES.map(c => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = tr(c.nameKey);
    const badge = document.createElement('small');
    badge.textContent = tr('current');
    button.append(badge);
    return button;
  });
  private current!: Course;
  private index = 0;

  constructor(
    private input: InputManager,
    private bestLap: (id: string) => number,
    private changeCourse: (id: string) => void,
  ) {
    this.preview.element.setAttribute('aria-live', 'polite');
    this.dialog.querySelector('.pause-body')!.append(this.preview.element);
    this.dialog.querySelector('#pause-choices')!.append(...this.courses);
    this.actions.forEach((b, i) => this.bind(b, i));
    this.courses.forEach((b, i) => this.bind(b, i));
    this.dialog.querySelector('#pause-back')!.addEventListener('click', () => this.command('back'));
    this.dialog.addEventListener('cancel', e => {
      e.preventDefault();
      this.command('back');
    });
  }

  get open(): boolean { return !this.bar.hidden; }

  private bind(button: HTMLButtonElement, i: number): void {
    button.onpointermove = e => {
      if (e.pointerType === 'mouse' && i !== this.index) this.highlight(i);
    };
    button.onclick = () => {
      this.index = i;
      this.command('select');
    };
  }

  /** Session-only commands share the existing keyboard and pad navigation. */
  setExtraActions(items: [string, () => void][]): void {
    for (const b of this.actions.splice(this.actions.length - this.extra.length)) b.remove();
    this.extra = items.map(([label, run]) => {
      const button = document.createElement('button');
      button.textContent = label;
      this.bind(button, this.actions.length);
      this.actions.push(button);
      this.bar.querySelector('#pause-actions')!.append(button);
      return run;
    });
  }

  /** Mirror the same selection in the headset, where DOM dialogs are invisible. */
  display(): PauseDisplay {
    const picking = this.dialog.open;
    const move = picking ? this.dialog.querySelector('#pause-move') : this.bar.querySelector('#pause-direction');
    const select = this.bar.querySelector('.pause-select')!;
    const back = this.dialog.querySelector('#pause-back kbd')!;
    return {
      picking, selected: this.index,
      labels: picking ? COURSES.map(c => tr(c.nameKey) + (c === this.current ? '  • ' + tr('current') : '')) : this.actions.map(b => b.textContent!),
      hints: `${move!.textContent} ${tr('move')}   ${select.textContent} ${tr('select')}` + (picking ? `   ${back.textContent} ${tr('back')}` : ''),
    };
  }

  show(course: Course): void {
    this.current = course;
    this.bar.ariaLabel = tr('pause');
    this.bar.querySelector('strong')!.textContent = tr('pause');
    this.actions[0].textContent = tr('resume');
    this.actions[1].textContent = tr('chooseCourse');
    this.dialog.querySelector('#pause-title')!.replaceChildren(icon('course'), tr('chooseCourse'));
    this.courses.forEach((button, i) => {
      const badge = button.querySelector('small')!;
      badge.textContent = tr('current');
      button.replaceChildren(tr(COURSES[i].nameKey), badge);
    });
    document.querySelectorAll('.move-label').forEach(el => el.textContent = tr('move'));
    document.querySelectorAll('.select-label').forEach(el => el.textContent = tr('select'));
    this.dialog.querySelector('.back-label')!.textContent = tr('back');
    this.updateHints();
    this.bar.hidden = false;
    this.highlight(0);
  }

  close(): void {
    this.dialog.close();
    this.bar.hidden = true;
  }

  private get buttons() { return this.dialog.open ? this.courses : this.actions; }

  command(action: PauseCommand): void {
    if (!this.open) return;
    switch (action) {
      case 'up': case 'down': {
        const n = this.buttons.length;
        this.highlight((this.index + (action === 'up' ? -1 : 1) + n) % n);
        break;
      }
      case 'back':
        if (this.dialog.open) {
          this.dialog.close();
          this.highlight(1);
        } else this.close();
        break;
      case 'resume':
        this.close();
        break;
      case 'select':
        if (this.dialog.open) {
          const course = COURSES[this.index];
          this.close();
          if (course.id !== this.current.id) this.changeCourse(course.id);
        } else if (this.index === 0) this.close();
        else if (this.index > 1) this.extra[this.index - 2]();
        else {
          const current = COURSES.indexOf(this.current);
          this.courses.forEach((b, i) => b.querySelector('small')!.hidden = i !== current);
          this.dialog.showModal();
          this.highlight(current);
        }
    }
  }

  private updateHints(): void {
    const pad = this.input.source === 'gamepad' ? this.input.getGamepad() : null;
    const bindings = pad && pauseBindings(this.input.profileFor(pad));
    const name = (i: number) => (pad?.mapping === 'standard' && STD_BUTTON_NAMES[i]) || tr('button', { index: i });
    const direction = pad ? (pad.mapping === 'standard' ? tr('dpad') : tr('pitch')) : '';
    this.bar.querySelector('#pause-direction')!.textContent = direction || '← →';
    this.dialog.querySelector('#pause-move')!.textContent = direction || '↑ ↓';
    document.querySelectorAll('.pause-select').forEach(el => {
      el.textContent = bindings && bindings.select >= 0 ? name(bindings.select) : 'Enter';
    });
    this.dialog.querySelector('#pause-back kbd')!.textContent = bindings && bindings.back >= 0 ? name(bindings.back) : 'Esc';
  }

  private highlight(index: number): void {
    this.index = index;
    const buttons = this.buttons;
    buttons.forEach((b, i) => b.classList.toggle('selected', i === index));
    buttons[index].focus();
    if (!this.dialog.open) return;
    const c = COURSES[index];
    this.preview.update(c, this.bestLap(c.id));
  }
}
