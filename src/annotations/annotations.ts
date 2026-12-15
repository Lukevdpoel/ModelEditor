import { Raycaster, Vector3, type Mesh, type Object3D } from 'three';
import type { Building, Part } from '../model/building';
import type { Display } from '../render/display';
import type { Sections } from '../render/sections';
import type { Viewer } from '../render/viewer';
import type { Lois } from '../lois/lois';
import { ensureHitTest } from '../geometry/raycastIndex';
import { hasContent, type Annotation, type AnnotationPage } from './annotationData';

// Which annotations there are, which one is open and on which page, and where their dots sit on the
// screen, the counterpart of AnnotationController. Only annotations with at least one page that holds
// a picture or a text are listed and numbered.

// How far before the dot the check for the building standing in front of it stops, in metres.
const SURFACE_BIAS = 0.25;
// How often, at most, the dots are tested against the building while the view moves.
const OCCLUSION_INTERVAL = 150;

export class Annotations {
  current: Annotation | null = null;
  page = 0;
  expanded = false;
  markersVisible = true;
  // Goes up whenever the list changes, so interface parts know to rebuild.
  version = 0;
  private building: Building | null = null;
  private sorted: Annotation[] = [];
  private readonly hidden = new Map<Annotation, boolean>();
  private lastOcclusion = 0;
  private readonly raycaster = new Raycaster();

  constructor(
    private readonly viewer: Viewer,
    private readonly display: Display,
    private readonly sections: Sections,
    private readonly lois: Lois,
    private readonly opened: (annotation: Annotation | null) => void,
    private readonly changed: () => void,
  ) {}

  setBuilding(building: Building) {
    this.building = building;
    this.current = null;
    this.page = 0;
    this.expanded = false;
    this.markersVisible = true;
    this.listChanged();
  }

  // Every annotation of the building, also those with no pages yet.
  get all(): Annotation[] {
    return this.building?.data.annotations ?? [];
  }

  get items(): Annotation[] {
    return this.sorted;
  }

  // After annotations were added, changed or removed. Keeps the open one open where it still exists.
  listChanged() {
    this.sorted = sortAnnotations(this.all.filter((a) => a.pages.some(hasContent)));
    if (this.current && !this.sorted.includes(this.current)) this.close();
    this.page = Math.min(this.page, Math.max(0, this.pagesOf(this.current).length - 1));
    this.hidden.clear();
    this.lastOcclusion = 0;
    this.version++;
    this.changed();
  }

  numberOf(annotation: Annotation): number {
    return this.sorted.indexOf(annotation) + 1;
  }

  displayName(annotation: Annotation, fallback: string): string {
    return annotation.name.trim() || fallback;
  }

  pagesOf(annotation: Annotation | null): AnnotationPage[] {
    return annotation ? annotation.pages.filter(hasContent) : [];
  }

  get currentPage(): AnnotationPage | null {
    return this.pagesOf(this.current)[this.page] ?? null;
  }

  open(annotation: Annotation) {
    this.current = annotation;
    this.page = 0;
    this.expanded = false;
    this.markersVisible = true;
    this.opened(annotation);
    this.changed();
  }

  // Opens it, or closes it when it is the open one.
  toggle(annotation: Annotation) {
    if (this.current === annotation) this.close();
    else this.open(annotation);
  }

  close() {
    if (!this.current) return;
    this.current = null;
    this.page = 0;
    this.expanded = false;
    this.opened(null);
    this.changed();
  }

  step(direction: number) {
    const count = this.pagesOf(this.current).length;
    if (count <= 1) return;
    this.page = (this.page + direction + count) % count;
    this.changed();
  }

  toggleExpanded() {
    this.expanded = !this.expanded;
    this.changed();
  }

  setMarkersVisible(on: boolean) {
    this.markersVisible = on;
    if (!on) this.close();
    this.changed();
  }

