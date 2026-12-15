// A phone or tablet, as Application.isMobilePlatform would see it: the browser says it runs on a mobile
// device (an iPad calls itself a Mac, but has a touch screen) and a finger is the only pointer. Every
// computer, touch screen laptops included, gets the full app.
const mobileBrowser =
  typeof navigator !== 'undefined' &&
  ((navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData?.mobile === true ||
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
    (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));
export const handheld =
  mobileBrowser && typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;

// How far a finger may travel and still count as a tap, in CSS pixels: about 3 mm on a phone. Fingers
// wobble more than a mouse.
export const TAP_TOLERANCE = 18;
export const CLICK_TOLERANCE = 6;
