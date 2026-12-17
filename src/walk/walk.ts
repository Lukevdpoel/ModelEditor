import { MathUtils, Mesh, MeshStandardMaterial, PlaneGeometry, Raycaster, Vector3 } from 'three';
import type { App } from '../app';
import { ensureHitTest } from '../geometry/raycastIndex';
import { handheld } from '../device';

// Walking through the building at eye height, standing on whatever is drawn below and stopped by walls,
// so stairs and floors carry you and doorways lead in. The same rules carry a VR headset (vr.ts) and the
// phone held up as a window (phoneWindow.ts).
//
// Mouse: drag to look around, as in a street view: the view follows the hand. The held buttons in the
// Beeld menu move and turn, the wheel steps forward and back. Keyboard extras, as in a game: W A S D or the
// arrows, Q and E turn, Shift goes faster. Touch: one finger looks, the buttons walk.
//
// Everything is in metres, the unit of the project files.

export const EYE_HEIGHT = 1.5;
// How close the eyes come to a wall, and the highest step taken without climbing.
const RADIUS = 0.3;
export const STEP_HEIGHT = 0.45;
export const WALK_SPEED = 1.4;
// On a phone every step covers this many times its real length, so the building can be crossed by touch
// without walking for minutes. Eye height and the walls stay true to size.
export const STRIDE = handheld ? 4 : 1;
const FAST = 2.5;
const GRAVITY = 9.81;
// Degrees a second for the turn buttons and keys.
const TURN_SPEED = 70;
const WALK_FOV = 65;
// How far in front of the building the walk starts.
const START_DISTANCE = 15;
// Rays per side of the grid that looks for the ground level, and the height steps it counts in.
const GROUND_GRID = 16;
const GROUND_BUCKET = 0.1;
// Free height above a surface for it to count as somewhere to stand.
const HEADROOM = 2;
const WHEEL_STEP = 0.6;
const MAX_PITCH = MathUtils.degToRad(80);
// Heights above the feet where a step forward checks for a wall: above a stair, the waist, the eyes.
const WALL_HEIGHTS = [STEP_HEIGHT + 0.1, 1.0, EYE_HEIGHT - 0.1];

// Forward, sideways to the right, turn to the left.
const KEYS: Record<string, [number, number, number]> = {
  KeyW: [1, 0, 0],
  ArrowUp: [1, 0, 0],
  KeyS: [-1, 0, 0],
  ArrowDown: [-1, 0, 0],
  KeyD: [0, 1, 0],
  KeyA: [0, -1, 0],
  ArrowLeft: [0, 0, 1],
  ArrowRight: [0, 0, -1],
  KeyQ: [0, 0, 1],
  KeyE: [0, 0, -1],
};

const UP = new Vector3(0, 1, 0);
const DOWN = new Vector3(0, -1, 0);

export class Walk {
  active = false;
  // Off: walls stop you. On: walls are passed through, floors still carry you.
  throughWalls = false;
  readonly feet = new Vector3();
  yaw = 0;
  pitch = 0;
  // Held buttons on the walk pad: forward (1) or back (-1), turn left (1) or right (-1).
  readonly held = { forward: 0, turn: 0 };
  private fall = 0;
  private eye = 0;
  private unsettled = true;
  private readonly start = { feet: new Vector3(), yaw: 0 };
  // A spot on the main floor under a roof, nearest the middle, for "Naar binnen". Null when the search
  // found no roofed floor.
  private inside: Vector3 | null = null;
  // Where there is nothing to stand on, as around the building, you stand at this height.
  groundLevel = 0;
  private before: { position: Vector3; target: Vector3; fov: number } | null = null;
  private readonly keys = new Set<string>();
  private fast = false;
  private look: { id: number; x: number; y: number } | null = null;
  private meshes: Mesh[] | null = null;
  private readonly ray = new Raycaster();
  // A plain ground at the ground level while walking, so the building does not float in the sky. It is
  // not part of the building, so nothing picks it, cuts it or stands on it: the ground level does that.
  private readonly ground = new Mesh(new PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new MeshStandardMaterial({ color: 0x8f8a7c, roughness: 1 }));

