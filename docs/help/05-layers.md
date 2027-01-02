# Layers and settings

Every object in your design sits on a layer, and the layer holds the laser settings that object burns with: how
fast the head moves, how much power it uses, how many times it goes over, and how it fills an area. This page covers
the **Layers** pane, every setting a layer can have, the **Material Library** where you keep settings that worked,
and the **Material Test** that helps you find them.

> **Warning:** Wear eye protection made for your laser's wavelength, never leave a running laser alone, keep a fire
> extinguisher near, and vent the fumes outside. Never burn PVC or vinyl: they give off chlorine gas that harms you
> and corrodes the machine.

## What a layer is

A layer is a color plus a set of laser settings.

- **Color.** Each layer has its own color, and objects on it are drawn in that color, so you can see at a glance
  what burns how. No two layers can share a color: in the color picker, colors other layers already use are crossed
  out. PiLight has 100 colors chosen to be easy to tell apart, and gives a new layer the one that stands out most from those
  on the page. LightBurn's own colors are below them, and layers from a LightBurn project keep theirs.
- **Objects.** Every object belongs to exactly one layer. To move shapes and text to another layer, select them and
  click that layer in the list. Images stay where they are with a plain click: Command-click the layer (Ctrl-click on
  Windows and Linux) to move a selected image there, or right-click the image and choose the layer under **Move to
  Layer**. Shift-click a layer to select everything on it. Selecting an object also brings up its layer's settings.
