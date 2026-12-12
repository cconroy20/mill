// Shared approximate-equality assertions. Each factory takes the default tolerance of the calling file
// and returns a checker (a, b, tol = default, label = "") that throws when a differs from b by more than tol.
// nearRel scales the tolerance by max(1, |b|); nearAbs uses tol as is. Pass strict = true for "<" in place of "<=".
import assert from "node:assert/strict";

const within = (d: number, limit: number, strict: boolean) => (strict ? d < limit : d <= limit);

export const nearRel = (defaultTol: number, strict = false) =>
  (a: number, b: number, tol = defaultTol, label = ""): void =>
    assert.ok(within(Math.abs(a - b), tol * Math.max(1, Math.abs(b)), strict), `${label} expected ${b}, got ${a}`.trim());

export const nearAbs = (defaultTol: number, strict = false) =>
  (a: number, b: number, tol = defaultTol, label = ""): void =>
    assert.ok(within(Math.abs(a - b), tol, strict), `${label} expected ${b}, got ${a}`.trim());

// Component-wise absolute comparison of two arrays.
export const nearVec = (defaultTol: number, strict = false) =>
  (a: number[], b: number[], tol = defaultTol): void =>
    assert.ok(a.every((v, k) => within(Math.abs(v - b[k]), tol, strict)), `expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
