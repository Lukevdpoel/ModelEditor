import { Mesh } from 'three';
import { MeshBVH, acceleratedRaycast } from 'three-mesh-bvh';

// Hit tests (clicking a part, the LOIS brush, whether an annotation dot is hidden) go through a bounds
// tree per geometry instead of testing every triangle, which took about 7 ms a ray over the church, the
// counterpart of the colliders Unity's physics raycasts use. 'indirect' leaves the index buffer as it is,
// so faceIndex still counts triangles in the file's order, which face painting depends on. A mesh
// without a tree is tested the plain way, so a geometry swapped in later (painting makes a copy) only
// costs until its tree is made, on its first hit test.

Mesh.prototype.raycast = acceleratedRaycast;

const IDLE_SLICE_MS = 8;
let generation = 0;

export function ensureHitTest(meshes: Iterable<Mesh>) {
  for (const mesh of meshes) {
    const geometry = mesh.geometry;
    if (!geometry.boundsTree && geometry.getAttribute('position')) {
      geometry.boundsTree = new MeshBVH(geometry, { indirect: true });
    }
  }
}

// Makes the trees ahead of time a few at a time while the page is idle, so the first click does not
// wait for all of them. Calling it again (another building) stops the previous run.
export function prepareHitTests(meshes: Mesh[]) {
  const mine = ++generation;
  let next = 0;
  const idle = (work: () => void) =>
    'requestIdleCallback' in window ? window.requestIdleCallback(work, { timeout: 500 }) : globalThis.setTimeout(work, 16);
  const step = () => {
    if (mine !== generation) return;
    const until = performance.now() + IDLE_SLICE_MS;
    while (next < meshes.length && performance.now() < until) ensureHitTest([meshes[next++]]);
    if (next < meshes.length) idle(step);
  };
  idle(step);
}
