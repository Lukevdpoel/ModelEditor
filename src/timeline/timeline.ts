import type { Building, Part } from '../model/building';
import type { Period, TimelineData } from '../project/projectData';

// Port of TimelineController's logic. Time runs from 0 (the oldest period) to the number of periods
// minus one. Between two whole numbers everything built in the later period is on its way up: first its
// construction drawing draws itself in from the bottom, then the solid rises through it behind a
// glowing front. Parts taken down play the same backwards.

const NEVER = Number.MAX_SAFE_INTEGER;

interface Span {
  built: number;
  removed: number;
}

interface Entry {
  part: Part;
  spans: Span[];
  never: boolean;
  state: number;
}

export interface TimelineOutput {
  // Whether a part is there at all at the current time.
  setPresent(part: Part, present: boolean): void;
  // Whether a part is on its way up or down, so its drawing shows.
  setChanging(part: Part, changing: boolean): void;
  readonly drawingOverlay: boolean;
}

export class Timeline {
  secondsPerStep = 2.5;
  longestJump = 5;
  frontStrength = 0.8;
  frontBand = 0.8;
  frontRoughness = 1.5;

  periods: Period[] = [];
  private data: TimelineData | null = null;
  private building: Building | null = null;
  private entries: Entry[] = [];
  private readonly neverShown = new Set<Part>();
  private keyPeriods: number[] = [];
  private buildRange: [number, number][] = [];
  private removeRange: [number, number][] = [];
  private advanced = false;
  private startIndex = 0;

  time = 0;
  private target = 0;
  private speed = 0;
  gliding = false;

  constructor(private readonly output: TimelineOutput, private readonly changed: () => void) {}

  get hasTimeline(): boolean {
    return this.periods.length >= 2;
  }

  get targetIndex(): number {
    const at = this.gliding ? this.target : this.time;
    return clamp(Math.round(at), 0, Math.max(0, this.periods.length - 1));
  }

  get currentIndex(): number {
    return clamp(Math.round(this.time), 0, Math.max(0, this.periods.length - 1));
  }

  // True when some periods, but not all, are ticked for the simple timeline.
  get canSimplify(): boolean {
    return this.hasTimeline && this.keyPeriods.length >= 2 && this.keyPeriods.length < this.periods.length;
  }

  get isAdvanced(): boolean {
    return this.advanced;
  }

  private get simple(): boolean {
    return !this.advanced && this.canSimplify;
  }

  get shownCount(): number {
    return this.simple ? this.keyPeriods.length : this.periods.length;
  }

  shownPeriod(slot: number): number {
    if (!this.simple) return clamp(slot, 0, Math.max(0, this.periods.length - 1));
    return this.keyPeriods[clamp(slot, 0, this.keyPeriods.length - 1)];
  }

  slotOf(index: number): number {
    if (!this.simple) return clamp(index, 0, Math.max(0, this.periods.length - 1));
    let best = 0;
    for (let s = 1; s < this.keyPeriods.length; s++) {
      if (Math.abs(this.keyPeriods[s] - index) <= Math.abs(this.keyPeriods[best] - index)) best = s;
    }
    return best;
  }

  setAdvanced(on: boolean) {
    if (this.advanced === on) return;
    this.advanced = on;
    if (this.simple) {
      const nearest = this.shownPeriod(this.slotOf(this.targetIndex));
      if (nearest !== this.targetIndex) this.glideTo(nearest);
    }
    this.changed();
  }

  private get startShown(): number {
    return this.simple ? this.shownPeriod(this.slotOf(this.startIndex)) : this.startIndex;
  }

  isNeverShown(part: Part): boolean {
    return this.neverShown.has(part);
  }

  yearLabel(index: number): string {
    const p = this.periods[index];
    if (!p) return '';
    const text = p.yearText.trim();
    if (text) return text;
    return p.year === 0 ? `Periode ${index + 1}` : String(p.year);
  }

  displayName(index: number): string {
    const p = this.periods[index];
    if (!p) return '';
    return p.name.trim() || this.yearLabel(index);
  }

