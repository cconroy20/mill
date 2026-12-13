// Copies of a sketch shape: an offset copy (larger or smaller by a distance all round), a mirror image about a
// line, and a pattern of copies in a row or around a center. Pure module: no DOM, no kernel.
import { bulgeArc, cornerRadius } from "./model.ts";
import type { Profile, V2 } from "./model.ts";
import { mapSpline } from "./spline.ts";
import { ellipseOf, ellipseOffset } from "./ellipse.ts";

type Poly = Extract<Profile, { type: "poly" }>;

const sub = (a: V2, b: V2): V2 => [a[0] - b[0], a[1] - b[1]];
const add = (a: V2, b: V2): V2 => [a[0] + b[0], a[1] + b[1]];
const mul = (a: V2, k: number): V2 => [a[0] * k, a[1] * k];
const dot = (a: V2, b: V2): number => a[0] * b[0] + a[1] * b[1];
const cross = (a: V2, b: V2): number => a[0] * b[1] - a[1] * b[0];
const len = (a: V2): number => Math.hypot(a[0], a[1]);
const unit = (a: V2): V2 => mul(a, 1 / (len(a) || 1));
const r6 = (v: number): number => Math.round(v * 1e6) / 1e6;
const pt6 = (p: V2): V2 => [r6(p[0]), r6(p[1])];

/** A plain copy of a shape: the expressions behind its numbers and the link to an edge of the part are left behind. */
function copyOf(p: Profile): Profile {
  const c = JSON.parse(JSON.stringify(p)) as Profile;
  delete c.exprs;
  delete c.external;
  return c;
}

/** The signed area of an outline of lines and arcs (fillets left out): positive when it runs counterclockwise. */
function outlineArea(p: Poly): number {
  let a = 0;
  const n = p.pts.length;
  for (let k = 0; k < n; k++) {
    const s = p.pts[k];
    const e = p.pts[(k + 1) % n];
    a += cross(s, e) / 2;
    const b = p.bulge?.[k] || 0;
    if (b) {
      const arc = bulgeArc(s, e, b);
      a += (arc.r * arc.r * (arc.sweep - Math.sin(arc.sweep))) / 2;
    }
  }
  return a;
}

/** One edge of an outline after the offset: a line (a point and a direction) or a circle (a center and a radius). */
type Curve = { kind: "line"; p: V2; d: V2 } | { kind: "circle"; c: V2; r: number; ccw: boolean };

/** Where two offset edges meet, nearest to `near`. Null when they do not meet. */
function meet(a: Curve, b: Curve, near: V2): V2 | null {
  const nearest = (pts: V2[]) => (pts.length ? pts.reduce((x, y) => (len(sub(x, near)) <= len(sub(y, near)) ? x : y)) : null);
  if (a.kind === "line" && b.kind === "line") {
    const den = cross(a.d, b.d);
    if (Math.abs(den) < 1e-12) return null;
    return add(a.p, mul(a.d, cross(sub(b.p, a.p), b.d) / den));
  }
  if (a.kind === "circle" && b.kind === "circle") {
    const dv = sub(b.c, a.c);
    const d = len(dv);
    if (d < 1e-12 || d > a.r + b.r + 1e-9 || d < Math.abs(a.r - b.r) - 1e-9) return null;
    const x = (d * d + a.r * a.r - b.r * b.r) / (2 * d);
    const h = Math.sqrt(Math.max(0, a.r * a.r - x * x));
    const u = mul(dv, 1 / d);
    const m = add(a.c, mul(u, x));
    const perp: V2 = [-u[1], u[0]];
    return nearest([add(m, mul(perp, h)), sub(m, mul(perp, h))]);
  }
  const [l, c] = a.kind === "line" ? [a, b as Extract<Curve, { kind: "circle" }>] : [b as Extract<Curve, { kind: "line" }>, a];
  const w = sub(l.p, c.c);
  const t0 = -dot(w, l.d);
  const q = add(l.p, mul(l.d, t0));
  const h2 = c.r * c.r - dot(sub(q, c.c), sub(q, c.c));
  if (h2 < -1e-9) return null;
  const h = Math.sqrt(Math.max(0, h2));
  return nearest([add(q, mul(l.d, h)), sub(q, mul(l.d, h))]);
}

