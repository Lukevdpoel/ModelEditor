import type { Building, Part } from '../model/building';

// The Filter menu, the counterpart of the excavation and material half of FilterController. A part is
// drawn when the LOIS legend keeps one of its classes (worked out by Lois, which reports here) and,
// while "only excavations" is on, it is an excavation find. Walking up from a part, any node on the
// excavation list makes it one. The result goes to the display as one reason of its own, so it never
// fights the time or "only the selected part". Settings carry over to the next building.
//
// Material types are offered in the menu but do nothing yet: the model has no material types.

export class Filters {
  private building: Building | null = null;
  private readonly excavationParts = new Set<Part>();
  private readonly loisOff = new Set<Part>();
  private only = false;
  private materialShown: boolean[] = [];

  constructor(
    private readonly setFiltered: (part: Part, filtered: boolean) => void,
    private readonly changed: () => void,
  ) {}

  setBuilding(building: Building) {
    this.building = building;
    this.loisOff.clear();
    const count = building.data.materialTypes.length;
    this.materialShown = Array.from({ length: count }, (_, i) => this.materialShown[i] ?? true);
    this.prepare();
  }

  // After loading and after the excavation list was edited.
  prepare() {
    const building = this.building;
    this.excavationParts.clear();
    if (!building) return;
    const listed = new Set(building.data.excavations);
    if (listed.size > 0) {
      for (const part of building.parts) {
        if (this.listedAbove(part) !== null) this.excavationParts.add(part);
      }
    }
    this.applyAll();
  }

  // The node on the excavation list that makes this part one, or null.
  listedAbove(part: Part): number | null {
    const building = this.building;
    if (!building) return null;
    const listed = building.data.excavations;
    for (let n = part.node; n >= 0; n = building.nodeParent[n]) {
      if (listed.includes(n)) return n;
    }
    return null;
  }

  isExcavation(part: Part): boolean {
    return this.excavationParts.has(part);
  }

  get hasExcavations(): boolean {
    return this.excavationParts.size > 0;
  }

  get excavationsOnly(): boolean {
    return this.only && this.hasExcavations;
  }

  setExcavationsOnly(on: boolean) {
    on = on && this.hasExcavations;
    if (this.only === on) return;
    this.only = on;
    this.applyAll();
  }

  get materialNames(): string[] {
    return this.building?.data.materialTypes ?? [];
  }

  isMaterialShown(index: number): boolean {
    return this.materialShown[index] ?? true;
  }

  // Kept only so the checkbox remembers its state. Nothing is filtered by material yet.
  setMaterialShown(index: number, shown: boolean) {
    if (index < 0 || index >= this.materialShown.length || this.materialShown[index] === shown) return;
    this.materialShown[index] = shown;
    this.changed();
  }

  get anyActive(): boolean {
    return this.excavationsOnly || this.materialShown.some((s) => !s);
  }

  // "Alles weer laten zien". The LOIS classes are cleared by the caller, since Lois owns them.
  clear() {
    this.materialShown.fill(true);
    this.only = false;
    this.applyAll();
  }

  // From Lois: whether the legend leaves out every class this part holds.
  setLoisFiltered(part: Part, off: boolean) {
    if (this.loisOff.has(part) === off) return;
    if (off) this.loisOff.add(part);
    else this.loisOff.delete(part);
    this.apply(part);
  }

  private apply(part: Part) {
    const off = this.loisOff.has(part) || (this.excavationsOnly && !this.excavationParts.has(part));
    this.setFiltered(part, off);
  }

  private applyAll() {
    if (this.building) for (const part of this.building.parts) this.apply(part);
    this.changed();
  }
}
