import { Color, Group, LoadingManager, Mesh, MeshStandardMaterial, SRGBColorSpace, type Material, type Object3D, type Texture } from 'three';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import type { StoredFile } from '../project/store';

// Opening a model file as a building, the counterpart of ObjReader, FbxReader and ImportedScene. A GLB is
// a project file already. An OBJ or FBX is read with three.js's own loaders and written out as a GLB,
// which then opens like any project file, so everything after this point is the same for all three.
//
// The browser gives no folder next to the file, so an OBJ's .mtl and the pictures of either are found
// among the files chosen with it, by name.

export class OpenError extends Error {}

const DEFAULT_COLOUR = new Color().setRGB(0.82, 0.8, 0.76, SRGBColorSpace);
const DEFAULT_SMOOTHNESS = 0.25;

export function isModelFile(name: string): boolean {
  return /\.(glb|obj|fbx)$/i.test(name);
}

export async function readModelFiles(files: File[]): Promise<StoredFile> {
  const main = files.find((f) => isModelFile(f.name));
  if (!main) throw new OpenError('no model file chosen');
  const name = main.name.replace(/\.[^.]+$/, '');
  const extension = main.name.slice(main.name.lastIndexOf('.')).toLowerCase();
  if (extension === '.glb') return { name, bytes: await main.arrayBuffer() };

  const side = new Map<string, string>();
  const urls: string[] = [];
  for (const f of files) {
    if (f === main) continue;
    const url = URL.createObjectURL(f);
    urls.push(url);
    side.set(baseName(f.name), url);
  }
  // Pictures are fetched while the materials are made. Waiting for the manager catches them all, missing
  // ones too, which count as done once they fail.
  let started = false;
  let finished!: () => void;
  const done = new Promise<void>((resolve) => (finished = resolve));
  const manager = new LoadingManager(finished, undefined, (url) => console.warn('Picture not found:', url));
  manager.onStart = () => (started = true);
  manager.setURLModifier((url) => {
    if (url.startsWith('blob:') || url.startsWith('data:')) return url;
    return side.get(baseName(decodeURIComponent(url))) ?? url;
  });

  try {
    // Materials the file really describes. The rest are a loader's own white stand-ins.
    const authored = new Set<Material>();
    const model = extension === '.obj' ? await readObj(main, files, manager, authored) : await readFbx(main, manager, authored);
    if (started) await done;

    const root = new Group();
    root.name = name;
    root.add(model);
    prepare(root, authored);
    let meshes = 0;
    root.traverse((o) => ((o as Mesh).isMesh ? meshes++ : 0));
    if (meshes === 0) throw new OpenError('the file holds no shapes');

    const glb = (await new GLTFExporter().parseAsync(root, { binary: true, onlyVisible: false })) as ArrayBuffer;
    return { name, bytes: glb };
  } finally {
    for (const url of urls) URL.revokeObjectURL(url);
  }
}

async function readObj(main: File, files: File[], manager: LoadingManager, authored: Set<Material>): Promise<Object3D> {
  const text = await main.text();
  const loader = new OBJLoader(manager);
  const library = text.match(/^\s*mtllib\s+(.+?)\s*$/m)?.[1];
  const mtlFile = files.find((f) => library && baseName(f.name) === baseName(library)) ?? files.find((f) => /\.mtl$/i.test(f.name));
  if (mtlFile) {
    const materials = new MTLLoader(manager).parse(await mtlFile.text(), '');
    materials.preload();
    for (const m of Object.values(materials.materials)) authored.add(m as Material);
    loader.setMaterials(materials);
  }
  return loader.parse(text);
}

async function readFbx(main: File, manager: LoadingManager, authored: Set<Material>): Promise<Object3D> {
  const bytes = await main.arrayBuffer();
  const version = fbxVersion(bytes);
  // Like FbxReader, which refuses files older than FBX 2011. three.js reads some of them, badly.
  if (version !== null && version < 7000) throw new OpenError(`FBX version ${version} is too old`);
  const scene = new FBXLoader(manager).parse(bytes, '');
  // FBX keeps its unit in the file, centimetres unless it says otherwise; the building is in metres.
  const unit = Number(scene.userData.unitScaleFactor);
  scene.scale.multiplyScalar((Number.isFinite(unit) && unit > 0 ? unit : 1) / 100);
  scene.traverse((o) => {
    const m = (o as Mesh).material;
    if (m) for (const one of Array.isArray(m) ? m : [m]) authored.add(one);
  });
  return scene;
}

function fbxVersion(bytes: ArrayBuffer): number | null {
  const head = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 4096));
  const magic = 'Kaydara FBX Binary';
  if (String.fromCharCode(...head.slice(0, magic.length)) === magic) return new DataView(bytes).getUint32(23, true);
  const text = new TextDecoder().decode(head);
  const m = text.match(/FBXVersion:\s*(\d+)/);
  return m ? Number(m[1]) : null;
}

// Only shapes go into the building: lights, cameras and helpers from the file are left out, and every
// material becomes a plain one with a colour and maybe a picture, as the building's own materials are.
function prepare(root: Object3D, authored: Set<Material>) {
  const leave: Object3D[] = [];
  const made = new Map<Material, MeshStandardMaterial>();
  root.traverse((o) => {
    const anyO = o as any;
    if (anyO.isLight || anyO.isCamera || anyO.isLine || anyO.isPoints || anyO.isSprite) {
      leave.push(o);
      return;
    }
    if (!(o as Mesh).isMesh) return;
    const mesh = o as Mesh;
    o.visible = true;
    if (!mesh.geometry.getAttribute('normal')) mesh.geometry.computeVertexNormals();
    const convert = (m: Material) => {
      let out = made.get(m);
      if (!out) {
        out = plain(m, authored.has(m));
        made.set(m, out);
      }
      return out;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(convert) : convert(mesh.material);
  });
  for (const o of leave) o.removeFromParent();
}

function plain(source: Material, authored: boolean): MeshStandardMaterial {
  const s = source as any;
  // A material the file does not describe gets the stone grey ImportedScene uses.
  const hasColour = authored && s.color instanceof Color;
  const map: Texture | null = s.map && s.map.image && (s.map.image.width ?? 0) > 0 ? s.map : null;
  const shininess = typeof s.shininess === 'number' ? s.shininess : null;
  const smoothness = shininess === null ? DEFAULT_SMOOTHNESS : Math.sqrt(Math.min(Math.max(shininess, 0), 1000) / 1000);
  const out = new MeshStandardMaterial({
    name: source.name,
    color: hasColour ? s.color.clone() : DEFAULT_COLOUR.clone(),
    map,
    metalness: 0,
    roughness: 1 - smoothness,
  });
  if (map) map.colorSpace = SRGBColorSpace;
  return out;
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop()!.toLowerCase();
}
