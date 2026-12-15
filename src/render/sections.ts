import { BufferAttribute, BufferGeometry, Box3, Mesh, PlaneGeometry, Quaternion, Scene, Vector3, Vector4 } from 'three';
import type { Building, Part } from '../model/building';
import { closureOf } from '../geometry/workerPool';
import { INERT_PLANE, MAX_PLANES, globals } from './globals';
import { capMaterial, countMaterial } from './materials';

// Port of SectionController. Six cuts, one from each side of the building, each an amount from 0 (none)
// to 1 (all the way through). Pushes the planes to every material, places a cap square in each active
// plane, and prepares the cap count: every mesh counts through itself when it is closed and faces
// outward, or through a patched closed copy from the shell closer, worked out in workers.

export const CUT_SIDES = ['front', 'back', 'left', 'right', 'top', 'bottom'] as const;
export type CutSide = (typeof CUT_SIDES)[number];

const COUNT_ORDER = 1;
const CAP_ORDER = 2;

export class Sections {
  readonly amounts: Record<CutSide, number> = { front: 0, back: 0, left: 0, right: 0, top: 0, bottom: 0 };
  fillCuts = true;

  private building: Building | null = null;
  private bounds = new Box3();
  private readonly caps: Mesh[] = [];
  private readonly capPlanes: { value: Vector4 }[] = [];
  private readonly countMeshes: Mesh[] = [];
  private activeCount = 0;
  private preparing = 0;

  constructor(private readonly scene: Scene, private readonly changed: () => void) {
    const quad = new PlaneGeometry(1, 1);
    for (let i = 0; i < MAX_PLANES; i++) {
      const plane = { value: INERT_PLANE.clone() };
      const cap = new Mesh(quad, capMaterial(plane));
      cap.renderOrder = CAP_ORDER;
      cap.receiveShadow = true;
      cap.visible = false;
      cap.frustumCulled = false;
      this.caps.push(cap);
      this.capPlanes.push(plane);
      scene.add(cap);
    }
  }

  get anyCut(): boolean {
    return CUT_SIDES.some((s) => this.amounts[s] > 0.0001);
  }

  // Called on every model switch. Starts working out the count shapes in the background. Until they are
  // ready the cuts show the backfaces standing in for the cut faces.
  async prepare(building: Building, bounds: Box3): Promise<void> {
    this.building = building;
    this.bounds = bounds.clone();
    const run = ++this.preparing;
    for (const m of this.countMeshes) m.removeFromParent();
    this.countMeshes.length = 0;
    this.push();

    const byGeometry = new Map<BufferGeometry, Promise<BufferGeometry | null>>();
    const jobs: Promise<void>[] = [];

    for (const part of building.parts) {
      for (const pm of part.meshes) {
        const geometry = pm.mesh.geometry;
        let shape = byGeometry.get(geometry);
        if (!shape) {
          shape = countShape(geometry);
          byGeometry.set(geometry, shape);
        }
        jobs.push(
          shape.then((g) => {
            if (run !== this.preparing || !g) return;
            this.addCount(part, pm.mesh, g);
          }),
        );
      }
    }

    await Promise.all(jobs);
    if (run === this.preparing) this.syncCount();
    this.changed();
  }

  private addCount(part: Part, mesh: Mesh, geometry: BufferGeometry) {
    const pm = part.meshes.find((m) => m.mesh === mesh)!;
    for (const side of ['front', 'back'] as const) {
      const count = new Mesh(geometry, countMaterial(part.uniforms, side));
      count.renderOrder = COUNT_ORDER;
      count.castShadow = false;
      count.receiveShadow = false;
      count.visible = false;
      mesh.add(count);
      pm.count.push(count);
      this.countMeshes.push(count);
    }
  }

  setAmount(side: CutSide, amount: number) {
    this.amounts[side] = Math.min(1, Math.max(0, amount));
    this.push();
  }

  clearAll() {
    for (const s of CUT_SIDES) this.amounts[s] = 0;
    this.push();
  }

  // True when a world point has been cut away, so picking can skip it.
  isClipped(point: Vector3): boolean {
    const planes = globals.uMVPlanes.value;
    for (let i = 0; i < this.activeCount; i++) {
      const p = planes[i];
      if (p.x * point.x + p.y * point.y + p.z * point.z + p.w > 0) return true;
    }
    return false;
  }

  // The count only runs while something is cut and cuts are filled. Each count mesh is a child of its
  // part's mesh, so it is drawn only while that mesh is, and the display code keeps it off for ghosts.
  get counting(): boolean {
    return this.fillCuts && this.activeCount > 0;
  }

