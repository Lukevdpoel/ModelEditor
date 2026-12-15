import { BufferAttribute, BufferGeometry, Mesh, Vector4 } from 'three';
import type { Building, Part } from '../model/building';
import { edgesOf } from '../geometry/workerPool';
import { DEFAULT_CREASE_ANGLE } from '../geometry/edgeDrawing';
import { lineMaterial } from './lineMaterial';
import { seeThroughMaterial } from './materials';
import type { Sections } from './sections';
import type { TimelineOutput } from '../timeline/timeline';

// The one place that decides how each part is drawn, the counterpart of VisibilityController. A part is
// drawn solid when it is there at the current time, not filtered out and not hidden by hand: three
// separate sets, so showing everything again never brings back what is not built yet. The timeline editor can show absent parts
// see-through instead, so they can still be clicked, and tints parts by what happens to them.
// Construction drawings show while a part is on its way up or down, or over everything with the overlay.

const DRAWING_ORDER = 3;

export class Display implements TimelineOutput {
  private building: Building | null = null;
  private readonly present = new Map<Part, boolean>();
  private readonly changing = new Set<Part>();
  // Switched off by the LOIS filter: none of the classes the part holds is shown.
  private readonly filtered = new Set<Part>();
  // Hidden by hand, by "only the selected part".
  private readonly hidden = new Set<Part>();
  private readonly tints = new Map<Part, Vector4>();
  private ghostAbsent = false;
  private seeThrough = false;
  private overlay = false;
  private drawingsFor = new Set<Part>();
  private drawingRun = 0;

  constructor(private readonly sections: Sections, private readonly changed: () => void) {}

  get drawingOverlay(): boolean {
    return this.overlay;
  }

  setBuilding(building: Building) {
    this.building = building;
    this.present.clear();
    this.changing.clear();
    this.filtered.clear();
    this.hidden.clear();
    this.tints.clear();
    this.drawingsFor = new Set();
    this.drawingRun++;
    if (this.seeThrough) this.applyAll();
  }

  // The see-through model: every part that is there drawn faintly, casting no shadow, with no filled
  // cuts, so what is inside shows through the walls.
  setSeeThrough(on: boolean) {
    if (this.seeThrough === on) return;
    this.seeThrough = on;
    this.applyAll();
  }

  isPresent(part: Part): boolean {
    return this.present.get(part) ?? true;
  }

  // Whether clicking can land on this part: drawn solid, or see-through in the editor.
  isPickable(part: Part): boolean {
    return !this.filtered.has(part) && !this.hidden.has(part) && (this.isPresent(part) || this.ghostAbsent);
  }

  // Drawn in full: there at the current time, not filtered out, not hidden by hand.
  isShown(part: Part): boolean {
    return this.isPresent(part) && !this.filtered.has(part) && !this.hidden.has(part);
  }

  // Hides every part but this one by hand, or shows them all again for null.
  showOnly(only: Part | null) {
    if (!this.building) return;
    for (const part of this.building.parts) {
      const hide = only !== null && part !== only;
      if (this.hidden.has(part) === hide) continue;
      if (hide) this.hidden.add(part);
      else this.hidden.delete(part);
      this.apply(part);
    }
  }

  isFiltered(part: Part): boolean {
    return this.filtered.has(part);
  }

  setFiltered(part: Part, filtered: boolean) {
    if (this.filtered.has(part) === filtered) return;
    if (filtered) this.filtered.add(part);
    else this.filtered.delete(part);
    this.apply(part);
  }

  setPresent(part: Part, present: boolean) {
    if (this.isPresent(part) === present) return;
    this.present.set(part, present);
    this.apply(part);
  }

  setChanging(part: Part, changing: boolean) {
    if (this.changing.has(part) === changing) return;
    if (changing) this.changing.add(part);
    else this.changing.delete(part);
    this.apply(part);
  }

  setGhostAbsent(on: boolean) {
    if (this.ghostAbsent === on) return;
    this.ghostAbsent = on;
    this.applyAll();
  }

