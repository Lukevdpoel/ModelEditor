import type { App, Appearance } from '../app';
import { CUT_SIDES, type CutSide } from '../render/sections';
import { attachTip, h, icon } from './dom';
import { handheld } from '../device';
import { icons } from './icons';
import { TURNTABLE_STEPS } from '../pictures/pictures';
import { T, fmt } from './text';

// The round menu buttons in the top left, each opening one black card below the row, and the round on
// and off switches in the top right.

interface MenuDef {
  id: string;
  name: string;
  icon: string;
  build: (card: HTMLElement) => void;
  visible?: () => boolean;
}

const CUT_LABELS: Record<CutSide, string> = {
  front: T.cutFront,
  back: T.cutBack,
  left: T.cutLeft,
  right: T.cutRight,
  top: T.cutTop,
  bottom: T.cutBottom,
};

export class Menus {
  readonly row = h('div', { class: 'menu-row' });
  readonly switches = h('div', { class: 'switch-row' });
  private card: HTMLElement | null = null;
  private open: string | null = null;
  private readonly buttons = new Map<string, HTMLButtonElement>();
  private readonly defs: MenuDef[];
  private readonly updaters: (() => void)[] = [];
  private held: { yaw: number; pitch: number; zoom: number } | null = null;

  constructor(private readonly app: App, private readonly root: HTMLElement, private readonly onEditToggle: (on: boolean) => void) {
    root.append(this.row, this.switches);
    this.defs = this.menus();
    for (const menu of this.defs) {
      const button = h('button', { class: 'round', 'aria-label': menu.name, onclick: () => this.toggle(menu) }, icon(menu.icon));
      attachTip(button, () => menu.name);
      this.buttons.set(menu.id, button);
      this.row.append(button);
    }

    this.addSwitch(
      icons.onlySelected,
      () => (app.selected ? T.onlySelected : `${T.onlySelected}. ${T.onlySelectedFirst}.`),
      () => app.onlySelected,
      (on) => app.setOnlySelected(on),
      () => app.selected !== null,
    );
    this.addSwitch(icons.drawing, T.drawingOverlay, () => app.display.drawingOverlay, (on) => app.display.setDrawingOverlay(on));
    this.addSwitch(icons.walk, T.walkSwitch, () => app.walk.active, (on) => (on ? app.walk.enter() : app.walk.leave()));
    // Only where the browser can reach a headset. A phone's browser offers a cardboard style split view
    // too, which is no use without the box to put the phone in, so a phone gets the window instead.
    this.addSwitch(
      icons.vr,
      T.vrSwitch,
      () => app.vr.active || app.vr.starting,
      (on) => void (on ? app.vr.start() : app.vr.stop()),
      () => true,
      () => app.vr.supported && !handheld,
    );
    // Only on a phone whose browser can track it (Chrome on Android, with ARCore).
    this.addSwitch(
      icons.phoneWindow,
      T.phoneWindowSwitch,
      () => app.phoneWindow.active || app.phoneWindow.starting,
      (on) => void (on ? app.phoneWindow.start() : app.phoneWindow.stop()),
      () => true,
      () => app.phoneWindow.supported,
    );
    // Editing needs typing and the file window, so a phone browser only views, as the phone app does.
    if (!handheld) {
      this.addSwitch(icons.edit, T.editTab, () => this.editing, (on) => {
        this.editing = on;
        onEditToggle(on);
      });
    }

    app.onChange(() => this.refresh());
    // Picture sizes follow the window's shape.
    window.addEventListener('resize', () => this.refresh());
    app.viewer.addTicker((dt) => this.tickHeld(dt));
  }

  editing = false;

  private menus(): MenuDef[] {
    return [
      { id: 'view', name: T.viewTab, icon: icons.view, build: (c) => this.buildView(c) },
      { id: 'cut', name: T.cutTab, icon: icons.cut, build: (c) => this.buildCut(c) },
      { id: 'filter', name: T.filterTab, icon: icons.filter, build: (c) => this.buildFilter(c) },
      {
        id: 'annotations',
        name: T.annotationTab,
        icon: icons.annotation,
        build: (c) => this.buildAnnotations(c),
        visible: () => this.app.annotations.items.length > 0,
      },
      { id: 'photo', name: T.photoTab, icon: icons.photo, build: (c) => this.buildPhoto(c) },
    ];
  }

