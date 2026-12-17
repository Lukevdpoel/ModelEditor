import { Box3, Raycaster, Vector2, Vector4, type Intersection, type Mesh } from 'three';
import { Walk } from './walk/walk';
import { Vr } from './walk/vr';
import { PhoneWindow } from './walk/phoneWindow';
import { loadBuilding, type Building, type Part } from './model/building';
import { Viewer } from './render/viewer';
import { SelectionOutline } from './render/outline';
import { Sections, sideDirections } from './render/sections';
import { Display } from './render/display';
import { Pictures } from './pictures/pictures';
import { Quality } from './render/quality';
import { globals } from './render/globals';
import { Timeline } from './timeline/timeline';
import { Lois } from './lois/lois';
import { Filters } from './filters/filters';
import { CLICK_TOLERANCE, TAP_TOLERANCE } from './device';
import { writeLois } from './lois/loisData';
import { Annotations } from './annotations/annotations';
import { writeAnnotations } from './annotations/annotationData';
import { writeExcavations, writeTimeline, type Period } from './project/projectData';
import { writeGlb } from './project/glb';
import type { StoredFile } from './project/store';
import { ensureHitTest, prepareHitTests } from './geometry/raycastIndex';

// Wires the pieces together, the counterpart of ModelViewerApp. Holds the open building, the selection,
// and whether there is unsaved work. Interface modules listen for changes and update themselves.

export type ChangeKind = 'model' | 'state' | 'timeline';
export type Appearance = 'colour' | 'white' | 'seeThrough';

const SELECT_TINT = new Vector4(0.98, 0.62, 0.15, 0.45);

export class App {
  readonly viewer: Viewer;
  // Same orange as the Unity app, 4 pixels at 1080 high, a third as strong where something is in front.
  readonly outline = new SelectionOutline({ width: 4, colour: [1, 0.5, 0], behind: 0.35 });
  readonly sections: Sections;
  readonly display: Display;
  readonly timeline: Timeline;
  readonly lois: Lois;
  readonly filters: Filters;
  readonly annotations: Annotations;
  readonly pictures: Pictures;
  readonly quality: Quality;
  readonly walk: Walk;
  readonly vr: Vr;
  readonly phoneWindow: PhoneWindow;
  building: Building | null = null;
  // What framing, shadows, cuts and walking go by: the parts that ever show.
  readonly bounds = new Box3();
  selected: Part | null = null;
  // Full colour, the white model or the see-through model. Lasts over a model switch.
  appearance: Appearance = 'colour';
  // While on, only the selected part is drawn. It follows the selection, and turns itself off when
  // nothing is selected any more, which brings the whole building back.
  onlySelected = false;
  unsaved = false;
  // While the edit panel's Zekerheid page is open. It lists the classes and colours itself, so the LOIS
  // legend in the corner stays away.
  colouringLois = false;

  // Set by the timeline editor while it previews a period; tints by what happens in it.
  editorTints = new Map<Part, Vector4>();
  // When set, a click on a part goes here instead of selecting it.
  pickHandler: ((part: Part, hit: Intersection) => void) | null = null;
  // Whether LOIS data was changed since opening, so a file that had none only gains it when painted.
  private loisTouched = false;
  private annotationsTouched = false;
  private excavationsTouched = false;
  // The part an open annotation lit up, let go again when it closes.
  private annotationPart: Part | null = null;

  private readonly listeners = new Set<(kind: ChangeKind) => void>();
  private notifyQueued: ChangeKind | null = null;

  constructor(container: HTMLElement) {
    this.viewer = new Viewer(container);
    this.viewer.straightChanged.add(() => this.notify('state'));
    this.viewer.overlays.add((renderer, scene, camera) => this.outline.render(renderer, scene, camera));
    const invalidate = () => this.viewer.invalidate();
    this.sections = new Sections(this.viewer.scene, () => {
      invalidate();
      this.notify('state');
    });
    this.display = new Display(this.sections, invalidate);
    this.timeline = new Timeline(this.display, () => this.notify('state'));
    // A selected part the filters take away cannot stay selected, or "only the selected part" would
    // leave an empty view.
    this.filters = new Filters(
      (part, filtered) => {
        this.display.setFiltered(part, filtered);
        if (filtered && part === this.selected) this.select(null);
      },
      () => {
        invalidate();
        this.notify('state');
      },
    );
    this.lois = new Lois(
      (part, filtered) => this.filters.setLoisFiltered(part, filtered),
      () => {
        invalidate();
        this.notify('state');
      },
    );
    this.annotations = new Annotations(
      this.viewer,
      this.display,
      this.sections,
      this.lois,
      (annotation) => {
        const part = annotation ? this.annotations.highlightPart(annotation) : null;
        if (part) this.select(part);
        else if (this.selected && this.selected === this.annotationPart) this.select(null);
        this.annotationPart = part;
      },
      () => {
        invalidate();
        this.notify('state');
      },
    );
    this.pictures = new Pictures(this);
    this.quality = new Quality(this.viewer);
    this.viewer.addTicker((dt) => this.timeline.update(dt));
    this.walk = new Walk(this);
    this.vr = new Vr(this);
    this.phoneWindow = new PhoneWindow(this);
    this.listenForClicks(container);

    window.addEventListener('beforeunload', (event) => {
      if (!this.unsaved) return;
      event.preventDefault();
      event.returnValue = '';
    });
  }

