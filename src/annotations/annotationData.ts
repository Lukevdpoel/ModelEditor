import type { GlbDocument } from '../project/glb';

// The annotations of extras.kerkmodel: numbered points on the building, each with pages of a picture
// and a text. Pictures live in the file's binary part as glTF images. Layout: ProjectFileFormat.md in
// the Unity project.

// A dot floats this far off the surface it was placed on, in metres, so its own wall does not hide it.
export const SURFACE_OFFSET = 0.08;

export interface Picture {
  bytes: Uint8Array;
  mime: string;
  name: string;
  url: string;
  width: number;
  height: number;
}

export interface AnnotationPage {
  picture: Picture | null;
  text: string;
  extra: Record<string, unknown>;
}

export interface Annotation {
  name: string;
  order: number;
  // The part the dot sits on, or null for a point in scene space.
  node: number | null;
  // The dot itself, in the node's own space.
  point: [number, number, number];
  // Surface direction at the point, same space, or null.
  normal: [number, number, number] | null;
  // The node that lights up when it opens, or null for node.
  highlight: number | null;
  hideWhenBehindModel: boolean;
  pages: AnnotationPage[];
  extra: Record<string, unknown>;
}

export function hasContent(page: AnnotationPage): boolean {
  return page.picture !== null || page.text.trim().length > 0;
}

// Pictures are decoded once here, so their size is known and a broken one is left out.
export async function readAnnotations(doc: GlbDocument, validNode: (n: unknown) => n is number): Promise<Annotation[]> {
  const raw = doc.json?.extras?.kerkmodel?.annotations;
  if (!Array.isArray(raw)) return [];

  const pictures = new Map<number, Promise<Picture | null>>();
  const pictureAt = (index: unknown): Promise<Picture | null> => {
    if (!Number.isInteger(index)) return Promise.resolve(null);
    let found = pictures.get(index as number);
    if (!found) {
      found = imageFromFile(doc, index as number);
      pictures.set(index as number, found);
    }
    return found;
  };

  const out: Annotation[] = [];
  for (const entry of raw) {
    const p = entry?.point;
    if (!Array.isArray(p) || p.length < 3) continue;
    const { name, order, node, point, normal, highlight, hideWhenBehindModel, pages, ...extra } = entry;
    const n = Array.isArray(normal) && normal.length >= 3 ? (normal.slice(0, 3).map(Number) as [number, number, number]) : null;
    const readPages: AnnotationPage[] = [];
    for (const page of Array.isArray(pages) ? pages : []) {
      const { image, text, ...pageExtra } = page ?? {};
      readPages.push({ picture: await pictureAt(image), text: typeof text === 'string' ? text : '', extra: pageExtra });
    }
    out.push({
      name: typeof name === 'string' ? name : '',
      order: Number.isFinite(order) ? order : 0,
      node: node !== null && validNode(node) ? node : null,
      point: point.slice(0, 3).map(Number) as [number, number, number],
      normal: n,
      highlight: highlight !== null && highlight !== undefined && validNode(highlight) ? highlight : null,
      hideWhenBehindModel: hideWhenBehindModel === undefined ? true : !!hideWhenBehindModel,
      pages: readPages,
      extra,
    });
  }
  return out;
}

async function imageFromFile(doc: GlbDocument, index: number): Promise<Picture | null> {
  const image = doc.json?.images?.[index];
  const view = doc.json?.bufferViews?.[image?.bufferView];
  if (!image || !view || !doc.bin || (view.buffer ?? 0) !== 0) return null;
  const start = view.byteOffset ?? 0;
  const bytes = doc.bin.slice(start, start + view.byteLength);
  return makePicture(bytes, image.mimeType ?? 'image/png', image.name ?? 'Foto');
}