  private toggle(menu: MenuDef) {
    this.card?.remove();
    this.card = null;
    this.updaters.length = 0;

    if (this.open === menu.id) {
      this.open = null;
    } else {
      this.open = menu.id;
      const card = h('div', { class: 'card menu-card' });
      card.append(
        h('div', { class: 'card-title' },
          h('span', {}, menu.name),
          h('button', { class: 'close', 'aria-label': fmt(T.closeMenu, menu.name), onclick: () => this.toggle(menu) }, icon(icons.close)),
        ),
      );
      const body = h('div', { class: 'card-body' });
      menu.build(body);
      card.append(body);
      this.root.append(card);
      this.card = card;
    }

    for (const [id, button] of this.buttons) button.classList.toggle('on', id === this.open);
    this.refresh();
  }

  private refresh() {
    // A menu with nothing to show leaves the row, and its card closes.
    for (const menu of this.defs) {
      const shown = menu.visible ? menu.visible() : true;
      this.buttons.get(menu.id)!.style.display = shown ? '' : 'none';
      if (!shown && this.open === menu.id) this.toggle(menu);
    }
    for (const update of this.updaters) update();
  }

  // A switch that cannot be used yet stays visible and faded, and its tip says what to do first. It is
  // not a disabled button, since those get no hover and so no tip.
  private addSwitch(
    svg: string,
    name: string | (() => string),
    get: () => boolean,
    set: (on: boolean) => void,
    usable: () => boolean = () => true,
    visible: () => boolean = () => true,
  ) {
    const label = typeof name === 'string' ? () => name : name;
    const button = h('button', { class: 'round', 'aria-label': label(), onclick: () => usable() && set(!get()) }, icon(svg));
    attachTip(button, label);
    this.switches.append(button);
    const update = () => {
      button.style.display = visible() ? '' : 'none';
      button.classList.toggle('on', get());
      button.classList.toggle('unusable', !usable());
      button.setAttribute('aria-disabled', String(!usable()));
      button.setAttribute('aria-label', label());
    };
    this.app.onChange(update);
    button.addEventListener('click', () => requestAnimationFrame(update));
    update();
  }

  private buildView(card: HTMLElement) {
    const viewer = this.app.viewer;
    card.append(h('h3', {}, T.moveHeader));
    const grid = h('div', { class: 'grid2' });
    const held = (label: string, yaw: number, pitch: number, zoom: number) => {
      const b = h('button', { class: 'big' }, label);
      const stop = () => (this.held = null);
      b.addEventListener('pointerdown', (e) => {
        b.setPointerCapture(e.pointerId);
        this.held = { yaw, pitch, zoom };
        viewer.invalidate();
      });
      b.addEventListener('pointerup', stop);
      b.addEventListener('pointercancel', stop);
      b.addEventListener('lostpointercapture', stop);
      return b;
    };
    grid.append(
      held(T.turnLeft, -1, 0, 0),
      held(T.turnRight, 1, 0, 0),
      held(T.tiltUp, 0, 1, 0),
      held(T.tiltDown, 0, -1, 0),
      held(T.zoomIn, 0, 0, -1),
      held(T.zoomOut, 0, 0, 1),
    );
    card.append(
      grid,
      h('button', { class: 'big wide', onclick: () => this.app.goHome() }, T.resetView),
      h('h3', {}, T.sideHeader),
    );
    // Pressing the side already shown fits the whole building again.
    const sides = h('div', { class: 'grid2' });
    const choices: [string | null, string][] = [
      ['front', T.sideFront],
      ['back', T.sideBack],
      ['left', T.sideLeft],
      ['right', T.sideRight],
      ['top', T.sideTop],
      [null, T.sideNone],
    ];
    for (const [side, label] of choices) {
      const button = h('button', { class: 'big', onclick: () => this.app.showSide(side) }, label);
      this.updaters.push(() => button.classList.toggle('tool-on', viewer.straight === side));
      sides.append(button);
    }
    card.append(sides, h('h3', {}, T.appearanceHeader));
    const looks: [Appearance, string][] = [
      ['colour', T.fullColour],
      ['white', T.whiteModel],
      ['seeThrough', T.seeThrough],
    ];
    for (const [look, label] of looks) {
      const button = h('button', { class: 'big wide', onclick: () => this.app.setAppearance(look) }, label);
      this.updaters.push(() => button.classList.toggle('tool-on', this.app.appearance === look));
      card.append(button);
    }
    card.append(h('p', { class: 'hint' }, handheld ? T.touchHint : T.mouseHint));
  }

