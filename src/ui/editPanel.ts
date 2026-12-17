import { Box3, Vector4 } from 'three';
import type { App } from '../app';
import type { Part } from '../model/building';
import { newPeriod, sortPeriods, type Period } from '../project/projectData';
import { clearStored, download, downloadBlob, fetchShipped, saveStored } from '../project/store';
import { zip } from '../pictures/zip';
import { cloneLois, type LoisData } from '../lois/loisData';
import { LoisEditor } from './loisEditor';
import { AnnotationEditor } from './annotationEditor';
import { ExcavationEditor } from './excavationEditor';
import { cloneAnnotations, type Annotation } from '../annotations/annotationData';
import { fold, h } from './dom';
import { T, fmt } from './text';

// The edit panel along the right edge, shown while the "Bewerken" switch is on. Five pages: the
// timeline, the LOIS classes (LoisEditor), the annotations (AnnotationEditor), the excavation finds
// (ExcavationEditor) and the files. The page tabs stay at the top and undo and save at the bottom, so
// only the page itself scrolls. The timeline page edits the periods with their year, name and
// description, and per period which parts are built and which are taken down. While it is open the view
// shows the chosen period, parts that are not there at that time see-through so they can still be
// clicked, parts built in it green and parts taken down red.

type Tool = 'none' | 'built' | 'removed';

// After the next frame is drawn, or a tenth of a second, since a tab in the background draws none.
function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 100);
    requestAnimationFrame(() => setTimeout(() => {
      clearTimeout(timer);
      resolve();
    }, 0));
  });
}

const BUILT_TINT = new Vector4(0.2, 0.72, 0.32, 0.55);
const REMOVED_TINT = new Vector4(0.9, 0.28, 0.22, 0.75);

export class EditPanel {
  readonly el = h('div', { class: 'card edit-panel' });
  private readonly tabs = h('div', { class: 'page-tabs' });
  private readonly body = h('div', { class: 'card-body' });
  private readonly footer = h('div', { class: 'edit-footer' });
  private period: Period | null = null;
  private tool: Tool = 'none';
  private confirmDelete = false;
  private confirmBack = false;
  private pendingFiles: File[] | null = null;
  private status = '';
  private search = '';
  private shown = false;
  private page: Page = 'timeline';
  private readonly lois: LoisEditor;
  private readonly notes: AnnotationEditor;
  private readonly finds: ExcavationEditor;
  // Earlier states for undo, shared by every page: the timeline as JSON, the LOIS data, the annotations,
  // the excavation list, and the chosen period.
  private history: { json: string; lois: LoisData | null; annotations: Annotation[]; excavations: number[]; period: number }[] = [];

  constructor(private readonly app: App, root: HTMLElement, private readonly layoutChanged: () => void) {
    this.el.append(h('div', { class: 'card-title' }, h('span', {}, T.editTab)), this.tabs, this.body, this.footer);
    this.el.style.display = 'none';
    root.append(this.el);
    this.lois = new LoisEditor(app, root, {
      active: () => this.shown && this.page === 'lois',
      remember: () => this.remember(),
      forget: () => this.history.pop(),
      edited: () => {
        this.status = '';
        this.render();
      },
    });
    this.notes = new AnnotationEditor(app, root, {
      active: () => this.shown && this.page === 'annotations',
      remember: () => this.remember(),
      typed: () => {
        this.status = '';
        this.renderFooter();
      },
      edited: () => {
        this.status = '';
        this.render();
      },
    });

    this.finds = new ExcavationEditor(app, {
      active: () => this.shown && this.page === 'excavations',
      remember: () => this.remember(),
      edited: () => {
        this.status = '';
        this.render();
        this.preview();
      },
    });

    app.onChange((kind) => {
      if (!this.shown) return;
      this.renderFooter();
      if (kind === 'model') {
        this.lois.stop();
        this.finds.stop();
        this.notes.reset();
        this.period = null;
        this.tool = 'none';
        this.status = '';
        this.history = [];
        this.render();
        this.preview();
        return;
      }
      // Choosing a period on the time bar chooses it here too, straight away rather than gliding.
      const timeline = app.timeline;
      if (kind === 'state' && this.page === 'timeline' && timeline.hasTimeline) {
        const at = timeline.periods[timeline.targetIndex];
        if (at && at !== this.period) {
          this.period = at;
          this.confirmDelete = false;
          this.render();
          this.preview();
        }
      }
    });
  }

