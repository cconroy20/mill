// The steps of the Quick Tutorial: a plate with a pocket and holes, then an assembly with screws.
import { sizeForBore } from "../hardware.ts";
import { ALL_MATERIALS } from "../materials.ts";
import type { PlaneRef } from "../model.ts";
import { frameOf, toLocal } from "../model.ts";
import type { Ref as MeasureRef } from "../measure.ts";
import type { TourStep } from "../tutorial.ts";
import { defaultHole } from "../holes.ts";
import { exitHolePlace, holeFrameOf, startHoles, toolHole } from "../holetools.ts";
import { toggleAssist } from "../assistbox.ts";
import { toolEdgeFeature, toolExtrude } from "../featuretools.ts";
import { renderInspector } from "../inspector.ts";
import { $, activeTab, asm, edit, faceSig, featureById, featureOfFace, features, finishSketch, keepSketchState, measure, native, newAssembly, openDrawing, paramsShown, renderBanner, renderPartInfo, renderStatus, section, sectionRange, selectFeature, setFeatureFromFace, setSection, sketcher, startSketch, state, switchTab, tabs, toggleMeasure, toggleParams, toggleQuickRender, toggleSection, toolSketch, viewer } from "../app.ts";
import { setTourAsm, tourAngle, tourAsm, tourBanner, tourBores, tourBuilt, tourCut, tourDistance, tourDrive, tourExtrude, tourField, tourGlide, tourHole, tourMated, tourPart, tourPieces, tourPlate, tourPoint, tourQuiet, tourRow, tourSeg, tourShape, tourSpot, tourTool, tourTop, tourTurn } from "./index.ts";

