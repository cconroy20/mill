// Writes test/fixtures/spline-wall.step: a block 10 high whose outline has a spline on one side, so one wall is a
// surface swept from a spline (a surface of linear extrusion). Run: node test/fixtures/make-spline-wall.ts
import fs from "node:fs";
import { draw } from "replicad";
import { initKernel } from "../setup.ts";

await initKernel();
const block = draw([0, 0]).lineTo([40, 0]).lineTo([40, 20]).smoothSplineTo([0, 30], { endTangent: [-1, 0] }).close().sketchOnPlane("XY").extrude(10);
const text: string = await ((block as any).blobSTEP() as Blob).text();
fs.writeFileSync(new URL("./spline-wall.step", import.meta.url), text);
console.log(`spline-wall.step: ${text.length} characters`);
