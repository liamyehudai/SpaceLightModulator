# Light Space Modulator · Color Studio

🌐 **Open the app:** <https://liamyehudai.github.io/SpaceLightModulator/>
📦 **Repository:** <https://github.com/liamyehudai/SpaceLightModulator>

A browser app for designing slice-form sculptures of transparent coloured disks
(red, green, blue, cyan, magenta, yellow). It's inspired by Moholy-Nagy's *Light
Space Modulator*. Cross disks freely in 3D, and the app cuts halving-joint slots
wherever two disks meet. It exports SVG cut sheets and STL models.

![The editor: a 3D view of the sculpture, the disk list and base plate on the left, and sculpture stats, checks and assembly order on the right](docs/screenshots/overview.png)

## The interface

- **Left panel:** add disks (keys `1`–`6`), the disk list, the base plate, and
  material and slot settings.
- **Centre:** the 3D view. Move, rotate and snap tools sit top left; the
  Gel / Light / Stage lighting presets sit top right.
- **Right panel:** sculpture stats, the checks, the assembly order and every joint.
  Selecting a disk opens its inspector at the top of this panel.
- **Top bar:** undo and redo, Save and Open, mm / in units, **Cut sheets**
  and **Export**.

### Disk inspector

Select a disk to change its colour, shape, size, position and rotation. The
inspector also lists each slot on the disk, with its width and wall lean, and
shows the disk's cut profile as SVG or STL.

![The disk inspector for a selected magenta disk, showing shape choices, position and rotation fields, and its slots](docs/screenshots/disk-inspector.png)

### Scale the sculpture

**Scale…** resizes the whole piece to a target largest-disk diameter, using the
presets (11 in, 10.75 in for a Glowforge bed, 8.5 in for a Letter gel sheet), or
by a factor.

![The Scale dialog with largest-disk diameter presets and the base plate option](docs/screenshots/scale.png)

### Cut sheets

**Cut sheets** packs every colour onto sheets of your chosen size, with red cut
lines, dashed blue bevel guides and labels. Download one SVG, or a zip with one
file per physical sheet.

![The cut sheets preview with one sheet per colour, showing slot paths and labels](docs/screenshots/cut-sheets.png)

### Glowforge Pro export

**Export → Glowforge Pro…** nests the parts by their real outline, kerf
compensates them, and lists each sheet with its fill level. Download the job
as a zip, or a fit-test SVG to calibrate the kerf first.

![The Glowforge Pro export dialog with laser settings on the left and a nested preview of each colour's sheet on the right](docs/screenshots/glowforge.png)

## Run it

Open `index.html` in a browser (Chrome, Edge, Safari or Firefox). There's no
build step. Three.js and Tailwind load from a CDN, so the first load needs an
internet connection. Serving the folder also works: `python3 -m http.server`,
then visit <http://localhost:8000>.

Your work autosaves in the browser. **Save** / **Open…** write and read a
`.json` project file.

## How the slots work

Slots are never built into a disk. They're recomputed every time you move or
rotate anything:

1. For every pair of disks, the app intersects their mid-planes. The part of
   that line inside **both** circles is the overlap.
2. The overlap is split at its middle. One disk is slotted from the middle to
   its rim on one side, the other disk from the middle to its rim on the other
   side, so they slide together like a cross-lap joint. **Flip** swaps the sides.
3. **Angled to partner** (default): the slot walls lean to stay parallel to the
   crossing disk, so the joint is snug at any angle. Each face's opening is
   `(t + clearance) / sin θ` wide, and the slot shifts by `t · cot θ` between
   the top and bottom face. Here `t` is the sheet thickness and `θ` the angle
   between the disks.
4. **Straight (laser)**: perpendicular cuts, widened by `t · |cot θ|` so an
   angled disk still slides through. A laser can cut this directly; the fit is
   looser at shallow angles.

The checks panel flags problems: disks that are parallel and overlapping,
crossings too shallow to slot, slots that cut a disk apart or cross each other,
and disks that can't be assembled. Assembly fails when a disk would have to
slide two different ways at once, which happens when three disks cross in a
loop. **Assembly order** gives a working build sequence, and **Play** animates it.

## Disk shapes

Each disk can be a **circle, octagon, star, diamond, equilateral triangle,
square** or a **custom SVG outline**. Pick it under **Shape** in the disk
inspector. A shape's **Size Ø** is the circle it fits inside (its farthest
point touches that circle), so scaling, packing and bounds work the same for
every shape. Rotate a shape within its plane with the disk's Z rotation.

- **Star**: set the number of points (3–24) and how deep the inner corners
  go (*Inner %*, relative to the points).
- **Custom**: click the Custom button (or *Load SVG…*) and choose an `.svg`.
  The app uses the largest closed outline in the file as the plate. Closed
  outlines inside it are cut out as holes (the way a laser cutter treats
  them), whatever their fill or winding. Curves, arcs and transforms are fine.
  Extra pieces outside the outline, islands inside a hole, holes that cross
  each other, and text are ignored, and an outline that crosses itself is
  rejected. A slot that runs into a hole simply opens into it.
- **SVG template** (top right of the Shape section) downloads a drawing with a
  dashed circle and a centre cross. Draw inside the circle: the circle is the
  disk's size and the cross is its centre. Without the template's guide group
  (`id="lsm-guide"`), a shape is centred on its bounding box and scaled to fit.
  Up in the drawing is up on the disk at rotation (0, 0, 0).

Slots, bevels, grooves, cropping and exports all follow the real outline. With
concave shapes (stars, custom), a slot can cut straight through an arm. The
checks panel then reports the disk as cut into pieces; move or rotate it.
Cut-sheet packing still reserves each part's full circle.

