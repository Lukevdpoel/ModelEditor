import type { App } from '../app';
import type { Annotation, AnnotationPage } from '../annotations/annotationData';
import { h } from './dom';
import { T, fmt } from './text';

// The numbered dots in the view, the line from the open dot to its bubble, and the bubble with its
// picture, arrows and text, the counterpart of AnnotationLayer. Dots keep their elements and only move,
// so nothing blinks. The bubble is made anew when another annotation, page or text state shows.

const MAX_ZOOM = 6;
const ZOOM_STEP = 1.4;

export interface LayerInsets {
  top: number;
  right: number;
  bottom: number;
}

export class AnnotationLayer {
  private readonly dots = h('div', { class: 'ann-dots' });
  private readonly line = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  private readonly path = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  private readonly markers = new Map<Annotation, HTMLButtonElement>();
  private bubble: HTMLElement | null = null;
  private shownKey = '';
  private builtVersion = -1;
  private occlusionTimer = 0;
  private zoom = 1;
  private pan = { x: 0, y: 0 };

  constructor(private readonly app: App, root: HTMLElement, private readonly insets: () => LayerInsets) {
    this.line.classList.add('ann-line');
    this.line.append(this.path);
    // Behind the menus and cards, in front of the view.
    root.prepend(this.line, this.dots);
    app.onChange(() => this.refresh());
    app.viewer.afterRender.add(() => this.place());
    window.addEventListener('resize', () => this.place());
  }

  private refresh() {
    const annotations = this.app.annotations;
    if (annotations.version !== this.builtVersion) this.buildDots();

    for (const [annotation, dot] of this.markers) dot.classList.toggle('open', annotation === annotations.current);

    const current = annotations.current;
    const key = current ? `${annotations.numberOf(current)}|${annotations.page}|${annotations.expanded}|${annotations.version}` : '';
    if (key !== this.shownKey) {
      this.shownKey = key;
      this.bubble?.remove();
      this.bubble = current ? this.buildBubble(current) : null;
      this.zoom = 1;
      this.pan = { x: 0, y: 0 };
      if (this.bubble) this.dots.after(this.bubble);
    }
    this.app.viewer.invalidate();
    this.place();
  }

  private buildDots() {
    const annotations = this.app.annotations;
    this.builtVersion = annotations.version;
    this.dots.replaceChildren();
    this.markers.clear();
    for (const annotation of annotations.items) {
      const dot = h('button', {
        class: 'ann-dot',
        'aria-label': annotations.displayName(annotation, T.fallbackAnnotation),
        onclick: () => annotations.toggle(annotation),
      }, String(annotations.numberOf(annotation)));
      this.dots.append(dot);
      this.markers.set(annotation, dot);
    }
  }

  // Every drawn frame: dots follow their points. The test against the building runs every so often,
  // and once more when the view has come to rest.
  private place() {
    const annotations = this.app.annotations;
    if (annotations.updateOcclusion()) {
      clearTimeout(this.occlusionTimer);
      this.occlusionTimer = window.setTimeout(() => {
        annotations.updateOcclusion(true);
        this.place();
      }, 200);
    }

    const show = annotations.markersVisible;
    this.dots.style.display = show ? '' : 'none';
    for (const [annotation, dot] of this.markers) {
      const at = show ? annotations.screenPoint(annotation, annotation === annotations.current) : null;
      dot.style.display = at ? '' : 'none';
      if (at) dot.style.transform = `translate(${at.x}px, ${at.y}px) translate(-50%, -50%)`;
    }
    this.placeBubble();
  }

  private placeBubble() {
    const bubble = this.bubble;
    const current = this.app.annotations.current;
    if (!bubble || !current) {
      this.line.style.display = 'none';
      return;
    }
    const { top, right, bottom } = this.insets();
    const usable = Math.max(1, window.innerHeight - top - bottom);
    bubble.style.right = `${right}px`;
    bubble.style.maxHeight = `${usable * 0.94}px`;
    const height = bubble.offsetHeight;
    const width = bubble.offsetWidth;
    const centre = top + usable / 2;
    bubble.style.top = `${centre - height / 2}px`;

    const at = this.app.annotations.screenPoint(current, true);
    if (!at) {
      this.line.style.display = 'none';
      return;
    }
    const left = window.innerWidth - right - width;
    const half = height / 2;
    const inset = Math.min(20, half * 0.8);
    const attachY = Math.min(centre + half - inset, Math.max(centre - half + inset, at.y));
    this.line.style.display = '';
    this.path.setAttribute('x1', String(at.x));
    this.path.setAttribute('y1', String(at.y));
    this.path.setAttribute('x2', String(left));
    this.path.setAttribute('y2', String(attachY));
  }

