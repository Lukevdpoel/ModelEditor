// Port of ShellCloser.cs. Builds a closed, consistently outward copy of a mesh, used only to count
// whether a cut point sits inside a solid. The count adds +1 for every solid around the point, so it
// needs every shell closed and facing out: a hole lets it leak, a flipped face or an inside out shell
// makes overlapping solids cancel to 0 and leaves the cut open.
//
// Faces are turned to agree with their neighbours, holes are spanned with the least area, and each
// shell is turned outward by its volume. A shell whose patches, summed with their direction, would be
// about as large as the shell itself looks like a sheet with no thickness and is left out, unless the
// solid it would make is shallow (a pilaster or rib built against a wall with an open back).
//
// Pure geometry, no three.js, so it runs in a worker.

export const DEFAULT_MAX_PATCH_RATIO = 0.3;
export const DEFAULT_THIN_DEPTH = 0.3;
const WELD_SCALE = 10000;
const MAX_SPANNED_LOOP = 600;

export interface ClosureResult {
  // No shell of the mesh can be counted.
  none: boolean;
  // The mesh can be counted as it is, and no copy was made.
  sourceIsClosed: boolean;
  positions: Float32Array | null;
  indices: Uint32Array | null;
}

type V3 = [number, number, number];

class Shell {
  area = 0;
  volume = 0;
  patchVolume = 0;
  spanVolume = 0;
  patchArea: V3 = [0, 0, 0];
  min: V3 = [Infinity, Infinity, Infinity];
  max: V3 = [-Infinity, -Infinity, -Infinity];
  patch: number[] = [];
  keep = false;
  flip = false;
  constructor(public origin: V3) {}

  encapsulate(p: V3) {
    for (let i = 0; i < 3; i++) {
      if (p[i] < this.min[i]) this.min[i] = p[i];
      if (p[i] > this.max[i]) this.max[i] = p[i];
    }
  }

  contains(o: Shell) {
    return o !== this
      && this.min[0] <= o.min[0] && this.min[1] <= o.min[1] && this.min[2] <= o.min[2]
      && this.max[0] >= o.max[0] && this.max[1] >= o.max[1] && this.max[2] >= o.max[2];
  }
}

