import { Box3, Vector4 } from 'three';
import type { App } from '../app';
import type { Part } from '../model/building';
import { fold, h } from './dom';
import { T, fmt } from './text';

// The Opgravingen page of the edit panel. In the Unity app excavation finds are a list filled in the
// Inspector; here they are clicked in the view, or found by name. Everything below a listed node is a
// find. While the page is open the finds are tinted brown.

export const EXCAVATION_TINT = new Vector4(0.55, 0.33, 0.16, 0.6);

export interface ExcavationEditorHooks {
  active(): boolean;
  remember(): void;
  edited(): void;
}

export class ExcavationEditor {
  private clicking = false;
  private search = '';

  constructor(private readonly app: App, private readonly hooks: ExcavationEditorHooks) {}

  stop() {
    if (!this.clicking) return;
    this.clicking = false;
    this.app.pickHandler = null;
  }

  private setClicking(on: boolean) {
    this.clicking = on;
    this.app.pickHandler = on ? (part) => this.toggle(part) : null;
    if (on) this.app.select(null);
  }

  // The tint for every find, for the panel's preview.
  tints(into: Map<Part, Vector4>) {
    const building = this.app.building;
    if (!building) return;
    for (const part of building.parts) {
      if (this.app.filters.isExcavation(part)) into.set(part, EXCAVATION_TINT);
    }
  }

  // A part is listed itself, or through a node above it. Clicking a find takes away the entry that
  // makes it one, which may be a group holding more parts; the tint shows what went.
  private toggle(part: Part) {
    const building = this.app.building;
    if (!building) return;
    this.hooks.remember();
    const list = building.data.excavations;
    const above = this.app.filters.listedAbove(part);
    if (above !== null) building.data.excavations = list.filter((n) => n !== above);
    else list.push(part.node);
    this.app.excavationsEdited();
    this.hooks.edited();
  }

  private remove(node: number) {
    const building = this.app.building;
    if (!building) return;
    this.hooks.remember();
    building.data.excavations = building.data.excavations.filter((n) => n !== node);
    this.app.excavationsEdited();
    this.hooks.edited();
  }

  build(): HTMLElement {
    const building = this.app.building!;
    const section = h('div', {});
    section.append(h('p', { class: 'hint' }, T.excavationEditHint));

    section.append(
      h('button', {
        class: `big wide${this.clicking ? ' tool-on' : ''}`,
        onclick: () => {
          this.setClicking(!this.clicking);
          this.hooks.edited();
        },
      }, T.excavationTool),
    );
    if (this.clicking) {
      section.append(
        h('p', { class: 'hint strong' }, T.excavationToolHint),
        h('button', { class: 'quiet wide', onclick: () => { this.setClicking(false); this.hooks.edited(); } }, T.toolStop),
      );
    }

    const listed = [...building.data.excavations].sort((a, b) => this.nodeName(a).localeCompare(this.nodeName(b), 'nl'));
    const box = h('div', { class: 'node-list' });
    if (listed.length === 0) box.append(h('p', { class: 'hint' }, T.emptyList));
    for (const node of listed) {
      box.append(
        h('div', { class: 'node-row' },
          h('button', { class: 'node-name', title: this.nodeName(node), onclick: () => this.frameNode(node) }, this.nodeName(node)),
          h('button', { class: 'quiet', onclick: () => this.remove(node) }, T.removeFromList),
        ),
      );
    }
    section.append(
      fold('excavation-list', [h('span', { class: 'swatch excavation' }), fmt(T.excavationList, listed.length)], true, box),
      fold('excavation-find', T.findHeader, false, this.findSection()),
    );
    return section;
  }

  private findSection(): HTMLElement {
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
        const on = this.app.filters.isExcavation(part);
        results.append(
          h('div', { class: 'node-row' },
            h('button', { class: 'node-name', title: part.name, onclick: () => this.app.viewer.frame(part.bounds) }, part.name),
            h('button', { class: `quiet small${on ? ' on-excavation' : ''}`, onclick: () => this.toggle(part) }, T.excavationAdd),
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
}