export function tourSteps(): TourStep[] {
  let thickStart = 0;
  let changeStart = 0;
  let viewStart = viewer.getView();
  let turned = false;
  let zoomed = false;
  let sectionStart: number | null = null;
  let sectionMoved = false;
  const measured = new Set<string>();
  let sawDrawing = false;
  let sawExplode = false;
  const desktop = !!native;
  return [
    {
      title: "Draw a profile",
      tab: "part",
      done: () => state.mode.kind === "idle" && !!tourExtrude(),
      text() {
        const m = state.mode;
        if (this.done()) return "Mill made a solid from the profile at once. The next step sets the thickness of the extrude.";
        if (m.kind === "pickPlane") return "Click the plane named Top (XY) to draw on that plane.";
        if (m.kind === "sketch") {
          const rect = tourShape("rect");
          if (!rect) return "Press T, or click Center rect, and drag outward from the middle of the grid to draw a rectangle.";
          return rect.w === 80 && rect.h === 50 ? "Click Finish to finish the profile." : "Type 80 in Width and 50 in Height in the panel at the right, then click Finish.";
        }
        return "A part starts from a profile, a flat outline. Click Profile.";
      },
      target() {
        const m = state.mode;
        if (m.kind === "sketch") {
          const rect = tourShape("rect");
          if (!rect) return tourBanner("Center rect");
          return rect.w !== 80 ? tourField("w") : rect.h !== 50 ? tourField("h") : tourBanner("Finish");
        }
        return m.kind === "idle" && !this.done() ? tourTool("Profile") : null;
      },
      async show(kit) {
        tourQuiet();
        await tourPoint(kit, tourTool("Profile"));
        toolSketch();
        kit.point(null);
        await kit.pause(1400);
        startSketch({ kind: "base", name: "XY" });
        await kit.pause(1600);
        await tourPoint(kit, tourBanner("Center rect"));
        sketcher.setTool("crect");
        renderBanner();
        kit.point(null);
        await kit.pause(500);
        await tourGlide(kit, 1800, (t) => {
          sketcher.setState({ profiles: [{ type: "rect", x: 0, y: 0, w: 80 * t, h: 50 * t }], dims: [] });
          sketcher.render();
        });
        keepSketchState();
        renderBanner();
        renderInspector();
        await kit.pause(600);
        await tourPoint(kit, tourField("w"), 1300);
        await tourPoint(kit, tourField("h"), 1300);
        await tourPoint(kit, tourBanner("Finish"), 1300);
        finishSketch(true);
        kit.point(null);
        await tourBuilt();
        await kit.pause(800);
      },
    },
    {
      title: "Set the thickness",
      tab: "part",
      enter: () => (thickStart = tourExtrude()?.distance ?? 0),
      done: () => !!tourExtrude() && tourExtrude()!.distance !== thickStart,
      text() {
        const ex = tourExtrude();
        if (this.done()) return "The plate has the new thickness. Any number in the panel can change again later.";
        if (ex && state.selFeature !== ex.id) return `Click ${ex.name} in the list at the left.`;
        return "Type 10 in Distance and press Enter, or drag the arrow in the view.";
      },
      target() {
        const ex = tourExtrude();
        if (!ex || this.done()) return null;
        return state.selFeature === ex.id ? tourDistance(ex) : tourRow(ex);
      },
      async show(kit) {
        tourQuiet();
        const ex = tourExtrude();
        if (!ex) throw new Error("The part has no extrude yet. Go back a step");
        await tourPoint(kit, tourRow(ex));
        selectFeature(ex.id);
        await kit.pause(700);
        await tourPoint(kit, tourDistance(ex), 1200);
        await tourDrive(kit, ex, ex.distance === 10 ? 12 : 10);
        await kit.pause(800);
      },
    },
    {
      title: "Turn the view",
      tab: "part",
      enter: () => {
        viewStart = viewer.getView();
        turned = false;
      },
      done: () => (turned ||= tourAngle(viewer.getView().dir, viewStart.dir) > 20),
      text() {
        if (this.done()) return "Space fits the part to the view again. The keys 0 to 3 give the standard views.";
        return "Drag in the view to turn the part.";
      },
      target: () => null,
      async show(kit) {
        tourQuiet();
        const v = viewer.getView();
        await kit.pause(500);
        await tourGlide(kit, 6000, (t) => viewer.setView({ ...v, dir: tourTurn(v.dir, v.up, 2 * Math.PI * t) }, false));
        turned = true;
        await kit.pause(500);
      },
    },
    {
      title: "Zoom in and out",
      tab: "part",
      enter: () => {
        viewStart = viewer.getView();
        zoomed = false;
      },
      done: () => (zoomed ||= Math.abs(Math.log(viewer.getView().zoom / viewStart.zoom)) > 0.15),
      text() {
        if (this.done()) return "The zoom follows the pointer, so that the part under the pointer stays in view.";
        return "Scroll in the view to zoom in and out.";
      },
      target: () => null,
      async show(kit) {
        tourQuiet();
        const v = viewer.getView();
        await kit.pause(500);
        await tourGlide(kit, 2200, (t) => viewer.setView({ ...v, zoom: v.zoom * (1 + 0.9 * t) }, false));
        zoomed = true;
        await kit.pause(1200);
        await tourGlide(kit, 2200, (t) => viewer.setView({ ...v, zoom: v.zoom * (1.9 - 0.9 * t) }, false));
        await kit.pause(500);
      },
    },
    {
      title: "Cut through the plate",
      tab: "part",
      done: () => state.mode.kind === "idle" && !!tourCut()?.throughAll,
      text() {
        const m = state.mode;
        const cut = tourCut();
        if (this.done()) return "The cut goes through the plate. An arrow dragged into the part also cuts.";
        if (m.kind === "pickPlane") return "Click the top face of the plate to draw on that face.";
        if (m.kind === "sketch") {
          const circle = tourShape("circle");
          if (!circle) return "Press C, or click Circle, and drag from a point left of the middle to draw a circle.";
          return circle.r === 5 ? "Click Finish to finish the profile." : "Type 10 in Diameter in the panel at the right, then click Finish.";
        }
        if (cut) return state.selFeature === cut.id ? "Choose Through all in the panel, so that the cut goes through the plate." : `Click ${cut.name} in the list at the left, then choose Through all in the panel.`;
        return "Press C to start a cut, then click the top face of the plate to draw on that face.";
      },
      target() {
        const m = state.mode;
        const cut = tourCut();
        if (this.done()) return null;
        if (m.kind === "sketch") {
          const circle = tourShape("circle");
          return circle && circle.r !== 5 ? tourField("d") : tourBanner(circle ? "Finish" : "Circle");
        }
        if (cut && m.kind === "idle") {
          if (state.selFeature !== cut.id) return tourRow(cut);
          return [...document.querySelectorAll("#inspector .seg button")].find((b) => b.textContent === "Through all") ?? null;
        }
        return null;
      },
      async show(kit) {
        tourQuiet();
        const top = tourTop();
        kit.say("The C key starts a cut, which needs a profile on a plane or a flat face.");
        await kit.pause(1600);
        toolExtrude("cut");
        await kit.pause(1400);
        kit.say("A click on the top face of the plate starts a profile on that face.");
        await kit.pause(1400);
        const plane: PlaneRef = { kind: "face", sig: faceSig(top) };
        startSketch(plane, "cut");
        kit.say("");
        await kit.pause(1600);
        const b = state.result!.bbox!;
        const r = Math.min(5, 0.12 * Math.min(b.max[0] - b.min[0], b.max[1] - b.min[1]));
        const [x, y] = toLocal(frameOf(plane, state.result?.frames), tourSpot(-0.25));
        await tourPoint(kit, tourBanner("Circle"));
        sketcher.setTool("circle");
        renderBanner();
        kit.point(null);
        await kit.pause(500);
        await tourGlide(kit, 1500, (t) => {
          sketcher.setState({ profiles: [{ type: "circle", x, y, r: r * t }], dims: [] });
          sketcher.render();
        });
        keepSketchState();
        renderBanner();
        renderInspector();
        await kit.pause(600);
        await tourPoint(kit, tourField("d"), 1300);
        await tourPoint(kit, tourBanner("Finish"), 1300);
        finishSketch(true);
        kit.point(null);
        await tourBuilt();
        const cut = tourCut();
        if (!cut) throw new Error("The cut was not made");
        await kit.pause(1200);
        selectFeature(cut.id);
        await kit.pause(600);
        await tourPoint(kit, [...document.querySelectorAll("#inspector .seg button")].find((b) => b.textContent === "Through all") ?? null, 1300);
        edit(() => (cut.throughAll = true));
        renderInspector();
        await tourBuilt();
        await kit.pause(900);
      },
    },
    {
      title: "Add a counterbored hole",
      tab: "part",
      done: () => state.mode.kind === "idle" && !!tourHole()?.positions.length,
      text() {
        const m = state.mode;
        if (this.done()) return "The hole keeps a standard size. The panel changes the size, the kind and the fit at any time.";
        if (m.kind === "holePick") return "Click the top face of the plate.";
        if (m.kind === "holePlace") {
          const f = featureById(m.id);
          if (f?.type === "hole" && f.positions.length) return "Click Done, or press Enter. More clicks on the face place more holes of the same kind.";
          return f?.type === "hole" && f.kind !== "counterbore" ? "Click Cbore in the panel for a counterbored hole, then click the face right of the middle to place the hole." : "Click the face right of the middle to place the hole.";
        }
        return "Click Hole, then click the top face of the plate.";
      },
      target() {
        const m = state.mode;
        if (this.done()) return null;
        if (m.kind === "holePlace") {
          const f = featureById(m.id);
          if (f?.type === "hole" && f.positions.length) return tourBanner("Done");
          return f?.type === "hole" && f.kind !== "counterbore" ? tourSeg("Cbore") : null;
        }
        return m.kind === "idle" ? tourTool("Hole") : null;
      },
      async show(kit) {
        tourQuiet();
        const top = tourTop();
        await tourPoint(kit, tourTool("Hole"));
        toolHole();
        kit.point(null);
        await kit.pause(1400);
        startHoles(faceSig(top));
        const m = state.mode;
        const f = m.kind === "holePlace" ? featureById(m.id) : undefined;
        if (f?.type !== "hole") throw new Error("The hole was not started");
        await kit.pause(1000);
        await tourPoint(kit, tourSeg("Cbore"), 1300);
        edit(() => Object.assign(f, defaultHole("counterbore", "iso", "M6", "normal")));
        renderInspector();
        kit.point(null);
        await kit.pause(1300);
        const at = toLocal(holeFrameOf(f), tourSpot(0.25));
        edit(() => f.positions.push([at[0], at[1]]));
        renderInspector();
        renderBanner();
        await kit.pause(1400);
        await tourPoint(kit, tourBanner("Done"), 1300);
        exitHolePlace();
        kit.point(null);
        await tourBuilt();
        await kit.pause(800);
      },
    },
    {
      title: "Round the top edges",
      tab: "part",
      done: () => state.mode.kind === "idle" && features().some((f) => f.type === "fillet" && f.edges.length > 0),
      text() {
        const m = state.mode;
        if (this.done()) return "Radius, in the panel, sets the size of the round.";
        if (m.kind === "pickRefs") {
          const f = featureById(m.id);
          return f?.type === "fillet" && f.edges.length ? "Click Done, or press Enter, when the edges are chosen." : "Click the four edges round the top face.";
        }
        return "Click Fillet, then click the four edges round the top face.";
      },
      target() {
        const m = state.mode;
        if (this.done()) return null;
        if (m.kind === "pickRefs") {
          const f = featureById(m.id);
          return f?.type === "fillet" && f.edges.length ? tourBanner("Done") : null;
        }
        return m.kind === "idle" ? tourTool("Fillet") : null;
      },
      async show(kit) {
        tourQuiet();
        const top = tourTop();
        const z = top.c[2];
        const edges = (state.result?.edges ?? []).filter((e) => e.type === "LINE" && !e.seam && Math.abs(e.a[2] - z) < 1e-6 && Math.abs(e.b[2] - z) < 1e-6);
        if (!edges.length) throw new Error("The top face has no straight edges to round");
        kit.say("The four top edges are picked in the view first. Fillet then rounds the picked edges.");
        for (let k = 1; k <= edges.length; k++) {
          state.sel = edges.slice(0, k).map((e) => ({ kind: "edge" as const, id: e.id }));
          viewer.setSelection(state.sel);
          renderStatus();
          await kit.pause(700);
        }
        await kit.pause(600);
        kit.say("");
        await tourPoint(kit, tourTool("Fillet"), 1300);
        toolEdgeFeature("fillet");
        kit.point(null);
        const f = featureById(state.selFeature);
        if (f?.type === "fillet") edit(() => (f.radius = 2));
        renderInspector();
        await tourBuilt();
        await kit.pause(1000);
      },
    },
    {
      title: "Change a feature",
      tab: "part",
      enter: () => (changeStart = tourExtrude()?.distance ?? 0),
      done: () => !!tourExtrude() && tourExtrude()!.distance !== changeStart,
      text() {
        const ex = tourExtrude();
        if (this.done()) return `The features after ${ex?.name ?? "the extrude"} were built again on the new plate.`;
        if (ex && state.selFeature === ex.id) return "Type 15 in Distance and press Enter. The cut, the hole and the round follow the thicker plate.";
        return `Click a side face of the plate. Mill opens ${ex?.name ?? "the extrude"}, the feature that made the face.`;
      },
      target() {
        return this.done() ? null : tourDistance(tourExtrude());
      },
      async show(kit) {
        tourQuiet();
        const ex = tourExtrude();
        if (!ex) throw new Error("The part has no extrude. Go back to the first step");
        const side = (state.result?.faces ?? []).filter((f) => f.planar && f.n[1] < -0.999 && featureOfFace(f)?.id === ex.id).sort((a, b) => b.area - a.area)[0];
        kit.say("A click on a side face of the plate opens the feature that made the face.");
        await kit.pause(1200);
        if (side) {
          state.sel = [{ kind: "face", id: side.id }];
          viewer.setSelection(state.sel);
        }
        selectFeature(ex.id);
        setFeatureFromFace(!!side);
        renderStatus();
        await kit.pause(1400);
        kit.say("");
        await tourPoint(kit, tourDistance(ex), 1200);
        await tourDrive(kit, ex, ex.distance === 15 ? 16 : 15);
        kit.point(null);
        await kit.pause(800);
      },
    },
    {
      title: "Name a value",
      tab: "part",
      done: () => !!state.doc.params?.length && !!tourExtrude()?.exprs?.distance,
      text() {
        const ex = tourExtrude();
        if (this.done()) return "A new value of t, in the Parameters panel, changes the plate.";
        if (!paramsShown) return "Choose View > Parameters. The panel holds named values, which any number of the part can use.";
        if (!state.doc.params?.length) return "Click + in the Parameters panel. Name the new parameter t and set the value to 12.";
        const name = state.doc.params[0].name;
        return ex && state.selFeature === ex.id ? `Type ${name} in Distance and press Enter. The plate takes the thickness from ${name}.` : `Click a side face of the plate, then type ${name} in Distance.`;
      },
      target() {
        if (this.done() || !paramsShown) return null;
        if (!state.doc.params?.length) return document.querySelector("#params .pm-add");
        return tourDistance(tourExtrude());
      },
      async show(kit) {
        tourQuiet();
        const ex = tourExtrude();
        if (!ex) throw new Error("The part has no extrude. Go back to the first step");
        kit.say("View > Parameters opens the panel of named values.");
        await kit.pause(1400);
        toggleParams(true);
        await kit.pause(1200);
        kit.say("");
        await tourPoint(kit, document.querySelector("#params .pm-add"), 1300);
        edit(() => (state.doc.params = [{ name: "t", expr: "12" }]));
        kit.point(null);
        await kit.pause(1400);
        selectFeature(ex.id);
        await kit.pause(700);
        await tourPoint(kit, tourDistance(ex), 1300);
        edit(() => {
          (ex.exprs ??= {}).distance = "t";
        });
        renderInspector();
        await tourBuilt();
        kit.point(null);
        await kit.pause(900);
      },
    },
    {
      title: "Look inside",
      tab: "part",
      enter: () => {
        sectionStart = null;
        sectionMoved = false;
      },
      done() {
        if (section && sectionStart === null) sectionStart = section.offset;
        if (section && sectionStart !== null && Math.abs(section.offset - sectionStart) > 1e-6) sectionMoved = true;
        return sectionMoved;
      },
      text() {
        if (this.done()) return "The cut opens the view of the part, and the part does not change. Click Section again to close the cut.";
        if (section) return "Drag the slider in the Section panel to move the cut.";
        return "Click Section to cut the view open.";
      },
      target() {
        if (this.done()) return null;
        return section ? document.querySelector('#sectionpanel input[type="range"]') : $("sectionbtn");
      },
      async show(kit) {
        tourQuiet();
        if (section) {
          toggleSection(false);
          await kit.pause(500);
        }
        await tourPoint(kit, $("sectionbtn"), 1300);
        toggleSection(true);
        if (!section) throw new Error("The part has no solid to cut open. Go back to the first step");
        sectionStart = section.offset;
        await kit.pause(1000);
        await tourPoint(kit, document.querySelector('#sectionpanel input[type="range"]'), 1200);
        const [lo, hi] = sectionRange(section.axis);
        const from = section.offset;
        const far = lo + 0.15 * (hi - lo);
        await tourGlide(kit, 3500, (t) => setSection({ offset: from + (far - from) * t }));
        await kit.pause(800);
        const back = lo + 0.62 * (hi - lo);
        await tourGlide(kit, 3000, (t) => setSection({ offset: far + (back - far) * t }));
        sectionMoved = true;
        kit.point(null);
        await kit.pause(800);
      },
    },
    {
      title: "Measure",
      tab: "part",
      enter: () => measured.clear(),
      done() {
        // Two measurements: three different faces, edges or corners measured (one pair, then one more).
        const r = measure.active ? measure.result() : null;
        if (r?.rows.length) for (const p of r.picks) measured.add(JSON.stringify(p));
        return measured.size >= 3;
      },
      text() {
        if (this.done()) return "A click on one edge gives the length of the edge, and two faces at an angle give the angle. Esc closes Measure.";
        if (!measure.active) return "Click Measure, or press M.";
        if (!measured.size) return "Click the top face, then the bottom face. Mill gives the distance between the two faces.";
        return "Now click the round wall of a hole. The click starts a new measurement, which gives the diameter of the hole.";
      },
      target() {
        if (this.done()) return null;
        return measure.active ? null : $("measurebtn");
      },
      async show(kit) {
        tourQuiet();
        if (section) toggleSection(false);
        await tourPoint(kit, $("measurebtn"), 1300);
        toggleMeasure(true);
        kit.point(null);
        await kit.pause(800);
        const faces = state.result?.faces ?? [];
        const edges = state.result?.edges ?? [];
        const top = tourTop(faces);
        const bottom = faces.filter((f) => f.planar && f.n[2] < -0.999).sort((a, b) => a.c[2] - b.c[2] || b.area - a.area)[0];
        const side = faces.filter((f) => f.planar && f.n[1] < -0.999).sort((a, b) => b.area - a.area)[0];
        const cutWall = tourBores(faces, tourCut()?.id).sort((a, b) => b.area - a.area)[0];
        const bore = tourBores(faces, tourHole()?.id).sort((a, b) => a.axis!.r - b.axis!.r)[0];
        const zLow = state.result?.bbox?.min[2] ?? 0;
        const len = (e: (typeof edges)[number]) => Math.hypot(e.a[0] - e.b[0], e.a[1] - e.b[1], e.a[2] - e.b[2]);
        const edge = edges.filter((e) => e.type === "LINE" && !e.seam && Math.abs(e.a[2] - zLow) < 1e-6 && Math.abs(e.b[2] - zLow) < 1e-6).sort((a, b) => len(b) - len(a))[0];
        // Each example: what the card says, then the picks, a short wait between the picks, and time to read the panel.
        const examples: [string, MeasureRef[]][] = [];
        if (bottom) examples.push(["Two faces give the distance between the faces, here the top and the bottom of the plate.", [{ kind: "face", id: top.id }, { kind: "face", id: bottom.id }]]);
        if (cutWall) examples.push(["One click on the round wall of a hole gives the diameter of the hole.", [{ kind: "face", id: cutWall.id }]]);
        if (edge) examples.push(["One click on an edge gives the length of the edge.", [{ kind: "edge", id: edge.id }]]);
        if (cutWall && bore) examples.push(["The round walls of two holes give the distance between the centers of the holes.", [{ kind: "face", id: cutWall.id }, { kind: "face", id: bore.id }]]);
        if (side) examples.push(["Two faces at an angle give the angle between the faces.", [{ kind: "face", id: top.id }, { kind: "face", id: side.id }]]);
        for (const [words, picks] of examples) {
          measure.clear();
          kit.say(words);
          await kit.pause(1200);
          for (const [k, ref] of picks.entries()) {
            if (k) await kit.pause(1000);
            await measure.pick(ref);
          }
          kit.point(document.getElementById("measurepanel"));
          for (const p of picks) measured.add(JSON.stringify(p));
          await kit.pause(2800);
          kit.point(null);
        }
        kit.say("");
      },
    },
    {
      title: "Choose a material",
      tab: "part",
      done: () => !!state.doc.material,
      text() {
        if (this.done()) return "Mill gives the mass of the part from the density of the material.";
        return "Choose a material in the menu at the bottom of the left panel, such as Aluminum 6061-T6.";
      },
      target() {
        return this.done() ? null : document.querySelector(".matrow select.matsel:not([data-key])");
      },
      async show(kit) {
        tourQuiet();
        await tourPoint(kit, document.querySelector(".matrow select.matsel:not([data-key])"), 1300);
        edit(() => (state.doc.material = { name: "Aluminum 6061-T6", density: ALL_MATERIALS.find((m) => m.name === "Aluminum 6061-T6")?.density ?? 2.7 }));
        renderPartInfo();
        kit.point(null);
        await kit.pause(1200);
      },
    },
    {
      title: "Render the part",
      tab: "part",
      done: () => viewer.quickRender,
      text() {
        if (this.done()) return "The finish menu, under the material, changes the look of the part. Click Render again for the working view.";
        return "Click Render to see the part in the look of the material.";
      },
      target() {
        return this.done() ? null : $("renderbtn");
      },
      async show(kit) {
        tourQuiet();
        if (viewer.quickRender) {
          toggleQuickRender(false);
          await kit.pause(600);
        }
        await tourPoint(kit, $("renderbtn"), 1300);
        toggleQuickRender(true);
        kit.point(null);
        await kit.pause(1200);
      },
    },
    {
      title: "Make a drawing",
      tab: "part",
      enter: () => (sawDrawing = false),
      done: () => sawDrawing && !document.getElementById("drawdlg"),
      text() {
        const open = !!document.getElementById("drawdlg");
        if (open) sawDrawing = true;
        if (this.done()) return "The drawing keeps the choices made in the dialog for the next time.";
        if (open) return "Save PDF writes the sheet for the shop. Click Close to continue.";
        return desktop
          ? "Choose Export > Drawing. Mill lays out views of the part on a sheet, with dimensions."
          : "Click Export, then Drawing. Mill lays out views of the part on a sheet, with dimensions.";
      },
      target() {
        if (this.done()) return null;
        if (document.getElementById("drawdlg")) return $("dd-close");
        return desktop || !$("menu").hidden ? null : document.querySelector('#filebtns [data-tool="Export"]');
      },
      async show(kit) {
        tourQuiet();
        document.getElementById("dd-close")?.click();
        if (!kit.quick) {
          kit.say("Export > Drawing lays out views of the part on a sheet, with dimensions.");
          await kit.pause(1600);
        }
        openDrawing();
        sawDrawing = true;
        await kit.pause(1200);
        // Show Me leaves the drawing open to look at; Next closes the drawing again and goes on.
        if (kit.quick) $("dd-close").click();
      },
    },
    {
      title: "Start an assembly",
      tab: "any",
      done: () => !!tourAsm && tabs.some((t) => t.id === tourAsm),
      text() {
        if (!tourAsm && asm.open && activeTab !== tourPart) setTourAsm(activeTab);
        if (this.done()) return "The first part of an assembly is fixed. The parts added later are placed against the first.";
        return desktop
          ? "Choose File > New Assembly. The assembly opens in a new tab, with the plate as the first part."
          : "Click New Assembly, at the top of the window. The assembly opens in a new tab, with the plate as the first part.";
      },
      target() {
        return this.done() || desktop ? null : document.getElementById("newasmbtn");
      },
      async show(kit) {
        if (activeTab !== tourPart) await switchTab(tourPart);
        tourQuiet();
        if (section) toggleSection(false);
        if (desktop) {
          kit.say("File > New Assembly starts an assembly in a new tab, with the part in view as the first part.");
          await kit.pause(1800);
        } else await tourPoint(kit, document.getElementById("newasmbtn"), 1300);
        await newAssembly();
        setTourAsm(activeTab);
        await kit.pause(1000);
      },
    },
    {
      title: "Add a screw",
      tab: "assembly",
      done: () => tourPieces("shcs").some(tourMated),
      text() {
        if (this.done()) return "Two mates hold the screw: one center line and one flat face under the head.";
        if (asm.tool === "insert") return "Click the round wall of the counterbored hole. The screw goes into the hole and is mated there.";
        if (!asm.showHardware) return "Click Hardware. The library holds screws, nuts, washers and dowel pins in standard sizes.";
        if (asm.hardwareKind !== "shcs") return "Set Type to the ISO 4762 socket head cap screw in the Hardware panel.";
        return "With Size from the hole checked, Insert picks the screw that fits the hole. Click Insert.";
      },
      target() {
        if (this.done() || asm.tool === "insert") return null;
        if (!asm.showHardware) return tourTool("Hardware");
        return document.querySelector(asm.hardwareKind !== "shcs" ? '[data-key="hw-kind"]' : '[data-key="hw-insert"]');
      },
      async show(kit) {
        tourQuiet();
        if (!asm.showHardware) {
          await tourPoint(kit, tourTool("Hardware"), 1300);
          asm.toggleHardware();
          kit.point(null);
          await kit.pause(1000);
        }
        await tourPoint(kit, document.querySelector('[data-key="hw-kind"]'), 1300);
        asm.chooseHardware({ kind: "shcs", fromHole: true, everyHole: false, washer: false });
        await kit.pause(1000);
        await tourPoint(kit, document.querySelector('[data-key="hw-insert"]'), 1300);
        asm.setTool("insert");
        kit.point(null);
        kit.say("A click on the round wall of the counterbored hole puts the screw in the hole.");
        await kit.pause(1800);
        const plate = tourPlate();
        const hole = tourHole(plate.doc);
        const bores = tourBores(plate.faces, hole?.id);
        const bore = (bores.length ? bores : tourBores(plate.faces)).sort((a, b) => a.axis!.r - b.axis!.r)[0];
        if (!bore) throw new Error("The plate has no hole for the screw. Go back to the hole step");
        await asm.insertHardware(plate.inst.id, bore, [0, 0, 1]);
        await kit.pause(1200);
        asm.setTool("move");
        kit.say("");
      },
    },
    {
      title: "Add a dowel pin",
      tab: "assembly",
      done: () => tourPieces("pin").length > 0,
      text() {
        if (this.done()) return "A part added this way is free to move until a mate holds the part.";
        if (!asm.showHardware) return "Click Hardware to open the panel again.";
        if (asm.hardwareKind !== "pin") return "Set Type to Dowel pin in the Hardware panel.";
        return "Click Add. The pin is placed beside the assembly.";
      },
      target() {
        if (this.done()) return null;
        if (!asm.showHardware) return tourTool("Hardware");
        return document.querySelector(asm.hardwareKind !== "pin" ? '[data-key="hw-kind"]' : '[data-key="hw-add"]');
      },
      async show(kit) {
        tourQuiet();
        const plate = tourPlate();
        const bore = tourBores(plate.faces, tourCut(plate.doc)?.id).sort((a, b) => b.axis!.r - a.axis!.r)[0];
        if (!bore) throw new Error("The plate has no cut hole for the pin. Go back to the cut step");
        if (!asm.showHardware) {
          await tourPoint(kit, tourTool("Hardware"), 1300);
          asm.toggleHardware();
          kit.point(null);
          await kit.pause(1000);
        }
        await tourPoint(kit, document.querySelector('[data-key="hw-kind"]'), 1300);
        asm.chooseHardware({ kind: "pin", size: sizeForBore("pin", 2 * bore.axis!.r) ?? "6", length: 30 });
        await kit.pause(1000);
        await tourPoint(kit, document.querySelector('[data-key="hw-add"]'), 1300);
        await asm.addHardware();
        kit.point(null);
        await kit.pause(1200);
      },
    },
    {
      title: "Mate the pin",
      tab: "assembly",
      done: () => tourPieces("pin").some(tourMated),
      text() {
        if (this.done()) return "The Mate tool brings two flat faces face to face in the same way.";
        if (asm.tool === "mate") return "Click the round side of the pin, then the round wall of the large hole. The two faces take one center line.";
        return "Click Mate, or press A.";
      },
      target() {
        return this.done() || asm.tool === "mate" ? null : tourTool("Mate");
      },
      async show(kit) {
        tourQuiet();
        const plate = tourPlate();
        const bore = tourBores(plate.faces, tourCut(plate.doc)?.id).sort((a, b) => b.axis!.r - a.axis!.r)[0];
        if (!bore) throw new Error("The plate has no cut hole for the pin. Go back to the cut step");
        const pin = tourPieces("pin")[0];
        if (!pin) throw new Error("The assembly has no pin. Go back a step");
        const round = asm.facesOf(pin.id).filter((f) => f.axis && Math.abs(f.axis.d[2]) > 0.999).sort((a, b) => b.area - a.area)[0];
        if (!round) throw new Error("The pin has no round face to mate");
        await tourPoint(kit, tourTool("Mate"), 1300);
        asm.setTool("mate");
        kit.point(null);
        kit.say("Mate takes two clicks, on the round side of the pin and on the round wall of the large hole.");
        await kit.pause(2200);
        const err = asm.addMate(pin.id, round, plate.inst.id, bore);
        if (err) throw new Error(err);
        await kit.pause(1400);
        asm.setTool("move");
        kit.say("");
      },
    },
    {
      title: "Explode the assembly",
      tab: "assembly",
      enter: () => (sawExplode = false),
      done: () => (sawExplode ||= asm.explode > 0),
      text() {
        if (this.done()) return "The exploded view leaves the assembly as it is. The slider at 0 puts the parts back together.";
        return "Drag the Explode slider to draw the parts apart.";
      },
      target() {
        return this.done() ? null : document.getElementById("explode");
      },
      async show(kit) {
        tourQuiet();
        const slide = (from: number, to: number) => (t: number) => {
          const v = from + (to - from) * t;
          asm.setExplode(v);
          const input = document.getElementById("explode") as HTMLInputElement | null;
          if (input) input.value = String(Math.round(v * 100));
        };
        if (asm.explode > 0) {
          await tourGlide(kit, 800, slide(asm.explode, 0));
          await kit.pause(500);
        }
        await tourPoint(kit, document.getElementById("explode"), 1300);
        await tourGlide(kit, 3000, slide(0, 0.7));
        sawExplode = true;
        await kit.pause(1800);
        await tourGlide(kit, 2500, slide(0.7, 0));
        kit.point(null);
        await kit.pause(600);
      },
    },
    {
      title: "Check for overlaps",
      tab: "assembly",
      done: () => asm.overlapsFound !== null,
      text() {
        const found = asm.overlapsFound?.filter((o) => !o.failed);
        if (found) {
          const more = " The Tools menu also checks the clearance between parts and the alignment of holes.";
          if (!found.length) return `No two parts share volume.${more}`;
          return `${found.length === 1 ? "One pair of parts shares" : `${found.length} pairs of parts share`} volume.${more}`;
        }
        return desktop ? "Press K, or choose Tools > Check Overlaps, to look for parts that share volume." : "Press K to look for parts that share volume.";
      },
      target: () => null,
      async show(kit) {
        tourQuiet();
        asm.forgetChecks();
        kit.say(desktop ? "The K key, or Tools > Check Overlaps, looks for parts that share volume." : "The K key looks for parts that share volume.");
        await kit.pause(1800);
        await asm.checkOverlaps();
        kit.say("");
        await kit.pause(800);
      },
    },
    {
      title: "Ask Claude",
      tab: "assembly",
      done: () => !$("assist").hidden,
      text() {
        if (!this.done()) return "Click Claude to ask for a change in words. Claude makes the change in one step, which Undo reverses.";
        return native?.claude
          ? "Type a request, such as “give the plate a black anodized finish”, and click Send."
          : "The Claude box works in the desktop app, through the Claude Code sign-in on the computer.";
      },
      target() {
        return this.done() ? (native?.claude ? document.getElementById("assist-input") : null) : $("assistbtn");
      },
      async show(kit) {
        tourQuiet();
        if (!$("assist").hidden) {
          toggleAssist(false);
          await kit.pause(500);
        }
        await tourPoint(kit, $("assistbtn"), 1300);
        toggleAssist(true);
        kit.point(null);
        const input = document.getElementById("assist-input") as HTMLTextAreaElement | null;
        if (input && native?.claude && !input.value) input.value = "Give the plate a black anodized finish";
        await kit.pause(800);
      },
    },
  ];
}