export function buildClosure(
  vertices: Float32Array,
  triangles: Uint32Array,
  maxPatchRatio = DEFAULT_MAX_PATCH_RATIO,
  thinDepth = DEFAULT_THIN_DEPTH,
): ClosureResult {
  const result: ClosureResult = { none: true, sourceIsClosed: false, positions: null, indices: null };

  const positions: V3[] = [];
  const welded = weld(vertices, positions);

  const tris: number[] = [];
  for (let t = 0; t + 2 < triangles.length; t += 3) {
    const a = welded[triangles[t]], b = welded[triangles[t + 1]], c = welded[triangles[t + 2]];
    if (a === b || b === c || c === a) continue;
    tris.push(a, b, c);
  }
  if (tris.length === 0) return result;

  const flippedTriangles = reorient(tris, positions);

  const parent = new Int32Array(positions.length);
  for (let i = 0; i < parent.length; i++) parent[i] = i;
  for (let t = 0; t < tris.length; t += 3) {
    union(parent, tris[t], tris[t + 1]);
    union(parent, tris[t + 1], tris[t + 2]);
  }

  const shells = new Map<number, Shell>();
  const shellOf = (root: number, origin: V3) => {
    let shell = shells.get(root);
    if (!shell) {
      shell = new Shell([origin[0], origin[1], origin[2]]);
      shells.set(root, shell);
    }
    return shell;
  };

  for (let t = 0; t < tris.length; t += 3) {
    const shell = shellOf(find(parent, tris[t]), positions[tris[t]]);
    const a = positions[tris[t]], b = positions[tris[t + 1]], c = positions[tris[t + 2]];
    shell.area += length(cross(sub(b, a), sub(c, a))) * 0.5;
    shell.volume += signedVolume(sub(a, shell.origin), sub(b, shell.origin), sub(c, shell.origin));
    shell.encapsulate(a);
    shell.encapsulate(b);
    shell.encapsulate(c);
  }

  // What is left of each edge once a walk one way cancels a walk the other way. Every vertex has as
  // many of these leaving as arriving, so walking them always comes back round, also through edges
  // shared by three faces or more.
  const stride = positions.length;
  const net = new Map<number, number>();
  for (let t = 0; t < tris.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = tris[t + e], b = tris[t + (e + 1) % 3];
      const key = a < b ? a * stride + b : b * stride + a;
      net.set(key, (net.get(key) ?? 0) + (a < b ? 1 : -1));
    }
  }

  const boundaryNext = new Map<number, number[]>();
  for (const [key, value] of net) {
    if (value === 0) continue;
    const low = Math.floor(key / stride), high = key % stride;
    const from = value > 0 ? low : high, to = value > 0 ? high : low;
    let list = boundaryNext.get(from);
    if (!list) {
      list = [];
      boundaryNext.set(from, list);
    }
    for (let k = Math.abs(value); k > 0; k--) list.push(to);
  }

  // The patch walks each hole the other way round from the faces around it, which keeps the closed
  // shell's winding consistent.
  const loop: number[] = [];
  for (const start of [...boundaryNext.keys()]) {
    let outgoing = boundaryNext.get(start);
    while (outgoing && outgoing.length > 0) {
      loop.length = 0;
      let current = start;
      do {
        const next = boundaryNext.get(current)!;
        const to = next.pop()!;
        loop.push(current);
        current = to;
      } while (current !== start);

      outgoing = boundaryNext.get(start);
      const shell = shells.get(find(parent, start))!;
      if (loop.length < 3) continue;

      // The space a sheet spans is measured with a fan from the centre, which reaches across it
      // however the outline runs.
      const centre: V3 = [0, 0, 0];
      for (const i of loop) {
        centre[0] += positions[i][0];
        centre[1] += positions[i][1];
        centre[2] += positions[i][2];
      }
      centre[0] /= loop.length;
      centre[1] /= loop.length;
      centre[2] /= loop.length;
      for (let i = 0; i < loop.length; i++) {
        const a = positions[loop[i]], b = positions[loop[(i + 1) % loop.length]];
        shell.spanVolume += signedVolume(sub(b, shell.origin), sub(a, shell.origin), sub(centre, shell.origin));
      }

      if (loop.length <= MAX_SPANNED_LOOP) {
        spanLoop(loop, positions, shell);
        continue;
      }

      const centreIndex = positions.length;
      positions.push(centre);
      for (let i = 0; i < loop.length; i++) {
        addPatch(shell, positions, loop[(i + 1) % loop.length], loop[i], centreIndex);
      }
    }
  }

  let shellCount = 0, closedShells = 0, invertedShells = 0;
  for (const shell of shells.values()) {
    shellCount++;
    if (shell.patch.length === 0) {
      closedShells++;
      shell.keep = true;
    } else {
      const holes = length(shell.patchArea);
      const small = holes <= shell.area * maxPatchRatio;
      const shallow = Math.abs(shell.volume + shell.spanVolume) <= holes * thinDepth;
      shell.keep = small || shallow;
    }

    // A shell lying inside another may be a hollow, which is meant to face inward.
    shell.flip = shell.volume + shell.patchVolume < 0 && !insideAnother(shell, shells);
    if (shell.flip) invertedShells++;
  }

  if (closedShells === shellCount && flippedTriangles === 0 && invertedShells === 0) {
    result.none = false;
    result.sourceIsClosed = true;
    return result;
  }

  const output: number[] = [];
  for (let t = 0; t < tris.length; t += 3) {
    const shell = shells.get(find(parent, tris[t]))!;
    if (!shell.keep) continue;
    addTriangle(output, tris[t], tris[t + 1], tris[t + 2], shell.flip);
  }
  for (const shell of shells.values()) {
    if (!shell.keep) continue;
    for (let i = 0; i < shell.patch.length; i += 3) {
      addTriangle(output, shell.patch[i], shell.patch[i + 1], shell.patch[i + 2], shell.flip);
    }
  }

  if (output.length === 0) return result;

  const flat = new Float32Array(positions.length * 3);
  for (let i = 0; i < positions.length; i++) {
    flat[i * 3] = positions[i][0];
    flat[i * 3 + 1] = positions[i][1];
    flat[i * 3 + 2] = positions[i][2];
  }
  result.none = false;
  result.positions = flat;
  result.indices = Uint32Array.from(output);
  return result;
}

