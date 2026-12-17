# Kerkmodel web viewer

The browser port of the Unity viewer in `../ModelViewer`, started December 2026 so the app can be kept
up without Unity. Plain TypeScript, three.js and Vite, no UI framework and no server: `npm run build`
writes a static site to `dist/` that any web server can host. Node is only the build tool.

The rules in `../ModelViewer/CLAUDE.md` under "Who uses the finished app" apply here unchanged: Dutch
text for the user, mouse only, plain words, large targets sized from the window height (`--px` in
`style.css` is one pixel at 1080 high), nothing hidden, always a way back.

## Running

- `npm run dev` for development, `npm run build` to build, `npm run check` to type-check only.
- The church ships as `public/Kerkmodel/Kerk_Alles.glb`, exported from Unity (Model Viewer > Export
  Project File). At startup the copy saved in the browser (IndexedDB) wins over the shipped file.
- `window.kerkmodel` is the `App` instance, for poking at state from the browser console.

## Publishing

This folder is the working copy of https://github.com/lukevdpoel/ModelEditor (branch `main`), published at
https://lukevdpoel.github.io/ModelEditor/. That address used to serve the Unity browser build, uploaded by
hand; the web app replaced it in December 2026. `.github/workflows/pages.yml` runs `npm ci` and
`npm run build` on Node 22 for every push to `main` and publishes `dist/` through GitHub Pages, which
needs Settings > Pages > Source set to GitHub Actions. `base: './'` in `vite.config.ts` keeps every path
relative, so the site works in the `/ModelEditor/` subfolder (checked by serving `dist` from one). The
lock file holds the Linux builds of rolldown, lightningcss and TypeScript, so `npm ci` works on the
Ubuntu runner; regenerate it on Windows with a current npm if that ever breaks.

The model everyone sees is `public/Kerkmodel/Kerk_Alles.glb`. `README.md` (Dutch, for the people who
keep the site going) explains replacing it through GitHub's website, which takes files up to 25 MB; the
church is 24.3 MB.

The Unity build saved into IndexedDB `/idbfs` at the same address. On its first start in a browser,
`importUnityCopy` (`project/store.ts`) takes the newest `.../Kerkmodel/<name>.glb` from there (not
`.vorige.glb`, only real GLB files) when this app has no copy of its own, and saves it as its own. The
check runs once per browser (`kerkmodel.unityImportChecked` in localStorage), whatever it finds, so
"Terug naar het meegeleverde model" never brings the old copy back.

## Project files

Same format as the Unity app (`../ModelViewer/ProjectFileFormat.md`). Saving rewrites the JSON
chunk of the `.glb` (`project/glb.ts`), so node indices stay exactly as exported, and every key this app
does not edit (names, material types) is written back untouched. Only `extras.kerkmodel.timeline`
(`writeTimeline`), `extras.kerkmodel.lois` (`writeLois`, only when the file had LOIS data or it was
painted) and `extras.kerkmodel.annotations` (`writeAnnotations`, only once annotations were edited) are
rewritten. The binary chunk stays byte for byte the same unless annotations were edited: then
`annotations/annotationData.ts` rebuilds it, keeping every buffer view something still points at
(geometry, textures in use), dropping pictures nothing uses any more and appending the annotation
pictures as new images. Files saved here open in the Unity app and
the other way round.

## How the Unity pieces map