- **Mode.** A layer burns its objects by its mode: **Cut**, **Line**, **Fill**, **Image** or **Tool** (see
  [Modes](#modes)). Images can only go on an **Image** layer, and shapes and text only on the other kinds.
- **Run order.** Layers run from the top of the list down. Drag a layer up or down to change the order. A common
  order is engraving first and cutting last, so parts don't drop or shift before they're engraved. The design is drawn
  the same way: where objects overlap, the one that burns last lies on top, and a click picks it.
  PiLight never changes the order by itself: a cut above an engraving burns first. (A rotary on a galvo laser burns
  the design strip by strip, all layers in order in each strip.)

<!-- screenshot: the Layers pane with three layers, one of them with a sub-layer, and the settings below -->

## The layer list

The **Layers** pane shows the list of layers at the top and the settings of the selected layer below it.

Each row shows the layer's color, its name, and a short summary: the mode, speed, power, the number of passes (as
"×2" when there's more than one) and how many objects are on it. Click a row to see and edit that layer's settings.

### Buttons above the list

| Button | What it does |
| --- | --- |
| {{layer.add}} **Add layer** | Adds a new layer with a free color, at the bottom of the list. |
| {{layer.delete}} **Delete layer** | Deletes the selected layer. You can't delete the last layer, or a layer that still has objects on it: move or delete those first. With a sub-layer selected, it deletes that sub-layer. |
| {{layer.addSub}} **Add sub-layer** | Adds a sub-layer to the selected layer (see below). |
| {{layer.removeUnused}} **Remove unused layers** | Removes every layer with nothing on it, sub-layers and all, in one step you can undo. A design always keeps at least one layer. |
| **Layer visibility & output actions** | **Invert Visible** and **Invert Output** swap which layers are shown and which run; **All Visible** and **All Output** turn them all on. |

PiLight adds layers as you pick settings, so empty ones can pile up; **Remove unused layers** clears them away.

### Buttons on each row

- **Show / hide** (◉ / ◌): hides the layer's objects on the canvas. A hidden layer **still burns** if its output is
  on. Hiding a layer also lets go of anything selected on it.
- **Lock** (🔓 / 🔒): keeps the objects visible but stops them being selected or moved. Handy for jigs and templates.
- **Output on / off** (● / ○): with output off, the job skips this layer completely. Use it to run only part of a
  design.
- {{layer.air}} **Air assist** (the fan): turns air assist on or off for this layer. Air assist blows air at the spot being
  burned, which keeps flames down and cuts cleaner. It's on for new layers.

### Copying settings to another layer

1. Right-click the layer whose settings you want and choose **Copy Settings**.
2. Right-click another layer and choose **Paste Settings from “…”**. Paste them on as many layers as you like, also on
   another page or in another tab.

Everything below the layer's color is copied: its mode, speed, power, passes and the rest. The layer keeps its own name,
color, objects, sub-layers and output. A sub-layer's settings are copied the same way, by right-clicking its row.

Pasting is grayed out where the mode doesn't suit what's on the layer: an Image layer's settings can't go on a layer with
shapes, or the other way round.

The same menu has **Select Everything on This Layer**, which Shift-clicking the layer does too.

### Default settings for a color

**Make Default**, the bookmark with a plus beside the layer's name, keeps the layer's settings for its color. When **Add layer**
picks that color again, the new layer starts with them. Once a color has a default, two more bookmarks appear: **To Default**
(with a check mark) gives those settings to the layer that's selected, and the one with an × forgets them.

### Sub-layers

A sub-layer is another pass over the same objects with its own mode and settings, run right after its layer. For
example: engrave a shape on a **Fill** layer, then cut round it with a **Cut** sub-layer, without copying the shape
onto a second layer.

1. Select the layer.
2. Click {{layer.addSub}} **Add sub-layer**. A new **Line** sub-layer appears under it, with the layer's speed and power and one pass.
3. Set its mode (**Cut** if it goes through the material) and settings like any layer.

Things to know:

- Sub-layers show as rows under their layer. Each starts with its own **−** button to remove it.
- A sub-layer uses its layer's color, and is shown, hidden and locked with it. It has its own output and air assist
  buttons.
- Turning a layer's output off turns its sub-layers off too. Their own setting is kept for when the layer is back on.
- If a layer has several sub-layers, they run in list order. Drag a sub-layer up or down to change that order.
- **Run last** makes a sub-layer wait until every layer has burned. Use it for a cut when another layer still has to be
  engraved on the same part: otherwise the cut runs right after its own layer, and the part is loose before the rest is
  engraved. The sub-layer moves to the bottom of the list, under **Run last**. If several run last, they go in the order
  of their layers.
- Which objects a sub-layer burns depends on its mode. An **Image** sub-layer burns the layer's images. A
  **Cut**, **Line** or **Fill** sub-layer burns its shapes and text, and the outline of each image: what the image
  actually burns, with white and see-through parts left out. So a **Cut** or **Line** sub-layer under an image traces round it,
  and a **Fill** sub-layer makes a cleanup pass over it. Under [3D slices](#3d-slices-relief) it can also clean
  between the slices.

## Modes

Pick the mode in the **Mode** list in the layer's settings, or click it in the layer's row in the list, such as
**Fill ▾**. A sub-layer's mode is changed the same way.

| Mode | What it does |
| --- | --- |
| **Cut** | Burns along the lines, to go through the material. |
| **Line** | Burns along the lines, to mark or score the surface. |
| **Fill** | Engraves the inside of closed shapes, line by line. Open shapes are left out. |
| **Image** | Engraves an image. |
| **Tool** | Shown on the design but never engraved. |

**Cut** and **Line** both run along the lines of your shapes. The difference is [Kerf offset](#kerf-offset-cut-layers): a **Cut** layer
can make up for the width the beam burns away, so parts come out the size you drew. A **Line** layer always burns right
on the line. The mode also shows at a glance which layers cut, and settings you save to the Material Library are listed
under the right type. Picking **Cut** doesn't make the laser burn deeper: power, speed and passes decide whether it goes
through.

A layer with images on it has to stay an **Image** layer, and a layer with shapes or text can't become one.
Sub-layers can be any mode.

**Tool** layers are for guides, jigs and notes. They're never engraved and aren't counted in the time estimate. With
a tool layer's output on, **Frame** traces it, so you can see where the work goes on the bed. With **Start from** on Current position or User origin,
it also counts when the job is placed: draw the outline of a coaster on a tool layer, set the origin at the coaster's corner,
and the engraving lands inside it as drawn.

The rest of this page goes through each setting. Which ones you see depends on the mode and on your laser: some only
appear on galvo lasers, or on lasers that have a motorized Z axis.

> **Note:** Settings are shown in mm and mm/s. You can switch to inches, and to speeds per minute, in
> **Preferences**.

## Settings every mode has

### Passes

How many times the laser goes over the layer's objects. More passes cut deeper without needing more power in one
go. Up to 100 (up to 256 when it's **Slices** on a 3D slice layer, see [3D slices](#3d-slices-relief)).

Start with 1 for engraving. For cutting, two or three faster passes often give a cleaner edge than one slow pass.

### Speed

How fast the head (or, on a galvo, the beam) moves while burning, in mm/s. Slower burns deeper and darker.

New layers start at 10 mm/s, which suits cutting on many diode lasers. Engraving usually runs much faster, and galvo
lasers faster still: the Material Test starts galvos at 1000 mm/s. Your laser's top speed limits the field.

### Power

How much of the laser's power to use, in percent. Higher burns deeper and darker. New layers start at 80%.

On a laser whose power can't be set, **Power** is hidden and the layer list shows the frequency instead.

If a value is outside what your laser accepts, PiLight sends it at the laser's limit and tells you which settings it
changed when you press **Start**.

### Min power

**Min power** (%) shows on lasers with a Ruida controller, for **Cut** and **Line** layers and for offset fills. The head
slows down in corners, so a steady power burns them darker. With a lower **Min power**, the controller turns the power
down as the head slows, and back up to **Power** at full speed.

It's the same as **Power** until you change it. Lower it a little at a time on scrap: too low, and corners don't cut
through. Material settings and LightBurn files bring their own.

### Laser tube (lasers with two tubes)

On a Ruida laser with two tubes, set **Laser tubes** to **Two** in [Device Settings](03-lasers.md). Each layer then has
**Laser tube**: **Laser 1**, **Laser 2** or **Both lasers**. With both, **Power** and **Min power** are for laser 1, and
**Laser 2 power** and **Laser 2 min power** for laser 2; they're the same as laser 1's until you change them.

PiLight doesn't move the job for the distance between two heads. Try a small job at low power first.

### Air assist

Set with the {{layer.air}} fan button on the layer's row (see [Buttons on each row](#buttons-on-each-row)).

**Air strength** (%): on lasers that set the air per layer (for example xTool's network gantry lasers), this field
shows while air assist is on. Lower it if light pieces get blown around.

### Focus offset and Z step per pass

These show only when your laser has a motorized Z axis: turn on **Motorized Z (head or bed)** in **Device Settings**,
or your laser's device file turns them on.

- **Focus offset** (mm): moves the focus this far into the material. A negative value moves it above the surface, to
  defocus the beam for a softer, wider mark. Leave it at 0 to burn at your normal focus.
- **Z step per pass** (mm): shows when **Passes** is more than 1. After each pass the focus goes down this much, so
  it follows the cut into thick material. The head returns to focus at the end of the job (not
  on galvo lasers). A step about the depth
  each pass cuts is a good start.

Z moves are relative to wherever the focus is when the job starts.

### Fields of your laser's own

Some lasers add fields of their own (from their device file). They appear after the standard ones, with a hint
explaining each.

## Cut and Line settings

Cut and Line layers burn along the lines of your shapes and text. The settings below control where each closed cut starts
and ends, and whether the cut is solid, dashed or held by tabs.

<!-- screenshot: a Line layer's settings with Holding tabs on -->

### Kerf offset (Cut layers)

The kerf is the width of material the beam burns away. Cut right on the line, a part comes out smaller than you drew it
by one kerf, and a hole comes out bigger by the same.

**Kerf offset** (mm) makes up for it by moving the cut. The number is exactly how far the line moves:

- **Positive** moves it outward: outlines a little bigger, holes a little smaller.
- **Negative** moves it inward: outlines smaller, holes bigger.
- **0**, the starting value, cuts right on the line.

Your design doesn't change; the moved cut shows in the job preview.

To find your number:

1. Set **Kerf offset** to 0 and cut a 50 mm square.
2. Measure the piece with calipers. The kerf is 50 minus what you measured.
3. Enter half of that, since the beam burns away half its width on each side of the line. A piece of 49.8 mm means a
   kerf of 0.2 mm, so enter 0.1.

It depends on the laser, the material and its thickness, so it's saved with your Cut settings in the Material Library. A
Cut setting saved without one sets it to 0.

- **Tighter or looser fits.** A bigger number makes joints tighter, a smaller one looser.
- **Holes** are closed shapes inside another closed shape on the same layer. They move the opposite way by themselves, so
  both come out right with one number. A shape inside a hole counts as a part again.
- **Holes on a layer of their own** aren't recognized as holes: they move just as the number says. Give that layer a
  negative number to make them smaller.
- **Open lines** have no inside, so they're cut as drawn. Close a shape first if its size matters.
- **Parts that share an edge**, or lie closer together than the kerf, can't all come out the right size. PiLight warns
  you in the job preview, and also when a hole or slot is narrower than the kerf.

> **Tip:** Don't use both: if you already grew your shapes with **Tools ▸ Offset Shapes…**, leave **Kerf offset** at 0.

### Overcut

**Overcut** (mm) carries each closed cut on past where it started, so the last bit is sure to be through. 0 is off;
1 mm or so is plenty when parts stay attached at one spot. Not used with **Perforate** or **Holding tabs**.

### Lead-in

**Lead-in** (mm) starts each closed cut this far out in the scrap (outside a part, inside a hole) and comes in
square to the edge, so the small mark where the laser starts stays off the part. 0 is off.

When **Lead-in** is more than 0, **Lead-out too** appears: the cut leaves the same way, into the scrap. It's on by
default.

Not used with **Perforate** or **Holding tabs**.

### Start at corners

**Start at corners** begins each closed cut at a sharp corner, where the small start / stop mark hides, instead of
at the nearest point.

### Cut direction

**Cut direction** sets which way closed cuts go round, as seen on screen from above: **As drawn** (each shape the
way it was drawn), **Clockwise ↻** or **Counterclockwise ↺**.

### Perforate

**Perforate** makes a dashed cut, for fold lines and tear-off edges. Two fields appear:

- **Cut**: the length of each burned dash (mm). Starts at 2 mm.
- **Skip**: the uncut gap between dashes (mm). Starts at 1 mm.

### Holding tabs

**Holding tabs** leaves small uncut bridges so parts stay in the sheet until you snap them out. It isn't offered
while **Perforate** is on.

- **Tabs per shape**: how many bridges on each shape, spread evenly along it, open lines too. Starts at 4. With 0, only the tabs
  you place by hand are left.
- **Tab width** (mm): how long each bridge is along the cut. Starts at 0.5 mm. Make it wider for thick or heavy
  parts.
- **Skip inner shapes**: no tabs on shapes inside other shapes, so holes and cut-outs inside a part drop free. On by
  default.

**Place by Hand** picks the {{tools.tabs}} **Holding tabs** tool, which is also in the flyout of the {{tools.size}}
Parameters button. It shows every tab on the design: a ring is one PiLight spread out, a filled dot is one you placed.

- **Click a cut** to add a tab there. Any shape on a Line or Cut layer can have them, holes and open lines too.
- **Drag a tab** along the outline to move it.
- **Click a tab** to remove it: under the mouse it turns red, with an ×. **Delete** does the same. Right-click it for
  **Remove All Tabs from This Shape**.

Outside this tool, a selected shape shows its tabs as well. **Visible** beside the button, or
**View ▸ Show/Hide Holding Tabs**, hides them.

**Esc** finishes. A shape you change this way keeps its tabs where they are, also when you move, turn or resize it. Its
automatic ones become yours to move, and **Tabs per shape** and **Skip inner shapes** no longer count for it. **Make
automatic** gives every shape on the layer its automatic tabs back (with 0 tabs per shape it says **Remove all**). If the layer's **Holding tabs** was off, the first
tab you place turns it on with 0 tabs per shape, so the other shapes stay as they were.

Shapes without tabs keep their **Lead-in** and **Overcut** when **Tabs per shape** is 0. Shapes with tabs have neither.

### Wobble (galvo lasers)

On galvo lasers that offer it, **Wobble** makes the beam trace small circles as it moves along the cut, which
widens the kerf (the width of material the beam removes). That helps a deep cut clear out. Two fields appear:

- **Wobble size** (mm): the width of the circles. Starts at 0.3 mm.
- **Wobble step** (mm): how far the beam moves on for each circle. Starts at 0.1 mm.

## Fill settings

Fill layers engrave the inside of closed shapes. By default the laser scans back and forth in lines across the
shape, turning on over the inside and off outside.

<!-- screenshot: a Fill layer's settings with Outline after engraving on -->

### Line interval

**Line interval** (mm) is the distance between the engraved lines. Smaller means a more solid, darker fill that
takes longer. **DPI** sits beside it and is the same setting the other way round (lines per inch: DPI = 25.4 ÷ line
interval in mm). Change either and the other follows.

0.1 mm (254 DPI) is a good start on diode and CO2 lasers. Galvo lasers often use finer lines: the Material Test
starts them at 0.03 mm.

### Overscan

**Overscan** (%) lets the head run on past the end of each line with the laser off, so it's at full speed again
before the next line starts burning. Without enough, the edges of a fill come out darker than the middle.

It's a percentage of the speed: the run-out in mm is speed × % ÷ 100, so 2.5% at 300 mm/s is 7.5 mm. The hint under
the field shows the run-out in mm. New layers start at 2.5%. Some lasers need at least a certain run-out for a speed;
then the field can't go below it and the hint says so.

Galvo lasers don't show Overscan. They aim the beam with small mirrors that reach full speed almost at once, so their
lines have no run-out.

### Scan angle

**Scan angle** (°) turns the direction the lines run. 0° scans left to right. Try 45° or 90° if you see lines or
banding along the grain of the material.

### Rotate scan every pass

When **Passes** is more than 1, **Rotate scan every pass** appears under **Scan angle**. Each pass scans at the
scan angle turned once more (for a scan angle of 30°: 30°, 60°, 90°…), so deep engravings come out smooth instead of
ridged.

> **Note:** This turns by the **Scan angle**. If that is 0° when you switch it on, PiLight sets it to 15°.

### Bi-directional

**Bi-directional** burns on the way back as well as the way out, which roughly halves the time. Turn it off if the
lines don't quite line up and edges look ragged.

### Ramp

**Ramp** fades the power in from the edges of each shape, which makes sloped walls: good for rubber stamps and for
stronger raised detail. Two fields appear:

- **Ramp length** (mm): how far in from the edge the power reaches full. Starts at 1 mm.
- **Edge power** (%): the power right at the edge. Starts at 0%.

### Fill shapes individually

**Fill shapes individually** finishes each shape before moving on to the nearest next one, instead of scanning
across all of them at once. It's much faster when the shapes are spread out.

### Fill groups together

**Fill groups together** finishes one group before moving on to the nearest next one, and scans across everything in a
group at once. Use it when each piece is a group of several shapes, such as badges with a name and a logo. Objects that aren't in a group
count as one each. It can't be on together with **Fill shapes individually**.

### Outline after engraving

**Outline after engraving** traces the shapes' edges after engraving them, for a crisp border. Two fields appear,
for the outline only:

- **Outline speed** (mm/s). Starts at 20 mm/s.
- **Outline power** (%). Starts at 40%.

With several passes, the outline is traced after each pass.

### Use offset pattern

**Use offset pattern** fills each shape by tracing its outline inward, ring by ring one line interval apart, instead
of scanning back and forth. Edges come out crisp, and it's fast on galvo lasers. With it on, **Overscan**, **Scan
angle**, **Bi-directional**, **Ramp**, **Rotate scan every pass** and **Crosshatch** don't apply and are hidden.

It starts at the edge and works inward. Turn on **Start from the middle** to engrave the innermost ring first and work
out to the edge.

The offset pattern is part of the layer, not of a material setting, so the Material Library doesn't save or change
it.

### Crosshatch

**Crosshatch** adds a second fill at 90° to the first, for a more even, solid engraving. It takes twice as long.

## Image settings

Image layers engrave images. The laser scans the image line by line, like a fill. **Speed**, **Power**,
**Passes**, **Line interval** / **DPI**, **Overscan**, **Scan angle**, **Bi-directional** and **Rotate scan every
pass** work as they do on [Fill layers](#fill-settings).

Brightness, contrast and other changes to the image itself are made on the image, not on the layer.

### Image mode

**Image mode** sets how the gray tones of the image become burns.

| Image mode | What it does |
| --- | --- |
| **Jarvis (photos)** | Dithering: turns gray into a pattern of dots spaced so they look like shades from a distance. A good start for photos. |
| **Stucki** | Dithering, similar to Jarvis. |
| **Floyd–Steinberg** | Dithering with a finer, grainier pattern. |
| **Atkinson (contrast)** | Dithering that keeps more contrast; light areas come out lighter. |
| **Ordered / Bayer** | A regular dot pattern. |
| **Halftone** | Round dots on an angled grid, like a newspaper photo. |
| **Threshold (B&W)** | Each dot is black or white, nothing between. For logos and line art. |
| **Grayscale (variable power)** | Changes the power for every shade instead of making dots. |
| **3D slices (relief)** | Burns a relief, one depth level a pass. Galvo lasers only. |

A new image layer starts with **Grayscale** on a diode, fiber, MOPA or UV laser that can change its power as it goes, and with
**Jarvis** on every other laser: a CO2 laser can't vary its power fast enough, and Ruida, Trocen and TopWisdom controllers
don't take grayscale from PiLight.

In every mode except **Grayscale**, each dot is either burned at **Power** or not burned at all.

### Dot width correction

**Dot width correction** (mm) shows in every image mode except **Grayscale**. If photos come out too dark or muddy,
your beam burns wider than the line interval. Each burned run is then fired this much shorter. Start around half
your spot size; 0 is off.

### Min power (grayscale)

In **Grayscale**, **Min power** (%) takes the place of **Dot width correction**. It's the power used for the
lightest gray; black gets **Power**. Pure white isn't burned at all. Set it just below the power that starts to
mark your material, so light grays still show.

### Halftone settings

In **Halftone**, two fields appear:

- **Dot size** (mm): the size of each dot's cell. Starts at 0.8 mm. It can't be smaller than twice the line
  interval; the hint shows the lines per inch and how many scan lines make up each dot.
- **Screen angle** (°): the angle of the dot grid. 45° hides the grid best.

### 3D slices (relief)

**3D slices (relief)** burns a relief, such as a coin, from a grayscale image: black is burned deepest and white
not at all. It's offered on galvo lasers only.

- **Passes** becomes **Slices** (up to 256): one pass for each depth step. Each pass burns, at full **Power**, only
  where the image is darker than in the pass before, so black is burned every pass and white never. More slices
  give smoother slopes and take longer.
- **Scan angle** becomes **Rotate scan by**: the first slice scans at this angle, and each one after it turns by as much
  again. 17° gives 17°, 34°, 51° and so on, so the lines of the slices don't add up to ridges. It starts at 15° (unless you
  had set an angle). 0° scans every slice straight across.
- **Focus offset** doesn't apply to 3D slices and is hidden.
- On a galvo whose head PiLight can lower, two more fields appear: **Step Z down by** (mm) and **Every** … **passes**.
  They lower the focus as the relief deepens: see [Galvo and fiber lasers](09-galvo-lasers.md#focus-and-motorized-z).
  On other galvo lasers a note says why they're missing.

A relief with many slices can make a very large job. If it's too big, PiLight stops and tells you which layer and
slice it reached: use fewer slices, a wider line interval or a smaller area.

#### Cleaning between slices

Deep engraving leaves debris that gets in the way of the next slices. A cleaning pass, usually faster, with less power
and a higher frequency, clears it:

1. Select the 3D slices layer and click {{layer.addSub}} **Add sub-layer**.
2. Set the sub-layer's mode to **Fill**, and give it its own speed, power, frequency, line interval and scan angle.
3. Set **Clean every** to how many slices to engrave between cleanings. 10 cleans after every 10 slices, and once more
   after the last. 0 cleans only once, after the last slice.

Each cleaning goes only where the slices since the last one engraved, so finished high parts aren't dulled. Turn on
**Clean the whole image** to go over all of it each time. The sub-layer's **Passes** is how many times each cleaning
goes over it. On a laser that steps the focus down, the cleaning happens at the depth the slices have reached.

**Run last** isn't offered while **Clean every** is set. Cleaning adds time: check the estimate before you start.

## Galvo and fiber laser settings

These settings show only on lasers that use them, mostly galvo lasers (fiber, MOPA and UV). They sit right after
**Speed** and **Power**, because they matter most on these lasers.

### Laser source

**Laser source** shows on lasers with two sources, such as xTool's F2 Ultra, F1 Ultra, F1 and F2. Choose which one burns
this layer: **MOPA (fiber)** (**Fiber** on the F1 Ultra, **Infrared** on the F1 and F2) or **Diode (blue)**. The diode has no frequency or pulse width, so those fields hide
when it's picked.

### Frequency

**Frequency** (kHz): how many thousand pulses a second the laser fires. It changes how the mark looks as much as
**Power** does, so it's worth testing (the Material Test can vary it). New layers start at 30 kHz. On some lasers
the hint shows the range the laser takes.

### Pulse width (Q-Pulse)

**Pulse width** (ns), called **Q-Pulse** on JCZ (EZCAD) galvo cards, is how long each pulse lasts. It matters most
on MOPA lasers: shorter pulses are used for color marking. New layers start at 200 ns. On a UV laser, frequency and
speed matter far more.

Which lasers show it:

- JCZ (EZCAD) cards: always.
- BSL cards: MOPA and UV lasers.
- xTool galvos: MOPA lasers.

Frequency shows on JCZ and BSL galvo cards and on xTool galvos; **Wobble** (see [Cut and Line settings](#wobble-galvo-lasers))
on the same lasers, on Cut and Line layers. A laser's device file can hide or add fields.

## Material Library

The **Material Library** keeps settings that worked, by laser and material, so you can put them back on a layer in
one click. Open it with **Tools ▸ Material Library…** (**⌘⇧L** (Ctrl+Shift+L)), or with the {{tools.library}} library button at the
bottom of a layer's settings.

<!-- screenshot: the Material Library with a laser's materials open and one setting selected -->

### Saving a layer's settings

When a test or a job comes out right:

1. Select the layer.
2. At the bottom of its settings, click the {{file.save}} save button (**Save these settings to the library…**).
3. Enter the **Material** (for example "Birch plywood"), an optional **Name** that tells settings of the same type
   apart (for example "Deep" or "Blue"), and the **Thickness**. Thickness starts at 3 mm on Cut and Line
   layers and 0 on others; 0 means it doesn't matter, as for engraving. Add **Notes** if you like: focus, air, supplier.
4. Click **Save**.

The setting is listed under the layer's mode, so check that a layer that goes through the material is set to **Cut**, not
**Line**, before you save it. It's saved for the laser you have selected, and the layer is linked to it.

### Linked settings

A layer that got its settings from the library shows the entry's name at the bottom of its settings:

- **✓ matches**: the layer still has the entry's settings.
- **changed: …**: you've changed some settings since (hover to see all of them). Click **Update entry** to save the
  layer's settings into the library entry, or **Revert** to put the entry's settings back on the layer.
- **(entry deleted)**: the entry is no longer in the library.

Click the **×** on that line to remove the link. The layer keeps its settings.

### One material for all layers

Pick the material you're working on in the **Material for All Layers** list, above the layers. PiLight sets every layer
from the Material Library by its type: a Cut layer gets the material's Cut setting, a Fill layer its Fill setting, and
so on. Sub-layers are set too. It's one step to undo.

- The list has the materials with settings for the current laser, each thickness on its own. Materials with a starred
  setting come first, under **Favorites**.
- With several settings that fit, such as a "Light" and a "Dark" fill, the starred one is used. Pick another from the
  short list on the layer's row.
- Cut settings are only used for the thickness they were saved with. Line, Fill and Image settings saved for another
  thickness still fit.

Each row shows how its layer stands: **✓** or the setting's name, **Changed** when you've changed it since, **Own** when
the layer has settings from somewhere else, and **No setting** when the library has none for that type of layer. A layer
with no setting keeps the ones it has, which may be from the material before: check it before you start. Once its
settings work, click **No setting** to save them to the library for this material.

The material is saved with the page. A new layer gets its settings too, and so does a layer you switch to another type,
unless you've changed its settings. Tool layers, and sub-layers that clean between slices, are left alone. Choose **No
material** to take the choice off: the layers keep their settings.

In the Material Library, **Apply to All Layers** does the same with the setting you've selected: it goes on every layer
of its type, and the other layers get that material's other settings.

### Favorite Materials

The **Favorite Materials** list at the bottom of a layer's settings holds the settings you've starred for the
current laser, grouped by material. Pick one to apply it to the layer. Until you star some, the list is empty.

To star a setting, click the ☆ beside it in the Material Library. Favorites are kept per laser, so each laser has its
own list.

### Finding and applying settings

- **This laser** shows settings for the selected laser, for its model, and for any laser. **All lasers** shows
  everything.
- Settings are listed as a tree: laser ▸ material ▸ type (**Cut**, **Line**, **Fill**, **Image**) ▸ settings. Click a
  branch to open or close it, or type in **Search materials…**.
- **Cut** and **Line** both run along the lines. Cut settings go through the material; Line settings mark or score it.
  Applying one sets the layer's mode to match. To move a setting between the two, change its **Type**.
- Double-click a setting, or select it and click **Apply to "…"**, to apply it to the selected layer or sub-layer. If
  the setting was tuned on a different laser, PiLight tells you.

### Editing settings

Select a setting to edit it on the right: **Laser** (the laser it was tuned on, or **Any laser**), **Material**,
**Thickness**, **Type**, **Name (optional)**, **Speed**, **Power**, **Passes**, **Interval** (on Fill and Image), **Image
mode** (on Image), **Frequency** and **Q-Pulse** or **Pulse width** (on lasers that have them), **Air assist**, **Notes** and [Photos](#photos-of-your-results).

The other buttons:

- **＋ New** adds a blank setting for the selected laser, ready to name.
- **Duplicate** copies the selected setting.
- **Use for this machine** files a setting from another laser under the selected one.
- **Delete** removes the setting from the library after asking.

### Deleting many settings at once

- To delete everything for a laser, such as a LightBurn library you imported for a model, or a whole material or type,
  point at its row in the list and click the {{edit.delete}} bin at the end of it. While you search, only the settings the
  search shows are deleted.
- To delete several settings, click the first, then **⌘-click** (Ctrl-click) others to add them, or **Shift-click** to take all
  the ones in between. Then click **Delete** on the right.

PiLight asks first and tells you how many settings will go. Deleted too much? Click the {{edit.undo}} undo button at the
top of the library: each click brings back one delete. It's there until you close the library; after that, the settings and their photos are gone for good.
To keep a copy, use **Export…** first.

A saved setting keeps all the layer's settings, including the ones the editor doesn't show (tabs, lead-in,
overscan and so on), and applying it puts them all back.

### Photos of your results

A photo of a test card or a finished piece shows what a setting really does, long after the scrap is gone. Select a
setting, and under **Photos**:

- **Add photo…** picks one or more photos from your computer (JPEG, PNG or WebP, and HEIC on a Mac). You can also drop
  them on the window while the setting is selected.
- **Take photo…** uses a camera on this computer, such as a webcam or a USB camera.

Click a photo to see it large and to write a note under it. PiLight remembers the main settings each photo was taken
with, and tells you if you've changed the setting since. A setting with photos shows its newest one in the list.

To keep results from several tries on one material, save each as a setting of its own, with its own photos and notes.

Photos stay on your computer. **Export…** and a laser's backup file include them, so those files get bigger. Sharing a
laser doesn't send them. **Duplicate** leaves them out, since they show what the original did.

### Manufacturer's settings

If your laser's device file comes with the manufacturer's material settings for its power, PiLight adds them when
you add the laser. For a laser added before they were available, click **Manufacturer's Settings** in the library.
Any it already has are skipped. Check each one on a scrap piece first.

### Import and export

- **Import…** reads a PiLight library (.json) or a LightBurn library (.clb). PiLight then asks which laser model the
  settings are for; every laser you have of that model lists them, including ones you add later. Check speeds from a
  LightBurn library before you use them. Air assist follows LightBurn's setting for each entry. Importing the same
  LightBurn library again updates the settings already there for that model and adds only the new ones. Settings you saved
  yourself, and imported ones you changed in PiLight, stay as they are. Two settings that share a name both stay. Line settings with "cut" in their name or a kerf offset come in as **Cut**, the others as
  **Line**: change the **Type** of any that are wrong.
- **Export…** saves the settings shown in the current view as a PiLight .json file, to back up or share.

## Material Test

A material test burns a grid of small squares, each with slightly different settings, so you can see which one
looks best on your material. Then you copy that square's settings into a layer and save them to the library.

> **Warning:** Run tests on a scrap of the material you'll use, and stay with the laser while it runs.

1. Choose **Tools ▸ Material Test…**, or press the {{tools.materialTest}} button on the **Settings** toolbar.
2. Under **Test type**, choose **Cut** (each square is an outline) or **Engrave** (each square is filled in).
3. Under **Vertical/Rows**, pick the **Setting** that changes from row to row, with **From**, **To** and **Count**
   (up to 20). The first value is at the bottom and they go up. The image on the left shows the values.
4. Under **Horizontal/Columns**, do the same for a second setting. You can vary **Speed**, **Power**, **Line
   interval**, **Passes** and, on lasers that have them, **Frequency** and
   **Q-Pulse** (the pulse width). If you pick the setting the other one has, the
   other one changes to the first setting in its list that's free.
5. Under **Layout**, set the **Square** size, the **Gap** between squares and the **Label height**.
6. Click **Test Settings…** to set what every square gets: speed, power, passes, the line interval of an Engrave test, air
   assist and, on lasers that have them, frequency and Q-Pulse. The rows and columns take over the settings they vary; the
   line beside the button shows the rest. Cut and Engrave tests each have their own. They start at one pass, a line
   interval of 0.1 mm (0.03 mm on galvo lasers) and air assist on.
7. Leave **Show labels** on to engrave the row values beside the grid, the column values below it and, under those, the
   settings every square has, so the card says how it was made. **Label Settings…** has their speed, power and so on. Until you change them there, the labels use the test's frequency, Q-Pulse and air assist.
8. Turn on **Show outline** for a line round the whole test, made after the squares and labels. Cut through the material,
   it leaves the test as a card you can keep. In **Outline Settings…**, set the **Margin** and the line's own **Speed**,
   **Power** and **Passes**. Use settings you know go through this material.
9. Choose where it goes under **Place it**: **Middle of the work area**, or **At position**, then set **X** and **Y**
   for the test's lower-left corner (labels and outline included). They count from the same corner of the work area as the
   rulers. The dialog warns you if the test would run off the work area.
10. Click **Frame** to see where it will burn, then **Start**.

Each laser remembers its own Test, Label and Outline settings for the next test.

The image on the left shows the test as you set it up, with each square shaded by how much its settings put into
the material: darker for slower, stronger or more passes. It's a guide only; your material decides the real result.
Under it are the number of squares, the estimated time and the test's size. The dialog warns you if the test is
bigger than the work area.

The test burns straight from the dialog and nothing is added to your design, so there are no test layers to clean
up afterwards. While the dialog is open the test is shown on a page of its own; closing the dialog takes it away.

To move or change the test before burning it, click **Add to Project** instead. The test is then added to your
design: each square on its own layer, named with its values (for example "Material test: S100 · P50%"), and the
labels on a layer of their own ("Material test labels"). The outline, if there is one, is on the last layer.

Click a field's unit, such as **mm** or **mm/s**, to see it in another one. **Speed** and **Line interval** show, and
their labels are engraved, in the same units as in the **Layers** pane, so you can copy the best square's values straight
into a layer.

A sensible first test on a diode or CO2 laser is the one the dialog starts with: speed up the rows (50 to
400 mm/s) and power across the columns (20 to 100%), five of each, on an Engrave test. Galvo lasers start with their own
faster speeds and finer line interval.

After the test, find the best square and read its speed and power from the labels. Set a layer to those values and
save them to the library (see [Saving a layer's settings](#saving-a-layers-settings)).

### Test presets

Give a test a **Name** and click **Save as Preset** to keep its settings for this laser, the
outline included. Pick it again from
**Preset** next time. Change a preset and click **Update Preset**, or click **Delete Preset** (and **Really
Delete?**) to remove it.

## See also

- [Designing](04-designing.md)
- [Running a job](06-running-jobs.md)
- [Galvo and fiber lasers](09-galvo-lasers.md)
