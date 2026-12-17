import { Vector3 } from 'three';
import type { App } from '../app';
import { downloadBlob } from '../project/store';
import { zip, type ZipEntry } from './zip';

// Saving pictures, the counterpart of ScreenshotService and TurntableCapture. A picture is the view
// drawn once at a larger size than the window (Viewer.captureFrame), shrunk down so its edges are
// smooth, and handed to the browser's Downloads folder. A turntable turns the camera a full circle in
// steps and hands all its pictures over as one zip.

export type PictureSize = 'normal' | 'large' | 'veryLarge';
export const PICTURE_SIZES: PictureSize[] = ['normal', 'large', 'veryLarge'];
export const TURNTABLE_STEPS = [12, 24, 36];

const LONG_EDGE: Record<PictureSize, number> = { normal: 1920, large: 3840, veryLarge: 7680 };
// The whole picture has to fit in the page's memory while it is made, as webMaxLongEdge in the Unity app.
const MAX_LONG_EDGE = 3840;
// Drawn this many times larger, then shrunk. 2 removes almost all staircase edges.
const SUPERSAMPLE = 2;
const FILE_PREFIX = 'Kerk';
const SEQUENCE_PREFIX = 'Rondgang';
// The page background behind the view (body in style.css), painted under pictures that keep one.
const BACKGROUND: [number, string][] = [
  [0, '#c9d6e3'],
  [0.55, '#e9eef2'],
  [1, '#d8d4cb'],
];

type Result = 'saved' | 'failed' | null;

export class Pictures {
  size: PictureSize = 'large';
  transparent = false;
  steps = 24;
  saving = false;
  running = false;
  captured = 0;
  total = 0;
  photoResult: Result = null;
  turntableResult: Result = null;
  private stopRequested = false;

  constructor(private readonly app: App) {}

  get busy(): boolean {
    return this.saving || this.running;
  }

  // Width and height of a picture: the long edge of the size, the window's shape, even numbers.
  resolution(size: PictureSize): [number, number] {
    const longEdge = Math.max(64, Math.min(LONG_EDGE[size], MAX_LONG_EDGE));
    const aspect = this.app.viewer.aspect;
    let width: number;
    let height: number;
    if (aspect >= 1) {
      width = longEdge;
      height = Math.round(longEdge / Math.max(0.05, aspect));
    } else {
      height = longEdge;
      width = Math.round(longEdge * aspect);
    }
    return [Math.max(2, width & ~1), Math.max(2, height & ~1)];
  }

  // A size that ends up the same as the one below it is left out, since two buttons for one size would
  // only confuse.
  sizes(): PictureSize[] {
    const shown: PictureSize[] = [];
    for (const size of PICTURE_SIZES) {
      const last = shown[shown.length - 1];
      if (last && this.resolution(last).join() === this.resolution(size).join()) continue;
      shown.push(size);
    }
    if (!shown.includes(this.size)) this.size = shown[shown.length - 1];
    return shown;
  }

  async savePhoto() {
    if (this.busy) return;
    this.saving = true;
    this.photoResult = null;
    this.changed();
    // Let "Bezig met opslaan..." show before the page is busy drawing.
    await nextFrame();
    await nextFrame();
    try {
      downloadBlob(await this.capture(), `${FILE_PREFIX}_${timestamp()}.png`);
      this.photoResult = 'saved';
    } catch (error) {
      console.error('Saving the picture failed', error);
      this.photoResult = 'failed';
    }
    this.saving = false;
    this.changed();
  }

  // Turns the camera around the point it looks at, one picture per step. The view on screen turns
  // along, and the starting view comes back at the end, also when stopped part way.
  async saveTurntable() {
    if (this.busy) return;
    // A turntable turns around the building, so it ends a walk first.
    this.app.walk.leave();
    const viewer = this.app.viewer;
    const camera = viewer.camera;
    const target = viewer.controls.target.clone();
    const start = camera.position.clone();
    const offset = start.clone().sub(target);
    const up = new Vector3(0, 1, 0);
    const pickHandler = this.app.pickHandler;
    const name = `${SEQUENCE_PREFIX}_${timestamp()}`;
    const files: ZipEntry[] = [];

    this.running = true;
    this.stopRequested = false;
    this.captured = 0;
    this.total = Math.max(1, this.steps);
    this.turntableResult = null;
    viewer.controls.enabled = false;
    this.app.pickHandler = () => {};
    this.changed();

    try {
      for (let i = 0; i < this.total && !this.stopRequested; i++) {
        camera.position.copy(target).add(offset.clone().applyAxisAngle(up, (2 * Math.PI * i) / this.total));
        camera.lookAt(target);
        viewer.invalidate();
        await nextFrame();
        if (this.stopRequested) break;
        files.push({ name: `${FILE_PREFIX}_${String(i + 1).padStart(3, '0')}.png`, blob: await this.capture() });
        this.captured = i + 1;
        this.changed();
      }
      if (files.length > 0) {
        downloadBlob(await zip(files), `${name}.zip`);
        this.turntableResult = 'saved';
      }
    } catch (error) {
      console.error('Saving the turntable failed', error);
      this.turntableResult = 'failed';
    } finally {
      camera.position.copy(start);
      camera.lookAt(target);
      viewer.controls.enabled = true;
      viewer.controls.update();
      viewer.invalidate();
      if (this.app.pickHandler !== pickHandler) this.app.pickHandler = pickHandler;
      this.running = false;
      this.changed();
    }
  }

  stop() {
    this.stopRequested = true;
  }

  private async capture(): Promise<Blob> {
    const viewer = this.app.viewer;
    const [width, height] = this.resolution(this.size);
    const limit = viewer.captureLimit();
    let scale = Math.min(SUPERSAMPLE, limit / width, limit / height);
    if (scale < 1.05) scale = 1;

    const frame = viewer.captureFrame(Math.round(width * scale), Math.round(height * scale));
    const shrunk = shrink(frame, width, height);

    const out = canvas(width, height);
    const context = out.getContext('2d')!;
    if (!this.transparent) {
      const gradient = context.createLinearGradient(0, 0, 0, height);
      for (const [at, colour] of BACKGROUND) gradient.addColorStop(at, colour);
      context.fillStyle = gradient;
      context.fillRect(0, 0, width, height);
    }
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(shrunk, 0, 0, width, height);
    if (shrunk !== frame) shrunk.width = shrunk.height = 0;
    frame.width = frame.height = 0;

    return new Promise((resolve, reject) =>
      out.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The browser could not make a PNG.'))), 'image/png'),
    );
  }

  private changed() {
    this.app.notify('state');
  }
}

// A smooth shrink only reaches the pixels next to each sample, so shrinking by more than half in one
// step would skip pixels. Halve first until the last step is half or less.
function shrink(source: HTMLCanvasElement, width: number, height: number): HTMLCanvasElement {
  let current = source;
  while (current.width > width * 2 || current.height > height * 2) {
    const half = canvas(Math.max(width, Math.ceil(current.width / 2)), Math.max(height, Math.ceil(current.height / 2)));
    const context = half.getContext('2d')!;
    context.imageSmoothingQuality = 'high';
    context.drawImage(current, 0, 0, half.width, half.height);
    if (current !== source) current.width = current.height = 0;
    current = half;
  }
  return current;
}

function canvas(width: number, height: number): HTMLCanvasElement {
  const result = document.createElement('canvas');
  result.width = width;
  result.height = height;
  return result;
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function timestamp(): string {
  const now = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}_${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
}
