// The fixer: hands each picked item to Tirion in its own git worktree, runs the target's checks,
// and commits the result on a nightshift/* branch. Every sub-step is journaled in the ledger before
// the next one starts, so a restarted process picks an item up at its first unfinished sub-step.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CommandSubagentRunner, LocalSandbox, createShellSubagentProfile } from "@future-agi/omega-core";
import { SEVERITY_RANK } from "../config.js";
import { run, tail } from "../exec.js";
import { baseRef, commitAll, freshWorktree, slugFor, worktreePath } from "../git.js";
import { readJson } from "../store.js";
import { summarizeAudit } from "./scout.js";

const STEPS = ["prepare", "install", "fix", "checks", "commit"];
const PROVIDER_KEY_PATTERN = /^(ANTHROPIC|OPENAI|GEMINI|GOOGLE|GROQ|MISTRAL|OPENROUTER|DEEPSEEK|XAI|OLLAMA)_/;

export function fixPrompt(item) {
  const feedback = item.feedback ? `\n\nAn earlier attempt was rejected. Fix these problems this time:\n${item.feedback}` : "";
  const rules =
    "\n\nRules: keep the change as small as possible. Do not commit, push, or create branches; the crew does that. " +
    "Do not update any dependency you were not asked to update. Run the repository's tests before you finish. " +
    (process.platform === "win32" ? "On this Windows machine, call npm as `npm.cmd` (PowerShell blocks npm.ps1). " : "") +
    "End with a two-sentence summary of what you changed and anything a reviewer should look at.";
  if (item.kind === "sonar") {
    const { issue } = item;
    return (
      `You are the Night Shift fixer. SonarQube reports this ${issue.type.toLowerCase().replace("_", " ")} ` +
      `(${issue.severity}, rule ${issue.rule}) in ${issue.file}${issue.line ? ` at line ${issue.line}` : ""}:\n\n  ${issue.message}\n\n` +
      `Fix it without changing behaviour.${rules}${feedback}`
    );
  }
  const advisories = item.advisories.map((a) => `- ${a.title} (${a.severity}) ${a.url}`).join("\n");
  const task =
    item.kind === "audit-fix"
      ? `Run \`npm audit fix\` (never with --force) to patch vulnerable transitive dependencies (${item.covers.join(", ")}).`
      : `Update the npm dependency \`${item.pkg}\` from ${item.from} to ${item.to} with \`npm install ${item.pkg}@${item.to}\`, keeping the version style package.json already uses.`;
  return (
    `You are the Night Shift fixer. ${task} It fixes these advisories:\n${advisories}\n\n` +
    `Then run the tests and the build. If the update breaks anything, fix the code so it works with the new version.${rules}${feedback}`
  );
}

function tirionEnv(config) {
  const env = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && (config.tirion.passEnv.includes(name) || PROVIDER_KEY_PATTERN.test(name))) env[name] = value;
  }
  return env;
}

async function tirionFix(config, item, promptDir) {
  mkdirSync(promptDir, { recursive: true });
  const stem = join(promptDir, `${slugFor(item.id)}-attempt-${item.attempts}`);
  writeFileSync(`${stem}.prompt.md`, fixPrompt(item));
  const timeoutSeconds = Math.round(config.tirion.timeoutMinutes * 60);
  const profile = createShellSubagentProfile({
    id: "tirion-fixer",
    name: "Tirion fixer",
    runtime: "code-agent",
    command: config.tirion.bin,
    args: [
      "--prompt", `@${stem}.prompt.md`,
      "--access", config.tirion.access,
      "--prompt-permission-mode", "allow-and-record",
      config.tirion.allowNetwork ? `--allow-network=${config.tirion.allowNetwork}` : "--allow-network",
      "--timeout", String(timeoutSeconds),
      "--quiet",
      "--output-last-message", `${stem}.answer.md`
    ],
    cwd: item.worktree,
    env: tirionEnv(config),
    timeoutMs: (timeoutSeconds + 120) * 1000
  });
  const sandbox = new LocalSandbox({ mode: "local", root: item.worktree, inheritEnv: false });
  const result = await new CommandSubagentRunner().run({ task: fixPrompt(item), stdin: "", profile, sandbox, parent: { agentId: "fixer" } });
  const answer = existsSync(`${stem}.answer.md`) ? readFileSync(`${stem}.answer.md`, "utf8").trim() : "";
  return { ok: result.status === "succeeded", summary: answer || tail(result.stdout || result.stderr, 6), tirionStatus: result.status, exitCode: result.exitCode };
}

