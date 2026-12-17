import { Vector3, type Intersection, type Mesh } from 'three';
import type { App } from '../app';
import type { Part } from '../model/building';
import { CLASS_COUNT } from '../lois/loisData';
import { FacePainting } from '../lois/painting';
import { h } from './dom';
import { T } from './text';

// The LOIS page of the edit panel, the counterpart of the LOIS half of EditController. Pick a class (or
// the eraser), then a way to colour: the whole part, a brush held down over the building, or a flat area
// such as one wall. Colouring a whole part puts it in that class's list and wipes painting on its faces,
// so its colour is even. The eraser takes a part out of every list, so it follows whatever holds it.

export type LoisTool = 'none' | 'part' | 'brush' | 'flat';

const MIN_RADIUS = 0.05;
const MAX_RADIUS = 4;
const FLAT_ANGLE = 15;

export interface LoisEditorHooks {
  // Whether the LOIS page is the one showing.
  active(): boolean;
  // Call before a change, for undo.
  remember(): void;
  // Drops the last remember() again, when a brush stroke changed nothing.
  forget(): void;
  // After a change is done, so the panel can update.
  edited(): void;
}

export class LoisEditor {
  paintClass = 1;
  tool: LoisTool = 'none';
  radius = 0.5;
  private readonly painting = new FacePainting();
  private readonly ring = h('div', { class: 'brush-ring' });
  private stroking: number | null = null;
  private strokeChanged = false;
  private hoverQueued: PointerEvent | null = null;

  constructor(private readonly app: App, overlay: HTMLElement, private readonly hooks: LoisEditorHooks) {
    this.ring.style.display = 'none';
    overlay.append(this.ring);
    this.listenForBrush(app.viewer.renderer.domElement.parentElement!);
  }

  setTool(tool: LoisTool) {
    this.tool = tool;
    this.stroking = null;
    this.ring.style.display = 'none';
    const app = this.app;
    if (tool === 'none') {
      app.pickHandler = null;
      return;
    }
    if (!app.lois.showing) app.lois.setShowing(true);
    app.select(null);
    app.pickHandler = (part, hit) => {
      if (this.tool === 'part') this.paintPart(part);
      else if (this.tool === 'flat') this.paintFlat(part, hit);
    };
  }

  stop() {
    if (this.tool !== 'none') this.setTool('none');
  }

  build(): HTMLElement {
    const lois = this.app.lois;
    const section = h('div', {});
    section.append(h('h3', { class: 'first' }, T.loisStepClass));

    const classes = h('div', { class: 'class-list' });
    for (let c = 1; c <= CLASS_COUNT; c++) classes.append(this.classButton(c, lois.colour(c), T.loisClass[c]));
    classes.append(this.classButton(0, null, T.loisEraser));
    section.append(classes);

    section.append(h('h3', {}, T.loisStepTool));
    const tools = h('div', { class: 'grid3' });
    for (const [tool, label] of [['part', T.loisToolPart], ['brush', T.loisToolBrush], ['flat', T.loisToolFlat]] as const) {
      tools.append(
        h('button', {
          class: `big${this.tool === tool ? ' tool-on' : ''}`,
          onclick: () => {
            this.setTool(this.tool === tool ? 'none' : tool);
            this.hooks.edited();
          },
        }, label),
      );
    }
    section.append(tools);

    if (this.tool === 'brush') {
      const slider = h('input', { type: 'range', min: '0', max: '1000', step: '1', class: 'slider' }) as HTMLInputElement;
      const span = Math.log(MAX_RADIUS) - Math.log(MIN_RADIUS);
      slider.value = String(Math.round(((Math.log(this.radius) - Math.log(MIN_RADIUS)) / span) * 1000));
      slider.addEventListener('input', () => {
        this.radius = Math.exp(Math.log(MIN_RADIUS) + (Number(slider.value) / 1000) * span);
      });
      section.append(h('label', { class: 'slider-label' }, T.loisBrushSize), h('div', { class: 'slider-row' }, slider));
    }

    if (this.tool !== 'none') {
      const hint = this.tool === 'part' ? T.loisHintPart : this.tool === 'brush' ? T.loisHintBrush : T.loisHintFlat;
      section.append(
        h('p', { class: 'hint strong' }, hint),
        h('button', { class: 'quiet wide', onclick: () => { this.setTool('none'); this.hooks.edited(); } }, T.loisStop),
      );
    }
    return section;
  }

  private classButton(c: number, colour: string | null, label: string): HTMLElement {
    return h('button', {
      class: `class-button${this.paintClass === c ? ' on' : ''}`,
      onclick: () => {
        this.paintClass = c;
        this.hooks.edited();
      },
    },
    colour ? h('span', { class: 'lois-swatch', style: { background: colour } }) : h('span', { class: 'lois-swatch eraser' }),
    h('span', {}, label));
  }

