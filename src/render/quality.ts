import type { Viewer } from './viewer';

// The quality choice, the counterpart of RenderQuality. Automatic starts on Full, measures how long
// frames take while the view is moving, and drops to Light when the machine cannot keep up, remembered
// for this graphics card so a later visit starts light straight away. Browsers give no timings of the
// graphics card itself, so this measures the time between drawn frames. That alone is not enough: a
// browser may hold a page to 30 frames a second (Chrome's energy saver on battery does), which reads
// as 33 ms however fast the card is. So it also measures the pace the browser keeps while nothing is
// drawn, and only counts the machine slow when drawing is clearly slower than that pace.
//
// Like the Inspector setting in Unity this is for the developer only, there is no button: add
// ?quality=full, ?quality=light or ?quality=auto to the page address. A choice made there is kept in
// this browser until another one is given.

export type QualityChoice = 'auto' | 'full' | 'light';

// Median time between frames, in milliseconds, above which Automatic switches to Light.
const SLOW_FRAME_MS = 20;
// ... and this many times the browser's own pace.
const SLOW_FRAME_RATIO = 1.5;
const FRAMES_TO_MEASURE = 90;
const IDLE_FRAMES = 30;
// Frames in the first seconds are slow for unrelated reasons, so measuring waits this long.
const WARMUP_MS = 1500;
const CHOICE_KEY = 'kerkmodel.quality';
const REMEMBER_KEY = 'kerkmodel.lightQualityFor';

export class Quality {
  readonly choice: QualityChoice;
  private readonly samples: number[] = [];
  // The most recent frames in which nothing was drawn.
  private readonly idle: number[] = [];
  private readonly measureFrom = performance.now() + WARMUP_MS;
  private readonly listener = (ms: number, kind: 'drawn' | 'idle') => this.measure(ms, kind);

  constructor(private readonly viewer: Viewer) {
    this.choice = readChoice();
    const light = this.choice === 'light' || (this.choice === 'auto' && remembered() === graphicsCard(viewer));
    viewer.setLightQuality(light);
    if (this.choice === 'auto' && !light) viewer.frameTimes.add(this.listener);
  }

  private measure(milliseconds: number, kind: 'drawn' | 'idle') {
    if (performance.now() < this.measureFrom) return;
    if (kind === 'idle') {
      this.idle.push(milliseconds);
      if (this.idle.length > IDLE_FRAMES) this.idle.shift();
    } else if (this.samples.length < FRAMES_TO_MEASURE) {
      this.samples.push(milliseconds);
    }
    if (this.samples.length < FRAMES_TO_MEASURE || this.idle.length < IDLE_FRAMES) return;

    this.viewer.frameTimes.delete(this.listener);
    const median = middle(this.samples);
    const pace = middle(this.idle);
    const card = graphicsCard(this.viewer);
    const what = `${median.toFixed(1)} ms per frame against ${pace.toFixed(1)} ms when idle on ${card}`;
    if (median > Math.max(SLOW_FRAME_MS, pace * SLOW_FRAME_RATIO)) {
      console.info(`Quality: ${what}, switching to Light.`);
      this.viewer.setLightQuality(true);
      store(REMEMBER_KEY, card);
    } else {
      console.info(`Quality: ${what}, staying on Full.`);
    }
  }
}

function middle(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function readChoice(): QualityChoice {
  const asked = new URLSearchParams(location.search).get('quality');
  if (asked === 'auto' || asked === 'full' || asked === 'light') {
    store(CHOICE_KEY, asked);
    // Going back to automatic measures afresh.
    if (asked === 'auto') store(REMEMBER_KEY, null);
    return asked;
  }
  const kept = load(CHOICE_KEY);
  return kept === 'full' || kept === 'light' ? kept : 'auto';
}

function remembered(): string | null {
  return load(REMEMBER_KEY);
}

function graphicsCard(viewer: Viewer): string {
  const gl = viewer.renderer.getContext();
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
}

// Storage can be refused (private windows, strict settings); the choice then lasts the visit only.
function load(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Not kept, see load.
  }
}
