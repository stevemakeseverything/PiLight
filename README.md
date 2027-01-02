# PiLight

Laser design and control for diode, CO2, fiber, MOPA and UV lasers, on Mac, Windows and Linux. Free and open source.

**[Download PiLight](https://pilight.app)** · [Help and user guide](https://pilight.app/help/) ·
[Report a problem](../../issues/new?template=bug.yml) · [Suggest a feature](../../issues/new?template=feature.yml) ·
[Our mission](https://pilight.app/mission.html) · [PiLight on Discord](https://discord.gg/HMcHHAUmRg)

The quickest way to report a problem is **Help ▸ Report a Problem…** inside PiLight: it fills in your PiLight version,
computer and laser for you. Please don't post anything private (passwords, Wi-Fi details, serial numbers): everything
here is public.

Laser device files are in [PiLight-devices](https://github.com/stevemakeseverything/PiLight-devices). The app is a Rust
core in a native desktop app (Tauri 2).

## Highlights

- **Simple from the start.** A simpler experience was the goal from day one. Plenty of advanced capability is there,
  but it stays out of the way until you need it.
- **Finding your laser actually works.** Find My Laser works on USB and also on your Wifi or Ethernet network at the same time and names
  what it finds. Adding a laser never asks about ports, protocols or baud rates: PiLight works them out.
- **More lasers than "GRBL over USB".** xTool's newer lasers on Wi-Fi or USB (X1 CO2, F2 Ultra, F2 Ultra UV, P3), the
  ComMarker COX (BSL galvo card) and the ComMarker Omni 1 (JCZ / EZCAD galvo card), alongside GRBL diode lasers.
- **Smart galvo field calibration.** Burn a grid of 81 dots, take one photo and make a single ruler measurement:
  PiLight finds every dot and corrects the lens. Manufacturers' EZCAD settings and lens-correction files load
  directly.
- **Cameras, focus and material height.** For lasers that support a bed camera, it can align to typically about a millimetre, and
  PiLight measures material height and will focus on lasers that can.
- **A Virtual Laser to play with.** Simulate any laser and watch jobs burn in 3D, rotary included, with no
  hardware.
- **Opens your LightBurn work.** LightBurn projects (.lbrn2 / .lbrn), device files, material libraries and art
  libraries (.lbart) import directly.
- **Material tests that remember.** Grid tests of speed, power, interval, frequency or passes, saved as presets for
  each laser, plus a material library per laser.
- **Design tools built in.** Text (including text on a path), barcodes and QR codes, box maker, arrays, image tracing,
  nesting, variable text for production runs, print & cut, and an art library.
- **Helps people with untested lasers.** A step-by-step laser test sends a private report, and Share This Laser
  sends a working setup so the next owner just picks it from the list.
- **AI assistants welcome, never in charge of the beam.** Claude and other assistants that speak MCP can work on the
  design and prepare the job, but only you can start the laser.
- **Yours to arrange.** Themes with a built-in color editor, toolbars and panels you can drag where you like, and
  in-app updates.
- **Linux too.** PiLight runs on macOS, Windows and Linux.
- **Plugins.** Add features from **Tools ▸ Plugins…**. Each plugin in PiLight's registry is checked before it's listed, says what it can
  see and change, and can't start your laser. To write your own, get the
  [PiLight plugin kit](https://github.com/stevemakeseverything/PiLight-plugin-kit).
- **Free and open source.**

## How can I help?

- **Try it.** Download PiLight from [pilight.app](https://pilight.app) and use it on your own projects (quit
  LightBurn first, so the two don't fight over the laser). If something goes wrong, use **Help ▸ Report a Problem…**; for anything else, **Help ▸ Send Feedback…**.
- **Try it on Linux.** We're looking for volunteers to run the Linux version and tell us how it goes: installing,
  connecting a laser, and anything that feels rough. [Releases](https://github.com/stevemakeseverything/PiLight-site/releases)
  has a `.deb` (Ubuntu 22.04, Debian 12, Mint 21 and newer) and an AppImage (other distributions), and the same two
  for a Raspberry Pi 4 or 5 and other 64-bit ARM computers; use **Help ▸ Send Feedback…** to tell us.
- **Confirm your laser.** If your laser is marked **unverified**, try a few jobs with it. If it works, open
  **Device Settings** and click **Test OK…** in the *Unverified laser* note at the top. You can add comments too.
- **Make lasers?** [Add yours to PiLight](docs/DRIVER-TUTORIAL.md), step by step.
- **We're a Community** This is a community project, so if you're a developer, or tester and want to help, reach out.  This can't be successful as a one-person show.

## What's new

### 1.6.0

- **Five new plugins,** free in **Tools ▸ Plugins… ▸ Browse**, which now has categories:
  - **Gear Generator** makes gears that run together: pairs, trains, planetary sets, and a gear and rack.
  - **Stacked Layers** slices a 3D model into sheets to cut and stack, with dowels or slotted ribs to hold them together.
  - **Living Hinges** cuts patterns that let a sheet bend, and shows the bend in 3D.
  - **Scales and Dials** draws rulers, dials and gauges.
  - **Photo Lines** turns a photo into one long line: a spiral, wavy lines or string art.
- **Help us add your galvo laser (Windows):** if PiLight can't run your USB galvo laser yet, **Help ▸ Test My Laser…** can record what the maker's
  own app sends it, after a one-click setup and a restart. Send us the recording, and we can often add the laser.
- **More galvo lasers:** the Monport GA MOPA engraves. The Atomstack M4 and the XLaserlab E3 (UV) are new and need testers.
- **Higher frequencies for MOPA and fiber:** MOPA lasers, and many fiber ones, were held at 30 kHz by mistake. They now get their own range.
  Lasers you've already added get it too, unless you set your own limit.
- **Art Library imports whole folders** of LightBurn art libraries (.lbart), or one at a time. Each stays in its own list on the left.
- **A tidier Material Library:** delete several settings, a material or a library at once, with Undo. Change the pulse width there too. LightBurn
  libraries keep their air assist, and importing one again keeps the settings you changed. In the layer list, one menu sets the material for all
  layers.
- **Pick a layer's type in the layer list.** The settings below it, and the Job and Move panes, take less room.
- **Move the laser with a click:** choose **Move Laser**, then click on the design to send the head there.
- **Cut shared lines once:** under **Cut Optimization** in the Job pane, for parts that share an edge.
- **Frame warns you** when a job goes past the work area.
- **Shrink text to fit** a width you set.
- **Images in PDF and AI files** are imported too.
- **Better with fish-eye cameras:** the lens is straightened better. Align your camera again to use it. The squares for aligning can go into your
  project, and **Find Squares** has its own button.
- **Lens calibration for small galvo lasers:** a small sheet for a small work area.
- **Focus on the Mecpow X1** sets the head for the material's height.
- **AI assistants see every page** of a project, and can open them.
- **Five more lasers and lenses:** LOKLiK iEngrave, OneLaser XRF, Acmer S2 20 W, Lasersaur with GRBL, and the Monport GQ 30 W's 300 mm lens. An
  owner has run the Snapmaker Artisan.
- **Please check before your next job:** a **Tool** layer with its output on now counts when PiLight places a job with **User origin** or
  **Current position**, as it already did for **Frame**. If your laser has a red dot or crosshair offset, set its origin again. Galvo lasers no
  longer offer **Current position**, because they can't report one.
- **Fixed, design:** **Intersect** and the other shape tools keep open lines and treat a group as one shape. **Offset** goes round open lines and
  leaves no spikes. Map Maker finds places again when Wikidata is busy.
- **Fixed, lasers:** the xTool F1 no longer says a job is ready after refusing it, but jobs still don't run on the original F1. Ruida lasers get
  fewer layers for the scanning offset test. Changes you make with **Edit Device…** stay with your laser. Marlin lasers use changed settings
  without reconnecting.

The Windows version isn't signed yet, so Windows may still warn about it. Signing is planned for the next release. The
Windows download is a ZIP file again, because some computers block the plain installer: extract it, then run the setup program inside.

[MrPeardog](https://github.com/MrPeardog) made the Art Library's folder import, [pragamichele](https://github.com/pragamichele) the Mecpow X1's
Focus, and [GeoSaffer](https://github.com/GeoSaffer) the LightBurn library improvements. Thank you, and thanks to everyone who sent a laser test
or a recording!

Not tried on a real laser yet: what the five plugins draw, the Atomstack M4, the XLaserlab E3, Pause on the Monport, frequencies above 30 kHz,
Move Laser, cutting shared lines once, the small calibration sheet, the red dot offset and the changes for Ruida. The camera changes haven't been
tried with a real camera. Stay at the machine, and start with a small job at low power.

### 1.5.0

- **Masks for pictures:** choose **Make Mask** on a shape or text, set how much of the picture it hides with a slider from white to black, then
  **Apply Mask**. Change it later with **Edit Mask**, or take it off with **Remove Mask**.
- **Background Remover on Windows and Linux:** the free plugin finds the subject of a photo there too, on your own computer. It downloads what
  it needs once (51 MB), after asking. It's also better with line art, and can keep only the dark or the light parts.
- **All your settings in one file:** export your lasers, materials, shortcuts and preferences, and import them on another computer.
- **xTool F1 and F1 Ultra:** each layer picks its laser, fiber or infrared, or the diode.
- **More for your design:** invert a selection, select by size, more **Grid Array** options with numbering, and holding tabs on open lines.
  Line ends that meet when you edit nodes become one, and every node of the **Curves** tool is symmetric.
- **Dimensions** lock only their own side, so you can still edit and weld the rest of the shape.
- **More for your layers:** choose your own order for cutting, give each layer color its own default settings, and turn many layers on or off at
  once. New pictures start in grayscale where the laser supports it.
- **Plugins:** zoom and pan in their pictures, much more time for long calculations, and messages that stay until you've read them. The
  **Node Optimizer** shows before and after.
- **New lasers count X and Y from their own zero,** also when that's in a rear corner. Lasers you've already added stay as they are.
- **Google Gemini** can be the AI service for **Ask PiLight**.
- **Dansk** has been reviewed by cmiland.
- **Fixed, lasers:** connecting through a computer's own serial port, arrow keys that moved the head while it was homing, and a search for
  the camera's squares that missed faint ones. A failed homing now says why. BSL lasers (ComMarker COX, Omni X and Omni XE) could lose their
  light after connecting, so PiLight now only reads their status until you press something.
- **Fixed, design:** undoing a new layer brings back the layer you were on, and traced pictures have no more spikes.
- **Fixed, Linux:** right-click menus open at the mouse pointer, and the AppImage brings what USB cameras need.
- **Confirmed by their owners:** Atomstack Swift, NEJE Max 4 V2, the Sculpfun V5's 70 mm lens and the ComMarker Omni XE's 150 mm lens.

[Improntus25](https://github.com/Improntus25) made many of these: selection, Grid Array, tabs on open lines, cut order, layer defaults,
Gemini and the Linux camera fix. [cmiland](https://github.com/cmiland) reviewed the Danish. Thank you!

Not tried on a real laser yet: the diode of an F1 or F1 Ultra, masks, the cut order, tabs on open lines, grayscale as the start for new
pictures, the homing fixes and the BSL connection. Gemini hasn't been tried with a real account, nor have settings been moved between two
computers. Stay at the machine, and start with a small job at low power.

### 1.4.1

- **Focus on BSL galvo lasers** (ComMarker COX, Omni X and Omni XE): when the head is too low, PiLight now sends a different command to
  raise it, because the old one moved it down. This hasn't been tried on a real laser yet, so the first move is 1 mm and is checked with
  the height sensor. Starting with the head a little too high is the sure way, and the **Focus** button and its messages now say so.
- **UV lasers can frame with the beam itself:** the ComMarker Omni 1 and Omni X trace the frame with the laser at low power, not a red
  light. **Frame** now reminds you to wear safety glasses, UV galvo lasers no longer have the **Red Dot** button, and AI assistants
  can't start a frame on them.
- **Right-click a picture** to use **Mask Image to Shape** and **Remove Mask**. **Apply Mask** is the new name for **Keep Crop**, and the
  trace commands are together under **Trace**.
- **Five new plugins**, all free, under **Tools ▸ Plugins…**: **Map Maker** turns a place on the map into a layered design, **More
  Boxes** adds seven kinds of box, **Color Split** puts each color of a picture on its own layer, **Photo on White Tile** prepares
  photos for painted tiles, and **Open Shape Finder** finds and closes gaps. The boxes haven't been cut yet, so try one on scrap first.
- **The plugin list** always shows its scroll bar, and the search box stays in place.

### 1.4.0

- **Parameters:** give a size a name, such as **Length = 80**, and drag it onto the sides and circles that should have it. Change the
  value and they all follow. Rules such as **Equal**, **Right angle** and **Center** keep a shape together. Press **D** to start.
- **Holding tabs where you want them:** click a cut line to place a tab, drag it along, or point at it and press **Delete**.
- **Better scissors:** a click cuts a line out from one crossing to the next, and turns it red first so you see what goes.
- **Paste from other drawing apps:** copy shapes in Illustrator or Inkscape and paste them into your design.
- **Crop a picture with a shape:** move or change the shape and the crop follows. **Keep Crop** makes it permanent.
- **Scanning offset:** straightens the ragged edges of fast back-and-forth engraving. A test you engrave finds the values for you.
- **Closer camera alignment:** the mouse pointer is now a magnifier, and full 16-megapixel pictures work.
- **A Macros toolbar:** a button with its own icon for each of your macros. Right-click the toolbar area to show it.
- **Ruida files:** a **Files** panel shows the jobs in the laser's memory, to start or delete them, and **Send** stores a job
  without starting it.
- **Easier number boxes:** type sums such as `30+12.5`, use the mouse wheel, or resize by percentage.
- **Smoother with big designs:** dragging heavy artwork no longer stutters, windows can be moved and resized, and Undo brings back a
  lost selection.
- **Safer tabs:** closing a tab asks before it stops a running job, then frees the laser for another tab.
- **Faster pictures on some lasers:** PiLight sends up to 16 pixels at once to G-code lasers that say they can take it.
- **More for galvo and DSP lasers:** **Focus** moves BSL lasers both up and down, they work again after **Stop**, and TopWisdom lasers
  have **Stop** and **Home** over USB.
- **More lasers:** the WeCreat Lumos 10 W diode head is new. The Lumos Fiber, OMTech Pronto 35, 40, 45, 60 and U1, Monport Reno45 Pro,
  Comgrow Z1 and a K40 with Smoothieware are marked as working.
- **More for plugins:** plugins can now make maps, add pictures and split a design over pages. If you'd like to write one, there's a
  [plugin kit](https://github.com/stevemakeseverything/PiLight-plugin-kit).
- **Dansk:** Danish makes thirteen languages.
- **Also:** pairing an xTool laser leaves you time to walk over to it, plugins install on older systems, and Device Settings asks before
  it drops your changes. A laser at home in a rear corner can count X and Y from its own zero. Cuts too short to move are left out,
  and G-code cuts are rounded to 0.01 mm. Dragging a corner dot with **Shift** now rounds all corners together; for a cove, hold
  **Ctrl** or **⌘**.

Many of these improvements to the canvas, windows, number boxes, nesting, Ruida files and Linux cameras were made by
[Improntus25](https://github.com/Improntus25). Thank you!

Not tried on a real machine yet: scanning offset, holding tabs placed by hand, faster pictures, the rounded cuts, counting from the
laser's own zero, Focus moving up on BSL lasers, and Stop and Home on TopWisdom lasers. First-time pairing was only checked on
one xTool laser that was already paired. Pasting from Illustrator hasn't been tried on Windows or Linux. Stay at the machine, and start with
a small job at low power.

### 1.3.0

- **Plugins are here:** add new tools from **Tools ▸ Plugins…**. The first three are free: **Jigsaw Maker**, **Voronoi Panel** and, on a Mac,
  **Background Remover**. Each plugin is checked before it's listed, shows what it can do before you install it, and can't start your laser.
- **Ask PiLight:** type what you want into the toolbar and an AI service of your own, such as Claude, OpenAI or Ollama, does it on
  your design. It's off until you connect a service in Preferences, and it can't start the laser.
- **Curved boxes and a 3D view:** Box Maker can make boxes with rounded corners, shows the box in 3D, and marks each part with the
  names of its neighbors so you know what goes where. The curved boxes come from [LaserDog](https://github.com/VileDog/LaserDog) by VileDog.
  Thank you!
- **Five more languages:** Hebrew, laid out from right to left, Čeština, Українська, Svenska and Suomi, which makes twelve with English. The Hebrew is by ELI7F, and much
  of the Czech and Ukrainian by VileDog.
- **Stretch and skew:** drag a side handle to change only the width or height, or skew text, shapes and pictures.
- **LightBurn text stays text:** you can still edit it after opening the project.
- **Focus and Z buttons:** a **Focus** button for lasers with a known auto focus, and Z up and down for Ruida and some galvo lasers.
  Each galvo lens can have its own focus distance.
- **Ruida lasers:** minimum power for corners, two laser tubes, and framing that goes straight to the first corner and back.
- **A safer reconnect:** if the connection to a G-code laser drops during a job, PiLight turns the beam off as soon as it connects
  again, and always before homing. The computer also stays awake during a job.
- **Frame speed and smoke extraction:** in Device Settings, choose how fast the laser frames, and which side the smoke goes to. Fills
  and pictures are then engraved toward that side.
- **Better time estimates:** they now count the slowing down at corners.
- **Camera over a large bed:** the squares for aligning it can cover the whole work area, which corrects more of the lens's bend.
- **Paste where you point:** copies land at the mouse pointer, also on another page or tab.
- **More lasers:** the Carverall A1 Pro is new. The Sculpfun V12 with the 200 mm bed, Creality CR-Laser Falcon and Wainlux X2 are
  marked as working.
- **Also:** a Connect button in the toolbar, calibration tests on the Virtual Laser, easier editing of a text's path, and **Credits** in
  the About window. A work area you type yourself is no longer replaced by the laser's. **Optimize Nodes** is now with the node tools.

If you install a plugin, PiLight looks for plugin updates when it starts. The [privacy page](https://pilight.app/privacy.html) says what
that sends and how to turn it off.

Not tried on a real machine yet: the three plugins, Ask PiLight with every service, curved boxes, the Focus and Z buttons, the Ruida changes, the
safer reconnect, frame speed, smoke extraction, Split overlap for rotaries, the new time estimates, skewed designs, the work area change and
the camera change. If you have a Ruida laser with two tubes, please tell us how it goes. Stay at the machine, and start with a small job at low power.

### 1.2.0

- **Optimize Nodes:** draws the selected shapes with far fewer nodes and shows how many it saves before you press Optimize. It also finds
  circles, rectangles and stars and gives them their settings back. It's in the **Tools** menu.
- **Smoother tracing:** **Trace Image** now follows the real edge of the picture, with smooth curves, sharp corners and single
  straight lines.
- **See where a point will snap:** a small square and a label show it before you click. Points now snap to end points and midpoints too.
- **Guidelines:** drag one out of a ruler and line things up with it. They're never engraved or cut.
- **Lines join up:** a line or curve drawn onto the end of an open line becomes part of it.
- **Copy a layer's settings:** right-click a layer, choose **Copy Settings**, then paste them on another layer, page or tab.
- **SVG export keeps curves:** curves stay curves, and circles and ellipses stay what they are.
- **21 materials in the Virtual Laser,** from leather to brass, and **New Material…** makes your own. Long jobs now show every layer.
- **TopWisdom lasers over USB:** move the head, frame and send jobs to lasers such as the Monport Reno45 Pro. PiLight can't pause, stop
  or home them, so use the laser's own buttons.
- **Plasma cutting:** arcs in the file, a cutting direction, a second lead-in shape, a torch off delay, and plasma settings in the Material Library.
- **Blade cutters:** PiLight points the blade the right way before each cut, can lift it at corners, and saves a test F that shows
  whether anything comes out mirrored. **Line up the blade first** adds a short cut beside the design and is on from the start.
- **Smoother curves on galvo lasers with a BSL card:** the laser now waits at corners only. Curves come out lighter than before, so
  settings tuned for small text may need a little more power.
- **xTool F2 Ultra:** fixes the likely cause of stripes on the laser's screen after a job. ELI7F tracked it down. Thank you!
- **User origin:** until you set one, it's now the laser's own zero, no longer always the design's back left corner. If you use it without
  setting it, press **Frame** first to see where the job lands.
- **A clearer preview:** a job that starts from the head or your origin is no longer shown hanging off the work area, and
  **Zoom to Design** fills the window with it.
- **When a laser doesn't answer,** PiLight says so and what to check. On a Ruida that's slow to answer Stop, the warning goes away once it has stopped.
- **More lasers:** the FLUX Beambox is new. The Monport Mega S, NEJE Master 3 Max and OMTech Pronto 75 are marked as working. The
  Pronto 75's zero is now at the rear left. The TwoTrees TS2 has an Autofocus macro.
- **Also:** zoom out further, and with plain **+** and **-**. Offset Fill layers from LightBurn come in as fills. You can box-select nodes inside a
  filled shape. On Linux, the `.deb` lets PiLight use a USB camera, and PiLight avoids a freeze with NVIDIA's driver.

Not tried on a real machine yet: TopWisdom over USB, the plasma and blade cutter changes, the FLUX Beambox, the TS2 Autofocus macro, the new
F2 Ultra screen picture, the Ruida Stop change, the User origin change, and the Linux camera and NVIDIA fixes. The BSL change has engraved a
square on one laser. Stay at the machine, and start with a small job at low power.

### 1.1.0

- **Marlin and Smoothieware lasers:** PiLight now drives lasers on 3D printer boards (Marlin) and K40 upgrade boards (Smoothieware), over USB
  or the network: jobs, framing, moving, homing, pause and stop. Both are first versions.
- **WeCreat Lumos Fiber over Wi-Fi:** jobs, frames, pause and stop. You start each job with the button on the laser.
- **Langmuir plasma tables:** add a CrossFire PRO, and PiLight saves a file for FireControl, with torch height control.
- **Add Laser is now Add Device:** say first whether it's a laser, a plasma cutter or a blade cutter.
- **Speed and power while a job runs:** on GRBL lasers, turn either up or down from the Laser panel.
- **Hold an arrow to keep moving:** on GRBL lasers the head moves until you let go. **Go to Origin** is a new button in the Move panel.
- **A clearer Material Test:** the settings are in popups, the rows count up from the bottom left, and the test engraves the
  settings it was made with.
- **Text and interface size:** set both in the theme editor. This started as moyashi's work. Thank you!
- **100 layer colors** that are easy to tell apart, in a picker that sorts them by hue. **Shift-click** a layer to select everything on it.
- **One laser, several tabs:** pressing Connect in another tab moves the connection there.
- **Start from, explained:** PiLight says so when the job will land somewhere else than you drew it.
- **Try fonts on your text:** the selected text changes as you move through the font list.
- **Holes in letters stay empty** on the canvas, also when the hole is an object of its own.
- **More camera sizes:** 4:3 and larger pictures for USB cameras.
- **More lasers:** the AlgoLaser Pixi IR and Monport GQ 30 W are new. The NEJE Master 2S Plus and Atomstack A10 Pro are marked as
  working. The Sculpfun S9's power is corrected, and 31 lasers that had no power now show it.
- **Also:** closing a panel asks first. Centering uses the first object you selected. Combine and Offset have different icons. On
  Linux, PiLight says what to do when it isn't allowed to use a USB port. A damaged SVG no longer freezes PiLight.

Not tried on a real machine yet: Marlin, Smoothieware, the Lumos over Wi-Fi, FireControl files, speed and power while a job runs, held arrows,
Go to Origin, moving a connection between tabs, the new camera sizes, the Start from messages on a Ruida, and the new Material Test. Stay at
the machine, and start with a small job at low power. Run a new plasma file with the torch off first.

### 1.0.0

- **Print & Cut, step by step:** seven steps take you from printing two marks with your artwork to cutting round it. PiLight adds
  the cut line at the offset you choose, runs only that line, and puts your layers back when you're finished. With a jig you line up once and cut print after print.
- **The laser's camera finds the marks:** PiLight looks for the printed marks in a photo of the bed, or you click them. This is how
  Print & Cut works on lasers whose head PiLight can't move, such as the xTool P3, where it has cut a printed sheet.
- **Material Test does more:** any setting can go on the rows or the columns, including Q-Pulse on lasers that have it. Choose Cut or
  Engrave, pick your units, and have the whole test cut out as a card.
- **Box Maker makes hexagonal boxes,** lets you set the number of fingers, and can put a hole in the lid. This is pro-d-e-v's work. Thank you!
- **PiLight in Russian:** the whole app is translated, also by pro-d-e-v. Thank you!
- **Red Dot button for galvo lasers:** it switches the red dot on and off from the Laser panel.
- **Smooth dragging:** objects with thousands of outlines now follow the mouse instead of stuttering.
- **Imports fit the work area:** a picture or drawing that is larger than the work area is scaled down to it, and PiLight says by how much.
- **Better aligned on the xTool P3:** PiLight lowers the bed before a photo and waits until it stands still, so the photo matches where the laser cuts.
- **Start again after Stop:** a GRBL laser that stays locked after Stop is unlocked again.
- **18 more working lasers:** models from Acmer, Atomstack, Creality, Longer, Mecpow, Ortur and TwoTrees are marked as working, and so
  is the ComMarker Omni XE with its 250 mm lens.
- **Also:** PiLight asks about a leftover offset or scale on lasers that need no calibration. The laser test counts a step only after you've run
  it. A WeCreat Lumos set up from a LightBurn file is a galvo laser instead of a gantry. Aliencell lasers get clearer messages when a job doesn't start.

Not tried on a real machine yet: the Red Dot button, Q-Pulse in Material Test, hexagonal boxes, and Print & Cut with a camera on lasers other
than the xTool P3. Stay at the machine, and start with a small job at low power.

### 0.34.0

- **Pick a unit right at the field:** click the unit beside a speed or a length, such as mm/s, and choose another. It works in
  the layer settings, the top toolbar and the shape settings, and each field remembers its own.
- **Outline framing for galvo lasers:** the frame follows the outside of your shapes and letters instead of a box around them.
  The earlier outline is now called the rubber band (⬠). The Virtual Laser window shows frames too.
- **Colors become layers:** importing an SVG, PDF, AI or DXF file puts each color on its own layer, up to 100 layers. Pictures
  inside an SVG come in too.
- **Projects open in their own tab,** with the same laser selected but not connected, so the design you had open stays as it was.
  **File ▸ Import LightBurn Project…** now does the same, and the tab gets the LightBurn file's name.
- **Up and down buttons for a motorized Z:** they're in the **Move** pane on GRBL gantry lasers, once **Motorized Z** is on in
  **Device Settings**. It's already on for 21 models.
- **Smoother text:** small letters no longer get jagged outlines. This is lukasz-minta's work. Thank you!
- **A faster font list:** it opens at once, even with hundreds of fonts.
- **Two lasers in one machine:** **Laser source** is now at the top of the layer settings. The xTool F2 Ultra has run
  its MOPA and diode lasers in one job, and is marked as working.
- **Lasers that start locked:** when PiLight homes a GRBL laser on connecting, it unlocks it first. If homing fails, it unlocks the
  laser again and tells you.
- **Macros can be dragged** up and down to change their order.
- **Air assist in Material Test:** a switch turns it on or off for the whole test.
- **More lasers:** the Hansmaker F1 Pro, ComMarker Omni XE, NEJE Master 2S and Wizmaker Wand 12 W are new in the list. The
  Wand, OMTech K40+ and Longer Ray5 are marked as working.
- **Also:** new objects always start with their anchor at the bottom left. **Import Artwork…** is now called **Import Image…**. An
  image's box shows only while it's selected. Calibration is off for xTool lasers, which don't need it. The NEJE Master 2S Max
  should no longer stop with error 25 in the middle of a job. A laser that runs Marlin, which PiLight can't drive yet, is now named as such.

**ComMarker Omni X owners:** its settings now follow ComMarker's manual, which can mirror the job compared with before. Frame first and
check the direction before you start a job.

Not tried on a real machine yet: outline framing, the Z buttons (try a small step first, in case up and down are swapped), unlocking
on connecting, the NEJE Master 2S Max fix, the Marlin message, the new Omni X settings, and the Hansmaker F1 Pro, Omni XE and NEJE Master 2S.
Stay at the machine, and start with a small job at low power.

### 0.33.0

- **LightBurn pages:** a LightBurn 2.2 project with several pages now opens with the same pages in PiLight.
  **File ▸ Import LightBurn Project…** adds one to the design you have open, and arrows beside the page's name go
  from page to page.
- **Red dot on gantry lasers:** enter where the red dot or crosshair sits in **Laser Settings**, or let the new
  **Calibrate** tab measure it, then frame with the dot.
- **Plasma and blade cutters (first version):** plasma cutters on GRBL boards, and vinyl cutters and drag knives. PiLight
  saves a file for the cutter: G-code for plasma, HPGL or G-code for blades. Plasma cutters are pragamichele's work. Thank you!
- **Cove corners:** a shape's corners can be round or cove. Drag a corner's dot to round that corner, or Shift-drag it for a cove.
- **Save and close:** closing a tab or quitting with unsaved work now offers to save first.
- **A fine 1 mm grid** appears when you zoom in (1/16 in with inches).
- **The mouse wheel zooms by itself,** and a trackpad still pans. **Preferences ▸ Mouse wheel** changes it.
- **Sounds** when a laser connects, or a job starts, ends or stops. They're off until you turn them on in **Preferences ▸ Sounds**.
- **Text:** a new text starts with the font and settings of the last one, and clicking a text with the Text tool types into it.
  Script fonts such as Zapfino are no longer cut off at the edges.
- **Find my Laser finds Ruida lasers on USB,** and a laser it can't find can be set up from your LightBurn file.
- **Pictures stay on their layer** when you click another layer. To move one, right-click it and choose **Move to Layer**.
- **Shortcuts follow your keyboard's layout,** such as AZERTY.
- **Working lasers:** the AlgoLaser DIY Kit, Creality Falcon2 Pro 60 W, FoxAlien LE-4040, Longer B1, and xTool F1 and F1 Ultra are
  marked as working, and the BWM 60F is new in the list.
- **Also:** the simulator shows a galvo laser's rotary, and the laser head is drawn over the design when a job starts from the
  current position. The ComMarker B4 no longer has X and Y swapped when you calibrate its scale. An xTool D1 job on USB ends when the laser is really done.
  On Linux, the .deb lets you use USB galvo lasers without extra setup. PiLight says what to do when a Ruida on Windows shows no
  port, or a galvo card isn't supported yet. The work area's color now comes from the theme.

Thanks to VileDog, whose suggestions led to the fine grid and Save and close.

Not tried on a real machine yet: plasma and blade cutters, measuring the red dot, finding a Ruida on USB, the ComMarker B4 and
xTool D1 fixes, and the Linux galvo setup. Stay at the machine, and start with a small job at low power.

### 0.32.1

- **Tearing off the panels no longer freezes PiLight on Windows.** On Windows the panels' window now has the usual window
  buttons; its close button puts the panels back. On the Mac and Linux it has none: use the button beside **+** in the panels.
- **Each new image gets its own layer,** so each can have its own settings. To put them all on one layer, turn off
  **Preferences ▸ Workspace ▸ Imported images ▸ Put each new image on its own layer**.
- **The xTool F1's camera photo** is now the right way up.
- **Panels:** a tab dropped outside the window stays where it was, a panel reopened from the View menu goes back to its own
  group, and the Layers panel can no longer be closed.
- **Text uses a Helvetica look-alike** where Helvetica isn't installed (Arial on Windows, Liberation Sans on a Raspberry Pi).
- The **Ortur Laser Master 2** is marked as working.

The F1 photo fix hasn't been tried on a real F1.

### 0.32.0

- **A fix for USB dropouts on Windows:** if the USB port was busy for a moment, PiLight could lose the laser in the
  middle of a job. It now waits for the port, and says why if the connection is really lost.
- **More than 70 new lasers** in **Add a Laser**: whole ranges from Aeon Laser, iKier, OMTech, Thunder Laser, Monport, Cloudray and
  Sculpfun, plus the Mecpow X1. The ComMarker B6 and Omni 1 (70 mm lens), Cloudray MP-60 MOPA, Creality Falcon2, Mecpow X1,
  NEJE 3 Pro and Sculpfun V5 (150 mm lens) are marked as working.
- **Run only what's selected:** turn on **Selected only** in the Job panel to frame, run or save just the shapes you've selected.
- **Text on a path keeps its path:** the path hides by itself and is never engraved. The button beside the text shows it
  again, so you can change its shape, the offset or the side while the text follows.
- **Tidier Device Settings:** a new **Machine** tab holds the connection and the controller, and the tabs are shorter.
- **Lens calibration in one place:** on galvo lasers, load, save or remove the correction file and PiLight's own calibration
  together, in **Device Settings ▸ Advanced**. A calibration is now always used when there is one. If you had switched
  yours off, remove it there, or it's used again.
- **Double-click a .pilight file** to open it in PiLight, on the Mac and Windows.
- **Camera alignment has its own Run button:** engrave the nine squares straight from the **Align camera** window.
- **AI assistants can add pictures** to your design.
- **Also:** a drawing cursor that shows on any work area color, side panels that never cut off their tabs, **Setup Checklist…** in the
  Help menu, and a laser search that also finds lasers at 460800 baud.

The Windows USB fix, loading and saving a lens calibration, and the Run button for camera alignment haven't been tried on a real
laser yet. Nor have the new lasers marked **unverified**. Stay at the laser, and start with a small job at low power.

### 0.31.0

- **Photos in the Material Library:** keep pictures of your results with each setting, with notes, so you can see what a
  setting gives before you use it.
- **The Mac app is signed and checked by Apple:** it opens after one question, with no trip to System Settings. It now
  needs macOS 11 (Big Sur) or later.
- **More languages:** Italian is new, and the dialogs and messages are now translated too, in German, Spanish, French,
  Italian and Chinese.
- **Art Library categories:** sort your saved art into categories and show one at a time.
- **Open Recent:** the File menu lists the last ten projects you opened or saved.
- **Better LightBurn imports:** circles no longer come in with flat sides, and LightBurn's T1 and T2 come in as Tool layers,
  which are never engraved.
- **Ungroup and Break Apart** now take apart artwork that came in as one piece, such as an SVG from an earlier version.
- **Move the view freely:** drag the design as far as you like, and zoom the Preview out to half size and move it around.
- **The job stays on the work area:** anything outside it is left out of the job and the time estimate.
- **Your work area's color:** white, gray or the theme's own, in **Preferences ▸ Workspace**.
- **Pictures come in as they are:** on a new installation, color pictures stay in color on the design. Your own
  Preferences don't change.
- **USB cameras** keep their picture live and stay open between photos, and you can choose the picture size.
- **Blue or infrared for each layer** on fiber lasers with two sources and a BSL card, such as the Mecpow X1, with an output
  for the fan. Material Test can pick the source too.
- **CO2 lasers with a TopWisdom or Trocen controller:** PiLight saves each job as a file (.out or .ud5) that you
  carry to the laser on a USB stick. It doesn't connect to them.
- **xTool uploads:** PiLight now waits until the laser has the whole job, which should fix uploads that failed on the F1 Ultra.
- **The galvo calibration sheet** can be saved as a picture, and the dialog says how far apart its corner dots should be, so
  you can check the print with a ruler.
- **More lasers:** Artilume T1 and AlgoLaser Pixi. The Artilume T1, Mecpow X5 and X3 Pro, Longer Ray5 mini and AlgoLaser Pixi
  are marked as working.
- **PiLight says so when a GRBL laser didn't answer part of a job**, and when macOS may be blocking your local network.
- **The Windows installer comes as a ZIP file,** which browsers are less likely to hold back.

The TopWisdom and Trocen files, the xTool upload change, the USB camera changes and Material Test's infrared choice haven't
been tried on real hardware by us yet. Stay at the laser, and start with a small job at low power.

### 0.30.1

- **Keyboard shortcuts work again on Windows.** Menu shortcuts such as Ctrl+Z, Ctrl+Y and Ctrl+D did nothing while you
  were working on the design.

### 0.30.0

- **Edit inside a group:** double-click a group, or right-click it and choose **Enter Group**, to select and change its
  parts one by one. Click something outside the group, press **Esc** or choose **Exit Group** to leave.
- **Your panels in their own window:** move the layers and laser panels out of the main window, for example to a second
  screen, and the work area fills the room they leave. Click the window button beside the panels' **＋**, or choose
  **View ▸ Panels in Their Own Window**. The same button puts them back.
- **Nest over several pages:** with **Multipage** on, parts that don't fit go onto new pages and are nested there, with
  each page as full as possible. The page margin and the part margin are now set apart.
- **SVG files come in as separate shapes** in one group, so you can put each shape on its own layer. Before, the whole
  file was a single object.
- **Scale calibration for galvo lasers:** if a 25 mm square doesn't measure 25 mm, engrave three squares, type in what
  they measure, and PiLight sets the size (**Calibrate Laser… ▸ Scale**, JCZ and BSL cards).
- **Network cameras:** **Align camera** can take its photo from a camera's web address, for lasers that share their
  built-in camera over Wi-Fi.
- **New lasers:** Monport Mega S, Mega and Mega Lite. The ComMarker Omni X is marked as working.
- **Creality Falcon A1 series and Falcon2 Pro models** have their camera switched on from the start. Line it up once with
  **Tools ▸ Calibrate Laser…** before you take a photo.
- **The ruler, scissors and eraser** share one button on the left toolbar.
- **All four speed units** (mm/s, mm/min, in/s and in/min) can be used with millimeters or inches.

The galvo scale calibration, network cameras, the Monport Mega lasers and the Falcon cameras haven't been tried on a real
laser yet. Stay at the laser, and start with a small job at low power.

### 0.29.1

- **Preferences shows a theme's true colors while you try it.** The window behind it was dimmed, so a light theme such as
  Amethyst looked tinted and then seemed to turn white after OK.
- **Arrange ▸ Nest Parts…** now opens the nest panel with the first layout showing, so **Keep Improving** is one click away.

### 0.29.0

- **Fiber and MOPA lasers on BSL cards fire again** (Gweike G2 / G2 Pro, AtomStack M4, Monport GA and GM Pro MOPA). 0.28.1
  sent two of their settings wrong, so they didn't engrave at all. A Gweike G2 owner has confirmed the power control.
  **If you raised the power to make up for a weak engraving in 0.28.0 or earlier, start again at 10 to 20 % on scrap: the
  same settings can now be much stronger.**
- **Nesting that keeps improving:** **Keep Improving** in the nest panel goes on looking for a tighter layout and shows each
  better one, until you stop it or a minute passes with nothing better. It saved 7 to 15 % of the sheet in our tests.
- **Inches with mm speeds:** with inches for lengths, speeds can be in/s, in/min, mm/s or mm/min (Preferences ▸ General ▸
  Units).
- **Cleaning passes between 3D slices:** add a **Fill** sub-layer to a 3D slices layer and set **Clean every** to clear the
  debris after every so many slices, with its own speed, power and frequency. LightBurn projects bring theirs along.
- **The offset pattern can start from the middle** and work out to the edge.
- **Longer Ray5 mini:** its Wi-Fi port is filled in for you, and you can pick its power.
- **OMTech SH-G350 and Polar 350** are now two lasers in the list. If you added the SH-G350 before, add it again: it's 40 W
  and 500 × 300 mm.
- The Gweike G2 / G2 Pro is marked as working.

MOPA lasers on BSL cards, the cleaning passes, the offset pattern from the middle and the Ray5 mini's Wi-Fi haven't been
tried on a real laser yet. Stay at the laser, and start with a small job at low power.

### 0.28.1

- **Fiber and MOPA lasers on BSL cards get their own power control** (Gweike G2 / G2 Pro, AtomStack M4, Monport GA and GM
  Pro MOPA). They engraved weaker than set before. **If you raised the power to make up for it, start again at 10 to 20 %
  on scrap: the same settings can now be much stronger.** MOPA lasers also get the layer's pulse width, and the laser-on
  delay is now used.
- **Linux:** the packages now run on Ubuntu 22.04, Linux Mint 21, Debian 12 and anything newer. Before, they didn't start
  on Ubuntu 24.04 or Mint 22.
- **Galvo job times** are worked out from the laser's speeds and delays, so they're much closer, and galvos no longer get
  overscan.
- **The lock between Width and Height** now also keeps proportions when you drag a handle, and PiLight remembers it.
- **Pan further when zoomed in:** past the edge of the work area, so you can bring a corner to the middle.
- **Units** (mm or inches) is now at the top of Preferences, which fits without scrolling.
- The selection outline is drawn right on the shape's edge.
- Looking for a Ruida laser says when another app, such as LightBurn, is holding its port.
- Acmer P1 (20 W) is marked as working.

The new power control, the pulse width and the galvo times haven't been tried on a real laser yet. Stay at the laser,
and start with a small job at low power.

### 0.28.0

- **The head goes back to where it started:** after a job or a frame with **Start from** set to Current position or User
  origin. With Absolute it goes to a finish position you choose: Device Settings ▸ Machine & Work Area ▸ **Return to
  finish position** (GRBL and Ruida lasers). Frames with Absolute now go there too: 0, 0 unless you change it.
- **See where the job starts:** a green square on the design marks the point that lands on the head or the user origin,
  and a red circle and cross shows where the head is, on lasers that report it.
- **Much bigger 3D reliefs:** galvo lasers and the xTool F-series now get a large job a part at a time, so a detailed coin
  with hundreds of slices no longer has to fit in memory. They also engrave rows without run-ups past the edges.
- **Step the focus down during a job:** on galvos with a BSL card and a powered Z, and on the xTool F2 Ultra and F2 Ultra
  UV. Set it in the layer (**Step Z down by**, **Every N passes**). Try it on scrap first. On the F2 Ultras, press
  **Measure** before the job.
- **Zoom in the preview:** pinch, or **Command / Ctrl + scroll**, and drag to move around. Double-click to see it all again.
- **Frame matches the job with Tool layers:** with Current position or User origin, a guide or jig could make the frame
  show a different place from where the job burned.
- **More ways to connect:** PiLight recognizes more USB serial chips, and finds a laser again when a Mac renames its port.
  On Windows, BSL galvo cards work with the driver other laser apps install, and PiLight says when a driver is in the way
  of an EZCAD card. On Linux it says why a USB laser won't open.
- **Fiber, MOPA and UV lasers on BSL cards can burn.** Their power is worked out from a CO2 laser and may come out weak or
  uneven, so start low on scrap.
- **Ruida fixes:** Current position put the job in mirrored places, and framing now works on controllers that move only
  one axis at a time.
- **More lasers:** Monport Effi9S, OMTech Polar 350 and OMTech K40 with a GRBL board, and five more marked as working.
- The Move pane's Y now counts up from the front edge, like the rulers.

The head return, very large reliefs, focus steps, the Windows driver for BSL cards and the Ruida changes haven't been tried
on a real laser yet. Stay at the laser, and start with a small job at low power.

### 0.27.2

- **Ruida over USB:** a Ruida CO2 laser can now connect by its USB cable as well as Ethernet. Like the rest of the Ruida
  support it hasn't run on a real laser yet, so stay at the laser and start small. Over USB PiLight uses controller key
  88 unless you choose another in Device Settings ▸ Machine & Work Area.
- **Every driver in Set it up myself:** the Driver list in Add Laser now offers all of them (Ruida, JCZ and BSL
  included), and picking one sets the laser type to match. **Back** now goes to the previous screen there.
- **Italic for new text:** Preferences ▸ Workspace ▸ New text has an Italic default beside Bold.
- **A scissors pointer** while the Scissors node tool is on.
- The lens correction file row no longer shows for galvos that don't use one (it's for JCZ / EZCAD cards).

### 0.27.1

- **xTool P2 and P2S work:** jobs and the overview camera now work on a real P2S. Fills and pictures are sent as lines,
  as xTool Studio does. There's no Measure on them yet, so type the material height. Frame is still off.
- **USB for the xTool P2, P2S and P3:** on their USB cable they show up as a network connection, and PiLight finds them
  there as well as on Wi-Fi and Ethernet.
- **Steadier jobs on the newer xTools:** a laser's "ready" or progress report that arrives at the wrong moment is no
  longer missed, so a job that started isn't reported as refused.

### 0.27.0

- **An eraser:** swipe over shapes to erase them (**X**, beside the pointer at the top of the tool rail). Across a shape it
  cuts a path with new lines along both sides, so the pieces stay closed shapes; along a line it only takes the line away.
  The cut shows while you swipe. **Command / Ctrl + scroll**, or **]** and **[**, makes it bigger or smaller.
- **A freehand pen:** press and draw (**F**). PiLight steadies the stroke and turns it into smooth curves with few nodes.
  Let go near where you started to close the shape, or near the end of an open line to join it. The point-by-point pen
  is still there, now called **Curves** (**B**).
- **Better node editing:** the node button pulls out Edit, Add, Delete and Scissors, plus actions for the selected nodes
  (corner, smooth, symmetric, straight or curved, join, break and more) and their X / Y. Drag a line to bend it, and
  right-click a node or line for the same actions.
- **Round one corner:** select a shape and drag the dot inside a corner inward to make just that corner a true arc. Hold
  **Alt** for finer steps.
- **PiLight Help opens the website:** **Help ▸ PiLight Help** shows the help pages on pilight.app in your browser.
- **PiLight on Discord:** the **Discord** button at the right of the toolbar opens PiLight's community server, for
  questions, settings that work and things you've made.

### 0.26.0

- **New Test My Laser:** one short checklist of five steps (connect, a small square, Frame, Pause, Stop) that shows what
  works with your laser and what doesn't. Open it with **Help ▸ Test My Laser…**.
- **Record the app that works:** if PiLight can't run your laser yet, the same checklist can record your laser while
  another app, such as LightBurn or xTool Studio, runs it. That shows what PiLight is missing. It works for GRBL and Ruida
  lasers, and on a Mac for newer xTool lasers too. Galvo lasers on USB can't be recorded yet. Recording on Windows
  and Linux is new and hasn't been tried with a real laser.
- **You decide what is sent:** PiLight asks before it sends a test, or saves it as a file for you to look at first. What you
  send opens a public page with your laser's name, answers and notes. The recording itself goes only to PiLight's
  developer, with the passwords, serial numbers and Wi-Fi details PiLight recognizes blanked out.
- **Newer xTool lasers:** PiLight now keeps the connection for photos and jobs open the way the laser expects. This is meant
  to fix P2S jobs and photos that never arrived. It works on a P3 and hasn't been tried on a P2S or other models yet,
  so start with a small job on scrap. If your xTool worked before and doesn't now, please use **Help ▸ Report a Problem…**.
- **Lasers that don't home:** the square in Test My Laser is burned where the head is, so it can't run into the end of a rail.
- **Adding a laser is shorter:** the last step only asks for a name. The setup checklist is in **Help ▸ Set Up My Laser…**.
- **Ortur Aufero 2 S2:** the 5 W version is in the list.

### 0.25.1

- **xTool P3, P2 and P2S: please update before you frame.** In 0.25.0 and earlier, Frame on these lasers started by itself
  with the CO2 laser on at low power. Now the P3 frames with the laser off: press Frame, then the laser's own button to
  trace the job as often as you like, then Stop. Frame is turned off on the P2 and P2S until we know a safe way to do it
  there; use Take photo to see where the job goes.
- **Thin material on the P3:** Measure now accepts material under 1 mm thick, and the job uses the focus it found. It's
  new, so try it on scrap first.
- **Coin and relief jobs start sooner:** a picture burned in many passes is prepared once, using all of your computer's
  cores. The burn itself is the same.

### 0.25.0

- **Report a Problem goes to PiLight's own page:** problems and ideas are now collected at
  [github.com/stevemakeseverything/PiLight](https://github.com/stevemakeseverything/PiLight/issues), and
  **Help ▸ Report a Problem…** opens it with your version, computer and laser filled in.
- **Updates without an account:** Check for Updates now works for everyone, with no GitHub account or token. Version
  0.24.0 and older can't find this update by themselves, so download it once from
  [pilight.app](https://pilight.app); later updates show up inside PiLight.
- **Cut layers with a kerf offset:** Cut is back in the layer's Mode list. Its **Kerf offset** moves the cut by the
  distance you enter, so parts come out the size you drew: a positive number moves it outward, a negative one inward, and
  holes on the same layer go the other way. Enter half the kerf you measured. It's new, so try it on scrap first.
- **Kerf comes in with LightBurn projects:** a line layer with a kerf offset opens as a Cut layer with the same number.
  Check the layer before you burn a project that used it.
- **Box Maker:** boxes are drawn at their real size, and the kerf is set on the Cut layer, where you can change it later.
- **More barcodes:** Micro QR, Data Matrix, UPC-A, EAN-8, Code 39, Code 93, Codabar and Interleaved 2 of 5. Barcodes in
  LightBurn projects open as barcodes you can edit.
- **Material Library:** cuts are listed apart from lines, and the Save to library form fits narrow panels and scrolls
  into view.
- **Easier to read:** the open laser tab and the ruler numbers stay readable on themes with dark surroundings.
- **New starting look:** a first start uses the Drafting Paper theme and a wider side panel. Your own settings are kept.

### 0.24.0

- **Material Test shows the result first:** the Material Test window now has a picture of the test, each square
  shaded by how much its settings put into the material, darker for slower, stronger or more passes. It's a guide;
  your material decides the real result. Under it are the number of squares, the estimated time and the test's size.
- **Burn a test straight from the window:** Frame and Start are in the Material Test window, and nothing is added to
  your design, so there are no test layers to remove afterwards. To move or change the test first, Add to Project
  still adds it to the design, one layer per square.
- **Place a test where you want it:** Middle of the work area, or At position with X and Y for the test's lower-left
  corner, counted from the lower-left corner of the work area like the rulers. PiLight warns if it would run off the
  edge.
- **Tidier test values:** speeds, powers and frequencies are whole numbers; the line interval shows three places
  (0.050, 0.100).

### 0.23.0

- **Your own keyboard shortcuts:** Tools ▸ Keyboard Shortcuts… gives any menu command, toolbar button or drawing tool a
  key of your own. Click a command's key and press the new one; if another command has it, PiLight says which and can
  move it. Keys with ⌘ / Ctrl or ⌥ / Alt work everywhere; a single key works on the design only, so it never gets in
  the way of typing. Export… and Import… take your keys to another computer. The old Help ▸ Keyboard Shortcuts list is
  gone: the new window shows every key and has a search box.
- **Resizing has changed:** dragging a handle now stretches freely, and **Shift keeps the proportions**, the same as
  when drawing a shape. Corners used to keep them without Shift.
- **Box selection that touches:** Preferences ▸ Workspace ▸ Box selection can pick what the box touches, not only what
  is fully inside it, or decide by the direction you drag (left to right: inside; right to left: touching).
- **Selected objects glow** along their outlines, so you can tell which shapes are part of the selection.
- **Tangent Circles:** with three circles selected, Tools ▸ Tangent Circles shows every circle that touches all three;
  click one to add it.
- **Vertical text:** text can run top to bottom, one column per line. Chinese, Japanese and Korean columns run right to
  left.
- **Nesting** keeps the part margin from the work area's edges too, and can nest into a measured piece of material
  instead of the whole work area.
- **Icon sets:** Preferences ▸ General ▸ Icons can use a folder of your own SVG icons, replace single icons, and make
  PiLight's own icons thin, regular or bold.
- **Aliencell lasers:** if the laser's answer gets lost after a job is sent, PiLight now warns you not to press the
  laser's button, since the job may still be on it.
- **xTool P2, P2S and P3, if you're updating from 0.19.0 or earlier, check before your first job:** Offset X / Y and
  Scale X / Y in Device Settings now apply to jobs and frames; they were ignored before. If you calibrated with an
  earlier version, set all four to 0, then run Calibrate Laser… ▸ Position and scale once.

### 0.22.0

- **Rotary, check your saved designs:** the workspace is turned 90°. Once round the object now runs down, with the
  Rotation arrow on the left, and the object's length runs across. **Rotary designs made in 0.19.0 to 0.21.0 burn a
  quarter turn out until you turn them:** open each one, choose Arrange ▸ Rotate 90°, then check where it sits. The
  turned workspace hasn't burned on a real rotary yet, so start with a small test on scrap.
- **Simpler nesting:** choose a packing style and a part margin. The packing shows live on the design; OK keeps it and
  Cancel puts everything back. The margin is the exact least gap between parts, so 0 is touching.
- **Faster nesting:** 4 to 70 times faster, with a "Packing the parts…" sign when it takes more than a moment.
- **Parts that don't fit** are lined up to the right of the work area, where they aren't burned, ready for the next
  sheet.
- **Arrays** have a Cancel button too, and the arrow keys in a drop-down no longer move the selected parts.
- **xTool P2, P2S and P3, if you're updating from 0.19.0 or earlier, check before your first job:** Offset X / Y and
  Scale X / Y in Device Settings now apply to jobs and frames; they were ignored before. If you calibrated with an
  earlier version, set all four to 0, then run Calibrate Laser… ▸ Position and scale once.

### 0.21.0

- **Ruida CO2 lasers, a first version to test:** PiLight can now connect to a laser with a Ruida controller over the
  network. Choose Add a laser ▸ By manufacturer and model ▸ Ruida. You can jog, home, frame and send jobs.
  **It hasn't run on a real Ruida yet:** stay at the laser, start with a small job at low power, and tell us how it
  went with Help ▸ Send Feedback….
- **Start stores the job on a Ruida laser.** Choose it under File on the laser's own panel and press Start there. To run
  jobs at once instead, change "When you press Start" in Device Settings.
- **Save a Ruida job for a USB stick:** Save job file… writes an .rd file.
- **Not for Ruida yet:** a USB cable, grayscale pictures, motorized Z and rotary. PiLight says so if a job needs one.
- **xTool P2, P2S and P3, if you're updating from 0.19.0 or earlier, check before your first job:** Offset X / Y and
  Scale X / Y in Device Settings now apply to jobs and frames; they were ignored before. If you calibrated with an
  earlier version, set all four to 0, then run Calibrate Laser… ▸ Position and scale once.

### 0.20.1

- **Aliencell X1 on Windows:** PiLight no longer drops the connection whenever the laser is quiet for a moment.
- **xTool P2, P2S and P3, if you're updating from 0.19.0 or earlier, check before your first job:** Offset X / Y and
  Scale X / Y in Device Settings now apply to jobs and frames; they were ignored before. If you calibrated with an
  earlier version, set all four to 0, then run Calibrate Laser… ▸ Position and scale once.
- Everything else new since 0.19.0 is listed under 0.20.0.

### 0.20.0

- **Simulate any laser:** choose View ▸ Virtual Laser, or Simulate when Connect can't reach your laser, and watch the job
  burn in 3D with nothing connected. No laser yet? Add a laser ▸ "I don't have a laser yet" lets you pick a model and
  try it.
- **Laser backup:** save a laser's settings and calibration to a file and restore them on any computer. Adding a laser
  you removed before offers its calibration and settings back.
- **Safer jobs:** no stray line burned on the way to the first shape or between rotary strips, and only one job or frame
  at a time. Stop also cancels a job that's still being prepared. Disconnecting or quitting during a job asks first,
  then stops the lasers PiLight feeds as they burn. A job stops if a GRBL laser refuses a move or power command, and
  Start warns when a job reaches past the bed.
- **xTool P2, P2S and P3, check before your first job:** Offset X / Y and Scale X / Y in Device Settings now apply to jobs
  and frames; they were ignored before. If you calibrated with an earlier version, set all four to 0, then run
  Calibrate Laser… ▸ Position and scale once.
- **Offset:** outward, inward or both, with bevel corners, outer outlines only and a live preview.
- **Layers:** objects on the canvas stack in the order of the layer list, and a sub-layer can be set to Run last, after
  every other layer. Outline after engraving now burns at its own speed and power.
- **Pictures:** a pencil button on the canvas opens Adjust Image.
- **Arrays & nesting:** a Group checkbox keeps the copies together.
- **Design fixes:** edits you make while Weld, Offset, Nest or Trace is working are kept, and nesting, Auto-join and
  Delete Duplicates leave locked and hidden layers alone.

### 0.19.0

- **Rotary work area:** with a rotary on, the canvas becomes the object's surface: across is once round the object,
  down is along it, as far as the laser reaches. A Rotation arrow above the canvas shows which way the object turns.
  PiLight turns the design to suit your rotary when it plans the job, and keeps a gantry's head on the bed. The
  Object length box is gone. Rotary designs saved before this version need rotating 90° once.
- **Galvo rotary:** the burned part rolls toward the front, Frame starts where the first strip burns, and turns are
  gentler. A new Rotary position step (Calibrate Laser…, or Position the Rotary… in the Rotary pane) frames the
  burn line so you can line the object up.
- **Start while framing** stops the frame, then starts the job.
- **Groups act as one object:** Group, Align and Distribute move a group as a whole, and the node editor leaves
  grouped shapes alone.
- **Rotary pane:** tidier, with Test rotation and Calibrate the Scale side by side.
- **xTool:** the X1 is listed as X1 CO2 (only its CO2 laser is supported), and each xTool laser's description says
  what works.

### 0.18.0

- **User guide:** 13 help pages covering the whole app, from getting started to troubleshooting. They'll go online
  with the website.
- **Shape settings button:** a selected shape shows a small pencil button by its corner. It opens that shape's
  settings: corner radius, sides, points, teeth, scallops or turns, and the inner size, whichever the shape has.
  The Radius and count boxes have left the tool rail.
- **Live preview for Weld, Subtract, Intersect and Exclude:** rest the pointer on one of their toolbar buttons to
  see the result shaded on the canvas before you click. On a Mac, highlighting them in the Tools menu or the
  right-click Shape Tools menu does the same.
- **Tool rail:** Select and Pan share a button, and Line and Pen share another; click again for the other tool.
  The order is now Select, Shapes, Line / Pen, Text, Edit nodes, Measure.
- **Shape counts:** polygons go up to 10 sides; scalloped circles and gears go down to 3.
- **Rotary:** chuck and roller steps per rotation are kept apart, so changing one no longer changes the other.
- **Virtual Laser and 3D slices:** slice jobs count their real moves, and the Virtual Laser shows engraving
  building up pass by pass.
- **Fixed:** View ▸ Camera, left over from the old Camera panel, hung the window. It's gone; the camera buttons
  are in the Job panel.

### 0.17.0

- **3D slices (relief) on galvo lasers:** a new image mode that burns a picture one depth level per pass, each pass
  burning only what is darker than the one before, so black ends up deepest and white isn't burned at all. Passes
  are called Slices in this mode (up to 256). On galvos with a motorized Z, "Step Z down by" and "Every N passes"
  keep the beam focused on the bottom of the relief as it deepens.
- **Scan angle on pictures:** image layers have a Scan angle, like fills, and the picture stays where it is.
- **Rotate scan every pass:** a checkbox on fill and image layers turns the scan by the Scan angle on every pass
  (it replaces Angle per pass).
- **Remove unused layers:** a button beside the sub-layer button removes the layers with nothing on them.
- **Galvo layer settings:** laser source, frequency and pulse width now come right after speed and power, above DPI.
- **Rotary on JCZ (EZCAD) cards:** tried on a laser and working. Reverse now means the same on JCZ and BSL cards.
- **Calibrate Laser… fixes:** calibration burns go with the rotary off; the galvo lens test can burn on plain scrap
  with no printer; the Rotary, Scale and Position and scale tabs show their burn settings; rotary calibration has
  Start Over and works out a galvo's steps from the spacing of its strips; the photo reader finds faint or
  burned-through crosses.

### 0.16.0

- **Rotary on galvo lasers:** galvo lasers with a BSL card (such as the COX) can now engrave cylindrical objects on
  a rotary. The job burns in splits across the middle of the field, and the rotary turns the object between them
  and back at the end. The Rotary tab sets which way the object lies, the split size and Reverse, and Test
  rotation turns it once. JCZ (EZCAD) cards have the same support, not yet tried on a laser.
- **Calibrate Laser… ▸ Rotary:** burn a square round the object, measure it, and PiLight corrects the rotary's steps
  per rotation. The chuck and the rollers each keep their own steps per rotation.
- **Nested groups:** group a group with something else, and Ungroup gives you back the inner group. Copies, arrays
  and art keep their groups inside.
- **New shapes:** Trapezoid, Gift tag and Scalloped circle in the Shapes flyout. Tools with a flyout show a solid
  triangle in their corner.
- **Rotate about the anchor:** Rotate (and dragging the rotate handle) turns the selection about the anchor point
  picked in the Position & Size toolbar. The toolbar's two % fields are gone.
- **Layer pane:** Passes sits beside Mode. Favorite Materials is at the bottom, with a save button next to the
  material library button, and the line showing a layer's library entry has an × to unlink it.
- **New Tab** starts with no laser picked.
- **Smaller things:** a ruler icon for Measure and a serif T for Text, the PiLight badge on the 3D virtual laser,
  the laser head shows on the page only while that page's job runs, the Material Test window keeps its size, laser
  tabs are wider, and Shape Settings… is gone from the right-click menu.
- **Aliencell X1** is marked verified, and Device Settings shows its camera as Internal.

### 0.15.0

- **Calibrate Laser…:** every calibration in one dialog, from Tools ▸ Calibrate Laser…, the Settings toolbar or the
  camera's Calibrate… button. It shows a tab for each thing your laser has, and each tab walks you through numbered
  steps. It's available while the laser is connected.
  - **Position and scale** (lasers with a bed camera, such as the xTool P3): PiLight burns small squares, takes a new
    photo and measures where they landed, then sets the laser's offset and scale.
  - **Scale** (other gantry lasers): burn a square, measure it with a ruler, and PiLight corrects the scale.
  - **Galvo lens**, **Red dot** and **Laser timing** for galvo lasers, and **Camera** for a camera over the bed.
- **Offset X / Y:** a laser that burns a little off from where the design is can be corrected in Device Settings ▸
  Machine & Work Area.
- **Camera buttons in the Job pane:** Take photo, Show / Hide photo and Calibrate… sit under Start, next to Focus.
  The Camera pane is gone.
- **The connection is set in Device Settings:** pick USB, Wi-Fi or Ethernet when you add a laser, and change it in
  Device Settings ▸ Machine ▸ Connection. The Laser pane shows how the laser connects.
- **Cut Selected Graphics is gone:** jobs, frames and previews always use the whole design.
- **Number fields:** hold a ▲ / ▼ button to keep stepping (one undo for the whole hold). The Position & Size fields
  on the toolbar have them too.
- **Title bar:** shows PiLight's version.
- **Ortur lasers:** no longer offer a motorized Z they don't have.
- **Rotary on galvo lasers** is coming: the Rotary tab says how to help with a recording.

### 0.14.0

- **Aliencell lasers on Wi-Fi:** the Aliencell X1, X1 Lite and E1 connect over Wi-Fi the way Aliencell Space does.
  Frames and jobs go to the laser and start when you press its button. The laser's button also pauses, carries on
  and stops a job, so Pause and Stop in PiLight are greyed out on this connection. On USB they still take G-code.
  An X1 set up earlier moves over by itself and keeps its address.
- **The Aliencell's camera:** Take Photo in the Camera panel lays the laser's own bed photo under your design. On the
  X1 its two cameras are joined into one picture of the whole bed.
- **New lasers:** the Aliencell X1 Lite (20, 40 or 60 W) and E1 (10 or 20 W), each with its own work area. Neither
  has been tried with PiLight yet.
- **Scale X / Y:** if a gantry laser burns a little large or small, correct it in Device Settings ▸ Machine & Work
  Area. Jobs, frames and the laser's position all follow.
- **Many passes on the F2 Ultra:** a layer with several passes now goes to the laser as one pass that the laser
  repeats, so jobs with hundreds of passes (coins, reliefs) stay small. New: try a small job on scrap first.
- **Esc finishes a path:** pressing Esc while drawing with the pen or line tool keeps what you've drawn.
- **AI assistants** can add, change and remove sub-layers.

### 0.13.0

- **Sub-layers:** another pass over a layer's objects with its own type and settings, run right
  after the layer. Engrave a shape on a Fill layer, then cut round it with a Line sub-layer. Add one with the
  sub-layer button above the layer list. Sub-layers show as rows under their layer; drag them to change the order,
  and remove one with the − button at the start of its row. Turning off a layer's output turns off its sub-layers.
- **Cleanup passes over pictures:** a Fill sub-layer on an Image layer goes over the area the picture burns (a round
  coin gets a round cleanup, not a square one); a Line sub-layer traces round it. LightBurn projects bring their
  sub-layers with them, cleanup passes included.
- **One Line type:** Cut and Score are now one layer type, Line, to make it easier for LightBurn users to move.
  Power, speed and passes decide whether it cuts through or marks. Saved Score settings in the material library keep "Score" in their name.
- **Your manufacturer's material settings:** add a ComMarker B4, B4 MOPA, B6, B6 MOPA, Omni 1, Omni X or COX, and
  its Material Library fills with ComMarker's settings for that lens and power. For a laser set up earlier, use
  Material Library ▸ Manufacturer's Settings. They come in untested: check each on a scrap first.
- **The material library is simpler:** the "Tested on a real cut" switch is gone.
- **Rear-right origin:** for lasers whose home is at the back right (Ruida CO2 lasers, for example), in Laser
  Settings. LightBurn device files with mirrored X and Y now set it. Galvo device imports no longer say their
  driver is planned.
- **Tabs:** drag a laser tab left or right to rearrange them; the selected tab now joins the canvas below it.
- **Themes:** the PiLight themes are now called Slate and Slate Dark, and themes are listed A to Z.

### 0.12.0

- **Laser tabs: several lasers at once, in one window.** Each tab holds its own design, laser, connection, job,
  console and camera photo. Open one with File ▸ New Tab (⌘T) or the + beside the tabs; close it with its × or
  Close Tab (⌘W); ⌃Tab and ⌃⇧Tab move between them. The toolbars and menus work on the tab in front.
- **Each tab says how it's doing:** its file, its laser, a dot (grey: not connected, green: ready, blue: running,
  red: alarm), how far a job has got, and a • when there are unsaved changes. The window title is now just PiLight.
- **Jobs keep running in the back:** a job carries on when you switch tabs, and a message says when it's done,
  stopped or ended with errors. A tab with a job running won't close, and quitting warns about every tab.
- **One laser, one tab:** a laser connected in one tab can't be connected in another.
- **Your tabs come back:** after quitting, PiLight reopens your tabs with their lasers and files. After a crash it
  offers back the unsaved work of every tab.
- **AI assistants** work on the tab in front, and are told about the other tabs.
- **A connection log per laser:** each connection writes its own log, named after the laser. Console lines in the
  log were blank since the tabs work began; fixed.
- **Shortcuts moved:** ⌘W closes a tab (Close Window is now ⇧⌘W), and Trace Image Simple is now ⌥T.

### 0.11.4

- **Frame with a faint beam (GRBL lasers):** a new "Frame with the laser" option in Device Settings, with its power
  beside it, lets the frame trace the outline with the laser on at a very low power (1 % unless you change it, 5 % at
  most), so you can see it on the material. It's off unless you turn it on. AI assistants still always frame with the
  laser off.
- **Device Settings in three columns:** the Machine & Work Area tab is laid out in three columns, and the window keeps
  the same size when you switch tabs.
- **Material Library counts back in sight:** the number of settings beside each material was hidden under the
  scroll bar.

### 0.11.3

- **Drag-select box fixed:** dragging to select now shows a faint box in every theme; in most themes it was filled
  solid.
- **Tidier right-click menu:** Group, Arrange and Move to Layer now come right after Delete.

### 0.11.2

- **A new app icon:** a laser head burning a plate, on blue.
- **A new About box:** the big icon on the left, with the name, version, copyright and license beside it.
- **The name in the icon's colors:** "Pi" is the icon's blue in the About box and the toolbar, in every theme.
- **More room on the toolbar:** the π logo is gone and the name is a little larger, so the toolbar has more space
  for useful information.

### 0.11.1

- **xTool lasers reconnect by themselves:** if the link to an xTool (X1, F2 Ultra, P2 / P2S, P3) drops, over USB or
  Wi-Fi, PiLight says "Reconnecting…" and connects again for up to a minute, without pressing the laser's button.
  A job running on the laser carries on meanwhile.
- **Fewer dropped xTool connections:** PiLight now answers the laser's keep-alive checks, as xTool Studio does.
  This is for a P2S on Windows that disconnected with "error 10053".

### 0.11.0

- **PiLight speaks German, Spanish, French and Chinese:** pick a language in the new 🌐 menu at the end of the
  menu bar (right of Help); PiLight offers to restart in it. The first time it starts, PiLight uses your computer's
  language if it's one of these, and English otherwise. Menus, toolbars, panels and right-click menus are
  translated so far; dialogs and wizards are still English. The translations are first drafts: corrections are
  welcome (docs/TRANSLATING.md).
- **Speed per second or per minute:** Preferences ▸ General ▸ Units ▸ Speed shows speeds in mm/s or mm/min
  (in/s or in/min with inches). Files and lasers are saved the same way as before.
- **Engrave is now Fill,** LightBurn's name, and the layer types run Cut, Score, Fill, Image, Tool. Your files
  open as before.
- **Anodized Blue is the new default theme;** PiLight's own theme is still in the list.
- **Tidier menus:** File ▸ Export G-Code File… (was Export Machine File…); the laser device items moved off the
  File menu; Tools ends with Art Library…, Material Library… and Material Test…; the Material Library has its own
  icon.
- **Add a Laser ▸ By manufacturer and model:** "Remove from list" for a model that came from an installed device file.
- **New material settings aren't favorites** until you star them.
- **Preferences always opens on General,** with its panels rearranged.

### 0.10.6

- **13 new themes, each in light and dark:** Workshop, Moss, Anodized Blue, Copper, Patina, Amethyst, Garnet,
  Ember, Laser Orange, Brass, Denim Apron, Phosphor and Drafting Paper. Pick one in Preferences ▸ General ▸ Themes:
  one list with Custom, Light and Dark branches and a chip of each theme's colors. "Match the system's light or dark
  mode" switches between a theme's two versions with your computer.
- **Preferences is wider,** in three columns; Mouse wheel and Keyboard shortcuts are on General.
- **Keyboard shortcuts list:** search it by key as well as by name (type "cmd+u", "alt left", "pgup"), see the
  Mac's own keys (Hide, Full Screen, Minimize) and Cut / Copy / Paste, and **Print…** it as a one-page sheet.
  Preferences has a link straight to it.
- **Tooltips show the keys in use,** PiLight's or LightBurn's, and Ctrl on Windows and Linux.
- **Add a Laser no longer scrolls:** the window is taller and the list of lasers makes room for what's below it.

### 0.10.5

- **LightBurn's center-align keys** (with LightBurn keyboard shortcuts on): Alt + PgUp lines the selected shapes'
  centers up in a column, Alt + PgDn in a row (⌥ + fn + ↑ / ↓ on a Mac keyboard).
- **The node right-click menu shows its keys:** ⌫ for Delete Node, Esc for Done Editing Nodes.

### 0.10.4

- **More LightBurn keys** (with LightBurn keyboard shortcuts on): Alt + arrows align the selected shapes (left, right,
  top, bottom), and > / < rotate them 45°.
- **Right-click menus show the keys in use**, PiLight's or LightBurn's, the same as the main menus.

### 0.10.3

- **LightBurn keyboard shortcuts** (Preferences ▸ General ▸ Keyboard shortcuts). Pick LightBurn and PiLight uses
  LightBurn's keys for the commands it has: L R T B C E align, P centers, . and , rotate 90°, ⌘/Ctrl + L R E T draw,
  and LightBurn's menu keys (Ungroup ⌘U, Weld ⌘W, Offset ⌥O, Trace ⌥T, Export ⌥X and more). The laser keys and arrow
  nudging stay the same, and Help ▸ Keyboard Shortcuts lists the keys in use. On a Mac, ⌘W welds in LightBurn mode,
  so Close Window leaves the Window menu.
- **Zoom to Selection** (View menu, ⇧⌘0; ⇧⌘A with LightBurn keys, and on the right-click menu): zooms to the
  selected shapes, or to the whole design when nothing is selected.
- **The zoom keys work:** ⌘ / Ctrl + = zooms in, − zooms out and 0 shows the whole work area, as the toolbar said.

### 0.10.2

- **The setup checklist after Add Laser.** The last step of Add Laser offers "Show the setup checklist after adding"
  (on by default), so a new laser starts with its list of things to do once.
- **The checklist ticks itself** where PiLight can tell a step is done: a field calibration saved, the red dot
  adjusted, the laser said to work or a job run on it, a material saved for it, the camera aligned. It says how it
  knows, and your own tick or untick always wins.

### 0.10.1

- **Set Up My Laser** (Help menu): the things to do once with a new laser, in order, each with a button that opens
  the tool, a tick and a note. For most lasers: connect and a first burn, focus, a material test and the camera. For
  JCZ (EZCAD) and BSL galvos it opens Device Settings ▸ Advanced: field calibration, red dot and laser timing.
- **Save the field calibration as .cor** (JCZ lasers, Device Settings ▸ Advanced): EZCAD or LightBurn on the same
  laser can use PiLight's calibration, together with the manufacturer's lens correction. They need the same field
  settings as PiLight. Not yet tried in EZCAD or LightBurn: test on scrap.

### 0.10.0

- **Laser device files.** Every built-in laser is now a laser device file (.pidev). Set one up yourself with the
  Laser Device Editor (Add Laser ▸ Set it up myself, or File ▸ New Laser Device…), share yours as a file (Laser
  Settings ▸ Share This Laser…), drop a .pidev onto PiLight to add it; Device Settings ▸ Edit Device… edits one.
  Look Online… gets lasers from PiLight's signed online list.
- **Your changes stay yours.** When a laser's device file gets a newer version, PiLight brings in the new values only
  where you haven't changed them. Device Settings ▸ Machine lists your changes, each with "Use manufacturer's".
- **Add Laser** has a searchable manufacturer ▸ model ▸ version list, and Find my Laser offers the devices that match
  what it found.
- **Galvo field calibration** (Device Settings ▸ Advanced): print a sheet, burn a grid of dots on it, then measure it
  with a phone photo, a flatbed scan or just a ruler. PiLight corrects the field's size, squareness and bulge. For JCZ
  (EZCAD) and BSL galvos, on top of the manufacturer's lens correction. Not yet tried on a laser: test on scrap.
- **Red dot alignment.** Galvo frames now follow the Red dot offset and scale; Align… burns a target and lets you
  nudge the red frame onto it.
- **Galvo timing test.** Laser timing ▸ Test… burns small squares at different delays; click the cleanest in each
  row to set it.
- **Material Test** shows the test's full size with labels, warns when it won't fit, and starts galvos at sensible
  values.
- **More lasers:** WeCreat Vision, Vision Pro, Vista, Lumos Fiber 50W and Lumos Flex; Aliencell X1; Longer Nano
  galvos; newer xTools in Find my Laser. These are untested: please report how they go.
- **Smaller main window.** The 3D view loads only in the Virtual Laser window.
- **Smaller things.** Up / down buttons on every number field; start and end G-code take anything; drop-down lists
  work with the arrow keys; macros open without a laser connected; the xTool X1 checks the material height before
  Start; jobs too big for the work area are refused.

### 0.9.2

- **No more first-runs power limit.** JCZ (EZCAD) fiber and MOPA lasers send power, frequency and Q-pulse from each
  layer as you set them, kept within the laser's own ranges; the 20 % hold and the "Lift the limit" banner are gone.
- **Galvo Speed** stops at the laser's max speed.
- **Galvo models stand alone.** Each galvo in Find my Laser carries its own card, lens and range settings instead of
  borrowing another model's.

### 0.9.1

- **Layer settings.** DPI, Line interval, Scan angle, Overscan and Dot width correction have up / down buttons too.
- **Trace names.** The image menu's trace commands are now Trace Image Simple, Trace Image Centerlines and Trace Image
  Exact.
- **Convert to Path** is in the right-click and Arrange menus (⇧⌘P), no longer on the toolbar.
- **Rotary.** The Rotary pane no longer says galvo lasers can't have a rotary: PiLight just doesn't drive a galvo's
  rotary output yet.
- **About.** Copyright is now "PiLight Developers".

### 0.9.0

- **MOPA and fiber galvos burn.** JCZ (EZCAD) MOPA and fiber lasers, such as the ComMarker B6 and Titan 1, now get
  power, frequency and Q-pulse from each layer. This hasn't been tried on one yet, so the first runs are held to 20%
  power until you confirm it works (Device Settings ▸ **Test OK…**). Please test on scrap with eye protection.
- **ComMarker Titan 1 and B6.** The Titan 1's 110 and 200 mm lenses and the B6's 150 mm lens come set up with
  ComMarker's lens corrections and settings. The Titan 1 also comes with ComMarker's material settings for 60 W and
  100 W. The Omni X is in the list too.
- **LightBurn files.** One button in Add Laser takes `.lbdev`, `.lbvendor` and `.lbzip` files. Imported material
  libraries ask which laser model they're for, and crosshatch now comes across.
- **Material library.** The tree is now laser ▸ material ▸ type ▸ settings, folded when it opens.
- **Connecting.** Device Settings ▸ Features has a switch to connect automatically at launch and when you switch
  lasers (off by default). GRBL lasers with homing switched on home when they connect.
- **Layer settings.** Speed, Power, Passes, Frequency, Q-Pulse, Overcut and Lead-in have up / down buttons.
- **Verified.** Every Sculpfun diode laser is now marked as working.

### 0.8.1

- **Send Feedback.** Help ▸ Send Feedback… sends a note to PiLight's developer: what you like, what's awkward, what
  you'd want. No account needed; your email is optional, for a reply.
- **Test OK.** The *Unverified laser* note in Device Settings has a **Test OK…** button any time, not just after a job.
  Add comments if you like; they and your email stay private.
- **More lasers.** Acmer P3 2 W IR, P3 2-in-1, X1, X1 Plus and X1 Ultra (with the X1 family's focus and light
  macros), and the Longer Nano Duo. LightBurn `.lbdev` files' macro lists are read too.

### 0.8.0

- **Many more lasers.** About 160 GRBL diode lasers from 25 makers, and 37 fiber, MOPA and UV galvos on JCZ and BSL
  cards, are in Add Laser. Find my Laser asks which GRBL laser it found and picks the model for a galvo card. Burning
  is refused where a card's power control for the source isn't known yet (fiber and MOPA).
- **Unverified lasers.** Models nobody has tried yet are labeled. After a finished job, Device Settings asks whether
  it worked, so the list can be confirmed.
- **USB speed.** Test link and Find my Laser try the usual speeds (including 921600, 57600 and 9600) and use the one
  that answers; Add Laser lets you choose. LightBurn `.lbdev` files can be used in Find my Laser and By manufacturer,
  macros included. A GRBL laser's own settings update the saved ones when it connects.
- **Score, Cut, Engrave, Image.** Layers and the material library use the same types as xTool Studio. Score and Cut
  run along the lines; Engrave fills; Image engraves pictures. Offset filling is now **Use offset pattern** on
  Engrave layers. Existing projects and libraries convert on their own.
- **Material library.** Settings are grouped by material, then by type. The free-text Operation is now an optional
  short Name (such as "Deep" or "Blue"). "This laser" and "All lasers" replace "This machine" and "All machines".
- **Layout.** New toolbar and panel arrangement for a first start, and a 1280 × 1240 window (smaller on a small
  screen).
- **Smaller changes.** Box maker: Width is now Length and Depth is now Width. Laser panel: + and − come before Laser
  Settings. The Rotary panel is shorter.

### 0.7.1

- **Update window.** Release notes are shown formatted (headings, lists, links) instead of raw text, and each release
  now starts with what's new in it.
- The README lists PiLight's highlights, the lasers it supports and the work still to do.

### 0.7.0

- **Preferences in tabs.** General (themes, saving, units, start-up, AI assistant) and Canvas (grid and snapping,
  drawing, mouse wheel, new text, imported images).
- **Images on the work area.** Images show as imported by default; "Show images with adjustments" shows them as they'll
  engrave. "Convert color images to grayscale" can be switched off to keep their colors on screen. Transparent PNGs
  no longer show a white box.
- **Adjust Image.** The two views are now "As imported" (always plain gray) and "As engraved".
- **Anchors per object.** Each object keeps its own Position & Size anchor, saved with the project. Imported images
  can be anchored from their center (Preferences ▸ Workspace, on by default).
- **Move menu.** A new ▾ on the Arrange toolbar moves the selection to the work area's center, corners or edges, or to
  the laser head, and moves the laser head (beam off) to points on the selection.
- **Keys.** P centers the selection, as in LightBurn (C still works). The Polygon tool moved to O.
- **Shape tools.** Clearer Weld, Subtract, Intersect and Exclude icons. Break Apart now sits beside Combine in the
  right-click Shape Tools menu.
- **Virtual Laser.** Index marks on rotary material, so you can see it turn.
- **AI assistants.** Assistants that speak MCP can work in PiLight (Preferences ▸ General ▸ AI Assistant).
- **Updates.** Installing an update on a Mac works in place (if macOS ever refuses, the new version is left open in
  Finder to drag over).
- American spelling throughout.

## Supported lasers

✓ = used on a real laser.

| Laser | Connection | Status |
|---|---|---|
| Bambu Lab R1 | File only | PiLight writes job files; no live connection |
| ComMarker COX (BSL galvo) | USB | ✓ Jobs, framing, auto focus |
| ComMarker Omni 1 (JCZ / EZCAD galvo) | USB | ✓ Jobs, framing, lens corrections, field calibration |
| Fiber, MOPA and UV galvos on JCZ (EZCAD2) or BSL cards: ComMarker, Monport, Cloudray, OMTech, Thunder Laser, Gweike, AtomStack M4, Mecpow X1, Hansmaker F1 Pro, Sculpfun G20, G60, V5 and V12 | USB | Connect, frame and burn (✓ ComMarker B6 and B6 MOPA, ComMarker Omni X, ComMarker Omni XE (250 mm lens), BWM 60F MOPA, Gweike G2 30 W, Monport GQ 30 W, Mecpow X1, Sculpfun V5, Sculpfun V12 (200 mm lens)). MOPA lasers on BSL cards haven't been tried yet: start low, on scrap |
| GRBL diode lasers: about 170 models from Atomstack, Creality, iKier, Longer, NEJE, Ortur, Sculpfun, TwoTrees and others | USB, network | ✓ (Ortur Aufero 1, 2 and 3, Ortur Laser Master 2 (all models), Mecpow X1, X3, X3 Pro, X5 and X5 Pro, Longer B1, Longer Nano, Longer Ray5 (all models), Carverall A1 Pro, Wainlux X2, Sculpfun, Creality CR-Laser Falcon, Falcon A1, A1 Pro and A1C, Falcon2, Falcon2 Pro (all models), AlgoLaser Delta 22 W, AlgoLaser DIY Kit, FoxAlien LE-4040, Acmer P1 (20 W), Acmer P3 (all models), TwoTrees TTS-55 Pro, OMTech K40 with a GRBL board, OMTech K40+, Wizmaker Wand 12 W, Atomstack A10 Pro, A20 Pro and Swift, NEJE Master 2S Plus, Master 3 Max and Max 4 V2, Monport Mega S, Comgrow Z1, Nortd Labs Lasersaur with GRBL); the rest use the same GRBL driver |
| Lasers on Marlin firmware (3D printer boards) | USB, network | First version: tried only on a virtual laser. Jobs, framing, moving, homing, pause and stop |
| Lasers on Smoothieware (K40 upgrade boards) | USB, network | ✓ Jobs, homing, pause and stop on a K40 (an owner's test, over USB) |
| CO2 lasers on a Ruida controller | Network (Ethernet), USB, or an `.rd` file on a USB stick | ✓ Cuts and engraves (Monport Effi9S, OMTech SH-G350, OMTech Pronto 35 to 75 and U1). Framing and Current Position may not work right yet. Start stores the job on the laser and you start it at its panel. No grayscale images, motorized Z or rotary yet |
| xTool D1 / D1 Pro, S1 | Wi-Fi, USB | S1: an owner connected, homed and framed over USB; the jog buttons didn't move it, and no burn has been reported yet. D1: built, not yet tried on the laser |
| xTool F2 Ultra | Wi-Fi, USB | ✓ Jobs with the MOPA, the diode or both, framing, camera, auto focus |
| xTool F1 Ultra | Wi-Fi | ✓ Jobs, framing, pause and stop (an owner's test). The camera photo may still be upside down |
| xTool F1 | Wi-Fi | Connects and frames (an owner's test). It doesn't take PiLight's jobs yet |
| xTool F2 Ultra UV | USB | ✓ Connect, frame, burn. Wi-Fi, camera, focus and images not yet tried |
| xTool P2 / P2S | Wi-Fi, USB | ✓ Jobs and camera on a P2S |
| xTool P3 | Wi-Fi | ✓ Jobs (vectors, fills, images), framing, camera, material height |
| xTool X1 CO2 | Wi-Fi | ✓ Jobs, framing, camera, material height. CO2 only: the X1's fiber laser isn't supported |

xTool's newer lasers were built from recordings of the owner's own machines (clean room); the D1's Wi-Fi API from
public, capture-based documentation (github.com/1RandomDev/xTool-Connect) and xTool's published LightBurn profiles.

## Outstanding work

**To try on real lasers**

- xTool P2 / P2S jobs (still use the P3's G-code until a Studio job from a P2S is fetched), D1 / S1, F2 Ultra UV over
  Wi-Fi with camera, focus and images.
- Find My Laser on models we don't have (X1, F1, F2, M2, D1 Pro on Wi-Fi, Ortur on USB).
- Macros, and moving the laser to the selection, on a GRBL laser.
- Ruida: framing and Current Position (an owner reports both wrong), and Find my Laser on an OMTech Polar 350.
- Field calibration on the ComMarker COX; recording a maker's app with LightBurn on a real network or Ruida laser.

**Lasers and drivers**

- Ruida: grayscale images, Z and rotary. xTool galvo models (F1, F2) and the X1's fiber laser; the X1's head camera.
- F2 Ultra: a USB option in the connection list, Resume, and images as raster blocks.
- P3: what the camera does with the lid closed; a lid prompt for photos.
- JCZ: send the layer's Q-pulse; check speed scaling. Full galvo settings (I/O ports, fiber extras) need recordings
  from a fiber laser.
- Bambu Lab R1 progress lines; the R1 stays file-only (its live connection needs Bambu's signing keys).
- Manufacturers already ship settings and default macros for their lasers in device files. Code for a new kind of
  controller goes into PiLight's built-in drivers (docs/PLUGINS.md). Plugins add features, but can't drive a laser.

**Galvo calibration**

- Flatbed scans, a ruler-only option, red-dot alignment, and delay / speed tests.

**Windows and Linux**

- Look over the UI on both; signed installers.
- Galvo USB cards on Windows (they need the WinUSB driver).
- Recording a maker's app: no redirect on Windows yet; the Linux redirect hasn't been tried.

**App**

- Keyboard profiles (e.g. LightBurn's keys).
- Deploy the report relay's latest changes (laser shares with materials, fetched maker jobs).
- Several recent screens have been built and type-checked but not yet looked at on screen: inches throughout, the
  Material Test presets, maker pages in Device Settings, the galvo calibration dialog.

## For developers

### Run

```bash
npm install
npm run app            # dev mode with hot reload
npx tauri build        # release installers for the current OS
npm run virtual-laser  # standalone virtual GRBL laser on 127.0.0.1:2323
```

`virtual-laser` options: `--host 0.0.0.0` (allow LAN clients), `--port 2323`, `--bed 400x400`, `--speed 10` (sim multiplier), `--max-rate 6000`.
Point any GRBL sender (LightBurn's GRBL device over network, UGS, CNCjs) at it to test without hardware.

**Antivirus on Windows:** building makes small helper programs (`build_script_build.exe`) under `target\`. They're new and
unsigned, so antivirus software such as Kaspersky may block or quarantine them, and the build can then fail. They aren't
part of PiLight or its installer. If the blocked file is one of those, restore it or build again. If it keeps happening,
exclude only the project's `target` folder, never the whole drive, and leave the antivirus on.

A virtual xTool D1 for testing the Wi-Fi workflow without hardware:

```bash
npm run virtual-xtool -- --port 8080 --speed 10   # then connect PiLight's xTool Wi-Fi to 127.0.0.1:8080
```

### Headless test cuts

```bash
npm run virtual-laser -- --port 2323 --speed 200     # in one terminal
npm run test-cut -- design.json --kerf 0.15 --tcp 127.0.0.1:2323 --out test-cuts/my-job
```

Applies kerf compensation, generates G-code with the real planner, streams it to the virtual laser with GRBL
flow control (reporting any `error:`/`ALARM`), replays it to capture every burn, and renders `overview.png` plus
a 30 px/mm `corner-closeup.png` (blue = design outline, black = burn). `test-cuts/box-default/` holds the first run.

### Layout

| Path | What |
|---|---|
| `crates/core` | Document model, machine profiles, geometry, dithering, bitmap tracing, toolpath planner, output drivers (`output.rs`), G-code + time estimate, xTool / BSL / JCZ job formats, galvo calibration |
| `crates/xtool` | xTool clients (D1 HTTP, newer lasers' WebSocket protocol), virtual D1 server (`virtual-xtool`) |
| `crates/grbl-sim` | Virtual GRBL 1.1 controller (real protocol, real-time motion, burn events) + `virtual-laser` TCP server |
| `crates/plugin-host` | Sandboxed laser plug-ins (WebAssembly, wasmi) under limits, and the plug-in ABI. Parked: not in the app (docs/PLUGINS.md §6.0) |
| `plugins/sample-stream` | Sample sandboxed plug-in in Rust (`npm run build-plugins`) |
| `src-tauri` | Desktop shell: native menus (`menu.rs`), transports (`link.rs`), laser sessions (`session/`, `bsl_session.rs`, `jcz_session.rs`), MCP server (`mcp.rs`), updater, commands (`main.rs`) |
| `src` | UI: design canvas, layers & cut settings, laser panel, Virtual Laser (Three.js), machine-code view |

### Adding your laser

Manufacturers: [docs/DRIVER-TUTORIAL.md](docs/DRIVER-TUTORIAL.md) builds a whole driver step by step, with a pretend
laser to try it on. A laser that takes plain GRBL needs no code, only a device file ([docs/PIDEV.md](docs/PIDEV.md)).

The Ruida driver can be tried without a laser: `cargo run -p pilight-core --example virtual-ruida` stands in for a
controller at 127.0.0.1 and prints what it's sent (Return is its panel's Start button).

### Tests

```bash
cargo test --workspace
```

## License

PiLight is open source. You can use it under the [MIT License](LICENSE-MIT) or the
[Apache License 2.0](LICENSE-APACHE), whichever you prefer.

**What isn't in this repository:** the official PiLight downloads also contain a small part that isn't open source. It fetches
plugins from PiLight's registry, opens them, and shows them that they're running in the official PiLight. That part, the registry
and its plugins aren't covered by the licenses above. Everything else is here, including all the code that runs plugins. PiLight
built from this source works fully without that part, but it can't use plugins from the registry.

On Windows and Linux, PiLight finds the subject of a photo with [BiRefNet](https://github.com/ZhengPeng7/BiRefNet) by Peng Zheng and others,
run by Microsoft's [ONNX Runtime](https://github.com/microsoft/onnxruntime). Both have the MIT License.
It finds the depth of a photo with [Depth Anything 3](https://github.com/ByteDance-Seed/depth-anything-3) Mono Large by Haotong Lin and others
(Apache License 2.0), on a Mac in the [Core ML version by Merlef](https://huggingface.co/Merlef/DA3Mono-LARGE-CoreML), on Windows and Linux in the
[ONNX version by Jens Duttke](https://huggingface.co/Jens-Duttke/Depth-Anything-3-MONO-ONNX).

Unless you say otherwise, anything you contribute to PiLight is licensed the same way.