  get width(): number {
    return this.shown ? this.el.offsetWidth : 0;
  }

  show(on: boolean) {
    this.shown = on;
    this.el.style.display = on ? '' : 'none';
    if (on) {
      this.app.lois.setShowing(this.page !== 'timeline' && this.page !== 'excavations');
      const timeline = this.app.timeline;
      this.period = timeline.hasTimeline ? timeline.periods[timeline.targetIndex] ?? null : null;
      this.render();
      this.preview();
    } else {
      this.setTool('none');
      this.lois.stop();
      this.notes.stop();
      this.finds.stop();
      this.app.editorTints.clear();
      this.app.applyTints();
      this.app.display.setGhostAbsent(false);
    }
    this.syncLegend();
    this.layoutChanged();
  }

  // The Zekerheid page lists the classes with their colours, so the legend in the corner would only say
  // it twice. Every class shows while colouring, since a hidden one could not be got back from here.
  private syncLegend() {
    const colouring = this.shown && this.page === 'lois';
    if (colouring) this.app.lois.showAllClasses();
    if (this.app.colouringLois === colouring) return;
    this.app.colouringLois = colouring;
    this.app.notify('state');
  }

  // Puts the view on the chosen period and colours it by what happens in it.
  private preview() {
    const app = this.app;
    const building = app.building;
    app.editorTints.clear();
    if (building && this.shown && this.page === 'excavations') this.finds.tints(app.editorTints);
    if (!building || !this.shown || this.page !== 'timeline') {
      app.display.setGhostAbsent(false);
      app.applyTints();
      return;
    }

    const index = this.period ? app.timeline.periods.indexOf(this.period) : -1;
    app.display.setGhostAbsent(index >= 0);
    if (index >= 0) {
      if (app.timeline.targetIndex !== index || app.timeline.gliding) app.timeline.jumpTo(index);
      for (const node of this.period!.removed) {
        for (const part of building.partsBelow(node)) app.editorTints.set(part, REMOVED_TINT);
      }
      for (const node of this.period!.built) {
        for (const part of building.partsBelow(node)) app.editorTints.set(part, BUILT_TINT);
      }
    }
    app.applyTints();
  }

  // Call before changing the timeline or LOIS data, so the change can be undone.
  private remember() {
    const building = this.app.building;
    const data = building?.data.timeline;
    const json = JSON.stringify(data ?? null);
    const lois = building?.data.lois ? cloneLois(building.data.lois) : null;
    const annotations = cloneAnnotations(building?.data.annotations ?? []);
    const excavations = [...(building?.data.excavations ?? [])];
    const period = data && this.period ? data.periods.indexOf(this.period) : -1;
    this.history.push({ json, lois, annotations, excavations, period });
    if (this.history.length > 100) this.history.shift();
  }

  private undo() {
    const building = this.app.building;
    const last = this.history.pop();
    if (!building || !last) return;
    building.data.timeline = JSON.parse(last.json);
    building.data.lois = last.lois;
    this.app.lois.prepare();
    this.app.loisEdited();
    const editing = this.notes.editingIndex;
    building.data.annotations = last.annotations;
    this.notes.afterUndo(editing);
    this.app.annotationsEdited();
    if (building.data.excavations.join() !== last.excavations.join()) {
      building.data.excavations = last.excavations;
      this.app.excavationsEdited();
    }
    const periods = building.data.timeline?.periods ?? [];
    this.period = periods[last.period] ?? periods[0] ?? null;
    this.confirmDelete = false;
    this.changed();
  }

  private setPage(page: Page) {
    if (this.page === page) return;
    this.page = page;
    this.setTool('none');
    this.lois.stop();
    this.notes.stop();
    this.finds.stop();
    if (page === 'annotations') {
      this.app.annotations.setMarkersVisible(true);
    } else if (page === 'excavations') {
      // Brown finds would be lost among the LOIS colours.
      this.app.lois.setShowing(false);
    } else if (page === 'lois') {
      this.app.lois.ensureData();
      this.app.lois.setShowing(true);
    } else if (page === 'timeline') {
      // The timeline page colours parts green and red by what happens to them, which LOIS colours would
      // drown out.
      this.app.lois.setShowing(false);
      this.period = this.app.timeline.periods[this.app.timeline.targetIndex] ?? this.period;
    }
    this.syncLegend();
    this.render();
    this.preview();
  }

