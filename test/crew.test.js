import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { resumePoint, runCycle, savedCheckpoint } from "../src/crew.js";
import { crewContext, fakeAgents } from "./fixtures/crash-child.js";
import { tempDir } from "./helpers.js";

const CHILD = fileURLToPath(new URL("./fixtures/crash-child.js", import.meta.url));
const calls = (dir) => (existsSync(join(dir, "calls.txt")) ? readFileSync(join(dir, "calls.txt"), "utf8").trim().split("\n") : []);

async function killDuringFix(dir) {
  const child = spawn(process.execPath, [CHILD, dir], { stdio: "ignore", env: { ...process.env, NODE_NO_WARNINGS: "1" } });
  const exited = new Promise((resolveExit) => child.once("exit", (code, signal) => resolveExit({ code, signal })));
  for (const started = Date.now(); !calls(dir).includes("fix"); ) {
    if (child.exitCode !== null || Date.now() - started > 30_000) throw new Error("the crew never reached the fixer");
    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
  }
  child.kill("SIGKILL");
  return exited;
}

test("pull the plug during the fix step: the cycle resumes there and repeats no finished step", async () => {
  const dir = tempDir();
  await killDuringFix(dir);
  assert.deepEqual(calls(dir), ["scout", "triage", "fix"]);

  const ctx = crewContext(dir);
  const saved = savedCheckpoint(ctx.config, 1);
  assert.deepEqual(resumePoint(saved.checkpoint), { stepId: "fix", step: 3, of: 7 });

  const resumed = await runCycle(ctx, 1, { agents: fakeAgents(dir, { fixerHangs: false }) });
  assert.equal(resumed.status, "succeeded");
  assert.deepEqual(calls(dir), ["scout", "triage", "fix", "fix", "verify"], "only the step in flight runs again");
  const report = readFileSync(resumed.output.path, "utf8");
  assert.match(report, /Good morning/);
  assert.equal(savedCheckpoint(ctx.config, 1).checkpoint.phase, "finished");
});