| Unity | Here |
| --- | --- |
| `BuildingLit` shader | `render/materials.ts`: MeshStandardMaterial patched in `onBeforeCompile`. One material per mesh sharing one program, since build fill and tint are per part |
| `_MV_` globals | `render/globals.ts`, shared uniform objects. GLSL helpers in `commonGlsl` |
| `SectionController`, `SectionCap`, `CapCount` | `render/sections.ts`. The count is two draws per mesh (front faces decrement, back faces increment), since three.js has one stencil op per material. Count meshes are children of the part's mesh |
| `ShellCloser`, `EdgeDrawing` | `geometry/`, run in Web Workers (`workerPool.ts`) |
| `TimelineController` | `timeline/timeline.ts` (logic, same rules) and `render/display.ts` (who is drawn, ghosts, tints, drawings) |
| `VisibilityController`, `ModelViewerApp.SetOnlySelected` | `render/display.ts` keeps three separate sets, absent at the current time, filtered out and hidden by hand, so showing everything again never brings back what is not built yet. `isShown` is all three together; use it, not `isPresent`, for anything that asks whether a part can be seen. "Laat alleen geselecteerd deel zien" is the first round switch in the top right (`App.setOnlySelected`, `Display.showOnly`): it hides every other part by hand, frames the selected one and follows the selection, and turns itself off when nothing is selected. Without a selection it is faded but not a disabled button, so its tip still shows, and adds "Klik eerst op een deel van het gebouw" |
| `LineDrawing` shader | `render/lineMaterial.ts` |
| `OrbitCamera`, `CameraLight`, `FramePacer` | `render/viewer.ts`: OrbitControls, a sun that follows the camera, drawing only while something changes. Fly mode as in Unity (`watchFly`): right button held with W A S D Q E (read by `KeyboardEvent.code`, so the same place on any layout; never while typing in a field), Shift three times faster, 0.35 of the building's half diagonal per second. Right drag moves the view until a fly key is pressed; from then on the controls are off for the rest of the press and the mouse looks around. `frame(box)` is `FrameBounds`: the view glides (responsiveness 14, as Unity) to centre and fit the box, keeping its direction, and any drag, wheel turn or view button takes over at once. A click on a part frames it (`App.select(part, true)`, as `PartPicker` to `SelectPart`), also when it was selected already; opening an annotation only selects, as Unity's `frameOpenedPart` is off |
| `OrbitCamera.ShowSide` | `Viewer.showStraight`, from `App.showSide` and the "Recht aanzicht" buttons in the Beeld menu. A second camera without perspective (`viewer.orthographic`) takes the place of the normal one under the controls, so `viewer.camera` is a getter: never keep a reference to it. Rays that start at the camera use `viewer.eyeFor(point)`, since without perspective they run parallel. The view fits the parts there at the current time, not the whole building, so a tower that comes later does not leave empty sky. Rotating is off in the controls; a drag past 10 pixels at 1080 high leaves the straight view and turns on with the same drag, so a click keeps the view exact. Leaving keeps the side nearest the camera the same size (Unity keeps the point looked at the same size, which makes the roofs jump closer when leaving the view from above). Unlike Unity the camera jumps rather than glides |
| `LoisController`, LOIS half of `FilterController` | `lois/lois.ts`: class per part (uniform `uLoisClass`), painted faces, the class filter. Globals `uMVLoisMode`, `uMVLoisColors`, `uMVLoisHidden`. It reports parts whose classes are all unticked to `Filters`, not to the display |
| Rest of `FilterController` | `filters/filters.ts` and the Filter menu (funnel icon, after Doorsnede). A part is filtered out when the LOIS legend leaves out every class it holds, or when "Alleen opgravingen" is on and no node above it is on the `excavations` list. One reason in the display, so it never fights the time or "only the selected part"; a selected part that gets filtered out is deselected. Material type checkboxes (names from `materialTypes` in the file) only remember their state, as in Unity, since the model has no material types. "Alles weer laten zien" (`App.clearFilters`) shows every LOIS class too, and is greyed while nothing is filtered. Settings last over a model switch |
| `LoisFacePaint` | Every mesh carries a `loisFace` vertex attribute, zeros until painted. A painted mesh gets a copy without shared vertices (`toNonIndexed`, same face order) so each face holds its own class |
| `LoisPainting` | `lois/painting.ts`, same brush and flat area rules |
| `SelectionOutlinePass`, `SelectionOutline` shader | `render/outline.ts`, drawn after the view through `Viewer.overlays`. The scene is drawn a second time into the mask target with colour writes locked off, so its depth matches the view (cut faces included, hence the stencil buffer). Then the selected meshes (on layer 29) as red silhouette and green frontmost with a MAX blend, the row distances into a plain 8 bit target (distances are whole pixels, so no float extension), and the band over the canvas in premultiplied colour. Only while something is selected and visible. Every step is held by scissor to the rectangle the selected meshes' bounds cover on screen, each source grown by the radius beyond its reader (mask 3, spread 2, composite 1), so pixels outside stay stale but are never read; the whole buffer when a corner is behind the camera. Pixel for pixel the same as drawing everything, and about a fifth of the cost (1.45 to 0.31 ms on an RTX 3060 at 1080p). The shader loops run to the radius, not to `MAX_RADIUS` |
| Physics raycasts against colliders | `geometry/raycastIndex.ts`: `three-mesh-bvh` makes a bounds tree per geometry, so clicking, the LOIS brush (a hit test on every mouse move) and the annotation dot check cost about 0.1 ms a ray instead of 7. Trees are made in idle slices after a building opens (143 ms in all for the church) and on first use for anything newer, such as the copy painting makes. Always `indirect: true`: without it the library reorders the index buffer, and `faceIndex` would no longer count triangles in the file's order, which face painting and `Lois.hidesHit` depend on. Call `ensureHitTest` on the mesh list before any `intersectObjects` on building meshes |
| `AppearanceController`, `MaterialLibrary` | `App.setAppearance`, from the "Weergave" buttons in the Beeld menu. White sets the global `uMVWhiteMode`, which replaces the surface colour (texture included) and the cut face colour with `uMVWhiteColor`; LOIS colours still win over it, as in BuildingLit. See-through is `Display.setSeeThrough`: each mesh gets a second building material, made the first time it is needed, at a quarter strength and writing no depth, like the ghost materials. It casts no shadow and takes no part in the cap count, so cuts are not filled. The choice lasts over a model switch |
| `RenderQuality` | `render/quality.ts` decides, `Viewer.setLightQuality` applies. Light draws at 0.75 of the pixel ratio (only when the view is 1300 device pixels high or more, as in Unity), uses a 1024 shadow map instead of 4096, and caps pictures at 6144. Pictures always draw with the 4096 shadow map. There is no SSAO, soft shadow switch or shadow distance here, so Light has nothing else to turn down. As in Unity there is no button: Automatic is the default, and the developer can add `?quality=full`, `light` or `auto` to the page address, kept in `localStorage` until another is given (`auto` also forgets a remembered card). Automatic measures 90 drawn frames after 1.5 seconds, and switches to Light, remembered per graphics card (`WEBGL_debug_renderer_info`), when their median is over 20 ms **and** over 1.5 times the browser's pace while idle (`Viewer.frameTimes` reports both kinds). The second test is because a browser can hold a page to 30 frames a second (Chrome's energy saver on battery, some embedded views), which reads 33 ms on any card; without it an RTX 3060 was switched to Light. The Unity `RenderQuality` does the same through `WebFramePace` |
| `ObjWriter` | `files/objWriter.ts`, "Downloaden als OBJ" in the edit panel: one group per part in the building root's space, a `.mtl` with one entry per name and colour (sRGB, as a .mtl is read). Nothing is mirrored, since three.js is right handed like OBJ. The `.obj` and `.mtl` go to Downloads in one zip, deflated through the browser's `CompressionStream` (85 MB of text becomes 11 MB for the church) |
| `ObjReader`, `FbxReader`, `ImportedScene` | `files/openModel.ts`, "Model openen". Not ported line by line: three.js's own `OBJLoader`, `MTLLoader` and `FBXLoader` read the file, materials become plain `MeshStandardMaterial` (colour, picture, roughness from the OBJ's `Ns` as Unity's smoothness), lights and cameras are dropped, and `GLTFExporter` turns it into a GLB, which then opens like any project file. The file window takes several files at once, so an OBJ's `.mtl` and pictures, and an FBX's pictures on disk, are found by name among the files chosen with it. As `FbxReader`: FBX before 7.0 is refused, the file's unit is applied (centimetres unless it says otherwise; three.js leaves it out, so it is applied here), and a material the file does not describe gets the stone grey `ImportedScene` uses. Both modules load only when used, so viewing never downloads them |
| `ScreenshotService`, `TurntableCapture`, `WebDownload` | `pictures/pictures.ts` and the Foto menu. `Viewer.captureFrame` draws the view once at twice the picture's size straight onto the page's own canvas (pixel ratio 1), copies it into a 2D canvas before the browser shows that frame, and puts the canvas back, so colours, shadows and the selection outline match the screen exactly. The capture camera drops the view offset, as in Unity. Sizes as the Unity browser build: long edge capped at 3840 (so Zeer groot is not offered), drawing capped at 7680 and at what the graphics card allows; a browser that draws smaller than asked gives a smaller copy, which is then scaled up. Shrinking halves in steps. Pictures keep the page's background gradient (copied from `body` in `style.css`) unless "Achtergrond doorzichtig" is ticked. A turntable turns the camera around the point looked at, one picture per step, the view turning along, with orbiting and clicking held off; the starting view comes back when it ends or is stopped. Its pictures go to Downloads as one zip (`pictures/zip.ts`, pictures stored as they are) holding what was made so far. Files are named as in Unity: `Kerk_<date>_<time>.png`, `Rondgang_<date>_<time>.zip` with `Kerk_001.png` and on |
| `ViewerAnnotation`, `AnnotationController` | `annotations/annotationData.ts` (reading and writing, pictures decoded once into object URLs) and `annotations/annotations.ts` (which one is open, its page, screen points, the test against the building every 150 ms that hides dots behind it). Only annotations with a picture or text are listed and numbered |
| `ViewerPanel.SmallScreenBoost`, phone parts of `PartPicker`, `ScreenshotService` and Player Settings | `device.ts`: `handheld` needs a browser that says it is on a mobile device (`userAgentData.mobile`, a mobile user agent, or an iPad posing as a Mac) **and** a finger as the only pointer, so every computer, touch screen laptops and narrow upright windows included, gets the full app. Sizes need no boost: `--px` never drops below 0.8 CSS pixels, which on a phone held sideways already gives 45 pixel round buttons. On a handheld: no "Bewerken" switch (editing needs typing and a file window, as on the phone app), the touch hint in Beeld, a tap may travel 18 CSS pixels (about 3 mm), and pictures draw at most 4096 pixels. Unlike the Unity phone app, which runs sideways only, the web app works held either way: never block the view or ask to turn the phone (an early version did, and that was wrong). Windows under 600 wide (a phone held upright) stack the round switches on the right in a column, so they never run into the menu buttons, and give the period name the time bar's whole width with "Geavanceerde tijdlijn" below it. The overlay keeps to the safe area (`viewport-fit=cover`), and windows under 560 high get a shorter time bar (title on one line, description at most two) |
| `AnnotationLayer`, `AnnotationImageView` | `ui/annotationLayer.ts`: dots as HTML buttons moved after every drawn frame, an SVG line to the bubble, the bubble with wheel zoom and drag on the picture |
| `ViewerPanel` | `ui/`: `menus.ts` (round buttons and cards, the Uitleg menu only when there are annotations), `timeBar.ts`, `legend.ts` (LOIS legend), `editPanel.ts` with `loisEditor.ts`, `annotationEditor.ts` and `excavationEditor.ts` |

