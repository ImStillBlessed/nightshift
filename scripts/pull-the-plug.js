#!/usr/bin/env node
// The pull-the-plug test, scripted: start the crew, wait until it is in the middle of a job, kill
// the whole process tree without warning, then start it again and let it finish.
//
//   node scripts/pull-the-plug.js [--when <regex>] [--after <seconds>] [-- <night.js args>]
//
// --when   a log line that means "mid-job" (default: the fixer starting an attempt)
// --after  seconds to wait after that line before the kill (default 20)
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { nightIdFor } from "../src/log.js";

if (existsSync(".env")) process.loadEnvFile(".env");

const NIGHT = fileURLToPath(new URL("../night.js", import.meta.url));
const argv = process.argv.slice(2);
const option = (name, fallback) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback);
const passThrough = argv.includes("--") ? argv.slice(argv.indexOf("--") + 1) : ["--once"];
const when = new RegExp(option("--when", "fixer +\\S+: attempt \\d"));
const afterMs = Number(option("--after", "20")) * 1000;
const logFile = join(process.env.NIGHTSHIFT_RUNS_DIR || "runs", `${nightIdFor()}.log`);
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
const linesNow = () => (existsSync(logFile) ? readFileSync(logFile, "utf8").split(/\r?\n/).length : 0);

function killTree(pid) {
  // A fixed path, so the kill never depends on what PATH points to.
  const taskkill = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
  if (process.platform === "win32") spawnSync(taskkill, ["/pid", String(pid), "/t", "/f"], { stdio: "ignore" });
  else process.kill(-pid, "SIGKILL");
}

const start = (detached) => spawn(process.execPath, [NIGHT, ...passThrough], { stdio: "inherit", detached });

const before = linesNow();
console.log(`[plug] starting the crew; will pull the plug ${afterMs / 1000}s after a log line matches ${when}`);
const first = start(process.platform !== "win32");
for (;;) {
  if (first.exitCode !== null) {
    console.log("[plug] the crew finished before reaching the job; nothing to interrupt");
    process.exit(1);
  }
  const fresh = existsSync(logFile) ? readFileSync(logFile, "utf8").split(/\r?\n/).slice(Math.max(0, before - 1)) : [];
  if (fresh.some((line) => when.test(line))) break;
  await sleep(500);
}
await sleep(afterMs);
console.log(`\n[plug] *** pulling the plug on pid ${first.pid} (and everything it started) ***\n`);
killTree(first.pid);
await sleep(3000);
console.log("[plug] starting the crew again\n");
const second = start(false);
second.on("exit", (code) => process.exit(code ?? 1));
