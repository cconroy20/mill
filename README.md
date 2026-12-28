# Mill

Mill is a parametric CAD program for the desktop.  A part is built from a list of features (profiles, extrudes, holes, fillets). An assembly places parts and holds the parts together with mates.  Mill is in active development and is evolving rapidly.  Use with caution.

Pictures, a movie and the downloads are on the [Mill website](https://cconroy20.github.io/mill/).

![A thruster test stand assembly in the Render view of Mill](docs/images/stand.jpg)

## Key features

- Very large assemblies. An assembly can hold half a million placed parts. A 370 MB STEP file of 5500 solids saves as a 2 MB assembly that reopens in approximately one second.
- Automatic drawings. Export > Drawing picks the fewest views that dimension the whole part and lays out the views at a standard scale, with the dimensions and hole callouts read from the solid. Geometric tolerancing (ASME Y14.5) is added at the tolerances set for the drawing. A check lists the holes, faces and edges that the sheet does not dimension. Assembly drawings have balloons, a parts list with the hardware, sections and exploded views. Parts of the same shape share a line of the parts list, a balloon and a part drawing, even if the file does not link the parts. A drawing of each made part follows the assembly sheets in the same PDF. The assembly's drawing window edits the part drawings too.
- SolidWorks files. Mill opens SolidWorks parts and assemblies from SolidWorks 2015 and later, with no copy of SolidWorks needed. When Mill can rebuild the features of a part, the part opens with a feature list that can be edited.
- Hardware and catalog parts. Add Part places standard screws, nuts, washers and dowel pins, or a McMaster-Carr or Thorlabs part by catalog number. Match Holes drills a part to fit the screws of a neighbor.
- Typed requests to Claude. A box in the window takes requests such as "start with a 2 inch cube with chamfered edges". Undo reverses each request.

## Installation

Each release has downloads for the Mac with Apple silicon, Windows and Linux.

| Platform | Download |
| --- | --- |
| Mac, Apple silicon | [Mill-mac-arm64.zip](https://github.com/cconroy20/mill/releases/latest/download/Mill-mac-arm64.zip) |
| Windows | [Mill-windows-x64-setup.exe](https://github.com/cconroy20/mill/releases/latest/download/Mill-windows-x64-setup.exe) |
| Linux | [Mill-linux-x86_64.AppImage](https://github.com/cconroy20/mill/releases/latest/download/Mill-linux-x86_64.AppImage) or [Mill-linux-amd64.deb](https://github.com/cconroy20/mill/releases/latest/download/Mill-linux-amd64.deb) |

The app contains the geometry kernel. No other software is required. The apps are not signed with a developer certificate, so each system asks for a confirmation at the first launch.

- Mac. Drag `Mill.app` to the Applications folder and open Mill. At the first launch, open System Settings > Privacy & Security and click Open Anyway beside the message that names Mill. The Terminal command `xattr -dr com.apple.quarantine /Applications/Mill.app` does the same.
- Windows. Run the installer. At "Windows protected your PC", click More info, then Run anyway.
- Linux. Run `sudo apt install ./Mill-linux-amd64.deb`, or make the AppImage executable with `chmod +x` and run the file.

Mill > Check for Updates (Window > Check for Updates on Windows and Linux) asks GitHub for the newest release and compares the version number with the copy in use. A newer release opens in the browser. Mill asks only when the menu item is chosen.

The Mac build is the one in daily use. The Windows and Linux builds pass the same tests on GitHub but have had little use on real machines. Each launch writes a log. Window > Show Log Folder opens the folder. In the logs, the kind of a file stands in for the path and name of the file. An error message can quote the name of a feature or a part. The crash reports, in the crashes folder, hold the memory of Mill at the time of a crash and can name files. Mill sends no logs or crash reports anywhere. To report a problem, send the newest log.

## Parts

Mill opens with an empty part. Window > Quick Tutorial goes through the main tools one step at a time. Window > Make a Part builds a small rocket thruster with most of the tools of a part. File > Open Example opens a machined motor bracket or a single-cylinder engine. In the engine, a turn of the crankshaft drives the connecting rod and the piston through hinge mates.

- Profile (S) draws on a plane or a flat face: rectangles, circles, slots, lines, arcs, splines and text, sized with dimensions and constraints. Number fields accept units and arithmetic, such as `3in` or `25.4*2`.
- Extrude (E), Revolve, Loft and Sweep make solids from profiles. Extrude with Thin wall turns a line, an arc, an open chain or a closed shape into a wall or a tube. Rib fills the space between a line and the part. Hole (H), Fillet (F), Chamfer, Draft, Shell, Push/Pull (P), Pattern and Mirror shape the solid further. Thread puts a cosmetic thread on a shaft or in a bore, which the drawing calls out, or cuts the helical groove of the thread.
- A part can hold several bodies, which the Tools menu combines, splits or deletes.
- Sheet starts a sheet metal part with flanges, hems, jogs and corners. Export > Flat Pattern saves the flat outline with the bend lines. The drawing of the part shows the flat pattern as a view, with a note on each bend and the sizes for reference.
- A click on a face opens the feature that made the face. Features can be reordered in the list. The bar below the list rolls the part back to an earlier step.
- View > Parameters holds named values for use in any number field. Configurations keep named sets of values, such as a short and a long version of a bracket.

## Assemblies

File > New Assembly starts an assembly with the part that is open.

- Add Part brings in a part, a STEP file, standard hardware (screws, nuts, washers, dowel pins) or a McMaster-Carr or Thorlabs part by catalog number.
- G moves and R turns the selected part. Mate (A) joins faces of two parts, including slot, gear and limited mates.
- The Parts List gives counts, materials and masses, saves a CSV and gathers parts into sub-assemblies. A second CSV lists the parts by sub-assembly, indented, with the total of each part; copies of a sub-assembly (Rotator 1, Rotator 2) share a line. A part or a sub-assembly can be kept out of the list (a reference part, such as the structure that holds the assembly, or a second position of a moving set). A piece of an item that the model splits into several solids can be listed with the item, whose mass then includes the piece.
- The Tools menu checks overlaps, clearance and hole alignment. Match Holes drills a part to fit the holes and screws of a neighbor.
- Colors sets a palette, or one color for all the parts. Faint draws parts as ghosts. The Explode slider moves the parts outward from the middle of the assembly.

## Materials

The material menu sets the mass of a part. The panel below the menu gives the density, Young's modulus, thermal expansion, thermal conductivity and magnetism. View > Material List narrows the menu to the magnetic or the nonmagnetic materials. The finish menu sets the look in the Render view.

## Analysis

Analyze, beside Measure below the view, finds how far a part bends under a load, how heat spreads through the part and the natural frequencies of the part. The panel groups the setup under supports, loads, probes, heat, material and mesh. A click on a row such as Held faces selects the row. A click on a face in the view then adds the face to the row. A second click removes the face.

- Held, loaded and probed faces set up the stress study. Held faces stay fixed. Loaded faces share a force, set in newtons along x, y and z and spread in proportion to area. Gravity can pull along any axis. Probed faces report a motion and a tilt in arcseconds, from the rigid motion that best fits the motion of the face, with the mean temperature of the face in a heat study.
- The heat section, opened with add, sets up the heat study with faces at a temperature, heated faces and cooled faces. Faces held at a temperature stay at that temperature. Heated faces share a heat input in watts, spread in proportion to area. Cooled faces lose heat to air at a set temperature through a film coefficient, ≈ 5 W/(m²·K) for still air. A check box cools the faces with no role in the heat study as well.
- With held faces, the temperature of a heat study also strains the part. The strain is the thermal expansion times the rise above the temperature at which the part has the shape of the model.
- Young's modulus, the density, the thermal expansion and the thermal conductivity come from the material of the part. Poisson's ratio starts at a typical value for the family of the material. The fields can be changed.

Solve meshes the part with second-order tetrahedra and solves for the temperature, then for the displacement. The view colors the part by the displacement, the von Mises stress or the temperature, on the shape deformed by the factor shown in the panel. The panel gives the largest displacement and stress, the range of temperature, the motion and temperature of each probed face, the force on the held faces and the heat through the faces at a fixed temperature and to the air. The largest element defaults to twice the mean thickness of the part. The mesh menu doubles that size (coarse) or halves the size (fine). A finer mesh gives more accurate stresses and frequencies and takes longer. A size typed in the field for the largest element takes the place of the menu. A small part solves in a few seconds. A plate of 1.2 kg and 3 mm thick took 35 s at 465,000 unknowns.

Natural frequencies, the second button at the top of the panel, switches the study to the modes of the part. Held faces hold the part as in the stress study. Solve finds the lowest modes, six by default. The panel lists the frequency of each mode in hertz with the effective mass of the mode along x, y and z, as a share of the total mass. The sum of the shares along an axis approaches 100% as more modes are found. A click on a mode in the list shows the shape of the mode, moving and colored by the motion. A mode shape has no fixed amplitude, so the panel gives the motion and the tilt of each probed face at a largest motion of 1 µm. The mass comes from the density of the material. Loads, gravity and heat play no role in the modes. A steel bar 200 mm long, held at one end, solves in 3 s.

In an assembly, Analyze studies the parts together. The list of parts in the panel sets the role of each part, as does a click on a part in the view after a click on Elastic, Rigid, Spring or Out:

- Elastic parts are meshed and bend. Elastic parts closer than the distance set in the panel (0.05 mm by default) are bonded. Parts made of a material from the library start as elastic.
- A rigid part moves as one body. The mass comes from the material and the volume, or from the panel. Rigid parts that touch move as one. Bought parts such as a lens or a camera start as rigid.
- A spring joins the parts on the two sides of the spring. The panel sets the stiffness along the line between the two sides and across that line; the default follows from the modulus and the shape of the part. A spring that touches parts on one side only holds that side to the ground. Bought parts of a soft material, such as rubber mounts, start as springs.
- Parts left out play no role. Screws, nuts, washers, cables and connectors start out, as do parts with no material.

The faces of elastic parts take any role. The faces of a rigid part can be held, loaded or probed. A probe on a rigid part gives the motion and the turn of the part. Only the elastic parts conduct heat. In a study of the natural frequencies, each rigid part needs a mass; the rotary inertia of the part follows from the shape. Springs add stiffness and no mass. The setup of the study is saved with the assembly. The file keeps each face as a mate keeps a face, by name or, for an imported part, by the place of the face on the part. The mesh of an assembly is coarser at small holes and fillets than the mesh of one part: the smallest element is a fifth of the largest. A camera hub with 14 elastic parts and four rigid lens sets took 2.5 min at 600,000 unknowns and used 5 GB of memory. The six lowest modes of the same hub took 6 min.

The analysis runs in the desktop app. The app includes a copy of gmsh, a free mesh generator (version 4.15.2). The variable `MILL_GMSH` names another copy of gmsh for Mill to use. Run from source without packaging, Mill uses the copy of gmsh that `brew install gmsh` or the Linux `gmsh` package installs.

## Render view

Shift+R opens the Render view, which draws the parts with reflections, tool marks on machined metal, clear parts as glass and a shadow on the ground. The Render panel at the right sets the material, finish and color of the selected parts; the part keeps the choice. The lighting set-ups are Studio, Soft, Dramatic and Daylight. Sliders turn the light around the part and set the color temperature and the exposure in stops. Save Picture writes the view as a PNG.

## Measure

Measure, below the view, gives the size of a face or an edge and the distance and angle between two of the faces, edges and corners, on a part or on the placed parts of an assembly, from the exact geometry. Ruler lays a ruler between two points, marked off in the length unit. Grid lays a grid with a round spacing on a flat face. Rulers and grids stay in the view until cleared.

## 2D designs

File > New 2D Design opens a board for flat work, such as laser-cut plates, with layers, hatching and export to DXF, SVG and PDF. Make Part extrudes the closed shapes into a part.

## Files

- File > Open reads Mill files, STEP, IGES, DXF, SVG, and SolidWorks parts and assemblies from SolidWorks 2015 on. A SolidWorks part opens with an editable feature list if the features rebuild, and as the finished solid otherwise. Round holes in an imported solid become Hole features. A part opened from another program's file is laid on the ground with an Orient feature, the broad face down and the long side along X. Bought parts of a SolidWorks assembly, named by a catalog number or as a fastener, come in as the finished solid. A STEP assembly read by the native kernel opens with the product names, the structure of the sub-assemblies and the colors of the solids given in the file. The native kernel heals each distinct part of a STEP assembly once after reading the file, several parts at a time. The desktop app reads STEP files of 50 MB or more straight from disk into a geometry cache. IGES files are read and written by the native kernel of the desktop app only.
- ⌘S saves a part as a `.mill` file and an assembly as a `.millasm` file, both plain JSON.
- Export writes STEP, IGES, STL, 3MF, OBJ, GLB, PLY, DXF, PNG and MP4 files. Export > Drawing makes a PDF or DXF drawing sheet with views, dimensions, hole callouts, tolerances and a title block. An assembly drawing adds balloons and a parts list of the parts and the hardware. A long list continues on later sheets. An item of the list can be drawn again, larger, on a separate sheet. A sub-assembly drawn that way gets a separate parts list. A quantity can read AR (as required). The materials of the items can move from the parts list to the general notes. A section through an assembly hatches each part in a separate style and leaves the hardware, pins and shafts along the plane whole. In an exploded isometric view each part moves out along the part's mates, with a thin trail back to the assembled position. The direction and the distance of each item can be set by hand. A drawing takes at most 100 placed parts besides the hardware. A flag note sets the number of a general note in a triangle beside a feature, a dimension or a balloon. The drawings of the made parts follow on pages of their own. A part from a STEP or SolidWorks assembly is drawn as placed in the assembly, turned to square the main faces of the part with the views and to lay the long side level on the sheet. A part with an Orient feature is drawn in the frame the Orient gives. The isometric view stands in the upper right of the sheet. A nearly flat part is drawn in one view, with a small isometric view. A view with more than 12 holes on one side lists the holes in a hole table. Holes that crowd on the sheet get a detail view. An inch drawing gives the dimensions in inches only.
- Reset drawing, in the drawing window, returns the sheet to the layout Mill first chose, after a warning. The title block and the units stay. In an assembly, Reset all does the same for the drawings of the parts.
- Export > For 3D Printing checks a part against the bed of a Bambu Lab printer and writes 3MF or STL. The file holds the part with changes that help the print, each of which can be turned off: a teardrop on a horizontal hole, a 45° chamfer in place of a fillet on the bed, a small chamfer on the other steep edges on the bed, and a hole for a heat-set insert in place of a tapped hole. The view shows the part with the changes; the part itself stays as designed. For an assembly, the panel places the printed parts on plates and loosens each round fit between two parts to a gap of 0.5 mm, by cutting the printed hole larger.
- The same panel prints an assembly as a scaled model, sized to fit the bed or at a scale of 1:N. The model leaves out the hardware, the parts made of surfaces with no solid, and the parts shorter than 2 mm at the scale; the view draws the parts left out faint. A part thinner than 0.8 mm at the scale is thickened to 0.8 mm across the thinnest direction. A sub-assembly narrower than 5 mm at the scale prints as the solid outline of the parts in the sub-assembly. The model prints as one piece, or as one piece for each sub-assembly at the top level. A piece is laid on the side that needs the least volume of support: the space under each surface that leans less than the support angle (30° from the horizontal by default), down to the piece or the bed. A piece larger than the bed is cut into sections that fit, each closed by a flat face at the cut. Hardware and parts too small for the model stay if they join parts that would otherwise print apart. Parts that remain apart across a gap narrower than 0.4 mm at the scale are joined by bars 0.8 mm square, up to 8 for each pair of parts and 5 mm apart. A part that floats free of the piece after these steps is tied to the nearest part by square rods if the gap is shorter than 30 mm at the scale. Each part takes up to 4 rods, at the points closest to the nearest part. The width of a rod is the length of the rod divided by 8, from 1.2 to 3 mm. A part left free prints as a loose piece, unless shorter than 5 mm. The panel can turn off the joining parts, the bars and the rods. With "Skin only", on by default, the parts that cannot be seen from outside the piece are left out; the hidden parts that hold the seen parts together stay, chosen along the paths of least volume. A part counts as seen if the part lies in front in an image of the piece from one of 64 directions, with pixels 0.2 mm across at the scale. A crack narrower than approximately 0.3 mm does not count as an opening. With "Flat slabs", off by default, a piece that needs much support is cut across into two flat slabs, to be glued together after printing. The cut is placed to remove the most support, often just under a ceiling, a lid or a ring. A piece is cut once at most, into two slabs. Each bit printed apart must remove at least 50 cm³ of support. A scale bar prints with the pieces. The bar holds a band marked off in equal parts, the length the band stands for at full size and the scale. That length is the longest round length (1, 2 or 5 times a power of ten) whose band fits in half the width of the bed; the panel sets the share of the bed. The mesh of each part is made lighter while the surface moves less than 0.05 mm at the scale of the model. The export runs on several cores. The desktop app meshes the parts on helper kernels side by side. Helpers, two fewer than the computer's cores and at most 8, make the lighter meshes and share the tests of a large piece. In the desktop app each helper runs as a process with separate memory. In a browser the helpers are workers that share the memory of the window, so a window that already holds a large assembly makes the model without helpers.

The ? button at the top right of the window lists the keys for the tools on screen. Space, or a double click off the part, fits the view. ⌘K opens a command palette that finds a command, view, export or setting by name. Mill > Settings (⌘,) holds the choices kept on the computer. A drag of the inner edge widens the left panel or the inspector. Esc closes what was opened last. On Windows and Linux, Ctrl takes the place of ⌘.

## The Claude box

The Claude button at the bottom right of the view takes typed requests, such as "make the plate 316 stainless" or "do the holes of the lid line up with the base?". The box is optional and uses the Claude Code sign-in on the computer. Undo reverses each request. The box runs Claude Code with no permission prompts, so Claude can search the web, run commands, and read and write files. A web page, or a part or assembly from someone else, can hold text written to mislead Claude. Mill sends the text of the open file to Claude marked as data, which lowers that risk without removing the risk. The box suits work that the user would let Claude Code do unattended.

## Limits

- An imported solid has no feature list. Round holes can be made editable; other features cannot.
- The material values come from datasheets. Check an entry before relying on a mass for critical work.
- The analysis covers static loads with small strains and the natural frequencies of small vibrations with no damping. A held face is fixed in all three directions. The modes leave out the stiffening of a part under load. The stress at a sharp inside corner grows as the mesh gets finer; a fillet gives the corner a finite stress. The heat study is steady, with no radiation, and takes the conductivity as the same in all directions.
- Parts that touch in an assembly are bonded and neither slide nor separate. A bond ties the nodes of one part to the faces of the other. In a heat study a bond acts as a thin contact resistance (≈ 2×10⁻⁷ m²·K/W). Parts that meet along an edge or at a point are not joined. The mass of a rigid part sits at the center of the part's volume; for the modes the mass is spread as in a uniform solid of the part's shape. Rigid parts that touch merge into one body with the mass center of the group, so a camera behind a lens can be a separate rigid part.
- The geometry cache of large STEP files stays on disk until deleted (on a Mac, `~/Library/Application Support/Mill/geometry`).

Planned work is listed in [TODO.md](TODO.md). Building from source and the tests are described in [DEVELOPING.md](DEVELOPING.md).

## License

Copyright © 2026 Charlie Conroy. Mill is free software under the GNU General Public License, version 3 or any later version ([LICENSE](LICENSE)).

## Acknowledgments

Mill is built on [OpenCASCADE](https://dev.opencascade.org), [replicad](https://replicad.xyz), [three.js](https://threejs.org) and [Electron](https://www.electronjs.org). The OpenCASCADE libraries in the app are distributed under the LGPL 2.1 with the Open CASCADE exception. The analysis meshes parts with [gmsh](https://gmsh.info) by C. Geuzaine and J.-F. Remacle, which the app includes as a separate program under the GNU General Public License, version 2 or any later version; the license and the credits of gmsh are in the app's resources (`gmsh/LICENSE.txt`, `gmsh/CREDITS.txt`). The Text tool uses the [Inter](https://rsms.me/inter/) typeface, under the SIL Open Font License 1.1 ([fonts/OFL.txt](fonts/OFL.txt)). SolidWorks parts are read with a TypeScript translation of [sldprt2step](https://github.com/BlinkingSun/sldprt2step), under the Apache License 2.0 ([src/sldprt/NOTICE](src/sldprt/NOTICE)). The tests of that reader use SolidWorks parts from the NIST MBE PMI Validation and Conformance Testing project, which are U.S. Government works in the public domain. SolidWorks is a trademark of Dassault Systèmes SolidWorks Corporation. Parasolid is a trademark of Siemens Industry Software Inc.