  constructor(private readonly app: App) {
    this.ground.name = 'Walk ground';
    this.ground.receiveShadow = true;
    this.ground.visible = false;
    app.viewer.scene.add(this.ground);
    app.viewer.addTicker((dt) => this.tick(dt));
    // A floor can be cut away or a period change under the feet.
    app.onChange(() => (this.unsettled = true));
    this.listen();
  }

  enter() {
    if (this.active || !this.app.building) return;
    const viewer = this.app.viewer;
    const camera = viewer.perspective;
    this.before = { position: camera.position.clone(), target: viewer.controls.target.clone(), fov: camera.fov };
    this.active = true;
    viewer.setWalking(true);
    camera.fov = WALK_FOV;
    camera.updateProjectionMatrix();
    this.findStart();
    this.toStart();
    const size = this.app.bounds.getSize(new Vector3()).length();
    this.ground.scale.setScalar(size * 20);
    this.ground.position.set(this.app.bounds.getCenter(new Vector3()).x, this.groundLevel - 0.02, this.app.bounds.getCenter(new Vector3()).z);
    this.ground.visible = true;
    this.app.notify('state');
  }

  leave() {
    if (!this.active) return;
    if (this.app.vr.active) void this.app.vr.stop();
    if (this.app.phoneWindow.active) void this.app.phoneWindow.stop();
    this.active = false;
    this.ground.visible = false;
    this.keys.clear();
    this.held.forward = 0;
    this.held.turn = 0;
    this.look = null;
    const viewer = this.app.viewer;
    const camera = viewer.perspective;
    if (this.before) {
      camera.fov = this.before.fov;
      camera.updateProjectionMatrix();
      camera.position.copy(this.before.position);
      viewer.controls.target.copy(this.before.target);
    }
    viewer.setWalking(false);
    viewer.controls.update();
    viewer.invalidate();
    this.app.notify('state');
  }

  toStart() {
    this.setPose(this.start.feet, this.start.yaw);
  }

  get canGoInside(): boolean {
    return this.inside !== null;
  }

  // Into the building, since doors in a model are often part of a closed wall. Looks the way the walk
  // began, into the building, away from its front.
  goInside() {
    if (!this.inside) return;
    this.meshes = null;
    this.setPose(this.slide(this.inside, new Vector3()), this.start.yaw);
  }

  // Stands somewhere else, looking level, as after leaving VR.
  setPose(feet: Vector3, yaw: number) {
    this.feet.copy(feet);
    this.yaw = yaw;
    this.pitch = 0;
    this.fall = 0;
    this.meshes = null;
    this.feet.y = Math.max(this.feet.y, this.groundBelow(this.feet.x, this.feet.z, this.feet.y + STEP_HEIGHT));
    this.eye = this.feet.y + EYE_HEIGHT;
    this.unsettled = true;
    this.place();
    this.app.phoneWindow.moveTo(this.feet, this.yaw);
  }

  // Turns the view by degrees, for the Beeld buttons while walking. The phone window only turns, since
  // the phone itself tilts.
  turn(yawDegrees: number, pitchDegrees: number) {
    if (this.app.phoneWindow.active) {
      this.app.phoneWindow.turn(yawDegrees);
      return;
    }
    this.yaw += MathUtils.degToRad(yawDegrees);
    this.pitch = MathUtils.clamp(this.pitch + MathUtils.degToRad(pitchDegrees), -MAX_PITCH, MAX_PITCH);
    this.place();
  }

  // Walks a distance straight ahead, or back for a negative one, lengthened by the stride.
  step(distance: number) {
    this.meshes = null;
    if (this.app.phoneWindow.active) {
      this.app.phoneWindow.step(distance * STRIDE);
      return;
    }
    this.moveBy(this.forward().multiplyScalar(distance * STRIDE));
    this.unsettled = true;
    this.place();
  }