async function offlineFix(item) {
  if (item.kind === "sonar") return { ok: true, skipped: true, summary: "the offline fixer cannot edit code; left for Tirion" };
  const exact = item.kind === "dependency" && /^\d/.test(item.from);
  const args = item.kind === "audit-fix" ? ["audit", "fix"] : ["install", `${item.pkg}@${item.to}`, ...(exact ? ["--save-exact"] : [])];
  const result = await run("npm", args, { cwd: item.worktree, timeoutMs: 10 * 60_000 });
  // `npm audit fix` exits 1 while advisories that need --force remain; the audit check decides.
  const ok = item.kind === "audit-fix" ? result.code === 0 || result.code === 1 : result.ok;
  return { ok, summary: `npm ${args.join(" ")} exited ${result.code}` };
}

const UNATTENDED_FIX = new Set(["update", "audit-fix"]);

/**
 * What npm audit still reports, after the fix, for the packages this item covers. `fixable` could
 * still be fixed within the major version, so the fix is incomplete and fails the check.
 * `stillVulnerable` needs a major upgrade or has no fix yet: the update stands, but the report says
 * the package is still vulnerable, so a partial fix is never reported as a full one.
 */
export function auditAfterFix(audit, item, minSeverity) {
  const left = summarizeAudit(audit).filter((v) => item.covers.includes(v.name) && SEVERITY_RANK[v.severity] >= SEVERITY_RANK[minSeverity]);
  const fixable = left.filter((v) => UNATTENDED_FIX.has(v.fix.kind));
  const stillVulnerable = left
    .filter((v) => !UNATTENDED_FIX.has(v.fix.kind))
    .map((v) => ({
      name: v.name,
      severity: v.severity,
      advisories: v.advisories.length,
      fix: v.fix.kind === "major" ? `needs a major upgrade to ${v.fix.pkg}@${v.fix.version}` : "no fixed version published yet"
    }));
  return { fixable, stillVulnerable };
}

async function remainingAdvisories(config, item) {
  const audit = await run("npm", ["audit", "--json"], { cwd: item.worktree, timeoutMs: 5 * 60_000 });
  return auditAfterFix(JSON.parse(audit.stdout || "{}"), item, config.minSeverity);
}

function auditCheck({ fixable, stillVulnerable }) {
  const parts = [];
  if (fixable.length) parts.push(`still vulnerable: ${fixable.map((v) => v.name).join(", ")}`);
  if (stillVulnerable.length) parts.push(`partly fixed, still vulnerable: ${stillVulnerable.map((v) => `${v.name} (${v.severity}, ${v.fix})`).join(", ")}`);
  return { name: "audit", ok: fixable.length === 0, output: parts.join("; ") || "advisories fixed" };
}

async function runChecks(config, item) {
  const manifest = JSON.parse(readFileSync(join(item.worktree, "package.json"), "utf8"));
  const results = [];
  for (const name of config.checks.filter((check) => manifest.scripts?.[check])) {
    const result = await run("npm", ["run", name], { cwd: item.worktree, timeoutMs: 20 * 60_000 });
    results.push({ name, ok: result.ok, output: tail(`${result.stdout}\n${result.stderr}`, 15) });
  }
  let stillVulnerable = [];
  if (item.kind !== "sonar") {
    const audit = await remainingAdvisories(config, item);
    stillVulnerable = audit.stillVulnerable;
    results.push(auditCheck(audit));
  }
  const summary = results.map((r) => `${r.ok ? "passed" : "FAILED"}: ${r.name}`).join(", ");
  return { ok: results.every((r) => r.ok), results, summary, stillVulnerable };
}

function commitMessage(item) {
  const footer = "\n\nFixed overnight by the Night Shift crew (Omega) with Tirion.";
  if (item.kind === "sonar") return `refactor: ${item.issue.message.slice(0, 60)} (${item.issue.rule})${footer}`;
  const advisories = item.advisories.map((a) => `- ${a.title} ${a.url}`).join("\n");
  const subject = item.kind === "audit-fix" ? "fix(deps): npm audit fix for transitive advisories" : `fix(deps): update ${item.pkg} ${item.from} -> ${item.to}`;
  return `${subject}\n\nAdvisories:\n${advisories}${footer}`;
}

/** The real side effects. Tests pass their own ops to drive the same journaling logic. */
export function realFixOps(config, cycleDir) {
  return {
    worktreeExists: (item) => Boolean(item.worktree) && existsSync(join(item.worktree, ".git")),
    async prepare(item) {
      const path = worktreePath(config, slugFor(item.id));
      const base = await freshWorktree(config, { path, branch: item.branch, ref: await baseRef(config) });
      return { ok: true, worktree: path, base };
    },
    async install(item) {
      const result = await run("npm", ["ci", "--no-audit", "--no-fund"], { cwd: item.worktree, timeoutMs: 15 * 60_000 });
      return { ok: result.ok, summary: tail(result.stderr || result.stdout, 4) };
    },
    fix: (item) => (config.fixer === "tirion" ? tirionFix(config, item, join(cycleDir, "tirion")) : offlineFix(item)),
    checks: (item) => runChecks(config, item),
    async commit(item) {
      const sha = await commitAll(config, item.worktree, commitMessage(item));
      return { ok: true, sha };
    }
  };
}