Shadows go through `customDepthMaterial` per mesh, so they follow the cuts and the build front.

Measured December 2026 on an RTX 3060 at 1920 by 1080, GPU time per frame: the plain view 0.5 to 0.9 ms
(about 50 draw calls, since the timeline and frustum leave about 126 of the 436 meshes), a cut 0.9, a
selection 0.95, everything at once (cut, selection, line drawing) 2.6. Redrawing the shadow map is about
0.1 ms, and a 2048 map costs the same as the 4096 one, so neither is worth a softer shadow. Turning and the
time bar's glide hold 60 frames a second with no frame over 25 ms. Measure with
`EXT_disjoint_timer_query_webgl2` and the Browser pane shown, since a hidden pane stops
`requestAnimationFrame`.

Cut directions follow `model.frontFacing`, so "Vanaf de voorkant" removes the side the front faces. In
the Unity app the six cuts run along the world axes instead.

## The edit panel

`ui/editPanel.ts`, behind the pencil switch, with five pages, Tijdlijn, Zekerheid, Uitleg, Opgravingen
and Bestand. The page tabs stay at the top and "Ongedaan maken" and "Opslaan" at the foot, with a line
saying whether everything is saved, so only the page between them scrolls. Undo is shared by every page
and keeps the last 100 states. What is not always needed sits in folds (`fold` in `ui/dom.ts`, a
`<details>`), which remember being open or shut while the panel is built anew, so a page fits about one
screen. Keep it that way when adding to a page: the main action in view, lists, searches and settings
folded.

