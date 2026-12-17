import {
  BoxGeometry,
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  Line,
  LineBasicMaterial,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Raycaster,
  RingGeometry,
  Vector3,
  type XRTargetRaySpace,
} from 'three';
import type { App } from '../app';
import { EYE_HEIGHT, STEP_HEIGHT, WALK_SPEED } from './walk';

// Walking through the building with a VR headset, through WebXR: the headset's own browser (a Quest),
// or a computer's browser with a headset attached. Uses the walk's rules for floors and walls.
//
// Controllers: the left stick walks where you look, the right stick pushed sideways turns a step, and
// pushed forward aims a jump, made when it is let go. The trigger picks the part pointed at. The upper
// face button (B or Y) goes back to where the walk began. The headset's own menu button leaves VR.
//
// The headset moves the camera inside a rig, and walking moves the rig. With a floor-level space (most
// headsets) the rig stands on the floor; with only a seated space it stands at eye height.

const DEAD_ZONE = 0.2;
const SNAP_DEGREES = 30;
const JUMP_SPEED = 8;
const ARC_POINTS = 60;
const ARC_STEP = 0.035;
const POINTER_LENGTH = 6;
const GRAVITY = 9.81;
const ACCENT = 0xf0a030;
const BLOCKED = 0x9a9a9a;

interface Hand {
  ray: XRTargetRaySpace;
  grip: Group;
  source: XRInputSource | null;
  pointer: Line;
  pressed: boolean[];
}

export class Vr {
  // Whether this browser can show the view in a headset at all.
  supported = false;
  active = false;
  starting = false;
  failed = false;
  private session: XRSession | null = null;
  private readonly rig = new Group();
  private readonly camera = new PerspectiveCamera(70, 1, 0.05, 2000);
  private readonly hands: Hand[] = [];
  private readonly arc: Line;
  private readonly marker: Mesh;
  private floorOffset = 0;
  private floorY = 0;
  private fall = 0;
  private turnReady = true;
  private aiming = false;
  private jumpTo: Vector3 | null = null;
  private readonly ray = new Raycaster();
  private meshes: Mesh[] | null = null;

