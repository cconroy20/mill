// The movie of the modes of an analysis (movie.ts makeModeMovie): the speeds of the modes keep the ratio of their
// frequencies, and the grid of the panels draws the model as large as the frame allows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MODE_MIN_FRAMES, MOVIE_FPS, modeGrid, modePeriods } from "../src/movie.ts";

test("the modes swing at speeds in the ratio of their frequencies", () => {
  const p = modePeriods([100, 200, 250], 1.2);
  assert.ok(Math.abs(p[0] - 1.2) < 1e-12, "the lowest mode swings as in the window");
  assert.ok(Math.abs(p[0] / p[1] - 2) < 1e-12 && Math.abs(p[0] / p[2] - 2.5) < 1e-12);
});

test("the highest mode keeps enough frames per swing; the lowest slows to keep the ratio", () => {
  const p = modePeriods([100, 2000], 1.2);
  assert.ok(Math.abs(p[1] * MOVIE_FPS - MODE_MIN_FRAMES) < 1e-9);
  assert.ok(Math.abs(p[0] / p[1] - 20) < 1e-9);
});

test("the grid of the panels", () => {
  // A wide model in a 16:9 frame: panels stacked in rows; a tall model: panels side by side.
  assert.deepEqual(modeGrid(1, 3840, 2160, 1, 1), { cols: 1, rows: 1 });
  assert.deepEqual(modeGrid(3, 3840, 2160, 1, 1), { cols: 3, rows: 1 });
  assert.deepEqual(modeGrid(4, 3840, 2160, 1, 1), { cols: 2, rows: 2 });
  assert.deepEqual(modeGrid(3, 3840, 2160, 10, 1), { cols: 1, rows: 3 });
  assert.deepEqual(modeGrid(6, 3840, 2160, 1, 1), { cols: 3, rows: 2 });
  const g = modeGrid(5, 3840, 2160, 1, 1);
  assert.ok(g.cols * g.rows >= 5 && (g.cols - 1) * g.rows < 5);
});
