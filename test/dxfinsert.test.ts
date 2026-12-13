// A DXF file inserted into a sketch: the shapes, at a unit, a scale and a position, and the solid they build.
// Run on the native kernel too: MILL_KERNEL=native node --test test/dxfinsert.test.ts
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { nearRel } from "./near.ts";
import { Engine } from "../src/engine.ts";
import { dxfShapes } from "../src/dxfshapes.ts";
import { ellipseOf } from "../src/ellipse.ts";
import { profileArea } from "../src/model.ts";
import { profileBounds } from "../src/sketchdims.ts";
import type { Feature, Profile } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const near = nearRel(1e-6, true);
const dxf = (body: string, header = ""): string => `0\nSECTION\n2\nHEADER\n${header}0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${body}0\nENDSEC\n0\nEOF\n`;
const line = (x0: number, y0: number, x1: number, y1: number): string => `0\nLINE\n8\n0\n10\n${x0}\n20\n${y0}\n11\n${x1}\n21\n${y1}\n`;
/** A 40 by 20 plate: a closed polyline with a rounded right end (bulge 1 is a half circle), a circle and an ellipse. */
const plate = dxf(
  "0\nLWPOLYLINE\n8\n0\n90\n4\n70\n1\n10\n0\n20\n0\n10\n30\n20\n0\n42\n1\n10\n30\n20\n20\n10\n0\n20\n20\n" +
    "0\nCIRCLE\n8\n0\n10\n10\n20\n10\n40\n3\n" +
    "0\nELLIPSE\n8\n0\n10\n50\n20\n0\n11\n8\n21\n0\n40\n0.5\n41\n0\n42\n6.283185307179586\n",
);
const bounds = (ps: Profile[]) => ps.map(profileBounds);

test("the lines, arcs, circles, polylines, ellipses and splines of a file become shapes", () => {
  const r = dxfShapes(plate);
  assert.equal(r.closed, 3);
  assert.equal(r.profiles.length, 3);
  assert.ok(r.profiles.some((p) => p.type === "circle"));
  // The ellipse comes in as an ellipse of the sketch, not as fitted arcs.
  const e = r.profiles.map((p) => (p.type === "path" ? ellipseOf(p) : null)).find(Boolean)!;
  assert.ok(e, "an ellipse of the sketch");
  near(e.a, 8, 1e-9);
  near(e.b, 4, 1e-9);
  near(e.x, 50, 1e-9);
});

test("a spline and an arc stay exact", () => {
  const text = dxf(
    line(0, 0, 10, 0) +
      "0\nARC\n8\n0\n10\n10\n20\n5\n40\n5\n50\n-90\n51\n90\n" +
      line(10, 10, 0, 10) +
      line(0, 10, 0, 0) +
      "0\nSPLINE\n8\n0\n70\n8\n71\n3\n73\n4\n40\n0\n40\n0\n40\n0\n40\n0\n40\n1\n40\n1\n40\n1\n40\n1\n10\n20\n20\n0\n10\n22\n20\n4\n10\n26\n20\n4\n10\n28\n20\n0\n",
  );
  const r = dxfShapes(text);
  assert.equal(r.closed, 1);
  assert.equal(r.open, 1);
  const outline = r.profiles.find((p) => p.type === "poly" || p.type === "path")!;
  assert.ok(profileArea(outline) > 100 + 20, "the arc adds a half disk to the square");
  assert.ok(r.profiles.some((p) => p.type === "path" && p.segs.some((s) => s.spline)), "the spline is a spline segment");
});

test("the unit and the scale set the size, and the position moves the origin of the file", () => {
  const square = dxf(line(0, 0, 1, 0) + line(1, 0, 1, 1) + line(1, 1, 0, 1) + line(0, 1, 0, 0));
  const size = (c: Parameters<typeof dxfShapes>[1]) => {
    const b = bounds(dxfShapes(square, c).profiles)[0];
    return [b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0];
  };
  assert.deepEqual(size({}), [0, 0, 1, 1]);
  assert.deepEqual(size({ unitMm: 25.4 }), [0, 0, 25.4, 25.4]);
  assert.deepEqual(size({ unitMm: 10, scale: 2 }), [0, 0, 20, 20]);
  assert.deepEqual(size({ scale: 3, x: 5, y: -4 }), [5, -4, 3, 3]);
  // The unit the file names is the default: a header with $INSUNITS 1 is inches.
  const inches = dxf(line(0, 0, 1, 0) + line(1, 0, 1, 1) + line(1, 1, 0, 1) + line(0, 1, 0, 0), "9\n$INSUNITS\n70\n1\n");
  near(dxfShapes(inches).profiles.map(profileBounds)[0].x1, 25.4, 1e-9);
  near(dxfShapes(inches, { unitMm: 1 }).profiles.map(profileBounds)[0].x1, 1, 1e-9);
  near(dxfShapes(inches, { unitMm: 0, scale: 2 }).profiles.map(profileBounds)[0].x1, 50.8, 1e-9);
});

test("the inserted shapes extrude to the volume of the drawing", () => {
  const r = dxfShapes(plate, { scale: 2, x: 5, y: 5 });
  const feats: Feature[] = [
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: r.profiles },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 3, op: "add" },
  ];
  const out = new Engine().rebuild(feats);
  assert.deepEqual(out.errors, {});
  // Twice the size: a plate of 60 by 40 with a half disk of radius 20, a hole of radius 6, and a separate ellipse of radii 16 and 8.
  const area = 60 * 40 + (Math.PI * 400) / 2 - Math.PI * 36 + Math.PI * 16 * 8;
  near(out.volume, area * 3, 2e-3);
});
