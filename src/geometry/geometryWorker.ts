import { buildClosure } from './shellCloser';
import { buildEdges } from './edgeDrawing';

export type GeometryJob =
  | { id: number; kind: 'closure'; positions: Float32Array; indices: Uint32Array }
  | { id: number; kind: 'edges'; positions: Float32Array; indices: Uint32Array; creaseAngle: number };

self.onmessage = (event: MessageEvent<GeometryJob>) => {
  const job = event.data;
  try {
    if (job.kind === 'closure') {
      const result = buildClosure(job.positions, job.indices);
      const transfer: Transferable[] = [];
      if (result.positions) transfer.push(result.positions.buffer);
      if (result.indices) transfer.push(result.indices.buffer);
      (self as unknown as Worker).postMessage({ id: job.id, result }, transfer);
    } else {
      const result = buildEdges(job.positions, job.indices, job.creaseAngle);
      const transfer: Transferable[] = result
        ? [result.positions.buffer, result.other.buffer, result.extra.buffer, result.indices.buffer]
        : [];
      (self as unknown as Worker).postMessage({ id: job.id, result }, transfer);
    }
  } catch (error) {
    (self as unknown as Worker).postMessage({ id: job.id, error: String(error) });
  }
};
