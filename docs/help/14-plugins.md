# Plugins

A plugin adds a feature to PiLight, such as a button, a panel, a drawing tool or a setting on layers.

## Adding one

1. Choose **Tools ▸ Plugins…**, or {{tools.plugins}} on the Settings toolbar, then **Browse**.
2. Press **Install** beside the plugin you want. The buttons under the search box, such as **Images** and **Projects**, show only
   the plugins of that kind. A search looks through all of them.
3. Read what it will be able to do, then press **Install** again.

Its buttons appear in the menus and toolbars, and its panels as tabs on the right. The first time, your computer may ask whether
PiLight can use its password store. PiLight keeps this computer's plugin key there, so allow it. You need the internet to install a
plugin, but not to use it.

A plugin is locked to the computer you install it on. To use it on another computer, install it there too.

These are in the registry now, and all of them are free:

- **Jigsaw Maker** cuts any shape or image into a jigsaw puzzle, with pieces that lock together and special pieces in shapes of
  your own.
- **Voronoi Panel** fills any shape with cells, natural like those of a leaf or in a regular pattern, with even walls and a solid
  border.
- **Map Maker** makes a map of any place to cut or engrave: mountains and islands in layers, cities with land, water, parks and roads
  on sheets of their own, or a flat map. It needs PiLight 1.4.0 or newer, and the internet while you make the map.
- **Gear Generator** makes gears that run together: a single gear, two that mesh, trains with compound gears, a planetary set, or a gear
  and rack. Choose the teeth, the size, the axle holes and the spokes, and add a plate that holds the axles at the right distance.
- **Stacked Layers** builds a 3D model from flat sheets. Drop in an STL, OBJ, PLY, GLB, FBX, STEP or IGES file, say how thick your
  material is, and turn and scale the model while you watch. Every layer becomes a part to cut, with a number and a line that shows
  where the next layer goes. Dowels or slotted ribs cut from the same sheet hold the layers together. To use less material, keep only
  every second, third or fourth layer: the gaps are even and the model keeps its height. The ribs follow the shape of the model, with
  short cross ribs where they're needed, and a piece that nothing can hold is shown in red. It needs PiLight 1.6.0 or newer.
- **Scales and Dials** draws rulers in centimeters, millimeters or inches, straight scales with your own numbers, gauges, markings for
  knobs, protractors and clock faces, with every mark exactly in its place. Choose the font and the size of the numbers, and whether
  to cut the shape out. For a scale round a cylinder, set the rotary to the same diameter. It needs PiLight 1.6.0 or newer.
- **Photo Lines** turns a photo into one long line: a spiral, wavy lines, or string art from nail to nail. Select an image in your design, or
  choose a file in its window. The line makes tighter waves or gets thicker where the photo is dark, and the window shows how it will look on
  wood or slate. String art can also be made with real thread: you get the holes for the nails and a list of where the thread goes.
  It needs PiLight 1.6.0 or newer.
- **Living Hinges** makes plywood, MDF or acrylic bend. Select a shape, or nothing for a new sheet, and say how far and how tightly it
  has to bend: straight or wavy cuts, slots, leaves or crossed cuts fill that stretch of the shape and follow its outline. The spacing is
  worked out for your material, and you can see the sheet bent in 3D. How tightly it bends is an estimate: try a piece on scrap first.
  It needs PiLight 1.6.0 or newer.
- **More Boxes** adds boxes to the Box Maker: with a hinged lid, a drawer in a sleeve, a small-parts tray, any number of sides, a
  heart, and a bin and a tool holder for the wall. Try the hinge, the drawer and the bent walls on scrap first.
- **Color Split** turns an image with a few flat colors, such as a logo, into clean shapes, with each color on a layer of its own. It
  needs PiLight 1.4.0 or newer.
- **Norton White Tile Image** prepares photos for white tiles painted with titanium dioxide paint, and has a test card that measures how
  dark your own laser and paint come out. It needs PiLight 1.4.0 or newer.
- **Open Shape Finder** finds shapes that look closed but aren't, and closes the gaps up to the size you choose. It needs PiLight 1.4.0
  or newer.
- **Background Remover** leaves only what you want engraved: the subject of a photo, or a logo or drawing without its paper. It does
  everything on your computer. On Windows and Linux, PiLight asks the first time to download a file of 51 MB that finds the subject;
  it uses about 2 GB of memory for a few seconds while it looks. A Mac with macOS 14 or newer needs no download.

## What plugins can and can't do

A plugin can't start or move your laser, change speed or power, open files or go on the internet by itself. If one wants to talk to a
device on your network, PiLight asks you first. A plugin that makes maps gets them through PiLight, which downloads them from public
map services such as OpenStreetMap's data; those services see the place you look for and your internet address, as with any website. Some can change the shapes a layer cuts or engraves, but only on layers where you
turn that on. **Check the preview before you start a job**, as you would with any design.

## Updates

An orange dot on {{tools.plugins}} means that a plugin has an update. Open **Tools ▸ Plugins…** and press its **Update** button under
**Installed**.

## Turning one off

Use the **On** switch in **Tools ▸ Plugins…**, or **Remove**. PiLight may also turn one off if it turns out to have a problem, and
says why.

If PiLight doesn't work properly with a plugin on, choose **Help ▸ Start Without Plugins…**. If PiLight closes unexpectedly right
after its plugins start, it leaves them off the next time. **Turn Them On** in **Tools ▸ Plugins…** brings them back.

## Developer Mode

This is for people who write plugins, and those who test for them. It shows this computer's ID and lets you load a plugin file
that names it. Nobody has checked a plugin you load this way, so install it only if you trust the person who made it.

To write a plugin of your own, get the free [PiLight plugin kit](https://github.com/stevemakeseverything/PiLight-plugin-kit). It has
a guide that starts with a first plugin, samples to copy from, and definitions for your code editor.

## See also

- [Designing](04-designing.md)
- [Troubleshooting and getting help](13-troubleshooting.md)
