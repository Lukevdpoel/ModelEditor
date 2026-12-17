import { Vector3, type Intersection } from 'three';
import type { App } from '../app';
import type { Part } from '../model/building';
import { makePicture, SURFACE_OFFSET, type Annotation } from '../annotations/annotationData';
import { sortAnnotations } from '../annotations/annotations';
import { fold, h } from './dom';
import { T, fmt } from './text';

// The Uitleg page of the edit panel, the counterpart of the annotation half of EditController. Add a
// point by clicking the building, then give it a title and pages, each with a picture and a text. A
// point sits on the part it was placed on and moves with it.

export interface AnnotationEditorHooks {
  active(): boolean;
  remember(): void;
  // While typing, so the panel can say there is unsaved work without being made anew.
  typed(): void;
  edited(): void;
}

// 'highlight' waits for a click on the part that should light up when the point opens.
type Placing = 'none' | 'place' | 'move' | 'highlight';

export class AnnotationEditor {
  editing: Annotation | null = null;
  private placing: Placing = 'none';
  private confirmDelete = false;
  private pictureFailed = false;
  // Typing into a field is one undo step, remembered at its first change.
  private typing = false;
  private readonly picker = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', style: { display: 'none' } }) as HTMLInputElement;
  private pickingFor = -1;

  constructor(private readonly app: App, root: HTMLElement, private readonly hooks: AnnotationEditorHooks) {
    root.append(this.picker);
    this.picker.addEventListener('change', () => void this.usePicture());
  }

  stop() {
    if (this.placing !== 'none') this.setPlacing('none');
  }

  // When the model changes or the panel closes.
  reset() {
    this.stop();
    this.editing = null;
    this.confirmDelete = false;
    this.pictureFailed = false;
  }

  // After undo replaced the list: keep editing the same point, found by its place in the list.
  afterUndo(index: number) {
    this.editing = index >= 0 ? this.app.building?.data.annotations[index] ?? null : null;
    this.confirmDelete = false;
  }

  get editingIndex(): number {
    return this.editing ? this.app.building?.data.annotations.indexOf(this.editing) ?? -1 : -1;
  }

  private setPlacing(placing: Placing) {
    this.placing = placing;
    this.app.pickHandler =
      placing === 'none' ? null : placing === 'highlight' ? (part) => this.highlightWith(part) : (part, hit) => this.placeAt(part, hit);
    if (placing !== 'none') this.app.annotations.setMarkersVisible(true);
  }

  build(): HTMLElement {
    const section = h('div', {});
    if (this.placing !== 'none') {
      section.append(
        h('p', { class: 'hint strong' }, { place: T.editPlaceHint, move: T.editMoveHint, highlight: T.editHighlightHint }[this.placing]),
        h('button', { class: 'quiet wide', onclick: () => { this.setPlacing('none'); this.hooks.edited(); } }, T.editCancel),
      );
    }
    if (this.editing && this.app.building?.data.annotations.includes(this.editing)) {
      section.append(this.editor(this.editing));
      return section;
    }
    this.editing = null;

    if (this.placing === 'none') {
      section.append(h('button', { class: 'big wide accent', onclick: () => { this.setPlacing('place'); this.hooks.edited(); } }, T.editAddAnnotation));
    }
    const all = sortAnnotations(this.app.annotations.all);
    if (all.length) {
      section.append(h('h4', {}, T.editExistingHeader));
      const list = h('div', { class: 'ann-list' });
      for (const a of all) {
        const number = this.app.annotations.numberOf(a);
        const name = this.app.annotations.displayName(a, T.fallbackAnnotation);
        list.append(h('button', { class: 'period-row', onclick: () => this.beginEdit(a) }, h('span', { class: 'period-label' }, number > 0 ? `${number}.  ${name}` : name)));
      }
      section.append(list);
    }
    return section;
  }

  private beginEdit(annotation: Annotation) {
    this.stop();
    this.editing = annotation;
    this.confirmDelete = false;
    this.pictureFailed = false;
    if (this.app.annotations.items.includes(annotation)) {
      if (this.app.annotations.current !== annotation) this.app.annotations.open(annotation);
    } else {
      this.app.annotations.close();
    }
    this.hooks.edited();
  }

