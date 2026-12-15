// The LOIS part of extras.kerkmodel: which nodes sit in which class, and the classes painted on single
// faces. Layout: ProjectFileFormat.md in the Unity project. Keys this version does not know are kept.

export const CLASS_COUNT = 5;

// sRGB, as published by the LOIS standard (Bruggink, CAA 2025). Fixed, so not stored in the file.
export const CLASS_COLOURS = ['#009900', '#00ff00', '#fff000', '#ff0000', '#ff00ff'];

export interface LoisClass {
  meaning: string;
  nodes: number[];
  extra: Record<string, unknown>;
}

export interface LoisData {
  showInApp: boolean;
  // Linear RGB, 0 to 1.
  unclassifiedColour: [number, number, number];
  // Index 0 is class 1.
  classes: LoisClass[];
  // Per painted node, one byte per triangle: 0 follows the node's class, 1 to 5 is that class.
  facePaint: Map<number, Uint8Array>;
  extra: Record<string, unknown>;
}

const DEFAULT_MEANINGS = [
  'Measured in place, or image based modelling.',
  'Direct extension of well preserved features. Clear photography or detailed drawings.',
  'Logical extension of reconstructed features. General drawings or photography.',
  'Known only from texts or unclear building traces. No or weak evidence for the shape.',
  'Informed estimation: no evidence for shape or measurements, but the element had to be there.',
];

export function emptyLois(): LoisData {
  return {
    showInApp: false,
    unclassifiedColour: [0.6, 0.6, 0.6],
    classes: DEFAULT_MEANINGS.map((meaning) => ({ meaning, nodes: [], extra: {} })),
    facePaint: new Map(),
    extra: {},
  };
}

// triangleCount gives the number of triangles a node's mesh has, or -1 when the node has none, so a
// painting made for a different shape is left out rather than misapplied.
export function readLois(raw: any, validNode: (n: unknown) => n is number, triangleCount: (node: number) => number): LoisData | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = emptyLois();
  data.showInApp = !!raw.showInApp;
  if (Array.isArray(raw.unclassifiedColour) && raw.unclassifiedColour.length >= 3) {
    data.unclassifiedColour = [0, 1, 2].map((i) => Number(raw.unclassifiedColour[i]) || 0) as [number, number, number];
  }

  for (const entry of Array.isArray(raw.classes) ? raw.classes : []) {
    const c = Number(entry?.class);
    if (!Number.isInteger(c) || c < 1 || c > CLASS_COUNT) continue;
    const { class: _c, meaning, nodes, ...extra } = entry;
    data.classes[c - 1] = {
      meaning: typeof meaning === 'string' ? meaning : data.classes[c - 1].meaning,
      nodes: Array.isArray(nodes) ? nodes.filter(validNode) : [],
      extra,
    };
  }

  for (const entry of Array.isArray(raw.facePaint) ? raw.facePaint : []) {
    if (!validNode(entry?.node) || typeof entry.classes !== 'string') continue;
    const bytes = fromBase64(entry.classes);
    const expected = triangleCount(entry.node);
    if (bytes.length !== expected || (Number.isInteger(entry.triangles) && entry.triangles !== expected)) {
      console.warn(`Face painting of node ${entry.node} is for ${bytes.length} triangles, the mesh has ${expected}. Skipped.`);
      continue;
    }
    for (let i = 0; i < bytes.length; i++) if (bytes[i] > CLASS_COUNT) bytes[i] = 0;
    data.facePaint.set(entry.node, bytes);
  }

  const { showInApp: _s, unclassifiedColour: _u, classes: _cl, facePaint: _f, ...extra } = raw;
  data.extra = extra;
  return data;
}

export function writeLois(json: any, lois: LoisData) {
  json.extras ??= {};
  json.extras.kerkmodel ??= { format: 'kerkmodel', version: 1 };
  const facePaint: unknown[] = [];
  for (const [node, faces] of [...lois.facePaint].sort((a, b) => a[0] - b[0])) {
    if (!faces.some((c) => c !== 0)) continue;
    facePaint.push({ node, triangles: faces.length, classes: toBase64(faces) });
  }
  json.extras.kerkmodel.lois = {
    ...lois.extra,
    showInApp: lois.showInApp,
    unclassifiedColour: [...lois.unclassifiedColour],
    classes: lois.classes.map((c, i) => ({ ...c.extra, class: i + 1, meaning: c.meaning, nodes: [...c.nodes] })),
    facePaint,
  };
}

export function cloneLois(lois: LoisData): LoisData {
  return {
    showInApp: lois.showInApp,
    unclassifiedColour: [...lois.unclassifiedColour],
    classes: lois.classes.map((c) => ({ meaning: c.meaning, nodes: [...c.nodes], extra: c.extra })),
    facePaint: new Map([...lois.facePaint].map(([node, faces]) => [node, faces.slice()])),
    extra: lois.extra,
  };
}

function fromBase64(text: string): Uint8Array {
  try {
    const raw = atob(text);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  } catch {
    return new Uint8Array(0);
  }
}

function toBase64(bytes: Uint8Array): string {
  let raw = '';
  for (let i = 0; i < bytes.length; i += 0x8000) raw += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(raw);
}