  // In front of the building's front, on the ground there, looking at its middle.
  private findStart() {
    const bounds = this.app.bounds;
    this.groundLevel = this.findGroundLevel();
    const centre = bounds.getCenter(new Vector3());
    const half = bounds.getSize(new Vector3()).multiplyScalar(0.5);
    const front = this.app.frontDirection().clone().setY(0).normalize();
    const reach = Math.abs(front.x) * half.x + Math.abs(front.z) * half.z;
    const feet = centre.clone().addScaledVector(front, reach + START_DISTANCE);
    this.meshes = null;
    feet.y = this.groundBelow(feet.x, feet.z, bounds.max.y + 1);
    this.start.feet.copy(feet);
    this.start.yaw = Math.atan2(front.x, front.z);
  }

  private forward(): Vector3 {
    return new Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
  }

  private tick(dt: number): boolean {
    // Parts come and go with the time and the filters, so the list is made anew each frame, also for
    // the headset, which uses the walk's rules.
    this.meshes = null;
    if (!this.active || this.app.vr.active || this.app.phoneWindow.active) return false;
    let changed = false;

    let forward = this.held.forward;
    let side = 0;
    let turn = this.held.turn;
    for (const code of this.keys) {
      const [f, s, t] = KEYS[code];
      forward += f;
      side += s;
      turn += t;
    }
    if (turn !== 0) {
      this.yaw += MathUtils.degToRad(Math.sign(turn) * TURN_SPEED * dt);
      changed = true;
    }
    if (forward !== 0 || side !== 0) {
      const ahead = this.forward();
      const right = new Vector3(-ahead.z, 0, ahead.x);
      const direction = ahead.multiplyScalar(Math.sign(forward)).addScaledVector(right, Math.sign(side)).normalize();
      this.moveBy(direction.multiplyScalar(WALK_SPEED * (this.fast ? FAST : 1) * STRIDE * dt));
      this.unsettled = true;
      changed = true;
    }
    if (this.unsettled) changed = this.settle(dt) || changed;
    if (changed) this.place();
    return changed;
  }

  // Follows the floor: up a step at once, down by falling. Smooths the eyes over steps, so stairs do not
  // jolt. Returns whether anything still moves.
  private settle(dt: number): boolean {
    const ground = this.groundBelow(this.feet.x, this.feet.z, this.feet.y + STEP_HEIGHT);
    if (this.feet.y <= ground + 1e-4) {
      this.feet.y = ground;
      this.fall = 0;
    } else {
      this.fall += GRAVITY * dt;
      this.feet.y = Math.max(ground, this.feet.y - this.fall * dt);
      if (this.feet.y === ground) this.fall = 0;
    }
    const target = this.feet.y + EYE_HEIGHT;
    this.eye += (target - this.eye) * (1 - Math.exp(-14 * dt));
    if (Math.abs(target - this.eye) < 1e-3) this.eye = target;
    const still = this.eye === target && this.fall === 0;
    if (still) this.unsettled = false;
    return !still;
  }

  private place() {
    const viewer = this.app.viewer;
    const camera = viewer.perspective;
    camera.position.set(this.feet.x, this.eye, this.feet.z);
    camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    camera.updateMatrixWorld();
    viewer.controls.target.copy(camera.position).add(camera.getWorldDirection(new Vector3()).multiplyScalar(2));
    viewer.invalidate();
  }

  // The height of the highest floor below a point, starting the search at fromY. Where there is nothing
  // below at all, as around the building, the ground level counts as ground. Remains below it, such as
  // foundations, can be stepped down onto, and stepping off them brings you back up.
  groundBelow(x: number, z: number, fromY: number): number {
    const bottom = this.app.bounds.min.y;
    const hit = this.cast(new Vector3(x, fromY, z), DOWN, Math.max(0, fromY - bottom) + 0.01);
    return hit ? hit.point.y : this.groundLevel;
  }

