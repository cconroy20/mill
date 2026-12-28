# To-do list

Work planned or under way on Mill, by area. An item leaves the list when the change is on main.

## SolidWorks part import

- Sheet-metal features. Base flanges and the bends made with them read as Mill sheets, and the two test parts with Hole Wizard slots import. Sketched bends on a panel, edge flanges, hems, jogs, miter flanges and corners do not read yet. No part in the corpus holds one, so their records are unknown. Parts of the older record layout (sparkfun and others) now read their parameters, counts included, and the width of a base flange (the D2 that follows the last bend record). The sparkfun sheet-metal part (templates/SOT_PARAMETRIC_TEMPLATEb) now stops at the profile sketch of its base flange, whose entities that layout stores differently and the reader does not find.
- Catalog parts that still fall back to the stored solid. A valve reads through Chamfer4 (a cut's wall runs on through a later 45 degree chamfer; a start offset can lie across the sketch plane) Cut-Extrude15 and 16 (the two 30 degree chamfers of a hex slab: a drafted cut of a circle that keeps what lies inside the circle, found because the stored solid holds material just inside it) and Mirror1 (about a plane that is not through the origin, by a reference plane); it stops at Helix/Spiral1, "The placement of Sketch19 is not read yet" (volume 19958 mm3 there; the stored final volume, 18914, includes the sweeps, Fillet1 and what follows).
