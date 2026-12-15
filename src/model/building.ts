import { Box3, BufferAttribute, BufferGeometry, Material, Mesh, MeshStandardMaterial, Object3D, Vector4 } from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { readGlb, type GlbDocument } from '../project/glb';
import { readAnnotations } from '../annotations/annotationData';
import { readProjectData, type ProjectData } from '../project/projectData';
import type { StoredFile } from '../project/store';
import { buildingMaterial, ghostMaterial, newPartUniforms, shadowDepthMaterial, type PartUniforms } from '../render/materials';
import { newReveal } from '../render/lineMaterial';
import { globals } from '../render/globals';

// One building read from a project file: its three.js objects, the file's own JSON (kept for saving),
// the project data, and the parts. A part is every node that holds a mesh, like a renderer in the Unity
// version. Project data points at nodes by index, so every node index maps to its object here.

export interface PartMesh {
  mesh: Mesh;
  solid: MeshStandardMaterial;
  ghost: MeshStandardMaterial;
  // Made the first time the see-through model is chosen.
  seeThrough: MeshStandardMaterial | null;
  // The invisible cap count draws, children of the mesh, so they follow its transform and visibility.
  count: Mesh[];
  drawing: Mesh | null;
}

export interface Part {
  node: number;
  name: string;
  object: Object3D;
  meshes: PartMesh[];
  bounds: Box3;
  uniforms: PartUniforms;
  reveal: { value: Vector4 };
}

export class Building {
  readonly partByNode = new Map<number, Part>();
  private readonly partByObject = new Map<Object3D, Part>();

  constructor(
    readonly fileName: string,
    readonly doc: GlbDocument,
    readonly data: ProjectData,
    readonly root: Object3D,
    readonly nodeObjects: (Object3D | null)[],
    readonly nodeParent: Int32Array,
    readonly nodeNames: string[],
    readonly parts: Part[],
    readonly bounds: Box3,
  ) {
    for (const part of parts) {
      this.partByNode.set(part.node, part);
      this.partByObject.set(part.object, part);
      for (const m of part.meshes) this.partByObject.set(m.mesh, part);
    }
  }

  get name(): string {
    return this.data.model.name;
  }

  // The part an object belongs to, walking up from it.
  partOf(object: Object3D | null): Part | null {
    for (let o = object; o; o = o.parent) {
      const part = this.partByObject.get(o);
      if (part) return part;
    }
    return null;
  }

  // Every part at or below a node, as a slot in the timeline takes everything below the object listed.
  partsBelow(node: number): Part[] {
    const out: Part[] = [];
    for (const part of this.parts) {
      for (let n = part.node; n >= 0; n = this.nodeParent[n]) {
        if (n === node) {
          out.push(part);
          break;
        }
      }
    }
    return out;
  }
}

export async function loadBuilding(file: StoredFile): Promise<Building> {
  const doc = readGlb(file.bytes);
  const json = doc.json;
  const data = readProjectData(json, file.name);

  const gltf = await new Promise<GLTF>((resolve, reject) => {
    new GLTFLoader().parse(file.bytes.slice(0), '', resolve, reject);
  });

  const nodeCount = Array.isArray(json.nodes) ? json.nodes.length : 0;
  data.annotations = await readAnnotations(doc, (n): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) < nodeCount);
  const nodeObjects: (Object3D | null)[] = new Array(nodeCount).fill(null);
  gltf.scene.traverse((object) => {
    const association = gltf.parser.associations.get(object) as { nodes?: number } | undefined;
    if (association && association.nodes !== undefined) nodeObjects[association.nodes] = object;
  });

  const nodeParent = new Int32Array(nodeCount).fill(-1);
  const nodeNames: string[] = [];
  for (let i = 0; i < nodeCount; i++) {
    const node = json.nodes[i];
    nodeNames.push(typeof node.name === 'string' && node.name ? node.name : `Node ${i}`);
    for (const child of node.children ?? []) {
      if (child >= 0 && child < nodeCount) nodeParent[child] = i;
    }
  }

  const friendly = new Map<number, string>();
  const hidden = new Set<number>();
  for (const p of data.parts) {
    if (p.name) friendly.set(p.node, p.name);
    if (p.hideFromList) hidden.add(p.node);
  }

  for (const node of data.inactiveNodes) {
    const object = nodeObjects[node];
    if (object) object.visible = false;
  }

  gltf.scene.updateMatrixWorld(true);

  const parts: Part[] = [];
  const colourVotes = new Map<string, { count: number; rgb: [number, number, number] }>();
  const bounds = new Box3();

  for (let node = 0; node < nodeCount; node++) {
    if (json.nodes[node].mesh === undefined || hidden.has(node)) continue;
    const object = nodeObjects[node];
    if (!object) continue;

    const meshes: Mesh[] = (object as Mesh).isMesh
      ? [object as Mesh]
      : object.children.filter((c): c is Mesh => (c as Mesh).isMesh && !isNode(gltf, c));
    if (meshes.length === 0) continue;

    const uniforms = newPartUniforms();
    const partBounds = new Box3();
    const partMeshes: PartMesh[] = [];

    for (const mesh of meshes) {
      addLoisFace(mesh.geometry);
      const source = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as Material;
      const solid = buildingMaterial(source, uniforms);
      mesh.material = solid;
      mesh.customDepthMaterial = shadowDepthMaterial(uniforms);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      partBounds.expandByObject(mesh);

      const c = solid.color;
      const key = `${c.r.toFixed(3)},${c.g.toFixed(3)},${c.b.toFixed(3)}`;
      const vote = colourVotes.get(key) ?? { count: 0, rgb: [c.r, c.g, c.b] };
      vote.count++;
      colourVotes.set(key, vote);

      partMeshes.push({ mesh, solid, ghost: ghostMaterial(uniforms), seeThrough: null, count: [], drawing: null });
    }

    bounds.union(partBounds);
    parts.push({
      node,
      name: friendly.get(node) ?? nodeNames[node],
      object,
      meshes: partMeshes,
      bounds: partBounds,
      uniforms,
      reveal: newReveal(),
    });
  }

  // A cut face cannot tell which part it cuts, so it takes the colour most of the model has.
  let best = 0;
  for (const vote of colourVotes.values()) {
    if (vote.count > best) {
      best = vote.count;
      globals.uMVCapColor.value.set(vote.rgb[0], vote.rgb[1], vote.rgb[2], globals.uMVCapColor.value.w);
    }
  }

  return new Building(file.name, doc, data, gltf.scene, nodeObjects, nodeParent, nodeNames, parts, bounds);
}

// Every building mesh carries the painted LOIS class per vertex, all zeros until a face is painted.
function addLoisFace(geometry: BufferGeometry) {
  if (geometry.getAttribute('loisFace')) return;
  const count = geometry.getAttribute('position')?.count ?? 0;
  geometry.setAttribute('loisFace', new BufferAttribute(new Float32Array(count), 1));
}

export function triangleCountOf(geometry: BufferGeometry): number {
  const index = geometry.getIndex();
  return Math.floor((index ? index.count : geometry.getAttribute('position')?.count ?? 0) / 3);
}

function isNode(gltf: GLTF, object: Object3D): boolean {
  const association = gltf.parser.associations.get(object) as { nodes?: number } | undefined;
  return !!association && association.nodes !== undefined;
}
