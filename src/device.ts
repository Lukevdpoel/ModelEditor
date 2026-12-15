// A phone or tablet: a finger is the only pointer. A touch screen laptop also has a mouse or touchpad, so
// it counts as a computer, as Application.isMobilePlatform would see it.
export const handheld =
  typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;

// How far a finger may travel and still count as a tap, in CSS pixels: about 3 mm on a phone. Fingers
// wobble more than a mouse.
export const TAP_TOLERANCE = 18;
export const CLICK_TOLERANCE = 6;
