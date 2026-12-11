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
- Helix and thread parts. A drill-point cone under a 60° draft removes no material. A spring whose pitch changes fails the point check of 0.005 mm at the change of pitch.
- Features of the test parts that do not read yet: a slanted wall and a cut that follows the contour of a wall.

## Materials

- The magnetism of each library material, shown in the panels and the parts list. The branch `magnetism` waits for review before the merge.

## Parked

- DWG export.
- Movies with a transparent background.
- A faster 3D view of assemblies with thousands of parts, by drawing the single parts as one batched mesh.