/**
 * An outline offset by `d`: outward for d > 0, inward for d < 0. Straight edges move square to themselves and
 * meet again in sharp corners, as in other CAD programs; arcs keep their centers and change radius; fillets at
 * outward corners grow by d and at inward corners shrink by d. Returns a message when the outline cannot be offset
 * that far (an arc or a fillet would shrink past nothing).
 */
function offsetPoly(p: Poly, d: number): Poly | string {
  const n = p.pts.length;
  const area = outlineArea(p);
  if (Math.abs(area) < 1e-12) return "The outline has no area to offset";
  const s = area > 0 ? 1 : -1; // 1: counterclockwise
  const bulge = (k: number) => p.bulge?.[((k % n) + n) % n] || 0;
  // The outward normal of a direction of travel along the outline.
  const outward = (t: V2): V2 => mul([t[1], -t[0]], s);
  const curves: Curve[] = [];
  const startN: V2[] = []; // the outward normal where each edge starts
  const endN: V2[] = []; // and where each edge ends
  for (let k = 0; k < n; k++) {
    const a = p.pts[k];
    const b = p.pts[(k + 1) % n];
    const bl = bulge(k);
    if (!bl) {
      const t = unit(sub(b, a));
      const nn = outward(t);
      curves.push({ kind: "line", p: add(a, mul(nn, d)), d: t });
      startN.push(nn);
      endN.push(nn);
    } else {
      const arc = bulgeArc(a, b, bl);
      // An arc that bows out of the outline grows outward; one that bows in shrinks.
      const convex = s * Math.sign(bl) > 0;
      const r = arc.r + (convex ? d : -d);
      if (r <= 1e-9) return `An arc of radius ${r6(arc.r)} cannot be offset ${r6(Math.abs(d))} inward`;
      curves.push({ kind: "circle", c: arc.c, r, ccw: arc.sweep > 0 });
      const nn = (q: V2) => mul(unit(sub(q, arc.c)), convex ? 1 : -1);
      startN.push(nn(a));
      endN.push(nn(b));
    }
  }
  const pts: V2[] = [];
  for (let k = 0; k < n; k++) {
    const v = p.pts[k];
    const n1 = endN[(k - 1 + n) % n];
    const n2 = startN[k];
    const shifted = add(v, mul(unit(add(n1, n2)), d));
    if (len(sub(n1, n2)) < 1e-9) {
      pts.push(add(v, mul(n1, d))); // the edges meet smoothly: the corner moves straight out
      continue;
    }
    const at = meet(curves[(k - 1 + n) % n], curves[k], shifted);
    if (!at) return "The outline cannot be offset that far: two edges no longer meet";
    pts.push(at);
  }
  // Past half the width of the outline an inward offset turns edges end for end, and the outline comes back
  // inside out. Each edge must keep its direction, and the area its sign (checked below).
  for (let k = 0; k < n; k++) {
    if (dot(sub(pts[(k + 1) % n], pts[k]), sub(p.pts[(k + 1) % n], p.pts[k])) <= 0) {
      return `The outline cannot be offset that far ${d < 0 ? "inward" : "outward"}: an edge would shrink past nothing`;
    }
  }
  const out: Poly = { ...(copyOf(p) as Poly), pts: pts.map(pt6) };
  if (p.bulge?.some(Boolean)) {
    out.bulge = p.pts.map((_, k) => {
      const c = curves[k];
      if (c.kind !== "circle") return 0;
      const a0 = Math.atan2(pts[k][1] - c.c[1], pts[k][0] - c.c[0]);
      const a1 = Math.atan2(pts[(k + 1) % n][1] - c.c[1], pts[(k + 1) % n][0] - c.c[0]);
      let sweep = a1 - a0;
      // The sweep keeps the turn of the original arc.
      if (c.ccw) while (sweep <= 0) sweep += 2 * Math.PI;
      else while (sweep >= 0) sweep -= 2 * Math.PI;
      return r6(Math.tan(sweep / 4));
    });
  }
  if (p.fillet?.some(Boolean)) {
    const f: number[] = [];
    for (let k = 0; k < n; k++) {
      const r = p.fillet[k] || 0;
      if (!r) {
        f.push(0);
        continue;
      }
      const t1 = sub(p.pts[k], p.pts[(k - 1 + n) % n]);
      const t2 = sub(p.pts[(k + 1) % n], p.pts[k]);
      const convex = s * cross(t1, t2) > 0; // the outline turns the way it runs round: an outward corner
      f.push(r6(Math.max(0, r + (convex ? d : -d))));
    }
    if (f.some(Boolean)) out.fillet = f;
    else delete out.fillet;
  }
  if (s * outlineArea(out) <= 0) return "The outline cannot be offset that far inward: the shape would shrink past nothing";
  return out;
}