  // Called on every model switch, and by the timeline editor after every change. keepIndex puts the
  // time straight on that period instead of the start period.
  prepare(building: Building, keepIndex?: number) {
    this.building = building;
    this.data = building.data.timeline;
    this.periods = this.data ? this.data.periods : [];
    this.entries = [];
    this.neverShown.clear();
    this.keyPeriods = [];
    this.gliding = false;

    for (const part of building.parts) {
      this.output.setChanging(part, false);
      this.output.setPresent(part, true);
      resetPart(part);
    }

    if (!this.hasTimeline) {
      this.time = 0;
      this.target = 0;
      this.changed();
      return;
    }

    this.periods.forEach((p, i) => {
      if (p.inSimpleTimeline) this.keyPeriods.push(i);
    });

    const slotBuilt = new Map<number, number[]>();
    const slotRemoved = new Map<number, number[]>();
    this.periods.forEach((p, i) => {
      addSlots(p.built, i, slotBuilt);
      addSlots(p.removed, i, slotRemoved);
    });

    const markers = new Map<number, { builtYear: number; removedYear: number }>();
    for (const m of building.data.periodMarkers) markers.set(m.node, m);

    const unslotted: Part[] = [];
    for (const part of building.parts) {
      const resolved = resolve(this.periods, building, part.node, slotBuilt, slotRemoved, markers);
      if (!resolved) {
        unslotted.push(part);
        continue;
      }
      const spans = makeSpans(resolved.built, resolved.removed);
      if (spans.length === 1 && spans[0].built === 0 && spans[0].removed === NEVER) continue;
      this.entries.push({ part, spans, never: false, state: -1 });
    }

    // Only once something in this building is slotted, so an empty timeline still shows the whole
    // building rather than nothing at all.
    const onlySlotted = !!this.data && this.data.onlySlottedParts && unslotted.length < building.parts.length;
    if (onlySlotted) {
      for (const part of unslotted) {
        this.entries.push({ part, spans: [], never: true, state: -1 });
        this.neverShown.add(part);
      }
    }

    this.measureRanges();

    const start = this.data ? this.data.startPeriod : -1;
    this.startIndex = start < 0 || start >= this.periods.length ? this.periods.length - 1 : start;
    this.time = keepIndex !== undefined ? clamp(keepIndex, 0, this.periods.length - 1) : this.startShown;
    this.target = this.time;

    this.apply(true);
    this.changed();
  }

  // The parts that take part in the timeline at all, for the construction drawings.
  get movingParts(): Part[] {
    return this.entries.filter((e) => !e.never).map((e) => e.part);
  }

  // Everything that goes up in the same period rises behind one front, so a new aisle reads as one
  // piece of work rather than every part filling up at its own pace.
  private measureRanges() {
    this.buildRange = this.periods.map(() => [Infinity, -Infinity] as [number, number]);
    this.removeRange = this.periods.map(() => [Infinity, -Infinity] as [number, number]);
    for (const entry of this.entries) {
      if (entry.never) continue;
      const b = entry.part.bounds;
      for (const span of entry.spans) {
        grow(this.buildRange[span.built], b.min.y, b.max.y);
        if (span.removed !== NEVER) grow(this.removeRange[span.removed], b.min.y, b.max.y);
      }
    }
  }

  // Glides from wherever the time is now, so dragging back and forth turns the glide around midway.
  goTo(index: number) {
    if (!this.hasTimeline) return;
    this.glideTo(index);
    this.changed();
  }

  jumpTo(index: number) {
    if (!this.hasTimeline) return;
    this.gliding = false;
    this.time = clamp(index, 0, this.periods.length - 1);
    this.target = this.time;
    this.apply(false);
    this.changed();
  }

  resetToStart() {
    this.jumpTo(this.startShown);
  }

  private glideTo(index: number) {
    this.target = clamp(index, 0, this.periods.length - 1);
    const distance = Math.abs(this.target - this.time);
    const duration = Math.min(distance * this.secondsPerStep, Math.max(this.secondsPerStep, this.longestJump));
    this.speed = duration > 0.0001 ? distance / duration : Number.MAX_VALUE;
    this.gliding = distance > 0.0001;
  }

  // Returns true while the time is still moving.
  update(dt: number): boolean {
    if (!this.gliding) return false;
    const step = this.speed * dt;
    this.time = Math.abs(this.target - this.time) <= step ? this.target : this.time + Math.sign(this.target - this.time) * step;
    if (Math.abs(this.time - this.target) <= 0.0001) {
      this.time = this.target;
      this.gliding = false;
    }
    this.apply(false);
    this.changed();
    return this.gliding;
  }

  // 0 = not there, 1 = standing, in between = on its way up or down.
  private stateAt(entry: Entry): { state: number; range: [number, number] } {
    if (entry.never) return { state: 0, range: [0, 0] };
    for (const span of entry.spans) {
      const up = span.built === 0 ? 1 : clamp01(this.time - (span.built - 1));
      const down = span.removed === NEVER ? 0 : clamp01(this.time - (span.removed - 1));
      const state = up - down;
      if (state <= 0) continue;
      return { state, range: down > 0 ? this.removeRange[span.removed] : this.buildRange[span.built] };
    }
    return { state: 0, range: [0, 0] };
  }

  apply(force: boolean) {
    for (const entry of this.entries) {
      const { state, range } = this.stateAt(entry);
      if (!force && Math.abs(state - entry.state) < 1e-6) continue;
      entry.state = state;

      this.output.setPresent(entry.part, state > 0.0001);
      if (state <= 0.0001 || state >= 0.9999) {
        resetPart(entry.part);
        this.output.setChanging(entry.part, false);
        continue;
      }
      this.show(entry.part, state, range);
      this.output.setChanging(entry.part, true);
    }
  }