function insideAnother(shell: Shell, shells: Map<number, Shell>): boolean {
  for (const other of shells.values()) {
    if (other.contains(shell)) return true;
  }
  return false;
}

// Spans a hole with the triangles of least total area. A fan from the centre crosses empty space
// whenever the outline folds back on itself, as a narrow band open along both edges does. The cost
// grows with the cube of the outline, so very long outlines keep the fan.
function spanLoop(loop: number[], positions: V3[], shell: Shell) {
  const n = loop.length;
  const cost = new Float64Array(n * n);
  const split = new Int32Array(n * n);

  for (let span = 2; span < n; span++) {
    for (let i = 0; i + span < n; i++) {
      const j = i + span;
      const pi = positions[loop[i]], pj = positions[loop[j]];
      const dj = sub(pj, pi);
      let best = Infinity;
      let bestK = i + 1;
      for (let k = i + 1; k < j; k++) {
        const c = cost[i * n + k] + cost[k * n + j] + length(cross(sub(positions[loop[k]], pi), dj));
        if (c < best) {
          best = c;
          bestK = k;
        }
      }
      cost[i * n + j] = best;
      split[i * n + j] = bestK;
    }
  }

  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length > 0) {
    const [i, j] = stack.pop()!;
    if (j - i < 2) continue;
    const k = split[i * n + j];
    addPatch(shell, positions, loop[j], loop[k], loop[i]);
    stack.push([i, k], [k, j]);
  }
}

// Patches run the other way round from the faces around the hole.
function addPatch(shell: Shell, positions: V3[], a: number, b: number, c: number) {
  shell.patch.push(a, b, c);
  const pa = positions[a], pb = positions[b], pc = positions[c];
  const n = cross(sub(pb, pa), sub(pc, pa));
  shell.patchArea[0] += n[0] * 0.5;
  shell.patchArea[1] += n[1] * 0.5;
  shell.patchArea[2] += n[2] * 0.5;
  shell.patchVolume += signedVolume(sub(pa, shell.origin), sub(pb, shell.origin), sub(pc, shell.origin));
}

function addTriangle(output: number[], a: number, b: number, c: number, flip: boolean) {
  output.push(a, flip ? c : b, flip ? b : c);
}

