# Audit

Findings of the audit of 12 December 2026, by area. Fourteen agents read the code, ran probes on both kernels and drove the app in a headless browser. An item leaves the list when it is fixed. Line numbers are those of commit 1896e0c.

## Order of work

The wrong values, the lost work, the security items, the interface errors and most of the cleanup are done. Suggested order for the rest:

1. The smaller items.
2. What is left of the missing features.
3. The long units of the cleanup, each when its code next changes.

## Silent omissions and stalls

- WebAssembly memory grows over many rebuilds with objects that wait for the garbage collector, which does not see the memory of the kernel. The edge reads of the engine no longer leave such objects, and the growth over 1,500 rebuilds of a small filleted part fell from 105–376 MB to 105–217 MB with no turn of the event loop (105–151 MB with one, as in the app). Most of what is left comes from the 2D sketch code and the measures of replicad itself. With collection forced, memory stays flat.

## Cleanup

- [src/app.ts](src/app.ts) is down to 3.6k lines, after the tutorials, the inspector, the profile panel, the feature tools, holes, 2D designs, exports, opening files and the Claude box moved to modules of their own. The tabs (~560 lines) and the toolbar, banner and feature list (~700) remain in app.ts.
- Very long units: `AssemblyUI` in [src/asmui.ts](src/asmui.ts) (4,550 lines), `layoutSheet` in [src/drawing.ts:2645](src/drawing.ts#L2645) (2,013), `buildOne` in [src/engine.ts:1336](src/engine.ts#L1336) (923), `FeatureImporter` in [src/sldprt/features.ts](src/sldprt/features.ts) (4,400).
- Undo history and tab sessions exist twice, for parts and assemblies.

## Missing features

The seven features of the audit are in. What is left of them:

1. Pattern: a fillet whose edges run on past the repeated feature is refused; a pattern cannot repeat a pattern.
2. Rib: the rib grows in the sketch plane only, not normal to it. Thin walls and ribs take no splines or text.
3. STEP through XCAF and IGES work on the native kernel only. The WebAssembly kernel would need a custom OpenCASCADE build with `STEPCAFControl_Reader` and the IGES classes.
4. Drawings: an auxiliary view is chosen from a list of the inclined faces (no click on the sheet) and is always a full view. Marks placed by hand do not avoid the dimensions. A hole table covers the through holes of one view.
5. Assemblies: a mirror plane taken from a face stays where the face was when the part moves.
6. Sketch: no equal constraint on ellipse radii; an inserted DXF moves as a set from its panel, not by a drag.

Nice to have: loft guide curves, sweep twist and guide curves, variable-thickness shell, face and full-round fillets, design tables from CSV, collision detection while dragging, surface tools, weldments, FEA.

## Smaller items

- The marker of the active configuration of a SolidWorks part is not read, since none of the test files has more than one configuration. One function now chooses the live partition for the three readers, and `activeConfigMarker` in [src/sldprt/container.ts](src/sldprt/container.ts) is where a reader of the marker goes.
- The native kernel measures the volume of an extruded ellipse with a second loop (a hole) approximately 0.3 percent off; WebAssembly agrees with the exact value to 1e-4, as does native for an ellipse alone ([test/ellipsesketch.test.ts](test/ellipsesketch.test.ts) allows 5e-3).

## Checked and found correct

Sheet-metal flat lengths, hems and jogs; ISO 286 fits; ISO 273 clearances; the screw, nut, washer and counterbore tables; densities, moduli and magnetic flags; printer beds; third-angle view placement; PDF and DXF structure (pdfinfo, ezdxf); the response of the SolidWorks reader to truncated and bit-flipped files; the expression evaluator (no code injection); GPU memory over edits and undos; console errors in the browser runs. The slot callout "4X R" on the sample plate drawing, which reads as a missing value, is the ASME Y14.5 form for a full radius.