  setTints(tints: Map<Part, Vector4>) {
    this.tints.clear();
    for (const [part, tint] of tints) this.tints.set(part, tint);
    if (this.building) {
      for (const part of this.building.parts) {
        part.uniforms.uTint.value.copy(this.tints.get(part) ?? ZERO);
      }
    }
    this.changed();
  }

  setDrawingOverlay(on: boolean) {
    if (this.overlay === on) return;
    this.overlay = on;
    if (on && this.building) void this.prepareDrawings(this.building.parts);
    this.applyAll();
  }

  applyAll() {
    if (!this.building) return;
    for (const part of this.building.parts) this.apply(part);
    this.changed();
  }

  private apply(part: Part) {
    const off = this.filtered.has(part) || this.hidden.has(part);
    const present = this.isPresent(part) && !off;
    const ghost = !this.isPresent(part) && !off && this.ghostAbsent;
    const counting = this.sections.counting;
    const drawing = present && (this.changing.has(part) || this.overlay);

    for (const pm of part.meshes) {
      let shown = pm.solid;
      if (this.seeThrough) shown = pm.seeThrough ??= seeThroughMaterial(pm.solid, part.uniforms);
      const material = ghost ? pm.ghost : shown;
      if (pm.mesh.material !== material) pm.mesh.material = material;
      shown.visible = present;
      const solid = present && !this.seeThrough;
      pm.mesh.castShadow = solid;
      for (const c of pm.count) c.visible = counting && solid;
      if (pm.drawing) pm.drawing.visible = drawing;
    }
    this.changed();
  }

  // Works out the construction drawing of these parts in the workers. Until a drawing is ready its part
  // still rises, just without lines.
  async prepareDrawings(parts: Part[]) {
    const run = this.drawingRun;
    const todo = parts.filter((p) => !this.drawingsFor.has(p));
    for (const p of todo) this.drawingsFor.add(p);

    const byGeometry = new Map<BufferGeometry, Promise<BufferGeometry | null>>();
    await Promise.all(
      todo.flatMap((part) =>
        part.meshes.map(async (pm) => {
          let lines = byGeometry.get(pm.mesh.geometry);
          if (!lines) {
            lines = lineGeometry(pm.mesh.geometry);
            byGeometry.set(pm.mesh.geometry, lines);
          }
          const geometry = await lines;
          if (!geometry || run !== this.drawingRun || pm.drawing) return;
          const drawing = new Mesh(geometry, lineMaterial(part.reveal));
          drawing.renderOrder = DRAWING_ORDER;
          drawing.castShadow = false;
          drawing.receiveShadow = false;
          drawing.visible = false;
          pm.mesh.add(drawing);
          pm.drawing = drawing;
          this.apply(part);
        }),
      ),
    );
  }
}

const ZERO = new Vector4(0, 0, 0, 0);

async function lineGeometry(geometry: BufferGeometry): Promise<BufferGeometry | null> {
  const position = geometry.getAttribute('position');
  if (!position) return null;
  const positions = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i++) {
    positions[i * 3] = position.getX(i);
    positions[i * 3 + 1] = position.getY(i);
    positions[i * 3 + 2] = position.getZ(i);
  }
  const index = geometry.getIndex();
  const indices = index
    ? Uint32Array.from(index.array as ArrayLike<number>)
    : Uint32Array.from({ length: position.count }, (_, i) => i);

  try {
    const lines = await edgesOf(positions, indices, DEFAULT_CREASE_ANGLE);
    if (!lines) return null;
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(lines.positions, 3));
    g.setAttribute('other', new BufferAttribute(lines.other, 4));
    g.setAttribute('extra', new BufferAttribute(lines.extra, 2));
    g.setIndex(new BufferAttribute(lines.indices, 1));
    g.computeBoundingSphere();
    return g;
  } catch (error) {
    console.warn('Could not work out the construction drawing of a mesh', error);
    return null;
  }
}
