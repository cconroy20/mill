# Audit

Findings of the audit of 12 December 2026, by area. Fourteen agents read the code, ran probes on both kernels and drove the app in a headless browser. An item leaves the list when it is fixed. Line numbers are those of commit 1896e0c.

## Order of work

The wrong values, the lost work, the security items, the silent omissions and the interface errors are fixed, as are the first groups of the original order on first use. Suggested order for the rest:

1. Interface usability and the smaller items.
2. Cleanup, then features.

## Silent omissions and stalls

- WebAssembly memory grows over many rebuilds with objects that wait for the garbage collector, which does not see the memory of the kernel. The edge reads of the engine no longer leave such objects, and the growth over 1,500 rebuilds of a small filleted part fell from 105–376 MB to 105–217 MB with no turn of the event loop (105–151 MB with one, as in the app). Most of what is left comes from the 2D sketch code and the measures of replicad itself. With collection forced, memory stays flat.
- Scale. The mate solver now solves each group of mated parts on its own (120 separate pairs: 254 ms before, 6 ms now), but one group of many parts mated together still builds one dense system, with cubic growth.

## Interface usability

- Exports follow three patterns. A file with no choices goes to the save dialog (in the browser, a download and a note). Picture, Movie and Drawing open a menu or a dialog with their choices. Print opens a side panel, since the view shows the bed. Moving Print into a dialog would hide the bed; the present split is a decision for Charlie.

## Cleanup

- [src/app.ts](src/app.ts) (8.5k lines, after the tutorials moved to [src/tours/](src/tours/)) could fall to approximately 3.5k. The inspector (~1,900, with `renderInspectorBody` at 722 lines) becomes a table of per-feature functions; the 2D and drawing code (~1,000), the files, tabs, SolidWorks, vendor and movie code (~1,200) and the Claude box (~280) each move to a module.
- Very long units: `AssemblyUI` in [src/asmui.ts](src/asmui.ts) (4,550 lines), `layoutSheet` in [src/drawing.ts:2645](src/drawing.ts#L2645) (2,013), `buildOne` in [src/engine.ts:1336](src/engine.ts#L1336) (923), `FeatureImporter` in [src/sldprt/features.ts](src/sldprt/features.ts) (4,400).
- The number field is written at least five times (app, asmui, printui, shapesui), with different precision. One shared field is also the place for the parser fixes.
- Undo history and tab sessions exist twice, for parts and assemblies. 35 `localStorage` calls use three parse styles.
- Vector helpers are declared again in approximately 22 files, although [src/model.ts:1051](src/model.ts#L1051) exports them. Point-in-polygon appears in four places. Two DXF readers ([src/outlines.ts:290](src/outlines.ts#L290), [src/dxf.ts:264](src/dxf.ts#L264)).
- Approximately 20 unused exports and a dozen unused locals; `noUnusedLocals` in the CI type check would keep them out.
- Tests: approximately 1,200 lines of setup repeated across the 70 `ui-*.mjs` files; `test:ui` is one 69-file `&&` chain that omits `ui-smoke.mjs`; approximately 30 test files define their own `near` with different tolerances.

## Missing features

Needed for credible mechanical work, most important first. Items already in [TODO.md](TODO.md) are left out.

1. Pattern. Today one source feature (extrude, revolve or hole), linear or circular, along one axis ([src/model.ts:499](src/model.ts#L499)). Missing: a grid, a sketch-driven pattern, and patterns of fillets and chamfers.
2. Threads: cosmetic threads read by the drawing, and modeled threads.
3. Thin extrude of an open profile, and rib.
4. Drawings: sections on any plane, offset sections, auxiliary and break views; surface-finish symbols; user-placed datums and GD&T; hole tables.
5. Assemblies: component pattern and mirror (today Copy only); limits on the turn of a hinge mate and the slide of a slider mate.
6. STEP import through XCAF for colors, names and hierarchy (now scraped from the text). IGES in and out, which OpenCASCADE provides.
7. Sketch: a DXF placed into a sketch on a face. An ellipse takes no offset and no dimension of its radii; midpoint and concentric take no arc of an outline.
8. An editable part number, vendor and description per part, for the parts list.

Nice to have: loft guide curves, sweep twist and guide curves, variable-thickness shell, face and full-round fillets, design tables from CSV, collision detection while dragging, surface tools, weldments, FEA.

## Smaller items

- With a tolerance block, a value exact to more decimals than its class prints them all (.1875 in the .XXX class, 6.35 in X.X), so the dimension falls in a finer tolerance class than the one chosen. The code does this on purpose; rounding to the class instead is a decision for Charlie ([src/drawing.ts:234](src/drawing.ts#L234)).
- The live configuration of a SolidWorks part is chosen by size, in two different ways, and the active-configuration marker is not read ([src/sldprt/index.ts:108](src/sldprt/index.ts#L108), [src/sldprt/container.ts:323](src/sldprt/container.ts#L323)).
- The native kernel measures the volume of an extruded ellipse with a second loop (a hole) approximately 0.3 percent off; WebAssembly agrees with the exact value to 1e-4, as does native for an ellipse alone ([test/ellipsesketch.test.ts](test/ellipsesketch.test.ts) allows 5e-3).

## Checked and found correct

Sheet-metal flat lengths, hems and jogs; ISO 286 fits; ISO 273 clearances; the screw, nut, washer and counterbore tables; densities, moduli and magnetic flags; printer beds; third-angle view placement; PDF and DXF structure (pdfinfo, ezdxf); the response of the SolidWorks reader to truncated and bit-flipped files; the expression evaluator (no code injection); GPU memory over edits and undos; console errors in the browser runs. The slot callout "4X R" on the sample plate drawing, which reads as a missing value, is the ASME Y14.5 form for a full radius.