Bestand: "Downloaden als GLB" and "als OBJ", "Model openen" and "Terug naar het meegeleverde model".
Saving is not on this page but in the foot, and is greyed while there is nothing to save.

Uitleg (`ui/annotationEditor.ts`): "Uitleg toevoegen", then a click on the building places a point
there, 0.08 off the surface on the side facing the camera, stored in the clicked part's own space like
the Unity app. Then title, pages (picture from the browser's file window, text), "Verplaatsen" and
"Verwijderen" behind an inline confirm. Typing in a field is one undo step per visit to the field. Under
"Deel dat oplicht" the part that lights up when the point opens: the part it sits on, or another chosen
with "Ander deel kiezen" and a click (stored as `highlight`), and the tick "Punt verbergen als het
gebouw ervoor staat" (`hideWhenBehindModel`).

Opgravingen (`ui/excavationEditor.ts`): in Unity the excavation list is filled in the Inspector, so the
web needs a page for it. Finds show brown (the LOIS colours go off). "Aanklikken: opgraving" and a click
marks a part, or unmarks it by taking away the list entry that makes it a find, which may be a group
above it. Also a list with "Weghalen" and a search by name. Written to `excavations` only once edited.

Zekerheid (`ui/loisEditor.ts`): pick a class or the eraser, then Heel deel (puts the part in that class's
list and wipes its face painting), Penseel (a stroke that starts on the building paints instead of
turning the view, caught in the capture phase before OrbitControls), or Vlak (floods faces bending less
than 15 degrees). The page lists the classes with their colours, so the LOIS legend in the corner is
away while it is open (`App.colouringLois`), and every class is shown again on opening it, since a class
hidden in the legend could not be got back from there. The timeline page switches the LOIS colours off, since its green and red tints would
clash with them.

Tijdlijn: Pick a period (arrows either side of its name, the folded list of all periods, or the time
bar), edit its name, year, year text, description and simple-timeline tick (folded, with deleting the
period), and assign parts by clicking them with "Aanklikken:
gebouwd" or "afgebroken", or by name search. Parts not there at that period show see-through and can
still be clicked; built ones are green, removed ones red. Adding a part to a period's built list moves it
out of other periods' built lists unless the part is also removed somewhere (a part taken down and put
back legitimately has several). "Opslaan" writes to browser storage,
"Downloaden als GLB" hands the file to Downloads, "Downloaden als OBJ" a copy with only shape and colours.
The built and removed lists, the search and the timeline settings are folds.

