// Port of EdgeDrawing.cs. Finds the edges a construction drawing shows: where faces meet at a crease,
// where a surface ends, and where more than two faces meet. Edges between faces lying flat against each
// other, such as the diagonal across every quad, are left out. Each edge becomes a quad that the line
// shader widens on screen. Pure geometry, so it runs in a worker.

export const DEFAULT_CREASE_ANGLE = 30;
const WELD_STEP = 1e-4;

export interface LineGeometry {
  // Per corner: this end (xyz).
  positions: Float32Array;
  // Per corner: the far end (xyz) and which side of the line the corner is on (w).
  other: Float32Array;
  // Per corner: 0 at the lower end and 1 at the upper end, and a random number per line.
  extra: Float32Array;
  indices: Uint32Array;
}

interface Edge {
  faces: number;
  nx: number;
  ny: number;
  nz: number;
  crease: boolean;
}

export function buildEdges(vertices: Float32Array, triangles: Uint32Array, creaseAngle = DEFAULT_CREASE_ANGLE): LineGeometry | null {
  if (triangles.length < 3) return null;

  const points: number[] = [];
  const weld = weldPoints(vertices, points);

  // Face winding is not trusted, a flipped face beside a normal one would otherwise read as a fold.
  // So the angle is taken without its sign and only folds up to 90 degrees are told apart.
  const creaseCos = Math.cos((Math.min(89, Math.max(1, creaseAngle)) * Math.PI) / 180);
  const stride = points.length / 3;
  const edges = new Map<number, Edge>();

  const add = (a: number, b: number, nx: number, ny: number, nz: number) => {
    const key = a < b ? a * stride + b : b * stride + a;
    const edge = edges.get(key);
    if (!edge) {
      edges.set(key, { faces: 1, nx, ny, nz, crease: false });
      return;
    }
    edge.faces++;
    if (edge.faces > 2 || Math.abs(edge.nx * nx + edge.ny * ny + edge.nz * nz) < creaseCos) edge.crease = true;
  };

  for (let t = 0; t + 2 < triangles.length; t += 3) {
    const a = weld[triangles[t]], b = weld[triangles[t + 1]], c = weld[triangles[t + 2]];
    if (a === undefined || b === undefined || c === undefined) continue;
    if (a === b || b === c || a === c) continue;

    const ux = points[b * 3] - points[a * 3], uy = points[b * 3 + 1] - points[a * 3 + 1], uz = points[b * 3 + 2] - points[a * 3 + 2];
    const vx = points[c * 3] - points[a * 3], vy = points[c * 3 + 1] - points[a * 3 + 1], vz = points[c * 3 + 2] - points[a * 3 + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const size = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (size < 1e-12) continue;
    nx /= size;
    ny /= size;
    nz /= size;

    add(a, b, nx, ny, nz);
    add(b, c, nx, ny, nz);
    add(c, a, nx, ny, nz);
  }

  let lineCount = 0;
  for (const edge of edges.values()) {
    if (edge.faces === 1 || edge.crease) lineCount++;
  }
  if (lineCount === 0) return null;

  const positions = new Float32Array(lineCount * 12);
  const other = new Float32Array(lineCount * 16);
  const extra = new Float32Array(lineCount * 8);
  const indices = new Uint32Array(lineCount * 6);

  let line = 0;
  for (const [key, edge] of edges) {
    if (edge.faces !== 1 && !edge.crease) continue;

    let lo = Math.floor(key / stride), hi = key % stride;
    if (points[hi * 3 + 1] < points[lo * 3 + 1]) [lo, hi] = [hi, lo];

    const random = hash(key);
    const first = line * 4;
    corner(first, lo, hi, -1, 0, random);
    corner(first + 1, lo, hi, 1, 0, random);
    corner(first + 2, hi, lo, -1, 1, random);
    corner(first + 3, hi, lo, 1, 1, random);

    indices.set([first, first + 1, first + 2, first + 1, first + 3, first + 2], line * 6);
    line++;
  }

  function corner(v: number, here: number, there: number, side: number, along: number, random: number) {
    positions[v * 3] = points[here * 3];
    positions[v * 3 + 1] = points[here * 3 + 1];
    positions[v * 3 + 2] = points[here * 3 + 2];
    other[v * 4] = points[there * 3];
    other[v * 4 + 1] = points[there * 3 + 1];
    other[v * 4 + 2] = points[there * 3 + 2];
    other[v * 4 + 3] = side;
    extra[v * 2] = along;
    extra[v * 2 + 1] = random;
  }

  return { positions, other, extra, indices };
}

function weldPoints(vertices: Float32Array, points: number[]): Int32Array {
  const count = vertices.length / 3;
  const map = new Int32Array(count);
  const lookup = new Map<string, number>();
  const scale = 1 / WELD_STEP;
  for (let i = 0; i < count; i++) {
    const x = vertices[i * 3], y = vertices[i * 3 + 1], z = vertices[i * 3 + 2];
    const k = `${Math.round(x * scale)},${Math.round(y * scale)},${Math.round(z * scale)}`;
    let index = lookup.get(k);
    if (index === undefined) {
      index = points.length / 3;
      points.push(x, y, z);
      lookup.set(k, index);
    }
    map[i] = index;
  }
  return map;
}

function hash(key: number): number {
  let x = Math.imul((key | 0) ^ Math.floor(key / 4294967296), 0x9e3779b1);
  x ^= x >>> 15;
  x = Math.imul(x, 0x85ebca6b);
  x ^= x >>> 13;
  return (x & 0xffffff) / 0xffffff;
}
