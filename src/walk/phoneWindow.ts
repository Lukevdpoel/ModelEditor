import { Color, Group, MathUtils, PerspectiveCamera, Quaternion, Raycaster, Vector3 } from 'three';
import type { App } from '../app';
import { handheld } from '../device';
import { EYE_HEIGHT, STEP_HEIGHT, STRIDE } from './walk';

// The phone as a window into the building: hold it up and walk around the room, and the view walks
// through the church with you. WebXR's immersive-ar session (Chrome on Android, through ARCore) says where
// the phone is. The building is far larger than a room, so every real step goes STRIDE times as far,
// while turning, tilting, raising and lowering the phone stay true. Floors and walls work as in the walk:
// a wall stops the view even though the room lets you on.
//
// The camera picture is never shown: the building is drawn on an opaque sky. The page's own overlay stays
// on screen (dom-overlay), so the menus, the time bar and this switch keep working. A finger dragged
// sideways over the view turns it without turning yourself, for when the room ends, and a tap picks a
// part. The Beeld buttons turn, step and go back to the start, as in the walk.
//
// The phone moves the camera inside a rig, as a headset does in vr.ts, and walking moves the rig.

// Tracking that jumps further than this in one frame, as when ARCore finds its place again, is ignored.
const MAX_JUMP = 0.5;
const GRAVITY = 9.81;
// The top of the page's own sky, so the view looks as it does without the phone.
const SKY = new Color(0xc9d6e3);
// A touch that turns the view less than this many degrees is a tap.
const TAP_DEGREES = 1.5;
const TAP_MS = 350;

export class PhoneWindow {
  // Whether this phone's browser can track the phone at all.
  supported = false;
  active = false;
  starting = false;
  failed = false;
  private session: XRSession | null = null;
  private readonly rig = new Group();
  private readonly camera = new PerspectiveCamera(65, 1, 0.05, 2000);
  private last: Vector3 | null = null;
  private floorY = 0;
  private fall = 0;
  private touch: { source: XRInputSource; angle: number; travelled: number; at: number } | null = null;
  private background: Color | null = null;
  private readonly ray = new Raycaster();

  constructor(private readonly app: App) {
    this.rig.name = 'Phone window rig';
    this.rig.add(this.camera);
    app.viewer.scene.add(this.rig);
    if (handheld) {
      void this.checkSupport();
      navigator.xr?.addEventListener('devicechange', () => void this.checkSupport());
    }
    app.viewer.addTicker((dt) => this.tick(dt));
    // A tap on the menus or the time bar is theirs, not a turn of the view or a pick.
    document.getElementById('overlay')?.addEventListener('beforexrselect', (e) => {
      if (e.target !== e.currentTarget) e.preventDefault();
    });
  }

  private async checkSupport() {
    const supported = (await navigator.xr?.isSessionSupported('immersive-ar').catch(() => false)) ?? false;
    if (supported === this.supported) return;
    this.supported = supported;
    this.app.notify('state');
  }

