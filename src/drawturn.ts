// How a part from another program's file lies on its sheet of an assembly drawing. Such a part keeps the frame of the
// program that made it, which may stand the part on end or at a slant. The drawing takes the part as it sits in the
// assembly and turns it by the least angle that squares its main faces with the views.
import type { FaceMeta } from "./engine.ts";
import type { TextMark } from "./drawcheck.ts";
import type { V3 } from "./model.ts";
import { mulQuat, normQuat, rotate } from "./assembly.ts";
import type { Quat } from "./assembly.ts";

/** Directions closer than this (as the cosine of the angle) are one direction. */
const SAME = Math.cos((0.5 * Math.PI) / 180);
/** Directions within 0.5 degrees of square to one another have a cosine below this. */
const ACROSS = Math.sin((0.5 * Math.PI) / 180);
/** A face group with less than this share of the area of the largest group does not square the part. */
const MAIN = 0.25;
/** The most face groups tried as the main direction of the part, largest first. */
const MOST = 8;

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 => {
  const n = Math.hypot(a[0], a[1], a[2]);
  return n > 1e-12 ? [a[0] / n, a[1] / n, a[2] / n] : [0, 0, 0];
};

/**
 * The lines of the faces of a part, largest area first: the normals of the flat faces and the axes of the round
 * faces, a direction and its opposite counted as one line.
 */
export function faceLines(faces: readonly FaceMeta[]): { d: V3; area: number }[] {
  const lines: { d: V3; area: number }[] = [];
  // The lines by cells 0.01 wide in each component of the direction. Two directions within 0.5 degrees of one another
  // differ by less than 0.0087 in each component, so they lie in the same cell or in neighboring cells. A part made
  // of many small flat faces (a solid from a mesh) has thousands of directions.
  const cells = new Map<number, number[]>();
  const cell = (i: number, j: number, k: number) => (i + 101) * 41209 + (j + 101) * 203 + (k + 101);
  const find = (d: V3): number => {
    for (const s of [1, -1]) {
      const i = Math.round(s * d[0] * 100), j = Math.round(s * d[1] * 100), k = Math.round(s * d[2] * 100);
      for (let di = -1; di <= 1; di++)
        for (let dj = -1; dj <= 1; dj++)
          for (let dk = -1; dk <= 1; dk++) {
            const list = cells.get(cell(i + di, j + dj, k + dk));
            if (list) for (const n of list) if (Math.abs(dot(lines[n].d, d)) > SAME) return n;
          }
    }
    return -1;
  };
  for (const f of faces) {
    const raw = f.planar ? f.n : f.axis?.d;
    if (!raw || !(f.area > 0)) continue;
    const d = unit(raw);
    if (!d[0] && !d[1] && !d[2]) continue;
    const k = find(d);
    if (k >= 0) lines[k].area += f.area;
    else {
      const key = cell(Math.round(d[0] * 100), Math.round(d[1] * 100), Math.round(d[2] * 100));
      const list = cells.get(key);
      if (list) list.push(lines.length);
      else cells.set(key, [lines.length]);
      lines.push({ d, area: f.area });
    }
  }
  return lines.sort((a, b) => b.area - a.area);
}

/** The rotations that take the three axes to the three axes, signs included: 24 in all. */
const SQUARE: { perm: number[]; sign: number[] }[] = (() => {
  const out: { perm: number[]; sign: number[] }[] = [];
  const perms = [[0, 1, 2], [1, 2, 0], [2, 0, 1], [0, 2, 1], [2, 1, 0], [1, 0, 2]];
  for (const [k, perm] of perms.entries()) {
    const odd = k >= 3 ? -1 : 1;
    for (let s = 0; s < 8; s++) {
      const sign = [s & 1 ? -1 : 1, s & 2 ? -1 : 1, s & 4 ? -1 : 1];
      if (odd * sign[0] * sign[1] * sign[2] > 0) out.push({ perm, sign });
    }
  }
  return out;
})();

/** The rotation with the given rows (a rotation matrix), as a quaternion. */
function quatOfRows(m: [V3, V3, V3]): Quat {
  const t = m[0][0] + m[1][1] + m[2][2];
  let q: Quat;
  if (t > 0) {
    const s = Math.sqrt(t + 1) * 2;
    q = [(m[2][1] - m[1][2]) / s, (m[0][2] - m[2][0]) / s, (m[1][0] - m[0][1]) / s, s / 4];
  } else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
    const s = Math.sqrt(1 + m[0][0] - m[1][1] - m[2][2]) * 2;
    q = [s / 4, (m[0][1] + m[1][0]) / s, (m[0][2] + m[2][0]) / s, (m[2][1] - m[1][2]) / s];
  } else if (m[1][1] > m[2][2]) {
    const s = Math.sqrt(1 + m[1][1] - m[0][0] - m[2][2]) * 2;
    q = [(m[0][1] + m[1][0]) / s, s / 4, (m[1][2] + m[2][1]) / s, (m[0][2] - m[2][0]) / s];
  } else {
    const s = Math.sqrt(1 + m[2][2] - m[0][0] - m[1][1]) * 2;
    q = [(m[0][2] + m[2][0]) / s, (m[1][2] + m[2][1]) / s, s / 4, (m[1][0] - m[0][1]) / s];
  }
  return normQuat(q);
}