  constructor(private readonly app: App) {
    const viewer = app.viewer;
    this.rig.name = 'VR rig';
    this.rig.visible = false;
    this.rig.add(this.camera);
    viewer.scene.add(this.rig);

    for (let i = 0; i < 2; i++) {
      const ray = viewer.renderer.xr.getController(i);
      const grip = viewer.renderer.xr.getControllerGrip(i);
      const pointer = new Line(
        new BufferGeometry().setAttribute('position', new Float32BufferAttribute([0, 0, 0, 0, 0, -1], 3)),
        new LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7 }),
      );
      pointer.scale.z = POINTER_LENGTH;
      pointer.visible = false;
      ray.add(pointer);
      grip.add(new Mesh(new BoxGeometry(0.045, 0.035, 0.13), new MeshBasicMaterial({ color: 0x2b2d33 })));
      const hand: Hand = { ray, grip, source: null, pointer, pressed: [] };
      ray.addEventListener('connected', (e) => {
        hand.source = (e as unknown as { data: XRInputSource }).data;
        pointer.visible = hand.source.targetRayMode === 'tracked-pointer';
      });
      ray.addEventListener('disconnected', () => {
        hand.source = null;
        pointer.visible = false;
      });
      ray.addEventListener('select', () => this.pick(hand));
      this.rig.add(ray, grip);
      this.hands.push(hand);
    }

    const arcGeometry = new BufferGeometry().setAttribute('position', new Float32BufferAttribute(new Float32Array(ARC_POINTS * 3), 3));
    this.arc = new Line(arcGeometry, new LineBasicMaterial({ color: ACCENT }));
    this.arc.frustumCulled = false;
    this.arc.visible = false;
    this.marker = new Mesh(new RingGeometry(0.22, 0.3, 40).rotateX(-Math.PI / 2), new MeshBasicMaterial({ color: ACCENT }));
    this.marker.visible = false;
    this.rig.add(this.arc, this.marker);

    void this.checkSupport();
    navigator.xr?.addEventListener('devicechange', () => void this.checkSupport());
    viewer.addTicker((dt) => this.tick(dt));
  }

  private async checkSupport() {
    const supported = (await navigator.xr?.isSessionSupported('immersive-vr').catch(() => false)) ?? false;
    if (supported === this.supported) return;
    this.supported = supported;
    this.app.notify('state');
  }

  // Must run from a click, since browsers only open a headset on a click. Starts walking first, so the
  // headset begins where the walk stands, and the walk carries on from where the headset left off.
  async start() {
    if (this.active || this.starting || !navigator.xr) return;
    this.app.walk.enter();
    if (!this.app.walk.active) return;
    this.starting = true;
    this.failed = false;
    this.app.notify('state');
    const renderer = this.app.viewer.renderer;
    try {
      const session = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'bounded-floor'] });
      let floor = true;
      try {
        await session.requestReferenceSpace('local-floor');
      } catch {
        floor = false;
      }
      renderer.xr.enabled = true;
      renderer.xr.setReferenceSpaceType(floor ? 'local-floor' : 'local');
      this.floorOffset = floor ? 0 : EYE_HEIGHT;
      await renderer.xr.setSession(session);
      session.addEventListener('end', () => this.ended());
      this.session = session;
      this.active = true;

      const walk = this.app.walk;
      this.floorY = walk.feet.y;
      this.fall = 0;
      this.rig.position.set(walk.feet.x, this.floorY + this.floorOffset, walk.feet.z);
      this.rig.rotation.set(0, walk.yaw, 0);
      this.rig.visible = true;
      this.app.viewer.xrCamera = this.camera;
    } catch (error) {
      console.error('Starting VR failed', error);
      renderer.xr.enabled = false;
      this.failed = true;
    } finally {
      this.starting = false;
      this.app.notify('state');
    }
  }

  async stop() {
    if (this.session) await this.session.end().catch(() => {});
  }

  // Also when the headset's own menu ends it. The walk goes on where the head was, looking the same way.
  private ended() {
    const head = this.head();
    const look = this.camera.getWorldDirection(new Vector3());
    this.session = null;
    this.active = false;
    this.aiming = false;
    this.arc.visible = false;
    this.marker.visible = false;
    this.rig.visible = false;
    this.app.viewer.xrCamera = null;
    this.app.viewer.renderer.xr.enabled = false;
    if (this.app.walk.active) this.app.walk.setPose(new Vector3(head.x, this.floorY, head.z), Math.atan2(-look.x, -look.z));
    this.app.viewer.invalidate();
    this.app.notify('state');
  }

  private head(): Vector3 {
    this.rig.updateMatrixWorld(true);
    return this.camera.getWorldPosition(new Vector3());
  }

  private tick(dt: number): boolean {
    if (!this.active) return false;
    this.meshes = null;
    const head = this.head();
    let aimingNow = false;

    for (const hand of this.hands) {
      const gamepad = hand.source?.gamepad;
      if (!gamepad) continue;
      const axes = gamepad.axes;
      const x = axes.length >= 4 ? axes[2] : (axes[0] ?? 0);
      const y = axes.length >= 4 ? axes[3] : (axes[1] ?? 0);
      const left = hand.source!.handedness === 'left';

      if (left) {
        if (Math.hypot(x, y) > DEAD_ZONE) {
          const look = this.camera.getWorldDirection(new Vector3()).setY(0);
          if (look.lengthSq() < 1e-6) look.set(0, 0, -1);
          look.normalize();
          const right = new Vector3(-look.z, 0, look.x);
          const delta = look.multiplyScalar(-y).addScaledVector(right, x).multiplyScalar(WALK_SPEED * dt);
          const feet = new Vector3(head.x, this.floorY, head.z);
          const moved = this.app.walk.slide(feet, delta);
          this.rig.position.x += moved.x - feet.x;
          this.rig.position.z += moved.z - feet.z;
        }
      } else {
        if (Math.abs(x) > 0.6 && Math.abs(x) > Math.abs(y)) {
          if (this.turnReady) this.snapTurn(-Math.sign(x) * SNAP_DEGREES);
          this.turnReady = false;
        } else if (Math.abs(x) < 0.3) {
          this.turnReady = true;
        }
        if (y < -0.6) aimingNow = true;
      }

      // Button 5 is the upper face button in the standard controller layout.
      const back = gamepad.buttons[5]?.pressed ?? false;
      if (back && !hand.pressed[5]) {
        this.app.walk.toStart();
        this.placeAt(this.app.walk.feet, this.app.walk.yaw);
      }
      hand.pressed[5] = back;
      this.aimPointer(hand);
    }

    if (aimingNow) {
      this.aimJump();
    } else if (this.aiming) {
      this.arc.visible = false;
      this.marker.visible = false;
      if (this.jumpTo) this.jump(this.jumpTo);
      this.jumpTo = null;
    }
    this.aiming = aimingNow;

    this.followFloor(dt);
    return true;
  }

  // Stands the rig so the head is above the given feet, looking along yaw.
  private placeAt(feet: Vector3, yaw: number) {
    const look = new Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    this.rig.rotation.y = yaw - Math.atan2(-look.x, -look.z);
    const after = this.head().sub(this.rig.position);
    this.floorY = feet.y;
    this.fall = 0;
    this.rig.position.set(feet.x - after.x, this.floorY + this.floorOffset, feet.z - after.z);
  }

  // Turns about the head, so the view turns where you stand.
  private snapTurn(degrees: number) {
    const before = this.head();
    this.rig.rotation.y += (degrees * Math.PI) / 180;
    const after = this.head();
    this.rig.position.x += before.x - after.x;
    this.rig.position.z += before.z - after.z;
  }

  private jump(to: Vector3) {
    const head = this.head();
    this.rig.position.x += to.x - head.x;
    this.rig.position.z += to.z - head.z;
    this.floorY = to.y;
    this.fall = 0;
    this.rig.position.y = this.floorY + this.floorOffset;
  }

  // Up a step at once, down by falling, as the walk does.
  private followFloor(dt: number) {
    const head = this.head();
    const ground = this.app.walk.groundBelow(head.x, head.z, this.floorY + STEP_HEIGHT);
    if (this.floorY <= ground + 1e-4) {
      this.floorY = ground;
      this.fall = 0;
    } else {
      this.fall += GRAVITY * dt;
      this.floorY = Math.max(ground, this.floorY - this.fall * dt);
    }
    this.rig.position.y = this.floorY + this.floorOffset;
  }

  // The pointer reaches to what it points at.
  private aimPointer(hand: Hand) {
    if (!hand.pointer.visible) return;
    const hit = this.pointedAt(hand);
    hand.pointer.scale.z = hit ? hit.hit.distance : POINTER_LENGTH;
  }

  private pointedAt(hand: Hand) {
    const origin = hand.ray.getWorldPosition(new Vector3());
    const dir = new Vector3(0, 0, -1).transformDirection(hand.ray.matrixWorld);
    this.ray.set(origin, dir);
    this.ray.near = 0;
    this.ray.far = 200;
    return this.app.firstHit(this.ray, this.solid());
  }

  private solid(): Mesh[] {
    return (this.meshes ??= this.app.solidMeshes());
  }

  private pick(hand: Hand) {
    if (!this.active || hand.source?.targetRayMode !== 'tracked-pointer') return;
    this.meshes = null;
    this.app.select(this.pointedAt(hand)?.part ?? null);
  }

  // A thrown arc from the right controller, landing on floor flat enough to stand on, or on the ground
  // around the building. Drawn in the rig's space, since it is the rig's child.
  private aimJump() {
    const hand = this.hands.find((h) => h.source && h.source.handedness !== 'left');
    if (!hand) return;
    const origin = hand.ray.getWorldPosition(new Vector3());
    const velocity = new Vector3(0, 0, -1).transformDirection(hand.ray.matrixWorld).multiplyScalar(JUMP_SPEED);
    const base = this.app.walk.groundLevel;
    const positions = this.arc.geometry.getAttribute('position') as Float32BufferAttribute;
    const toRig = this.rig.matrixWorld.clone().invert();
    let landing: Vector3 | null = null;
    let count = 0;
    let p = origin.clone();
    const write = (point: Vector3) => {
      const local = point.clone().applyMatrix4(toRig);
      positions.setXYZ(count++, local.x, local.y, local.z);
    };
    write(p);
    for (let i = 1; i < ARC_POINTS && !landing; i++) {
      const t = i * ARC_STEP;
      const q = origin.clone().addScaledVector(velocity, t).add(new Vector3(0, -0.5 * GRAVITY * t * t, 0));
      const segment = q.clone().sub(p);
      const length = segment.length();
      this.ray.set(p, segment.normalize());
      this.ray.near = 0;
      this.ray.far = length;
      const found = this.app.firstHit(this.ray, this.solid());
      if (found) {
        const hit = found.hit;
        const normal = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : new Vector3(0, 1, 0);
        if (normal.y < 0) normal.negate();
        write(hit.point);
        landing = normal.y > 0.6 ? hit.point.clone() : null;
        break;
      }
      if (q.y <= base) {
        const share = (p.y - base) / (p.y - q.y);
        const ground = p.clone().lerp(q, share);
        write(ground);
        landing = ground;
        break;
      }
      write(q);
      p = q;
    }
    positions.needsUpdate = true;
    this.arc.geometry.setDrawRange(0, count);
    this.arc.visible = true;
    const colour = landing ? ACCENT : BLOCKED;
    (this.arc.material as LineBasicMaterial).color.setHex(colour);
    this.marker.visible = !!landing;
    if (landing) this.marker.position.copy(landing.clone().applyMatrix4(toRig));
    this.jumpTo = landing;
  }
}