  // Must run from a tap, since browsers only start a session on one. Starts walking first, so the window
  // opens where the walk stands, and the walk carries on from where the window left off.
  async start() {
    if (this.active || this.starting || !navigator.xr) return;
    this.app.walk.enter();
    if (!this.app.walk.active) return;
    this.starting = true;
    this.failed = false;
    this.app.notify('state');
    const renderer = this.app.viewer.renderer;
    const overlay = document.getElementById('overlay');
    try {
      const session = await navigator.xr.requestSession('immersive-ar', {
        requiredFeatures: ['local'],
        optionalFeatures: ['dom-overlay'],
        ...(overlay ? { domOverlay: { root: overlay } } : {}),
      });
      renderer.xr.enabled = true;
      renderer.xr.setReferenceSpaceType('local');
      await renderer.xr.setSession(session);
      session.addEventListener('end', () => this.ended());
      session.addEventListener('selectstart', (e) => this.touchStart(e.inputSource));
      session.addEventListener('selectend', (e) => this.touchEnd(e.inputSource));
      this.session = session;
      this.active = true;

      // The camera picture would show through a clear sky.
      const scene = this.app.viewer.scene;
      this.background = scene.background instanceof Color ? scene.background : null;
      scene.background = SKY;

      // The local space starts at the phone, so the rig stands at eye height and faces the walk's way.
      const walk = this.app.walk;
      this.floorY = walk.feet.y;
      this.fall = 0;
      this.last = null;
      this.rig.position.set(walk.feet.x, this.floorY + EYE_HEIGHT, walk.feet.z);
      this.rig.rotation.set(0, walk.yaw, 0);
      this.app.viewer.xrCamera = this.camera;
    } catch (error) {
      console.error('Starting the phone window failed', error);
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

  // Also when the phone's back button ends it. The walk goes on where the phone was, looking the same way.
  private ended() {
    const head = this.head();
    const look = this.camera.getWorldDirection(new Vector3());
    this.session = null;
    this.active = false;
    this.touch = null;
    this.app.viewer.scene.background = this.background;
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

  // Turns the view without turning the phone, about where you stand. Positive turns left, as in the walk.
  turn(yawDegrees: number) {
    if (!this.active) return;
    const before = this.head();
    this.rig.rotation.y += MathUtils.degToRad(yawDegrees);
    const after = this.head();
    this.rig.position.x += before.x - after.x;
    this.rig.position.z += before.z - after.z;
  }

  // Steps along the way the phone looks, for the Beeld buttons. The distance is already lengthened.
  step(distance: number) {
    if (!this.active) return;
    const look = this.camera.getWorldDirection(new Vector3()).setY(0);
    if (look.lengthSq() < 1e-6) return;
    this.shiftHead(look.normalize().multiplyScalar(distance));
  }

  // Stands the phone above the given feet, looking along yaw, as the reset button asks.
  moveTo(feet: Vector3, yaw: number) {
    if (!this.active) return;
    const look = new Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    this.rig.rotation.y = yaw - Math.atan2(-look.x, -look.z);
    const head = this.head();
    this.floorY = feet.y;
    this.fall = 0;
    this.rig.position.x += feet.x - head.x;
    this.rig.position.z += feet.z - head.z;
    this.rig.position.y = this.floorY + EYE_HEIGHT;
  }

  // Moves the head by a step through the walk's walls, keeping where the phone stands in the room.
  private shiftHead(delta: Vector3) {
    const head = this.head();
    const feet = new Vector3(head.x, this.floorY, head.z);
    const moved = this.app.walk.slide(feet, delta);
    this.rig.position.x += moved.x - feet.x;
    this.rig.position.z += moved.z - feet.z;
  }

  private tick(dt: number): boolean {
    if (!this.active) return false;

    // The phone's place in the room, as the last picture was drawn. The room already moved the head by
    // one step; the rig adds the rest of the stride, or takes it all back where a wall is in the way.
    const local = this.camera.position.clone();
    if (this.last) {
      const moved = local.clone().sub(this.last).setY(0);
      const length = moved.length();
      if (length > 1e-5 && length <= MAX_JUMP) {
        this.rig.updateMatrixWorld(true);
        const from = this.last.clone().applyMatrix4(this.rig.matrixWorld);
        const now = local.clone().applyMatrix4(this.rig.matrixWorld);
        const feet = new Vector3(from.x, this.floorY, from.z);
        const reached = this.app.walk.slide(feet, moved.applyQuaternion(this.rig.quaternion).multiplyScalar(STRIDE));
        this.rig.position.x += reached.x - now.x;
        this.rig.position.z += reached.z - now.z;
      }
    }
    this.last = local;

    this.readTouch();
    this.followFloor(dt);
    return true;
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
    this.rig.position.y = this.floorY + EYE_HEIGHT;
  }

  // A finger on the screen is a ray from the phone through it. How far it sweeps sideways, seen from the
  // phone, is how far the view turns: the view follows the finger, as dragging does in the walk.
  private touchStart(source: XRInputSource) {
    if (source.targetRayMode !== 'screen') return;
    const angle = this.touchAngle(source);
    if (angle === null) return;
    this.touch = { source, angle, travelled: 0, at: performance.now() };
  }

  private readTouch() {
    const touch = this.touch;
    if (!touch) return;
    const angle = this.touchAngle(touch.source);
    if (angle === null) return;
    const delta = angle - touch.angle;
    touch.angle = angle;
    touch.travelled += Math.abs(delta);
    this.turn(MathUtils.radToDeg(delta));
  }

  // A short touch that hardly moved picks the part under it.
  private touchEnd(source: XRInputSource) {
    const touch = this.touch;
    if (!touch || touch.source !== source) return;
    this.touch = null;
    if (MathUtils.radToDeg(touch.travelled) > TAP_DEGREES || performance.now() - touch.at > TAP_MS) return;
    const pose = this.rayPose(source);
    if (!pose) return;
    this.rig.updateMatrixWorld(true);
    const origin = pose.origin.applyMatrix4(this.rig.matrixWorld);
    const dir = pose.dir.applyQuaternion(this.rig.quaternion);
    this.ray.set(origin, dir);
    this.ray.near = 0;
    this.ray.far = 500;
    this.app.select(this.app.firstHit(this.ray, this.app.solidMeshes())?.part ?? null);
  }

  // The finger's sideways angle from straight ahead, in the phone's own view.
  private touchAngle(source: XRInputSource): number | null {
    const pose = this.rayPose(source);
    if (!pose) return null;
    const inView = pose.dir.applyQuaternion(this.camera.quaternion.clone().invert());
    return Math.atan2(inView.x, -inView.z);
  }

  // The finger's ray in the rig's space, which is the local space the session tracks in.
  private rayPose(source: XRInputSource): { origin: Vector3; dir: Vector3 } | null {
    const renderer = this.app.viewer.renderer;
    const frame = renderer.xr.getFrame();
    const space = renderer.xr.getReferenceSpace();
    if (!frame || !space) return null;
    const pose = frame.getPose(source.targetRaySpace, space);
    if (!pose) return null;
    const { position: p, orientation: o } = pose.transform;
    const rotation = new Quaternion(o.x, o.y, o.z, o.w);
    return { origin: new Vector3(p.x, p.y, p.z), dir: new Vector3(0, 0, -1).applyQuaternion(rotation) };
  }
}
