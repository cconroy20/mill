# Mill

Mill is a parametric CAD program for the desktop. A part is built from a list of features (profiles, extrudes, holes, fillets) that each remain editable. An assembly places parts and holds the parts together with mates.

## Installation

Each release has downloads for the Mac with Apple silicon, Windows and Linux.

| Platform | Download |
| --- | --- |
| Mac, Apple silicon | [Mill-mac-arm64.zip](https://github.com/cconroy20/mill/releases/latest/download/Mill-mac-arm64.zip) |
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

The Mac build for Apple silicon is the build in daily use. The other three are built on GitHub for each release, where the engine tests run on both kernels and a script starts and exercises the packaged app. These three have had little use on real machines.

### Logs and crash reports

Each launch writes a log of the start, the kernel and graphics in use, errors and crashes. Mill keeps the logs of the last 10 launches in a folder of its own: `~/Library/Logs/Mill` on a Mac, `%APPDATA%\Mill\logs` on Windows and `~/.config/Mill/logs` on Linux. Window ▸ Show Log Folder opens the folder. Crash reports go in the folder `crashes` inside. The logs name no files, and nothing is sent anywhere. When a launch did not finish starting, the next launch says so. To report a problem, send the newest log with the report.

## A first part

Mill opens with an empty part. File > New Part (or the + beside the tabs) starts another. A new assembly or a file from File > Open takes the place of an empty part in the same tab. File > Reopen Last Session brings back the part or assembly that was open when Mill last quit.

Window > Quick Tutorial goes through the main tools in twenty-one short steps, one tool to a step, on a new part and a new assembly. A card rings the control to use next. Show Me does the step slowly in the app, and a second click plays the step again from the start. A step done by hand also moves the card to the next step.

Window > Make a Part builds a small rocket thruster, 185 mm tall, in thirty steps grouped in nine chapters: the outline, the wall, the flange, the bolt circle, the mount, the feed lines, the name, changes and checks, and the finish. The thruster uses most of the tools of a part: Revolve, a parameter, Shell, Section, Extrude, Push/Pull, Fillet, Chamfer, Hole, Pattern, a reference plane, Loft, Sweep, Mirror, engraved text, the rollback bar, Measure, a material, Render and a drawing. Each card opens with the purpose of the step, above the instructions. Chapters, at the foot of the card, builds the part up to the start of any chapter. The X and Y fields of the points in the panel take the coordinates of the plan, for a part drawn by hand to the exact sizes.

1. Click Profile (key S) and pick one of the three planes.
2. Draw the outline: R for a rectangle from a corner, T for a rectangle from the center, C for a circle, O for a slot, L for lines and arcs, S for a spline through the clicked points (Enter leaves the spline open; a click on the first point closes the spline), W for a line of text. A shape drawn inside another becomes a hole; text cut into a face engraves the letters, and text extruded from a face raises them.
3. Set the sizes by typing a number in the right panel, or press D and click a shape to add a dimension. Number fields accept units and arithmetic, such as `3in` or `25.4*2`. Under the fields of the selected shape, Offset adds a copy larger or smaller all round, Mirror a mirror image in an axis or a clicked line, and Pattern a row of copies or copies around a center.
4. Press Enter to finish the profile.
5. Click Extrude (E) and drag the arrow or type a distance. Dragging away from the part adds material. Dragging into the part cuts. End, in the panel of a cut, sets where the cut stops: at its distance, through all, up to next, or up to face. Up to next goes through the first material in the way and stops where the cut comes out. Up to face ends the cut on a picked face, flat or curved, extended past the edges of the face. End, in the panel of an add, takes Distance, Up to next, or Up to face. An add up to next grows from its profile until the extrusion meets the part. The profile must lie outside the part, with the part in front of the profile. Holes take the first three choices of a cut. Symmetric in the panel of an extrude gives equal depths to both sides of the profile. Direction 2 gives the other side its own distance: the first distance runs the way the arrow points, and Distance 2 runs the opposite way. Direction 2 needs End set to Distance and excludes Symmetric. On an add, End 2 set to Up to next grows the other side from the profile until the extrusion meets the part, in place of Distance 2. Taper tilts the walls inward by an angle toward the far end, as on a molded part. A negative angle tilts the walls outward. Taper needs End set to Distance and one direction square to the profile. Direction runs the extrusion square to the profile (Normal) or along a straight edge picked in the view (Edge).

Further features follow the same pattern: Hole (H, with simple, counterbored, countersunk and tapped kinds), Fillet (F), Chamfer, Push/Pull (P), and Shapes for ready-made starting solids. Double-click a flat face to draw the next profile on that face. Identify as Hole, in the panel of a cut made from circles, turns the cut into a Hole feature. The hole then takes a screw size, a thread, a counterbore or a countersink like any other hole. Tools > Identify Holes does the same for each cut of circles in the part at once, in one step that Undo takes back. The round holes of an imported solid become Hole features too, as Make Editable does. A cut stays a cut where holes would change the shape of the part. Chamfers, fillets and profiles on the faces of a cut move to the matching faces of the hole. A blind cut becomes a hole with a flat bottom, which keeps the shape of the cut. Unchecking Flat bottom in the Hole panel gives the hole a 118° drill point. A fillet can take its own radius at each vertex of its edges (Radii: Variable). A click on a vertex mark in the view sets the radius there. Transition makes the change between vertices smooth or straight. A chamfer takes an angle as well as a distance. Tools > Draft tilts the selected faces by an angle, as on a molded part. Each face turns about the line where the face meets the neutral plane (a base plane, a reference plane or a flat face). The part narrows along the normal of that plane, or the other way with Flip direction. Tools > Move/Copy shifts the whole part and turns the part about an axis or a reference axis. With Copy checked, the original stays in place. The moved copies join the part, each one step beyond the last.

Revolve turns a profile about Profile X or Profile Y, by a full turn or a set angle. Loft makes one solid through two or more profiles on different planes. Sweep moves a cross-section along a path drawn in another profile. Datum > Helix makes the path of a spring or a thread: it turns about the center of a circle with a pitch, a number of turns, a start angle, a hand and a taper, and a sweep along it carries the cross-section round the axis, so a cut makes a thread in a cylinder. When profiles are missing, Loft and Sweep open a panel that lists the profiles needed. Profile, in that panel, opens the next profile on a plane or a face. Mill builds the feature once the last profile is finished. Pattern repeats the last feature in a row or around an axis. Mirror copies the whole part, or a single feature chosen under Mirror in the panel, to the other side of a plane.

A part can hold more than one body. An add that touches no body starts a new body. An add that touches bodies joins those bodies into one. New body, in the panel of an add, keeps the result apart from the bodies the result meets. Once a part has two or more bodies, the Part panel lists the bodies as Body 1, Body 2 and so on. A double-click renames a body. Bodies, in the panel of a cut or a hole, picks the bodies the cut goes through. Tools > Combine adds one body to another, subtracts one body from another, or keeps the volume common to both. Tools > Delete Bodies removes the picked bodies. Tools > Split Body cuts a body in two along a plane or a face; a curved face is extended past its edges. The two pieces become two bodies. With Mode set to Keep, the picked bodies stay and the other bodies go. A mirror can copy picked bodies in place of the whole part.

Sheet starts a sheet metal part. The lines of a profile are one face of the sheet. Each corner of the lines becomes a bend with the given inner radius; a closed shape makes a flat plate instead. The sheet is a model of flat panels joined by bends. Each bend is a straight line with an angle and an inner radius. The folded solid and the flat pattern both come from that one model, so the flat pattern is exact. A bend of angle θ takes θ (r + K t) of the flat length, where r is the bend radius, t the thickness and K the K-factor. The K-factor starts at 0.44; the value from the shop that bends the part is better.

The sheet tools stand in one Sheet menu in the toolbar. Edge Flange puts a flange on a straight outer edge of the sheet, with an angle, a length and a position (material inside, material outside or bend outside). Where the flange is narrower than its edge, Edge Flange cuts a relief. Miter Flange puts flanges of one angle and length along a chain of straight outer edges that meet at corners. Click the tool, then the edges in any order; at each corner a miter joins the two flanges along the plane that halves the corner. Sketched Bend bends a panel along a line of a profile. Hem folds an edge back on itself, closed (flat) or open (the bend radius is half the gap). Jog offsets the part beyond a line with two bends. Corner joins two edge flanges that meet at a corner: Corner trims the flanges to leave a clearance between their bends and cuts a relief in the panel, a square, a circle or none (a tear).

Sheet Cut cuts or drills the sheet square to its face with the shapes of a profile. A cut that reaches across a bend cuts the flat panels and the bend; the cut is exact for straight-sided shapes and approximate for slanted or round ones. Holes from the Hole tool and Extrude Cuts square to a panel enter the flat at their place; a counterbore or countersink goes in at its through diameter. A later feature that changes the sheet in another way (a slanted cut, a fillet on a sheet face, an Extrude Cut across a bend) makes Flat Pattern and Show Flat refuse with a message that names the feature. Show Flat lays the part flat in the 3D view. Export > Flat Pattern saves the outline, the bend lines and the bend notes as a DXF file, with the holes and cuts included. The Flat Pattern dialog also saves a drawing sheet of the flat as PDF or DXF: the outline, numbered bend lines and a table of the bends (direction up or down, angle, inner radius).

Check, in the Sheet inspector, lists panels that overlap in the flat, flanges that fold into the part, flanges shorter than the shop minimum, holes too close to a bend, holes narrower than the thickness and holes too close to the edge of the sheet. The limits default to Protolabs' published design guidelines. The shortest flange and the least distance from a hole to the bend tangent line are k t + r, with k from the thickness and the material class (aluminum and copper alloys, carbon and galvanized steels, stainless steels); a material outside the classes, or none, takes the largest k of the row. A hole is at least as wide as the sheet is thick. A hole stands at least 1.574 mm from the edge of a sheet up to 0.914 mm thick, or 3.175 mm from the edge of a thicker one. Each limit can be set in the Sheet inspector in place of the default.

Datum makes reference planes (offset from a plane or face, or turned about an edge) and reference axes (along a straight edge, through the center of a round edge, or where two planes cross). A profile can sit on a reference plane, Mirror can cross one, and Pattern can repeat along or around a reference axis.

## Changes to a part

- Click a face to open the feature that made the face, with the numbers ready to edit. A change to an early feature rebuilds the later features.
- Drag a feature in the left list to reorder. Drag the bar below the list upward to see the part as of an earlier step.
- Right-click a feature for Edit, Edit Profile, Rename, Roll Back, Suppress and Delete.
- View > Parameters holds named values, such as `t = 6`. Number fields accept a name or an expression (`2 * t + 1`), and the part follows when the value changes.
- Configurations, under the parameters, keep named sets of parameter values and suppressed features, such as a short and a long version of a bracket. The list under the part name switches between them, and each placement in an assembly can use its own.
- ⌘Z and ⇧⌘Z undo and redo. On Windows and Linux, Ctrl takes the place of ⌘ throughout.

## Views

- Drag to orbit, Shift-drag, Control-drag or right-drag to pan, and scroll to zoom. A drag that starts on the part turns the view about the point under the pointer; a drag that starts off the part turns the view about the middle of the window. Space fits the part in the window. The keys 0, 1, 2 and 3 give the isometric, front, top and right views.
- Section cuts the view with a plane to show the inside. The part is unchanged.
- Measure (M) reports distances, sizes and angles between faces, edges and corners.
- Orient lays the part on a chosen flat face.
- Render shows the finished part in the look of the chosen material and finish, over a soft shadow that the Shadow button turns on and off.
- View > Units switches between millimeters and inches.
- The arrow at the top right of the left panel folds the feature list to a small square at the upper left, which gives the view the whole width. A second click opens the list again. Mill keeps the choice for the next session.

## Materials

The menu at the bottom of the left panel sets the material, which gives the mass. A second menu sets the finish (machined, polished, matte, or black anodized) for the Render view.

## Assemblies

File > New Assembly starts an assembly with the part that is open.

- Add Part brings in a part file, a STEP file, or a part open in another tab. Add Part > By part number takes a McMaster-Carr or Thorlabs part number and opens the vendor's page of the part in a separate window. A STEP file downloaded there, or a zip file that holds one, comes into the assembly and stays in Documents/Mill/Downloads. In a browser the page opens in a new tab. The downloaded file then comes in with Add Part > From a file. Shapes and Hardware add ready-made parts. The hardware library holds screws, nuts, washers and dowel pins in standard sizes; Insert seats a screw in a hole with one click and mates the screw there.
- Drag the handle to move the selected part (G) or to turn the part (R), or type a position in the Part Info panel. The panel also gives the size, volume, surface area, material and mass of the part.
- Mate (A) joins two parts. Click a face on the part that should move, then a face on the other part. Two flat faces come together. Two round faces take one center line. A pin and one round end of a slot make a slot mate, which lets the pin slide from one end of the slot to the other. Limits gives a flat or angle mate a Min and a Max in place of one value, for a slide or a hinge with stops. The first part of an assembly is fixed.
- Gears, in the Mate panel, links the turns of two parts by a ratio set from the tooth counts; Reverse turns both parts the same way, for a belt or a chain. A gear mate holds no part in place, so each gear needs a mate to a shaft first.
- Double-click a part to edit the part in place, or right-click and choose Open to edit the part in a separate tab.
- Replace… and Replace All… put a Mill part or a one-solid STEP file in place of a part. Each placement keeps the position, color and mates.
- Read Materials, in the Parts List panel (or File > Materials from Parts List, or a CSV dropped on the window), assigns materials from a parts list saved by SolidWorks or another CAD program. The list needs a column of part numbers and a column headed Material.
- The Explode slider draws the parts apart. Parts List gives each distinct part with count, material and mass. The summary below the list gives the size, mass and center of mass of the assembly.
- The Tools menu checks the assembly, and a click on a result shows the parts involved:
  - Check Overlaps (or K) lists the pairs of parts that share volume.
  - Check Clearance lists the pairs closer than a set distance (1 mm at first). Touching parts and hardware are left out.
  - Check Hole Alignment pairs the holes, pins and screws of neighboring parts and lists the pairs whose center lines differ by more than 0.01 mm.
  - Show Center of Mass marks the center of mass in the view.
  - Match Holes (also in the right-click menu of a part) gives the selected part holes wherever the holes, pins and screws of a neighboring part meet a flat face of the part: clearance holes over tapped holes, tapped holes under clearance holes. This suits an adapter plate.
- Colors, in the toolbar, sets a palette for telling parts apart: Metal (the default), By kind, or Clay.
- Hardware and bought parts are found after a STEP import (or with Find Purchased) and listed at the top of the parts list. ⇧⌘H hides all hardware.
- A STEP assembly keeps the sub-assemblies as groups in the parts list.
- Faint draws parts or sub-assemblies as ghosts, so that the part being worked on shows its place among the others. Right-click a row for Faint (Show when it is faint already) and Faint Others, Option-click the eye to toggle Faint for a row, and right-click empty space in the list for Show All. A click in the view passes through a faint part; select it from the list. Faint parts stay in the assembly for the parts list, the mass, the checks, the exports and the drawings.
- Cmd-click (Ctrl-click on Windows and Linux) adds a row of the parts list to the selection or takes it out, and Shift-click selects a range. Parts and sub-assemblies can be mixed. Right-click > Make Sub-assembly (or the button in the panel) puts the selected rows under a new sub-assembly, inside the one they share, else at the top. Dissolve (the panel, or right-click on the row) moves the contents of a sub-assembly up one level and removes it. Drag a row onto a sub-assembly to move it in, or onto the assembly name to move it to the top.
- G and R move and turn a selected sub-assembly, or several selected rows, as one unit. Mates between its parts hold, and mates to other parts pull those parts along.
- The Claude box can group parts under a new sub-assembly and dissolve a sub-assembly.

## 2D designs

File > New 2D Design opens a drawing board for work that exists only in two dimensions: laser-cut plates, masks, panels and layouts. The board is the Profile editor on the XY plane, seen from above, so the Profile tools, keys, dimensions, constraints, Offset, Mirror and Pattern work as they do in a part. The view pans and zooms and does not turn. Nothing needs finishing: each change is kept at once, and Undo steps back through the whole session of the tab, switches of tabs included.

- Layers. The panel at the left lists the layers, each with a color, a name, an eye and a lock. A click on a row makes the layer current, and new shapes go to the current layer. A double-click renames the layer. Add Layer adds one after the others. Move Selection puts the picked shape on the current layer, and the Layer field of a picked shape does the same. A hidden layer is not drawn, exported or made into a part. A locked layer is drawn, and its shapes cannot be picked. Deleting a layer moves its shapes to the layer before it.
- Files. A design saves as a `.mill` file, written as plain JSON with the format `mill-2d`. File > Open, Open Recent and Reopen Last Session work as for parts. File > Open DXF as 2D Design reads a DXF file with its layers kept (name, color, shown or frozen, locked). Shapes join within a layer and never across layers. A DXF file opened while a 2D design is in view opens the same way. In other cases, File > Open of a DXF file still adds the outlines to the part in view as one profile.
- Export. Export > DXF writes one DXF layer for each layer, in millimeters. Export > SVG writes one group for each layer, in the color of the layer. Export > PDF asks for a sheet (ANSI A to D, ISO A4 to A1) and a scale, or Fit for the largest standard scale at which the design fits. The page has the border and the title block of a drawing sheet of a part, with the name, scale, date, size, drawn by, drawing number and revision. The choices are kept in the file. Construction shapes are not exported.
- Hatch. Hatch, in the bar of the editor, fills the picked closed shape with lines or crossed lines at a spacing and an angle. The region is the shape less the shapes inside it. The hatch is kept in the file. The editor draws it in the color of the layer. DXF, SVG and PDF carry it on a layer named HATCH.
- Dimensions on the sheet. The PDF and Export > Sheet DXF draw the distance and angle dimensions of the design in the style of a drawing sheet: arrowheads, 4.2 mm text set horizontal in a break of the dimension line, and thin extension lines. Driven dimensions appear in parentheses. The Callout field of a circle, a slot or a rounded rectangle adds a leader with Ø or R. The Dimensions check box of the PDF panel turns them off. The DXF export for cutting has no dimensions. Radius and diameter callouts exist for circles, slots and the corners of rounded rectangles only, not for arcs of an outline.
- Make Part. Make Part, in the bar of the editor (and Tools > Make Part), opens a new tab with a part: the closed shapes of the visible layers extruded to the thickness asked for, with the shapes inside them cut out as holes. Open chains stay out. The design stays open in its own tab.

## Files from other programs

File > Open reads five kinds of file.

- STEP (`.step`, `.stp`). A file with one solid opens as a part, and a file with several solids opens as an assembly. An imported solid has no feature list, but features can be added. Find Holes makes round holes editable. File > Identify Holes on Import does so for the round holes as a STEP file opens as a part of its own. A solid of more than 150 faces keeps its holes on opening, as do the holes left after eight seconds. The note on opening counts those holes. Tools > Identify Holes converts the rest. A part stored as surfaces comes in as a surface body, drawn with no volume or mass.
- Large STEP files. The desktop app reads a STEP file of 50 MB or more straight from disk, with no limit on size. The geometry goes to a cache on the computer, so a saved assembly stays small: a 370 MB file with 5500 solids saves as 2 MB and reopens in about one second. A STEP file that places 20,000 solids or more first lists the top-level sub-assemblies and the heaviest components, with a choice of components to leave out.
- DXF and SVG. The outlines of the drawing become one profile, ready to extrude, which suits laser-cut and waterjet parts. Lines, arcs, circles and DXF splines are kept exact, and other curves are fitted with arcs to 0.005 mm.
- SolidWorks parts (`.sldprt`, from SolidWorks 2015 and later). Mill reads the feature list of the part (profiles, extrudes, cuts, thin cuts, revolves, ribs, Hole Wizard holes, fillets, chamfers, drafts, shells, Move Face, Body-Move/Copy, mirrors, linear patterns in one direction, parts of several bodies and Delete/Keep Bodies) and builds the part again from those features. SolidWorks also keeps the finished solid inside the part file. When the features rebuild that solid, the part opens with its features, which can be edited like features made in Mill. File > Identify Holes on Import (on by default) makes cuts of circles into Hole features as the part opens, as Tools > Identify Holes does. A part that opens as the finished solid has its round holes made into Hole features. Suppressed features stay suppressed. Otherwise Mill opens the finished solid as an imported part with no feature list. A note names the feature where the rebuild stopped. In the imported solid, planes, cylinders, cones, spheres, tori and spline surfaces come in exact. Fillets and the curves where two curved faces meet come in as close spline fits, as a note on opening says. Surface bodies are left out. A part file can also be added to an assembly or put in place of a part there, as the finished solid. SolidWorks drawings cannot be opened.
- SolidWorks assemblies (`.sldasm`, from SolidWorks 2015 and later). An assembly file holds no shapes of its parts. Each component names a part file by the path the file had on the computer where the assembly was saved. The desktop app looks for the part files by name in the folder of the assembly and the folders inside, without regard to case or to how accented letters are written. In a browser, choose the assembly and its part files together. Mill reads each part file once: as features where the features rebuild the part, otherwise as the finished solid. File > Identify Holes on Import makes holes of the cuts in these parts too. Each copy of a part goes where SolidWorks placed the copy. Sub-assemblies become sub-assemblies of the Mill assembly. Suppressed components are left out. Hidden components come in hidden. A note on opening names the part files that were not found. A part that the assembly uses in more than one configuration (screws of several lengths, say) comes in as saved in the part file, which the note also names. Mates are not read yet.

A part opened from a STEP or SolidWorks file is laid on the flat footing that is hardest to tip over, with the long side along X. A part on feet stands on the feet. An Orient feature at the end of the feature list makes the turn and can be edited or deleted. A part that already rests on its bottom keeps the position given in the file, as does a STEP file added to the part in view.

Files from Fusion and other CAD programs cannot be opened directly. Export STEP from those programs.

## Saving and exporting

- ⌘S saves a part as a `.mill` file and an assembly as a `.millasm` file. Both are plain JSON.
- File > Save a Copy for Sharing writes one `.millasm` file with the geometry inside, for an assembly made from a large STEP file. The copy opens on any computer with no STEP file needed.
- The Export menu lists the exports of the part or assembly in view. A part exports as STEP (exact surfaces, for other CAD programs and machine shops), or as STL, 3MF, OBJ, GLB or PLY meshes. DXF exports the outline of a selected face, a profile, or a top, front or right view.
- Export > Picture PNG saves the view at a chosen width, with a transparent or colored background.
- Export > Movie makes a 4K MP4 movie (WebM where no MP4 encoder exists) at 30 frames a second. The choices are an orbit, an orbit with the parts drawn apart and back together (Orbit + Explode), and a section sweeping across the model along X, Y or Z, either removing or revealing material. Stop ends the movie early with no file.
- Export > Drawing makes a PDF or DXF sheet with three views, an isometric view, dimensions, hole callouts and a title block. Text is set in capitals at least 3 mm high (ASME Y14.2). Hole callouts use the ASME symbols for counterbore (⌴), countersink (⌵) and depth (↧). Positions are ordinate dimensions from the lower left corner of each view: a value at the end of each extension line, with a count where several features share one ("4X 30.0"). The overall size is the last ordinate of its set. Ordinates too close for their values spread apart on jogged extension lines. Baseline, under Positions, gives linear dimensions from the same corner. A slot or a pad with round ends is located by its center and sized by one length and one width for each size ("6X 25.0", "6X 20.0"). Its ends are called out "R", the width giving their radius. Three or more holes equally spaced round a circle form a bolt circle: a center line circle with its diameter, a radial center line through each hole, and the angle between two neighbors ("6X 60°"). A sloped face seen edge-on in a view gets an angle. The two sides of a V groove take the angle between them, with a count for the grooves that repeat ("11X 45.0°"), as do two sides that meet in a ridge. Any other sloped face takes its angle from the nearer edge of the view. Mirrored faces share one angle ("2X 30.0°"). Faces at 45° take a chamfer callout, except for the sides of a 90° groove. A groove square to an edge of the view also takes half its angle, from its center line ("22.5°"). Grooves too narrow on the sheet for their angles get a detail view of one groove at a round scale, lettered after the details added by hand. The angles stand in the detail, with the number of grooves under its label ("11 PLACES"). The detail moves under Edit layout like the others; hiding it (click its label) puts the angles back in the view. Ordinates place a groove or ridge by its apex: the center on the side the groove opens toward, and the depth beside the view. Any other sloped face is placed by one end. A profile sloped in more than eight directions, such as a star, gets no angles or positions face by face. On a round part the diameter of the outline gives both overall sizes. Circles about the center of the outline need no position. A new drawing of a plate or a ring starts with one edge view: the right view of a part lying flat (the top view of one standing on edge) starts off when the check finds nothing missing without that view. The isometric view is shaded in the colors of the 3D view, under its lines, in the preview and the PDF; the DXF has the lines only. Left, Back and Bottom add the views from those sides (third-angle: the left view left of the front view, the back view right of the right view, the bottom view under the front view); all three start off. A face or hole is dimensioned in a view that draws the feature with solid lines before one that draws the feature dashed, so a hole drilled into the back or bottom face gets its callout and position in that view once the view is on. Click a dimension in the preview to hide it or to give it a tolerance, limits or an ISO fit class (H7, g6 and others, from ISO 286 for sizes up to 500 mm). A diameter callout can name a thread, which is drawn as a thin three-quarter circle; tapped holes get one on their own. Add detail view, then a click on a view, draws a circle of that view again two to ten times larger. The letter of a detail stands beside its circle, or on a short leader where lines and labels crowd the circle. Drag a dimension line, a callout or a note to a new place. Under Edit layout the views and detail views move in place of the dimensions. A dragged view moves by itself and snaps into line when dropped close to the row of the front view or the column of the top view; Shift moves all the projected views together. The sheet takes the largest standard scale at which the views fit (from 20:1 down to 1:20, in steps of at most 1.5 times), so the views fill most of the sheet. The projected views share that one scale. A view whose positions crowd at that scale, with six or more ordinates of one side on jogged extension lines, is drawn apart at a larger standard scale, 1.5 to four times that of the sheet. The enlarged view stands out of projection in the clear space nearest its place, under its name and scale (TOP VIEW, SCALE 6:1). Where no space is clear, the view stays in projection. The isometric view then takes the clear space nearest its corner. Under Views, Scale of each view gives such a view a scale by hand, or the sheet scale to keep the view in projection. Under Edit layout an enlarged view moves by itself. A drag on a corner of an enlarged view sets the scale of that view alone. A drag on a corner of any other projected view sets a new standard scale for the sheet, at which the views in projection are drawn. The slider under the Scale menu sets any scale between the standard ones, such as 1:1.7 or 2.4:1. A drag on a corner of the isometric view resizes that view alone. A detail view resizes in steps of two to ten times. Reset layout puts back everything moved or resized by hand, except the scale of the sheet. The wheel and the + and − buttons zoom the preview, and a drag on bare sheet pans the zoomed sheet. Add note puts a note in free space near the lower left corner. The title block takes a material (the part's own unless another is picked) and a quantity. In a new drawing the title block lists a tolerance for each number of decimals (X ±1, X.X ±0.2, X.XX ±0.13, X.XXX ±0.050, angles ±0.5°). Values keep their trailing zeros to show their class: 25.0 takes ±0.2 and 12.50 takes ±0.13. Decimal places sets the class of the sheet. A value that needs more decimals keeps the extra digits (6.35 in the X.X class). A dimension clicked in the preview can take another class. A toleranced size takes the decimals of the limits (80.00 ±0.05); a size with a fit class is written plainly (Ø12 H7). Tolerances > One note gives a single general tolerance instead, with trailing zeros dropped; drawings saved by earlier versions keep their note. Zones run around the border, the columns numbered from 1 at the right and the rows lettered from A at the bottom. The general notes stand numbered under NOTES, UNLESS OTHERWISE SPECIFIED in the lower left corner, or above the title block when the views fill that corner. A new drawing starts with two notes: ASME Y14.5-2018 and the units. The units note changes with the Units setting. Add revision adds a line to the revision block in the upper right corner, lettered in turn without I, O, Q, S, X and Z. The title block shows the latest revision and the number of the sheet (SHEET 1 OF 2). A new drawing of a part uses geometric tolerancing (ASME Y14.5). The largest flat face at the low end of an axis is datum A. B and C are the faces at the low ends of the other two axes, the larger first; the positions run from these faces. A turned part takes the end face as A and the outline as B. A datum face carries a datum feature symbol under a frame of flatness (A) or perpendicularity (B and C), 0.13 mm by default. Where the frame finds no clear place, the symbol stands by itself. A hole located from the datums gets a position frame under the callout (⌖ Ø0.25 Ⓜ A B C). The positions of such holes, the diameter and angle of a bolt circle, and the angles and positions of sloped faces are basic dimensions, in boxes. The general notes end with the profile of all surfaces (⌓ 0.25 to the datums). Geometric tolerancing under Dimensions turns off the datums, frames, boxes and profile note; three fields under the setting give the tolerances. Drawings saved by earlier versions keep geometric tolerancing off. Add sheet gives the drawing another sheet of the same size and scale, up to four. The projected views spread over the sheets in the arrangement that allows the largest scale. Views in projection with the front view stay on the sheet of the front view where the scale allows. The isometric view goes on the sheet with the most free room. The first sheet keeps a projected view, the general notes, the revision block and the full title block. A later sheet has a short title block with the part, the drawing number, the revision, the size, the scale and the sheet number (SHEET 2 OF 2). A view on a sheet without the front view carries its name under its dimensions (TOP VIEW). A section view carries its name under the view in the same way (SECTION A-A). When a section or detail view stands on another sheet than its cutting line or circle, each end names the sheet and zone of the other (ASME Y14.3): SEE SHEET 2, ZONE B3 by the letters, and FROM SHEET 1, ZONE C4 under the name of the view. Tabs over the preview switch between the sheets. Under Views, a menu for each view puts the view on a sheet or leaves the choice to the layout (Auto); detail views and notes have the same menu. Remove sheet takes away the last sheet; the views put there go back to the other sheets. The PDF has one page for each sheet; the DXF sets the sheets side by side. Check lists each hole, boss, rounded edge, chamfer, flat face and sloped face of the part that the sheet does not call out, locate or give an angle, with a button that closes the gap: Turn On Back, Show for a hidden dimension, Turn On Section, Add Detail (a detail view twice the size about a hole or boss), a larger sheet at the same scale or Add Sheet. An item that none of these closes says what to try by hand. While the list is open, the check runs again after every change. Faces sloped to all three axes, the faces of a profile sloped many ways and curved faces of other kinds are counted but not checked. The drawing is saved in the part file, and all changes made in one opening of the dialog form one undo step.
- Export > Drawing of an assembly opens the same dialog. A new assembly drawing has one isometric view, drawn at the scale of the sheet and as large as the sheet allows. The view is placed by its outline, so the empty corners of its box may reach over the parts list. Each part in sight has a balloon with its item number, on a leader that ends in an arrowhead on an edge of the part, as near the outline of the view as the part allows. A part hidden behind others has none. A part placed more than once has its count beside the balloon ("6X"). The parts list stands above the title block, with the columns ITEM, PART NUMBER, DESCRIPTION, MATERIAL and QTY; a long entry goes on two lines. The part number is the drawing number of the part, or a catalog number in its name (91292A112). Parts list, in the dialog, sets the part number and the description of each item by hand. Projected views turned on give only the overall sizes, in parentheses as reference dimensions, since each part has a drawing of its own. The title block gives the mass of the assembly when each part has a material. A balloon can be dragged to a new place, or clicked and hidden. Each sub-assembly takes one line of the parts list under its name, with one balloon; sub-assemblies with the same name and the same parts share a line and a count. Parts of sub-assemblies on lines of their own, under Parts list, puts the parts of each sub-assembly in the place of its line. Drawing… in the menu of a sub-assembly opens the drawing of that sub-assembly, with its own parts list and balloons; the settings of that drawing are saved with the sub-assembly. A drawing takes at most 500 placed parts, so a top-level assembly of thousands of parts is drawn one sub-assembly at a time. The hidden lines of an assembly are found on a fine mesh of its parts, many times faster than on the exact surfaces. Changes in the dialog redraw at once. The drawing is saved in the assembly file. The changes made in one opening of the dialog form one undo step.

## 3D printing

Export > For 3D Printing opens a panel that prepares one part for a printer.

- Printer sets the bed size. The list holds the Bambu Lab printers P1S, P1P, X1 Carbon, X1E, P2S, A1, A1 mini, H2S, H2D and H2C.
- On the bed sets the side of the part that lies on the bed. The first choice needs the least support.
- The report compares the part with the bed and gives the area that needs support (orange), the thinnest wall (blue) and the smallest round hole.
- Hole clearance widens each hole made with the Hole tool, in the exported file only.
- Export writes a 3MF or STL file. Supports, infill and layers are set in the slicer.

The Hole tool has a kind for heat-set inserts, in metric sizes from M2 to M8 and in inch sizes. From an assembly, the same menu lays the parts out on plates in one 3MF file, leaving out library hardware.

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
| Profile | R, T, C, O, W, L, S | Rectangle from a corner, rectangle from the center, circle, slot, text, lines and arcs, spline |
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

The Claude button at the bottom right of the view opens a box for typed requests, such as "start with a 2 inch cube with chamfered edges", "make the plate 316 stainless" or "do the holes of the lid line up with the base?". The box is optional and uses the Claude Code sign-in on the computer. Mill gives Claude a skill of working rules: holes made as Hole features, real part sizes taken from the maker's page, the user's units, and limits for machined parts. The copy that Claude reads is Documents/Mill/Downloads/.claude/skills/mill/SKILL.md. A copy edited by hand is kept as edited.

- In a part, Claude changes the feature list. In an assembly, Claude selects, hides, adds, copies, moves and turns parts, assigns materials, counts and checks hole alignment, and changes the shape of parts. Claude does not mate parts.
- Each request is one step that Undo reverses. A part that fails to build returns to Claude with the error, for up to three tries.
- Each tab keeps a conversation, and each request includes the last 12 requests and answers. Clear starts a new conversation. Stop ends a request with nothing applied.

The box runs Claude Code with its tools, the Claude Code settings and MCP servers of the user, and no permission prompts. Claude can search and read the web, run commands, and read and write files on the computer, so a request can reach past Mill: "download the STEP file of the Thorlabs TR2 post and add the post". Claude works in a folder of Mill's own (on a Mac, ~/Library/Application Support/Mill/Claude). Downloaded files go to that folder unless the request names another. A web page can hold text written to mislead Claude, so the box suits work that the user would let Claude Code do unattended.

## Limits

- The apps are not signed, so each system asks for a confirmation at the first launch.
- A STEP file holds finished surfaces with no feature list. Round holes in an imported solid can be made editable. Other features of an imported solid cannot.
- A face or edge chosen for a feature is found again after a rebuild by name and by geometry. When neither settles the choice, the feature reports an error and asks for a new pick.
- Drawings dimension the features visible in three views. A section is one full cut, and stepped or angled sections are not available. Detail views carry no dimensions of their own.
- The material values were gathered from datasheets. Check an entry before relying on a mass for critical work.
- Mill keeps the parts of large STEP files in the cache until the folder `geometry` in the application data of Mill is deleted (on a Mac, `~/Library/Application Support/Mill/geometry`). The meshes kept for display are trimmed to 4 GB.
- Work planned or under way is listed in [TODO.md](TODO.md).

## License

Copyright © 2026 Charlie Conroy. Mill is free software under the GNU General Public License, version 3 or any later version. The full text is in [LICENSE](LICENSE). Anyone may use, study, change and share Mill. A changed version that is distributed must carry the same license and come with the source code.

## Acknowledgments

Mill is built on [OpenCASCADE](https://dev.opencascade.org), [replicad](https://replicad.xyz), [three.js](https://threejs.org) and [Electron](https://www.electronjs.org). The app includes the OpenCASCADE libraries, which are distributed under the LGPL 2.1 with the Open CASCADE exception. The letters of the Text tool come from the [Inter](https://rsms.me/inter/) typeface, under the SIL Open Font License 1.1 ([fonts/OFL.txt](fonts/OFL.txt)). SolidWorks parts are read with a TypeScript translation of [sldprt2step](https://github.com/BlinkingSun/sldprt2step), under the Apache License 2.0 ([src/sldprt/NOTICE](src/sldprt/NOTICE)). The tests of that reader use SolidWorks parts from the NIST MBE PMI Validation and Conformance Testing project, which are U.S. Government works in the public domain. SolidWorks is a trademark of Dassault Systèmes SolidWorks Corporation. Parasolid is a trademark of Siemens Industry Software Inc.

Notes on building Mill from source, the tests and the layout of the code are in [DEVELOPING.md](DEVELOPING.md).