  // Models have no ground of their own, and the lowest point is often a foundation or a crypt. Each ray
  // of a grid from above finds the lowest level surface with room to stand above it, and the ground level
  // is the height most of them find: the main floor. Faces are not trusted to point up, since many in
  // the church are flipped.
  private findGroundLevel(): number {
    const bounds = this.app.bounds;
    const meshes = this.app.solidMeshes();
    ensureHitTest(meshes);
    const ray = new Raycaster();
    ray.far = bounds.max.y - bounds.min.y + 2;
    // Per ray: the lowest surface to stand on and whether anything is above it, and the lowest hit.
    const columns: { x: number; z: number; y: number | null; roofed: boolean; bottom: number | null }[] = [];
    const counts = new Map<number, number>();
    const sums = new Map<number, number>();
    const normal = new Vector3();
    for (let i = 0; i < GROUND_GRID; i++) {
      for (let j = 0; j < GROUND_GRID; j++) {
        const x = MathUtils.lerp(bounds.min.x, bounds.max.x, (i + 0.5) / GROUND_GRID);
        const z = MathUtils.lerp(bounds.min.z, bounds.max.z, (j + 0.5) / GROUND_GRID);
        ray.set(new Vector3(x, bounds.max.y + 1, z), DOWN);
        // Heights from the top down, a surface drawn twice counted once.
        const heights: { y: number; level: boolean }[] = [];
        for (const hit of ray.intersectObjects(meshes, false)) {
          normal.copy(hit.face?.normal ?? UP).transformDirection(hit.object.matrixWorld);
          const level = Math.abs(normal.y) > 0.95;
          const last = heights[heights.length - 1];
          if (last && last.y - hit.point.y < 0.05) last.level ||= level;
          else heights.push({ y: hit.point.y, level });
        }
        let lowest: number | null = null;
        let roofed = false;
        heights.forEach((h, k) => {
          const room = k === 0 ? Infinity : heights[k - 1].y - h.y;
          if (h.level && room >= HEADROOM) {
            lowest = h.y;
            roofed = k > 0;
          }
        });
        columns.push({ x, z, y: lowest, roofed, bottom: heights.length ? heights[heights.length - 1].y : null });
        if (lowest !== null) {
          const bucket = Math.round(lowest / GROUND_BUCKET);
          counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
          sums.set(bucket, (sums.get(bucket) ?? 0) + lowest);
        }
      }
    }
    let best: number | null = null;
    for (const [bucket, count] of counts) {
      const top = best === null ? 0 : counts.get(best)!;
      if (count > top || (count === top && bucket < best!)) best = bucket;
    }
    if (best === null) {
      this.inside = null;
      return bounds.min.y;
    }
    const level = sums.get(best)! / counts.get(best)!;
    const centre = bounds.getCenter(new Vector3());
    let inside: Vector3 | null = null;
    let nearest = Infinity;
    // Under a roof, on a floor at the ground level or with nothing at all down to it: a church may
    // have no floor of its own, and then the ground level carries you inside too.
    for (const c of columns) {
      const onFloor = c.y !== null && c.roofed && Math.abs(c.y - level) < 0.3;
      const open = c.bottom !== null && c.bottom - level >= HEADROOM;
      if (!onFloor && !open) continue;
      const d = Math.hypot(c.x - centre.x, c.z - centre.z);
      if (d < nearest) {
        nearest = d;
        inside = new Vector3(c.x, onFloor ? c.y! : level, c.z);
      }
    }
    this.inside = inside;
    return level;
  }

  // Moves the feet, sliding along walls rather than stopping dead against them.
  private moveBy(delta: Vector3) {
    this.feet.copy(this.slide(this.feet, delta));
  }