  private endEdit() {
    this.stop();
    this.editing = null;
    this.confirmDelete = false;
    this.pictureFailed = false;
    this.app.annotations.close();
    this.hooks.edited();
  }

  private editor(annotation: Annotation): HTMLElement {
    const box = h('div', {});
    box.append(h('button', { class: 'quiet wide back', onclick: () => this.endEdit() }, T.editBack));
    const title = h('input', { type: 'text', value: annotation.name, placeholder: T.editTitlePlaceholder }) as HTMLInputElement;
    this.typed(title, (value) => (annotation.name = value));
    box.append(h('label', { class: 'field' }, h('span', { class: 'field-label' }, T.editTitle), title));

    annotation.pages.forEach((page, i) => {
      const block = h('div', { class: 'ann-edit-page' }, h('h4', {}, fmt(T.editPage, i + 1)));
      if (page.picture) {
        block.append(h('img', { class: 'ann-thumb', src: page.picture.url, alt: '' }));
      } else {
        block.append(h('p', { class: 'hint' }, T.editNoPicture));
      }
      const buttons = h('div', { class: page.picture ? 'grid2' : '' });
      buttons.append(h('button', { class: 'big wide', onclick: () => this.choosePicture(i) }, T.editChoosePicture));
      if (page.picture) {
        buttons.append(h('button', {
          class: 'big',
          onclick: () => {
            this.hooks.remember();
            page.picture = null;
            this.done();
          },
        }, T.editRemovePicture));
      }
      block.append(buttons);

      const text = h('textarea', { rows: 5, placeholder: T.editTextPlaceholder }) as HTMLTextAreaElement;
      text.value = page.text;
      this.typed(text, (value) => (page.text = value));
      block.append(text);

      if (annotation.pages.length > 1) {
        block.append(h('button', {
          class: 'quiet wide',
          onclick: () => {
            this.hooks.remember();
            annotation.pages.splice(i, 1);
            this.done();
          },
        }, T.editRemovePage));
      }
      box.append(block);
    });

    if (this.pictureFailed) box.append(h('p', { class: 'status warn' }, T.editPictureFailed));
    box.append(h('button', {
      class: 'big wide',
      onclick: () => {
        this.hooks.remember();
        annotation.pages.push({ picture: null, text: T.newAnnotationText, extra: {} });
        this.done();
      },
    }, T.editAddPage));

    box.append(fold('annotation-settings', T.editMoreHeader, false, this.settings(annotation)));

    if (!this.confirmDelete) {
      box.append(
        h('div', { class: 'grid2' },
          h('button', {
            class: `big${this.placing === 'move' ? ' tool-on' : ''}`,
            onclick: () => { this.setPlacing(this.placing === 'move' ? 'none' : 'move'); this.hooks.edited(); },
          }, T.editMove),
          h('button', { class: 'big danger', onclick: () => { this.confirmDelete = true; this.hooks.edited(); } }, T.editDelete),
        ),
      );
    } else {
      box.append(
        h('div', { class: 'confirm' },
          h('div', { class: 'grid2' },
            h('button', { class: 'big danger', onclick: () => this.delete(annotation) }, T.deleteYes),
            h('button', { class: 'big', onclick: () => { this.confirmDelete = false; this.hooks.edited(); } }, T.deleteNo),
          ),
        ),
      );
    }
    box.append(h('button', { class: 'big wide accent', onclick: () => this.endEdit() }, T.editDone));
    return box;
  }

  // Changes as they are typed, so the bubble follows along, as one undo step per visit to the field.
  private typed(input: HTMLInputElement | HTMLTextAreaElement, set: (value: string) => void) {
    input.addEventListener('focus', () => (this.typing = true));
    input.addEventListener('input', () => {
      if (this.typing) {
        this.hooks.remember();
        this.typing = false;
      }
      set(input.value);
      this.app.annotationsEdited();
      this.hooks.typed();
    });
    input.addEventListener('blur', () => (this.typing = false));
  }

  private choosePicture(page: number) {
    this.pickingFor = page;
    this.picker.value = '';
    this.picker.click();
  }