## Thickness per colour

Off by default. Tick **Material & slots → Thickness per colour** to give each
colour its own sheet thickness (say 1/8 in red and 3/16 in blue acrylic).

- A slot's width follows the disk that slides into it. A 3 mm disk gets a 6 mm
  slot for a 6 mm partner, and vice versa.
- The bevel shift and the base-plate groove follow each disk's own thickness.
- Choosing a sheet-material preset sets every colour at once.
- Turning the mode off goes back to the single thickness; your per-colour
  values are kept for next time.
- Cut sheets, the build sheet and the Glowforge guide list each colour's
  thickness. The Glowforge fit test gets one coupon row per thickness, so you
  can calibrate kerf on each material.

## Base plate (3D printed)

The turntable plate is a printable part. Set its **diameter**, **height** and
**floor** (the solid layer that is always left under the grooves) in the
left panel.

- Any disk lowered below the plate's top gets a **groove** cut for it. The
  groove is the disk's own shape (plus the fit clearance) swept straight up its
  plane, so the disk lowers in along its own plane and rests on the groove's
  curved bottom at exactly the designed height.
- A disk that would reach into the floor layer is **cropped flat** at the groove
  floor so it stands on it. On the angled setting, the crop leans to match the
  disk's tilt so the flat edge sits level. The cut sheet marks that edge
  "base floor".
- **Seat in base** (in the disk inspector) lowers a disk until its rim touches
  the groove floor.
- The base is part of the assembly order. Every seated disk has to drop in along
  its own plane, so disks tilted in different directions may need the base
  placed first.

## Scaling a project

**Scale…** (in the Sculpture panel) resizes the whole sculpture, either to a
target largest-disk diameter (11 in, 10.75 in, 8.5 in presets) or by a factor.
Disk sizes and positions scale together, and optionally the base plate's
diameter and height. Angles are untouched. Sheet thickness, fit clearance and
the base floor **don't** scale, since they describe your material, so slots
still fit the same sheets. One undo reverts it.

## Glowforge Pro

**Export → Glowforge Pro…** builds a ready-to-load job:

- One SVG per sheet of acrylic, one colour per sheet. **Sheet width / depth**
  default to 12 × 11 in (up to the 19.5 × 11 in print area).
- **Nesting:** parts are packed by their actual outline (not a bounding
  circle), and turned 90° or 180° when that fits more on a sheet. Each part
  goes on the first sheet of its colour it fits, at the spot that keeps the
  sheet's used width smallest, then highest, then left-most. Positions come
  from the no-fit polygons of each outline approximated by a 64-sided
  polygon that encloses it, so part spacing is never less than you set. That
  runs for many part orders and keeps the layout with the fewest sheets, then
  the fullest sheets, then the shortest last sheet. Leftover space stays on
  the right. Concave shapes (stars) are treated as their convex outline, and
  small parts aren't placed inside other parts' holes.
- **Kerf compensation** (default 0.008 in): slots are drawn narrower and circles
  slightly larger, so parts come out at their designed size.
- **Slots:** *Straight through* (default), since the laser cuts straight down,
  or *Angled + guides* if you'll file the bevels by hand.
- Colours map to Glowforge steps: red = Cut, blue = Score (part and slot
  names as vector strokes; the app ignores SVG text), green = Ignore (bevel
  guides).
- `fit-test.svg`: three coupon pairs at kerf −0.004 / chosen / +0.004 in. Cut it
  first and keep the setting whose pair slides together snugly.
- `GLOWFORGE-SETUP.txt` walks through every step. The ZIP also has the build
  sheet, the project file and the base-plate STL.

An 11 in disk is right at the ~11 in front-to-back print limit, and kerf
compensation pushes it just over. Use the Pro passthrough, or the one-click
"largest disk 10.75 in" fix in the dialog.

## Exports

| Export | What you get |
| --- | --- |
| SVG: all cut sheets | One file, one layer per colour, packed onto your sheet size (default Letter 8.5 × 11 in) |
| SVG per sheet (.zip) | One file per physical sheet, for the cutter |
| STL: assembled | Every disk and the base plate in place, millimetres, Z up |
| STL: base plate | The grooved plate alone, flat side down, ready to print |
| STL: flat parts | Every disk lying flat, top face up |
| Fabrication pack (.zip) | All of the above, one STL per part, the base plate, the project file and a build sheet |

In the SVGs, **red** lines are cuts on the top face, as marked "TOP FACE" on
each part. **Dashed blue** lines show where an angled slot comes out on the
bottom face, a guide for filing or cutting the bevel. **Black** text is labels
(engrave or ignore); each slot names the disk that slides into it, the crossing
angle and the bevel.

## Shortcuts

`1`–`6` add a disk · `W` move · `E` rotate · `Q` local/world axes · `S` snap ·
`D` duplicate · `Del` delete · `F` focus selection · `H` frame all · `T` spin
the turntable · `⌘/Ctrl+Z` undo · `⇧⌘Z` / `Ctrl+Y` redo · `⌘/Ctrl+S` save.
Click a disk again to select the one behind it. Drag the X / Y / Z letters in
the inspector to scrub values.

## Files

- `index.html`: layout (Tailwind) and the Three.js loader
- `js/svgshape.js`: custom shapes from SVG (path parser, normalising, the template)
- `js/geometry.js`: joints, angled slot outlines, watertight meshes, the grooved
  base plate (a small BSP boolean), assembly search (pure JS, also runs in Node)
- `js/exporters.js`: SVG sheets, Glowforge jobs (circle packing, vector
  label font, fit test), binary STL, ZIP, build sheet
- `js/app.js`: 3D editor, panels, undo, wall projection, turntable
- `css/app.css`: small style additions
