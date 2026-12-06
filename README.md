# Mill

Mill is a parametric CAD program for the Mac. A part is a list of features (profiles, extrudes, holes, fillets) that remain editable, and an assembly places parts and holds the parts together with mates. The geometry kernel is OpenCASCADE. The document model, rebuild engine, viewer, profile editor and interface were written for Mill.

## Installation

Each release has a download for four platforms.

| Platform | Download |
| --- | --- |
| Mac, Apple silicon | [Mill-mac-arm64.zip](https://github.com/cconroy20/mill/releases/latest/download/Mill-mac-arm64.zip) |
| Mac, Intel | [Mill-mac-x64.zip](https://github.com/cconroy20/mill/releases/latest/download/Mill-mac-x64.zip) |
| Windows | [Mill-windows-x64-setup.exe](https://github.com/cconroy20/mill/releases/latest/download/Mill-windows-x64-setup.exe) |
| Linux | [Mill-linux-x86_64.AppImage](https://github.com/cconroy20/mill/releases/latest/download/Mill-linux-x86_64.AppImage) or [Mill-linux-amd64.deb](https://github.com/cconroy20/mill/releases/latest/download/Mill-linux-amd64.deb) |

The app contains the geometry kernel, and no other software is required. The apps are not signed with a developer certificate, so each system asks for a confirmation at the first launch.

### Mac

1. Open the zip file and drag `Mill.app` to the Applications folder.
2. Open Mill. macOS blocks the first launch. Open System Settings, select Privacy & Security, scroll down to the message that names Mill, and click Open Anyway. Later launches need no extra step.

Step 2 can also be done in Terminal:

```
xattr -dr com.apple.quarantine /Applications/Mill.app
```

### Windows

Run the installer. If Windows shows "Windows protected your PC", click More info and then Run anyway.

### Linux

Install the package, or make the AppImage executable and run the file:

```
sudo apt install ./Mill-linux-amd64.deb
```

```
chmod +x Mill-linux-x86_64.AppImage
./Mill-linux-x86_64.AppImage
```

### Status of the builds

The Mac build for Apple silicon is the build in daily use. The other three are built on GitHub for each release, where the engine tests run on both kernels and the packaged app is started and exercised by a script. These three have had little use on real machines.

The Claude box, which changes a part from a typed description, is optional and uses the Claude Code sign-in on the computer.

## Parts

- Profiles on a base plane or on a flat face: rectangles, circles, slots, and outlines of lines and arcs, with dimensions and constraints kept by a solver.
- Features: extrude and cut, revolve, loft, sweep, fillet, chamfer, shell, hole (simple, counterbored, countersunk and tapped, in metric and inch sizes), linear and circular pattern, mirror, push/pull of a face, and orient.
- A library of ready-made shapes (block, cylinder, tube, sphere and others).
- Named parameters. A number field accepts an expression with parameter names, units and functions, and the part follows when a parameter changes.
- An edit to an early feature rebuilds the later features. Features can be reordered, and a rollback bar shows the part as of any step.
- Volume, surface area, and mass from a library of materials, each with a cited source.
- A section view, a measure tool, and a quick render that draws each part in the look of the chosen material and finish.

## Assemblies

- Parts are placed, moved and turned with a handle or by typed numbers.
- Mates hold two flat faces together, parallel or at an angle, put two round faces on one center line, or rest a round face on a flat face.
- A hardware library (socket head, button head and countersunk screws, nuts, washers and dowel pins) with dimensions from the ISO and ASME standards, and a tool that seats a screw in a hole.
- A STEP assembly from another CAD program opens with each solid in place. The sub-assemblies of the file become groups that can be hidden, shown or deleted together.
- An exploded view, an overlap check, a parts list with masses, and color palettes that remain distinguishable with red-green color blindness.

## Files

- Part files (`.mill`) and assembly files (`.millasm`) are JSON.
- Import: STEP for solids and assemblies, and DXF and SVG for flat outlines. The outlines of a drawing become one profile, ready to extrude. Lines, arcs and circles are kept exact, and other curves are fitted with arcs to 0.005 mm.
- Export: STEP, STL, 3MF, OBJ, GLB and PLY, DXF outlines and projections, and a drawing sheet with three views, dimensions and a title block as PDF or DXF.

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

Without the native kernel, Mill uses a WebAssembly build of OpenCASCADE, which is slower and limited to STEP files below 30 MB.

## Tests

```
npm test               # engine tests on the WebAssembly kernel
npm run test:native    # the same tests on the native kernel
npm run test:ui        # interaction and rendering checks in a headless browser
sh scripts/check.sh    # the three sets above, the app build and the desktop tests
```

A push to GitHub runs the type check, the engine tests on both kernels, the packaging and a test of the packaged app on the four platforms (`.github/workflows/build.yml`). A version tag such as `v0.25` also publishes the downloads as a release.

The engine tests compare volumes, areas and centers of mass with closed-form values, check that each solid is valid and each mesh closed, and read exported files back. Several tests can also run on a STEP file from another CAD program. The paths of such files are set in `scripts/local.env`, which is not part of the repository:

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
| `electron/` | The desktop shell: window, menus, file dialogs and the kernel processes. |
| `test/` | Engine tests (`*.test.ts`) and interface tests (`ui-*.mjs`). |

## Limits

- The packaged apps are not signed.
- A STEP file holds finished surfaces with no feature list. Holes in an imported solid can be found from the geometry and made editable. Other features of an imported solid cannot.
- A face or edge chosen for a feature is found again after a rebuild by name and by geometry. When neither settles the choice, the feature reports an error and asks for a new pick.
- Drawings dimension the features visible in three views. A section is one full cut. Stepped and angled sections are not available.
- The material values were gathered from datasheets. Check an entry before relying on a mass for critical work.

## Acknowledgments

Mill is built on [OpenCASCADE](https://dev.opencascade.org), [replicad](https://replicad.xyz), [three.js](https://threejs.org) and [Electron](https://www.electronjs.org). The app includes the OpenCASCADE libraries, which are distributed under the LGPL 2.1 with the Open CASCADE exception.