  private changed(keep: Period | null = this.period) {
    this.app.timelineEdited(keep);
    this.status = '';
    this.render();
    this.preview();
  }

  private setTool(tool: Tool) {
    this.tool = tool;
    this.app.pickHandler = tool === 'none' ? null : (part) => this.toggle(part, tool as 'built' | 'removed');
  }

  // Adds a part to the chosen period's list, or takes it out when it is already there. A part that is
  // never taken down and put back has one period it is built in, so adding it here moves it here; the
  // same goes for taking down. A part on both lists of one period makes no sense, so it leaves the other.
  private toggle(part: Part, kind: 'built' | 'removed') {
    const period = this.period;
    const data = this.app.building?.data.timeline;
    if (!period || !data) return;

    this.remember();
    const list = period[kind];
    const at = list.indexOf(part.node);
    if (at >= 0) {
      list.splice(at, 1);
    } else {
      const other = kind === 'built' ? 'removed' : 'built';
      const backAndForth = data.periods.some((p) => p[other].includes(part.node));
      if (!backAndForth) {
        for (const p of data.periods) {
          if (p !== period) p[kind] = p[kind].filter((n) => n !== part.node);
        }
      }
      period[other] = period[other].filter((n) => n !== part.node);
      list.push(part.node);
    }
    this.changed();
  }

  private nodeName(node: number): string {
    const building = this.app.building!;
    return building.partByNode.get(node)?.name ?? building.nodeNames[node] ?? `${node}`;
  }

  private frameNode(node: number) {
    const building = this.app.building;
    if (!building) return;
    const box = new Box3();
    for (const part of building.partsBelow(node)) box.union(part.bounds);
    if (!box.isEmpty()) this.app.viewer.frame(box);
  }

  private render() {
    const scroll = this.body.scrollTop;
    this.body.replaceChildren();
    this.renderTabs();
    this.renderFooter();
    const building = this.app.building;
    if (!building || this.page === 'files') {
      this.body.append(this.filesPage());
    } else if (this.page === 'lois') {
      this.body.append(this.lois.build());
    } else if (this.page === 'annotations') {
      this.body.append(this.notes.build());
    } else if (this.page === 'excavations') {
      this.body.append(this.finds.build());
    } else {
      this.body.append(...this.timelinePage());
    }
    this.body.scrollTop = scroll;
  }

  // Without a building there is only opening one, so the tabs stay away.
  private renderTabs() {
    this.tabs.replaceChildren();
    this.tabs.style.display = this.app.building ? '' : 'none';
    const pages = [
      ['timeline', T.pageTimeline],
      ['lois', T.pageLois],
      ['annotations', T.pageAnnotations],
      ['excavations', T.pageExcavations],
      ['files', T.pageFiles],
    ] as const;
    for (const [page, label] of pages) {
      this.tabs.append(h('button', { class: this.page === page ? 'on' : '', onclick: () => this.setPage(page) }, label));
    }
  }

  // Undo and save, always in view, with a line saying whether there is work still to save.
  private renderFooter() {
    const app = this.app;
    const message = this.status || (app.unsaved ? T.unsaved : app.building ? T.allSaved : '');
    const warn = !this.status && app.unsaved;
    this.footer.replaceChildren(
      message ? h('p', { class: `status${warn ? ' warn' : ''}` }, message) : '',
      h('div', { class: 'grid2' },
        h('button', { class: 'big', disabled: this.history.length === 0, onclick: () => this.undo() }, T.undo),
        h('button', { class: 'big accent', disabled: !app.building || !app.unsaved, onclick: () => void this.save() }, T.save),
      ),
    );
  }

