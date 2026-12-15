import { Color, Matrix3, Matrix4, SRGBColorSpace, Vector3, type BufferAttribute, type InterleavedBufferAttribute, type MeshStandardMaterial } from 'three';
import type { Building } from '../model/building';

// The counterpart of ObjWriter: the building as a Wavefront OBJ with a .mtl holding the colours. Each part
// becomes a group named after its object, placed where it stands relative to the building root, in metres.
// The model is right handed like OBJ, so nothing is mirrored. Only the shape and colours go along: the
// timeline, LOIS classes and annotations need a project file.

type Attribute = BufferAttribute | InterleavedBufferAttribute;

export function buildObj(building: Building, library: string): { obj: Blob; mtl: Blob; summary: string } {
  const chunks: string[] = [`# KerkProject WebViewer\nmtllib ${library}\n`];
  let lines: string[] = [];
  const flush = () => {
    if (lines.length) chunks.push(lines.join('\n') + '\n');
    lines = [];
  };

  const mtl: string[] = [];
  // Every part has its own copy of a material, so copies with the same name and colour share an entry.
  const materialNames = new Map<string, string>();
  const usedMaterials = new Set<string>();
  const groupNames = new Set<string>();
  let offset = 1;
  let triangles = 0;

  const root = building.root;
  root.updateWorldMatrix(true, true);
  const toRoot = new Matrix4().copy(root.matrixWorld).invert();
  const matrix = new Matrix4();
  const normalMatrix = new Matrix3();
  const v = new Vector3();
  const colour = new Color();

  for (const part of building.parts) {
    let named = false;
    for (const pm of part.meshes) {
      const geometry = pm.mesh.geometry;
      const position = geometry.getAttribute('position') as Attribute | undefined;
      if (!position || position.count === 0) continue;
      const normal = geometry.getAttribute('normal') as Attribute | undefined;
      const uv = geometry.getAttribute('uv') as Attribute | undefined;
      const hasNormals = !!normal && normal.count === position.count;
      const hasUvs = !!uv && uv.count === position.count;

      if (!named) {
        lines.push(`g ${unique(clean(part.name), groupNames)}`);
        named = true;
      }

      matrix.multiplyMatrices(toRoot, pm.mesh.matrixWorld);
      normalMatrix.getNormalMatrix(matrix);
      const mirrored = matrix.determinant() < 0;

      for (let i = 0; i < position.count; i++) {
        v.fromBufferAttribute(position, i).applyMatrix4(matrix);
        lines.push(`v ${num(v.x)} ${num(v.y)} ${num(v.z)}`);
      }
      if (hasUvs) for (let i = 0; i < uv.count; i++) lines.push(`vt ${num(uv.getX(i))} ${num(uv.getY(i))}`);
      if (hasNormals) {
        for (let i = 0; i < normal.count; i++) {
          v.fromBufferAttribute(normal, i).applyMatrix3(normalMatrix).normalize();
          lines.push(`vn ${num(v.x)} ${num(v.y)} ${num(v.z)}`);
        }
      }

      lines.push(`usemtl ${materialName(pm.solid)}`);
      const index = geometry.getIndex();
      const count = index ? index.count : position.count;
      for (let i = 0; i + 2 < count; i += 3) {
        const a = (index ? index.getX(i) : i) + offset;
        let b = (index ? index.getX(i + 1) : i + 1) + offset;
        let c = (index ? index.getX(i + 2) : i + 2) + offset;
        if (mirrored) [b, c] = [c, b];
        lines.push(`f ${corner(a, hasUvs, hasNormals)} ${corner(b, hasUvs, hasNormals)} ${corner(c, hasUvs, hasNormals)}`);
        triangles++;
      }
      offset += position.count;
      if (lines.length > 50000) flush();
    }
  }
  flush();

  function materialName(material: MeshStandardMaterial): string {
    // The model's colours are linear; a .mtl holds them as they look, like a colour picker.
    material.color.getRGB(colour, SRGBColorSpace);
    const kd = `${num4(colour.r)} ${num4(colour.g)} ${num4(colour.b)}`;
    const key = `${material.name}|${kd}`;
    const known = materialNames.get(key);
    if (known) return known;
    const name = unique(clean(material.name || 'Standaard'), usedMaterials);
    mtl.push(`newmtl ${name}`, `Kd ${kd}`, 'Ka 0 0 0', 'Ks 0 0 0', 'd 1', 'illum 1', '');
    materialNames.set(key, name);
    return name;
  }

  return {
    obj: new Blob(chunks, { type: 'text/plain' }),
    mtl: new Blob([mtl.join('\n') + '\n'], { type: 'text/plain' }),
    summary: `${groupNames.size} groups, ${offset - 1} vertices, ${triangles} triangles, ${materialNames.size} materials`,
  };
}

function corner(i: number, uvs: boolean, normals: boolean): string {
  if (uvs && normals) return `${i}/${i}/${i}`;
  if (uvs) return `${i}/${i}`;
  if (normals) return `${i}//${i}`;
  return `${i}`;
}

function num(x: number): string {
  return String(Math.round(x * 1e6) / 1e6);
}

function num4(x: number): string {
  return String(Math.round(x * 1e4) / 1e4);
}

function clean(name: string): string {
  const out = name.replace(/\s/g, '_');
  return out || 'Deel';
}

function unique(name: string, used: Set<string>): string {
  let result = name;
  for (let i = 2; used.has(result); i++) result = `${name}_${i}`;
  used.add(result);
  return result;
}