// Null when the browser cannot show it.
export async function makePicture(bytes: Uint8Array, mime: string, name: string): Promise<Picture | null> {
  try {
    const blob = new Blob([bytes as BlobPart], { type: mime });
    const bitmap = await createImageBitmap(blob);
    const picture = { bytes, mime, name, url: URL.createObjectURL(blob), width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return picture;
  } catch (error) {
    console.warn('Could not decode a picture', name, error);
    return null;
  }
}

export function cloneAnnotations(list: Annotation[]): Annotation[] {
  return list.map((a) => ({
    ...a,
    point: [...a.point] as [number, number, number],
    normal: a.normal ? ([...a.normal] as [number, number, number]) : null,
    pages: a.pages.map((p) => ({ ...p })),
  }));
}

// Puts the annotations into the file, and their pictures into its binary part. The binary part is
// built anew: geometry and pictures the model's own materials use are copied over unchanged, pictures
// no annotation uses any more are dropped, and the annotations' pictures are added once each.
export function writeAnnotations(doc: GlbDocument, list: Annotation[]) {
  const json = doc.json;
  const pictures: Picture[] = [];
  for (const a of list) for (const p of a.pages) if (p.picture && !pictures.includes(p.picture)) pictures.push(p.picture);
  const imageOf = rebuildBinary(doc, pictures);

  json.extras ??= {};
  json.extras.kerkmodel ??= { format: 'kerkmodel', version: 1 };
  json.extras.kerkmodel.annotations = list.map((a) => ({
    ...a.extra,
    name: a.name,
    order: a.order,
    node: a.node,
    point: [...a.point],
    ...(a.normal ? { normal: [...a.normal] } : {}),
    highlight: a.highlight,
    hideWhenBehindModel: a.hideWhenBehindModel,
    pages: a.pages.filter(hasContent).map((p) => ({
      ...p.extra,
      image: p.picture ? imageOf.get(p.picture) ?? null : null,
      text: p.text,
    })),
  }));
}

function rebuildBinary(doc: GlbDocument, pictures: Picture[]): Map<Picture, number> {
  const json = doc.json;
  const oldBin = doc.bin ?? new Uint8Array(0);
  const oldImages: any[] = json.images ?? [];
  const oldViews: any[] = json.bufferViews ?? [];

  // Images the model itself uses through its textures stay, in their order.
  const keepImage = new Set<number>();
  for (const texture of json.textures ?? []) {
    if (Number.isInteger(texture.source)) keepImage.add(texture.source);
    for (const ext of Object.values(texture.extensions ?? {}) as any[]) {
      if (Number.isInteger(ext?.source)) keepImage.add(ext.source);
    }
  }
  const imageIndex = new Map<number, number>();
  const images: any[] = [];
  oldImages.forEach((image, i) => {
    if (!keepImage.has(i)) return;
    imageIndex.set(i, images.length);
    images.push(image);
  });
  for (const texture of json.textures ?? []) {
    if (Number.isInteger(texture.source)) texture.source = imageIndex.get(texture.source);
    for (const ext of Object.values(texture.extensions ?? {}) as any[]) {
      if (Number.isInteger(ext?.source)) ext.source = imageIndex.get(ext.source);
    }
  }

  // Every buffer view still referred to, from accessors, extensions and the kept images.
  const used = new Set<number>();
  walkViews(json, (v) => used.add(v));
  for (const image of images) if (Number.isInteger(image.bufferView)) used.add(image.bufferView);

  const chunks: { bytes: Uint8Array; at: number }[] = [];
  let length = 0;
  const place = (bytes: Uint8Array): number => {
    length = (length + 3) & ~3;
    const at = length;
    chunks.push({ bytes, at });
    length += bytes.length;
    return at;
  };

  const viewIndex = new Map<number, number>();
  const views: any[] = [];
  oldViews.forEach((view, i) => {
    if (!used.has(i)) return;
    viewIndex.set(i, views.length);
    if ((view.buffer ?? 0) !== 0) {
      views.push(view);
      return;
    }
    const start = view.byteOffset ?? 0;
    const at = place(oldBin.subarray(start, start + view.byteLength));
    views.push({ ...view, buffer: 0, byteOffset: at });
  });
  walkViews(json, (v) => viewIndex.get(v) ?? v, true);
  for (const image of images) if (Number.isInteger(image.bufferView)) image.bufferView = viewIndex.get(image.bufferView);

  const imageOf = new Map<Picture, number>();
  for (const picture of pictures) {
    const at = place(picture.bytes);
    views.push({ buffer: 0, byteOffset: at, byteLength: picture.bytes.length });
    imageOf.set(picture, images.length);
    images.push({ name: picture.name, bufferView: views.length - 1, mimeType: picture.mime });
  }

  const bin = new Uint8Array((length + 3) & ~3);
  for (const chunk of chunks) bin.set(chunk.bytes, chunk.at);
  doc.bin = bin;

  if (images.length) json.images = images;
  else delete json.images;
  if (views.length) json.bufferViews = views;
  else delete json.bufferViews;
  json.buffers ??= [{}];
  json.buffers[0].byteLength = bin.length;
  return imageOf;
}

// Calls visit for every "bufferView" number outside images, bufferViews and extras. With rewrite set,
// puts back what visit returns.
function walkViews(json: any, visit: (view: number) => any, rewrite = false) {
  const skip = new Set(['images', 'bufferViews', 'buffers', 'extras']);
  const walk = (node: any) => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
    } else if (node && typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) {
        if (key === 'bufferView' && Number.isInteger(value)) {
          const result = visit(value as number);
          if (rewrite) node[key] = result;
        } else if (typeof value === 'object') {
          walk(value);
        }
      }
    }
  };
  for (const [key, value] of Object.entries(json)) if (!skip.has(key)) walk(value);
}