  private timelinePage(): HTMLElement[] {
    const data = this.app.building!.data.timeline;
    if (!data) {
      return [
        h('p', { class: 'hint' }, T.noTimeline),
        h('button', { class: 'big wide accent', onclick: () => this.makeTimeline() }, T.makeTimeline),
      ];
    }
    if (this.period && !data.periods.includes(this.period)) this.period = null;
    const parts: HTMLElement[] = [this.periodPicker(data.periods)];
    if (this.period) parts.push(this.periodSection(this.period));
    else parts.push(h('p', { class: 'hint' }, T.timelineHint));
    parts.push(h('div', { class: 'section' }, fold('timeline-settings', T.settingsHeader, false, ...this.settings())));
    return parts;
  }

  private choosePeriod(period: Period) {
    this.period = period;
    this.confirmDelete = false;
    this.render();
    this.preview();
  }

  // The chosen period with arrows to the one before and after, and below it every period, folded.
  private periodPicker(periods: Period[]): HTMLElement {
    const timeline = this.app.timeline;
    const at = this.period ? periods.indexOf(this.period) : -1;
    const current = at >= 0
      ? [h('span', { class: 'period-year' }, timeline.yearLabel(at)), h('span', { class: 'period-name' }, this.period!.name.trim() || T.newPeriodName)]
      : [h('span', { class: 'period-name' }, T.noPeriodChosen)];
    const box = h('div', { class: 'period-picker' },
      h('div', { class: 'period-nav' },
        h('button', { class: 'big nav', title: T.previousPeriod, 'aria-label': T.previousPeriod, disabled: at <= 0, onclick: () => this.choosePeriod(periods[at - 1]) }, '‹'),
        h('div', { class: 'period-current' }, current),
        h('button', { class: 'big nav', title: T.nextPeriod, 'aria-label': T.nextPeriod, disabled: at >= periods.length - 1, onclick: () => this.choosePeriod(periods[at + 1]) }, '›'),
      ),
    );

    const list = h('div', { class: 'period-list' });
    periods.forEach((p, i) => {
      list.append(
        h('button', { class: `period-row${p === this.period ? ' on' : ''}`, onclick: () => this.choosePeriod(p) },
          h('span', { class: 'period-label' }, `${timeline.yearLabel(i)}  ·  ${p.name.trim() || T.newPeriodName}`),
          p.inSimpleTimeline ? h('span', { class: 'simple-dot', title: T.inSimple }) : null,
        ),
      );
    });
    list.append(h('button', { class: 'big wide', onclick: () => this.addPeriod() }, T.addPeriod));
    box.append(fold('period-list', fmt(T.allPeriods, periods.length), false, list));
    return box;
  }

  private periodSection(period: Period): HTMLElement {
    const section = h('div', { class: 'section' });
    section.append(h('h3', {}, T.whatHeader));
    const tools = h('div', { class: 'grid2' });
    for (const [tool, label] of [['built', T.toolBuilt], ['removed', T.toolRemoved]] as const) {
      tools.append(
        h(
          'button',
          {
            class: `big tool tool-${tool}${this.tool === tool ? ' on' : ''}`,
            onclick: () => {
              this.setTool(this.tool === tool ? 'none' : tool);
              this.render();
            },
          },
          h('span', { class: `swatch ${tool}` }),
          label,
        ),
      );
    }
    section.append(tools);
    if (this.tool !== 'none') {
      section.append(
        h('p', { class: 'hint strong' }, this.tool === 'built' ? T.toolHintBuilt : T.toolHintRemoved),
        h('button', { class: 'quiet wide', onclick: () => { this.setTool('none'); this.render(); } }, T.toolStop),
      );
    }
    section.append(
      h('div', { class: 'legend' },
        h('span', {}, h('span', { class: 'swatch built' }), T.legendBuilt),
        h('span', {}, h('span', { class: 'swatch removed' }), T.legendRemoved),
        h('span', {}, h('span', { class: 'swatch ghost' }), T.legendGhost),
      ),
      this.nodeList(period, 'built'),
      this.nodeList(period, 'removed'),
      fold('timeline-find', T.findHeader, false, this.findSection(period)),
      fold('period-details', T.periodDetails, false, ...this.periodFields(period)),
    );
    return section;
  }

