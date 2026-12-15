import {
  Box3,
  CustomBlending,
  DoubleSide,
  MaxEquation,
  NearestFilter,
  OneFactor,
  ShaderMaterial,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderTarget,
  type Mesh,
  type WebGLRenderer,
  type Scene,
  type PerspectiveCamera,
  type OrthographicCamera,
} from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { commonGlsl, globals } from './globals';

// The outline around the selected part, the counterpart of SelectionOutlinePass. Four steps after the
// view is drawn:
//   1. the whole scene again into the mask target with colour off, so its depth buffer holds the view's
//      depth (with the cut faces, which need the stencil count, so the target has a stencil buffer);
//   2. the selected meshes into the mask: red everywhere they cover, green where nothing stands in
//      front, combined with a MAX blend;
//   3. per pixel, the distance along the row to the nearest red and green pixel;
//   4. down the column to a true distance, and the band within the outline width painted over the view,
//      full strength where the part is seen and fainter where something stands in front of it.
// Distances are whole pixels up to the radius plus one, so plain 8 bit targets hold them exactly and
// no float extension is needed. Every step is held to the rectangle the selection covers on screen (plus
// the radius), so a small selected part costs little even on a large screen.

export const OUTLINE_LAYER = 29;
const MAX_RADIUS = 48;

export interface OutlineSettings {
  // Width in pixels at 1080 high, scaled with the drawing buffer.
  width: number;
  // Straight (not linear) RGB, since it is painted over the finished picture.
  colour: [number, number, number];
  // Strength where other parts stand in front of the selected one.
  behind: number;
}

const maskVertex = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