/** The turn of least angle that takes the unit direction `a` to the unit direction `b`. */
function turnBetween(a: V3, b: V3): Quat {
  const c = dot(a, b);
  if (c < -1 + 1e-12) {
    // Opposite directions: half a turn about any line square to both.
    const side = unit(cross(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
    return [side[0], side[1], side[2], 0];
  }
  const x = cross(a, b);
  return normQuat([x[0], x[1], x[2], 1 + c]);
}

/** Sides of a part whose lengths differ by less than this share count as one length for the turn of its drawing. */
const LEVEL = 0.02;

/** The angle between two rotations, in radians. */
function angleBetween(a: Quat, b: Quat): number {
  const c = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  return 2 * Math.acos(Math.min(1, c));
}

/**
 * How the drawing of a part turns the part from its own frame, given `quat`, the turn of a placement of the part in
 * the assembly, and the faces of the part. A main line of the faces (one of the MOST largest, with a share of at least
 * MAIN of the area of the largest) and the largest line square to that line make a frame of three directions. The part
 * is drawn with such a frame along the axes of the sheet, in the one of the 24 positions nearest to the placement. Given
 * `extent`, the width of the part along a direction of its own frame, only the positions that lay the part's longest
 * side across the sheet (X) and its shortest side into the sheet (Y, the depth of the front view) are taken: the front
 * view then shows the broad face of the part with its long side level. Sides within LEVEL of each other count as one
 * length. A
 * main line with no line square to it is turned onto the nearest axis by the least angle. Of the main lines, the one
 * that turns the part least sets the drawing. A part with no flat or round face is drawn as placed. Null when the part
 * is drawn in its own frame.
 */
export function drawingTurn(quat: Quat, faces: readonly FaceMeta[], extent?: (d: V3) => number): Quat | null {
  const at = normQuat(quat);
  const lines = faceLines(faces);
  let best: Quat = at;
  let bestAngle = Infinity;
  for (const main of lines.slice(0, MOST)) {
    if (main.area < MAIN * lines[0].area) break;
    const n1 = main.d;
    const square = lines.find((l) => Math.abs(dot(l.d, n1)) < ACROSS);
    let turn: Quat;
    if (square) {
      const n2 = unit([square.d[0] - dot(square.d, n1) * n1[0], square.d[1] - dot(square.d, n1) * n1[1], square.d[2] - dot(square.d, n1) * n1[2]]);
      const frame = [n1, n2, cross(n1, n2)];
      const placed = frame.map((n) => rotate(at, n));
      // The sheet axis each direction of the frame may take: X for the longest, Y for the shortest.
      const len = extent ? frame.map((d) => extent(d)) : null;
      const fits = (s: { perm: number[] }) => {
        if (!len) return true;
        const hi = Math.max(...len), lo = Math.min(...len);
        return s.perm.every((axis, j) => (axis === 0 ? len[j] >= hi * (1 - LEVEL) : axis === 1 ? len[j] <= lo * (1 + LEVEL) : true));
      };
      // The position whose matrix comes closest to that of the placement: the largest trace of the two together.
      let top = -Infinity;
      let pick = SQUARE[0];
      for (const s of SQUARE) {
        if (!fits(s)) continue;
        const score = s.sign[0] * placed[0][s.perm[0]] + s.sign[1] * placed[1][s.perm[1]] + s.sign[2] * placed[2][s.perm[2]];
        if (score > top + 1e-12) [top, pick] = [score, s];
      }
      // Row perm[j] of the matrix is the j-th direction of the frame with its sign.
      const rows: V3[] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
      for (let j = 0; j < 3; j++) rows[pick.perm[j]] = frame[j].map((x) => x * pick.sign[j]) as V3;
      turn = quatOfRows(rows as [V3, V3, V3]);
    } else {
      const v = unit(rotate(at, n1));
      const k = [0, 1, 2].reduce((a, b) => (Math.abs(v[b]) > Math.abs(v[a]) ? b : a), 0);
      const axis: V3 = [0, 0, 0];
      axis[k] = Math.sign(v[k]) || 1;
      turn = normQuat(mulQuat(turnBetween(v, axis), at));
    }
    const angle = angleBetween(turn, at);
    if (angle < bestAngle - 1e-9) [best, bestAngle] = [turn, angle];
  }
  return angleBetween(best, [0, 0, 0, 1]) < 1e-9 ? null : best;
}

/** A quaternion as an axis and an angle in degrees, for Shape.rotate. */
export function quatTurn(q: Quat): { axis: V3; deg: number } {
  const [x, y, z, w] = normQuat(q);
  const s = Math.hypot(x, y, z);
  if (s < 1e-12) return { axis: [0, 0, 1], deg: 0 };
  return { axis: [x / s, y / s, z / s], deg: (2 * Math.atan2(s, w) * 180) / Math.PI };
}

/** A text of a part, turned with the part about the origin. */
export function turnText(t: TextMark, q: Quat): TextMark {
  const r = (v: V3) => rotate(q, v);
  return { ...t, n: r(t.n), boxes: t.boxes.map((b) => ({ o: r(b.o), e: [r(b.e[0]), r(b.e[1]), r(b.e[2])] })) };
}
