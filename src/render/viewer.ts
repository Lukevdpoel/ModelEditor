import {
  Box3,
  type Camera,
  DirectionalLight,
  HemisphereLight,
  MathUtils,
  NoToneMapping,
  OrthographicCamera,
  PCFShadowMap,
  PerspectiveCamera,
  SRGBColorSpace,
  Scene,
  Spherical,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { globals } from './globals';
import { handheld } from '../device';

// The 3D view: renderer, camera, controls and lights. Draws only while something changes, like the
// frame pacer in the Unity version, so a still view costs nothing.
//
// A straight view looks at one side of the building with no perspective, like an elevation or a plan,
// through a second camera that takes the place of the normal one under the controls.
//
// Mouse: left drag turns, right drag moves, wheel zooms. Touch: one finger turns, two fingers pinch to
// zoom and slide to move. Every one of these also has a labelled button in the Beeld menu.
//
// A keyboard extra, as in OrbitCamera: holding the right button with W A S D Q E flies at a constant
// speed (Shift faster) and the mouse looks around. Right drag moves the view as usual until a fly key is
// pressed, so using only the mouse is unchanged.

export type Ticker = (dt: number) => boolean;

// How far, in pixels at 1080 high, a drag in a straight view must go before it turns the building and
// the view goes back to normal. Keeps a click on a part from leaving the straight view.
const STRAIGHT_LEAVE_DRAG = 10;

// The sky's fill light, a little stronger while walking, since inside the building the roof shadows
// everything the sun would light.
const SKY_LIGHT = 0.85;
const SKY_LIGHT_WALKING = 1.3;

// Fly speed per second as a share of the building's size, Shift's multiplier, and degrees turned per
// pixel the mouse moves, as OrbitCamera's flySpeed, flyFastMultiplier and flyLookSensitivity.
// How fast framing a part glides there, as OrbitCamera.responsiveness: the share of the way left that
// is covered per second, exponentially.
const GLIDE_RESPONSIVENESS = 14;

const FLY_SPEED = 0.35;
const FLY_FAST = 3;
const FLY_LOOK = 0.15;
const FLY_KEYS: Record<string, [number, number, number]> = {
  KeyW: [0, 0, 1],
  KeyS: [0, 0, -1],
  KeyD: [1, 0, 0],
  KeyA: [-1, 0, 0],
  KeyE: [0, 1, 0],
  KeyQ: [0, -1, 0],
};
// Room around the building when a straight view fits it. 1 touches the edges of the free area.
const STRAIGHT_PADDING = 1.08;
// Largest drawing a saved picture asks for, supersampling included, as webMaxRenderDimension in Unity.
const MAX_CAPTURE = 7680;
// Phones run short of memory well before their graphics limits, as HandheldMaxRenderDimension says.
const HANDHELD_MAX_CAPTURE = 4096;
// The Light quality tier, as RenderQuality in Unity: a lower drawing resolution on tall screens only,
// since a scaled picture on a small screen looks soft, a smaller shadow map, and a lower cap on pictures.
const LIGHT_RENDER_SCALE = 0.75;
const LIGHT_SCALE_MIN_SCREEN_HEIGHT = 1300;
const FULL_SHADOW_SIZE = 4096;
const LIGHT_SHADOW_SIZE = 1024;
const LIGHT_MAX_CAPTURE = 6144;
// A drawn frame further apart than this from the last one was not part of a run of frames.
const RUN_GAP_MS = 250;

export interface Insets {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export class Viewer {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly perspective = new PerspectiveCamera(40, 1, 0.05, 2000);
  readonly orthographic = new OrthographicCamera(-1, 1, 1, -1, 0.05, 2000);
  // The side shown straight, or null for the normal view.
  straight: string | null = null;
  // Fired when a straight view starts or ends, also when a drag or the turn buttons end it.
  readonly straightChanged = new Set<() => void>();
  // Half the height of the straight view at zoom 1.
  private orthoHalf = 1;
  private straightDrag: { id: number; x: number; y: number; moved: number; turning: boolean } | null = null;
  private readonly pointers = new Set<number>();
  private readonly flyKeys = new Set<string>();
  private flyFast = false;
  private rightHeld: number | null = null;
  private flying = false;
  // Where frame() is gliding the view to: the point looked at and the distance, along a fixed direction.
  private glide: { target: Vector3; distance: number; dir: Vector3 } | null = null;
  readonly controls: OrbitControls;
  private readonly sun = new DirectionalLight(0xfff6e8, 3.4);
  private readonly sky = new HemisphereLight(0xdde6f0, 0x6f685c, SKY_LIGHT);
  private readonly tickers: Ticker[] = [];
  // Called after every drawn frame, for overlays that follow points in the view.
  readonly afterRender = new Set<() => void>();
  // Drawn over the finished view, such as the selection outline.
  readonly overlays = new Set<(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera | OrthographicCamera) => void>();
  private dirty = true;
  private last = performance.now();
  private light = false;
  private renderedLast = false;
  private lastFrameAt = 0;
  // Time from the last frame to this one in milliseconds, for the automatic quality choice: 'drawn' when
  // both were drawn, 'idle' when neither was, which is the pace the browser itself keeps.
  readonly frameTimes = new Set<(milliseconds: number, kind: 'drawn' | 'idle') => void>();
  private insets: Insets = { left: 0, right: 0, top: 0, bottom: 0 };
  private bounds = new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1));
  private home: { position: Vector3; target: Vector3 } | null = null;
  // While walking: the controls are off, the walk moves the camera, and framing a part leaves the view
  // where it is. The sun keeps the direction it had when the walk began, so shadows do not swing
  // around with every turn of the head.
  walking = false;
  private sunView: Vector3 | null = null;
  // The camera a VR headset draws through while it is presenting, set by the VR session.
  xrCamera: Camera | null = null;

  constructor(private readonly container: HTMLElement) {
    this.renderer = new WebGLRenderer({ antialias: true, alpha: true, stencil: true, preserveDrawingBuffer: false });
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = NoToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.setClearColor(0x000000, 0);
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.perspective, this.renderer.domElement);
    this.controls.minZoom = 0.2;
    this.controls.maxZoom = 40;
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;
    this.controls.zoomToCursor = true;
    this.controls.maxPolarAngle = Math.PI * 0.94;
    this.controls.addEventListener('change', () => this.invalidate());

    this.watchStraightDrag();
    this.watchFly();
    this.watchGlide();

    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(FULL_SHADOW_SIZE, FULL_SHADOW_SIZE);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.04;
    this.scene.add(this.sun, this.sun.target, this.sky);

    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    // The renderer's own loop, since a VR headset only gives frames through it. Without a headset it
    // runs on the window's animation frames as before.
    this.renderer.setAnimationLoop((t) => this.loop(t));
  }

  get camera(): PerspectiveCamera | OrthographicCamera {
    return this.straight ? this.orthographic : this.perspective;
  }

  // Where a ray to the given point starts: the camera itself, or with no perspective, the point on the
  // camera's plane straight in front of it.
  eyeFor(point: Vector3): Vector3 {
    if (!this.straight) return this.perspective.position.clone();
    const forward = this.orthographic.getWorldDirection(new Vector3());
    const back = point.clone().sub(this.orthographic.position).dot(forward);
    return point.clone().addScaledVector(forward, -back);
  }

  invalidate() {
    this.dirty = true;
  }

  // Width over height of the view on screen, which saved pictures take.
  get aspect(): number {
    return (this.container.clientWidth || 1) / (this.container.clientHeight || 1);
  }

  // The largest picture the graphics card can draw in one go.
  get lightQuality(): boolean {
    return this.light;
  }

  setLightQuality(on: boolean) {
    if (this.light === on) return;
    this.light = on;
    this.setShadowSize(on ? LIGHT_SHADOW_SIZE : FULL_SHADOW_SIZE);
    this.resize();
  }

  private setShadowSize(size: number) {
    const shadow = this.sun.shadow;
    if (shadow.mapSize.x === size) return;
    shadow.mapSize.set(size, size);
    shadow.map?.dispose();
    shadow.map = null;
    this.invalidate();
  }

  captureLimit(): number {
    const gl = this.renderer.getContext();
    const viewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;
    return Math.min(
      this.light ? LIGHT_MAX_CAPTURE : MAX_CAPTURE,
      handheld ? HANDHELD_MAX_CAPTURE : MAX_CAPTURE,
      gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number,
      gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
      viewport[0],
      viewport[1],
    );
  }

  // Draws the view once at the given size onto the page's own canvas and copies it out, before the
  // browser ever shows that frame, then puts the canvas back. Drawing on the canvas itself rather than
  // into a separate target keeps colours, shadows and the selection outline exactly as on screen. The
  // shift that keeps the view clear of the menus is dropped, so the building comes out centred with
  // everything that was visible on screen inside the frame. Annotation dots are page elements and stay
  // out. A browser may draw smaller than asked when memory runs short; the copy is then that size.
  // Pictures are meant to be the best the app can make, so they get the full shadow map on Light too.
  captureFrame(width: number, height: number): HTMLCanvasElement {
    try {
      this.setShadowSize(FULL_SHADOW_SIZE);
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(width, height, false);
      const gl = this.renderer.getContext();
      const w = gl.drawingBufferWidth;
      const h = gl.drawingBufferHeight;
      globals.uMVResolution.value = [w, h];

      const camera = this.camera.clone();
      camera.clearViewOffset();
      if (camera instanceof PerspectiveCamera) {
        camera.aspect = w / h;
      } else {
        const half = (camera.top - camera.bottom) / 2;
        camera.left = (-half * w) / h;
        camera.right = (half * w) / h;
      }
      camera.updateProjectionMatrix();

      this.placeSun();
      this.renderer.render(this.scene, camera);
      for (const overlay of this.overlays) overlay(this.renderer, this.scene, camera);

      const frame = document.createElement('canvas');
      frame.width = w;
      frame.height = h;
      frame.getContext('2d')!.drawImage(this.renderer.domElement, 0, 0);
      return frame;
    } finally {
      this.setShadowSize(this.light ? LIGHT_SHADOW_SIZE : FULL_SHADOW_SIZE);
      this.resize();
    }
  }

  addTicker(ticker: Ticker) {
    this.tickers.push(ticker);
  }

  setBounds(bounds: Box3) {
    this.bounds = bounds.clone();
    const size = bounds.getSize(new Vector3()).length();
    this.controls.minDistance = size * 0.02;
    this.controls.maxDistance = size * 4;
    this.perspective.near = Math.max(0.02, size * 0.0005);
    this.perspective.far = size * 10;
    this.perspective.updateProjectionMatrix();
    this.orthographic.near = Math.max(0.02, size * 0.0005);
    this.orthographic.far = size * 10;
    this.orthographic.updateProjectionMatrix();
    this.fitShadow();
  }

  // The part of the window the menus, the time bar and the edit panel leave free. The view is centred
  // in it and fits to it, through an off-centre projection.
  setInsets(insets: Insets) {
    this.insets = { ...insets };
    this.applyViewOffset();
    this.invalidate();
  }

  // A three-quarter view from the front, the whole building in the free part of the window.
  resetView(frontDirection: Vector3) {
    this.glide = null;
    this.leaveStraight(false);
    const centre = this.bounds.getCenter(new Vector3());
    const dir = frontDirection.clone().normalize();
    const side = new Vector3().crossVectors(dir, new Vector3(0, 1, 0)).normalize();
    dir.addScaledVector(side, -0.75).normalize();
    dir.y = 0.45;
    dir.normalize();

    const position = centre.clone().addScaledVector(dir, this.fitBox(this.bounds, centre, dir));
    this.home = { position: position.clone(), target: centre.clone() };
    if (this.walking) return;
    this.perspective.position.copy(position);
    this.controls.target.copy(centre);
    this.controls.update();
    this.invalidate();
  }

  goHome() {
    this.glide = null;
    if (!this.home) return;
    this.leaveStraight();
    this.perspective.position.copy(this.home.position);
    this.controls.target.copy(this.home.target);
    this.controls.update();
    this.invalidate();
  }

  // Frames a box, keeping the direction the camera looks from.
  // Centres the view on a box and fits it, as OrbitCamera.FrameBounds: the view glides there, keeping the
  // direction it looks from. Any drag, wheel turn or button that moves the view takes over at once.
  frame(box: Box3) {
    this.glide = null;
    if (this.walking) return;
    const centre = box.getCenter(new Vector3());
    if (this.straight) {
      const back = this.orthographic.position.clone().sub(this.controls.target).normalize();
      this.controls.target.copy(centre);
      this.placeStraight(back);
      this.orthographic.zoom = MathUtils.clamp(this.orthoHalf / this.straightHalf(box.clone().expandByScalar(0.25), back), this.controls.minZoom, this.controls.maxZoom);
      this.orthographic.updateProjectionMatrix();
      this.controls.update();
      this.invalidate();
      return;
    }
    const dir = this.perspective.position.clone().sub(this.controls.target).normalize();
    const padded = box.clone().expandByScalar(0.25);
    const distance = MathUtils.clamp(this.fitBox(padded, centre, dir), this.controls.minDistance, this.controls.maxDistance);
    this.glide = { target: centre, distance, dir };
    this.invalidate();
  }

  private watchGlide() {
    this.controls.addEventListener('start', () => (this.glide = null));
    this.addTicker((dt) => {
      const glide = this.glide;
      if (!glide) return false;
      if (this.straight || this.flying || this.walking) {
        this.glide = null;
        return false;
      }
      const target = this.controls.target;
      const t = 1 - Math.exp(-GLIDE_RESPONSIVENESS * dt);
      const from = this.perspective.position.distanceTo(target);
      target.lerp(glide.target, t);
      let distance = from + (glide.distance - from) * t;
      const close = this.bounds.getSize(new Vector3()).length() * 1e-4;
      if (target.distanceTo(glide.target) < close && Math.abs(distance - glide.distance) < close) {
        target.copy(glide.target);
        distance = glide.distance;
        this.glide = null;
      }
      this.perspective.position.copy(target).addScaledVector(glide.dir, distance);
      this.perspective.lookAt(target);
      return true;
    });
  }

  // Turns around the point looked at, for the Beeld buttons. Degrees.
  turn(yaw: number, pitch: number) {
    this.glide = null;
    this.leaveStraight();
    const offset = this.camera.position.clone().sub(this.controls.target);
    const s = new Spherical().setFromVector3(offset);
    s.theta += MathUtils.degToRad(yaw);
    s.phi = MathUtils.clamp(s.phi - MathUtils.degToRad(pitch), 0.05, this.controls.maxPolarAngle);
    offset.setFromSpherical(s);
    this.camera.position.copy(this.controls.target).add(offset);
    this.controls.update();
    this.invalidate();
  }

  zoom(factor: number) {
    this.glide = null;
    if (this.straight) {
      this.orthographic.zoom = MathUtils.clamp(this.orthographic.zoom / factor, this.controls.minZoom, this.controls.maxZoom);
      this.orthographic.updateProjectionMatrix();
      this.invalidate();
      return;
    }
    const offset = this.camera.position.clone().sub(this.controls.target);
    const length = MathUtils.clamp(offset.length() * factor, this.controls.minDistance, this.controls.maxDistance);
    offset.setLength(length);
    this.camera.position.copy(this.controls.target).add(offset);
    this.controls.update();
    this.invalidate();
  }

  // How far from the centre, looking back along dir, the camera has to stand for every corner of the
  // box to fit in the part of the window left free, with a small margin.
  private fitBox(box: Box3, centre: Vector3, dir: Vector3): number {
    const width = this.container.clientWidth || 1;
    const height = this.container.clientHeight || 1;
    const freeW = Math.max(1, width - this.insets.left - this.insets.right);
    const freeH = Math.max(1, height - this.insets.top - this.insets.bottom);
    const halfTan = Math.tan(MathUtils.degToRad(this.perspective.fov / 2));
    const tanV = halfTan * (freeH / height) * 0.92;
    const tanH = halfTan * this.perspective.aspect * (freeW / width) * 0.92;

    const back = dir.clone().normalize();
    const right = new Vector3().crossVectors(new Vector3(0, 1, 0), back);
    if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
    right.normalize();
    const up = new Vector3().crossVectors(back, right).normalize();

    let distance = 0;
    const corner = new Vector3();
    for (let i = 0; i < 8; i++) {
      corner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(centre);
      const x = Math.abs(corner.dot(right));
      const y = Math.abs(corner.dot(up));
      const z = corner.dot(back);
      distance = Math.max(distance, x / tanH + z, y / tanV + z);
    }
    return Math.max(distance, this.perspective.near * 10);
  }

  // Looks straight at one side of the whole building without perspective, fitted to the free part of
  // the window. back points from the building toward the camera. shown is what to fit, the parts there
  // at the current time; the whole building when left out. Pressing the side already shown fits again.
  showStraight(side: string, back: Vector3, shown: Box3 = this.bounds) {
    this.glide = null;
    const dir = back.clone().normalize();
    const was = this.straight;
    if (!was) {
      this.controls.object = this.orthographic;
      this.controls.enableRotate = false;
    }
    this.straight = side;
    const fit = shown.isEmpty() ? this.bounds : shown;
    this.controls.target.copy(fit.getCenter(new Vector3()));
    this.orthoHalf = this.straightHalf(fit, dir);
    this.orthographic.zoom = 1;
    this.updateOrtho();
    this.placeStraight(dir);
    this.controls.update();
    this.invalidate();
    if (was !== side) for (const listener of this.straightChanged) listener();
  }

  // Back to the normal view with perspective, looking the same way. The side of the building nearest the
  // camera keeps its size, so the roofs do not jump closer when leaving the view from above.
  leaveStraight(keepView = true) {
    if (!this.straight) return;
    const target = this.controls.target;
    const back = this.orthographic.position.clone().sub(target).normalize();
    const half = this.orthoHalf / this.orthographic.zoom;
    let near = 0;
    for (let i = 0; i < 8; i++) {
      const corner = new Vector3(i & 1 ? this.bounds.max.x : this.bounds.min.x, i & 2 ? this.bounds.max.y : this.bounds.min.y, i & 4 ? this.bounds.max.z : this.bounds.min.z);
      near = Math.max(near, corner.sub(target).dot(back));
    }
    const distance = MathUtils.clamp(near + half / Math.tan(MathUtils.degToRad(this.perspective.fov / 2)), this.controls.minDistance, this.controls.maxDistance);
    if (keepView) this.perspective.position.copy(target).addScaledVector(back, distance);
    this.straight = null;
    this.controls.object = this.perspective;
    this.controls.enableRotate = true;
    this.controls.update();
    this.invalidate();
    for (const listener of this.straightChanged) listener();
  }

  // The half height of a straight view from back that fits the box in the free part of the window.
  private straightHalf(box: Box3, back: Vector3): number {
    const { right, up } = this.basis(back);
    const e = box.getSize(new Vector3()).multiplyScalar(0.5);
    const halfWidth = Math.abs(right.x) * e.x + Math.abs(right.y) * e.y + Math.abs(right.z) * e.z;
    const halfHeight = Math.abs(up.x) * e.x + Math.abs(up.y) * e.y + Math.abs(up.z) * e.z;
    const width = this.container.clientWidth || 1;
    const height = this.container.clientHeight || 1;
    const freeW = Math.max(1, width - this.insets.left - this.insets.right) / width;
    const freeH = Math.max(1, height - this.insets.top - this.insets.bottom) / height;
    const half = Math.max(halfHeight / freeH, halfWidth / (this.perspective.aspect * freeW));
    return (half > 1e-4 ? half : 1) * STRAIGHT_PADDING;
  }

  private basis(back: Vector3) {
    const right = new Vector3().crossVectors(new Vector3(0, 1, 0), back);
    if (right.lengthSq() < 1e-8) right.set(1, 0, 0);
    right.normalize();
    const up = new Vector3().crossVectors(back, right).normalize();
    return { right, up };
  }

  // Without perspective, how far back the camera stands changes nothing in the picture. It stands just
  // outside the whole building, so nothing is cut off at the front.
  private placeStraight(back: Vector3) {
    const centre = this.bounds.getCenter(new Vector3());
    const radius = this.bounds.getSize(new Vector3()).length() / 2;
    const target = this.controls.target;
    const standoff = MathUtils.clamp(target.clone().sub(centre).dot(back) * -1 + radius * 1.05, this.controls.minDistance, this.controls.maxDistance);
    this.orthographic.up.set(0, 1, 0);
    this.orthographic.position.copy(target).addScaledVector(back, standoff);
    this.orthographic.lookAt(target);
  }

  private updateOrtho() {
    const aspect = this.perspective.aspect;
    this.orthographic.top = this.orthoHalf;
    this.orthographic.bottom = -this.orthoHalf;
    this.orthographic.left = -this.orthoHalf * aspect;
    this.orthographic.right = this.orthoHalf * aspect;
    this.orthographic.updateProjectionMatrix();
  }

  // Keys are read by position (KeyboardEvent.code), so W A S D sits in the same place on any layout.
  // Typing in a field never flies.
  private watchFly() {
    const canvas = this.renderer.domElement;
    const typing = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      return !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    };
    window.addEventListener('keydown', (e) => {
      this.flyFast = e.shiftKey;
      if (!(e.code in FLY_KEYS) || typing(e)) return;
      this.flyKeys.add(e.code);
      if (this.rightHeld !== null) {
        e.preventDefault();
        this.startFlying();
      }
    });
    window.addEventListener('keyup', (e) => {
      this.flyFast = e.shiftKey;
      this.flyKeys.delete(e.code);
    });
    window.addEventListener('blur', () => this.flyKeys.clear());

    canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 2 || !this.controls.enabled) return;
      this.rightHeld = e.pointerId;
      if (this.flyKeys.size > 0) this.startFlying();
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!this.flying || e.pointerId !== this.rightHeld) return;
      this.look(e.movementX * FLY_LOOK, e.movementY * FLY_LOOK);
    });
    const release = (e: PointerEvent) => {
      if (e.pointerId !== this.rightHeld) return;
      this.rightHeld = null;
      if (this.flying) {
        this.flying = false;
        this.controls.enabled = true;
      }
    };
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);

    this.addTicker((dt) => {
      if (!this.flying || this.flyKeys.size === 0) return false;
      const move = new Vector3();
      for (const code of this.flyKeys) move.add(new Vector3(...FLY_KEYS[code]));
      if (move.lengthSq() === 0) return false;
      const camera = this.perspective;
      const forward = camera.getWorldDirection(new Vector3());
      const right = new Vector3().crossVectors(forward, camera.up).normalize();
      const direction = forward.multiplyScalar(move.z).addScaledVector(right, move.x).addScaledVector(camera.up, move.y).normalize();
      const size = this.bounds.getSize(new Vector3()).length() / 2;
      const step = direction.multiplyScalar(FLY_SPEED * size * (this.flyFast ? FLY_FAST : 1) * dt);
      camera.position.add(step);
      this.controls.target.add(step);
      return true;
    });
  }

  // From here on the press looks around instead of moving the view. The controls let go of the drag they
  // started, and come back when the button is released.
  private startFlying() {
    if (this.flying || this.walking) return;
    this.flying = true;
    if (this.straight) this.leaveStraight();
    this.controls.enabled = false;
    this.invalidate();
  }

  // Turns the camera where it stands; the point it turns around stays the same distance ahead, so
  // orbiting afterwards turns around whatever is in front of the camera.
  private look(yawDegrees: number, pitchDegrees: number) {
    const camera = this.perspective;
    const offset = this.controls.target.clone().sub(camera.position);
    const distance = offset.length();
    const spherical = new Spherical().setFromVector3(offset.clone().negate());
    spherical.theta -= MathUtils.degToRad(yawDegrees);
    spherical.phi = MathUtils.clamp(spherical.phi - MathUtils.degToRad(pitchDegrees), 0.05, this.controls.maxPolarAngle);
    const back = new Vector3().setFromSpherical(spherical).setLength(distance);
    this.controls.target.copy(camera.position).sub(back);
    camera.lookAt(this.controls.target);
    this.invalidate();
  }

  // In a straight view a short drag does nothing, so a click on a part keeps the view exact. A longer
  // drag turns the building and goes back to the normal view, turning on with the same drag.
  private watchStraightDrag() {
    const canvas = this.renderer.domElement;
    canvas.addEventListener('pointerdown', (e) => {
      this.pointers.add(e.pointerId);
      const turnButton = e.pointerType === 'mouse' ? e.button === 0 : true;
      this.straightDrag = this.straight && turnButton && this.pointers.size === 1
        ? { id: e.pointerId, x: e.clientX, y: e.clientY, moved: 0, turning: false }
        : null;
    });
    canvas.addEventListener('pointermove', (e) => {
      const drag = this.straightDrag;
      if (!drag || drag.id !== e.pointerId || !this.controls.enabled) return;
      if (this.pointers.size > 1) {
        this.straightDrag = null;
        return;
      }
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      drag.x = e.clientX;
      drag.y = e.clientY;
      const height = this.container.clientHeight || 1;
      if (!drag.turning) {
        drag.moved += (Math.hypot(dx, dy) * 1080) / height;
        if (drag.moved < STRAIGHT_LEAVE_DRAG) return;
        drag.turning = true;
        this.leaveStraight();
      }
      // The same speed as the controls: a drag the height of the view turns a full circle.
      this.turn((-360 * dx) / height, (360 * dy) / height);
    });
    const end = (e: PointerEvent) => {
      this.pointers.delete(e.pointerId);
      if (this.straightDrag?.id === e.pointerId) this.straightDrag = null;
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
  }

  private applyViewOffset() {
    const width = this.container.clientWidth || 1;
    const height = this.container.clientHeight || 1;
    const x = (this.insets.right - this.insets.left) / 2;
    const y = (this.insets.bottom - this.insets.top) / 2;
    this.perspective.setViewOffset(width, height, x, y, width, height);
    this.perspective.updateProjectionMatrix();
    this.orthographic.setViewOffset(width, height, x, y, width, height);
    this.orthographic.updateProjectionMatrix();
  }

  // Starts or ends walking. The sun keeps its direction while walking.
  setWalking(on: boolean) {
    if (this.walking === on) return;
    this.walking = on;
    this.glide = null;
    if (on) {
      this.leaveStraight();
      this.sunView = this.perspective.position.clone().sub(this.controls.target);
    } else {
      this.sunView = null;
    }
    this.controls.enabled = !on;
    this.sky.intensity = on ? SKY_LIGHT_WALKING : SKY_LIGHT;
    this.invalidate();
  }

  private resize() {
    // A headset sets the drawing size itself while it presents.
    if (this.renderer.xr.isPresenting) return;
    const width = this.container.clientWidth || 1;
    const height = this.container.clientHeight || 1;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const scaled = this.light && height * ratio >= LIGHT_SCALE_MIN_SCREEN_HEIGHT;
    this.renderer.setPixelRatio(scaled ? ratio * LIGHT_RENDER_SCALE : ratio);
    this.renderer.setSize(width, height, false);
    this.perspective.aspect = width / height;
    this.updateOrtho();
    this.applyViewOffset();
    const size = this.renderer.getDrawingBufferSize(new Vector2());
    globals.uMVResolution.value = [size.x, size.y];
    this.invalidate();
  }

  private fitShadow() {
    const radius = this.bounds.getSize(new Vector3()).length() / 2;
    const cam = this.sun.shadow.camera;
    cam.left = -radius;
    cam.right = radius;
    cam.top = radius;
    cam.bottom = -radius;
    cam.near = 0.1;
    cam.far = radius * 4;
    cam.updateProjectionMatrix();
  }

  // The light swings with the camera at an offset, so the building is never lit flat-on, and never
  // from below.
  private placeSun() {
    const centre = this.bounds.getCenter(new Vector3());
    const radius = this.bounds.getSize(new Vector3()).length() / 2;
    const view = new Spherical().setFromVector3(this.sunView ?? this.camera.position.clone().sub(this.controls.target));
    const azimuth = view.theta - MathUtils.degToRad(35);
    const elevation = MathUtils.clamp(Math.PI / 2 - view.phi + MathUtils.degToRad(25), MathUtils.degToRad(30), MathUtils.degToRad(65));
    const dir = new Vector3(
      Math.cos(elevation) * Math.sin(azimuth),
      Math.sin(elevation),
      Math.cos(elevation) * Math.cos(azimuth),
    );
    this.sun.position.copy(centre).addScaledVector(dir, radius * 2);
    this.sun.target.position.copy(centre);
    this.sun.target.updateMatrixWorld();
  }

  private loop(now: number) {
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;

    // While walking the controls would turn the camera back toward their own idea of the view.
    let active = this.walking ? false : this.controls.update();
    for (const tick of this.tickers) active = tick(dt) || active;

    // A headset needs a new picture every frame, since the head never holds still. The outline and the
    // page's overlays belong to the window, so they stay out of the headset.
    const xr = this.renderer.xr.isPresenting && this.xrCamera !== null;
    const rendering = active || this.dirty || xr;
    if (rendering) {
      this.dirty = false;
      this.placeSun();
      if (xr) {
        this.renderer.render(this.scene, this.xrCamera!);
      } else {
        this.renderer.render(this.scene, this.camera);
        for (const overlay of this.overlays) overlay(this.renderer, this.scene, this.camera);
        for (const listener of this.afterRender) listener();
      }
    }
    const gap = now - this.lastFrameAt;
    if (gap < RUN_GAP_MS && rendering === this.renderedLast) {
      for (const listener of this.frameTimes) listener(gap, rendering ? 'drawn' : 'idle');
    }
    this.lastFrameAt = now;
    this.renderedLast = rendering;
  }
}