  // Name, year, description and the simple timeline tick of a period, and deleting it.
  private periodFields(period: Period): HTMLElement[] {
    const year = h('input', { type: 'number', value: String(period.year), step: '1' }) as HTMLInputElement;
    year.addEventListener('change', () => {
      const value = Math.round(Number(year.value));
      if (!Number.isFinite(value) || value === period.year) return;
      this.remember();
      const oldText = period.yearText.trim();
      const followText = oldText === '' || oldText === String(period.year);
      period.year = value;
      if (followText) period.yearText = String(value);
      const data = this.app.building!.data.timeline!;
      data.periods = sortPeriods(data.periods);
      this.changed();
    });

    const yearText = h('input', { type: 'text', value: period.yearText, placeholder: T.yearTextPlaceholder }) as HTMLInputElement;
    const name = h('input', { type: 'text', value: period.name, placeholder: T.periodNamePlaceholder }) as HTMLInputElement;
    const description = h('textarea', { rows: 3, placeholder: T.periodDescriptionPlaceholder }) as HTMLTextAreaElement;
    description.value = period.description;

    const typed = () => {
      period.yearText = yearText.value;
      period.name = name.value;
      period.description = description.value;
      this.app.unsaved = true;
      this.app.notify('state');
    };
    for (const input of [yearText, name, description]) {
      input.addEventListener('input', typed);
      input.addEventListener('change', () => this.render());
    }

    const simple = h('input', { type: 'checkbox', checked: period.inSimpleTimeline }) as HTMLInputElement;
    simple.addEventListener('change', () => {
      this.remember();
      period.inSimpleTimeline = simple.checked;
      this.changed();
    });

    const fields: HTMLElement[] = [
      field(T.periodName, name),
      field(T.year, year, T.yearHelp),
      field(T.yearText, yearText),
      field(T.periodDescription, description),
      h('label', { class: 'check' }, simple, h('span', {}, T.inSimple)),
    ];
    if (!this.confirmDelete) {
      fields.push(h('button', { class: 'quiet wide danger', onclick: () => { this.confirmDelete = true; this.render(); } }, T.deletePeriod));
    } else {
      fields.push(
        h('div', { class: 'confirm' },
          h('p', {}, fmt(T.deleteAsk, this.app.timeline.displayName(this.app.timeline.periods.indexOf(period)))),
          h('div', { class: 'grid2' },
            h('button', { class: 'big danger', onclick: () => this.deletePeriod(period) }, T.deleteYes),
            h('button', { class: 'big', onclick: () => { this.confirmDelete = false; this.render(); } }, T.deleteNo),
          ),
        ),
      );
    }
    return fields;
  }

  private nodeList(period: Period, kind: 'built' | 'removed'): HTMLElement {
    const box = h('div', { class: 'node-list' });
    if (period[kind].length === 0) box.append(h('p', { class: 'hint' }, T.emptyList));
    const sorted = [...period[kind]].sort((a, b) => this.nodeName(a).localeCompare(this.nodeName(b), 'nl'));
    for (const node of sorted) {
      box.append(
        h('div', { class: 'node-row' },
          h('button', { class: 'node-name', title: this.nodeName(node), onclick: () => this.frameNode(node) }, this.nodeName(node)),
          h('button', {
            class: 'quiet',
            onclick: () => {
              this.remember();
              period[kind] = period[kind].filter((n) => n !== node);
              this.changed();
            },
          }, T.removeFromList),
        ),
      );
    }
    const title = fmt(kind === 'built' ? T.builtList : T.removedList, period[kind].length);
    return fold(`timeline-${kind}`, [h('span', { class: `swatch ${kind}` }), title], false, box);
  }

  private findSection(period: Period): HTMLElement {
    const building = this.app.building!;
    const box = h('div', { class: 'find' });
    const input = h('input', { type: 'text', value: this.search, placeholder: T.findPlaceholder }) as HTMLInputElement;
    const results = h('div', {});
    const fill = () => {
      results.replaceChildren();
      const query = this.search.trim().toLowerCase();
      if (!query) return;
      const matches = building.parts.filter((p) => p.name.toLowerCase().includes(query));
      for (const part of matches.slice(0, 12)) {
        const inBuilt = period.built.includes(part.node);
        const inRemoved = period.removed.includes(part.node);
        results.append(
          h('div', { class: 'node-row' },
            h('button', { class: 'node-name', title: part.name, onclick: () => this.app.viewer.frame(part.bounds) }, part.name),
            h('button', { class: `quiet small${inBuilt ? ' on-built' : ''}`, onclick: () => this.toggle(part, 'built') }, T.addBuilt),
            h('button', { class: `quiet small${inRemoved ? ' on-removed' : ''}`, onclick: () => this.toggle(part, 'removed') }, T.addRemoved),
          ),
        );
      }
      if (matches.length > 12) results.append(h('p', { class: 'hint' }, fmt(T.findMore, matches.length - 12)));
    };
    input.addEventListener('input', () => {
      this.search = input.value;
      fill();
    });
    fill();
    box.append(input, results);
    return box;
  }

