import { Color, DoubleSide, SRGBColorSpace, ShaderMaterial, Vector4 } from 'three';
import { commonGlsl, globals } from './globals';

// Port of LineDrawing.shader. The construction drawing a part shows before it is built and after it is
// taken down. Every line is a thin quad widened on screen, so its width is in pixels at 1080 high.

export const lineLook = {
  uLineColor: { value: new Color().setRGB(0.16, 0.22, 0.3, SRGBColorSpace) },
  uLineWidth: { value: 1.6 },
};

// x = how far the drawing has been drawn, 0 to 1, y = opacity, z and w = world height range the drawing
// grows up through. (1, 1, 0, 1) shows the whole drawing.
export function newReveal(): { value: Vector4 } {
  return { value: new Vector4(1, 1, 0, 1) };
}

export function lineMaterial(reveal: { value: Vector4 }): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { ...globals, ...lineLook, uReveal: reveal },
    vertexShader: /* glsl */ `
      attribute vec4 other;
      attribute vec2 extra;
      uniform float uLineWidth;
      uniform vec4 uReveal;
      uniform vec2 uMVResolution;
      varying vec3 vMVWorld;
      varying vec4 vStroke;

      // Pulled a little toward the camera so a line wins over the surface it lies on.
      vec4 lineToClip(vec3 p) {
        vec3 toCamera = cameraPosition - p;
        return projectionMatrix * viewMatrix * vec4(p + toCamera * 0.0005, 1.0);
      }

      void main() {
        vec3 thisWS = (modelMatrix * vec4(position, 1.0)).xyz;
        vec3 otherWS = (modelMatrix * vec4(other.xyz, 1.0)).xyz;
        float along = extra.x;
        float side = other.w;

        vec4 thisCS = lineToClip(thisWS);
        vec4 otherCS = lineToClip(otherWS);

        const float nearW = 1e-3;
        if (otherCS.w < nearW && thisCS.w > nearW) {
          float t = (thisCS.w - nearW) / max(thisCS.w - otherCS.w, 1e-6);
          otherCS = mix(thisCS, otherCS, t);
        }

        float widthPx = max(1.0, uLineWidth * uMVResolution.y / 1080.0) + 1.0;

        if (thisCS.w > nearW) {
          vec2 halfScreen = 0.5 * uMVResolution;
          vec2 thisPx = thisCS.xy / thisCS.w * halfScreen;
          vec2 otherPx = otherCS.xy / otherCS.w * halfScreen;
          vec2 direction = otherPx - thisPx;
          float length2 = dot(direction, direction);
          direction = length2 > 1e-10 ? direction * inversesqrt(length2) : vec2(1.0, 0.0);
          if (along > 0.5) direction = -direction;
          vec2 across = vec2(-direction.y, direction.x);
          thisCS.xy += across * side * (0.5 * widthPx) / halfScreen * thisCS.w;
        }

        float lowerY = along < 0.5 ? thisWS.y : otherWS.y;
        float height = clamp((lowerY - uReveal.z) / max(uReveal.w - uReveal.z, 1e-4), 0.0, 1.0);

        gl_Position = thisCS;
        vMVWorld = thisWS;
        vStroke = vec4(along, side, height * 0.7 + extra.y * 0.15, widthPx);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uLineColor;
      uniform vec4 uReveal;
      varying vec3 vMVWorld;
      varying vec4 vStroke;
      ${commonGlsl}

      void main() {
        mvClip(vMVWorld);
        // Lines start drawing from the bottom up, each one growing from its lower end.
        float grown = clamp((uReveal.x - vStroke.z) / 0.15, 0.0, 1.0);
        if (grown * 1.001 - vStroke.x - 0.0005 < 0.0) discard;
        float edge = clamp((1.0 - abs(vStroke.y)) * vStroke.w * 0.5, 0.0, 1.0);
        gl_FragColor = vec4(uLineColor, uReveal.y * edge);
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
  });
}