/**
 * A copy of a shape offset by `d`: larger all round for d > 0, smaller for d < 0. Rectangles, circles, slots, ellipses and
 * outlines; a message for a free path or for a distance that would shrink the shape past nothing.
 */
export function offsetProfile(p: Profile, d: number): Profile | string {
  const c = copyOf(p);
  switch (c.type) {
    case "circle":
    case "slot":
      if (c.r + d <= 1e-9) return "The offset would shrink the shape past nothing";
      c.r = r6(c.r + d);
      return c;
    case "rect": {
      if (c.w + 2 * d <= 1e-9 || c.h + 2 * d <= 1e-9) return "The offset would shrink the shape past nothing";
      const cr = cornerRadius(c);
      c.w = r6(c.w + 2 * d);
      c.h = r6(c.h + 2 * d);
      // Rounded corners grow or shrink with the offset; sharp corners stay sharp.
      if (cr > 0) {
        const next = r6(Math.max(0, cr + d));
        if (next > 0) c.cr = next;
        else delete c.cr;
      }
      return c;
    }
    case "poly":
      return offsetPoly(c, d);
    case "path": {
      // An ellipse has no offset that is an ellipse: the copy is a closed path of splines on the exact offset curve.
      const e = ellipseOf(c);
      if (e) {
        const out = ellipseOffset(e, d);
        return out;
      }
      return "Offset works on rectangles, circles, slots, ellipses and closed outlines";
    }
    case "text":
      return "Offset works on rectangles, circles, slots, ellipses and closed outlines";
  }
}

/** The point p mirrored in the line through a and b. */
function reflect(p: V2, a: V2, b: V2): V2 {
  return pt6(reflectRaw(p, a, b));
}
function reflectRaw(p: V2, a: V2, b: V2): V2 {
  const u = unit(sub(b, a));
  const w = sub(p, a);
  const along = mul(u, dot(w, u));
  return add(a, sub(mul(along, 2), w));
}

/** A copy of a shape mirrored in the line through a and b. */
export function mirrorProfile(p: Profile, a: V2, b: V2): Profile {
  const c = copyOf(p);
  const f = (q: V2) => reflect(q, a, b);
  switch (c.type) {
    case "rect": {
      [c.x, c.y] = f([c.x, c.y]);
      const line = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
      c.rot = normRot(2 * line - (c.rot ?? 0));
      if (!c.rot) delete c.rot;
      break;
    }
    case "circle":
      [c.x, c.y] = f([c.x, c.y]);
      break;
    case "text": {
      // Text keeps reading forward: the line of the copy is the mirror image of the line, turned to read left to right.
      [c.x, c.y] = f([c.x, c.y]);
      const line = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
      c.rot = normRot(2 * line - (c.rot ?? 0));
      if (!c.rot) delete c.rot;
      break;
    }
    case "slot":
      [c.x1, c.y1] = f([c.x1, c.y1]);
      [c.x2, c.y2] = f([c.x2, c.y2]);
      break;
    case "poly":
      c.pts = c.pts.map(f);
      // A mirror turns each arc the other way round.
      if (c.bulge) c.bulge = c.bulge.map((v) => (v ? -v : 0));
      break;
    case "path":
      c.pts = c.pts.map((q) => {
        const [x, y] = f([q.x, q.y]);
        return { ...q, x, y };
      });
      c.segs = c.segs.map((sg) => {
        const out = sg.bulge ? { ...sg, bulge: -sg.bulge } : sg;
        // A spline is mirrored point by point; the segment still runs from its point a to its point b.
        return out.spline ? { ...out, spline: mapSpline(out.spline, (q) => reflectRaw(q, a, b)) } : out;
      });
      break;
  }
  return c;
}