  private settings(): HTMLElement[] {
    const data = this.app.building!.data.timeline!;
    const timeline = this.app.timeline;

    const start = h('select', {}) as HTMLSelectElement;
    start.append(h('option', { value: '-1' }, T.startNewest));
    data.periods.forEach((_, i) => start.append(h('option', { value: String(i) }, `${timeline.yearLabel(i)}  ·  ${timeline.displayName(i)}`)));
    start.value = String(data.startPeriod >= 0 && data.startPeriod < data.periods.length ? data.startPeriod : -1);
    start.addEventListener('change', () => {
      this.remember();
      data.startPeriod = Number(start.value);
      this.changed();
    });

    const only = h('input', { type: 'checkbox', checked: data.onlySlottedParts }) as HTMLInputElement;
    only.addEventListener('change', () => {
      this.remember();
      data.onlySlottedParts = only.checked;
      this.changed();
    });

    return [field(T.startPeriod, start), h('label', { class: 'check' }, only, h('span', {}, T.onlySlotted))];
  }

  // Downloading, opening another model and going back to the shipped one. Saving is in the footer.
  private filesPage(): HTMLElement {
    const app = this.app;
    const page = h('div', {});

    if (app.building) {
      page.append(
        h('h3', {}, T.downloadHeader),
        h('p', { class: 'hint' }, T.downloadHint),
        h('button', { class: 'big wide', onclick: () => this.download() }, T.download),
        h('button', { class: 'big wide', onclick: () => void this.downloadObj() }, T.downloadObj),
      );
    }

    const picker = h('input', {
      type: 'file',
      multiple: true,
      accept: '.glb,.obj,.fbx,.mtl,.png,.jpg,.jpeg,.tga,.bmp,model/gltf-binary',
      style: { display: 'none' },
    }) as HTMLInputElement;
    picker.addEventListener('change', () => {
      const files = [...(picker.files ?? [])];
      picker.value = '';
      if (files.length === 0) return;
      if (app.unsaved) {
        this.pendingFiles = files;
        this.render();
        // Below "Model openen" the question can sit under the panel's lower edge, so bring it into view
        // once the layout has settled.
        void nextFrame().then(() => this.body.querySelector('.confirm')?.scrollIntoView({ block: 'nearest' }));
      } else {
        void this.openFiles(files);
      }
    });
    page.append(
      h('h3', {}, T.openHeader),
      h('p', { class: 'hint' }, T.openModelHint),
      picker,
      h('button', { class: `big wide${app.building ? '' : ' accent'}`, onclick: () => picker.click() }, T.openModel),
    );

    // The browser keeps one saved project and the opened model takes its place, so saving here first
    // would be overwritten at once. Downloading is what keeps the unsaved work.
    if (this.pendingFiles) {
      const files = this.pendingFiles;
      const answer = (keep: boolean) => {
        this.pendingFiles = null;
        if (keep) this.download();
        void this.openFiles(files);
      };
      page.append(
        h('div', { class: 'confirm' },
          h('p', {}, T.openUnsaved),
          h('div', { class: 'grid2' },
            h('button', { class: 'big', onclick: () => answer(true) }, T.yes),
            h('button', { class: 'big', onclick: () => answer(false) }, T.no),
          ),
        ),
      );
    }

    if (!this.confirmBack) {
      page.append(h('button', { class: 'quiet wide', onclick: () => { this.confirmBack = true; this.render(); } }, T.backToShipped));
    } else {
      page.append(
        h('div', { class: 'confirm' },
          h('p', {}, T.backAsk),
          h('div', { class: 'grid2' },
            h('button', { class: 'big danger', onclick: () => void this.backToShipped() }, T.yes),
            h('button', { class: 'big', onclick: () => { this.confirmBack = false; this.render(); } }, T.no),
          ),
        ),
      );
    }
    return page;
  }