function failureFeedback(step, result) {
  if (step === "checks") return result.results.filter((r) => !r.ok).map((r) => `${r.name} failed:\n${r.output}`).join("\n\n");
  return `${step} failed: ${result.summary ?? "unknown error"}`;
}

function startAttempt(ctx, item) {
  const { ledger, log } = ctx;
  if (item.status === "fixing" && ctx.ops.worktreeExists(item)) {
    const next = STEPS.find((step) => !ledger.stepDone(item.id, step));
    log.write("fixer", `${item.id}: picking up attempt ${item.attempts} at '${next}' (step ${STEPS.indexOf(next) + 1} of ${STEPS.length})`);
    return;
  }
  // A stale item (its base moved on) is redone on the latest base without using up an attempt.
  const attempts = ["fixing", "stale"].includes(item.status) ? item.attempts : item.attempts + 1;
  ledger.resetSteps(item.id);
  ledger.upsert(item.id, { status: "fixing", attempts, branch: `nightshift/${slugFor(item.id)}` });
  log.write("fixer", `${item.id}: ${item.status === "stale" ? `redoing attempt ${attempts} on the latest base` : `attempt ${attempts} of ${ctx.config.maxAttempts}`}`);
}

function finishFailed(ctx, item, step, result) {
  const feedback = failureFeedback(step, result);
  const gaveUp = item.attempts >= ctx.config.maxAttempts;
  ctx.ledger.upsert(item.id, { status: gaveUp ? "gave-up" : "rework", feedback, note: `${step} failed on attempt ${item.attempts}` });
  ctx.log.write("fixer", `${item.id}: ${step} failed, ${gaveUp ? "giving up, flagged for you" : "will retry next cycle"}`, { feedback });
  return gaveUp ? "gave-up" : "rework";
}

export async function fixOne(ctx, id) {
  const { ledger, log, ops } = ctx;
  startAttempt(ctx, ledger.get(id));
  for (const step of STEPS) {
    if (ledger.stepDone(id, step)) continue;
    const item = ledger.get(id);
    const result = await ops[step](item);
    ledger.markStep(id, step, { ok: result.ok, summary: result.summary, sha: result.sha });
    if (step === "prepare") ledger.upsert(id, { worktree: result.worktree, base: result.base });
    if (!result.ok) return finishFailed(ctx, ledger.get(id), step, result);
    if (result.skipped) {
      ledger.upsert(id, { status: "no-change", note: result.summary });
      log.write("fixer", `${id}: ${result.summary}`);
      return "no-change";
    }
    if (step === "fix") log.write("fixer", `${id}: ${ctx.config.fixer === "tirion" ? "Tirion" : "offline fixer"} done: ${String(result.summary).split("\n")[0].slice(0, 160)}`);
    if (step === "checks") {
      log.write("fixer", `${id}: checks passed (${result.results.map((r) => r.name).join(", ") || "none"})`);
      const still = result.stillVulnerable ?? [];
      ledger.upsert(id, { stillVulnerable: still });
      for (const v of still) log.write("fixer", `${id}: partly fixed: ${v.name} is still ${v.severity} (${v.advisories} advisories left, ${v.fix}), flagged for you`);
    }
  }
  const sha = ledger.get(id).steps.commit.sha;
  if (!sha) {
    ledger.upsert(id, { status: "no-change", note: "the fix changed no files" });
    log.write("fixer", `${id}: nothing changed, closed`);
    return "no-change";
  }
  ledger.upsert(id, { status: "fixed", sha, feedback: undefined });
  log.write("fixer", `${id}: committed ${sha.slice(0, 7)} on ${ledger.get(id).branch}`);
  return "fixed";
}

export async function runFixer({ config, ledger, log, cycleDir, ops = realFixOps(config, cycleDir) }) {
  const plan = readJson(join(cycleDir, "triage.json"));
  const outcomes = {};
  for (const id of plan.picked) {
    const status = ledger.get(id)?.status;
    if (!["queued", "fixing", "rework", "stale"].includes(status)) {
      log.write("fixer", `${id}: already ${status}, skipped`);
      continue;
    }
    try {
      outcomes[id] = await fixOne({ config, ledger, log, ops }, id);
    } catch (error) {
      outcomes[id] = finishFailed({ config, ledger, log }, ledger.get(id), "fix", { summary: error.message });
    }
  }
  const count = (s) => Object.values(outcomes).filter((o) => o === s).length;
  return { worked: Object.keys(outcomes).length, fixed: count("fixed"), rework: count("rework"), gaveUp: count("gave-up") };
}
