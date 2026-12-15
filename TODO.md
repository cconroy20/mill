# To-do list

Work planned or under way on Mill, by area. An item leaves the list when the change is on main.

## Assembly drawings

Planned, in this order, to start when approved:

1. Flag notes. Numbered triangles beside parts or features in a view, each keyed to a numbered note in the notes block.
2. Item detail sheets. A second sheet with views of one item of the parts list, at a larger scale.
3. Assembly sections. A section view through the assembly, with a separate hatch for each part. Fasteners, pins and shafts cut by the plane are drawn whole.
4. Exploded views. The parts drawn apart along the directions in which they go together, with thin trail lines back to their places. The directions come from the mates and can be changed by hand.

Open:

- The limit of 500 placed parts per drawing, to be set from tests on real assemblies.
- A balloon for a part with no edge in sight (hidden behind other parts, or in the same place as another part). Such a part has a line in the parts list and no balloon.

## Sheet metal

- An option on Corner that extends the two flanges until the corner closes.
- The flat pattern as a view of the multi-sheet drawing, in place of a separate sheet.

## SolidWorks part import

- Imported bodies. A part whose only feature is an imported body holds the geometry in a named Parasolid part. The stored solid of such a part is empty. A written design, waiting for review, reads that geometry as one exact import feature.
- Sheet-metal features. The base flange, the bends and the flat pattern of a SolidWorks sheet-metal part are not read yet. A survey of the records is written and waits for review.
- Helix parts. A spring whose pitch changes fails the point check of 0.005 mm at the change of pitch (0.0057 mm).
- Catalog parts that still fall back to the stored solid. A thumb screw cuts its knurl to an offset from the round face of the head, which Mill does not have. A valve chamfers the corners of a hex with an outside cut and draft, which Mill does not have.
- A lens barrel turned from one sketch stops at a cut whose sketch holds no closed outline.
- Features of the test parts that do not read yet: a slanted wall and a cut that follows the contour of a wall.

## Tests

- The interface tests (test/ui-*.mjs) on the desktop app. They now drive the web version in Chromium with the WebAssembly kernel, a setup no one uses. test/ui.mjs would launch Mill under Electron with the native kernel. Tests that wait for a browser download would answer the save dialog. A few expected values would differ by kernel, as in the unit tests.
