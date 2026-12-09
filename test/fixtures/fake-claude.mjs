#!/usr/bin/env node
// A stand-in for the Claude Code command in the desktop tests of the Claude box. It writes its arguments, working
// folder, git ceiling and prompt to FAKE_CLAUDE_LOG, reports two tool uses as stream-json events, "downloads" FAKE_CLAUDE_STEP
// into the working folder and answers with an addFile action for the copy. A file named "slow" in the working
// folder makes it wait a minute before the answer (for Stop).
import fs from "node:fs";
import path from "node:path";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (o) => process.stdout.write(JSON.stringify(o) + "\n");
let prompt = "";
for await (const chunk of process.stdin) prompt += chunk;
if (process.env.FAKE_CLAUDE_LOG) fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), gitCeiling: process.env.GIT_CEILING_DIRECTORIES || "", prompt }) + "\n");
say({ type: "system", subtype: "init", cwd: process.cwd(), tools: ["Bash", "WebFetch", "WebSearch"] });
say({ type: "assistant", message: { content: [{ type: "tool_use", name: "WebSearch", input: { query: "blocks STEP file" } }] } });
await wait(600);
const file = path.join(process.cwd(), "blocks.step");
fs.copyFileSync(process.env.FAKE_CLAUDE_STEP, file);
say({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: `curl -L -o ${file} https://example.com/blocks.step`, description: "Downloading blocks.step" } }] } });
await wait(600);
if (fs.existsSync(path.join(process.cwd(), "slow"))) await wait(60000);
const answer = { note: "Downloaded blocks.step and added the three blocks.", actions: [{ do: "addFile", path: file }] };
say({ type: "result", subtype: "success", is_error: false, result: "I found the file.\n```json\n" + JSON.stringify(answer) + "\n```" });
