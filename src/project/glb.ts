// A .glb is a 12 byte header, a JSON chunk and an optional binary chunk. Saving only ever replaces
// the JSON, so the geometry bytes, and with them every node index the project data points at, stay
// exactly as they were.

const MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;

export interface GlbDocument {
  json: any;
  bin: Uint8Array | null;
}

export function readGlb(buffer: ArrayBuffer): GlbDocument {
  const view = new DataView(buffer);
  if (buffer.byteLength < 20 || view.getUint32(0, true) !== MAGIC) {
    throw new Error('Not a glTF binary file');
  }
  if (view.getUint32(4, true) !== 2) throw new Error('Only glTF 2.0 is supported');

  let json: any = null;
  let bin: Uint8Array | null = null;
  let offset = 12;
  const total = Math.min(view.getUint32(8, true), buffer.byteLength);

  while (offset + 8 <= total) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (type === JSON_CHUNK) {
      json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, start, length)));
    } else if (type === BIN_CHUNK && bin === null) {
      bin = new Uint8Array(buffer, start, length);
    }
    offset = start + length;
  }

  if (json === null) throw new Error('glTF binary file has no JSON chunk');
  return { json, bin };
}

export function writeGlb(doc: GlbDocument): Uint8Array {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(doc.json));
  const jsonLength = pad4(jsonBytes.length);
  const binLength = doc.bin ? pad4(doc.bin.length) : 0;
  const total = 12 + 8 + jsonLength + (doc.bin ? 8 + binLength : 0);

  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);

  view.setUint32(12, jsonLength, true);
  view.setUint32(16, JSON_CHUNK, true);
  out.set(jsonBytes, 20);
  out.fill(0x20, 20 + jsonBytes.length, 20 + jsonLength);

  if (doc.bin) {
    const at = 20 + jsonLength;
    view.setUint32(at, binLength, true);
    view.setUint32(at + 4, BIN_CHUNK, true);
    out.set(doc.bin, at + 8);
  }

  return out;
}

function pad4(n: number): number {
  return (n + 3) & ~3;
}
