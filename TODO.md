# To-do list

Work planned or under way on Mill, by area. An item leaves the list when the change is on main.

## SolidWorks part import

- Sheet-metal features. Base flanges and the bends made with them read as Mill sheets, and the two test parts with Hole Wizard slots import. Sketched bends on a panel, edge flanges, hems, jogs, miter flanges and corners do not read yet. No part in the corpus holds one, so their records are unknown. Parts of the older record layout (sparkfun and others) now read their parameters, but the sparkfun sheet-metal part stops at its second base flange, whose width that layout stores elsewhere.
- Catalog parts that still fall back to the stored solid. A valve reads through the outside cuts that chamfer the corners of a hex. Sketches placed on a face by a reference that the reader could not group now read, and the valve reads Cut-Extrude13 (three circles cut up to a vertex) and stops later, at Boss-Extrude4, where the search for its depth stalls inside one boolean.

## Tests

- The interface tests (test/ui-*.mjs) on the desktop app. They now drive the web version in Chromium with the WebAssembly kernel, a setup no one uses. test/ui.mjs would launch Mill under Electron with the native kernel. Tests that wait for a browser download would answer the save dialog. A few expected values would differ by kernel, as in the unit tests.