## Walking and VR

Added December 2026, in the web app and the Unity app alike (`WalkController`, `VrController`).

- **Walking** (`walk/walk.ts`, the walking figure switch in the top right, after the line drawing one).
  The view becomes a person's eye at 1.5 m, field of view 65, the orbit controls off and the sun frozen
  where it was (`Viewer.setWalking`, which also brightens the sky fill to 1.3 so interiors are not black).
  Game style on a keyboard (W S or arrows walk, A D step sideways, Q E or left and right arrows turn, Shift
  faster, never while typing in a field), drag to look (grab style: dragging left turns right), the wheel
  steps. The walking switch in the top right is the only control of its own: on starts the walk, off ends
  it. There is no walk pad (removed December 2026, the developer found it cluttered). For the mouse-only
  user the Beeld menu's turn, tilt and zoom buttons turn, look and walk while walking, and its reset goes
  back to the start (`App.goHome`). "Naar binnen" and "Door muren heen lopen" have no button now
  (`Walk.goInside` and `throughWalls` remain). A straight view, a turntable and opening another
  model end the walk.
- **Collision** is rays against the visible building (`App.firstHit` over `App.solidMeshes`, so cut and
  LOIS-hidden faces let you through): three heights for walls with a slide along the wall, eight directions
  to push out, a ray down for the floor, steps up to 0.45 m, gravity below that. Clicking still picks.