  onChange(listener: (kind: ChangeKind) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // Collected to one call per frame, so a gliding time does not rebuild text a hundred times.
  notify(kind: ChangeKind) {
    const rank = { state: 0, timeline: 1, model: 2 };
    if (this.notifyQueued === null) {
      this.notifyQueued = kind;
      requestAnimationFrame(() => {
        const k = this.notifyQueued!;
        this.notifyQueued = null;
        for (const l of this.listeners) l(k);
      });
    } else if (rank[kind] > rank[this.notifyQueued]) {
      this.notifyQueued = kind;
    }
  }

  async open(file: StoredFile) {
    const building = await loadBuilding(file);
    await this.vr.stop();
    await this.phoneWindow.stop();
    this.walk.leave();
    if (this.building) this.building.root.removeFromParent();

    this.building = building;
    this.selected = null;
    this.onlySelected = false;
    this.outline.setMeshes([]);
    this.unsaved = false;
    this.editorTints.clear();
    this.viewer.scene.add(building.root);
    this.loisTouched = false;
    this.annotationsTouched = false;
    this.excavationsTouched = false;
    this.annotationPart = null;
    this.display.setBuilding(building);
    this.timeline.prepare(building);
    this.filters.setBuilding(building);
    this.lois.setBuilding(building);
    this.annotations.setBuilding(building);

    // Framing, shadows and cuts go by the parts that ever show, so a ground plane or a reference
    // object that the timeline never shows does not make the building small.
    const bounds = new Box3();
    for (const part of building.parts) {
      if (!this.timeline.isNeverShown(part)) bounds.union(part.bounds);
    }
    if (bounds.isEmpty()) bounds.copy(building.bounds);
    this.bounds.copy(bounds);
    this.viewer.setBounds(bounds);
    this.sections.clearAll();
    void this.sections.prepare(building, bounds);
    void this.display.prepareDrawings(this.timeline.movingParts);
    prepareHitTests(building.parts.flatMap((part) => part.meshes.map((pm) => pm.mesh)));
    this.applyTints();
    this.viewer.resetView(this.frontDirection());
    this.notify('model');
  }

  frontDirection() {
    return sideDirections(this.building?.data.model.frontFacing ?? 180).front;
  }

  // A straight view of one side of the building, or null for the normal view. Sides follow the
  // building's front, like the cuts.
  showSide(side: string | null) {
    this.walk.leave();
    if (!side) {
      this.viewer.leaveStraight();
      return;
    }
    const dirs = sideDirections(this.building?.data.model.frontFacing ?? 180);
    // From straight above, tipped a hair toward the front so the front sits at the bottom of the view.
    const back = side === 'top' ? dirs.top.clone().addScaledVector(dirs.front, 1e-4) : dirs[side as keyof typeof dirs].clone();
    const shown = new Box3();
    for (const part of this.building?.parts ?? []) {
      if (this.display.isShown(part)) shown.union(part.bounds);
    }
    this.viewer.showStraight(side, back, shown);
  }

  // "Terug naar beginstand": the start of the walk while walking, else the three-quarter view.
  goHome() {
    if (this.walk.active) this.walk.toStart();
    else this.viewer.goHome();
  }

  setAppearance(appearance: Appearance) {
    this.appearance = appearance;
    globals.uMVWhiteMode.value = appearance === 'white' ? 1 : 0;
    this.display.setSeeThrough(appearance === 'seeThrough');
    this.viewer.invalidate();
    this.notify('state');
  }

  // With frame, the view also glides to centre the part, as a click on it does in the Unity app, also when
  // it was selected already.
  select(part: Part | null, frame = false) {
    if (frame && part) this.viewer.frame(part.bounds);
    if (this.selected === part) return;
    this.selected = part;
    if (this.onlySelected) {
      if (!part) this.onlySelected = false;
      this.display.showOnly(this.onlySelected ? part : null);
    }
    this.applyTints();
    this.notify('state');
  }

  setOnlySelected(on: boolean) {
    const part = this.selected;
    this.onlySelected = on && part !== null;
    this.display.showOnly(this.onlySelected ? part : null);
    if (this.onlySelected && part) this.viewer.frame(part.bounds);
    this.viewer.invalidate();
    this.notify('state');
  }

  applyTints() {
    const tints = new Map(this.editorTints);
    if (this.selected) tints.set(this.selected, SELECT_TINT);
    this.display.setTints(tints);
    this.outline.setMeshes(this.selected ? this.selected.meshes.map((m) => m.mesh) : []);
    this.viewer.invalidate();
  }

  // After the timeline editor changed the data. Keeps the time on the given period, wherever sorting
  // has put it, and works out drawings for parts that newly take part.
  timelineEdited(keep: Period | null) {
    if (!this.building) return;
    this.unsaved = true;
    const index = keep ? this.timeline.periods.indexOf(keep) : this.timeline.targetIndex;
    this.timeline.prepare(this.building, index >= 0 ? index : undefined);
    void this.display.prepareDrawings(this.timeline.movingParts);
    this.notify('timeline');
  }

  // After the editor changed the LOIS classes or painting.
  loisEdited() {
    this.unsaved = true;
    this.loisTouched = true;
  }

  // "Alles weer laten zien" in the Filter menu, the LOIS classes in the legend included.
  clearFilters() {
    this.lois.showAllClasses();
    this.filters.clear();
  }

  get anyFilterActive(): boolean {
    return this.filters.anyActive || this.lois.anyHidden;
  }

  // After the editor changed the excavation list.
  excavationsEdited() {
    this.unsaved = true;
    this.excavationsTouched = true;
    this.filters.prepare();
  }

  // After the editor added, changed or removed annotations.
  annotationsEdited() {
    this.unsaved = true;
    this.annotationsTouched = true;
    this.annotations.listChanged();
  }

  // The project file with the current data in it, ready to save or download.
  projectBytes(): Uint8Array | null {
    if (!this.building) return null;
    const doc = this.building.doc;
    writeTimeline(doc.json, this.building.data.timeline);
    const lois = this.building.data.lois;
    if (lois && (this.loisTouched || doc.json.extras?.kerkmodel?.lois)) writeLois(doc.json, lois);
    if (this.annotationsTouched) writeAnnotations(doc, this.building.data.annotations);
    if (this.excavationsTouched) writeExcavations(doc.json, this.building.data.excavations);
    return writeGlb(doc);
  }

  private readonly raycaster = new Raycaster();

  private listenForClicks(container: HTMLElement) {
    let down: { x: number; y: number; time: number; id: number } | null = null;

    container.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      down = { x: e.clientX, y: e.clientY, time: performance.now(), id: e.pointerId };
    });
    container.addEventListener('pointerup', (e) => {
      const start = down;
      down = null;
      if (!start || start.id !== e.pointerId || e.button !== 0) return;
      const moved = Math.hypot(e.clientX - start.x, e.clientY - start.y);
      const tolerance = e.pointerType === 'touch' ? TAP_TOLERANCE : CLICK_TOLERANCE;
      if (moved > tolerance || performance.now() - start.time > 500) return;

      const found = this.pickAt(e.clientX, e.clientY);
      if (this.pickHandler) {
        if (found) this.pickHandler(found.part, found.hit);
      } else {
        this.select(found?.part ?? null, true);
      }
    });
  }

  // The nearest part under a point of the window that is really drawn there: not cut away, not hidden,
  // not of a LOIS class the filter leaves out.
  pickAt(clientX: number, clientY: number): { part: Part; hit: Intersection } | null {
    if (!this.building) return null;
    const rect = this.viewer.renderer.domElement.getBoundingClientRect();
    const ndc = new Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.viewer.camera);
    this.raycaster.far = Infinity;
    const meshes: Mesh[] = [];
    for (const part of this.building.parts) {
      if (!this.display.isPickable(part) || !part.object.visible) continue;
      for (const pm of part.meshes) meshes.push(pm.mesh);
    }
    return this.firstHit(this.raycaster, meshes);
  }

  // The meshes of every part drawn solid right now, for walking into and standing on.
  solidMeshes(): Mesh[] {
    const meshes: Mesh[] = [];
    for (const part of this.building?.parts ?? []) {
      if (!this.display.isShown(part) || !part.object.visible) continue;
      for (const pm of part.meshes) meshes.push(pm.mesh);
    }
    return meshes;
  }

  // The nearest hit along a ray that lands on something really drawn there: not cut away and not of a
  // LOIS class the filter leaves out. With nothing cut and no class hidden the first hit of each mesh
  // is enough, which the bounds trees find much faster.
  firstHit(raycaster: Raycaster, meshes: Mesh[]): { part: Part; hit: Intersection } | null {
    const building = this.building;
    if (!building || meshes.length === 0) return null;
    ensureHitTest(meshes);
    const simple = !this.sections.anyCut && !this.lois.anyHidden;
    raycaster.firstHitOnly = simple;
    const hits = raycaster.intersectObjects(meshes, false);
    for (const hit of hits) {
      if (!simple && this.sections.isClipped(hit.point)) continue;
      const part = building.partOf(hit.object);
      if (!part || (!simple && this.lois.hidesHit(part, hit.object as Mesh, hit.faceIndex ?? undefined))) continue;
      return { part, hit };
    }
    return null;
  }
}
