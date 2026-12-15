import { BufferAttribute, Color, LinearSRGBColorSpace, type Mesh } from 'three';
import { triangleCountOf, type Building, type Part, type PartMesh } from '../model/building';
import { globals } from '../render/globals';
import { CLASS_COLOURS, CLASS_COUNT, emptyLois, type LoisData } from './loisData';

// Colours the building by LOIS class and filters by class, the counterpart of LoisController and the
// LOIS half of FilterController. Walking up from a part, the nearest listed node decides its class, and
// a node listed in several classes counts in the highest. Faces painted with a class override the part's
// own class. The legend's checkboxes hide classes: a part is switched off when none of the classes it
// holds is shown, and faces of hidden classes are left out by the shader.

const ALL_CLASSES = (1 << (CLASS_COUNT + 1)) - 1;

export class Lois {
  private building: Building | null = null;
  private showingNow = false;
  private readonly shown = [true, true, true, true, true, true];
  private readonly objectClass = new Map<Part, number>();
  private readonly classMask = new Map<Part, number>();
  // Meshes whose geometry was copied without shared vertices, so each face can hold its own class.
  private readonly ownGeometry = new WeakSet<Mesh>();

  constructor(
    private readonly setFiltered: (part: Part, filtered: boolean) => void,
    private readonly changed: () => void,
  ) {}

  get data(): LoisData | null {
    return this.building?.data.lois ?? null;
  }

  get has(): boolean {
    return this.data !== null;
  }

  get showing(): boolean {
    return this.showingNow && this.has;
  }

  setBuilding(building: Building) {
    this.building = building;
    this.objectClass.clear();
    this.classMask.clear();
    this.shown.fill(true);
    this.showingNow = building.data.lois?.showInApp ?? false;
    this.prepare();
  }

  // The editor calls this before painting a building that has no LOIS data yet.
  ensureData(): LoisData | null {
    const building = this.building;
    if (!building) return null;
    building.data.lois ??= emptyLois();
    return building.data.lois;
  }

  // Works out every part's class and puts the painted faces on the meshes. After loading, undo, and
  // changes to the class lists.
  prepare() {
    const building = this.building;
    if (!building) return;
    const data = this.data;

    const listed = new Map<number, number>();
    if (data) {
      data.classes.forEach((c, i) => {
        for (const node of c.nodes) listed.set(node, Math.max(listed.get(node) ?? 0, i + 1));
      });
    }

    for (const part of building.parts) {
      let c = 0;
      for (let n = part.node; n >= 0; n = building.nodeParent[n]) {
        const found = listed.get(n);
        if (found !== undefined) {
          c = found;
          break;
        }
      }
      this.objectClass.set(part, c);
      part.uniforms.uLoisClass.value = c;
      this.applyFaces(part);
    }
    this.push();
  }

  setShowing(on: boolean) {
    if (this.showingNow === on) return;
    this.showingNow = on;
    // The class checkboxes fold away with the colours, so nothing may stay hidden behind them.
    if (!on) this.shown.fill(true);
    this.push();
  }

  // Whether the legend leaves any class out right now.
  get anyHidden(): boolean {
    return this.showing && this.shown.some((s) => !s);
  }

  showAllClasses() {
    if (this.shown.every((s) => s)) return;
    this.shown.fill(true);
    this.push();
  }

  isShown(c: number): boolean {
    return this.shown[c] ?? true;
  }

  setShown(c: number, on: boolean) {
    if (c < 0 || c > CLASS_COUNT || this.shown[c] === on) return;
    this.shown[c] = on;
    this.push();
  }

  // The CSS colour a class gives the building, 0 being unclassified.
  colour(c: number): string {
    if (c >= 1 && c <= CLASS_COUNT) return CLASS_COLOURS[c - 1];
    const u = this.data?.unclassifiedColour ?? [0.6, 0.6, 0.6];
    return '#' + new Color().setRGB(u[0], u[1], u[2], LinearSRGBColorSpace).getHexString();
  }

  classOfPart(part: Part): number {
    return this.objectClass.get(part) ?? 0;
  }