  // Turning by button: 60 degrees a second, zooming by half the distance a second.
  private tickHeld(dt: number): boolean {
    if (!this.held) return false;
    const { yaw, pitch, zoom } = this.held;
    // While walking these turn the head, and zooming walks.
    if (this.app.walk.active) {
      if (yaw || pitch) this.app.walk.turn(-yaw * 60 * dt, pitch * 40 * dt);
      if (zoom) this.app.walk.step(-zoom * 1.4 * dt);
      return true;
    }
    if (yaw || pitch) this.app.viewer.turn(yaw * 60 * dt, pitch * 40 * dt);
    if (zoom) this.app.viewer.zoom(Math.pow(1.8, zoom * dt));
    return true;
  }

  private buildFilter(card: HTMLElement) {
    const filters = this.app.filters;
    const check = (label: string, get: () => boolean, set: (on: boolean) => void) => {
      const input = h('input', { type: 'checkbox' }) as HTMLInputElement;
      input.addEventListener('change', () => set(input.checked));
      const row = h('label', { class: 'check' }, input, h('span', {}, label));
      this.updaters.push(() => (input.checked = get()));
      return { row, input };
    };

    const materials = h('div', {});
    card.append(materials);
    let builtFor: string[] | null = null;
    this.updaters.push(() => {
      // The names come from the building, so they are made again when it changes.
      const names = filters.materialNames;
      if (builtFor === names) return;
      builtFor = names;
      materials.replaceChildren();
      if (names.length === 0) return;
      materials.append(h('h3', {}, T.materialHeader));
      names.forEach((name, i) => {
        const { row, input } = check(name.trim() || T.fallbackMaterial, () => filters.isMaterialShown(i), (on) => filters.setMaterialShown(i, on));
        input.checked = filters.isMaterialShown(i);
        materials.append(row);
      });
    });

    card.append(h('h3', {}, T.excavationHeader));
    const only = check(T.excavationsOnly, () => filters.excavationsOnly, (on) => filters.setExcavationsOnly(on));
    const none = h('p', { class: 'hint' }, T.noExcavations);
    card.append(only.row, none);
    this.updaters.push(() => {
      const any = filters.hasExcavations;
      only.input.disabled = !any;
      only.row.classList.toggle('disabled', !any);
      none.style.display = any ? 'none' : '';
    });

    const clear = h('button', { class: 'big wide', onclick: () => this.app.clearFilters() }, T.clearFilters);
    card.append(clear);
    this.updaters.push(() => (clear.disabled = !this.app.anyFilterActive));
  }

