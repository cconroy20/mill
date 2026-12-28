# To-do list

Work planned or under way on Mill, by area. An item leaves the list when the change is on main.

## SolidWorks part import

- Sheet-metal features. Base flanges and the bends made with them read as Mill sheets, and the two test parts with Hole Wizard slots import. Sketched bends on a panel, edge flanges, hems, jogs, miter flanges and corners do not read yet. No part in the corpus holds one, so their records are unknown. Parts of the older record layout (sparkfun and others) now read their parameters, counts included, and the width of a base flange (the D2 that follows the last bend record). The sparkfun sheet-metal part (templates/SOT_PARAMETRIC_TEMPLATEb) now stops at the profile sketch of its base flange, whose entities that layout stores differently and the reader does not find.
- Catalog parts that still fall back to the stored solid. A valve reads through the outside cuts that chamfer the corners of a hex. Sketches placed on a face by a reference that the reader could not group now read, and the valve reads through Cut-Extrude13, Cut-Extrude14 and Boss-Extrude4 (up to a vertex: its depth is the stored point of its walls, with no search) and stops at Revolve1, whose axis does not run along an axis of the profile plane.
