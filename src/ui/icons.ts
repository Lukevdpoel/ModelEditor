// Menu icons as plain SVG, drawn in the current text colour.

const svg = (body: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const icons = {
  view: svg('<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
  cut: svg('<path d="M4 8l8-4 8 4v8l-8 4-8-4z"/><path d="M4 8l8 4 8-4M12 12v8" opacity=".55"/><path d="M2.5 14.5l19-5" stroke-width="2.2"/>'),
  filter: svg('<path d="M3.5 5h17l-6.5 7.8v5.7l-4 1.8v-7.5z"/>'),
  photo: svg('<path d="M3.5 8.5h3.5l1.8-2.5h6.4l1.8 2.5h3.5v10.5h-17z"/><circle cx="12" cy="13.5" r="3.6"/>'),
  onlySelected: svg('<rect x="9" y="9" width="6" height="6" rx=".8" fill="currentColor"/><path d="M3 8V3h5M16 3h5v5M21 16v5h-5M8 21H3v-5"/>'),
  drawing: svg('<path d="M4 8l8-4 8 4v8l-8 4-8-4z"/><path d="M4 8l8 4 8-4M12 12v8"/>'),
  edit: svg('<path d="M15.5 4.5l4 4L8 20H4v-4z"/><path d="M13.5 6.5l4 4"/>'),
  lois: svg('<rect x="3.5" y="3.5" width="5" height="5" rx="1"/><rect x="3.5" y="9.5" width="5" height="5" rx="1"/><rect x="3.5" y="15.5" width="5" height="5" rx="1"/><path d="M11.5 6h9M11.5 12h9M11.5 18h9"/>'),
  brush: svg('<path d="M14 4l6 6-7.5 7.5-6-6z"/><path d="M6.5 11.5L4 20l8.5-2.5"/>'),
  annotation: svg('<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><path d="M12 7.2v3.6M12 13.4v.1" stroke-width="2.2"/>'),
  walk: svg('<circle cx="13.5" cy="4.5" r="2"/><path d="M12.8 8.6l-1.6 6.2 3 2.6.8 4.6M11.2 14.8L8.6 21M12.8 8.6l2.6 2.9 3.2.8M12.8 8.6l-3.4 1.7-1.3 3"/>'),
  vr: svg('<path d="M2.5 8h19v8.5h-6.2l-2-2.6h-2.6l-2 2.6H2.5z"/><path d="M5.5 8l1.5-2.5h10L18.5 8"/>'),
  phoneWindow: svg('<rect x="6.5" y="2.5" width="11" height="19" rx="2"/><path d="M9 13l3-3 3 3M10 13v3.5h4V13"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
};
