# Designing

The design area is where you draw, import and arrange what the laser will burn. This page goes through every drawing
tool, the toolbars along the top, and the commands for shaping, lining up and copying your work.

Lengths are in mm. You can switch to inches (and speeds per minute) in **Preferences… ▸ General ▸ Units**; every field
on this page follows that choice.

## The design area

The big area in the middle is your laser's work area: the space the laser head (or a galvo laser's beam) can reach.
Coordinates are shown the way the laser counts them: 0, 0 is the lower-left corner and Y goes up, or for a laser
with its zero at the rear, that corner, and Y goes down the screen
([Work area](03-lasers.md#work-area)). The readout at the bottom of the design area shows where the pointer is.

<!-- screenshot: the PiLight window with the tool rail on the left, the toolbars along the top and a small design on the work area -->

- **Zoom** with **⌘=** (Ctrl+=) and **⌘-** (Ctrl+-), or pinch on a trackpad. **⌘0** (Ctrl+0) shows the whole work
  area and **View ▸ Zoom to Selection** (**⇧⌘0**, Ctrl+Shift+0) fills the view with what's selected.
- **Pan** (move the view) by holding Space and dragging, or with the scroll wheel. Whether scrolling pans or zooms is
  set in **Preferences… ▸ General ▸ Mouse wheel**.
- **Snapping** pulls what you draw or drag onto the grid and onto the edges and centers of other objects. Points you
  draw also snap to the ends and middles of the lines and curves in other objects, corners included. Turn either
  on or off in **Preferences… ▸ Workspace ▸ Grid & snapping**. Hold Alt while dragging to skip snapping for that move.
  With a drawing tool or Measure, a small square shows where a click will put the point before you click, with a label
  saying what it snaps to (**End point**, **Midpoint**, **Object edge**, **Object center**, **Guideline**, **Work area** or **Grid**). A ring and
  **Close the shape** show when a click will join the line to its first point.

You can also drop files from your computer straight onto the window to import them (see
[Importing images](#importing-images)).

### Selecting, moving and resizing

With the {{tools.select}} **Select & move** tool (**V**):

- Click an object to select it. Shift-click or ⌘-click (Ctrl+click) adds it to the selection, or takes it out.
  With several selected, a click on one of them selects just that one; dragging moves them all.
- Selected objects glow in the accent color along their outlines, with a dashed box and handles round them all, so
  you can tell a selected shape from an unselected one inside or on top of it.
- Drag a box round objects to select them. Drag left to right to pick only what sits completely inside the box; drag
  right to left to pick everything it touches (that box is drawn dashed). Shift-drag adds to what's selected. To have
  it work one way whichever way you drag, change **Box selection** in **Preferences ▸ Workspace**.
- Clicking any part of a group selects the whole group (see [Groups](#groups)). Double-click it to
  work on its parts.
- Drag a selected object to move it; anywhere inside the selection works. Arrow keys nudge the selection 1 mm (0.1 in when
  working in inches); hold Shift for 10 times that, or Alt for a tenth. Set other distances in **Preferences… ▸ Workspace ▸ Arrow key nudge**.
- Drag a handle to resize. The handles in the middle of each side, dragged in or out, change only the width or the height. A corner changes
  both, and keeps the proportions while the {{size.lock}} lock on the **Position & Size** toolbar is closed; click it to
  {{size.unlock}} unlock and stretch freely. Hold Shift while dragging any handle to keep the proportions.
- To skew, drag a side's middle handle along that side instead of in or out: the opposite side stays where it is and the
  rest leans over. Hold Shift for steps of 15°. The start of the drag decides which it is. Skewed text can still be typed
  in, and images skew too.
- Drag the round handle above the selection to rotate it. Hold Shift to turn in 15° steps.
- **Edit ▸ Invert Selection** (**⇧⌘I**, Ctrl+Shift+I) selects everything that isn't selected, and lets go of what is.
- **Edit ▸ Select by Size…** selects every object at least, or at most, as big as the size you type. It starts with the size of
  what's selected.
- **Esc** deselects (and, with nothing selected, leaves a group you're editing). **⌘A** (Ctrl+A) selects everything; **Delete** or **Backspace** deletes the selection.

The point that stays put while you resize or rotate is the selection's anchor point; see
[Position & Size](#the-position-and-size-toolbar).

## The tool rail

The column of buttons down the left side holds the drawing tools. Hover over a button to see its name and its
keyboard key. Buttons with a small solid triangle in the corner have a flyout with more choices: rest the mouse on the
button and it shows, for as long as the mouse is on the button or the flyout. Click something in it, or click the triangle,
and it stays up until you click somewhere else or press Esc.

| Button | Key | What it does |
|---|---|---|
| {{tools.select}} Select & move / {{tools.pan}} Pan (flyout) | **V**, **H** | Select, move, resize and rotate objects; or drag to move the view |
| {{shape.rect}} Shapes (flyout) | **R**, **E**, **O**, **S** | Rectangle, Ellipse, Polygon, Star, and a library of ready-made shapes |
| {{tools.text}} **Text** | **T** | Place a line of text and type it |
| {{tools.pen}} Freehand pen / {{tools.line}} Line / polyline / {{tools.curves}} Curves (flyout) | **F**, **L**, **B** | Freehand pen draws whatever your hand does; Line draws straight lines from point to point; Curves draws a smooth curve through the points you click |
| {{tools.node}} Edit nodes / {{tools.nodeAdd}} Add / {{tools.nodeDelete}} Delete (flyout) | **N** | Change a shape's outline point by point |
| {{tools.size}} Parameters / {{tools.measure}} Measure / {{tools.nodeCut}} Scissors / {{tools.tabs}} Holding tabs / {{tools.eraser}} Eraser (flyout) | **D**, **M**, **X** (Eraser) | Give a side, a circle or a corner a parameter or an exact size; measure the distance between two points; cut a line out of a shape; place [holding tabs](05-layers.md#holding-tabs); or swipe over shapes to erase them |
| {{tools.array}} Arrays & nesting (flyout) | | Copies in a grid, round a circle or along a path; nest parts |
| {{tools.apps}} Apps (flyout) | | QR code / barcode, Box Maker, Art library |
| {{tools.moveLaser}} **Move Laser** | | Click on the design and the laser head goes there, with the beam off; clicks outside the work area do nothing. Click the button again, or press Esc, to finish. The laser has to be connected and has to say where its head is; a galvo laser has no head to move |

The keys work whenever you aren't typing in a field. After you draw a shape, the tool stays on so you can draw
several in a row. If you'd rather go back to Select & move each time, turn on **Preferences… ▸ Workspace ▸ Drawing ▸
Switch to the Select tool after drawing a shape**.

New shapes, lines and text go on the layer you're working on (the one last clicked in the Layers panel, or the layer
of the object last selected). Layers hold the laser settings; see [Layers](05-layers.md).

### Shapes

The Shapes button shows the shape you used last (a rectangle to start with). Click it to draw that shape; click it
again, or click its corner triangle, to keep the flyout open.

To draw a shape, drag on the design area from one corner to the opposite one. Hold Shift to keep it 1:1 (a square, a
circle, a regular polygon).

The top row of the flyout has the basic shapes:

- {{shape.rect}} **Rectangle** (**R**)
- {{shape.ellipse}} **Ellipse** (**E**)
- {{shape.polygon}} **Polygon** (**O**): six sides to start with; change them with the pencil button.
- {{shape.star}} **Star** (**S**): five points to start with; change them with the pencil button.

Below them is the shape library:

- {{shape.triangle}} **Triangle**
- {{shape.rtriangle}} **Right triangle**
- {{shape.diamond}} **Diamond**
- {{shape.trapezoid}} **Trapezoid**
- {{shape.arrow}} **Arrow**
- {{shape.darrow}} **Double arrow**
- {{shape.cross}} **Cross**
- {{shape.speech}} **Speech bubble**
- {{shape.tag}} **Gift tag** (a tag with a hole for the string)
- {{shape.gear}} **Gear**
- {{shape.heart}} **Heart**
- {{shape.shield}} **Shield**
- {{shape.crescent}} **Crescent**
- {{shape.ring}} **Ring / washer**
- {{shape.scallop}} **Scalloped circle**
- {{shape.spiral}} **Spiral**

Each is drawn to fill the box you drag out.

A selected shape that has settings shows a small {{edit.pencil}} pencil button at its top-right corner. Click it for a panel with
everything that shape can change: **Sides** for a polygon, **Points** and **Inner radius** for a star, **Teeth** and
**Root depth** for a gear, and so on. The changes show on the design as you make them. Click elsewhere or press **Esc**
to close it. A rectangle, an ellipse or a heart has nothing to change there, so it has no button. Corners are rounded
right on the shape; see [Rounded corners](#rounded-corners).

<!-- screenshot: the Shapes flyout open, with the basic shapes on top and the shape library below -->

#### Rounded corners

Select a shape with the {{tools.select}} **Select** tool. A small dot sits just inside each corner:
drag it inward. The corner becomes a true arc, and its radius shows as you drag, in steps of 0.1 mm. Hold **Alt**
for a slower drag and finer steps. Drag the dot back out to the corner to make it sharp again.

Keys you hold while dragging a dot choose the style, and whether the other corners go along:

| Drag | What it does |
| --- | --- |
| Drag | Rounds this corner |
| **Ctrl** + drag | Makes this corner a cove |
| **Shift** + drag | Rounds all corners together, with the same radius |
| **Ctrl** + **Shift** + drag | Makes all corners coves together, with the same radius |

You can press or let go of the keys during the drag. On a Mac, **⌘** works as well as **Ctrl**. A drag without **Ctrl**
always makes corners round, also ones that were coves. A cove curves inward, as if a quarter circle were cut out of the
corner; the radius is the cove's.

- It works on corners between two straight lines, also on imported art, turned shapes and open lines. For a shape in a group,
  [enter the group](#groups) first.
- The arc can use as much of the two lines as the neighboring corners leave. When all corners move together, each stops at
  half of a line it shares with another corner.
- Rectangles, polygons, stars and library shapes whose tooltip says "corners can be rounded" keep true arcs when you resize them.
- To give corners with different radii the same one again, drag any of their dots with **Shift**.
- No dots? Zoom in: they only show where the lines are long enough on screen.

### Freehand pen

With the {{tools.pen}} **Freehand pen** (**F**), press the mouse button and draw, as with a pen on paper. Let go to finish.

- PiLight steadies your line and turns it into smooth curves with only a few nodes. Sharp corners stay corners.
- **To close the shape**, let go near where you started. A ring shows when you're close enough. Fill layers only engrave closed
  shapes.
- **To carry on an open line**, start or let go near its end node, on the same layer: the stroke becomes part of that line. Draw
  from one end of it to the other to close the shape.
- Zoom in for finer detail: the smoothing works at the size you see on screen.
- Any other stroke is its own object. To adjust one, [edit its nodes](#editing-nodes).

### Curves

The {{tools.curves}} **Curves** tool (**B**) draws one flowing curve, point by point:

1. Click to add a node. The curve runs smoothly through every node you add.
2. Click and drag to shape the curve yourself: the drag pulls out the node's two handles.
3. Click the first point to close the shape, or press **Esc**, **Enter** or double-click to finish an open line.

Every node is symmetric: its two handles are in line and the same length. To make a corner, select the node with the
**Edit nodes** tool (**N**) and choose **Corner**; see [Editing nodes](#editing-nodes).

A curve that starts or ends right on the end of an open line on the same layer becomes part of that line.

### Line / polyline

{{tools.line}} **Line / polyline** (**L**) draws straight segments. Click to add each point. Click the first point to close it into a
shape (the dots in its corners then round them), or press **Esc**, **Enter** or double-click to finish an
open line. Hold Shift for straight lines.

A line that starts or ends right on the end of an open line on the same layer becomes part of it. Draw from one end of a line to
its other end to close the shape. With **Snap to objects** on, the mouse lands exactly on those ends.

### Text

{{tools.text}} **Text** (**T**): click where the text should go. PiLight places a word there with all of it selected, so just type
to replace it. See [Text and fonts](#text-and-fonts).

### Measure

{{tools.measure}} **Measure** (**M**): drag between two points. The bar at the bottom of the design area shows the distance, how far
across (Δx) and down (Δy), and the angle. It snaps to objects and the grid (Alt skips that); Shift keeps the line
straight or at 45°. **Esc** clears it. Measuring changes nothing in the design.

### Parameters

{{tools.size}} **Parameters** (**D**), the first tool of the flyout it shares with Measure: give a side, a circle or a corner an exact size, or a parameter. See
[Sizes and parameters](#sizes-and-parameters).

### Pan

{{tools.pan}} **Pan** (**H**): drag to move the view. It shares the top button of the tool rail with **Select & move**: click that
button again (or its corner) and pick Pan. You can also hold Space and drag with any tool.

## The toolbars

The toolbars along the top of the window hold buttons for the commands in the menus. Out of the box they are
**File**, **Edit**, **Settings**, **Design / Preview** and **Shape Tools** on the first row, and **Position & Size**
and **Arrange** on the second.

- Drag a toolbar by its grip (the handle on its left) to move it, put it in another row, or start a new row.
- Right-click the toolbar area to show or hide toolbars. The **Zoom** toolbar is hidden to start with.
  **Reset Toolbars** puts them back the way they were.
- When a toolbar doesn't fit, a **»** button at its end shows the rest.

Buttons are grayed out until the selection suits them (two objects to align, three to space evenly, and so on).

## The Position and Size toolbar

The **Position & Size** toolbar shows where the selection is and how big it is, and lets you type exact values.

<!-- screenshot: the Position & Size toolbar with X, Y, the lock, Width, Height, the 3 × 3 anchor grid and Rotate -->

- **X** and **Y**: where the anchor point is. X is measured from the left edge of the work area, Y up from the bottom.
  Type a value to move the selection there.
- **Width** and **Height**: the size of the selection. Type a value to resize it.
- The two **%** boxes beside them resize by percentage. 100% is the size the selection had when you picked it.
- The lock between them: when it's {{size.lock}} closed, width and height change together so nothing gets stretched,
  whether you type a size or drag a handle. Click it to {{size.unlock}} unlock and set them separately. PiLight
  remembers it.
- The **anchor** (the 3 × 3 grid of squares): picks which point of the selection X and Y refer to, and which point
  stays put when you resize or rotate. The middle square is the center; the corners and sides are the box's corners
  and sides. Each object remembers its own anchor; when the selected objects have different anchors, no square is
  lit. New objects start with their corner nearest 0, 0 (the bottom left one, or a top one when positions are
  counted from the rear), so X 0 and Y 0 put an object right in that corner of the work area.
- **Rotate**: type an angle in degrees and press **Enter** to turn the selection about its anchor point. A positive
  angle turns counterclockwise, a negative one clockwise.

Number boxes, here and in the rest of PiLight, take a little arithmetic too:

- `30+12.5`, `(10+20)*3` or `100/4` work out the answer when you press **Enter**.
- `+30`, `*2` or `/4` change the value that's there. `-10` does too where a value can't be below zero, such as
  Width; elsewhere it means minus ten, so type `+-10` to subtract.
- A mouse wheel over a box or a slider steps it: with Ctrl 5 steps at a time, with Shift 10. In a panel or window that
  scrolls, click in the box first, so scrolling past never changes a setting. A trackpad doesn't step.

> **Tip:** Imported images can get a center anchor of their own: turn on **Preferences… ▸ Workspace ▸ Imported
> images ▸ Anchor new images from their center**.

## Sizes and parameters

A parameter is a name for a size, such as **Length = 80**. Give it to the sides that should have that size, and they all
follow when you change it.

1. Pick {{tools.size}} **Parameters** (**D**) on the left toolbar. In the box that opens, type a name and a value, and press
   **Add**. Drag the box by its title to move it out of the way.
2. Drag the {{tools.size}} tag in front of the parameter's name onto a side or a circle in the design. What will take it lights up.
   Dropped on a size that's there already, it replaces that size.

For several sides at once, click a side and Shift-click the others, also of other shapes. Then press **Apply** beside the
parameter, or drag it onto one of them.

You can also start with the side: pick it, type a new name in the bar and press Enter. PiLight adds that parameter with the
length the side has now. **Length = 80** adds it with that value.

**What you can type.** A number, a parameter's name, or a sum: `width / 2 + 3`, `2 * (hole + 5 mm)`, `max(a; 20)`. A plain
number is in the units shown; you can also write mm, cm or in after it. A parameter's own value can use other parameters.

**What can have a size:**

| Pick | Size |
|---|---|
| A side | Its length |
| A circle | Its diameter, or its radius |
| One corner, or several of a shape | How round they are |
| Two corners or circles | The distance between them: straight, across or up |
| Two sides | Their length, the distance between them, or their angle |
| A corner or circle, and a side | The distance to that side |

The design shows only the value of each size. One that comes from a parameter is bold and in the accent color; point at it to
see the parameter's name. Double-click a size on
the design to change it, and drag it to put its number somewhere else.

To remove a size, point at it and press **Delete**, or click it and then the small × beside it.

**Rules.** With two or more things picked, the bar also offers what fits them: **Equal**, **Parallel**, **Right angle**,
**Level**, **Upright**, **Center**, **Mirror**, **Touching** and **Join**. For a hole in the middle of a plate, click the
circle, Shift-click inside the plate and choose **Center**. The hole stays there when the plate changes.

**What a parameter holds stays.** Scaling a shape leaves the sides with a parameter alone. You can
still edit the rest of the shape: move its other nodes, weld something to another side, cut into it or erase part of it. The
side with the parameter keeps its size and still follows it. Only what would change that side itself is refused. Choose
**Convert to Path** to remove all of a shape's sizes. Moving, turning, mirroring, copying and rounding its corners always
work. A size that's only a number doesn't hold a shape in a scale.

## Text and fonts

Text in PiLight is turned into outlines as you type, so the laser can burn any font installed on your computer.

### Adding and changing text

1. Choose **Text** (**T**) and click on the design area.
2. Type. **Enter** starts a new line.
3. Press **Esc** or click somewhere else to finish.

To change the words later, double-click the text with Select & move and type. If you delete every letter, the text
is removed.

New text starts with the font, height, bold and italic settings from **Preferences… ▸ Workspace ▸ New text**
(**Default font**, **Default height**, **Bold**, **Italic**).

### Text settings

A selected text shows a small **A** button at its top-right corner. Click it for the text's settings, which apply to
the whole text:

- **Font**: pick from the fonts on your computer, with a search box. If a project uses a font that isn't installed,
  the font box says so and a fallback font is used. Press **↑** or **↓** in the list, or point at a font, to see your text
  in it before you pick it. **Esc** leaves the font as it was.
- **Orientation**: **Horizontal** (the usual) or **Vertical**: the letters stand upright one under the other, and each
  line becomes a column, left to right (right to left when the text has Chinese, Japanese or Korean letters). In vertical text the alignment buttons put shorter columns at the top, middle
  or bottom, letter spacing adds space down a column, and line spacing becomes column spacing.
- **Size**: the height of the text, in mm.
- **Style**: **B** (bold), **I** (italic), and whether lines are aligned left, centered or right.
- **Letter spacing**: extra space between letters, in mm (a negative value tightens them).
- **Line spacing**: the distance between lines, as a multiple of the text size.

- **Shrink to fit**: sets a **Max width**, in mm. Text that would be wider comes out smaller, and shorter text keeps its
  **Size**. It's made for names from a spreadsheet, so a long name still fits on the tag. The text stays level with the
  middle of where it was; align it centered to keep it in the middle of the tag from side to side too. It isn't there for
  vertical text or text on a path.

Resizing a text with its handles changes its size setting to match, and its max width too.

<!-- screenshot: a selected text with the A badge open showing Font, Size, Style, Letter spacing and Line spacing -->

### Variable text

The **A** button also has **Variable text**: codes you can put in a text that change from job to job. Click a code to
add it:

- `{n}`: a serial number (`{n:4}` pads it to 4 digits, such as 0042). **Next serial** and **Step** set the numbers.
- `{n+3}`: three further on than `{n}` (`{n+3:4}` with four digits, `{csv+3:Name}` for the row). A grid array writes these
  for you.
- `{date}` and `{time}`: today's date and the time. `{date:DD/MM/YY}` sets the date's layout.
- `{csv:Name}`: the "Name" column of the current row of a spreadsheet (CSV file), for names on tags and the like. Turn on
  **Shrink to fit** above it so long names stay inside the tag.

Turn on **Advance after each job** to move on to the next serial number and row each time you start a job. The badge
shows what the next job will burn.

### Text on a path

You can lay text along a curve, such as round a circle:

1. Draw the text and the shape it should follow.
2. Select both.
3. Click {{tools.textOnPath}} **Put text on path** on the **Shape Tools** toolbar, or right-click and choose **Put Text on Path**.

The shape is now the text's path. Its nodes become symmetric, so every one has handles to shape the curve with, and
corners become round. (While you edit the path, you can right-click a node and choose **Corner** to make it a corner
again.) The path is hidden and isn't engraved, but PiLight keeps it with the text, and shows it as a
dotted line while the text is selected. If you want the shape engraved too, duplicate it first.

A selected text on a path has two small buttons at its top-right corner. **A** has the text's own settings, and
double-clicking the text lets you type in it. The {{tools.textOnPath}} button below it is for the path. Click it to show
the path with its nodes: drag the nodes, their handles or the line itself, and the text follows. Press **Esc** once to
move or resize the whole path, and again to hide it. Clicking the button again or the text hides it too.

While the path is shown, a small window beside it has these settings:

- **Slide**: moves the text along the curve.
- **Offset**: the gap between the curve and the bottom of the letters.
- **Letter spacing**: extra space between letters.
- **Flip to other side**: puts the text on the other side of the curve (on a circle: inside, along the bottom).
- **Remove Path**: makes the text straight again. The path becomes a shape of its own. (Deleting the path while it's
  shown also makes the text straight.)

### Turning text into plain outlines

**Arrange ▸ Convert to Path** (**⇧⌘P**, Ctrl+Shift+P) turns text, QR codes and shapes into plain outlines. You can
then edit their nodes, but you can no longer type in the text or change the shape's settings.

## Editing nodes

Every outline is made of nodes (points) joined by straight or curved segments. Node editing lets you change an outline
point by point.

To start, select one shape and choose {{tools.node}} **Edit nodes** (**N**), or double-click the shape. (Double-clicking a text types
in it instead; convert the text to a path first to edit its nodes.) Editing the nodes of a rectangle, polygon or other
drawn shape turns it into a plain outline, so its corner radius can't be changed afterwards.

<!-- screenshot: a curve in node editing, with selected nodes and their orange handles -->

### The node tools

Click the node button again, or its corner triangle, to open the flyout. The top row has the tools:

- {{tools.node}} **Edit nodes**: select and move nodes, handles and lines.
- {{tools.nodeAdd}} **Add nodes**: click a line of the shape to add a node there. A dot shows where it will go. The shape
  stays the same until you move the node, which you can do with this tool too.
- {{tools.nodeDelete}} **Delete nodes**: click a node to delete it. Its neighbors are joined.

The {{tools.nodeCut}} **Scissors** are in the flyout of the {{tools.size}} Parameters button. Point at a
line and the piece a click cuts out turns red: it runs from one crossing to the next, or to the end of the line. Other
shapes count, and so do the shape's own lines, but not hidden layers. Where nothing crosses the line, the piece runs from
node to node. Hold **Alt** (⌥) to cut from node to node anyway. Click text once first, as cutting it turns it into plain
lines. A side or size that a parameter sets can't be cut.

Cutting a piece out of a closed shape leaves it open. That's fine for Line and Cut layers, but Fill layers only engrave
closed shapes.

Where the ends of two lines meet after a cut, they become one line. So to make one outline of two shapes that overlap, cut
out the lines inside: once the last one is gone, what's left is a single closed shape. The lines have to be on the same layer.

### Moving and selecting nodes

With {{tools.node}} **Edit nodes**:

- Drag a node to move it. Drag an orange handle to change the curve next to it. Hold Alt while dragging a handle to
  move it on its own, which makes a sharp corner from a smooth one.
- Drag the end of a line onto the end of another, or onto its own other end, and they join into one node. A node dragged
  onto the next one becomes one with it too.
- Click a node to select it; Shift-click or drag a box to select several.
- Click a line to select the nodes at both its ends. Drag a line to bend it.
- Double-click a line to add a node there.
- **Delete** or **Backspace** removes the selected nodes.
- Arrow keys nudge the selected nodes (Shift ×10, Alt ×0.1).
- **Esc** finishes.

### Changing the selected nodes

The rest of the flyout works on the nodes you've selected. It stays open while you click on the design.

- {{tools.nodeCorner}} **Corner**: makes nodes sharp corners.
- {{tools.nodeSmooth}} **Smooth**: the curve runs through the node without a corner.
- {{tools.nodeSym}} **Symmetric**: smooth, and both handles keep the same length.
- {{tools.nodeToLine}} **Make straight** / {{tools.nodeToCurve}} **Make curved**: changes the lines between the selected nodes.
- {{tools.nodeJoin}} **Join into one node**: joins two end nodes of open lines halfway between them.
- {{tools.nodeJoinLine}} **Join with a line**: draws a line between two end nodes.
- {{tools.nodeBreak}} **Break path**: opens a closed outline at the node, or splits an open line in two there.
- {{tools.nodeCutSeg}} **Delete segment**: cuts out the lines between the selected nodes.
- {{tools.nodeDelete}} **Delete nodes**: the same as the Delete key.
- **X** and **Y**: with one node selected, type exactly where it should be.

While editing nodes, right-click a node, a line or a shape for the same actions and a few more. They work on the node or
line you clicked (or on everything selected, if it's part of that). On a line, **Add Node Here** adds a node right there.
Right-clicking another shape switches to that one. **Smooth**, **Symmetric**, **Corner**, **Make
Straight** and **Make Curved** work on the whole outline when no node is selected.

- **Open / Close Path**: closes an open line into a shape, or opens a closed one.
- **Simplify** (**Light**, **Medium**, **Strong**): removes nodes that hardly change the shape. Outlines that already
  have curves are left alone.
- **Fit Curves**: replaces jagged outlines with smooth curves.
- **Done Editing Nodes**: back to Select & move.

## Shape tools

The **Shape Tools** toolbar and the **Tools** menu change outlines. Most need closed shapes (outlines that end where
they start).

### Weld, Subtract, Intersect and Exclude

Select two or more shapes, then:

- {{tools.union}} **Weld** (**Tools ▸ Weld / Union**): merges them into one outline, with the lines where they overlap removed.
- {{tools.subtract}} **Subtract**: cuts the shapes you selected later out of the first one you selected.
- {{tools.intersect}} **Intersect**: keeps only the area where they overlap. Open lines are kept where they run inside
  the other shapes.
- {{tools.exclude}} **Exclude**: keeps everything except where they overlap.

The result is one new object on the layer of the first shape you selected (the lines' layer if only open lines are
left), and the originals are removed.

A group counts as one shape. So to fill a shape with a pattern, group the parts of the pattern (**⌘G**, Ctrl+G), select it and the
shape, and choose **Intersect**: you get the pattern, cut to the shape. Intersect also removes the shape itself, so
duplicate it first if you want to cut it out too.

On the Shape Tools toolbar, rest the pointer on one of these buttons to see the result on the canvas before you
click: it's shaded in, and the shapes it replaces fade back. Move to another button to compare. On a Mac, highlighting
them in the **Tools** menu or the right-click **Shape Tools** menu shows the result the same way.

### Cut Shapes

{{tools.cutShapes}} **Cut Shapes** (**Tools ▸ Cut Shapes**) slices shapes along the outline of another. Select what you want to cut,
then Shift-click the cutter: a closed shape on a Line or Cut layer. The cutter disappears, and you keep the pieces on both
sides of it. On Line and Cut layers the pieces are open lines along the old outline; on Fill layers they stay closed, so
they still engrave.

### Combine and Break Apart

- {{arrange.combine}} **Combine** (**Arrange ▸ Combine**, **⌥⌘C**, Ctrl+Alt+C) makes several objects into one, so shapes inside other
  shapes act as holes when engraved. Unlike Weld, the outlines themselves don't change.
- {{arrange.breakApart}} **Break Apart** (**Arrange ▸ Break Apart**, **⌥⌘B**, Ctrl+Alt+B) does the opposite: one object per shape. Holes
  stay with the shape they're in; break a single shape apart and its holes become objects too. Text isn't broken apart.
- {{arrange.breakSegments}} **Break into Segments** (**Arrange ▸ Break into Segments**) takes a shape apart completely: every line or curve
  between two nodes becomes an object of its own.

### Auto-join and Delete Duplicates

These fix artwork from other programs, especially DXF and SVG files. They work on the selection, or on everything when
nothing is selected, except objects on locked and hidden layers.

- {{tools.join}} **Auto-join** (**Tools ▸ Auto-join Shapes**) joins open lines whose ends touch (within 0.1 mm) into continuous
  outlines.
- {{tools.dedupe}} **Delete Duplicates** (**Tools ▸ Delete Duplicates**) removes shapes and lines lying on top of each other, so nothing
  is cut twice.
- {{tools.removeOverlaps}} **Remove Overlapping Lines** (**Tools ▸ Remove Overlapping Lines**) is for parts that touch, such as boxes side
  by side: a wall they share is cut once, also where only part of it is shared. Every part stays an object of its own. It works on Line
  and Cut layers. From the toolbar you can set how far apart two lines may be to count as one (0.05 mm to start with).

### Optimize Nodes

**Optimize Nodes…** draws the selected shapes with as few nodes as possible, without changing how they look. That helps
with traced images and with files from other programs that come with thousands of nodes. It's with the **Edit nodes** tools on the left
(press the small corner of the button), and in the right-click menu while you edit nodes.

- The window shows the new outline and its nodes, and how many it saves. Nothing changes until you press **Optimize**, and one
  Undo brings the old outline back.
- **May differ by up to** is how far the new outline may be from the old one. More saves more nodes. Small shapes are kept closer.
- **Turn basic shapes into PiLight shapes** finds circles, rectangles, stars and other basic shapes and gives them their settings
  back, such as a corner radius.
- **Rough ones may differ by up to** is for shapes traced from an image, where a circle is never quite round.

Both join the selected objects on each layer into one object.

### Tangent circles

{{tools.tangent}} **Tools ▸ Tangent Circles** draws a circle that touches three circles you already have, handy for
filling the gaps between round parts or laying out rings and medallions.

1. Select exactly three circles (shapes as wide as they are tall, such as circles drawn with the Ellipse tool and Shift).
2. Choose **Tools ▸ Tangent Circles**. Every circle that touches all three shows in light red: up to eight, some
   between the three, some round them.
3. Click the one you want. It's added as a circle on the current layer. Shift-click to add one and keep the others
   on offer; press Esc when you're done.

The circles you add are circles too, so you can select them with others to make more.

### Offset

An offset draws an outline again a set distance further out, further in or both, for example a border round a sign or
a wider margin for a sticker. (To make up for the width the beam burns away, use
[Kerf offset](05-layers.md#kerf-offset-cut-layers) on a Cut layer instead.) Select the shapes, then click the {{tools.offset}} Offset
button on the **Shape Tools** toolbar or choose **Tools ▸ Offset Shapes…** (**⇧⌘O**, Ctrl+Shift+O):

- **Outward**, **Inward** or **Both**: which side of the shape. **Both** makes one outline on each side.
- **Distance**: how far.
- **Corners**: **Round**, **Bevel** (cut off straight) or **Sharp**.
- **Outer outlines only**: leaves out holes and shapes that lie inside another one, for example for a border round
  lettering. It's there only when the selection has some.
- **Keep original**: keep the original shape as well; off, the offset takes its place.

The design shows the result as you change the settings. Click **Offset** to make it: the new outlines are selected, ready
to move to another layer. An open line has no inside, so it gets one closed outline round it, the distance away on each
side: a quick way to turn a single line into a wider road on a map. Its ends are round with **Round** corners and square
with the others, and lines that cross share one outline if you **Combine** them first. Offset the outline again for a wider
one. Both places remember the values you used last.
⌘-click (Ctrl+click) the button on the toolbar to do the last offset again straight away.

### Smooth to curves

The {{tools.smooth}} Smooth button on the **Shape Tools** toolbar turns jagged outlines (from traced images, offsets, polylines) into
smooth curves; sharp corners stay sharp. **Tolerance** is how far the curve may stray from the outline: bigger gives
fewer nodes and smoother curves. Click **Smooth**.

### Eraser

The {{tools.eraser}} **Eraser** (**X**) is in the flyout of the {{tools.size}} Parameters button on the tool rail. A ring at the mouse shows how much it
covers.

- **To make it bigger or smaller**, hold **⌘** (Ctrl on Windows and Linux) and scroll, or press **]** and **[**. PiLight remembers
  the size. It's a size on screen, so zooming in erases something finer. The bar below the design shows the real width.
- **To zoom with the eraser in hand**, pinch on a trackpad or use **⌘=** and **⌘-** (Ctrl+= and Ctrl+-).

Swipe over shapes to erase what it passes over: the design shows the cut as you go. Hold **Shift** for a straight swipe, or click
once to erase a round spot. **Esc** puts the eraser away.

What happens depends on how you swipe:

- **Across a shape** cuts a path through it, with new lines along both sides of the eraser, so the pieces are closed shapes. A swipe
  that ends inside leaves a notch.
- **Along a line** only takes the line away: nothing is cut and no lines are added. PiLight sees that most of the swipe follows the
  line. On Fill layers it shaves the edge off instead, so the shape stays closed and filled.
- **Gaps from earlier erasing** in a shape you swipe through are mended first, so you end up with whole shapes. So are other
  small gaps in its outline.
- **Open shapes** are cut the same way and keep a wide opening. A swipe through the opening runs the new lines out to it.
- **Separate lines** are connected along both sides too, when the swipe crosses two of them on the same layer.
- **A line with nothing to connect to** just gets a gap.
- **On Fill layers** a swipe in the middle of a shape makes a hole. On Line and Cut layers a swipe that touches no lines
  does nothing.

Everything under the eraser is erased, selected or not, so hide or lock layers you want to keep safe. Images aren't
erased. Press **Esc** before you let go to change your mind, or undo afterward.

Text, barcodes and shapes with settings become plain outlines once you've erased part of them. When a
shape comes apart, each piece is an object of its own, so you can select, move or delete it. **Group** keeps them together.

### Convert to Bitmap

Right-click shapes or text and choose **Convert to Bitmap** to turn them into one image in the same place, on an
Image layer. Shapes on line layers come out as thin outlines, everything else filled.

## Align and distribute

Select two or more objects, then use the **Arrange** toolbar or the **Arrange** menu:

- {{arrange.alignLeft}} **Align Left**, {{arrange.alignRight}} **Align Right**, {{arrange.alignTop}} **Align Top**,
  {{arrange.alignBottom}} **Align Bottom**: line up those edges with the edge of the whole selection.
- {{arrange.alignHCenter}} **Align Centers Horizontally**: lines the centers up in a column.
- {{arrange.alignVCenter}} **Align Centers Vertically**: lines the centers up in a row.
- {{arrange.alignCenter}} **Center on Each Other**: lines the centers up both ways.

Centers line up on the first object you selected: it stays where it is and the others move to it. Click that one first,
then Shift-click the rest.

With three or more objects selected:

- {{arrange.distH}} **Distribute Horizontally** (**Space evenly across** on the toolbar) and {{arrange.distV}} **Distribute Vertically** (**Space evenly
  down**) spread the centers evenly between the two outermost objects.

{{arrange.centerBed}} **Center on Work Area** (**P** or **C**) moves the selection to the middle of the work area.

### Moving to a spot on the work area

The {{arrange.move}} button with a ▾ at the end of the **Arrange** toolbar moves the selection, as one block, to a spot on the work
area: **Center**, a corner, or an edge. **Laser Position** puts its center where the laser head is (connect to the
laser first, so PiLight knows where that is).

On GRBL lasers (GRBL is the control software many lasers with a moving head run), the same menu can also move the
laser head, with the beam off, to a spot on the selection: its center, a corner or the middle of a side. This also
needs the laser connected.

## Flip and rotate

- {{arrange.flipH}} **Flip Horizontal** and {{arrange.flipV}} **Flip Vertical** (Arrange menu and toolbar) mirror the selection about its center.
- {{arrange.rotate90}} **Rotate 90°** turns it a quarter turn clockwise.
- For any other angle, use the **Rotate** box on the Position & Size toolbar, or drag the rotate handle above the
  selection.

Rotating turns the selection about its anchor point (the 3 × 3 grid on the Position & Size toolbar).

## Groups

A group keeps objects together: a click selects them all, and they move, resize and copy as one.

- {{arrange.group}} **Arrange ▸ Group** (**⌘G**, Ctrl+G) groups the selected objects.
- {{arrange.ungroup}} **Arrange ▸ Ungroup** (**⇧⌘G**, Ctrl+Shift+G) takes them apart again.

Groups can sit inside other groups. Grouping a group with other objects keeps the first group inside the new one, and
Ungroup takes off one level at a time, so the inner group comes back as it was.
On imported artwork that's one object with several outlines and isn't in a group, Ungroup does the same as
[Break Apart](#combine-and-break-apart).

**To change something inside a group** without taking it apart, double-click the group, or right-click it and choose
{{arrange.enterGroup}} **Enter Group** (also in the **Arrange** menu). A dotted frame shows round the group and
everything else turns faint. Now each part is an object of its own:

- Click a part to select, move, resize or delete it, or to put it on another layer. Double-click it to edit its nodes or
  its text. Double-click a group inside the group to enter that one too.
- What you draw, paste or duplicate goes into the group. **⌘A** (Ctrl+A) selects only what's in the group.
- To leave, click an object outside the group, press **Esc** (the first press deselects), double-click an empty spot
  outside it, or choose {{arrange.exitGroup}} **Exit Group** from the right-click or **Arrange** menu. Exit Group goes up one level and
  selects the group you were in.

Grouping doesn't change layers: objects in one group can be on different layers and burn with different settings.

## Arrays and nesting

The {{tools.array}} Arrays & nesting button on the rail makes copies of the selection in a pattern, with a live preview on the
design. **Tools ▸ Grid / Circular Array…** opens it too. Pick the kind at the top of the flyout
({{tools.array}} grid, {{array.circular}} circular, {{array.path}} along a path or {{arrange.nest}} nest), change the settings,
and click **OK** to add the copies. **Cancel**, **Esc**, clicking the button again or opening
another flyout closes it without changing anything.

While the flyout is open you can still click on the design to change what's selected. When you copy several objects
at once, each copy is grouped, so the copies move as units.

**Group**, beside **OK**, is on to start with: everything the array makes goes into one group, the original included, so
it all moves together. (Along a path, only the copies are grouped, as the original stays off to the side.) Turn it off to
get separate copies, or choose **Arrange ▸ Ungroup** later.

<!-- screenshot: the Arrays flyout on Grid array, with ghost copies previewed on the design -->

### Grid array

- **Columns** and **Rows**: how many across and down, counting the original.
- **Gap X** and **Gap Y**: the space between copies, in mm.
- **Direction**: whether the copies go right or left, and down or up. Beside it is the number of cells, and below it the size
  of the whole grid.
- **Mirror every second column** and **Mirror every second row**: flips those copies, for parts that fit together better that way.
- **Shift by half**: moves every second row or column on by half a step, so round parts sit closer.
- **Count up numbers in text**: texts and barcodes count on from copy to copy by **Step**. A [variable text](#variable-text) counts on in its
  serial number or CSV row, any other text in its last number: A-001, A-002, A-003. When each job engraves a whole grid of
  serial numbers, set the variable text's own **Step** to the number of cells.

### Circular array

- **Copies**: how many, counting the original.
- **Angle to fill**: 360 spreads them evenly round a full circle; less makes an arc with a copy at each end.
- **Radius**: the size of the circle. Its center is placed straight below the selection, so the original sits at 12
  o'clock.
- **Rotate copies**: on, the copies turn to face the center, like spokes; off, they keep their direction.
- **Clockwise**: the direction the copies go round.
- **Custom center**: set the circle's center yourself with **Center X** and **Center Y**.

### Copies along a path

1. Select the object to copy.
2. Shift-click the line or shape to follow. It must be picked last.
3. Set **Copies** (evenly spaced; an open line gets one at each end), **Slide** (moves them all along the path) and
   **Turn to follow the path**.

The original and the path stay where they are; delete them afterwards if you don't need them.

### Nest parts

Nesting packs parts by their real shape into the smallest rectangle it can find, to save material. The packed parts stay
about where they were, inside the work area. Pick the settings and press **Nest** to see the result on the design. When
you change a setting, press **Nest** again. Nothing is kept until you click **OK**, and **Start** and **Frame** wait
until then. It works on the selection, or
on everything when nothing is selected. Then objects on locked and hidden layers stay where they are, and so does a
group with such an object in it.

- **Packing style**: how parts may turn to take up the smallest area.
  **Any angle** turns each part whichever way packs best. **90 degree increments** allows 0, 90, 180 and 270 degrees.
  **Maintain orientation** doesn't turn anything, for example to keep the wood's grain running one way.
- **Page margin**: the space kept free along the edges of the work area or the piece of material, for example for clamps
  or a rough edge. It's the same on every page.
- **Part margin**: the least distance between any two parts' outlines. At 0 they touch. Allow for the kerf.
- **Nest into**: **Work area** packs the parts anywhere on it. **Measured material** packs them into a piece of the
  **Width** and **Height** you give: the piece is drawn dashed, with its size, where the parts were, and the parts go in
  its top-left corner, so what's left of the piece stays in one part. Lay the material there on the laser, or move the
  nested parts to where it is. **OK** also draws the piece as a rectangle on a tool layer called **Material**, which is
  never burned. Move or delete it like any shape. It isn't nested itself, and nesting the same parts again replaces it.
- **Multipage**: on, parts that don't fit go onto new pages after this one and are nested there, as many pages as it
  takes. While the panel is open the canvas zooms out and draws the new pages beside this one; **OK** adds them. Each has
  this page's layers and settings, and you run them one by one: put in a new sheet, pick the next page and press **Start**.
  One **Undo** on this page takes the new pages away and puts all the parts back.
  Each page is made as full as possible before the next one starts, so you can stop after any of them with little waste.
- **Group**: on, the nested parts go into one group, so they move together (one group on each page).

For a tighter result, press **Keep Improving**: PiLight goes on trying other layouts and shows
each better one it finds, with how much smaller it is or how many more parts fit. The longer it runs, the better the
result tends to be. It stops when you press **Stop** or click **OK**, when you change the design or a setting, or after a
minute without finding anything better. With more pages it searches them one after another, 20 seconds without anything
better on each, and packs the later pages again when more parts fit on an earlier one. It uses most of the computer's processor while it looks.

Click **OK** to keep the result, or **Cancel** to put everything back. Groups nest as one piece, except the ones arrays and nesting make with their own **Group** setting: those
are opened first, so you can nest an array's copies, or nest again. Nothing is placed inside holes.

With **Multipage** off, parts that don't fit are lined up to the right of the work area, and the view zooms out to show them. They aren't burned
there, so you can run the job, put in a new sheet, delete the parts that are done and nest the rest. On a rotary
that's past the object's end. With it on, only parts too big for any page go there. If no part fits at all, nothing moves.

**Arrange ▸ Nest Parts…** (**⌥⌘N**, Ctrl+Alt+N), also on an object's right-click menu, opens the same panel with the settings
you used last.

## Importing images

Choose **File ▸ Import Image…** (**⌘I**, Ctrl+I), the {{file.import}} import button on the **File** toolbar, or drop files onto the
window. You can pick several files at once. PiLight imports:

- **SVG** drawings. Images inside the file come in too, on an Image layer; images it only links to are skipped. Text is
  skipped as well: convert it to paths in the program that made the file first. A drawing that fits the work area keeps its place; otherwise it's centered.
  Each shape in the file is an object of its own, and they come in as one group. **Ungroup** it, or
  [enter the group](#groups), to select single shapes, put them on other layers and so on.
  Some files draw everything as one shape, with the openings as holes in it. **Ungroup** takes that apart too, into one
  object per outline.
- **DXF** drawings (from CAD programs).
- **PDF** and **AI** (Adobe Illustrator) files. When a file has several pages, PiLight shows them so you can pick which
  to import; several pages go in side by side, each grouped. Their images come in too, where the page has them and cropped the same way, on an Image layer behind the
  lines; that includes scanned pages. Text is skipped: convert it to outlines in the program that made the file first.
  A page with only text can't be imported, and PiLight tells you if it can't read an image (JPEG 2000 and JBIG2, which some
  scanners use).
- **LightBurn projects** (**.lbrn**, **.lbrn2**): see below.
- **Images**: PNG, JPG, BMP, GIF, TIFF and WebP.

**Colors become layers.** Each color in an SVG, PDF, AI or DXF drawing goes on a layer of the same color, and everything in
one color shares a layer, so you can set up each color on its own. A layer that already has the color is used; an empty
layer you're working on takes the first new color and keeps its settings. A shape with an outline and a fill goes by its fill.
One import makes 100 layers at most (past that, the least used colors join the closest
layer, and PiLight tells you how many), white gets a color you can see, and shapes with no color go on the layer you're
working on. New layers start with PiLight's usual settings, so check them before you run the job.

A file with several layers or colors comes in grouped. If what you import is
larger than the work area, PiLight scales it down to fit, keeping its proportions, and tells you by how much. For something
that has to be cut at its real size, check that the file was saved in the units you expected. PDF pages placed side by side
are scaled so that the largest page fits by itself.

Images go on an Image layer (a new one is made if there isn't one). They start at the size set by
**Preferences… ▸ Workspace ▸ Imported images**:

- **Resolution**: sets their starting size. At 254 dpi each pixel is 0.1 mm.
- **Shrink large imports to fit the work area**: images and drawings larger than the work area are scaled down to its size.
  Turn it off to import everything at full size; PiLight then warns you when a DXF, PDF or AI drawing is too large.
- **Convert color images to grayscale**: shows color images in gray, the way they engrave. It's off to start with. The
  laser always engraves them in gray.
- **Show images with adjustments**: shows images as they'll engrave, dithering and all. It's off to start with.

> **Tip:** Open lines from DXF and SVG files often don't quite meet. Run **Auto-join** and **Delete Duplicates** (see
> [Shape tools](#auto-join-and-delete-duplicates)) before cutting.

### LightBurn projects

PiLight reads LightBurn project files (.lbrn and .lbrn2), so you can keep using designs you already have.

- **File ▸ Import LightBurn Project…** starts a new project from it, with its layers and their settings. If you already have a
  design open, the new project gets a tab of its own.
- **File ▸ Open Project…** does the same.
- **File ▸ Import Image…**, or dropping the file onto the window, adds its layers and objects to the design that's open.

With the first two, the new project has the LightBurn project's name. It isn't a PiLight file yet, so **Save** asks where to
keep it and suggests that name.

A project with several pages (LightBurn 2.2) keeps them: each LightBurn page becomes a PiLight page with the same
name, with the project's layers. **Import Image…** puts the first page on the page you're on and adds the others after it.

Each LightBurn layer becomes a PiLight layer with its settings (sub-layers too). LightBurn's tool layers, T1 and T2,
become **Tool** layers, which the laser never runs. Shapes, images and groups keep
their places. A line layer with a kerf offset comes in as a **Cut** layer with the same number. A 3D sliced
image's cleanup comes in as a Fill sub-layer that cleans after the same number of slices; where it was switched off,
so is the sub-layer. Text can still be typed in and put on a path, if its font is
on this computer. Without the font, or when it's bent or on a path in LightBurn, it comes in as the outlines LightBurn
saved, so it can't be retyped. Text with no saved outlines is skipped. Barcodes come in as PiLight barcodes you can still edit, at the same size and place; a turned one
comes in as outlines, and types PiLight doesn't make (Aztec or PDF417, say) are skipped. PiLight tells you what it
skipped. If the design doesn't fit your work area where it was, it's centered.

## Images

Photos and other images are engraved dot by dot. How they're turned into dots (the image mode) and how fine the
lines are is set on their layer; see [Layers](05-layers.md).

### Adjust Image

Select an image and click the small {{edit.pencil}} pencil button at its top-right corner to change its
tones, with a preview of the dots the laser will burn.

<!-- screenshot: the Adjust Image dialog, picture as imported beside how it will engrave -->

- At the top, choose **Side by side**, **Before | after** (drag the divider) or **As engraved only**, and the
  material to show the burn on: **Light material**, **Wood**, or **Dark (slate, anodized)**. Scroll on the preview to
  zoom; **Fit** shows the whole image and **1:1 dots** one dot per screen pixel.
- **Tones**: the chart shows how much of the image is at each shade. Drag its ▲ markers to set the black and white
  points, or click **Auto levels** to stretch the darkest and lightest tones to black and white.
- **Brightness** and **Contrast**.
- **Gamma**: below 1 lightens the mid-tones, above 1 darkens them.
- **Sharpen** brings back detail the laser spot softens (0 = off, 1 = moderate, 2–3 = strong), with **Sharpen
  radius** for the size of the detail.
- **Negative (burn the light parts)**: for dark materials where the burn comes out light, such as slate or anodized
  aluminum.

Under **Engraving** are the image's layer settings: **Image mode**, **Line interval** (the distance between
engraved lines; **DPI** is the same setting counted in dots per inch), and for halftone **Halftone cell** and
**Halftone angle**. These change the whole layer, including any other images on it.

**Reset** clears the tone settings and puts the layer settings back as they were when the dialog opened. **OK** keeps
the changes (one step to undo); **Cancel** throws them away.

### Tracing an image

Tracing turns an image into outlines you can cut or mark along. Right-click an image and choose:

- **Trace ▸ Simple** (also **Tools ▸ Trace Image Simple**, **⌥T**, Alt+T): smooth outlines round the dark areas.
- **Trace ▸ Centerlines**: one line down the middle of each stroke, for line drawings and handwriting. Put the
  result on a line layer to mark each stroke once.
- **Trace ▸ Exact**: stays as close to the image as it can, with more nodes. In an image that is only black and
  white, such as pixel art or a QR code, it follows the pixels themselves.

The image stays; the outlines are added on top of it.

### Masking an image to a shape

A mask cuts an image to a shape, a photo in a heart for example:

1. Draw a closed shape, right-click it and choose {{tools.makeMask}} **Make Mask**. The shape gets a dashed outline and a slider.
2. Drag the mask onto the image. What the mask keeps shows as it will be, and the rest of the image turns faint. Move, size or
   turn the mask until you like what you see.
3. Set the slider: white keeps the image as it is, gray fades it, and black hides it.
4. Click **Apply Mask** beside the slider. What's left is an image that fits in the mask, and you can move it anywhere.

- **To change the mask later,** select the image and click {{tools.makeMask}} **Edit Mask** at the corner of its frame. The whole
  image and the mask come back. Click **Apply Mask** again when you're done.
- **Remove Mask** (right-click) brings the whole image back at any time and turns the mask into an ordinary shape again. This and
  Edit Mask also work after you save and open the project again.
- **A mask is never engraved.** Until you apply it, the whole image is, so PiLight asks before it starts such a job.
- **Several masks** can lie on one image, each with its own shade. They're applied together. A mask that touches two images
  goes with the one it covers most of.
- **To cut the piece out round the photo as well,** copy the shape before you make it a mask, and after applying the mask choose
  **Paste in Place** (right-click).
- In a design from PiLight 1.4, a crop may still follow its shape. **Apply Mask** cuts that image down too.

**Make Mask** and **Apply Mask** are also on the Shape Tools toolbar and in the **Tools** menu.

## Art Library

The Art Library keeps designs you use again and again (a logo, a jig, a border) ready for every project, with their
layer settings. Open it with **Tools ▸ Art Library…** (**⇧⌘A**, Ctrl+Shift+A), from the {{tools.apps}} Apps button on the rail, or by
right-clicking.

- **To save:** select the objects, type a name in the Art Library and click **Save selection** (or right-click them
  and choose **Save to Art Library…**). Whole groups are saved. Pick a **Category** for it too if you like, or type a
  new one.
- **To add a saved design:** click it. It goes in the middle of the work area, and its layers are added if the design
  doesn't have them.
- **Categories:** choose one under any design, or **New category…** to start one. Categories and imported libraries
  are listed down the left of the window; click one to show its designs. **rename** and **remove** are above them.
  Removing a category keeps its designs in the Art Library.
- Double-click a name to rename it; click **delete** to remove it from the library. A search box appears once there
  are more than six designs; it looks in names and categories.
- **Import…** reads a LightBurn art library (.lbart). It becomes a library of the same name. Importing the
  same file again updates a design of that name in it. You can also drop a .lbart on the window.
- **Import folder…** reads every .lbart in the folder you pick and in the folders inside it. A file that can't be read
  is named, and the others are still imported. Files with the same name go into one library.
- **Imported libraries** are each kept in a file of their own and listed with your categories; only the one you're
  looking at is read. **My art** is what you saved yourself, and search looks in what's showing.
- **Settings export:** once you have imported libraries, it saves one ZIP file with your settings and the libraries
  in it. Import it, or drop it on the window, the same way as a settings file.

## Apps

The {{tools.apps}} Apps button on the rail opens three built-in tools:

- {{tools.barcode}} **QR code / barcode**: makes a scannable code from text or a link. Pick the **Type**:
  - **Square codes:** QR code; Micro QR for small parts; Data Matrix, the code marked on tools, electronics and
    machined parts.
  - **Shop barcodes:** EAN-13, UPC-A (US and Canada) and EAN-8 for small packs. Type the digits and PiLight adds the
    check digit, or tells you the right one if yours is wrong.
  - **Other barcodes:** Code 128, Code 39, Code 93, Interleaved 2 of 5 for cartons, and Codabar.

  Right-click one later and choose **Edit Barcode…** to change it.
- {{tools.boxMaker}} **Box Maker**: designs boxes with finger joints, or tabs and slots, ready to cut. Pick the kind of box under **Type**.
  With **Add the parts' names** on, each part gets its name and, along its edges, the names of the parts that join it there.
  They're on a Tool layer called Part names, so they're never engraved. To engrave them, change that layer's mode and turn its output on.
  - **Rectangular** boxes can have dividers and a fitted or sliding lid. **Hexagonal** boxes have six equal walls and an
    optional fitted lid; **Across flats** is the distance between two opposite walls.
  - **Curved** boxes have rounded corners and a single wall that bends round them, with rows of cuts that make it
    flexible. **Bend radius** sets the large corners, and **Large corners** how many there are; the others are bent
    tighter. **Bend cuts** picks the shape of the cuts. If the wall is too stiff, make **Cut spacing** or
    **Gap between cuts** smaller, or **Cuts per column** fewer; if it breaks, do the opposite. How well it bends depends
    on the material, so try one corner on a scrap piece first. Glue the wall's ends together at the back.
  - **Parts** shows the pieces to cut: scroll to zoom, drag to move, double-click for the whole sheet. **3D** shows the
    finished box: drag to turn it, and turn **Show the lid** off to look inside.
  - **Finger count** goes by the finger width, or choose **Set finger count** and type how many go along each edge. It's always
    an odd number.
  - **Lid hole Ø** cuts a hole in the middle of the lid for a screw or a handle.
- {{tools.artLibrary}} **Art library**: see [Art Library](#art-library).

## Pages

A project can hold several pages, each a design of its own with its own layers and undo history: the front and back of
a sign, or different jobs for the same customer. The page controls are at the bottom left of the design area.

- Click the page name to see all pages with small images of them, and click one to switch to it.
- {{page.rename}} **Rename this page** (the pencil button), or double-click the page name.
- {{page.add}} **Add a page**: a new empty page that starts with this page's layer settings.
- {{page.duplicate}} **Duplicate this page**: a copy of everything on it.
- {{page.remove}} **Remove the current page**: asks first if the page has anything on it. The last page can't be removed.

The page you're on is the one you see, and the one the laser runs.

## Guidelines

Guidelines are lines across the design area that you line things up with. They're never engraved or cut.

- **To add one,** drag from the numbers left of the work area for a vertical line, or from the numbers below it for a
  horizontal one. Its position shows as you drag. Or right-click an empty spot and choose **Add Vertical Guideline** or
  **Add Horizontal Guideline**, which also works when you've zoomed in and the rulers are out of sight.
- **To move one,** drag it with the Select tool. It snaps to the grid and to objects; hold Alt to place it freely.
- **To remove one,** drag it off the work area, or right-click it and choose **Remove Guideline**. **Remove All
  Guidelines** is on the right-click menu of an empty spot.

What you draw and move snaps to guidelines, even with the other snapping turned off (Alt skips it). Where a guideline runs
over an object, clicking selects the object. Each page has its own guidelines, they're saved with the project, and
Undo works on them.

## Moving objects to another layer

Each object belongs to one layer, and the layer's settings decide how it burns. To move objects to another layer,
select them, right-click and choose the layer under **Move to Layer**. A tick shows the layer they're all on already.
You can also Command-click the layer in the Layers panel (Ctrl-click on Windows and Linux).

Images can only go on Image layers, and shapes and text only on other kinds of layer, so layers that don't suit the
selection are grayed out. See [Layers](05-layers.md) for setting up layers.

## The right-click menu

Right-click the design area for the commands that suit what's under the pointer.

On an empty spot: **Paste**, **Select All**, **Invert Selection**, **Import Image…**, **Insert from Art Library…**, **QR Code /
Barcode…**, **Add Vertical Guideline**, **Add Horizontal Guideline**, **Zoom to Work Area** and **Zoom to Design**.

On an object (right-clicking something that isn't selected selects it first):

- **Cut**, **Copy**, **Paste**, **Duplicate**, **Delete**.
- **Group** / **Ungroup**.
- **Arrange**: the align commands, **Center on Work Area**, **Flip Horizontal**, **Flip Vertical**, **Rotate 90°**
  and **Nest Parts…**.
- **Move to Layer**.
- Depending on what's selected: **Edit Nodes**, **Edit Path**, **Remove Path**, **Edit Barcode…**, **Put Text on Path**,
  **Make Mask**, **Apply Mask**, **Edit Mask** and **Remove Mask**.
- **Trace**: **Simple**, **Centerlines** and **Exact**.
- **Shape Tools**: **Weld / Union**, **Subtract**, **Intersect**, **Exclude**, **Combine**, **Break Apart**,
  **Auto-join** and **Delete Duplicates**.
- **Convert to Path** and **Convert to Bitmap**.
- **Zoom to Selection**, **Save to Art Library…** and **Insert from Art Library…**.

While editing nodes, right-clicking opens the node menu instead (see [Editing nodes](#editing-nodes)).

## Copying and undoing

- **Edit ▸ Undo** (**⌘Z**, Ctrl+Z) and **Edit ▸ Redo** (**⇧⌘Z**, Ctrl+Y) step back and forward through your changes,
  what you had selected included.
- **Cut**, **Copy** and **Paste** (**⌘X**, **⌘C**, **⌘V**; Ctrl+X, Ctrl+C, Ctrl+V). What you paste lands with its
  middle at the mouse pointer, or where you right-clicked. With the pointer away from the design, as when you use the
  Edit menu or the toolbar button, it lands a little below and to the right of the original.
  You can also paste on another page or in another laser tab: objects go on the layer with the same color and type
  there, and if there isn't one, their layer comes along with its settings.
- **Paste** also takes what you copied in another drawing app, such as Adobe Illustrator or Inkscape: select the shapes
  there, copy, and paste in PiLight. Each color goes on a layer of its own, as when you import a file. Text has to be turned
  into outlines before you copy it. A copied image can be pasted too, and copied words become a text object. PiLight pastes whatever was copied last, here or in
  the other app.
- **Edit ▸ Paste in Place** (**⇧⌘V**, Ctrl+Shift+V) puts what you copied or cut in PiLight exactly where it was.
- **Edit ▸ Duplicate** (**⌘D**, Ctrl+D) makes a copy just beside the original in one step. Turn on **Preferences ▸
  Workspace ▸ Duplicate in place** to have it exactly on top.

Copies of grouped objects get groups of their own, so they never join the originals' groups.

## Keyboard shortcuts for drawing

**Tools ▸ Keyboard Shortcuts…** lists every command's key, with a search box, and lets you give any command a key of
your own.

| Key | What it does |
|---|---|
| **V** | Select & move |
| **N** | Edit nodes |
| **F** | Freehand pen |
| **X** | Eraser |
| **B** | Curves |
| **L** | Line / polyline |
| **R**, **E**, **O**, **S** | Rectangle, Ellipse, Polygon, Star |
| **T** | Text |
| **M** | Measure |
| **D** | Parameters |
| **H** | Pan |
| **P** or **C** | Center the selection on the work area |
| Shift while drawing | Square, circle, regular shape, straight lines |
| Shift while rotating | Turn in 15° steps |
| Shift while dragging a handle | Keep the proportions, with the size lock open |
| Alt while dragging | Don't snap |
| Shift-click | Add to or take out of the selection |
| Arrow keys | Nudge 1 mm (Shift ×10, Alt ×0.1) |
| **Enter** | Finish a line or curve |
| **Esc** | Finish a line or curve / cancel / deselect / clear the measurement |
| **Delete** / **Backspace** | Delete the selection (or the selected nodes) |
| Double-click a shape | Edit its nodes (a text: type in it) |
| **⌘G** (Ctrl+G) / **⇧⌘G** (Ctrl+Shift+G) | Group / Ungroup |
| **⌥⌘C** (Ctrl+Alt+C) / **⌥⌘B** (Ctrl+Alt+B) | Combine / Break Apart |
| **⇧⌘P** (Ctrl+Shift+P) | Convert to Path |
| **⇧⌘O** (Ctrl+Shift+O) | Offset Shapes… |
| **⌥T** (Alt+T) | Trace Image Simple |
| **⌥⌘N** (Ctrl+Alt+N) | Nest Parts… |
| **⇧⌘A** (Ctrl+Shift+A) | Art Library… |
| **⌘I** (Ctrl+I) | Import Image… |
| **⌘=** / **⌘-** / **⌘0** (Ctrl+= / Ctrl+- / Ctrl+0) | Zoom in / out / to the work area |
| **⇧⌘0** (Ctrl+Shift+0) | Zoom to Selection |

If you're used to LightBurn's keys, choose **LightBurn** in **Preferences… ▸ General ▸ Keyboard shortcuts**. Single
keys then align (**L**, **R**, **T**, **B**, **C**, **E**), **P** centers, **,** and **.** rotate, and **⌘** (Ctrl)
with **L**, **R**, **E**, **T** picks the drawing tools; some menu keys change too. **Tools ▸ Keyboard Shortcuts…** shows
the keys for the style you've picked.

## See also

- [Layers and settings](05-layers.md)
- [Keyboard and mouse](12-shortcuts.md)
- [Running a job](06-running-jobs.md)
