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
import { h } from './dom';
import { T, fmt } from './text';

// The edit panel along the right edge, shown while the "Bewerken" switch is on. Four pages: the
// timeline, the LOIS classes (LoisEditor), the annotations (AnnotationEditor) and the excavation finds
// (ExcavationEditor). The timeline page edits
// the periods with their year, name and description, and per period which parts are built and which
// are taken down. While it is open the view shows the chosen period, parts that are not there at that
// time see-through so they can still be clicked, parts built in it green and parts taken down red.

type Tool = 'none' | 'built' | 'removed';

const BUILT_TINT = new Vector4(0.2, 0.72, 0.32, 0.55);
const REMOVED_TINT = new Vector4(0.9, 0.28, 0.22, 0.75);

export class EditPanel {
  readonly el = h('div', { class: 'card edit-panel' });
  private readonly body = h('div', { class: 'card-body' });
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
    this.el.append(h('div', { class: 'card-title' }, h('span', {}, T.editTab)), this.body);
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
      if (this.page === 'timeline' || this.page === 'excavations') this.app.lois.setShowing(false);
      else this.app.lois.setShowing(true);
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
    this.layoutChanged();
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
    } else {
      // The timeline page colours parts green and red by what happens to them, which LOIS colours would
      // drown out.
      this.app.lois.setShowing(false);
      this.period = this.app.timeline.periods[this.app.timeline.targetIndex] ?? this.period;
    }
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
    const app = this.app;
    const building = app.building;
    if (!building) {
      this.body.append(this.filesSection());
      return;
    }

    const tabs = h('div', { class: 'page-tabs' });
    for (const [page, label] of [['timeline', T.pageTimeline], ['lois', T.pageLois], ['annotations', T.pageAnnotations], ['excavations', T.pageExcavations]] as const) {
      tabs.append(h('button', { class: this.page === page ? 'on' : '', onclick: () => this.setPage(page) }, label));
    }
    this.body.append(
      tabs,
      h('div', { class: 'header-row' },
        h('h3', {}, { lois: T.loisEditHeader, annotations: T.editAnnotationHeader, excavations: T.excavationEditHeader, timeline: T.timelineHeader }[this.page]),
        h('button', { class: 'quiet', disabled: this.history.length === 0, onclick: () => this.undo() }, T.undo),
      ),
    );
    if (this.page !== 'timeline') {
      const page = this.page === 'lois' ? this.lois.build() : this.page === 'annotations' ? this.notes.build() : this.finds.build();
      this.body.append(page, this.filesSection());
      this.body.scrollTop = scroll;
      return;
    }
    const data = building.data.timeline;
    if (!data) {
      this.body.append(
        h('p', { class: 'hint' }, T.noTimeline),
        h('button', { class: 'big wide', onclick: () => this.makeTimeline() }, T.makeTimeline),
      );
    } else {
      this.body.append(h('p', { class: 'hint' }, T.timelineHint), this.periodList(data.periods));
      if (this.period && data.periods.includes(this.period)) this.body.append(this.periodSection(this.period));
      this.body.append(this.settingsSection());
    }

    this.body.append(this.filesSection());
    this.body.scrollTop = scroll;
  }

  private periodList(periods: Period[]): HTMLElement {
    const timeline = this.app.timeline;
    const list = h('div', { class: 'period-list' });
    periods.forEach((p, i) => {
      const label = `${timeline.yearLabel(i)}  ·  ${p.name.trim() || T.newPeriodName}`;
      const row = h(
        'button',
        {
          class: `period-row${p === this.period ? ' on' : ''}`,
          onclick: () => {
            this.period = p;
            this.confirmDelete = false;
            this.render();
            this.preview();
          },
        },
        h('span', { class: 'period-label' }, label),
        p.inSimpleTimeline ? h('span', { class: 'simple-dot', title: T.inSimple }) : null,
      );
      list.append(row);
    });
    list.append(h('button', { class: 'big wide', onclick: () => this.addPeriod() }, T.addPeriod));
    return list;
  }

  private periodSection(period: Period): HTMLElement {
    const section = h('div', { class: 'section' });
    section.append(h('h3', {}, T.periodHeader));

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

    section.append(
      field(T.year, year, T.yearHelp),
      field(T.yearText, yearText),
      field(T.periodName, name),
      field(T.periodDescription, description),
      h('label', { class: 'check' }, simple, h('span', {}, T.inSimple)),
    );

    section.append(h('h3', {}, T.whatHeader));
    const tools = h('div', { class: 'grid2' });
    for (const [tool, label] of [['built', T.toolBuilt], ['removed', T.toolRemoved]] as const) {
      tools.append(
        h(
          'button',
          {
            class: `big tool-${tool}${this.tool === tool ? ' on' : ''}`,
            onclick: () => {
              this.setTool(this.tool === tool ? 'none' : tool);
              this.render();
            },
          },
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
        h('span', { class: 'swatch built' }), T.legendBuilt, h('br'),
        h('span', { class: 'swatch removed' }), T.legendRemoved, h('br'),
        h('span', { class: 'swatch ghost' }), T.legendGhost,
      ),
    );

    section.append(this.nodeList(fmt(T.builtList, period.built.length), period, 'built'));
    section.append(this.nodeList(fmt(T.removedList, period.removed.length), period, 'removed'));
    section.append(this.findSection(period));

    if (!this.confirmDelete) {
      section.append(h('button', { class: 'quiet wide danger', onclick: () => { this.confirmDelete = true; this.render(); } }, T.deletePeriod));
    } else {
      section.append(
        h('div', { class: 'confirm' },
          h('p', {}, fmt(T.deleteAsk, this.app.timeline.displayName(this.app.timeline.periods.indexOf(period)))),
          h('div', { class: 'grid2' },
            h('button', { class: 'big danger', onclick: () => this.deletePeriod(period) }, T.deleteYes),
            h('button', { class: 'big', onclick: () => { this.confirmDelete = false; this.render(); } }, T.deleteNo),
          ),
        ),
      );
    }
    return section;
  }

  private nodeList(title: string, period: Period, kind: 'built' | 'removed'): HTMLElement {
    const box = h('div', { class: `node-list ${kind}` }, h('h4', {}, title));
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
    return box;
  }

  private findSection(period: Period): HTMLElement {
    const building = this.app.building!;
    const box = h('div', { class: 'find' }, h('h4', {}, T.findHeader));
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

  private settingsSection(): HTMLElement {
    const data = this.app.building!.data.timeline!;
    const timeline = this.app.timeline;
    const section = h('div', { class: 'section' }, h('h3', {}, T.settingsHeader));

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

    section.append(field(T.startPeriod, start), h('label', { class: 'check' }, only, h('span', {}, T.onlySlotted)));
    return section;
  }

  private filesSection(): HTMLElement {
    const app = this.app;
    const section = h('div', { class: 'section' }, h('h3', {}, T.saveHeader));
    const message = this.status || (app.unsaved ? T.unsaved : '');
    if (message) section.append(h('p', { class: `status${app.unsaved && !this.status ? ' warn' : ''}` }, message));

    section.append(
      h('button', { class: 'big wide accent', disabled: !app.building, onclick: () => void this.save() }, T.save),
      h('p', { class: 'hint' }, T.downloadHint),
      h('button', { class: 'big wide', disabled: !app.building, onclick: () => this.download() }, T.download),
      h('button', { class: 'big wide', disabled: !app.building, onclick: () => void this.downloadObj() }, T.downloadObj),
    );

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
      } else {
        void this.openFiles(files);
      }
    });
    section.append(h('p', { class: 'hint' }, T.openModelHint), picker, h('button', { class: 'big wide', onclick: () => picker.click() }, T.openModel));

    if (this.pendingFiles) {
      const files = this.pendingFiles;
      section.append(
        h('div', { class: 'confirm' },
          h('p', {}, T.openUnsaved),
          h('div', { class: 'grid2' },
            h('button', { class: 'big', onclick: async () => { this.pendingFiles = null; await this.save(); await this.openFiles(files); } }, T.yes),
            h('button', { class: 'big', onclick: () => { this.pendingFiles = null; void this.openFiles(files); } }, T.no),
          ),
        ),
      );
    }

    if (!this.confirmBack) {
      section.append(h('button', { class: 'quiet wide', onclick: () => { this.confirmBack = true; this.render(); } }, T.backToShipped));
    } else {
      section.append(
        h('div', { class: 'confirm' },
          h('p', {}, T.backAsk),
          h('div', { class: 'grid2' },
            h('button', { class: 'big danger', onclick: () => void this.backToShipped() }, T.yes),
            h('button', { class: 'big', onclick: () => { this.confirmBack = false; this.render(); } }, T.no),
          ),
        ),
      );
    }
    return section;
  }

  private async save() {
    const app = this.app;
    const building = app.building;
    if (!building) return;
    if (!app.unsaved) {
      this.status = T.nothingChanged;
      this.render();
      return;
    }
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

type Page = 'timeline' | 'lois' | 'annotations' | 'excavations';

function field(label: string, input: HTMLElement, help?: string): HTMLElement {
  return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), input, help ? h('span', { class: 'field-help' }, help) : null);
}