const quadVertex = /* glsl */ `
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

export class SelectionOutline {
  private readonly mask = new WebGLRenderTarget(1, 1, { depthBuffer: true, stencilBuffer: true, minFilter: NearestFilter, magFilter: NearestFilter });
  private readonly spread = new WebGLRenderTarget(1, 1, { depthBuffer: false, minFilter: NearestFilter, magFilter: NearestFilter });
  private readonly silhouette: ShaderMaterial;
  private readonly visible: ShaderMaterial;
  private readonly spreadQuad: FullScreenQuad;
  private readonly compositeQuad: FullScreenQuad;
  private readonly size = new Vector2();
  private readonly savedScissor = new Vector4();
  private readonly box = new Box3();
  private readonly corner = new Vector3();
  private meshes: Mesh[] = [];

  constructor(private readonly settings: OutlineSettings) {
    const maxBlend = {
      blending: CustomBlending,
      blendEquation: MaxEquation,
      blendSrc: OneFactor,
      blendDst: OneFactor,
      depthWrite: false,
      side: DoubleSide,
    };
    this.silhouette = new ShaderMaterial({
      ...maxBlend,
      uniforms: { ...globals },
      vertexShader: maskVertex,
      fragmentShader: /* glsl */ `
        ${commonGlsl}
        varying vec3 vWorld;
        void main() {
          mvClip(vWorld);
          gl_FragColor = vec4(1.0, 0.0, 0.0, 0.0);
        }`,
      depthTest: false,
    });
    // A backface seen through a filled cut is hidden behind the cap standing in for it, so it is tested
    // at the cut instead, or a cut through the selected part would outline it as hidden. Pulled a little
    // toward the camera so the part does not lose the depth test against its own surface.
    this.visible = new ShaderMaterial({
      ...maxBlend,
      uniforms: { ...globals },
      vertexShader: maskVertex,
      fragmentShader: /* glsl */ `
        ${commonGlsl}
        uniform mat4 projectionMatrix;
        varying vec3 vWorld;
        void main() {
          mvClip(vWorld);
          vec3 p = vWorld;
          if (!gl_FrontFacing && uMVCapColor.a > 0.0) {
            vec3 n = vec3(0.0);
            mvCapSurface(vWorld, p, n);
          }
          vec3 toCamera = mvToCamera(p);
          p += toCamera * (distance(cameraPosition, p) * 2e-4 + 1e-3);
          vec4 clip = projectionMatrix * viewMatrix * vec4(p, 1.0);
          gl_FragDepth = clamp(clip.z / clip.w * 0.5 + 0.5, 0.0, 1.0);
          gl_FragColor = vec4(0.0, 1.0, 0.0, 0.0);
        }`,
      depthTest: true,
    });

    const shared = {
      uSource: { value: null as unknown },
      uRadius: { value: 1 },
      uSize: { value: new Vector2(1, 1) },
    };
    this.spreadQuad = new FullScreenQuad(
      new ShaderMaterial({
        uniforms: shared,
        vertexShader: quadVertex,
        fragmentShader: /* glsl */ `
          uniform sampler2D uSource;
          uniform float uRadius;
          uniform vec2 uSize;
          void main() {
            ivec2 pixel = ivec2(gl_FragCoord.xy);
            int radius = clamp(int(ceil(uRadius)), 1, ${MAX_RADIUS});
            int width = int(uSize.x);
            vec2 nearest = vec2(float(radius + 1));
            for (int dx = -radius; dx <= radius; dx++) {
              int x = pixel.x + dx;
              if (x < 0 || x >= width) continue;
              vec2 mask = texelFetch(uSource, ivec2(x, pixel.y), 0).rg;
              float away = abs(float(dx));
              if (mask.r > 0.5) nearest.x = min(nearest.x, away);
              if (mask.g > 0.5) nearest.y = min(nearest.y, away);
            }
            gl_FragColor = vec4(nearest / 255.0, 0.0, 1.0);
          }`,
        depthTest: false,
        depthWrite: false,
      }),
    );
    const [r, g, b] = settings.colour;
    this.compositeQuad = new FullScreenQuad(
      new ShaderMaterial({
        uniforms: { ...shared, uColour: { value: [r, g, b] }, uBehind: { value: settings.behind } },
        vertexShader: quadVertex,
        fragmentShader: /* glsl */ `
          uniform sampler2D uSource;
          uniform float uRadius;
          uniform vec2 uSize;
          uniform vec3 uColour;
          uniform float uBehind;
          void main() {
            ivec2 pixel = ivec2(gl_FragCoord.xy);
            int radius = clamp(int(ceil(uRadius)), 1, ${MAX_RADIUS});
            int height = int(uSize.y);
            vec2 nearest = vec2(float((radius + 1) * (radius + 1)));
            for (int dy = -radius; dy <= radius; dy++) {
              int y = pixel.y + dy;
              if (y < 0 || y >= height) continue;
              vec2 across = texelFetch(uSource, ivec2(pixel.x, y), 0).rg * 255.0;
              nearest = min(nearest, across * across + float(dy * dy));
            }
            vec2 away = sqrt(nearest);
            if (away.x < 0.5) discard;
            float edge = uRadius + 0.5;
            float shown = clamp(edge - away.y, 0.0, 1.0);
            float hidden = clamp(edge - away.x, 0.0, 1.0) * uBehind;
            float alpha = max(shown, hidden);
            if (alpha <= 0.0) discard;
            // The canvas holds premultiplied colour.
            gl_FragColor = vec4(uColour * alpha, alpha);
          }`,
        transparent: true,
        premultipliedAlpha: true,
        depthTest: false,
        depthWrite: false,
      }),
    );
  }

  setMeshes(meshes: Mesh[]) {
    for (const mesh of this.meshes) mesh.layers.disable(OUTLINE_LAYER);
    this.meshes = meshes;
    for (const mesh of meshes) mesh.layers.enable(OUTLINE_LAYER);
  }

  // Right after the view was drawn onto the canvas, with the same camera.
  render(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera | OrthographicCamera) {
    if (!this.meshes.some((m) => m.visible)) return;

    renderer.getDrawingBufferSize(this.size);
    const width = Math.max(1, Math.floor(this.size.x));
    const height = Math.max(1, Math.floor(this.size.y));
    if (this.mask.width !== width || this.mask.height !== height) {
      this.mask.setSize(width, height);
      this.spread.setSize(width, height);
    }
    const radius = Math.min(MAX_RADIUS, Math.max(1, (this.settings.width * height) / 1080));

    // Everything below happens only around the selected meshes on screen. Each step reads its source up
    // to a radius further out than it writes, so each source covers that much more than its reader.
    const area = this.screenArea(camera, width, height);
    if (area === 'none') return;
    const reach = Math.ceil(radius) + 2;
    const composite = this.grow(area, reach, width, height);
    const spread = this.grow(area, reach * 2, width, height);
    const mask = this.grow(area, reach * 3, width, height);
    this.mask.scissor.copy(mask);
    this.mask.scissorTest = true;
    this.spread.scissor.copy(spread);
    this.spread.scissorTest = true;
    const scissorTest = renderer.getScissorTest();
    renderer.getScissor(this.savedScissor);

    const autoClear = renderer.autoClear;
    const shadows = renderer.shadowMap.autoUpdate;
    const clearAlpha = renderer.getClearAlpha();
    const layers = camera.layers.mask;
    const override = scene.overrideMaterial;
    const background = scene.background;
    renderer.autoClear = false;
    renderer.shadowMap.autoUpdate = false;
    renderer.setClearAlpha(0);
    scene.background = null;

    renderer.setRenderTarget(this.mask);
    renderer.clear(true, true, true);

    // 1. The view's depth, colour writes held off.
    const colour = renderer.state.buffers.color;
    colour.setMask(false);
    colour.setLocked(true);
    renderer.render(scene, camera);
    colour.setLocked(false);
    colour.setMask(true);

    // 2. The selected meshes, nothing else.
    camera.layers.set(OUTLINE_LAYER);
    scene.overrideMaterial = this.silhouette;
    renderer.render(scene, camera);
    scene.overrideMaterial = this.visible;
    renderer.render(scene, camera);
    scene.overrideMaterial = override;
    camera.layers.mask = layers;

    // 3 and 4.
    const spreadUniforms = (this.spreadQuad.material as ShaderMaterial).uniforms;
    spreadUniforms.uSource.value = this.mask.texture;
    spreadUniforms.uRadius.value = radius;
    spreadUniforms.uSize.value.set(width, height);
    renderer.setRenderTarget(this.spread);
    this.spreadQuad.render(renderer);

    spreadUniforms.uSource.value = this.spread.texture;
    renderer.setRenderTarget(null);
    const ratio = renderer.getPixelRatio();
    renderer.setScissor(composite.x / ratio, composite.y / ratio, composite.z / ratio, composite.w / ratio);
    renderer.setScissorTest(true);
    this.compositeQuad.render(renderer);
    renderer.setScissor(this.savedScissor);
    renderer.setScissorTest(scissorTest);

    scene.background = background;
    renderer.setClearAlpha(clearAlpha);
    renderer.shadowMap.autoUpdate = shadows;
    renderer.autoClear = autoClear;
  }

  // The rectangle in drawing buffer pixels (x, y from the bottom left, width, height) that the visible
  // selected meshes cover, from the corners of their bounds; the whole buffer when a corner lies behind
  // the camera, and 'none' when they are all off screen.
  private screenArea(camera: PerspectiveCamera | OrthographicCamera, width: number, height: number): Vector4 | 'none' {
    const whole = new Vector4(0, 0, width, height);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const mesh of this.meshes) {
      if (!mesh.visible) continue;
      const geometry = mesh.geometry;
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      const box = this.box.copy(geometry.boundingBox!).applyMatrix4(mesh.matrixWorld);
      for (let i = 0; i < 8; i++) {
        const p = this.corner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
        p.applyMatrix4(camera.matrixWorldInverse);
        if ((camera as PerspectiveCamera).isPerspectiveCamera && p.z > -camera.near) return whole;
        p.applyMatrix4(camera.projectionMatrix);
        const x = ((p.x + 1) / 2) * width;
        const y = ((p.y + 1) / 2) * height;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    }
    if (maxX < 0 || maxY < 0 || minX > width || minY > height || minX > maxX) return 'none';
    return new Vector4(minX, minY, maxX - minX, maxY - minY);
  }

  private grow(area: Vector4, by: number, width: number, height: number): Vector4 {
    const x0 = Math.max(0, Math.floor(area.x - by));
    const y0 = Math.max(0, Math.floor(area.y - by));
    const x1 = Math.min(width, Math.ceil(area.x + area.z + by));
    const y1 = Math.min(height, Math.ceil(area.y + area.w + by));
    return new Vector4(x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0));
  }
}