  private paintPart(part: Part) {
    const lois = this.app.lois;
    this.hooks.remember();
    const data = lois.ensureData()!;
    for (const c of data.classes) c.nodes = c.nodes.filter((n) => n !== part.node);
    if (this.paintClass > 0) data.classes[this.paintClass - 1].nodes.push(part.node);
    data.facePaint.delete(part.node);
    lois.prepare();
    this.done();
  }

  private paintFlat(part: Part, hit: Intersection) {
    if (hit.faceIndex === undefined || hit.faceIndex === null) return;
    const mesh = hit.object as Mesh;
    const faces = this.painting.flat(mesh, hit.faceIndex, FLAT_ANGLE);
    if (this.paintFaces(part, mesh, faces, true)) this.done();
  }

  private paintAt(clientX: number, clientY: number) {
    const found = this.app.pickAt(clientX, clientY);
    if (!found || found.hit.faceIndex === undefined || found.hit.faceIndex === null) return;
    const mesh = found.hit.object as Mesh;
    const camera = this.app.viewer.camera;
    const faces = this.painting.brush(mesh, found.hit.faceIndex, found.hit.point, this.radius, this.app.viewer.eyeFor(found.hit.point), false);
    if (this.paintFaces(found.part, mesh, faces, false)) this.strokeChanged = true;
  }

  // Gives these faces of one mesh the chosen class. Returns whether anything changed.
  private paintFaces(part: Part, mesh: Mesh, faces: number[], remember: boolean): boolean {
    const lois = this.app.lois;
    const current = lois.data?.facePaint.get(part.node);
    if (!current && this.paintClass === 0) return false;
    const offset = lois.faceOffset(part, mesh);
    const total = lois.faceCount(part);
    const todo = faces.map((f) => offset + f).filter((i) => i < total && (current ? current[i] : 0) !== this.paintClass);
    if (todo.length === 0) return false;
    if (remember) this.hooks.remember();
    const all = lois.facesFor(part);
    for (const i of todo) all[i] = this.paintClass;
    lois.facesChanged(part);
    return true;
  }

  private done() {
    this.app.loisEdited();
    this.hooks.edited();
  }

  // A brush stroke that starts on the building paints instead of turning the view. Listens before the
  // view's own handling, so the turning never starts.
  private listenForBrush(view: HTMLElement) {
    const brushing = () => this.hooks.active() && this.tool === 'brush';

    view.addEventListener('pointerdown', (e) => {
      if (!brushing() || e.button !== 0) return;
      if (!this.app.pickAt(e.clientX, e.clientY)) return;
      e.stopPropagation();
      e.preventDefault();
      view.setPointerCapture(e.pointerId);
      this.stroking = e.pointerId;
      this.strokeChanged = false;
      this.hooks.remember();
      this.paintAt(e.clientX, e.clientY);
    }, { capture: true });

    view.addEventListener('pointermove', (e) => {
      if (!brushing()) return;
      if (this.stroking === e.pointerId) {
        e.stopPropagation();
        this.paintAt(e.clientX, e.clientY);
      }
      if (e.pointerType === 'mouse') this.queueRing(e);
    }, { capture: true });

    const end = (e: PointerEvent) => {
      if (this.stroking !== e.pointerId) return;
      this.stroking = null;
      e.stopPropagation();
      if (this.strokeChanged) this.done();
      else this.hooks.forget();
    };
    view.addEventListener('pointerup', end, { capture: true });
    view.addEventListener('pointercancel', end, { capture: true });
    view.addEventListener('pointerleave', () => (this.ring.style.display = 'none'));
  }

  // A ring under the mouse in the class colour, as big as the brush on the building.
  private queueRing(e: PointerEvent) {
    if (this.hoverQueued) {
      this.hoverQueued = e;
      return;
    }
    this.hoverQueued = e;
    requestAnimationFrame(() => {
      const last = this.hoverQueued!;
      this.hoverQueued = null;
      this.placeRing(last.clientX, last.clientY);
    });
  }

  private placeRing(clientX: number, clientY: number) {
    const found = this.tool === 'brush' && this.hooks.active() ? this.app.pickAt(clientX, clientY) : null;
    if (!found) {
      this.ring.style.display = 'none';
      return;
    }
    const camera = this.app.viewer.camera;
    const rect = this.app.viewer.renderer.domElement.getBoundingClientRect();
    const right = new Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    const centre = found.hit.point.clone().project(camera);
    const edge = found.hit.point.clone().addScaledVector(right, this.radius).project(camera);
    const radius = Math.max(4, (Math.abs(edge.x - centre.x) / 2) * rect.width);
    const colour = this.paintClass > 0 ? this.app.lois.colour(this.paintClass) : '#ffffff';
    Object.assign(this.ring.style, {
      display: 'block',
      left: `${clientX - radius}px`,
      top: `${clientY - radius}px`,
      width: `${radius * 2}px`,
      height: `${radius * 2}px`,
      borderColor: colour,
      background: `${colour}33`,
    });
  }
}
