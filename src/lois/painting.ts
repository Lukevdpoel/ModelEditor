import { Matrix4, Vector3, type BufferGeometry, type Mesh } from 'three';

// Which faces a brush stroke or a flat area click reaches, the same rules as LoisPainting in the Unity
// project. The brush takes every face of the mesh under the pointer within a radius, skipping faces
// turned away from the camera. The flat area floods across neighbouring faces that bend less than an
// angle. Faces are numbered in the mesh's own order, which is how a raycast numbers faceIndex.

interface Target {
  local: Float32Array;
  triangles: Uint32Array;
  world: Float32Array;
  normals: Float32Array;
  centres: Float32Array;
  matrix: Matrix4 | null;
  neighbours: number[][] | null;
}

export class FacePainting {
  private readonly cache = new WeakMap<BufferGeometry, Target>();

  brush(mesh: Mesh, hitFace: number, point: Vector3, radius: number, eye: Vector3, orthographic: boolean): number[] {
    const target = this.targetOf(mesh);
    const faces = target.triangles.length / 3;
    const result: number[] = [];
    const radiusSq = radius * radius;
    const toEye = new Vector3();
    const closest = new Vector3();
    const a = new Vector3();
    const b = new Vector3();
    const c = new Vector3();
    const n = new Vector3();

    const eyeFrom = (x: number, y: number, z: number) =>
      orthographic ? toEye.copy(eye) : toEye.set(eye.x - x, eye.y - y, eye.z - z);

    let side = 1;
    if (hitFace >= 0 && hitFace < faces) {
      n.fromArray(target.normals, hitFace * 3);
      side = n.dot(eyeFrom(point.x, point.y, point.z)) >= 0 ? 1 : -1;
    }

    const w = target.world;
    const t = target.triangles;
    for (let f = 0; f < faces; f++) {
      if (f !== hitFace) {
        a.fromArray(w, t[f * 3] * 3);
        b.fromArray(w, t[f * 3 + 1] * 3);
        c.fromArray(w, t[f * 3 + 2] * 3);
        closestPoint(point, a, b, c, closest);
        if (!(closest.distanceToSquared(point) <= radiusSq)) continue;
        n.fromArray(target.normals, f * 3);
        if (n.lengthSq() > 0) {
          const cx = target.centres[f * 3];
          const cy = target.centres[f * 3 + 1];
          const cz = target.centres[f * 3 + 2];
          if (n.dot(eyeFrom(cx, cy, cz)) * side <= 0) continue;
        }
      }
      result.push(f);
    }
    return result;
  }

  flat(mesh: Mesh, startFace: number, angle: number): number[] {
    const target = this.targetOf(mesh);
    const faces = target.triangles.length / 3;
    if (startFace < 0 || startFace >= faces) return [];
    const neighbours = this.neighboursOf(target);
    const normals = target.normals;
    const limit = Math.cos((angle * Math.PI) / 180) - 1e-5;

    const seen = new Uint8Array(faces);
    const result: number[] = [];
    const queue = [startFace];
    seen[startFace] = 1;
    for (let q = 0; q < queue.length; q++) {
      const f = queue[q];
      result.push(f);
      for (const g of neighbours[f]) {
        if (seen[g]) continue;
        const nf = normals[f * 3] ** 2 + normals[f * 3 + 1] ** 2 + normals[f * 3 + 2] ** 2;
        const ng = normals[g * 3] ** 2 + normals[g * 3 + 1] ** 2 + normals[g * 3 + 2] ** 2;
        const dot = normals[f * 3] * normals[g * 3] + normals[f * 3 + 1] * normals[g * 3 + 1] + normals[f * 3 + 2] * normals[g * 3 + 2];
        if (nf > 0 && ng > 0 && Math.abs(dot) < limit) continue;
        seen[g] = 1;
        queue.push(g);
      }
    }
    return result;
  }

