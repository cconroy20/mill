// The reader of the DXF files that Mill writes, for the tests: the entities as written, text, solids and exact
// splines included. The app reads DXF files with readDXF (src/outlines.ts).
import type { FilePrim, Prim, SheetPrim } from "../src/dxf.ts";
import { CAP_HEIGHT } from "../src/dxf.ts";
import { ellipseCurves } from "../src/ellipse.ts";
import type { V2 } from "../src/model.ts";
import { dxfPairs } from "../src/outlines.ts";
import type { BSpline } from "../src/spline.ts";

/** Read back the entities of a DXF written by writeDXF (used by the tests). */
export function parseDXF(text: string): Prim[] {
  return parseDXFSheet(text).filter((p): p is Prim => p.t !== "text" && p.t !== "tri");
}

/** Like parseDXF, and also reads the TEXT and SOLID entities of a drawing sheet. */
export function parseDXFSheet(text: string): SheetPrim[] {
  return parseDXFFile(text).filter((p): p is SheetPrim => p.t !== "spline");
}

/** Everything parseDXFSheet reads, and the SPLINE entities as exact B-splines. */
export function parseDXFFile(text: string): FilePrim[] {
  const pairs = dxfPairs(text);
  const prims: FilePrim[] = [];
  let i = pairs.findIndex((p, k) => p[0] === 2 && p[1] === "ENTITIES" && pairs[k - 1]?.[1] === "SECTION");
  if (i < 0) return prims;
  i++;
  const readEntity = (start: number): { fields: Map<number, string>; all: Map<number, string[]>; next: number } => {
    const fields = new Map<number, string>();
    const all = new Map<number, string[]>();
    let k = start + 1;
    while (k < pairs.length && pairs[k][0] !== 0) {
      fields.set(pairs[k][0], pairs[k][1]);
      all.set(pairs[k][0], [...(all.get(pairs[k][0]) ?? []), pairs[k][1]]);
      k++;
    }
    return { fields, all, next: k };
  };
  const num = (f: Map<number, string>, c: number) => parseFloat(f.get(c) ?? "0");
  while (i < pairs.length) {
    const kind = pairs[i][1];
    if (pairs[i][0] !== 0 || kind === "ENDSEC") break;
    const { fields: f, all, next } = readEntity(i);
    const layer = f.get(8);
    if (kind === "LINE") prims.push({ t: "line", a: [num(f, 10), num(f, 20)], b: [num(f, 11), num(f, 21)], layer });
    else if (kind === "CIRCLE") prims.push({ t: "circle", c: [num(f, 10), num(f, 20)], r: num(f, 40), layer });
    else if (kind === "ARC")
      prims.push({ t: "arc", c: [num(f, 10), num(f, 20)], r: num(f, 40), a0: num(f, 50), a1: num(f, 51), layer });
    else if (kind === "ELLIPSE") {
      // An ellipse or an elliptic arc, counterclockwise from the start parameter to the end parameter: exact spline pieces.
      const u: V2 = [num(f, 11), num(f, 21)];
      const ratio = num(f, 40);
      if (Math.hypot(u[0], u[1]) > 0 && ratio > 0) {
        const t0 = f.has(41) ? num(f, 41) : 0;
        let sweep = (f.has(42) ? num(f, 42) : 2 * Math.PI) - t0;
        while (sweep <= 1e-9) sweep += 2 * Math.PI;
        if (sweep > 2 * Math.PI + 1e-9) sweep = ((sweep - 1e-9) % (2 * Math.PI)) + 1e-9;
        for (const bs of ellipseCurves([num(f, 10), num(f, 20)], u, [-u[1] * ratio, u[0] * ratio], t0, sweep)) prims.push({ t: "spline", bs, layer });
      }
    } else if (kind === "SPLINE") {
      // An exact B-spline: the degree, the knots, the control points and, if rational, the weights.
      const degree = num(f, 71);
      const list = (c: number) => (all.get(c) ?? []).map(parseFloat);
      const knots = list(40);
      const xs = list(10);
      const ys = list(20);
      const w = list(41);
      if (degree >= 1 && xs.length > degree && knots.length === xs.length + degree + 1) {
        const ks: number[] = [];
        const ms: number[] = [];
        for (const k of knots) {
          if (ks.length && Math.abs(ks[ks.length - 1] - k) < 1e-12) ms[ms.length - 1]++;
          else {
            ks.push(k);
            ms.push(1);
          }
        }
        const bs: BSpline = { degree, poles: xs.map((x, q) => [x, ys[q]] as V2), knots: ks, mults: ms };
        if (w.length === xs.length) bs.weights = w;
        prims.push({ t: "spline", bs, layer });
      }
    } else if (kind === "TEXT") {
      const al = num(f, 72);
      const at: V2 = f.has(11) ? [num(f, 11), num(f, 21)] : [num(f, 10), num(f, 20)];
      const s = (f.get(1) ?? "").replace(/%%[cC]/g, "\u00d8").replace(/%%[dD]/g, "\u00b0").replace(/%%[pP]/g, "\u00b1").replace(/\\U\+([0-9a-fA-F]{4})/g, (_m, x: string) => String.fromCharCode(parseInt(x, 16)));
      prims.push({ t: "text", p: at, h: num(f, 40) / CAP_HEIGHT, s, rot: num(f, 50), align: al === 1 ? "c" : al === 2 ? "r" : "l", layer });
    } else if (kind === "SOLID")
      prims.push({ t: "tri", pts: [[num(f, 10), num(f, 20)], [num(f, 11), num(f, 21)], [num(f, 12), num(f, 22)]], layer });
    else if (kind === "POLYLINE") {
      const closed = (num(f, 70) & 1) === 1;
      const pts: V2[] = [];
      let k = next;
      while (k < pairs.length && pairs[k][1] === "VERTEX") {
        const v = readEntity(k);
        pts.push([num(v.fields, 10), num(v.fields, 20)]);
        k = v.next;
      }
      prims.push({ t: "poly", pts, closed, layer });
      i = readEntity(k).next; // skip SEQEND
      continue;
    }
    i = next;
  }
  return prims;
}
