import { lapLength, type Course } from './courses';
import { fmtTime } from './hud';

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
      `<circle cx="${g.x}" cy="${g.z}" r="${i ? r : 1.8 * r}" class="${i ? 'gate' : 'start'}" />`
    ).join('');
}

/** The picker and the settings page show the same map and saved lap record. */
export class CoursePreview {
  readonly element = document.createElement('section');
  private last?: Course;

  constructor() {
    this.element.className = 'course-preview';
    this.element.innerHTML = `
      <svg aria-hidden="true"></svg>
      <div class="course-details">
        <h3></h3>
        <dl>
          <div><dt>ゲート数</dt><dd></dd></div>
          <div><dt>1 周の距離</dt><dd></dd></div>
          <div><dt>ベストラップ</dt><dd></dd></div>
        </dl>
        <p></p>
      </div>`;
  }

  update(course: Course, best: number): void {
    const values = this.element.querySelectorAll('dd');
    if (this.last !== course) {
      this.last = course;
      drawRoute(this.element.querySelector('svg')!, course);
      this.element.querySelector('h3')!.textContent = course.name;
      this.element.querySelector('p')!.textContent = course.description;
      values[0].textContent = String(course.gates.length);
      values[1].textContent = `約 ${Math.round(lapLength(course))} m`;
      values[1].title = '各ゲートを直線で結んだ距離';
    }
    values[2].textContent = isFinite(best) ? fmtTime(best) : '未記録';
  }
}
