import { COURSES, lapLength, type Course } from './courses';
import { fmtTime } from './hud';
import { pauseBindings, type InputManager, type PauseCommand, type PauseControls } from './input';
import { STD_BUTTON_NAMES } from './settings';

/** Only the highlighted route is drawn. Building a world is deferred until confirmation. */
function drawRoute(svg: SVGSVGElement, course: Course): void {
  const xs = course.gates.map(g => g.x), zs = course.gates.map(g => g.z);
  const x = Math.min(...xs), z = Math.min(...zs);
  const w = Math.max(...xs) - x, h = Math.max(...zs) - z;
  const r = Math.max(w / 90, h / 42);
  svg.setAttribute('viewBox', [x - 4 * r, z - 4 * r, w + 8 * r, h + 8 * r].join(' '));
  const points = course.gates.map(g => `${g.x},${g.z}`).join(' ');
  svg.innerHTML = `<polygon points="${points}" stroke="currentColor" stroke-width="${r * .75}" fill="none" />` +
    course.gates.map((g, i) =>
      `<circle cx="${g.x}" cy="${g.z}" r="${i ? r : 1.8 * r}" fill="${i ? '#ecfaff' : '#ffca63'}" />`
    ).join('');
}

export class PauseMenu implements PauseControls {
  private bar = document.querySelector<HTMLElement>('#pause-bar')!;
  private actions = this.bar.querySelectorAll('button');
  private dialog = document.querySelector<HTMLDialogElement>('#course-picker')!;
  private preview = this.dialog.querySelector<HTMLElement>('.course-preview')!;
  private courses = COURSES.map(c => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = c.name;
    const badge = document.createElement('small');
    badge.textContent = '現在';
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
    this.dialog.querySelector('#pause-choices')!.append(...this.courses);
    for (const list of [this.actions, this.courses]) {
      list.forEach((button, i) => {
        button.onpointermove = e => {
          if (e.pointerType === 'mouse' && i !== this.index) this.highlight(i);
        };
        button.onclick = () => {
          this.index = i;
          this.command('select');
        };
      });
    }
    this.dialog.querySelector('#pause-back')!.addEventListener('click', () => this.command('back'));
    this.dialog.addEventListener('cancel', e => {
      e.preventDefault();
      this.command('back');
    });
  }

  get open(): boolean { return !this.bar.hidden; }

  show(course: Course): void {
    this.current = course;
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
    const name = (i: number) => (pad?.mapping === 'standard' && STD_BUTTON_NAMES[i]) || `ボタン${i}`;
    const direction = pad ? (pad.mapping === 'standard' ? '十字キー' : 'ピッチ') : '';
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
    const best = this.bestLap(c.id);
    this.preview.querySelector('h3')!.textContent = c.name;
    this.preview.querySelector('.course-stats')!.textContent =
      `${c.gates.length} ゲート　約 ${Math.round(lapLength(c))} m　BEST ${isFinite(best) ? fmtTime(best) : '未記録'}`;
    this.preview.querySelector('p')!.textContent = c.description;
    drawRoute(this.preview.querySelector('svg')!, c);
  }
}