  private async usePicture() {
    const file = this.picker.files?.[0];
    const annotation = this.editing;
    const page = annotation?.pages[this.pickingFor];
    this.pickingFor = -1;
    if (!file || !annotation || !page) return;
    const picture = await makePicture(new Uint8Array(await file.arrayBuffer()), file.type || 'image/png', file.name.replace(/\.[^.]+$/, ''));
    this.pictureFailed = picture === null;
    if (picture) {
      this.hooks.remember();
      page.picture = picture;
      this.app.annotationsEdited();
      if (this.app.annotations.current !== annotation) this.app.annotations.open(annotation);
    }
    this.hooks.edited();
  }

  private delete(annotation: Annotation) {
    const building = this.app.building;
    if (!building) return;
    this.hooks.remember();
    building.data.annotations = building.data.annotations.filter((a) => a !== annotation);
    this.editing = null;
    this.confirmDelete = false;
    this.done();
  }

  // Which part lights up when the point opens (the part it sits on unless another is chosen), and
  // whether the dot hides while the building stands in front of it.
  private settings(annotation: Annotation): HTMLElement {
    const box = h('div', {}, h('h4', {}, T.editHighlightHeader));
    const part = this.app.annotations.highlightPart(annotation);
    box.append(h('p', { class: 'hint strong' }, part ? part.name : T.editHighlightNone));
    const choose = h('button', {
      class: `big wide${this.placing === 'highlight' ? ' tool-on' : ''}`,
      onclick: () => { this.setPlacing(this.placing === 'highlight' ? 'none' : 'highlight'); this.hooks.edited(); },
    }, T.editHighlightChoose);
    box.append(choose);
    if (annotation.highlight !== null && annotation.highlight !== annotation.node) {
      box.append(h('button', { class: 'quiet wide', onclick: () => this.setHighlight(annotation, null) }, T.editHighlightOwn));
    }

    const hide = h('input', { type: 'checkbox', checked: annotation.hideWhenBehindModel }) as HTMLInputElement;
    hide.addEventListener('change', () => {
      this.hooks.remember();
      annotation.hideWhenBehindModel = hide.checked;
      this.done();
    });
    box.append(h('label', { class: 'check' }, hide, h('span', {}, T.editHideBehind)));
    return box;
  }

  private highlightWith(part: Part) {
    const annotation = this.editing;
    this.setPlacing('none');
    if (annotation) this.setHighlight(annotation, part.node);
    else this.hooks.edited();
  }

  private setHighlight(annotation: Annotation, node: number | null) {
    if (node === annotation.node) node = null;
    if (annotation.highlight === node) {
      this.hooks.edited();
      return;
    }
    this.hooks.remember();
    annotation.highlight = node;
    this.app.annotationsEdited();
    // Opening again lights up the part just chosen.
    if (this.app.annotations.items.includes(annotation)) {
      this.app.annotations.close();
      this.app.annotations.open(annotation);
    }
    this.hooks.edited();
  }

  // A click on the building while placing or moving: the dot goes a little off the surface, on the side
  // facing the camera, in the space of the part it sits on.
  private placeAt(part: Part, hit: Intersection) {
    const building = this.app.building;
    if (!building || !hit.face) return;
    const normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
    if (normal.dot(new Vector3().subVectors(this.app.viewer.eyeFor(hit.point), hit.point)) < 0) normal.negate();
    const dot = hit.point.clone().addScaledVector(normal, SURFACE_OFFSET);

    const host = part.object;
    host.updateWorldMatrix(true, false);
    const point = host.worldToLocal(dot.clone()).toArray() as [number, number, number];
    const localNormal = normal.clone().transformDirection(host.matrixWorld.clone().invert()).toArray() as [number, number, number];

    this.hooks.remember();
    if (this.placing === 'move' && this.editing) {
      Object.assign(this.editing, { node: part.node, point, normal: localNormal });
    } else {
      const order = building.data.annotations.reduce((m, a) => Math.max(m, a.order + 1), 0);
      const annotation: Annotation = {
        name: T.newAnnotationTitle,
        order,
        node: part.node,
        point,
        normal: localNormal,
        highlight: null,
        hideWhenBehindModel: true,
        pages: [{ picture: null, text: T.newAnnotationText, extra: {} }],
        extra: {},
      };
      building.data.annotations.push(annotation);
      this.editing = annotation;
    }
    this.setPlacing('none');
    this.app.annotationsEdited();
    if (this.editing) this.app.annotations.open(this.editing);
    this.hooks.edited();
  }

  private done() {
    this.app.annotationsEdited();
    this.hooks.edited();
  }
}