  // The node the dot sits on, or null.
  hostObject(annotation: Annotation): Object3D | null {
    return annotation.node !== null ? this.building?.nodeObjects[annotation.node] ?? null : null;
  }

  // The part that lights up when it opens.
  highlightPart(annotation: Annotation): Part | null {
    const building = this.building;
    if (!building) return null;
    const node = annotation.highlight ?? annotation.node;
    if (node === null) return null;
    return building.partByNode.get(node) ?? building.partsBelow(node)[0] ?? null;
  }

  worldPoint(annotation: Annotation, out = new Vector3()): Vector3 {
    out.fromArray(annotation.point);
    const host = this.hostObject(annotation);
    if (host) host.localToWorld(out);
    else if (this.building) this.building.root.localToWorld(out);
    return out;
  }

  // Where the dot is in the window, or null when it cannot be seen: its part is not there, it is cut
  // away, it is behind the camera, or the building stands in front of it.
  screenPoint(annotation: Annotation, ignoreObstacles: boolean): { x: number; y: number } | null {
    if (!this.hostShown(annotation)) return null;
    const world = this.worldPoint(annotation);
    if (this.sections.isClipped(world)) return null;

    const camera = this.viewer.camera;
    const view = world.clone().applyMatrix4(camera.matrixWorldInverse);
    if (view.z >= 0) return null;
    const ndc = world.clone().project(camera);
    const rect = this.viewer.renderer.domElement.getBoundingClientRect();
    const x = rect.left + ((ndc.x + 1) / 2) * rect.width;
    const y = rect.top + ((1 - ndc.y) / 2) * rect.height;

    if (!ignoreObstacles && annotation.hideWhenBehindModel && this.hidden.get(annotation)) return null;
    return { x, y };
  }

  // Tests every dot against the building, at most every so often while the view moves. Returns
  // whether it ran.
  updateOcclusion(force = false): boolean {
    const now = performance.now();
    if (!force && now - this.lastOcclusion < OCCLUSION_INTERVAL) return false;
    this.lastOcclusion = now;
    const meshes = this.obstacles();
    ensureHitTest(meshes);
    for (const annotation of this.sorted) {
      this.hidden.set(annotation, annotation.hideWhenBehindModel && this.obscured(annotation, meshes));
    }
    return true;
  }

  private hostShown(annotation: Annotation): boolean {
    const host = this.hostObject(annotation);
    if (!host) return true;
    for (let o: Object3D | null = host; o; o = o.parent) if (!o.visible) return false;
    const part = this.building?.partByNode.get(annotation.node!);
    if (part && !this.display.isShown(part)) return false;
    return true;
  }

  private obstacles(): Mesh[] {
    const meshes: Mesh[] = [];
    for (const part of this.building?.parts ?? []) {
      if (!this.display.isShown(part) || !part.object.visible) continue;
      for (const pm of part.meshes) if (pm.mesh.material === pm.solid) meshes.push(pm.mesh);
    }
    return meshes;
  }

  private obscured(annotation: Annotation, meshes: Mesh[]): boolean {
    const world = this.worldPoint(annotation);
    const origin = this.viewer.eyeFor(world);
    const delta = world.clone().sub(origin);
    const distance = delta.length();
    const reach = distance - SURFACE_BIAS;
    if (reach <= 0.001) return false;
    this.raycaster.set(origin, delta.divideScalar(distance));
    this.raycaster.far = reach;
    for (const hit of this.raycaster.intersectObjects(meshes, false)) {
      if (this.sections.isClipped(hit.point)) continue;
      const part = this.building!.partOf(hit.object);
      if (part && this.lois.hidesHit(part, hit.object as Mesh, hit.faceIndex ?? undefined)) continue;
      return true;
    }
    return false;
  }
}

export function sortAnnotations(list: Annotation[]): Annotation[] {
  return [...list].sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'nl', { sensitivity: 'base' }));
}