  // Whether a hit on this face lands on something the filter has left out, so picking passes through it.
  hidesHit(part: Part, mesh: Mesh, faceIndex: number | undefined): boolean {
    if (!this.showing || this.shown.every((s) => s)) return false;
    let c = this.objectClass.get(part) ?? 0;
    const faces = this.data?.facePaint.get(part.node);
    if (faces && faceIndex !== undefined) {
      const painted = faces[this.faceOffset(part, mesh) + faceIndex] ?? 0;
      if (painted > 0) c = painted;
    }
    return !this.shown[c];
  }

  // Where a mesh's faces start in its part's list of painted faces: the primitives follow each other.
  faceOffset(part: Part, mesh: Mesh): number {
    let offset = 0;
    for (const pm of part.meshes) {
      if (pm.mesh === mesh) return offset;
      offset += triangleCountOf(pm.mesh.geometry);
    }
    return offset;
  }

  faceCount(part: Part): number {
    let total = 0;
    for (const pm of part.meshes) total += triangleCountOf(pm.mesh.geometry);
    return total;
  }

  // The painted faces of a part, made when missing.
  facesFor(part: Part): Uint8Array {
    const data = this.ensureData()!;
    let faces = data.facePaint.get(part.node);
    if (!faces) {
      faces = new Uint8Array(this.faceCount(part));
      data.facePaint.set(part.node, faces);
    }
    return faces;
  }

  // After the faces of a part were painted: onto the meshes, and into the filter.
  facesChanged(part: Part) {
    this.applyFaces(part);
    this.push();
  }

  private applyFaces(part: Part) {
    const faces = this.data?.facePaint.get(part.node);
    let offset = 0;
    for (const pm of part.meshes) {
      const count = triangleCountOf(pm.mesh.geometry);
      let any = false;
      if (faces) for (let f = 0; f < count && !any; f++) any = faces[offset + f] !== 0;
      if (any) this.ensureOwnGeometry(pm);
      if (this.ownGeometry.has(pm.mesh)) {
        const attribute = pm.mesh.geometry.getAttribute('loisFace') as BufferAttribute;
        const array = attribute.array as Float32Array;
        for (let f = 0; f < count; f++) {
          const c = faces ? faces[offset + f] : 0;
          array[f * 3] = c;
          array[f * 3 + 1] = c;
          array[f * 3 + 2] = c;
        }
        attribute.needsUpdate = true;
      }
      offset += count;
    }

    let mask = 1 << (this.objectClass.get(part) ?? 0);
    if (faces) {
      const own = this.objectClass.get(part) ?? 0;
      for (let i = 0; i < faces.length; i++) mask |= 1 << (faces[i] > 0 ? faces[i] : own);
    }
    this.classMask.set(part, mask);
  }

  // Shared vertices hold one class for every face that meets there, so a painted mesh gets a copy with
  // three vertices per face, in the same face order, which is the order the painting counts in.
  private ensureOwnGeometry(pm: PartMesh) {
    if (this.ownGeometry.has(pm.mesh)) return;
    const source = pm.mesh.geometry;
    const copy = source.index ? source.toNonIndexed() : source.clone();
    copy.setAttribute('loisFace', new BufferAttribute(new Float32Array(copy.getAttribute('position').count), 1));
    copy.computeBoundingSphere();
    copy.computeBoundingBox();
    pm.mesh.geometry = copy;
    this.ownGeometry.add(pm.mesh);
  }

  // The shader values, and which parts the filter switches off.
  private push() {
    const showing = this.showing;
    globals.uMVLoisMode.value = showing ? 1 : 0;
    const colours = globals.uMVLoisColors.value;
    for (let c = 0; c <= CLASS_COUNT; c++) colours[c].set(this.colour(c));

    let shownMask = 0;
    this.shown.forEach((s, i) => {
      if (s) shownMask |= 1 << i;
    });
    globals.uMVLoisHidden.value = showing ? ALL_CLASSES & ~shownMask : 0;

    if (this.building) {
      for (const part of this.building.parts) {
        const mask = this.classMask.get(part) ?? 1;
        this.setFiltered(part, showing && (mask & shownMask) === 0);
      }
    }
    this.changed();
  }
}