// Turns faces to agree with their neighbours across every edge shared by exactly two faces. Within each
// connected patch of faces the larger area keeps its winding. Returns how many faces were turned.
function reorient(tris: number[], positions: V3[]): number {
  const triCount = tris.length / 3;
  const stride = positions.length;
  const key = (a: number, b: number) => (a < b ? a * stride + b : b * stride + a);

  const edgeFaces = new Map<number, number>();
  const edgeUses = new Map<number, number>();
  const neighbour = new Int32Array(tris.length).fill(-1);

  for (let t = 0; t < triCount; t++) {
    for (let e = 0; e < 3; e++) {
      const k = key(tris[t * 3 + e], tris[t * 3 + (e + 1) % 3]);
      const uses = edgeUses.get(k) ?? 0;
      edgeUses.set(k, uses + 1);
      if (uses === 0) edgeFaces.set(k, t);
    }
  }

  for (let t = 0; t < triCount; t++) {
    for (let e = 0; e < 3; e++) {
      const k = key(tris[t * 3 + e], tris[t * 3 + (e + 1) % 3]);
      if (edgeUses.get(k) !== 2) continue;
      const first = edgeFaces.get(k)!;
      if (first === t) continue;
      neighbour[t * 3 + e] = first;
      for (let f = 0; f < 3; f++) {
        if (key(tris[first * 3 + f], tris[first * 3 + (f + 1) % 3]) === k) neighbour[first * 3 + f] = t;
      }
    }
  }

  const flip = new Uint8Array(triCount);
  const visited = new Uint8Array(triCount);
  const region: number[] = [];
  const queue: number[] = [];
  let flipped = 0;

  for (let seed = 0; seed < triCount; seed++) {
    if (visited[seed]) continue;

    region.length = 0;
    visited[seed] = 1;
    queue.length = 0;
    queue.push(seed);
    let head = 0;

    while (head < queue.length) {
      const t = queue[head++];
      region.push(t);
      for (let e = 0; e < 3; e++) {
        const u = neighbour[t * 3 + e];
        if (u < 0 || visited[u]) continue;
        const a = tris[t * 3 + e], b = tris[t * 3 + (e + 1) % 3];
        const tWalksAB = !flip[t];
        const uWalksAB = walks(tris, u, a, b);
        flip[u] = uWalksAB === tWalksAB ? 1 : 0;
        visited[u] = 1;
        queue.push(u);
      }
    }

    let keptArea = 0, turnedArea = 0;
    for (const t of region) {
      const a = positions[tris[t * 3]], b = positions[tris[t * 3 + 1]], c = positions[tris[t * 3 + 2]];
      const area = length(cross(sub(b, a), sub(c, a)));
      if (flip[t]) turnedArea += area;
      else keptArea += area;
    }

    const invert = turnedArea > keptArea;
    for (const t of region) {
      if (invert) flip[t] = flip[t] ? 0 : 1;
      if (!flip[t]) continue;
      const swap = tris[t * 3 + 1];
      tris[t * 3 + 1] = tris[t * 3 + 2];
      tris[t * 3 + 2] = swap;
      flipped++;
    }
  }

  return flipped;
}

function walks(tris: number[], t: number, a: number, b: number): boolean {
  for (let e = 0; e < 3; e++) {
    if (tris[t * 3 + e] === a && tris[t * 3 + (e + 1) % 3] === b) return true;
  }
  return false;
}

// Vertices split for normals or UVs share a position, so weld by position.
function weld(vertices: Float32Array, positions: V3[]): Int32Array {
  const count = vertices.length / 3;
  const welded = new Int32Array(count);
  const byPosition = new Map<string, number>();
  for (let i = 0; i < count; i++) {
    const x = vertices[i * 3], y = vertices[i * 3 + 1], z = vertices[i * 3 + 2];
    const k = `${Math.round(x * WELD_SCALE)},${Math.round(y * WELD_SCALE)},${Math.round(z * WELD_SCALE)}`;
    let id = byPosition.get(k);
    if (id === undefined) {
      id = positions.length;
      byPosition.set(k, id);
      positions.push([x, y, z]);
    }
    welded[i] = id;
  }
  return welded;
}

function signedVolume(a: V3, b: V3, c: V3): number {
  return (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
}

function sub(a: V3, b: V3): V3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross(a: V3, b: V3): V3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function length(a: V3): number {
  return Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
}

function find(parent: Int32Array, x: number): number {
  while (parent[x] !== x) {
    parent[x] = parent[parent[x]];
    x = parent[x];
  }
  return x;
}

function union(parent: Int32Array, a: number, b: number) {
  a = find(parent, a);
  b = find(parent, b);
  if (a !== b) parent[a] = b;
}
