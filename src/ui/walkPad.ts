import type { App } from '../app';
import { h } from './dom';
import { handheld } from '../device';
import { T } from './text';

// The buttons for walking, at the bottom in the middle above the time bar, only while walking. Every
// way of moving has a button held down with the mouse or a finger, so no keyboard is needed.

export class WalkPad {
  readonly el = h('div', { class: 'card walk-pad' });

  constructor(private readonly app: App, root: HTMLElement) {
    const walk = app.walk;
    const held = (label: string, forward: number, turn: number) => {
      const button = h('button', { class: 'big' }, label);
      const stop = () => {
        walk.held.forward = 0;
        walk.held.turn = 0;
      };
      button.addEventListener('pointerdown', (e) => {
        button.setPointerCapture(e.pointerId);
        walk.held.forward = forward;
        walk.held.turn = turn;
        app.viewer.invalidate();
      });
      button.addEventListener('pointerup', stop);
      button.addEventListener('pointercancel', stop);
      button.addEventListener('lostpointercapture', stop);
      return button;
    };

    const arrows = h('div', { class: 'walk-arrows' },
      h('span', {}),
      held(`↑  ${T.walkForward}`, 1, 0),
      h('span', {}),
      held(`↶  ${T.turnLeft}`, 0, 1),
      held(`↓  ${T.walkBack}`, -1, 0),
      held(`${T.turnRight}  ↷`, 0, -1),
    );

    const inside = h('button', { class: 'big', onclick: () => walk.goInside() }, T.walkInside);
    const through = h('input', { type: 'checkbox' }) as HTMLInputElement;
    through.addEventListener('change', () => (walk.throughWalls = through.checked));

    const side = h('div', { class: 'walk-side' },
      inside,
      h('button', { class: 'big', onclick: () => walk.toStart() }, T.walkToStart),
      h('button', { class: 'big accent', onclick: () => walk.leave() }, T.walkStop),
      h('label', { class: 'check' }, through, h('span', {}, T.walkThroughWalls)),
    );

    const status = h('p', { class: 'status' });
    const hint = h('p', { class: 'hint' });
    this.el.append(h('div', { class: 'walk-row' }, arrows, side), status, hint);
    root.append(this.el);

    const update = () => {
      this.el.style.display = walk.active ? '' : 'none';
      through.checked = walk.throughWalls;
      inside.style.display = walk.canGoInside ? '' : 'none';
      const vr = app.vr;
      status.style.display = vr.starting || vr.failed ? '' : 'none';
      status.textContent = vr.starting ? T.vrStarting : T.vrFailed;
      status.classList.toggle('warn', vr.failed);
      hint.textContent = vr.active ? T.vrHint : handheld ? T.walkTouchHint : T.walkMouseHint;
    };
    app.onChange(update);
    update();
  }
}