  // Where feet that step by delta end up: up to a wall, then along it, then pushed out of anything still
  // closer than the radius, which takes care of corners.
  slide(from: Vector3, delta: Vector3): Vector3 {
    const feet = from.clone();
    const move = delta.clone().setY(0);
    if (this.throughWalls) return feet.add(move);
    for (let i = 0; i < 3 && move.lengthSq() > 1e-10; i++) {
      const length = move.length();
      const dir = move.clone().divideScalar(length);
      let nearest: { distance: number; normal: Vector3 } | null = null;
      for (const height of WALL_HEIGHTS) {
        const hit = this.wallHit(feet.clone().addScaledVector(UP, height), dir, length + RADIUS);
        if (hit && (!nearest || hit.distance < nearest.distance)) nearest = hit;
      }
      if (!nearest) {
        feet.add(move);
        break;
      }
      const allowed = Math.max(0, nearest.distance - RADIUS);
      feet.addScaledVector(dir, allowed);
      move.addScaledVector(dir, -allowed);
      move.addScaledVector(nearest.normal, -move.dot(nearest.normal));
    }
    // Pushed out of walls that came closer than the radius, also sideways.
    for (let k = 0; k < 8; k++) {
      const angle = (k / 8) * Math.PI * 2;
      const dir = new Vector3(Math.sin(angle), 0, Math.cos(angle));
      const hit = this.wallHit(feet.clone().addScaledVector(UP, 1.0), dir, RADIUS);
      if (hit) feet.addScaledVector(hit.normal, RADIUS - hit.distance);
    }
    return feet;
  }

  // A wall in the way: the distance to it and its level normal, facing back toward the ray. A floor or
  // a slope gentle enough to walk up is no wall.
  private wallHit(origin: Vector3, dir: Vector3, far: number): { distance: number; normal: Vector3 } | null {
    const hit = this.cast(origin, dir, far);
    if (!hit?.face) return null;
    const normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
    if (normal.dot(dir) > 0) normal.negate();
    if (Math.abs(normal.y) > 0.75) return null;
    normal.setY(0);
    if (normal.lengthSq() < 1e-6) normal.copy(dir).negate();
    normal.normalize();
    return { distance: hit.distance, normal };
  }

  cast(origin: Vector3, dir: Vector3, far: number) {
    this.meshes ??= this.app.solidMeshes();
    this.ray.set(origin, dir);
    this.ray.near = 0;
    this.ray.far = far;
    return this.app.firstHit(this.ray, this.meshes)?.hit ?? null;
  }

  private listen() {
    const canvas = this.app.viewer.renderer.domElement;
    const typing = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      return !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    };
    window.addEventListener('keydown', (e) => {
      this.fast = e.shiftKey;
      if (!this.active || !(e.code in KEYS) || typing(e) || e.ctrlKey || e.altKey || e.metaKey) return;
      e.preventDefault();
      this.keys.add(e.code);
      this.app.viewer.invalidate();
    });
    window.addEventListener('keyup', (e) => {
      this.fast = e.shiftKey;
      this.keys.delete(e.code);
    });
    window.addEventListener('blur', () => this.keys.clear());

    // The view follows the hand, so dragging to the left brings in what is on the right.
    canvas.addEventListener('pointerdown', (e) => {
      if (!this.active || (e.pointerType === 'mouse' && e.button !== 0)) return;
      if (this.look) {
        this.look = null;
        return;
      }
      this.look = { id: e.pointerId, x: e.clientX, y: e.clientY };
    });
    canvas.addEventListener('pointermove', (e) => {
      const look = this.look;
      if (!this.active || !look || look.id !== e.pointerId) return;
      const perPixel = MathUtils.degToRad(this.app.viewer.perspective.fov) / (canvas.clientHeight || 1);
      this.yaw += (e.clientX - look.x) * perPixel;
      this.pitch = MathUtils.clamp(this.pitch + (e.clientY - look.y) * perPixel, -MAX_PITCH, MAX_PITCH);
      look.x = e.clientX;
      look.y = e.clientY;
      this.place();
    });
    const end = (e: PointerEvent) => {
      if (this.look?.id === e.pointerId) this.look = null;
    };
    window.addEventListener('pointerup', end, true);
    window.addEventListener('pointercancel', end, true);

    canvas.addEventListener(
      'wheel',
      (e) => {
        if (!this.active) return;
        e.preventDefault();
        if (e.deltaY !== 0) this.step(e.deltaY < 0 ? WHEEL_STEP : -WHEEL_STEP);
      },
      { passive: false },
    );
  }
}
