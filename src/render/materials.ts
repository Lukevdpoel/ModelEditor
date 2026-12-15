import {
  AlwaysStencilFunc,
  BackSide,
  Color,
  DecrementWrapStencilOp,
  DoubleSide,
  FrontSide,
  IncrementWrapStencilOp,
  KeepStencilOp,
  Material,
  MeshDepthMaterial,
  MeshStandardMaterial,
  NotEqualStencilFunc,
  ShaderMaterial,
  Vector4,
} from 'three';
import { commonGlsl, globals } from './globals';

// Every building surface uses a MeshStandardMaterial patched with the same features BuildingLit has in
// the Unity project: clipping against the cut planes, the rising build front with its glow, backfaces
// seen through a cut lit as the cut face, and a tint for selection and the timeline editor. Each part
// owns its uniforms (build fill, tint), so every mesh gets its own material sharing one program.

export interface PartUniforms {
  uBuildFill: { value: Vector4 };
  // rgb = colour, a = how strongly it replaces the surface colour.
  uTint: { value: Vector4 };
  // The LOIS class of the part as a whole, 0 = unclassified.
  uLoisClass: { value: number };
}

export function newPartUniforms(): PartUniforms {
  return {
    uBuildFill: { value: new Vector4(0, 0, 0, 0) },
    uTint: { value: new Vector4(0, 0, 0, 0) },
    uLoisClass: { value: 0 },
  };
}

// loisFace is the class painted on the face, 0 where the part's own class holds. Every building mesh
// carries it, all zeros until painted.
const worldVaryingVertex = /* glsl */ `
varying vec3 vMVWorld;
attribute float loisFace;
varying float vMVLoisFace;
`;

function patchVertex(source: string): string {
  return source
    .replace('#include <common>', `#include <common>\n${worldVaryingVertex}`)
    .replace(
      '#include <project_vertex>',
      `#include <project_vertex>\n  vMVWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;\n  vMVLoisFace = loisFace;`,
    );
}

const buildingFragmentHead = /* glsl */ `
varying vec3 vMVWorld;
varying float vMVLoisFace;
uniform vec4 uBuildFill;
uniform vec4 uTint;
uniform float uLoisClass;
uniform float uMVLoisMode;
uniform vec3 uMVLoisColors[6];
uniform int uMVLoisHidden;
${commonGlsl}

int mvLoisClass() {
  int face = int(vMVLoisFace + 0.5);
  if (face > 0) return min(face, 5);
  return clamp(int(uLoisClass + 0.5), 0, 5);
}

// Faces of a class that is filtered out are left out, in the shadows too.
void mvLoisFilter() {
  if (uMVLoisMode <= 0.0 || uMVLoisHidden == 0) return;
  if (((uMVLoisHidden >> mvLoisClass()) & 1) != 0) discard;
}
`;

// The see-through model, like the ghost materials of MaterialLibrary: the part's own look at a quarter
// strength, writing no depth. The display code keeps its shadow and cap count off.
export const SEE_THROUGH_OPACITY = 0.25;

export function seeThroughMaterial(solid: MeshStandardMaterial, part: PartUniforms): MeshStandardMaterial {
  const material = buildingMaterial(solid, part);
  material.transparent = true;
  material.opacity = SEE_THROUGH_OPACITY;
  material.depthWrite = false;
  return material;
}

export function buildingMaterial(source: Material, part: PartUniforms): MeshStandardMaterial {
  const src = source as MeshStandardMaterial;
  const material = new MeshStandardMaterial({
    color: src.color ? src.color.clone() : new Color(0.8, 0.8, 0.8),
    map: src.map ?? null,
    metalness: src.metalness ?? 0,
    roughness: src.roughness ?? 0.6,
    side: DoubleSide,
  });
  material.name = src.name;

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, globals, part);
    shader.vertexShader = patchVertex(shader.vertexShader);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${buildingFragmentHead}`)
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
  mvClip(vMVWorld);
  mvLoisFilter();
  float mvGlow = mvBuildFront(vMVWorld, uBuildFill);`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
  diffuseColor.rgb = mix(diffuseColor.rgb, uMVWhiteColor, uMVWhiteMode);
  if (uMVLoisMode > 0.0) diffuseColor.rgb = uMVLoisColors[mvLoisClass()];
  diffuseColor.rgb = mix(diffuseColor.rgb, uTint.rgb, clamp(uTint.a, 0.0, 1.0));`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
  // A backface seen through a cut stands in for the cut face: light it as that face, lying in the cut
  // plane, or it sits in its own shadow. Not where the part is not built up to the cut yet.
  if (!gl_FrontFacing && uMVCapColor.a > 0.0) {
    vec3 capP = vMVWorld;
    vec3 capN = vec3(0.0);
    mvCapSurface(vMVWorld, capP, capN);
    if (dot(capN, capN) > 0.5 && mvBuildAbove(capP, uBuildFill) <= 0.0) {
      normal = normalize((viewMatrix * vec4(capN, 0.0)).xyz);
    }
  }`,
      )
      .replace(
        '#include <opaque_fragment>',
        `outgoingLight = mix(outgoingLight, uMVFrontColor, mvGlow);
  #include <opaque_fragment>`,
      );
  };
  material.customProgramCacheKey = () => 'mv-building';
  return material;
}

