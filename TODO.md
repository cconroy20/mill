# To-do list

Work planned or under way on Mill, by area. An item leaves the list when the change is on main.

## Sheet metal

- An option on Corner that extends the two flanges until the corner closes.
- The flat pattern as a view of the multi-sheet drawing, in place of a separate sheet.

## SolidWorks part import

- Imported bodies. A part whose only feature is an imported body holds the geometry in a named Parasolid part. The stored solid of such a part is empty. A written design, waiting for review, reads that geometry as one exact import feature.
- Sheet-metal features. The base flange, the bends and the flat pattern of a SolidWorks sheet-metal part are not read yet. A survey of the records is written and waits for review.
- Helix parts. A spring whose pitch changes fails the point check of 0.005 mm at the change of pitch (0.0057 mm).
- Catalog parts that still fall back to the stored solid. A thumb screw now builds feature for feature, knurl included, but its thread runout (a cone) lies 0.26 mm from the stored solid. A valve chamfers the corners of a hex with an outside cut and draft, which Mill does not have.
- A lens barrel turned from one sketch stops at a cut whose sketch holds no closed outline.
- Features of the test parts that do not read yet: a slanted wall and a cut that follows the contour of a wall.

## Tests

- The interface tests (test/ui-*.mjs) on the desktop app. They now drive the web version in Chromium with the WebAssembly kernel, a setup no one uses. test/ui.mjs would launch Mill under Electron with the native kernel. Tests that wait for a browser download would answer the save dialog. A few expected values would differ by kernel, as in the unit tests.
