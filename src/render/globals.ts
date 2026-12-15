import { Color, SRGBColorSpace, Vector4 } from 'three';

// The shader values every building material shares, the counterpart of the _MV_ globals in the Unity
// project. Each has one owner: Sections owns the planes and the cap colour, the timeline owns the front
// colour, App.setAppearance owns the white model. Materials hold these very objects, so a change reaches every material at once.

export const MAX_PLANES = 6;
export const INERT_PLANE = new Vector4(0, 0, 0, -1);

export const globals = {
  uMVPlanes: { value: Array.from({ length: MAX_PLANES }, () => INERT_PLANE.clone()) },
  uMVPlaneCount: { value: 0 },
  // rgb = the colour cut faces take, a = whether cuts are filled at all.
  uMVCapColor: { value: new Vector4(0.82, 0.8, 0.76, 1) },
  uMVFrontColor: { value: new Color().setRGB(1, 0.86, 0.55, SRGBColorSpace) },
  // LOIS, owned by Lois: whether the colours show, the colour per class (0 = unclassified) in linear
  // RGB, and a bit per class that is filtered out.
  uMVLoisMode: { value: 0 },
  uMVLoisColors: { value: Array.from({ length: 6 }, () => new Color(0.6, 0.6, 0.6)) },
  uMVLoisHidden: { value: 0 },
  // The white model: 1 replaces every surface colour, cut faces included, with this colour.
  uMVWhiteMode: { value: 0 },
  uMVWhiteColor: { value: new Color().setRGB(0.86, 0.86, 0.87, SRGBColorSpace) },
  // Width and height of the drawing buffer in pixels, for lines whose width is set in pixels.
  uMVResolution: { value: [1920, 1080] as [number, number] },
};

// GLSL shared by every shader that clips against the cut planes or follows the build front.
// The plane test matches the Unity version: a point is cut away when dot(n, p) + d > 0.
export const commonGlsl = /* glsl */ `
uniform vec4 uMVPlanes[${MAX_PLANES}];
uniform int uMVPlaneCount;
uniform vec4 uMVCapColor;
uniform vec3 uMVFrontColor;
uniform float uMVWhiteMode;
uniform vec3 uMVWhiteColor;

vec3 mvToCamera(vec3 p) {
  if (isOrthographic) return normalize(vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]));
  return normalize(cameraPosition - p);
}

float mvWorst(vec3 p) {
  float worst = -1.0;
  for (int i = 0; i < ${MAX_PLANES}; i++) {
    worst = max(worst, dot(uMVPlanes[i].xyz, p) + uMVPlanes[i].w);
  }
  return worst;
}

void mvClip(vec3 p) {
  if (uMVPlaneCount > 0 && mvWorst(p) > 0.0) discard;
}

// A backface seen through a cut is the far inside of a solid. Walk back from it toward the camera to
// where the view ray crosses the cut, so it can be lit as the cut face it stands in for. Leaves
// position and normal alone when nothing is cut between it and the camera.
void mvCapSurface(vec3 p, inout vec3 capP, inout vec3 capN) {
  if (uMVPlaneCount <= 0) return;
  vec3 toCamera = mvToCamera(p);
  float nearest = 1e20;
  vec3 nearestNormal = capN;
  for (int i = 0; i < ${MAX_PLANES}; i++) {
    vec4 plane = uMVPlanes[i];
    float approach = dot(plane.xyz, toCamera);
    if (approach > 1e-5) {
      float d = -(dot(plane.xyz, p) + plane.w) / approach;
      if (d < nearest) {
        nearest = d;
        nearestNormal = plane.xyz;
      }
    }
  }
  if (nearest >= 1e19) return;
  if (!isOrthographic && nearest >= distance(cameraPosition, p)) return;
  capP = p + toCamera * nearest;
  capN = nearestNormal;
}

// The point where the view ray through p enters the kept region, the same for every surface along it.
vec3 mvCutEntry(vec3 p) {
  vec3 toCamera = mvToCamera(p);
  vec3 entry = p + toCamera * dot(cameraPosition - p, toCamera);
  vec3 n = vec3(0.0, 1.0, 0.0);
  mvCapSurface(p, entry, n);
  return entry;
}

// For the cap count only: discards just what lies between the camera and the cut.
void mvClipCameraSide(vec3 p) {
  if (uMVPlaneCount <= 0 || uMVCapColor.a <= 0.0) discard;
  float worst = -1.0;
  for (int i = 0; i < ${MAX_PLANES}; i++) {
    vec4 plane = uMVPlanes[i];
    if (dot(plane.xyz, cameraPosition) + plane.w > 0.0) worst = max(worst, dot(plane.xyz, p) + plane.w);
  }
  if (worst > 0.0) discard;
}

float mvHash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float mvNoise(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = mvHash(cell);
  float b = mvHash(cell + vec2(1.0, 0.0));
  float c = mvHash(cell + vec2(0.0, 1.0));
  float d = mvHash(cell + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// A part rising out of the ground while the time moves. buildFill: x = world height of the front,
// y = height of the glowing band below it (0 = not building), z = glow strength, w = how far the front
// wanders up and down. Returns how far above the front the point is, negative below it.
float mvBuildAbove(vec3 p, vec4 buildFill) {
  if (buildFill.y <= 0.0) return -1.0;
  float wander = mvNoise(p.xz * 0.7) * 0.7 + mvNoise(p.xz * 2.3) * 0.3;
  float front = buildFill.x + (wander - 0.5) * buildFill.w;
  return p.y - front;
}

// Discards above the front and returns how far into the band the point is.
float mvBuildFront(vec3 p, vec4 buildFill) {
  if (buildFill.y <= 0.0) return 0.0;
  float above = mvBuildAbove(p, buildFill);
  if (above > 0.0) discard;
  return clamp(1.0 + above / buildFill.y, 0.0, 1.0) * buildFill.z;
}

// For the cap count. The whole part counts or not depending on whether it is built up to the point the
// cap stands on, which is the same for every surface along the view ray.
void mvBuildFrontAtCut(vec3 p, vec4 buildFill) {
  if (buildFill.y <= 0.0) return;
  if (mvBuildAbove(mvCutEntry(p), buildFill) > 0.0) discard;
}
`;