  private buildPhoto(card: HTMLElement) {
    const pictures = this.app.pictures;
    const labels = { normal: T.sizeNormal, large: T.sizeLarge, veryLarge: T.sizeVeryLarge };
    card.append(h('h3', {}, T.photoHeader), h('p', { class: 'hint' }, T.photoSizeHeader));

    for (const size of pictures.sizes()) {
      const pixels = h('span', { class: 'size-px' });
      const button = h('button', { class: 'big wide', onclick: () => {
        pictures.size = size;
        this.refresh();
      } }, h('span', {}, labels[size]), pixels);
      this.updaters.push(() => {
        const shown = pictures.sizes().includes(size);
        button.style.display = shown ? '' : 'none';
        const [w, ht] = pictures.resolution(size);
        pixels.textContent = `${w} x ${ht}`;
        button.classList.toggle('tool-on', pictures.size === size);
        button.disabled = pictures.busy;
      });
      card.append(button);
    }

    const transparent = h('input', { type: 'checkbox' }) as HTMLInputElement;
    transparent.addEventListener('change', () => (pictures.transparent = transparent.checked));
    card.append(h('label', { class: 'check' }, transparent, h('span', {}, T.transparentBackground)));

    const save = h('button', { class: 'big wide', onclick: () => void pictures.savePhoto() }, T.savePhoto);
    const photoStatus = h('p', { class: 'status' });
    card.append(save, photoStatus);

    card.append(h('h3', {}, T.turntableHeader), h('p', { class: 'hint' }, T.turntableCountHeader));
    const counts = h('div', { class: 'grid3' });
    const countButtons = TURNTABLE_STEPS.map((count) => {
      const button = h('button', { class: 'big', onclick: () => {
        pictures.steps = count;
        this.refresh();
      } }, String(count));
      counts.append(button);
      return [count, button] as const;
    });
    const progress = h('p', { class: 'status' });
    const stop = h('button', { class: 'big wide', onclick: () => pictures.stop() }, T.turntableStop);
    const start = h('button', { class: 'big wide', onclick: () => void pictures.saveTurntable() }, T.saveTurntable);
    const turntableStatus = h('p', { class: 'status' });
    card.append(counts, progress, stop, start, turntableStatus);

    const showResult = (element: HTMLElement, result: 'saved' | 'failed' | null, saved: string) => {
      element.style.display = result ? '' : 'none';
      element.textContent = result === 'failed' ? T.photoFailed : saved;
      element.classList.toggle('warn', result === 'failed');
    };

    this.updaters.push(() => {
      const busy = pictures.busy;
      transparent.checked = pictures.transparent;
      transparent.disabled = busy;
      save.disabled = busy;
      save.textContent = pictures.saving ? T.savingPhoto : T.savePhoto;
      showResult(photoStatus, pictures.saving ? null : pictures.photoResult, T.photoSavedDownloads);

      for (const [count, button] of countButtons) {
        button.classList.toggle('tool-on', pictures.steps === count);
        button.disabled = busy;
      }
      progress.style.display = pictures.running ? '' : 'none';
      progress.textContent = fmt(T.turntableProgress, pictures.captured, pictures.total);
      stop.style.display = pictures.running ? '' : 'none';
      start.style.display = pictures.running ? 'none' : '';
      start.disabled = busy;
      showResult(turntableStatus, pictures.running ? null : pictures.turntableResult, T.turntableSavedDownloads);
    });
  }

  private buildAnnotations(card: HTMLElement) {
    const annotations = this.app.annotations;
    const show = h('input', { type: 'checkbox' }) as HTMLInputElement;
    show.addEventListener('change', () => annotations.setMarkersVisible(show.checked));
    card.append(h('label', { class: 'check' }, show, h('span', {}, T.showMarkers)), h('h3', {}, T.annotationHeader));

    const list = h('div', { class: 'ann-list' });
    const close = h('button', { class: 'big wide', onclick: () => annotations.close() }, T.closeAnnotation);
    card.append(list, close);

    let built = -1;
    const rows = new Map<unknown, HTMLButtonElement>();
    this.updaters.push(() => {
      show.checked = annotations.markersVisible;
      if (built !== annotations.version) {
        built = annotations.version;
        list.replaceChildren();
        rows.clear();
        if (annotations.items.length === 0) list.append(h('p', { class: 'hint' }, T.noAnnotations));
        for (const a of annotations.items) {
          const row = h('button', { class: 'period-row', onclick: () => annotations.toggle(a) },
            h('span', { class: 'period-label' }, `${annotations.numberOf(a)}.  ${annotations.displayName(a, T.fallbackAnnotation)}`));
          rows.set(a, row);
          list.append(row);
        }
      }
      for (const [a, row] of rows) row.classList.toggle('on', a === annotations.current);
      close.disabled = !annotations.current;
    });
  }

  private buildCut(card: HTMLElement) {
    const sections = this.app.sections;
    for (const side of CUT_SIDES) {
      const slider = h('input', { type: 'range', min: '0', max: '1000', step: '1', class: 'slider' }) as HTMLInputElement;
      slider.value = String(Math.round(sections.amounts[side] * 1000));
      slider.addEventListener('input', () => sections.setAmount(side, Number(slider.value) / 1000));
      const back = h('button', { class: 'quiet', onclick: () => sections.setAmount(side, 0) }, T.reset);
      this.updaters.push(() => {
        slider.value = String(Math.round(sections.amounts[side] * 1000));
        back.disabled = sections.amounts[side] <= 0;
      });
      card.append(h('label', { class: 'slider-label' }, CUT_LABELS[side]), h('div', { class: 'slider-row' }, slider, back));
    }
    const clear = h('button', { class: 'big wide', onclick: () => sections.clearAll() }, T.removeAllCuts);
    this.updaters.push(() => (clear.disabled = !sections.anyCut));
    card.append(clear);
  }
}
