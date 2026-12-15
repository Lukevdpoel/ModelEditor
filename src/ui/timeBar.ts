import type { App } from '../app';
import { h } from './dom';
import { T } from './text';

// The time bar along the bottom: the name and description of the period shown, a track with one stop per
// period and a handle that snaps to them, and a button per stop with its year. The handle shows the
// period the time is on or gliding to, so it stays where it was dropped.

export class TimeBar {
  readonly el = h('div', { class: 'timebar' });
  private readonly title = h('div', { class: 'tb-title' });
  private readonly description = h('div', { class: 'tb-description' });
  private readonly advanced = h('label', { class: 'check tb-advanced' });
  private readonly advancedBox = h('input', { type: 'checkbox' }) as HTMLInputElement;
  private readonly track = h('div', { class: 'tb-track' });
  private readonly fill = h('div', { class: 'tb-fill' });
  private readonly handle = h('div', { class: 'tb-handle' });
  private readonly years = h('div', { class: 'tb-years' });
  private stops: HTMLElement[] = [];
  private yearButtons: HTMLButtonElement[] = [];
  private shownCount = -1;
  private dragging = false;

  constructor(private readonly app: App, root: HTMLElement, private readonly layoutChanged: () => void) {
    this.advanced.append(this.advancedBox, h('span', {}, T.advancedTimeline));
    this.advancedBox.addEventListener('change', () => app.timeline.setAdvanced(this.advancedBox.checked));

    this.track.append(this.fill, this.handle);
    this.el.append(
      h('div', { class: 'tb-head' }, h('div', { class: 'tb-text' }, this.title, this.description), this.advanced),
      h('div', { class: 'tb-hit' }, this.track),
      this.years,
    );
    root.append(this.el);
    this.listen();

    app.onChange((kind) => {
      if (kind !== 'state' || app.timeline.shownCount !== this.shownCount) this.rebuild();
      this.update();
    });
    // A longer or shorter description changes the bar's height, and with it the room the view has.
    let lastHeight = -1;
    new ResizeObserver(() => {
      this.rebuild();
      if (this.height !== lastHeight) {
        lastHeight = this.height;
        this.layoutChanged();
      }
    }).observe(this.el);
  }

  get height(): number {
    return this.el.style.display === 'none' ? 0 : this.el.offsetHeight;
  }

  private rebuild() {
    const timeline = this.app.timeline;
    const visible = timeline.hasTimeline;
    const wasVisible = this.el.style.display !== 'none';
    this.el.style.display = visible ? '' : 'none';
    if (visible !== wasVisible) this.layoutChanged();
    if (!visible) return;

    const count = timeline.shownCount;
    this.shownCount = count;
    for (const s of this.stops) s.remove();
    this.stops = [];
    this.years.replaceChildren();
    this.yearButtons = [];

    // Long year texts only when they fit; crowded bars show the plain year, and every other one when
    // even that would overlap.
    const width = this.track.clientWidth || this.el.clientWidth || 800;
    const room = width / Math.max(1, count - 1);
    const scale = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--px')) || 1;
    const fullText = room > 150 * scale;
    const every = room < 70 * scale ? 2 : 1;

    for (let slot = 0; slot < count; slot++) {
      const index = timeline.shownPeriod(slot);
      const at = count > 1 ? (slot / (count - 1)) * 100 : 50;
      const stop = h('div', { class: 'tb-stop', style: { left: `${at}%` } });
      this.track.insertBefore(stop, this.handle);
      this.stops.push(stop);

      const label = fullText ? timeline.yearLabel(index) : String(timeline.periods[index]?.year || timeline.yearLabel(index));
      const button = h(
        'button',
        { class: 'tb-year', style: { left: `${at}%` }, title: timeline.displayName(index), onclick: () => timeline.goTo(index) },
        label,
      ) as HTMLButtonElement;
      if (slot % every !== 0 && slot !== count - 1) button.classList.add('faint');
      if (count > 1 && slot === 0) button.classList.add('first');
      if (count > 1 && slot === count - 1) button.classList.add('last');
      this.years.append(button);
      this.yearButtons.push(button);
    }
    this.update();
  }

  private update() {
    const timeline = this.app.timeline;
    if (!timeline.hasTimeline) return;

    const index = timeline.targetIndex;
    const slot = timeline.slotOf(index);
    const count = timeline.shownCount;
    const at = count > 1 ? (slot / (count - 1)) * 100 : 50;
    this.handle.style.left = `${at}%`;
    this.fill.style.width = `${at}%`;
    this.yearButtons.forEach((b, s) => b.classList.toggle('on', s === slot));
    this.stops.forEach((s, i) => s.classList.toggle('past', i <= slot));

    const period = timeline.periods[index];
    const name = timeline.displayName(index);
    const year = timeline.yearLabel(index);
    this.title.textContent = name === year ? year : `${year}  ·  ${name}`;
    this.description.textContent = period?.description ?? '';

    this.advanced.style.display = timeline.canSimplify ? '' : 'none';
    this.advancedBox.checked = timeline.isAdvanced;
  }

  private listen() {
    const slotAt = (clientX: number) => {
      const r = this.track.getBoundingClientRect();
      const count = this.app.timeline.shownCount;
      const t = Math.min(1, Math.max(0, (clientX - r.left) / Math.max(1, r.width)));
      return Math.round(t * (count - 1));
    };
    const go = (clientX: number) => {
      const timeline = this.app.timeline;
      const index = timeline.shownPeriod(slotAt(clientX));
      if (index !== timeline.targetIndex) timeline.goTo(index);
    };
    const hit = this.track.parentElement!;
    hit.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      hit.setPointerCapture(e.pointerId);
      go(e.clientX);
    });
    hit.addEventListener('pointermove', (e) => {
      if (this.dragging) go(e.clientX);
    });
    const end = () => (this.dragging = false);
    hit.addEventListener('pointerup', end);
    hit.addEventListener('pointercancel', end);
  }
}