  syncCount() {
    if (!this.building) return;
    const on = this.counting;
    for (const part of this.building.parts) {
      for (const pm of part.meshes) {
        const solid = pm.mesh.material === pm.solid && pm.solid.visible;
        for (const c of pm.count) c.visible = on && solid;
      }
    }
  }

  push() {
    const planes = globals.uMVPlanes.value;
    let count = 0;
    const building = this.building;

    if (building && !this.bounds.isEmpty()) {
      const axes = sideDirections(building.data.model.frontFacing);
      for (const side of CUT_SIDES) {
        const amount = this.amounts[side];
        if (amount <= 0.0001 || count >= MAX_PLANES) continue;

        const normal = axes[side];
        const [low, high] = extent(this.bounds, normal);
        const margin = Math.max(0.001, (high - low) * 0.001);
        const cut = high + margin + (low - margin - (high + margin)) * amount;
        planes[count].set(normal.x, normal.y, normal.z, -cut);
        count++;
      }
    }

    for (let i = count; i < MAX_PLANES; i++) planes[i].copy(INERT_PLANE);
    this.activeCount = count;
    globals.uMVPlaneCount.value = count;
    globals.uMVCapColor.value.w = this.fillCuts ? 1 : 0;

    this.placeCaps(count);
    this.syncCount();
    this.changed();
  }

  private placeCaps(count: number) {
    const building = this.building;
    const shown = this.fillCuts && building ? count : 0;
    const centre = new Vector3();
    const size = this.bounds.isEmpty() ? 1 : this.bounds.getSize(new Vector3()).length() * 2;
    if (!this.bounds.isEmpty()) this.bounds.getCenter(centre);

    for (let i = 0; i < MAX_PLANES; i++) {
      const cap = this.caps[i];
      if (i >= shown) {
        cap.visible = false;
        continue;
      }
      const plane = globals.uMVPlanes.value[i];
      const normal = new Vector3(plane.x, plane.y, plane.z);
      const offset = normal.dot(centre) + plane.w;
      cap.position.copy(centre).addScaledVector(normal, -offset);
      cap.quaternion.copy(new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), normal));
      cap.scale.set(size, size, 1);
      this.capPlanes[i].value.copy(plane);
      cap.visible = true;
    }
  }
}

// The outward direction of each side of the building, in glTF space. frontFacing is degrees clockwise
// seen from above, from the root's forward axis as Unity saw it. glTF mirrors Unity's X axis, so
// Unity's (sin, 0, cos) becomes (-sin, 0, cos) here. Left and right are as seen by someone standing in
// front of the building, looking at it.
export function sideDirections(frontFacing: number): Record<CutSide, Vector3> {
  const yaw = (frontFacing * Math.PI) / 180;
  const front = new Vector3(-Math.sin(yaw), 0, Math.cos(yaw));
  const up = new Vector3(0, 1, 0);
  const viewerRight = new Vector3().crossVectors(front.clone().negate(), up);
  return {
    front,
    back: front.clone().negate(),
    right: viewerRight,
    left: viewerRight.clone().negate(),
    top: up,
    bottom: up.clone().negate(),
  };
}

function extent(box: Box3, normal: Vector3): [number, number] {
  let low = Infinity, high = -Infinity;
  for (let i = 0; i < 8; i++) {
    const x = i & 1 ? box.max.x : box.min.x;
    const y = i & 2 ? box.max.y : box.min.y;
    const z = i & 4 ? box.max.z : box.min.z;
    const d = normal.x * x + normal.y * y + normal.z * z;
    low = Math.min(low, d);
    high = Math.max(high, d);
  }
  return [low, high];
}

async function countShape(geometry: BufferGeometry): Promise<BufferGeometry | null> {
  const position = geometry.getAttribute('position');
  if (!position) return null;
  const positions = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i++) {
    positions[i * 3] = position.getX(i);
    positions[i * 3 + 1] = position.getY(i);
    positions[i * 3 + 2] = position.getZ(i);
  }
  const index = geometry.getIndex();
  const indices = index
    ? Uint32Array.from(index.array as ArrayLike<number>)
    : Uint32Array.from({ length: position.count }, (_, i) => i);

  try {
    const result = await closureOf(positions, indices);
    if (result.none) return null;
    if (result.sourceIsClosed) return geometry;
    const closed = new BufferGeometry();
    closed.setAttribute('position', new BufferAttribute(result.positions!, 3));
    closed.setIndex(new BufferAttribute(result.indices!, 1));
    closed.computeBoundingSphere();
    closed.computeBoundingBox();
    return closed;
  } catch (error) {
    console.warn('Could not work out the cap count shape of a mesh', error);
    return null;
  }
}