  private targetOf(mesh: Mesh): Target {
    const geometry = mesh.geometry;
    let target = this.cache.get(geometry);
    if (!target) {
      const position = geometry.getAttribute('position');
      const local = new Float32Array(position.count * 3);
      for (let i = 0; i < position.count; i++) {
        local[i * 3] = position.getX(i);
        local[i * 3 + 1] = position.getY(i);
        local[i * 3 + 2] = position.getZ(i);
      }
      const index = geometry.getIndex();
      const triangles = index
        ? Uint32Array.from(index.array as ArrayLike<number>)
        : Uint32Array.from({ length: position.count }, (_, i) => i);
      const faces = Math.floor(triangles.length / 3);
      target = {
        local,
        triangles: triangles.subarray(0, faces * 3),
        world: new Float32Array(local.length),
        normals: new Float32Array(faces * 3),
        centres: new Float32Array(faces * 3),
        matrix: null,
        neighbours: null,
      };
      this.cache.set(geometry, target);
    }
    mesh.updateWorldMatrix(true, false);
    if (!target.matrix || !target.matrix.equals(mesh.matrixWorld)) toWorld(target, mesh.matrixWorld);
    return target;
  }

  // Faces sharing an edge, matched by position, since vertices are split at seams.
  private neighboursOf(target: Target): number[][] {
    if (target.neighbours) return target.neighbours;
    const local = target.local;
    const ids = new Int32Array(local.length / 3);
    const byPosition = new Map<string, number>();
    for (let i = 0; i < ids.length; i++) {
      const key = `${Math.round(local[i * 3] * 10000)},${Math.round(local[i * 3 + 1] * 10000)},${Math.round(local[i * 3 + 2] * 10000)}`;
      let id = byPosition.get(key);
      if (id === undefined) {
        id = byPosition.size;
        byPosition.set(key, id);
      }
      ids[i] = id;
    }

    const t = target.triangles;
    const faces = t.length / 3;
    const edges = new Map<number, number[]>();
    const span = byPosition.size + 1;
    for (let f = 0; f < faces; f++) {
      for (let k = 0; k < 3; k++) {
        const a = ids[t[f * 3 + k]];
        const b = ids[t[f * 3 + ((k + 1) % 3)]];
        if (a === b) continue;
        const key = Math.min(a, b) * span + Math.max(a, b);
        let list = edges.get(key);
        if (!list) edges.set(key, (list = []));
        list.push(f);
      }
    }

    const neighbours: number[][] = Array.from({ length: faces }, () => []);
    for (const list of edges.values()) {
      for (const i of list) for (const j of list) if (i !== j) neighbours[i].push(j);
    }
    target.neighbours = neighbours;
    return neighbours;
  }
}

function toWorld(target: Target, matrix: Matrix4) {
  target.matrix = matrix.clone();
  const v = new Vector3();
  const { local, world, triangles, normals, centres } = target;
  for (let i = 0; i < local.length; i += 3) {
    v.set(local[i], local[i + 1], local[i + 2]).applyMatrix4(matrix);
    world[i] = v.x;
    world[i + 1] = v.y;
    world[i + 2] = v.z;
  }
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  const n = new Vector3();
  for (let f = 0; f < triangles.length / 3; f++) {
    a.fromArray(world, triangles[f * 3] * 3);
    b.fromArray(world, triangles[f * 3 + 1] * 3);
    c.fromArray(world, triangles[f * 3 + 2] * 3);
    n.subVectors(b, a).cross(v.subVectors(c, a));
    const length = n.length();
    if (length > 1e-12) n.divideScalar(length);
    else n.set(0, 0, 0);
    n.toArray(normals, f * 3);
    centres[f * 3] = (a.x + b.x + c.x) / 3;
    centres[f * 3 + 1] = (a.y + b.y + c.y) / 3;
    centres[f * 3 + 2] = (a.z + b.z + c.z) / 3;
  }
}

// Ericson, Real-Time Collision Detection, 5.1.5.
function closestPoint(p: Vector3, a: Vector3, b: Vector3, c: Vector3, out: Vector3): Vector3 {
  const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
  const acx = c.x - a.x, acy = c.y - a.y, acz = c.z - a.z;
  const apx = p.x - a.x, apy = p.y - a.y, apz = p.z - a.z;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return out.copy(a);

  const bpx = p.x - b.x, bpy = p.y - b.y, bpz = p.z - b.z;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return out.copy(b);

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return out.set(a.x + abx * v, a.y + aby * v, a.z + abz * v);
  }

  const cpx = p.x - c.x, cpy = p.y - c.y, cpz = p.z - c.z;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return out.copy(c);

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return out.set(a.x + acx * w, a.y + acy * w, a.z + acz * w);
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return out.set(b.x + (c.x - b.x) * w, b.y + (c.y - b.y) * w, b.z + (c.z - b.z) * w);
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  return out.set(a.x + abx * v + acx * w, a.y + aby * v + acy * w, a.z + abz * v + acz * w);
}