/** The turn of a rectangle: a rectangle looks the same turned by half a turn, so the angle is kept in (-90, 90]. */
function normRot(deg: number): number {
  let v = ((deg % 180) + 180) % 180;
  if (v > 90) v -= 180;
  return r6(v);
}

/** A copy of a shape moved by (dx, dy) and turned by `deg` degrees counterclockwise about `center`. */
function placed(p: Profile, dx: number, dy: number, deg: number, center: V2): Profile {
  const c = copyOf(p);
  const t = (deg * Math.PI) / 180;
  const cs = Math.cos(t);
  const sn = Math.sin(t);
  const f = (q: V2): V2 => {
    const w = sub(q, center);
    return pt6([center[0] + w[0] * cs - w[1] * sn + dx, center[1] + w[0] * sn + w[1] * cs + dy]);
  };
  switch (c.type) {
    case "rect":
      [c.x, c.y] = f([c.x, c.y]);
      if (deg) c.rot = normRot((c.rot ?? 0) + deg);
      if (!c.rot) delete c.rot;
      break;
    case "circle":
      [c.x, c.y] = f([c.x, c.y]);
      break;
    case "text": {
      // Text turns all the way round with the pattern.
      [c.x, c.y] = f([c.x, c.y]);
      const r = ((((c.rot ?? 0) + deg + 180) % 360) + 360) % 360 - 180;
      c.rot = r6(r === -180 ? 180 : r);
      if (!c.rot) delete c.rot;
      break;
    }
    case "slot":
      [c.x1, c.y1] = f([c.x1, c.y1]);
      [c.x2, c.y2] = f([c.x2, c.y2]);
      break;
    case "poly":
      c.pts = c.pts.map(f);
      break;
    case "path":
      c.pts = c.pts.map((q) => {
        const [x, y] = f([q.x, q.y]);
        return { ...q, x, y };
      });
      c.segs = c.segs.map((sg) =>
        sg.spline
          ? { ...sg, spline: mapSpline(sg.spline, (q) => { const w = sub(q, center); return [center[0] + w[0] * cs - w[1] * sn + dx, center[1] + w[0] * sn + w[1] * cs + dy] as V2; }) }
          : sg,
      );
      break;
  }
  return c;
}

/** A copy of a shape moved by (dx, dy). */
export function movedProfile(p: Profile, dx: number, dy: number): Profile {
  return placed(p, dx, dy, 0, [0, 0]);
}

export type SketchPattern = { kind: "linear"; count: number; dx: number; dy: number } | { kind: "circular"; count: number; center: V2; angle: number };

/**
 * The copies of a pattern of a shape, the shape itself left out. Linear: count shapes in all, each `dx`, `dy` on
 * from the one before. Circular: count shapes in all about `center`, spread evenly over `angle` degrees (a full
 * turn spaces them evenly round the circle; a smaller angle puts the last copy at the end of the angle).
 */
export function patternProfiles(p: Profile, spec: SketchPattern): Profile[] {
  const n = Math.max(1, Math.floor(spec.count));
  const out: Profile[] = [];
  for (let k = 1; k < n; k++) {
    if (spec.kind === "linear") out.push(placed(p, spec.dx * k, spec.dy * k, 0, [0, 0]));
    else {
      const full = Math.abs(Math.abs(spec.angle) - 360) < 1e-9;
      const step = full ? spec.angle / n : spec.angle / (n - 1);
      out.push(placed(p, 0, 0, step * k, spec.center));
    }
  }
  return out;
}
