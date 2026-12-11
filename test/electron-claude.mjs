// Desktop app: the Claude box runs Claude Code with its tools. A stand-in for the claude command (fixtures/
// fake-claude.mjs) reports tool uses, "downloads" a STEP file into the Mill downloads folder and answers with an
// addFile action. The box shows each tool use while Claude works, Send becomes Stop, the file comes in as one undo
// step beside the parts there, and Stop ends a request with nothing applied.
// Run: node test/electron-claude.mjs [path to the app]
import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// The app runs out of sight (no window in view, no Dock icon); MILL_SHOW=1 shows it.
if (!process.env.MILL_SHOW) process.env.MILL_HIDDEN = "1";

const appPath = process.argv[2];
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "mill-claude-profile-"));
const work = fs.mkdtempSync(path.join(os.tmpdir(), "mill-claude-dl-"));
const log = path.join(work, "..", `${path.basename(work)}.log`);
const env = { ...process.env, MILL_CLAUDE: path.resolve("test/fixtures/fake-claude.mjs"), MILL_CLAUDE_DIR: work, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_STEP: path.resolve("test/fixtures/blocks.step") };
const args = [`--user-data-dir=${profile}`];
const app = await electron.launch(appPath ? { executablePath: appPath, args, env } : { args: [".", ...args], env });
const page = await app.firstWindow();
const errors = [];
page.on("console", (m) => { if (m.type() === "error" && !/WebGL context/.test(m.text())) errors.push(m.text()); });
page.on("pageerror", (e) => errors.push("PAGEERROR " + e.message));
const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 5).join(" | ")}`); await page.screenshot({ path: `test/shots/fail-electron-claude-${name.replace(/\W+/g, "_")}.png` }); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const a = m.asm; return ${expr}; })()`);

await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
const XY = { kind: "base", name: "XY" };
const plate = { format: "mill-part", version: 1, name: "Plate", units: "mm", features: [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 5, op: "add" }] };
const rig = { format: "mill-assembly", version: 1, name: "rig", units: "mm", parts: [{ id: "pP", name: "Plate", doc: plate }],
  instances: [{ id: "a", part: "pP", name: "Plate:1", pos: [0, 0, 0], quat: [0, 0, 0, 1] }] };
await page.evaluate((text) => window.mill.runCommand("open-document", { name: "rig.millasm", text, path: null }), JSON.stringify(rig));
await page.waitForFunction(() => window.mill.asm.active && window.mill.viewer.placed.size === 1, null, { timeout: 60000 });
await page.waitForTimeout(400);

const send = async (request) => {
  if (!(await page.isVisible("#assist-input"))) await page.click("#assistbtn");
  await page.fill("#assist-input", request);
  await page.click("#assist-send");
  await page.waitForFunction(() => document.querySelector("#assist").classList.contains("busy"), null, { timeout: 10000 });
};
const idle = () => page.waitForFunction(() => !document.querySelector("#assist").classList.contains("busy"), null, { timeout: 60000 });

await step("each tool Claude uses shows in the box, Send becomes Stop, and the request leaves the input", async () => {
  await send("find the blocks STEP file on the web and add the blocks");
  await page.waitForFunction(() => /Downloading blocks\.step/.test(document.getElementById("assist-note").textContent), null, { timeout: 10000 });
  assert.equal(await page.textContent("#assist-send"), "Stop");
  assert.equal(await page.inputValue("#assist-input"), "");
  assert.match(await page.textContent("#assist-past"), /find the blocks STEP file/);
  await idle();
  assert.equal(await page.textContent("#assist-send"), "Send");
  assert.equal(await page.inputValue("#assist-input"), "");
});

await step("Claude Code runs with its tools and no permission prompts, in its own folder, with git kept below the home folder", async () => {
  const run = JSON.parse(fs.readFileSync(log, "utf8").trim().split("\n")[0]);
  assert.equal(fs.realpathSync(run.cwd), fs.realpathSync(work));
  assert.ok(run.args.includes("--append-system-prompt"));
  assert.equal(run.args[run.args.indexOf("--permission-mode") + 1], "bypassPermissions");
  assert.ok(!run.args.includes("--tools") && !run.args.includes("--strict-mcp-config") && !run.args.includes("--setting-sources"));
  assert.match(run.prompt, /Request: find the blocks/);
  assert.ok(run.gitCeiling.split(":").includes(os.homedir()), run.gitCeiling);
});

await step("Mill's skill sits in the folder where Claude works, and the prompt asks Claude to read the skill", async () => {
  const placed = path.join(work, ".claude", "skills", "mill", "SKILL.md");
  assert.equal(fs.readFileSync(placed, "utf8"), fs.readFileSync(path.resolve("electron/claude/skills/mill/SKILL.md"), "utf8"));
  const run = JSON.parse(fs.readFileSync(log, "utf8").trim().split("\n")[0]);
  assert.match(run.args[run.args.indexOf("--append-system-prompt") + 1], /read the skill named mill/);
});

await step("the downloaded STEP file comes in beside the plate, as one undo step", async () => {
  assert.equal(await page.textContent("#assist-note .assist-brief-text"), "3 parts added");
  assert.equal(await page.textContent("#assist-note .assist-done"), "Done");
  assert.equal(await st("a.asm.instances.length"), 4);
  // The blocks keep their places relative to each other and sit clear of the plate.
  const boxes = await st("a.asm.instances.filter((i) => i.id !== 'a').map((i) => a.placedBoxOf(i))");
  assert.ok(boxes.every((b) => b && b.min[0] > 30), JSON.stringify(boxes));
  await page.evaluate(() => window.mill.asm.undo());
  await page.waitForTimeout(300);
  assert.equal(await st("a.asm.instances.length"), 1);
});

await step("Stop ends a request with nothing applied, and the request returns to the input", async () => {
  fs.writeFileSync(path.join(work, "slow"), "");
  await send("add the blocks again");
  await page.waitForFunction(() => /Downloading blocks\.step/.test(document.getElementById("assist-note").textContent), null, { timeout: 10000 });
  // While Claude works, dots come and go after the line.
  const dots = new Set();
  for (let k = 0; k < 8; k++) {
    dots.add(await page.evaluate(() => getComputedStyle(document.getElementById("assist-note"), "::after").content));
    await page.waitForTimeout(150);
  }
  assert.ok(dots.size >= 3, `the dots change: ${[...dots].join(" ")}`);
  const t0 = Date.now();
  await page.click("#assist-send");
  await idle();
  assert.ok(Date.now() - t0 < 10000);
  assert.match(await page.textContent("#assist-note"), /Stopped/);
  assert.equal(await st("a.asm.instances.length"), 1);
  assert.equal(await page.inputValue("#assist-input"), "add the blocks again", "a stopped request comes back to the input");
  fs.rmSync(path.join(work, "slow"));
});

await step("a skill file the user edited stays as edited", async () => {
  const placed = path.join(work, ".claude", "skills", "mill", "SKILL.md");
  const edited = fs.readFileSync(placed, "utf8") + "\n- My shop holds 0.05 mm.\n";
  fs.writeFileSync(placed, edited);
  await send("add the blocks once more");
  await idle();
  assert.equal(fs.readFileSync(placed, "utf8"), edited);
});

console.log(results.join("\n"));
console.log(errors.length ? `console errors:\n${errors.join("\n")}` : "console errors: none");
await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
await app.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
