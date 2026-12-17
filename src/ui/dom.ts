// A tiny helper for building the interface from code, so nothing depends on a framework.

type Child = Node | string | null | undefined | false;
type Attrs = Record<string, unknown> & { class?: string; style?: Partial<CSSStyleDeclaration> };

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = String(value);
    else if (key === 'style') Object.assign(el.style, value);
    else if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
    } else if (key in el && typeof value !== 'string') {
      (el as any)[key] = value;
    } else {
      el.setAttribute(key, value === true ? '' : String(value));
    }
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child);
  }
  return el;
}

// Whether each fold was left open or shut, by key, so a panel built anew keeps them as they were.
const folds = new Map<string, boolean>();

// A heading that opens and shuts what is below it, for the parts of a panel that are not always needed.
export function fold(key: string, summary: Child | Child[], open: boolean, ...children: (Child | Child[])[]): HTMLDetailsElement {
  const details = h('details', { class: 'fold' }, h('summary', {}, summary), h('div', { class: 'fold-body' }, ...children));
  details.open = folds.get(key) ?? open;
  details.addEventListener('toggle', () => folds.set(key, details.open));
  return details;
}

export function icon(svg: string): HTMLElement {
  const span = h('span', { class: 'icon' });
  span.innerHTML = svg;
  return span;
}

// One shared tip below (or above, in the lower half of the window) a round button, naming it on hover.
let tip: HTMLElement | null = null;

export function attachTip(target: HTMLElement, text: () => string) {
  const show = () => {
    if (!tip) {
      tip = h('div', { class: 'tip' });
      document.body.append(tip);
    }
    tip.textContent = text();
    tip.style.display = 'block';
    const r = target.getBoundingClientRect();
    const below = r.top < window.innerHeight / 2;
    const tw = tip.offsetWidth;
    const left = Math.min(window.innerWidth - tw - 8, Math.max(8, r.left + r.width / 2 - tw / 2));
    tip.style.left = `${left}px`;
    tip.style.top = below ? `${r.bottom + 8}px` : `${r.top - tip.offsetHeight - 8}px`;
  };
  const hide = () => {
    if (tip) tip.style.display = 'none';
  };
  target.addEventListener('pointerenter', (e) => {
    if ((e as PointerEvent).pointerType === 'mouse') show();
  });
  target.addEventListener('pointerleave', hide);
  target.addEventListener('click', hide);
}