  private show(part: Part, state: number, range: [number, number]) {
    const draw = clamp01(state / 0.5);
    const fill = clamp01((state - 0.4) / 0.6);
    const lineAlpha = this.output.drawingOverlay ? 1 : 1 - clamp01((state - 0.8) / 0.2);

    const reach = this.frontBand + this.frontRoughness;
    const front = range[0] - reach + (range[1] + reach - (range[0] - reach)) * fill;
    const glow = this.frontStrength * (1 - clamp01((fill - 0.85) / 0.15));
    part.uniforms.uBuildFill.value.set(front, Math.max(0.01, this.frontBand), glow, this.frontRoughness);
    part.reveal.value.set(draw, lineAlpha, range[0], range[1]);
  }

  // Which periods a part is built and removed in, by the same rules the app uses, for the editor.
  spansOf(part: Part): { built: number; removed: number | null }[] {
    const entry = this.entries.find((e) => e.part === part);
    if (!entry) return this.neverShown.has(part) ? [] : [{ built: 0, removed: null }];
    return entry.spans.map((s) => ({ built: s.built, removed: s.removed === NEVER ? null : s.removed }));
  }
}

function resetPart(part: Part) {
  part.uniforms.uBuildFill.value.set(0, 0, 0, 0);
  part.reveal.value.set(1, 1, 0, 1);
}

function addSlots(nodes: number[], index: number, into: Map<number, number[]>) {
  for (const node of nodes) {
    let list = into.get(node);
    if (!list) {
      list = [];
      into.set(node, list);
    }
    if (!list.includes(index)) list.push(index);
  }
}

// Walks up from the part. The nearest node with built slots decides when it is built and, separately,
// the nearest node with removed slots decides when it goes. The nearest period marker fills in
// whichever is still open and ends the walk. Null when nothing above the part says anything about it.
function resolve(
  periods: Period[],
  building: Building,
  start: number,
  slotBuilt: Map<number, number[]>,
  slotRemoved: Map<number, number[]>,
  markers: Map<number, { builtYear: number; removedYear: number }>,
): { built: number[]; removed: number[] } | null {
  const built: number[] = [];
  const removed: number[] = [];
  let builtDecided = false;
  let removedDecided = false;

  for (let n = start; n >= 0; n = building.nodeParent[n]) {
    const b = slotBuilt.get(n);
    if (!builtDecided && b) {
      built.push(...b);
      builtDecided = true;
    }
    const r = slotRemoved.get(n);
    if (!removedDecided && r) {
      removed.push(...r);
      removedDecided = true;
    }

    const marker = markers.get(n);
    if (marker) {
      if (!builtDecided) {
        const index = indexAtOrAfter(periods, marker.builtYear);
        built.push(index < 0 ? periods.length - 1 : index);
        builtDecided = true;
      }
      if (!removedDecided) {
        if (marker.removedYear !== 0) {
          const index = indexAtOrAfter(periods, marker.removedYear);
          if (index >= 0) removed.push(index);
        }
        removedDecided = true;
      }
      break;
    }

    if (builtDecided && removedDecided) break;
  }

  return builtDecided || removedDecided ? { built, removed } : null;
}

// Turns the periods a part is built and removed in into the stretches it stands. Read in order:
// building something that stands, or removing something that is gone, changes nothing. Built and
// removed in the same period counts as built when it was gone and as nothing when it stood. A part never
// built stands from the start.
function makeSpans(built: number[], removed: number[]): Span[] {
  const spans: Span[] = [];
  built.sort((a, b) => a - b);
  removed.sort((a, b) => a - b);

  let standing = built.length === 0;
  let since = 0;
  let b = 0;
  let r = 0;
  while (b < built.length || r < removed.length) {
    const index = b < built.length && (r >= removed.length || built[b] <= removed[r]) ? built[b] : removed[r];
    let builds = false;
    let removes = false;
    while (b < built.length && built[b] === index) {
      builds = true;
      b++;
    }
    while (r < removed.length && removed[r] === index) {
      removes = true;
      r++;
    }

    if (!standing && builds) {
      standing = true;
      since = index;
    } else if (standing && removes && !builds && index > since) {
      spans.push({ built: since, removed: index });
      standing = false;
    }
  }

  if (standing) spans.push({ built: since, removed: NEVER });
  return spans;
}

function indexAtOrAfter(periods: Period[], year: number): number {
  for (let i = 0; i < periods.length; i++) {
    if (periods[i].year >= year) return i;
  }
  return -1;
}

function grow(range: [number, number], low: number, high: number) {
  range[0] = Math.min(range[0], low);
  range[1] = Math.max(range[1], high);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}