  private async save() {
    const app = this.app;
    const building = app.building;
    if (!building || !app.unsaved) return;
    try {
      const bytes = app.projectBytes()!;
      await saveStored({ name: building.fileName, bytes: bytes.slice().buffer });
      app.unsaved = false;
      this.status = T.saved;
    } catch (error) {
      console.error('Saving to browser storage failed', error);
      this.status = T.saveFailed;
    }
    this.render();
  }

  private download() {
    const building = this.app.building;
    const bytes = this.app.projectBytes();
    if (!building || !bytes) return;
    const name = `${building.fileName}.glb`;
    download(bytes, name);
    this.status = fmt(T.downloaded, name);
    this.render();
  }

  // Shape and colours only, with the .mtl, in one zip since two downloads in a row make the browser ask.
  private async downloadObj() {
    const building = this.app.building;
    if (!building) return;
    const name = building.fileName;
    // Loaded only when used, so viewing never downloads the writers and readers.
    const { buildObj } = await import('../files/objWriter');
    const { obj, mtl, summary } = buildObj(building, `${name}.mtl`);
    console.info(`OBJ copy: ${summary}`);
    downloadBlob(await zip([{ name: `${name}.obj`, blob: obj, compress: true }, { name: `${name}.mtl`, blob: mtl, compress: true }]), `${name}_obj.zip`);
    this.status = fmt(T.downloaded, `${name}_obj.zip`);
    this.render();
  }

  private async openFiles(files: File[]) {
    this.status = T.opening;
    this.render();
    // Reading a large file holds up the page for seconds, so let "Bezig met openen..." show first.
    await nextFrame();
    try {
      const { readModelFiles } = await import('../files/openModel');
      const stored = await readModelFiles(files);
      await this.app.open(stored);
      await saveStored(stored);
      this.status = fmt(T.opened, this.app.building?.name ?? stored.name);
    } catch (error) {
      console.error('Opening a model failed', error);
      this.status = T.openFailed;
    }
    this.render();
  }

  private async backToShipped() {
    this.confirmBack = false;
    try {
      await clearStored();
      await this.app.open(await fetchShipped());
      this.status = '';
    } catch (error) {
      console.error('Going back to the shipped model failed', error);
      this.status = T.openFailed;
    }
    this.render();
  }

  private makeTimeline() {
    const building = this.app.building;
    if (!building) return;
    this.remember();
    const now = new Date().getFullYear();
    const periods = [1400, 1550, 1700, 1850, now].map((year, i) => {
      const p = newPeriod(year);
      p.yearText = i < 4 ? `ca. ${year}` : String(year);
      p.inSimpleTimeline = true;
      return p;
    });
    building.data.timeline = { startPeriod: -1, onlySlottedParts: true, periods, extra: {} };
    this.period = periods[0];
    this.changed();
  }

  private addPeriod() {
    const data = this.app.building?.data.timeline;
    if (!data) return;
    this.remember();
    const last = data.periods[data.periods.length - 1];
    const year = this.period ? this.period.year : last ? last.year : new Date().getFullYear();
    const period = newPeriod(year);
    period.name = T.newPeriodName;
    const at = this.period ? data.periods.indexOf(this.period) + 1 : data.periods.length;
    data.periods.splice(at, 0, period);
    data.periods = sortPeriods(data.periods);
    this.period = period;
    this.confirmDelete = false;
    this.changed();
  }

  private deletePeriod(period: Period) {
    const data = this.app.building?.data.timeline;
    if (!data) return;
    this.remember();
    const at = data.periods.indexOf(period);
    data.periods = data.periods.filter((p) => p !== period);
    if (data.startPeriod === at) data.startPeriod = -1;
    else if (data.startPeriod > at) data.startPeriod--;
    this.period = data.periods[Math.min(at, data.periods.length - 1)] ?? null;
    this.confirmDelete = false;
    this.setTool('none');
    this.changed();
  }
}

type Page = 'timeline' | 'lois' | 'annotations' | 'excavations' | 'files';

function field(label: string, input: HTMLElement, help?: string): HTMLElement {
  return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), input, help ? h('span', { class: 'field-help' }, help) : null);
}
