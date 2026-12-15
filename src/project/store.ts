// Where project files live in a browser. "Opslaan" keeps the file in this browser's own storage
// (IndexedDB, per site address), and at startup that copy wins over the file shipped with the site.
// Downloading hands the same bytes to the Downloads folder, so work can leave the browser.

const DB_NAME = 'kerkmodel';
const STORE = 'files';
const CURRENT = 'current';

export const SHIPPED_FILE = 'Kerkmodel/Kerk_Alles.glb';

export interface StoredFile {
  name: string;
  bytes: ArrayBuffer;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = run(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function loadStored(): Promise<StoredFile | null> {
  try {
    const value = await withStore<StoredFile | undefined>('readonly', (s) => s.get(CURRENT));
    return value && value.bytes ? value : null;
  } catch (error) {
    console.warn('Could not read the browser copy of the project file', error);
    return null;
  }
}

export async function saveStored(file: StoredFile): Promise<void> {
  await withStore('readwrite', (s) => s.put(file, CURRENT));
}

export async function clearStored(): Promise<void> {
  await withStore('readwrite', (s) => s.delete(CURRENT));
}

// The site at this address used to be the Unity browser build, which saved into its own storage: the
// IndexedDB database "/idbfs", one entry per file keyed by its path, the project files under
// ".../Kerkmodel/<name>.glb". The first time this app starts in a browser that has none of its own, it
// takes the newest of those, so work saved there is not lost. Only once: going back to the shipped model
// must not bring the old copy back.
const UNITY_DB = '/idbfs';
const UNITY_CHECKED = 'kerkmodel.unityImportChecked';

export async function importUnityCopy(): Promise<StoredFile | null> {
  try {
    if (localStorage.getItem(UNITY_CHECKED)) return null;
    localStorage.setItem(UNITY_CHECKED, '1');
  } catch {
    return null;
  }
  try {
    // Opening a database that does not exist creates it, so look first. Browsers without databases()
    // are skipped rather than left with an empty one.
    if (typeof indexedDB.databases !== 'function') return null;
    if (!(await indexedDB.databases()).some((d) => d.name === UNITY_DB)) return null;
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(UNITY_DB);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      if (!db.objectStoreNames.contains('FILE_DATA')) return null;
      const store = db.transaction('FILE_DATA').objectStore('FILE_DATA');
      const [keys, values] = await Promise.all([
        request<IDBValidKey[]>(store.getAllKeys()),
        request<{ timestamp?: Date | number; contents?: ArrayBuffer | ArrayBufferView }[]>(store.getAll()),
      ]);
      let best: { name: string; bytes: ArrayBuffer; time: number } | null = null;
      keys.forEach((key, i) => {
        const path = String(key);
        const match = /\/Kerkmodel\/([^/]+)\.glb$/i.exec(path);
        if (!match || /\.vorige$/i.test(match[1])) return;
        const bytes = toBuffer(values[i]?.contents);
        if (!bytes || !isGlb(bytes)) return;
        const time = new Date(values[i].timestamp ?? 0).getTime() || 0;
        if (!best || time > best.time) best = { name: match[1], bytes, time };
      });
      if (!best) return null;
      const found = best as { name: string; bytes: ArrayBuffer; time: number };
      console.info(`Took over ${found.name}.glb saved by the earlier version of this site`);
      return { name: found.name, bytes: found.bytes };
    } finally {
      db.close();
    }
  } catch (error) {
    console.warn('Could not read the earlier version\'s saved files', error);
    return null;
  }
}

function request<T>(r: IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result as T);
    r.onerror = () => reject(r.error);
  });
}

function toBuffer(contents: ArrayBuffer | ArrayBufferView | undefined): ArrayBuffer | null {
  if (!contents) return null;
  if (contents instanceof ArrayBuffer) return contents.slice(0);
  if (ArrayBuffer.isView(contents)) {
    return contents.buffer.slice(contents.byteOffset, contents.byteOffset + contents.byteLength) as ArrayBuffer;
  }
  return null;
}

function isGlb(bytes: ArrayBuffer): boolean {
  return bytes.byteLength > 20 && new DataView(bytes).getUint32(0, true) === 0x46546c67;
}

export async function fetchShipped(): Promise<StoredFile> {
  const response = await fetch(SHIPPED_FILE);
  if (!response.ok) throw new Error(`Could not fetch ${SHIPPED_FILE}: ${response.status}`);
  const name = SHIPPED_FILE.split('/').pop()!.replace(/\.glb$/i, '');
  return { name, bytes: await response.arrayBuffer() };
}

export function download(bytes: Uint8Array, fileName: string): void {
  downloadBlob(new Blob([bytes as BlobPart], { type: 'model/gltf-binary' }), fileName);
}

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
