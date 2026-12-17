# slop-paint

A browser-based drawing app with pressure-sensitive brushes, layers and groups, and PSD
save/export that imports cleanly into [Spine 2D](https://esotericsoftware.com/spine-import-psd).
Designed **iPad-first for Apple Pencil**; mouse, trackpad and keyboard work too. A sibling of
slop-animator, sharing its brush engines, selection tools and look.

**▶ Try it: [slop-paint.meigo.workers.dev](https://slop-paint.meigo.workers.dev)** — on an iPad,
use Share → Add to Home Screen for a full-screen app.

Built with **Svelte 5 (runes) + TypeScript + Vite + Tailwind 4** on Canvas2D, tested with Vitest and Playwright WebKit.

## Optional diagnostics

The default build and static deployment run without a reporting backend. Hosts can choose the
[diagnostics build](docs/DIAGNOSTICS.md). On those sites, **Edit → Settings → Share diagnostics**
starts **Off**. You can enable error reports alone or include slow redraws. Switch back to Off to
stop future reports on that browser.

Reports go to the site operator and include error categories, numeric code locations, app build,
browser and OS family and major version, canvas dimensions, layer count, brush and recent actions.
The app excludes artwork, filenames, typed text, clipboard contents and raw error messages.
The supplied backend groups reports and runs a daily 30-day cleanup.

## Features

**Brushes**

- **Smooth** ([perfect-freehand](https://github.com/steveruizok/perfect-freehand)), **Ink** (optional
  pooling that swells the mark where the pen lingers), **Calligraphy** (a broad nib with adjustable
  angle and flatness), **Dry brush** (bristle stripes broken where the paint runs out, with hairy
  edges; Dryness sets how dry), **Watercolour** (a see-through wash with a darker rim where the
  pigment gathers, the paper's grain in it and an uneven outline; strokes mix like glazes — yellow
  over blue makes green — and a stroke crossing itself stays even; Edge, Grain, Wobble and Mix
  colours in the gear), and textured **Pencil** (with a grade, 4H to 8B: hard and light to soft and dark),
  **Charcoal** (with a texture, Rough to Dense) and **Airbrush** tips
- **Blend tool** (J, next to the eraser): moves the paint already on the layer instead of adding
  colour. **Smear** on its bar goes from a soft blur (0) through a smudge to a long, painterly smear
  (100); **Strength** sets how strongly; **Tip** (in the gear) gives it a Soft, Hard, Grain or Rough
  edge. Like the eraser it keeps its own size, Press, Strength, Stream and pressure curve, so you can
  paint small and blend big without resizing. It blends the active layer only, so on a see-through
  layer a stroke started in empty space drags emptiness in and thins the paint
- **Wobble** for Smooth, Calligraphy and Watercolour: an uneven, hand-made edge (off by default
  for Smooth and Calligraphy; a light Smooth or Watercolour stroke keeps at least half its width however strong). Resting the Pencil no longer makes a Smooth or Watercolour tip pulse
  with the pen's small pressure changes: it can grow while you press, never shrink back
- Pressure curves — the brush, the eraser and Blend each have their own, edited as a bezier curve
- **Press** on the brush bar: size is the medium width, light pressure thins the stroke and full
  pressure widens it, by up to that many times (as in slop-animator). At 1× pressure doesn't change
  the size at all
- **Size** goes from 1 to 500 px — the slider gives the small sizes most of its travel, the box
  next to it takes a typed size, and `[` / `]` step by about a tenth of the size
- **Stream** steadies the line like a lazy brush: it trails the pen on a string, so small wobbles
  never reach it, and the same on any device and at any zoom. Pause at a corner and the line turns
  there; lift and it finishes in a smooth curve to the pen
- **Straight lines:** draw a roughly straight stroke and hold still for half a second before lifting —
  it becomes a line whose end follows the pen until you lift. Its thickness keeps the pressure you
  drew with, and it snaps to horizontal, vertical and 45° when within 3°. Undo brings the drawn stroke
  back, a second undo removes it. Curves stay as drawn. Off: **Edit ▸ Settings ▸ Hold for a straight
  line**. With a keyboard, **Shift + drag** draws a line at once. Brush and eraser, every brush type;
  not Blend
- **Smooth** (Smooth brush) rounds out wobble in the stroke's path with no lag; **Sharp corners
  where you pause** is an option, off by default for the rounded look
- Brush and eraser keep their own size, opacity, smoothing, stream, Press and brush type
- Each brush type (Smooth, Ink, Watercolour, Pencil, …) remembers its own size, opacity, smoothing,
  stream, Press and pressure curve, so switching Ink ↔ Watercolour brings back each one's tuning.
  Colour, Draw behind and Alpha lock stay shared; the eraser keeps one set whatever its type.
  **Edit ▸ Settings ▸ Each brush type keeps its own colour** (off by default) makes colour
  per type too; turning it on starts every type at the current colour
- **Draw behind** — paint goes under what is already on the layer (flats under line art), a toggle
  on the brush toolbar
- Size presets, opacity, colour swatch with a palette and picker; set-once options (stream, and
  smoothing, sharp corners, taper, pool or nib for the brush that uses them, pressure curve) sit
  behind the gear

**Fill**

- The bucket has its own colour and opacity, so line colour and flat colour stay separate
- Paint bucket with **Bridge** (small breaks in the lines count as closed, so the fill doesn't leak
  out), expand (grows the fill under the outline so no seam shows) and **Soft** (the fill runs behind the
  line to its middle, fading as the line gets stronger, so no pixel steps show — even on a grainy
  pencil or charcoal line; Soft sets how soft it ends there, 0 for a hard pixel edge; with expand on,
  whichever reaches further — Fill enclosed too). A tap that fills nothing says why in the status
  bar: off the page, an empty area on an alpha-locked layer, outside the selection, already that colour
- **Fill enclosed** — fills every area the layer's outlines enclose, behind the lines, in one step;
  it uses the same Bridge

**Outline**

- Turns a layer's solid shapes into outlines — draw solid text, get outlined text at the same size
- **Thickness**, **Wobble** (the line wanders across the edge) and **Variation** (it swells and
  thins), plus a dice to re-roll the randomness; live preview, one undo step to apply

**Filter menu** (one-off: applied to the layers' pixels, not live)

- **Levels…** (black, midtones, white, and the output range, over a histogram),
  **Hue/Saturation…** (worked by how light colours look, so −100 gives the greys your eye expects),
  **Posterize…** (2–32 colours, picked from the layer's own — a flat fill keeps its exact colour;
  Alpha steps the transparency the same way, Off by default: 2 gives hard edges, and paint laid at
  60% stays 60%; Edges: Smooth antialiases where one colour or step meets the next, Hard keeps only
  the exact colours, for pixel art),
  **Threshold…** (pure black ink; the rest transparent or white; Edges: Smooth or Hard), **Halftone…** (screentone:
  dots or lines, cell size and angle, black or the layer's own colour, on transparent or white —
  darker parts get bigger dots — see-through shading counts as lighter, so a soft airbrush
  fades into smaller dots — each dot round and in one colour, and the screen lines up across
  layers),
  **Gaussian blur…** (radius 0.2–64 px; it spreads into transparent parts too)
- **Spherize…** bulges the paint out like a fisheye lens (Amount above 0) or pinches it in (below
  0), inside the ellipse that fits the selection — draw one with **Select ▸ Ellipse** — or the
  whole page with nothing selected. Outside the ellipse nothing moves
- **Colour to alpha…** makes a colour transparent — white by default, so a scanned or photographed
  sketch's paper goes and its grey lines become see-through black, soft edges kept (alpha-locked
  layers are left out). **Sharpen…** (unsharp mask: Amount, Radius; colour only, no dark halo at
  the paint's edge). **Drop shadow…** (colour, opacity, distance, angle of the light, blur) and
  **Glow…** (colour, opacity, size, spread) draw the layer's shape behind its paint, into the
  transparent space round it
- **Grain…** is a fill, not a change to the paint: it covers the whole layer (or the selection)
  with grain round mid-grey — Amount, Size (1–8 px), Mono or Colour, and the dice for a new pattern.
  Put it on an empty top layer and set that layer to **Overlay**: the grey vanishes and only the
  grain shows on the layers below (Overlay leaves pure white and pure black as they are, so it shows
  on the colours in between). With alpha lock it covers only the paint already there
- **Clouds…** is a fill like Grain: soft, cloudy light and dark round mid-grey — Amount, Scale (the
  largest clouds, 8–1024 px), Detail (low is soft and smooth, high is rough), Mono or Colour, and the
  dice. On an Overlay layer it gives uneven light and shade, or a weathered look, to what's below
- Each previews on the canvas as you change it; OK is one undo step, Cancel or Esc puts the layers
  back. They work on the same layers as **Move**: the rows picked with **Select** in the layer
  panel, else the active layer — or every layer in the active group. Locked, hidden and reference
  layers are left out (the dialog says how many). Posterize picks one palette for all of them, and
  Levels shows their histogram together. Inside the selection if there is one; alpha lock is kept

**Selection & transform**

- **Move** (V) drags whole layers: the ones picked with **Select** in the layer panel, or the
  selected layer or group (every layer in it); one undo step. Marching ants box what a drag will
  move (locked and hidden layers stay put). A marquee is kept but hidden meanwhile
- **Select** (S) draws a rectangle, ellipse (Shift: circle) or lasso (L) selection — the shape is
  picked in its toolbar row; brush, eraser, fill and Outline stay inside it
- **Free transform** (move, scale, rotate, side stretch; Shift skews), **Distort** (4 corners) and
  **Mesh warp** (3×3 up to 8×8; finer keeps your bends), flip, keep proportions — with nothing
  selected they take the whole layer
- A selection you're moving or transforming shows as it will land: in its layer's place, with the
  layer's opacity and blend mode
- A transform belongs to the layer it came from: picking another layer applies it there first, and
  says so
- Copy, cut, paste and delete — including copying a transformed or warped selection as shown.
  Copies also go to the system clipboard as PNG. Paste uses the internal copy when the dimensions
  and pixels match, preserving its position and resolution. A different image becomes a reference
- Every selection action is on the Select toolbar row; with another tool active, an amber
  **Deselect** chip shows while a selection limits it

**Reference images**

- **File ▸ Import image…** (a file), **File ▸ Import image from clipboard**, or paste
  an image copied in another app (Photos on an iPad):
  it lands on its own faint layer just below the one you draw on, ready to move and scale, tagged
  `[ignore]` so Spine skips it
- A reference keeps its **original image**: select its layer and its handles are there (the Select
  tool comes on, and your tool comes back when you pick a drawing layer) — drag to move, corners
  scale, the top handle rotates — without losing detail. **Bake** turns it into a plain layer to paint on or
  warp it
- Saved in the PSD as a **Smart Object** (the original embedded), so it stays a reference when
  reopened here or in Photoshop. A Smart Object **distorted** in Photoshop (perspective) keeps the
  look it was saved with: it can be moved with the Move tool, but to scale, rotate or flip it, Bake it

**Text**

- **Ghost text to letter over:** the T in the layer panel adds a text layer — faint, tagged
  `[ignore]` for Spine, moved, scaled and rotated like a reference and redrawn sharp at any size.
  Pick a font, size, line spacing, letter spacing, alignment and colour; **guide lines** rule the cap height,
  x-height and baseline under each line (blank lines too), for lettering by hand
- **Randomise** the letters for a bouncy, hand-lettered layout: rotation, scale, baseline and skew,
  each by its own amount, and **Re-roll** until you like the pick. The same text looks the same on
  every device, and editing one line leaves the other lines' letters where they were
- Four comic fonts built in (Comic Neue, Comic Neue Bold, Bangers, Patrick Hand), plus **your own
  font files** (TTF, OTF, WOFF, WOFF2) — added with + in the text dialog, kept on the device, and
  removed in **Edit ▸ Settings…**
- A text layer saves its font by name, as desktop apps do (the font file never goes in the PSD).
  Opening it where the font isn't installed keeps the saved picture and marks the layer until the
  font is added; **Bake** turns it into plain pixels

**Layers**

- Layers and nested groups: **New group** (or Ctrl+G) puts the selected layer or group into one;
  drag a row by its grip to reorder it (onto the lower half of a group's row to put it in the group,
  past the last row to take it out at the bottom; a locked group takes nothing in or out; a hidden one takes layers and hides them with it),
  double-tap (or double-click) a name to rename; **Select** in the panel's header picks several
  rows (or Cmd/Ctrl+click, Shift+click) to **group** or **delete** them together, or drag them
  as one block by any picked row's grip (the floating row shows how many, stacked like a pile)
- **Blend modes** per layer — Normal, Multiply, Screen, Overlay and Add — kept in the PSD (a PSD's
  other modes are kept too)
- **Tint** per layer (the palette button in the layer strip): the layer is drawn in one colour,
  keeping its shape — recolour line art without repainting it, and change your mind any time; the
  pixels stay as painted (None takes it off). Flat: grey shading in a line takes the one colour too.
  Saved in the project PSD as Photoshop's Color Overlay; **Export PSD for Spine** paints it into the
  pixels, and Merge down keeps the look
- Visibility, lock, **alpha lock** (paint only over existing pixels), opacity per layer and per group;
  locking a group locks everything in it (new, duplicated and imported layers go beside a locked group,
  not into it)
- Duplicate a layer or a whole group in the resizable layer panel. Merge Down preserves the lower
  layer’s opacity and tint. Both layers must be visible, unlocked and set to Normal, with all parent
  groups at 100% opacity. Bake a reference before merging onto it.
- Spine tags on layer and group names: `[slot]`, `[skin]`, `[bone]`, `[mesh]`, `[merge]`, `[ignore]`;
  not using Spine? **Edit ▸ Settings…** hides the tag controls

**Undo**

- One undo stack for the whole document — strokes, fills, transforms, layer edits, renames,
  visibility, opacity and locks — 50 steps or 256 MiB of snapshots and detached layers across undo
  and redo. The immediate reverse action stays available even if it exceeds the budget.

**View**

- **iPad:** the Pencil draws, fingers navigate — one finger pans; two fingers pan, zoom and rotate
  (snapping to 90° on lift); two-finger tap undoes, three-finger tap redoes; double-tap with one
  finger to toggle the eraser. While the Pencil draws, the view stays put
- **Trackpad:** two-finger swipe pans, pinch zooms. **Mouse:** wheel pans, Ctrl/Cmd+wheel zooms
- The status bar explains whatever control you touch — on iPad that is the only tooltip
- **Number boxes drag:** press one and slide sideways to change it (Shift for finer steps), or tap
  it to type — text Size and Lines, and the Width and Height of New and Resize

**Files**

- A **project name** (set in New, or in the Document menu) names the saved and exported files
- New documents and opened images or PSDs can be up to 8192 pixels per side. Large PSDs can
  trigger a memory warning before the layers are decoded.
- **Document ▸ Resize…**: scale the whole drawing to a new size, or crop / extend the canvas around
  it at an anchor. **Keep ratio** fills in the other side as you type. Resize and Sharp layers
  keep the original layers until the replacements are ready, so they temporarily need more memory.
  A successful change of size or resolution clears undo history.
- **PSD is the project format** — save and open round-trip the layer tree, names, opacity, visibility,
  layer and group locks, alpha locks, tints, groups, reference Smart Objects and text layers, and open PSDs from Photoshop, GIMP and others
- **File ▸ Open** also takes an image (PNG, JPEG, WebP, …): it starts a new document at the image's
  size, the image as the Background layer with an empty Layer 1 on top. Save then asks where to
  save the PSD, never over the image
- A file dragged onto the app does nothing (the browser used to open it in place of the app): use
  **File ▸ Open** or **File ▸ Import image…**
- **Chrome and Edge on desktop:** Save writes back to the project's file (asking where only the
  first time). **Save as…** picks a new one. If Open detects unsupported features such as masks or
  adjustment layers, Save asks for a different file to protect the original. Keep backups of PSDs
  from other editors because some features may go undetected. Elsewhere
  Save downloads the PSD — in Safari, Settings ▸ General ▸ File download location ▸ "Ask for each
  download" gives a name and folder dialog
- Export a flattened **PNG** or a **PSD** for Spine (groups become PSD folders, layer order is draw
  order); exports use document pixels, not the screen's
- **Autosave** to the browser (IndexedDB) a few seconds after each change — waiting while you draw —
  and when the tab is hidden, restored on the next visit. It also keeps copies from up to 15
  minutes back: **File ▸ Restore autosave…**. New, Open and restoring an older copy first save the
  drawing you leave as one of those copies. If that save fails, the current drawing stays open.
  If startup recovery fails, autosave pauses until
  you create, open or restore a document and the earlier copy has been set aside safely
- If the layers ever come back **blank** (an iPad can reclaim the memory of an app left in the
  background), autosave stops before it overwrites the saved copy and offers to restore it. The
  Document menu shows how much memory the layers take, and warns on iPad when it's a lot
- **Edit ▸ Settings ▸ Sharp layers** keeps layers at the screen's pixel density (rounded to a whole 2× or 3×): crisper when
  zoomed in, 4× the layer memory at 2× and 9× at 3×. Off by default on iPad; files are saved at document pixels either way
- On iPad/iPhone, **File ▸ Save to Files…** and both exports go through the share sheet (pick
  Save to Files there); in the Home Screen app, Save does too
- On iPad, Share → Add to Home Screen runs it full-screen as an app
- **Known issue — Chrome on iPad:** after the on-screen keyboard closes (typing text, renaming a
  layer), Chrome can leave the app shifted up with a blank band below, until you open a new tab. It's
  a Chrome bug the page can't reach. Use **Safari**, or the **Home Screen app** (it runs on Safari's
  engine even when added from Chrome) — neither has it

## Keyboard shortcuts

| Key                           | Action                                                                    |
| ----------------------------- | ------------------------------------------------------------------------- |
| B / E / J / S / L / V / G / I | Brush / eraser / blend / select / lasso select / move / fill / eyedropper |
| X (hold)                      | Temporary eraser                                                          |
| [ / ]                         | Smaller / larger brush (by about a tenth of the size)                     |
| Shift+drag                    | Straight line (brush, eraser)                                             |
| Ctrl+Z / Ctrl+Shift+Z         | Undo / redo                                                               |
| Ctrl+C / Ctrl+X / Ctrl+V      | Copy / cut / paste                                                        |
| Delete or Backspace           | Clear the selection                                                       |
| W / M                         | Distort / mesh warp the selection or whole layer                          |
| Enter / Escape                | Apply / cancel a transform or Outline preview                             |
| Space+drag or middle mouse    | Pan                                                                       |
| Ctrl+= / Ctrl+-               | Zoom in / out                                                             |
| 0 / 1                         | Fit the view / 100% zoom                                                  |
| R / Shift+R                   | Rotate the view 15° clockwise / counter-clockwise                         |
| Ctrl+S / Ctrl+O               | Save / open project (PSD)                                                 |
| Ctrl+Shift+S                  | Save as… (Chrome and Edge on desktop)                                     |
| Ctrl+G                        | Put the selected layer or group into a new group                          |
| ↑ / ↓                         | Select the layer above / below                                            |

Cmd works in place of Ctrl on a Mac. New is in the File menu: browsers keep Ctrl+N for a new
window. While the pen or mouse button is down, the view keys and the wheel do nothing, and a
stroke keeps the brush it started with; a tool switch or a selection action (Delete, Cut,
Enter/Escape, W/M) finishes the stroke or drag first. W/M are the Distort
and Mesh buttons of the Select tool: with nothing selected there they take the whole
layer; from another tool they warp the selection and switch to Select.

## Getting started

Use Node.js 22.22.1 or later with npm. The pre-commit hook uses `lint-staged`, which requires
at least that version.

```bash
npm install
npm run dev        # http://localhost:5173
npm run dev:lan    # also on your local network, to try it on an iPad
```

## Scripts

```bash
npm run build        # svelte-check + tsc + production build
npm run test         # Vitest, once (test:watch to keep watching)
npm run preview      # serve the production build locally
npm run lint         # ESLint for src/
npm run check        # svelte-check
npm run format       # Prettier (format:check to only check)
npm run deploy       # build, then deploy to Cloudflare Workers (static assets only)
node tools/make-icons.mjs  # regenerate the PNG icons from public/favicon.svg
```

A pre-commit hook runs ESLint and Prettier on staged files.

### Browser tests

Install WebKit once, then run either check from the project root. Both start their own local
server and use a disposable browser profile, keeping your saved drawings separate.

```sh
npx playwright install webkit
node tools/document-smoke.mjs
npm run test:ipad
npm run bench:compositor
```

- The document checks cover autosave recovery, failed writes, competing file opens, PSD overwrite
  protection, resize rollback, clipboard handling, blend modes and redo memory. The test deliberately
  triggers two console errors for a corrupt autosave and a failed write.
- The iPad checks exercise drawing, gestures, layers, file operations and both screen orientations.
  Screenshots go to `test-results/ipad/`. Test Pencil pressure, palm rejection and memory limits
  on a physical iPad.
- The compositor benchmark redraws six layers at 2048 × 1536 in desktop WebKit and checks each
  result against a full redraw. It reports median and p90 times over 15 draws after two warmups.
  The read sizes count RGBA bytes requested from layer canvases through `getImageData`. Browser
  and GPU copies are outside that count. Compare runs on the same machine under similar load.