// The see-through look for parts that are not there at the time shown, used by the timeline editor so
// they can still be clicked. Draws no shadow and takes no part in the cap count.
export function ghostMaterial(part: PartUniforms): MeshStandardMaterial {
  const material = new MeshStandardMaterial({
    color: new Color(0.75, 0.8, 0.88),
    transparent: true,
    opacity: 0.18,
    depthWrite: false,
    side: DoubleSide,
    roughness: 1,
  });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, globals, part);
    shader.vertexShader = patchVertex(shader.vertexShader);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${buildingFragmentHead}`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\n  mvClip(vMVWorld);`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
  diffuseColor.rgb = mix(diffuseColor.rgb, uTint.rgb, clamp(uTint.a, 0.0, 1.0));
  diffuseColor.a = mix(diffuseColor.a, 0.45, clamp(uTint.a, 0.0, 1.0));`,
      );
  };
  material.customProgramCacheKey = () => 'mv-ghost';
  return material;
}

// Shadows are drawn with this, so they follow the cuts and the build front like the surfaces do.
export function shadowDepthMaterial(part: PartUniforms): MeshDepthMaterial {
  const material = new MeshDepthMaterial();
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, globals, part);
    shader.vertexShader = patchVertex(shader.vertexShader);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${buildingFragmentHead}`)
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>\n  mvClip(vMVWorld);\n  mvLoisFilter();\n  mvBuildFront(vMVWorld, uBuildFill);`,
      );
  };
  material.customProgramCacheKey = () => 'mv-shadow';
  return material;
}

// The cap count: draws nothing visible and counts in the stencil whether the cut passes through a
// solid. Entering a solid through a front face and leaving it through a back face cancels out, so only
// the solid the cut point sits inside is left. three.js has one stencil operation per material, so the
// front faces and back faces are two draws.
export function countMaterial(part: PartUniforms, side: 'front' | 'back'): ShaderMaterial {
  const material = new ShaderMaterial({
    uniforms: { ...globals, uBuildFill: part.uBuildFill },
    vertexShader: /* glsl */ `
      varying vec3 vMVWorld;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vMVWorld = world.xyz;
        gl_Position = projectionMatrix * viewMatrix * world;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vMVWorld;
      uniform vec4 uBuildFill;
      ${commonGlsl}
      void main() {
        mvClipCameraSide(vMVWorld);
        mvBuildFrontAtCut(vMVWorld, uBuildFill);
        gl_FragColor = vec4(0.0);
      }`,
    side: side === 'front' ? FrontSide : BackSide,
    colorWrite: false,
    depthWrite: false,
    depthTest: false,
    stencilWrite: true,
    stencilRef: 0,
    stencilFunc: AlwaysStencilFunc,
    stencilFail: KeepStencilOp,
    stencilZFail: KeepStencilOp,
    stencilZPass: side === 'front' ? DecrementWrapStencilOp : IncrementWrapStencilOp,
  });
  return material;
}

// The cut face, a large square lying in one cut plane, drawn only where the count says the cut passes
// through a solid. Lit like the faces around it, in the model's most common colour, since a plane
// cannot tell which part it cuts.
export function capMaterial(plane: { value: Vector4 }): MeshStandardMaterial {
  const material = new MeshStandardMaterial({
    color: new Color(0.82, 0.8, 0.76),
    roughness: 0.75,
    metalness: 0,
    side: FrontSide,
    stencilWrite: true,
    stencilRef: 0,
    stencilFunc: NotEqualStencilFunc,
    stencilFail: KeepStencilOp,
    stencilZFail: KeepStencilOp,
    stencilZPass: KeepStencilOp,
  });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, globals, { uCapPlane: plane });
    shader.vertexShader = patchVertex(shader.vertexShader);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vMVWorld;
uniform vec4 uCapPlane;
${commonGlsl}`,
      )
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
  if (uMVCapColor.a <= 0.0) discard;
  // Seen only from the side that was cut away.
  if (dot(uCapPlane.xyz, cameraPosition) + uCapPlane.w <= 0.0) discard;
  // The other cuts still apply. This cap's own plane passes through it, so allow a sliver.
  if (mvWorst(vMVWorld) > 0.001) discard;`,
      )
      .replace('#include <color_fragment>', `#include <color_fragment>\n  diffuseColor.rgb = mix(uMVCapColor.rgb, uMVWhiteColor, uMVWhiteMode);`);
  };
  material.customProgramCacheKey = () => 'mv-cap';
  return material;
}
