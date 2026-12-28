# Notes for developers

These notes cover building Mill from source, the tests, and the layout of the code. The use of the program is described in [README.md](README.md).

## Building from source

On a Mac, the build requires Node.js (version 25 was used in development), and CMake and OpenCASCADE from Homebrew. The workflow file `.github/workflows/build.yml` holds the steps for Linux and Windows.

```
brew install cmake opencascade
git clone https://github.com/cconroy20/mill.git
cd mill
npm install
npm run build:kernel   # the native geometry kernel (C++ on OpenCASCADE)
npm run app            # build Mill and open the desktop app
npm run dist           # package release/mac-arm64/Mill.app
```

`npm run dist` also fetches gmsh, the mesh generator of the analysis, into `native/gmsh` (`scripts/fetch-gmsh.mjs`: one fixed version from gmsh.info, each archive checked against a fixed SHA-256). The packaging step puts that folder in the app as `resources/gmsh`. The build on GitHub fetches gmsh in the same way for each platform.

Without the native kernel, Mill uses a WebAssembly build of OpenCASCADE, which is slower and limited to STEP files below 30 MB. That build has no XCAF reader and no IGES classes. STEP names and structure are then read from the text of the file (`src/stepnames.ts`). IGES import and export are off.

## Tests

```
npm test               # engine tests on the WebAssembly kernel
npm run test:native    # the same tests on the native kernel
npm run test:ui        # interaction and rendering checks in the desktop app
sh scripts/check.sh    # the three sets above, the app build and the desktop tests
```

The interface tests are the `test/ui-*.mjs` files. They drive the desktop app (Electron, native kernel, out of sight, with its own profile folder) loaded from a dev server, and `MILL_APP=<executable>` runs a packaged app instead. The harness answers the save dialog of a test that waits for a download and keeps every other native dialog from appearing. `MILL_UI=web` drives the web version in Chromium with the WebAssembly kernel; a few tests branch on `desktop` where the two differ. `npm run test:ui` runs the files two at a time and lists each failure at the end; `node test/ui-all.mjs mates flow` runs the files whose names contain `mates` or `flow`, and `UI_JOBS` sets the number run at once. The shared setup and helpers are in `test/ui.mjs`.

A push to GitHub runs the type check, the engine tests on both kernels, the packaging and a test of the packaged app on the four platforms (`.github/workflows/build.yml`). A version tag such as `v0.25` also publishes the downloads as a release.

The tests of the analysis (`test/fe.test.ts`) compare the bending and the natural frequencies of a cantilever with beam theory and the temperature of a bar with Fourier's law and the fin equation; the test through gmsh is skipped if gmsh is not installed. The tests of assemblies (`test/feasm.test.ts`) compare ties between meshes that do not match, rigid bodies, springs, a strip of two metals and a rigid mass with rotary inertia on the end of a beam with closed forms, and run five small assemblies through gmsh. The build on GitHub runs those tests with the copy of gmsh that goes into the app. In each packaged app, `test/electron-analyze.mjs` runs an analysis of a part with the app's own copy, and `test/electron-analyze-asm.mjs` runs an analysis of an assembly with a rigid part and a spring; each also finds the lowest modes. With no executable named, the two run the app as built in the folder, with the gmsh that `MILL_GMSH` names. The engine tests compare volumes, areas and centers of mass with closed-form values, check that each solid is valid and each mesh closed, and read exported files back. Several tests can also run on a STEP file from another CAD program. The paths of such files are set in `scripts/local.env`, which is not part of the repository:

```
export MILL_TEST_STEP_ASSEMBLY=/path/to/an/assembly.step
export MILL_TEST_STEP_PART=/path/to/a/part.step
```

## Layout

| Path | Contents |
| --- | --- |
| `src/model.ts`, `src/engine.ts` | The part document and the engine that rebuilds the solid from the feature list. |
| `src/kernel/`, `native/` | The two geometry kernels: OpenCASCADE as WebAssembly, and a native add-on in C++. |
| `src/sketcher.ts`, `src/sketchdims.ts` | The profile editor and the constraint solver. |
| `src/assembly.ts`, `src/mates.ts`, `src/asmui.ts` | Assemblies, the mate solver and the assembly interface. |
| `src/viewer.ts` | The three.js viewport. |
| `src/app.ts` | The part interface: tools, feature list, panels, files and tabs. |
| `src/hardware.ts`, `src/holes.ts`, `src/materials.ts` | Tables of standard hardware, hole sizes and materials, each with the source of the numbers. |
| `src/drawing.ts`, `src/dxf.ts`, `src/pdf.ts`, `src/meshexport.ts` | Drawing sheets and the export formats. |
| `src/printcheck.ts`, `src/printmods.ts`, `src/printbuild.ts` | The checks before a 3D print, the changes for printing (teardrops, chamfers on the bed, holes for inserts, round fits in an assembly) and the build of a part with the changes. |
| `src/scaledmodel.ts`, `src/modelpieces.ts`, `src/modelworker.ts`, `src/modelpool.ts`, `src/modelhelper.ts`, `src/modelhost.ts`, `src/hull.ts`, `src/hullworker.ts`, `src/touch.ts`, `src/lighten.ts`, `src/cutmesh.ts`, `src/skin.ts`, `src/support.ts`, `src/scalebar.ts` | The scaled model of an assembly: the scale, the parts left out, thickened or outlined, the pieces and the way each lies on the bed, the parts kept to join others, the bars across narrow gaps and the rods that tie loose parts to the nearest part, made in a worker; the helpers of that worker on other cores, which make the lighter meshes and share the tests of a large piece (workers in a browser, separate processes in the desktop app); the convex hull, found for the parts of an assembly by workers after the build; the shells that touch or lie inside another, the closest points between two sets of shells, the lighter meshes, and the sections of a piece larger than the bed; the parts hidden inside a piece, found from images of the piece taken from 64 directions; the support of a piece on the bed and the flat slabs that need less; the scale bar. |
| `src/drawviews.ts` | The geometry of the added drawing views: sections on any plane with steps, auxiliary views, breaks. |
| `src/drawturn.ts`, `src/alike.ts` | The position of an imported part on the drawing sheet, and the shape signature that groups parts of the same shape in an assembly drawing. |
| `src/fe.ts`, `src/feheat.ts`, `src/fesolve.ts`, `src/feeigen.ts`, `src/felinks.ts`, `src/fecontact.ts`, `src/fekernel.ts`, `src/gmsh.ts`, `src/feui.ts`, `src/feasmui.ts` | The analysis by finite elements: second-order tetrahedra, the stress and the thermal strain, the mass and the natural frequencies, steady heat conduction, the solver (conjugate gradients with a smoothed-aggregation multigrid), the eigen-solver for the lowest modes (LOBPCG with the multigrid as preconditioner), the ties, rigid bodies and springs of an assembly, the contacts between parts, the study on a separate kernel process, the call to gmsh and the Analyze panels of a part and of an assembly. |
| `src/geomcache.ts`, `electron/shared-copy.cjs` | The geometry cache of the desktop app (parts of large STEP files and meshes for display) and the copy of an assembly for sharing. |
| `electron/` | The desktop shell: window, menus, file dialogs, the kernel processes and the helper processes of the scaled model. |
| `test/` | Engine tests (`*.test.ts`), interface tests (`ui-*.mjs`) and tests of the desktop app (`electron-*.mjs`). |