- **Ground level** is estimated, since a model's lowest point is usually its foundations: per column of a
  16 by 16 grid the lowest level surface with 2 m of headroom, the most common of those heights in 0.1 m
  buckets. Normals are not trusted (the church's floors face down). Where nothing lies below, a plane at
  that level stands in, and a grey ground plane is shown only while walking. The start is 15 m in front of
  the building's front, looking at it. "Naar binnen" goes to the roofed spot nearest the centre, where a
  column either has a floor at ground level or its lowest surface is high overhead (the nave has no floor).
- **VR** (`walk/vr.ts`, the goggles switch, shown only when `navigator.xr` offers immersive-vr and not on a phone) is
  WebXR through `renderer.xr`, which is why the viewer's loop runs on `renderer.setAnimationLoop`. The
  headset sits in a rig at the walk's feet (local-floor, else local lifted by the eye height). Left stick
  walks (with the same collision), right stick turns in 30 degree steps, pushing it down aims a parabola to
  jump to, the trigger picks a part, B or Y goes back to the start. The page shows plain view meanwhile.
  Not tried on a headset yet: test with a headset or Meta's Immersive Web Emulator.
- **Bigger steps on a phone.** `STRIDE` in `walk/walk.ts` is 4 on a handheld and 1 elsewhere: the Beeld buttons, the
  keys and the phone window all go that many times as far, since the church is large and walking it at true
  speed by touch takes minutes. Eye height and walls stay true to size.
- **The phone as a window** (`walk/phoneWindow.ts`, a phone icon, "Rondlopen met de telefoon in je hand").
  On a handheld it takes the goggles switch's place: Chrome on Android offers `immersive-vr` as a cardboard
  split view, which is no use without the box, so the VR switch shows only on a computer or headset. Shown only
  when `navigator.xr` offers `immersive-ar` (Chrome on Android with ARCore). Hold the phone up and walk around
  the room, and the view walks through the building: each real step goes `STRIDE` times as far, through the
  walk's walls and floors, while turning, tilting and raising the phone stay one to one. The phone moves the
  camera in a rig as the headset does; each frame the rig adds the rest of the stride, or takes the step back
  where a wall is. Jumps over 0.5 m in a frame (tracking finding its place again) are ignored. The camera
  picture never shows: the scene's background is the page's sky colour while the session runs. The page's
  overlay stays on screen through `dom-overlay`, so the menus, time bar and switch keep working, and
  `beforexrselect` keeps their taps from reaching the view. A finger dragged sideways over the view turns it
  without turning yourself (the view follows the finger), for when the room ends, and a short tap picks a part.
  The Beeld turn buttons turn, zoom steps along the phone's heading, reset goes to the walk's start. Not tried
  on a phone yet.

## Not ported yet

Several buildings side by side: the browser keeps one saved project, so "Model openen" replaces the
building, and there is no "Welk gebouw" list in Beeld or "Bewaarde modellen" with "Verwijderen". With
unsaved work it first offers to download the open model as a GLB, not to save it, since the opened
model is saved over it at once.

Left out on purpose: the quit button (a page cannot close its tab) and the mouse wheel speed slider.
