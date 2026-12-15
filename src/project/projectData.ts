import { readLois, type LoisData } from '../lois/loisData';
import type { Annotation } from '../annotations/annotationData';

// The part of extras.kerkmodel this app reads and writes. Everything else in the file is kept as it
// was when saving, including keys this version does not know. Layout: ProjectFileFormat.md in the
// Unity project.

export const FORMAT_VERSION = 1;

export interface Period {
  year: number;
  yearText: string;
  name: string;
  description: string;
  inSimpleTimeline: boolean;
  built: number[];
  removed: number[];
  // Keys of a newer version, carried through a save untouched.
  extra: Record<string, unknown>;
}

export interface TimelineData {
  startPeriod: number;
  onlySlottedParts: boolean;
  periods: Period[];
  extra: Record<string, unknown>;
}

export interface PeriodMarker {
  node: number;
  builtYear: number;
  removedYear: number;
}

export interface ModelInfo {
  name: string;
  frontFacing: number;
}

export interface PartName {
  node: number;
  name: string;
  hideFromList: boolean;
}

export interface ProjectData {
  model: ModelInfo;
  parts: PartName[];
  timeline: TimelineData | null;
  periodMarkers: PeriodMarker[];
  inactiveNodes: number[];
  lois: LoisData | null;
  // Nodes that are excavation finds, with everything below them.
  excavations: number[];
  // Names offered in the Filter menu.
  materialTypes: string[];
  // Filled by loadBuilding, which has the pictures at hand.
  annotations: Annotation[];
}

const PERIOD_KEYS = ['year', 'yearText', 'name', 'description', 'inSimpleTimeline', 'built', 'removed'];
const TIMELINE_KEYS = ['startPeriod', 'onlySlottedParts', 'periods'];

export function readProjectData(json: any, fallbackName: string): ProjectData {
  const raw = json?.extras?.kerkmodel ?? {};
  const version = num(raw.version, FORMAT_VERSION);
  if (version > FORMAT_VERSION) {
    console.warn(`Project file version ${version} is newer than this app knows (${FORMAT_VERSION}). Reading what it can.`);
  }

  const nodeCount = Array.isArray(json?.nodes) ? json.nodes.length : 0;
  const validNode = (n: unknown): n is number => {
    const ok = Number.isInteger(n) && (n as number) >= 0 && (n as number) < nodeCount;
    if (!ok) console.warn('Project file refers to node', n, 'which does not exist. Skipped.');
    return ok;
  };
  const nodes = (list: unknown): number[] => (Array.isArray(list) ? list.filter(validNode) : []);

  const model = raw.model ?? {};
  const data: ProjectData = {
    model: {
      name: str(model.name) || fallbackName,
      frontFacing: num(model.frontFacing, 180),
    },
    parts: (Array.isArray(raw.parts) ? raw.parts : [])
      .filter((p: any) => validNode(p?.node))
      .map((p: any) => ({ node: p.node, name: str(p.name), hideFromList: !!p.hideFromList })),
    timeline: null,
    periodMarkers: (Array.isArray(raw.periodMarkers) ? raw.periodMarkers : [])
      .filter((m: any) => validNode(m?.node))
      .map((m: any) => ({ node: m.node, builtYear: num(m.builtYear, 0), removedYear: num(m.removedYear, 0) })),
    inactiveNodes: nodes(raw.inactiveNodes),
    lois: null,
    excavations: nodes(raw.excavations),
    materialTypes: (Array.isArray(raw.materialTypes) ? raw.materialTypes : []).map((m: unknown) => str(m)),
    annotations: [],
  };
  data.lois = readLois(raw.lois, validNode, (node) => triangleCount(json, node));

  const t = raw.timeline;
  if (t && typeof t === 'object') {
    const periods: Period[] = (Array.isArray(t.periods) ? t.periods : []).map((p: any) => ({
      year: num(p?.year, 0),
      yearText: str(p?.yearText),
      name: str(p?.name),
      description: str(p?.description),
      inSimpleTimeline: !!p?.inSimpleTimeline,
      built: nodes(p?.built),
      removed: nodes(p?.removed),
      extra: rest(p, PERIOD_KEYS),
    }));
    data.timeline = {
      startPeriod: num(t.startPeriod, -1),
      onlySlottedParts: t.onlySlottedParts === undefined ? true : !!t.onlySlottedParts,
      periods: sortPeriods(periods),
      extra: rest(t, TIMELINE_KEYS),
    };
  }

  return data;
}

// Puts the timeline back into the file's JSON, leaving everything else in it alone.
export function writeTimeline(json: any, timeline: TimelineData | null): void {
  json.extras ??= {};
  json.extras.kerkmodel ??= { format: 'kerkmodel', version: FORMAT_VERSION };
  const k = json.extras.kerkmodel;

  if (timeline === null) {
    k.timeline = null;
    return;
  }

  k.timeline = {
    ...timeline.extra,
    startPeriod: timeline.startPeriod,
    onlySlottedParts: timeline.onlySlottedParts,
    periods: sortPeriods(timeline.periods).map((p) => ({
      ...p.extra,
      year: p.year,
      yearText: p.yearText,
      name: p.name,
      description: p.description,
      inSimpleTimeline: p.inSimpleTimeline,
      built: [...p.built],
      removed: [...p.removed],
    })),
  };
}

export function writeExcavations(json: any, nodes: number[]): void {
  json.extras ??= {};
  json.extras.kerkmodel ??= { format: 'kerkmodel', version: FORMAT_VERSION };
  json.extras.kerkmodel.excavations = [...nodes].sort((a, b) => a - b);
}

// Stable, so periods sharing a year keep the order they were listed in.
export function sortPeriods(periods: Period[]): Period[] {
  return periods
    .map((p, i) => ({ p, i }))
    .sort((a, b) => a.p.year - b.p.year || a.i - b.i)
    .map((x) => x.p);
}

export function newPeriod(year: number): Period {
  return {
    year,
    yearText: String(year),
    name: '',
    description: '',
    inSimpleTimeline: false,
    built: [],
    removed: [],
    extra: {},
  };
}

// Triangles in a node's mesh, over all its primitives in order, or -1 when it has no mesh.
export function triangleCount(json: any, node: number): number {
  const mesh = json?.meshes?.[json?.nodes?.[node]?.mesh];
  if (!mesh) return -1;
  let total = 0;
  for (const p of mesh.primitives ?? []) {
    if (p.mode !== undefined && p.mode !== 4) continue;
    const accessor = json.accessors?.[p.indices ?? p.attributes?.POSITION];
    total += Math.floor((accessor?.count ?? 0) / 3);
  }
  return total;
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function rest(obj: any, known: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!obj || typeof obj !== 'object') return out;
  for (const key of Object.keys(obj)) {
    if (!known.includes(key)) out[key] = obj[key];
  }
  return out;
}
