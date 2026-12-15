import type { ClosureResult } from './shellCloser';
import type { LineGeometry } from './edgeDrawing';
import type { GeometryJob } from './geometryWorker';

// A few workers that take geometry jobs in turn, so a large model's closures and drawings are worked
// out next to each other and the view keeps turning meanwhile.

type Pending = { resolve: (value: any) => void; reject: (error: Error) => void };

let workers: Worker[] = [];
let nextWorker = 0;
let nextId = 1;
const pending = new Map<number, Pending>();

function pool(): Worker[] {
  if (workers.length > 0) return workers;
  const count = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
  for (let i = 0; i < count; i++) {
    const worker = new Worker(new URL('./geometryWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event) => {
      const { id, result, error } = event.data;
      const job = pending.get(id);
      if (!job) return;
      pending.delete(id);
      if (error) job.reject(new Error(error));
      else job.resolve(result);
    };
    workers.push(worker);
  }
  return workers;
}

type JobWithoutId = GeometryJob extends infer J ? (J extends GeometryJob ? Omit<J, 'id'> : never) : never;

function run<T>(job: JobWithoutId): Promise<T> {
  const list = pool();
  const id = nextId++;
  const worker = list[nextWorker++ % list.length];
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    // Copies, so the geometry's own arrays stay with the page.
    worker.postMessage({ ...job, id });
  });
}

export function closureOf(positions: Float32Array, indices: Uint32Array): Promise<ClosureResult> {
  return run<ClosureResult>({ kind: 'closure', positions, indices });
}

export function edgesOf(positions: Float32Array, indices: Uint32Array, creaseAngle: number): Promise<LineGeometry | null> {
  return run<LineGeometry | null>({ kind: 'edges', positions, indices, creaseAngle });
}
