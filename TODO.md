# To-do list

Work planned or under way on Mill, by area. An item leaves the list when the change is on main.

## SolidWorks part import

- Sheet-metal features. Base flanges and the bends made with them read as Mill sheets. Hole Wizard slots stop the two test parts that have them (under way), and one of the two also stops at a cut of an open outline. Sketched bends on a panel, edge flanges, hems, jogs, miter flanges and corners do not read yet. No part in the corpus holds one, so their records are unknown. The sparkfun parts store an older record layout that the reader does not read.
- Catalog parts that still fall back to the stored solid. A thumb screw builds feature for feature, with a thread runout cone that matches the stored cone. The check against the stored solid fails on a stored face that OpenCASCADE measures badly. A check against the mesh of the stored solid is under way. A valve chamfers the corners of a hex with an outside cut and draft, which is under way.

## Tests

- The interface tests (test/ui-*.mjs) on the desktop app. They now drive the web version in Chromium with the WebAssembly kernel, a setup no one uses. test/ui.mjs would launch Mill under Electron with the native kernel. Tests that wait for a browser download would answer the save dialog. A few expected values would differ by kernel, as in the unit tests.
