import './style.css';
import { App } from './app';
import { fetchShipped, importUnityCopy, loadStored, saveStored } from './project/store';
import { EditPanel } from './ui/editPanel';
import { Menus } from './ui/menus';
import { TimeBar } from './ui/timeBar';
import { Legend } from './ui/legend';
import { AnnotationLayer } from './ui/annotationLayer';
import { h } from './ui/dom';
import { handheld } from './device';
import { T, fmt } from './ui/text';

// Starts the viewer: the browser's own saved copy of the project file if there is one, else the file
// shipped with the site.

const view = document.getElementById('view')!;
const overlay = document.getElementById('overlay')!;

const app = new App(view);

if (handheld) document.body.append(h('div', { id: 'turn-phone' }, h('p', {}, T.turnPhone)));

const layout = () => {
  document.documentElement.style.setProperty('--timebar', `${timeBar.height}px`);
  document.documentElement.style.setProperty('--right-inset', `${edit.width ? edit.width + 18 : 0}px`);
  const top = menus.row.getBoundingClientRect().bottom + 8;
  app.viewer.setInsets({
    left: 0,
    right: edit.width ? edit.width + 24 : 0,
    top,
    bottom: timeBar.height,
  });
};

const menus = new Menus(app, overlay, (on) => edit.show(on));
const timeBar = new TimeBar(app, overlay, () => layout());
const edit = new EditPanel(app, overlay, () => layout());
const legend = new Legend(app, overlay);
new AnnotationLayer(app, overlay, () => {
  const margin = 18 * Math.max(0.8, window.innerHeight / 1080);
  const legendBox = legend.el.offsetParent ? legend.el.getBoundingClientRect() : null;
  return {
    top: Math.max(menus.row.getBoundingClientRect().bottom, menus.switches.getBoundingClientRect().bottom) + margin,
    right: (edit.width ? edit.width + margin : 0) + margin,
    bottom: Math.max(timeBar.height, legendBox ? window.innerHeight - legendBox.top : 0) + margin,
  };
});

// The selected part's name, with a way to let go of it again.
const chip = h('div', { class: 'chip' });
overlay.append(chip);
app.onChange(() => {
  const part = app.selected;
  chip.style.display = part ? '' : 'none';
  if (part) {
    chip.replaceChildren(
      h('span', {}, fmt(T.selected, part.name)),
      h('button', { class: 'quiet small', onclick: () => app.select(null) }, T.deselect),
    );
  }
});
chip.style.display = 'none';

window.addEventListener('resize', layout);

async function start() {
  const loading = h('div', { class: 'loading' }, h('div', { class: 'loading-text' }, T.loading));
  document.body.append(loading);
  try {
    // The check for the earlier Unity site's saved work runs on the first start whatever is found, so
    // it is spent even when this app already has a copy of its own.
    const stored = await loadStored();
    const earlier = await importUnityCopy();
    if (!stored && earlier) await saveStored(earlier).catch((error) => console.warn('Could not keep the taken over copy', error));
    const file = stored ?? earlier ?? (await fetchShipped());
    await app.open(file);
    // The time bar fills in on the next frame; fit the view once it has its height.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    layout();
    app.viewer.resetView(app.frontDirection());
    loading.remove();
  } catch (error) {
    console.error('Loading the model failed', error);
    loading.replaceChildren(h('div', { class: 'loading-text' }, T.loadFailed));
  }
  layout();
}

void start();

// For checking things from the browser console while developing.
(window as unknown as { kerkmodel: App }).kerkmodel = app;
