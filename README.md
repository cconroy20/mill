# Mill

Mill is a parametric CAD program for the desktop. A part is built from a list of features (profiles, extrudes, holes, fillets). Each feature remains editable. An assembly places parts and holds the parts together with mates.

## Installation

Each release has a download for four platforms.

| Platform | Download |
| --- | --- |
| Mac, Apple silicon | [Mill-mac-arm64.zip](https://github.com/cconroy20/mill/releases/latest/download/Mill-mac-arm64.zip) |
| Mac, Intel | [Mill-mac-x64.zip](https://github.com/cconroy20/mill/releases/latest/download/Mill-mac-x64.zip) |
| Windows | [Mill-windows-x64-setup.exe](https://github.com/cconroy20/mill/releases/latest/download/Mill-windows-x64-setup.exe) |
| Linux | [Mill-linux-x86_64.AppImage](https://github.com/cconroy20/mill/releases/latest/download/Mill-linux-x86_64.AppImage) or [Mill-linux-amd64.deb](https://github.com/cconroy20/mill/releases/latest/download/Mill-linux-amd64.deb) |

The app contains the geometry kernel. No other software is required. The apps are not signed with a developer certificate, so each system asks for a confirmation at the first launch.

### Mac

1. Open the zip file and drag `Mill.app` to the Applications folder.
2. Open Mill. macOS blocks the first launch. Open System Settings, select Privacy & Security, scroll down to the message that names Mill, and click Open Anyway. Later launches need no extra step.

Step 2 can also be done in Terminal:

```
xattr -dr com.apple.quarantine /Applications/Mill.app
```

### Windows

Run the installer. If Windows shows "Windows protected your PC", click More info and then Run anyway.

### Linux

Install the package, or make the AppImage executable and run the file:

```
sudo apt install ./Mill-linux-amd64.deb
```

```
chmod +x Mill-linux-x86_64.AppImage
./Mill-linux-x86_64.AppImage
```

### Status of the builds

The Mac build for Apple silicon is the build in daily use. The other three are built on GitHub for each release, where the engine tests run on both kernels and the packaged app is started and exercised by a script. These three have had little use on real machines.

## A first part

Mill opens with a sample plate. File > New Part (or the + beside the tabs) starts an empty part.

1. Click Profile (key S) and pick one of the three planes.
2. Draw the outline: R for a rectangle from a corner, T for a rectangle from the center, C for a circle, O for a slot, L for lines and arcs. A shape drawn inside another becomes a hole.
3. Set the sizes. Type a number in the panel on the right, or press D and click a shape to add a dimension. A number field accepts units and arithmetic, such as `3in` or `25.4*2`.
4. Press Enter to finish the profile.
5. Click Extrude (E). Drag the arrow or type a distance. Dragging away from the part adds material. Dragging into the part cuts.

More features follow the same pattern. Double-click a flat face to draw the next profile on that face. Hole (H) asks for a flat face and then for the points, with standard sizes for simple, counterbored, countersunk and tapped holes. Fillet (F) and Chamfer take the selected edges. Push/Pull (P) moves a flat face in or out. Shapes offers ready-made blocks, cylinders, tubes, spheres and other starting shapes.

## Changes to a part

- Click a face of the part to open the feature that made the face, with the numbers ready to edit. The list on the left holds the same features in order. A profile sits inside the feature made from the profile (an extrude, a cut, a revolve), folded; the arrow beside the feature opens the line. A profile that no feature uses yet has a line of its own.
- A change to an early feature rebuilds the features after that one.
- Drag a feature in the list to reorder. The profile moves with the feature. Drag the bar below the list upward to see the part as of an earlier step.
- Right-click a feature in the list for Edit, Edit Profile, Rename (type the new name in the row), Roll Back, Suppress and Delete.
- View > Parameters opens a panel of named values, such as `t = 6`. A number field accepts a name or an expression (`2 * t + 1`). The part follows when the value changes.
- ⌘Z and ⇧⌘Z undo and redo. On Windows and Linux, Ctrl takes the place of ⌘ throughout.

## Views

- Drag to orbit, Shift-drag, Control-drag or right-drag to pan, and scroll to zoom. Space fits the part in the window. The keys 0, 1, 2 and 3 give the isometric, front, top and right views.
- Section cuts the view with a plane to show the inside. The part is unchanged. Each cut face is filled in the flat color of the part.
- Measure (M) reports distances, sizes and angles between faces, edges and corners.
- Orient lays the part on a chosen flat face, centered over the origin.
- Render shows the finished part with no edge lines, in the look of the chosen material and finish, over a soft shadow. A clear material such as glass casts a pale shadow. A machined metal shows fine tool marks. Shadow, beside Render, turns the shadow on the ground on and off.
- View > Units switches between millimeters and inches.

## Materials

The menu at the bottom of the left panel sets the material, which gives the mass. A second menu sets the finish (machined, polished, matte, or black anodized) for the Render view.

## Assemblies

File > New Assembly starts an assembly with the part that is open.

- Add Part brings in a part file, a STEP file, or a part that is open in another tab. Shapes and Hardware add ready-made parts. The hardware library holds socket head, button head and countersunk screws, nuts, washers and dowel pins in standard sizes.
- Click a part to select. The parts list on the left scrolls to the part and opens the sub-assembly that holds the part. A list of more than 20 parts has a field at the top to find parts by name; a sub-assembly whose name holds the text is listed whole. Esc clears the field.
- Drag the handle to move the selected part (G) or to turn the part (R), or type a position in the Part Info panel. The panel also gives the size of the part, the volume, the surface area, the material, the mass and the number of placements. The Part Info button in the toolbar hides and shows the panel.
- Mate (A) joins two parts. Click a face on the part that should move, then a face on the other part. Two flat faces come together. Two round faces, such as a hole and a pin, take one center line. The first part of an assembly is fixed. The other parts move to meet the mates.
- Gears, in the Mate panel, links the turns of two parts. Click a round face of one gear (the rim or the bore), then a round face of the other gear. When one gear turns, the other gear turns about the center line of the second face by the ratio. The ratio starts from the sizes of the two faces; for gears, enter the teeth of the first gear over the teeth of the second. Reverse turns both parts the same way, for a belt or a chain. A gear mate holds no part in place: mate each gear to a shaft first.
- In the Hardware panel, Insert seats a screw in a hole with one click and mates the screw there.
- Double-click a part to edit the part in place. Right-click a part and choose Open to edit the part in a tab of its own. The changes go back to the assembly.
- Replace…, in the right-click menu of a part, puts a Mill part or a STEP file of one solid in place of the part, as when a vendor revises a component. Replace All… does so for every placement of the part. Each placement keeps its place, color and mates. A mate face that the new part lacks by name is found again by place and direction; the message says how many were not found.
- Read Materials, in the Parts List panel (or File > Materials from Parts List, or a CSV dropped on the window), gives the parts the materials named in a parts list saved by SolidWorks or another CAD program. The list needs a column of part numbers and a column headed Material. A part takes the row whose part number is the name of the part or begins the name. Material names such as 6061-T6 (SS), AISI 304 or Delrin are found in the library. A family or a grade that the library lacks (Plain Carbon Steel, 1060 Alloy) takes the nearest material. The panel lists these parts for a check. One Undo takes all of the materials back.
- The Explode slider draws the parts apart. Parts List gives each distinct part with count, material and mass. The summary at the foot of the left panel gives the size, the mass and the center of mass of the assembly.
- The Tools menu checks the assembly. Each check lists what it finds in the left panel, and a click on a line shows the two parts. Any change to the assembly clears the list.
  - Check Overlaps (or the K key) lists the pairs of parts that share volume.
  - Check Clearance lists the pairs of parts closer than a set distance (1 mm at first; the field at the head of the list changes the distance and checks again). Parts that touch are left out, and so is hardware: a screw stands close to the wall of its hole by design.
  - Check Hole Alignment pairs the holes, pins and screws of the selected parts (of every part, with none selected) with those of the other parts where the two meet, and lists the pairs whose center lines are more than 0.01 mm apart, with the largest distance. Where one move of a part lines up all of its pairs with the other part, the hover tip gives the move.
  - Show Center of Mass marks the center of mass in the view. The center of mass, like the mass, comes from the parts with a material.
- Colors, in the toolbar, sets the colors of the parts. The palettes tell parts apart. A new assembly starts in Metal, a quiet palette for pictures. Stone, Linen, Sage and Dusk are quiet as well: grays with a warm or a cool tint. An assembly saved with no palette chosen opens in Pastel, the earlier default. By kind draws the parts made here as aluminum, hardware as stainless and bought parts as black anodized. Clay draws every part in one gray, to show form. In the Render view a part with no material takes the metal of its kind.
- Bought parts come in two lines at the top of the parts list, after a STEP import or with Find Purchased in the Parts List panel. Hardware holds the many small pieces (screws, nuts, washers, inserts, pins). Purchased parts holds the bought components, such as rails and motors. The eye of Hardware, or View > Show or Hide Hardware (⇧⌘H), hides every piece of hardware at once. A large import arrives with the hardware hidden.
- Mill goes by the name first. Names that say screw, nut, washer, insert or pin, metric threads such as M4 x 12, and ISO and DIN numbers mark hardware. Catalog numbers such as 91251A540, and name prefixes given in the panel (for a company that names bought parts with a prefix of its own), mark a bought part, which is hardware if no larger than 30 mm, or shaped like a screw. Failing the name, a part placed 8 times or more and no larger than 30 mm is hardware, unless the part is one body of a part made of several bodies. The Purchased part and Hardware boxes in the Part Info panel correct a part by hand. Bought parts are left out of the export for 3D printing and are marked in the parts list file.
- A STEP assembly from another program keeps the sub-assemblies of the file as groups in the parts list. The eye and trash buttons of a group hide, show or delete the parts inside together. A part placed more than three times at one level of the list has one line, such as “Insert × 12”, with the same two buttons for the placements on the line. A click on the name of a group selects the sub-assembly as a whole. The panel then sets one material and one finish for the parts inside.

## Files from other programs

File > Open reads three kinds of file from other programs.

- STEP (`.step`, `.stp`). A file with one solid opens as a part. A file with several solids opens as an assembly. An imported solid has no feature list. Features can be added to the solid, and Find Holes makes the round holes editable. A large assembly takes minutes to read: a 370 MB file with 5500 solids took four minutes. A part stored in the file as surfaces, not as a solid, comes in as a surface body: drawn, with no volume or mass. The native kernel first joins surfaces that close into a solid.
- Large STEP files. The desktop app reads a STEP file of 50 MB or more straight from disk, with no limit on size. The geometry of the parts goes to a cache on the computer. A saved assembly holds references to the cached geometry, so the file stays small: the 370 MB file above saves as an assembly of 2 MB that opens again in about one second. On a computer that lacks the geometry, Mill reads the STEP file again, or asks for the new place of a file that moved. A second import of the same STEP file also comes from the cache.
- Very large assemblies. A STEP file that places 20,000 solids or more first lists the top-level sub-assemblies and the heaviest components, with the number of solids in each. A ticked component is left out before anything is placed. Mill keeps the choice for the next import of the same file. In an assembly of 10,000 placed parts or more, the copies of a part placed several times are drawn together, without edge lines.
- DXF and SVG. The outlines of the drawing become one profile, ready to extrude, which suits laser-cut and waterjet parts. Lines, arcs and circles are kept exact. Other curves are fitted with arcs to 0.005 mm. Lengths in a DXF file follow the unit named in the file, and lengths in an SVG file follow the page size.

Files from SolidWorks, Fusion and other CAD programs cannot be opened directly. Export STEP from those programs.

## Saving and exporting

- ⌘S saves a part as a `.mill` file and an assembly as a `.millasm` file. Both are plain JSON. The app asks before the window closes with changes that are not saved to a file.
- File > Save a Copy for Sharing writes one `.millasm` file with the geometry of the parts inside, for an assembly made from a large STEP file. The copy opens on any computer, with no STEP file needed.
- The Export menu, in the menu bar, lists the exports of the part or of the assembly in view. An export that needs a selection, such as the DXF of a face, is grayed out until the selection is made. A part exports as STEP, STL, 3MF, OBJ, GLB or PLY. STEP keeps exact surfaces for other CAD programs and for machine shops. The other five are meshes for printing and display.
- The Export menu also writes DXF: the outline of a selected face, a profile, or a top, front or right view.
- Export > Picture PNG saves the view, trimmed to the part, at a width in pixels set in a small panel. The background is transparent, or a color chosen in the panel with the box Transparent background off. The panel keeps the last choices. With Render on, the picture shows the finished part, and a box in the panel keeps or leaves out the shadow on the ground.
- Export > Movie makes a movie of the model: an orbit (one turn of the camera around the model, from the view in the window), in an assembly an orbit with the parts drawn apart and back together (Orbit + Explode), or a section (the cutting plane sweeping across the model along X, Y or Z). A small panel sets the length in seconds and the background color (white by default). In Orbit + Explode the parts move apart as the camera turns, farthest apart halfway round and back together at the end of the turn. A slider in the panel sets the distance apart, as the Explode slider of the assembly does (60% at first). The zoom holds the parts at their farthest apart. For a section, the panel also sets the side where the cut starts (left or right along X, front or back along Y, top or bottom along Z) and the sweep. Remove starts with the whole model and cuts the model away. Reveal starts with a thin slice and ends with the whole model. The movie is 4K (3840 by 2160 pixels) at 30 frames a second, in an MP4 file (H.264). On a computer with no MP4 encoder the file is WebM. With Render on, the movie shows the finished model. A box in the panel then keeps or leaves out the shadow on the ground. The framing of an assembly leaves out a small part far from the rest, such as a stray piece in a STEP file. A Stop button ends the movie early, without a file.
- Export > Drawing makes a sheet with three views, an isometric view, dimensions, hole callouts and a title block, as PDF or DXF. An assembly drawing adds a parts list with balloons.

## 3D printing

Export > For 3D Printing opens a panel that prepares one part for a printer.

- Printer sets the size of the bed. The list holds the Bambu Lab printers: P1S, P1P, X1 Carbon, X1E, P2S, A1, A1 mini, H2S, H2D and H2C.
- On the bed sets the side of the part that lies on the bed. The first choice needs the least support. The view shows the part as laid on the bed.
- The report compares the size of the part with the bed. The report also gives the area of surface that needs support (drawn in orange), the thinnest wall (thin walls are drawn in blue) and the smallest round hole.
- Hole clearance widens each hole made with the Hole tool, in the exported file only. Printed holes come out smaller than drawn.
- Export, in the 3D Printing panel, writes a 3MF or STL file with a fine mesh on curved faces. Supports, infill and layers are set in the slicer.

The Hole tool has a kind for heat-set inserts, with the hole size for metric threads from M2 to M8 and for inch threads. From an assembly, Export > For 3D Printing lays the parts out on plates in one 3MF file. Hardware from the library is left out.

## Keys

The ? button in the top right corner of the window lists the keys for the tools on screen. The most used keys:

| Where | Key | Action |
| --- | --- | --- |
| Part | S | Profile |
| | E, C | Extrude, cut |
| | F | Fillet the selected edges |
| | H | Hole |
| | P | Push/Pull the selected face |
| | M | Measure |
| Profile | R, T, C, O, L | Rectangle from a corner, rectangle from the center, circle, slot, lines and arcs |
| | D | Dimension |
| | K, U, B | Trim, extend, split |
| | X | Construction line |
| | Enter | Finish |
| Assembly | G, R | Move handle, turn handle |
| | A | Mate |
| | D | One more of the selected part |
| | I | Show the selected part by itself |
| View | Space | Fit |
| | 0, 1, 2, 3 | Isometric, front, top, right |

## The Claude box

The Claude button at the bottom right of the view opens a box for typed requests, such as "start with a 2 inch cube with chamfered edges" or "make the plate 316 stainless". Claude changes the part in one step that Undo reverses. The box is optional and uses the Claude Code sign-in on the computer.

Claude in the box is Claude Code with its tools, the Claude Code settings and MCP servers of the user, and no permission prompts. Claude can search and read the web, run commands, and read and write files on the computer. A request can therefore reach past Mill: "download the STEP file of the Thorlabs TR2 post and add the post", "look up the bore of a 608 bearing and make a housing for the bearing". Files that Claude downloads go to Documents/Mill/Downloads unless the request names another folder. In an assembly Claude adds a downloaded STEP file as one sub-assembly beside the parts there, in one step that Undo reverses. While Claude works, the box shows each step, such as reading a page or running a command, with dots that come and go after the line. Send becomes Stop, which ends the request with nothing applied. A web page can hold text written to mislead Claude, so the box suits work that the user would let Claude Code do unattended.

The box keeps a conversation for each tab, shown above the input. Each answer appears as one short line of what was done, such as "2 parts added; Spacer:1 moved" or "Holes checked: 3 of 4 line up". The arrow at the start of the line opens the full answer. The line of the newest answer ends with Done once Claude has finished. Each request goes to Claude with the last 12 requests and answers, so a request can build on an earlier one ("now three more of those, 30 mm apart"). Claude also gets the current part or assembly, with any change or undo made since. Clear starts a new conversation. The conversation is kept while Mill runs.

In an assembly the box works on the parts: "hide all the hardware", "make the plates 6061 aluminum", "select the bearings in the drive", "how many M3 screws are there". Claude picks parts by name, sub-assembly, bought or made, material and size. Mill applies the change in one step that Undo reverses and works out counts and masses itself. Parts found with a request to select become one set in the panel, for one material and one finish. Claude also adds parts (a ready-made shape, or hardware from the library), copies parts in a row or around a circle (a copy of a whole sub-assembly becomes a sub-assembly of its own), and moves or turns parts: "put a 6 mm plate under the posts", "six copies of this bolt around the flange", "move the motor up 20 mm". Mill places the parts from their boxes, so a part set on top of another touches the top of that part. Claude can also have Mill check the alignment of holes: "do the holes of the lid line up with the base?", "is each screw in a hole?". Mill finds the holes, pins, shafts and screws of the parts from their round faces and pairs each with the nearest parallel one of the other parts. The answer gives the number that line up and the distance by which the others are off. Where one move of a part would line up all of the holes of that part, the answer gives the move. Where some pairs line up and others do not, the two parts space their holes differently, which no move can correct. "This" means the part or the sub-assembly selected in the view or the list. Claude does not mate parts.

Claude also changes the shape of parts in an assembly: "make the plate 8 mm thick", "drill a 6.6 mm hole in the plate under each post", "make Post:2 15 mm shorter". With each request Claude receives the feature list of each part in the frame of the part, and the position and turn of each placement. Claude answers with the new feature list, as in a part tab. Mill builds the changed part before doing anything else. A part that does not build goes back to Claude with the error, for up to three tries in all. A change to a part shows in each placement of the part. A request that names one placement gives that placement a part of its own and leaves the other placements as they were. The actions after a change see the changed part, so an answer can end with a check of the holes. The whole answer is one step that Undo reverses. A part that the user changes while Claude works keeps the change of the user, and the box says so. In a very large assembly Claude receives the feature lists of the selected parts and of the parts that the request names first, then of the others up to a set limit.

## Limits

- The apps are not signed, so each system asks for a confirmation at the first launch.
- A STEP file holds finished surfaces with no feature list. Round holes in an imported solid can be made editable. Other features of an imported solid cannot.
- A face or edge chosen for a feature is found again after a rebuild by name and by geometry. When neither settles the choice, the feature reports an error and asks for a new pick.
- Drawings dimension the features visible in three views. A section is one full cut. Stepped and angled sections are not available.
- The material values were gathered from datasheets. Check an entry before relying on a mass for critical work.
- Mill keeps the parts of large STEP files in the cache until the folder `geometry` in the application data of Mill is deleted (on a Mac, `~/Library/Application Support/Mill/geometry`). The meshes kept for display are trimmed to 4 GB.

## License

Copyright © 2026 Charlie Conroy. Mill is free software under the GNU General Public License, version 3 or any later version. The full text is in [LICENSE](LICENSE). Anyone may use, study, change and share Mill. A changed version that is distributed must carry the same license and come with the source code.

## Acknowledgments

Mill is built on [OpenCASCADE](https://dev.opencascade.org), [replicad](https://replicad.xyz), [three.js](https://threejs.org) and [Electron](https://www.electronjs.org). The app includes the OpenCASCADE libraries, which are distributed under the LGPL 2.1 with the Open CASCADE exception.

Notes on building Mill from source, the tests and the layout of the code are in [DEVELOPING.md](DEVELOPING.md).