  private buildBubble(current: Annotation): HTMLElement {
    const annotations = this.app.annotations;
    const pages = annotations.pagesOf(current);
    const index = Math.min(annotations.page, pages.length - 1);
    const page = pages[index];
    const many = pages.length > 1;
    // As wide as the picture plus its arrows, also for a page with only text, so it does not jump.
    const px = Math.max(0.8, window.innerHeight / 1080);
    const pictureWidth = Math.min(window.innerWidth * 0.6, Math.max(170 * px, window.innerWidth * 0.32));
    const arrows = many && page?.picture ? 2 * (60 * px + 10 * px) : 0;
    const bubble = h('div', { class: 'ann-bubble', style: { width: `${pictureWidth + arrows + 32 * px}px` } });

    bubble.append(
      h('div', { class: 'ann-header' },
        h('span', { class: 'ann-title' }, `${annotations.numberOf(current)}.  ${annotations.displayName(current, T.fallbackAnnotation)}`),
        h('button', { class: 'quiet', onclick: () => annotations.close() }, T.annotationClose),
      ),
    );
    if (!page) return bubble;

    if (page.picture) {
      const { top, bottom } = this.insets();
      const usable = window.innerHeight - top - bottom;
      const height = Math.min(usable * 0.52, (pictureWidth * page.picture.height) / Math.max(1, page.picture.width));
      const frame = this.pictureFrame(page, pictureWidth, height);
      const row = h('div', { class: 'ann-picture-row' });
      if (many) row.append(h('button', { class: 'quiet ann-arrow', 'aria-label': T.annotationPrevious, onclick: () => annotations.step(-1) }, '<'));
      row.append(frame.el);
      if (many) row.append(h('button', { class: 'quiet ann-arrow', 'aria-label': T.annotationNext, onclick: () => annotations.step(1) }, '>'));
      bubble.append(
        row,
        h('div', { class: 'grid2' },
          h('button', { class: 'quiet', onclick: () => frame.zoomBy(ZOOM_STEP) }, T.imageZoomIn),
          h('button', { class: 'quiet', onclick: () => frame.zoomBy(1 / ZOOM_STEP) }, T.imageZoomOut),
        ),
      );
    } else if (many) {
      bubble.append(
        h('div', { class: 'grid2' },
          h('button', { class: 'quiet', onclick: () => annotations.step(-1) }, `<  ${T.annotationPrevious}`),
          h('button', { class: 'quiet', onclick: () => annotations.step(1) }, `${T.annotationNext}  >`),
        ),
      );
    }

    if (many) bubble.append(h('div', { class: 'ann-counter' }, fmt(T.annotationCounter, index + 1, pages.length)));

    if (page.picture) {
      bubble.append(
        h('button', {
          class: annotations.expanded ? 'big wide' : 'big wide accent',
          onclick: () => annotations.toggleExpanded(),
        }, annotations.expanded ? T.annotationLess : T.annotationMore),
      );
    }
    if (annotations.expanded || !page.picture) {
      const has = page.text.trim().length > 0;
      bubble.append(h('div', { class: `ann-text${has ? '' : ' muted'}` }, has ? page.text : T.annotationNoText));
    }
    return bubble;
  }

  // The picture inside a fixed frame: the wheel zooms toward the mouse, dragging moves it, a click
  // shows or hides the text.
  private pictureFrame(page: AnnotationPage, width: number, height: number) {
    const img = h('img', { src: page.picture!.url, alt: '', draggable: false }) as HTMLImageElement;
    const el = h('div', { class: 'ann-frame', style: { width: `${width}px`, height: `${height}px` } }, img);

    const apply = () => {
      const maxX = (width * (this.zoom - 1)) / 2;
      const maxY = (height * (this.zoom - 1)) / 2;
      this.pan.x = Math.max(-maxX, Math.min(maxX, this.pan.x));
      this.pan.y = Math.max(-maxY, Math.min(maxY, this.pan.y));
      img.style.transform = `translate(${this.pan.x}px, ${this.pan.y}px) scale(${this.zoom})`;
      el.classList.toggle('zoomed', this.zoom > 1.001);
    };
    const zoomAt = (factor: number, x: number, y: number) => {
      const next = Math.max(1, Math.min(MAX_ZOOM, this.zoom * factor));
      const k = next / this.zoom;
      this.pan.x = x - (x - this.pan.x) * k;
      this.pan.y = y - (y - this.pan.y) * k;
      this.zoom = next;
      apply();
    };

    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(Math.pow(1.0015, -e.deltaY), e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2);
    }, { passive: false });

    let drag: { x: number; y: number; px: number; py: number; moved: boolean } | null = null;
    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY, px: this.pan.x, py: this.pan.y, moved: false };
    });
    el.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (Math.hypot(dx, dy) > 5) drag.moved = true;
      if (!drag.moved) return;
      this.pan.x = drag.px + dx;
      this.pan.y = drag.py + dy;
      apply();
    });
    el.addEventListener('pointerup', () => {
      const wasClick = drag && !drag.moved;
      drag = null;
      if (wasClick) this.app.annotations.toggleExpanded();
    });
    el.addEventListener('pointercancel', () => (drag = null));
    apply();

    return { el, zoomBy: (factor: number) => zoomAt(factor, 0, 0) };
  }
}
