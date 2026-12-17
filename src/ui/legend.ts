import type { App } from '../app';
import { CLASS_COUNT } from '../lois/loisData';
import { attachTip, h, icon } from './dom';
import { icons } from './icons';
import { T } from './text';

// The LOIS legend in the bottom right, above the time bar. Folded it is one round switch that turns the
// LOIS colours on. While they show, a row per class unfolds above it, each with its colour and a
// checkbox that hides or shows that class. Switching the colours off shows every class again. Away while
// the edit panel's Zekerheid page is open, which shows the classes itself.

export class Legend {
  readonly el = h('div', { class: 'lois-legend' });
  private readonly rows = h('div', { class: 'lois-rows' });
  private readonly checks: { c: number; input: HTMLInputElement; swatch: HTMLElement }[] = [];
  private readonly button: HTMLButtonElement;

  constructor(private readonly app: App, root: HTMLElement) {
    const order = [...Array.from({ length: CLASS_COUNT }, (_, i) => i + 1), 0];
    for (const c of order) {
      const input = h('input', { type: 'checkbox' }) as HTMLInputElement;
      input.addEventListener('change', () => app.lois.setShown(c, input.checked));
      const swatch = h('span', { class: 'lois-swatch' });
      this.rows.append(h('label', { class: 'lois-row' }, h('span', { class: 'lois-name' }, T.loisClass[c]), swatch, input));
      this.checks.push({ c, input, swatch });
    }

    this.button = h('button', { class: 'round', 'aria-label': T.loisHeader, onclick: () => app.lois.setShowing(!app.lois.showing) }, icon(icons.lois));
    attachTip(this.button, () => T.loisHeader);
    this.el.append(this.rows, h('div', { class: 'lois-switch' }, this.button));
    root.append(this.el);

    app.onChange(() => this.update());
    this.update();
  }

  private update() {
    const lois = this.app.lois;
    this.el.style.display = lois.has && !this.app.colouringLois ? '' : 'none';
    const on = lois.showing;
    this.button.classList.toggle('on', on);
    this.rows.style.display = on ? '' : 'none';
    for (const { c, input, swatch } of this.checks) {
      input.checked = lois.isShown(c);
      swatch.style.background = lois.colour(c);
    }
  }
}
