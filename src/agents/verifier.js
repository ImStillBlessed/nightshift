// The verifier: nothing reaches the base branch until SonarQube passes it.
//   branch policy -> the committed branch waits for a human
//   pr policy     -> push and open a pull request, then wait for a human
//   sonar policy  -> push, open a pull request, wait for the SonarQube quality gate on that exact
//                    commit, merge only when it passes; a failed gate goes back to the fixer with
//                    SonarQube's findings as feedback
//   a branch made from an older base (another fix was merged since) is never merged as it is: it
//   goes back to the fixer as 'stale' and is redone on the latest base, so every merge was tested
//   on exactly what it lands on
import { run, tail } from "../exec.js";
import { baseRef, git, removeWorktree } from "../git.js";
import { openIssues, pullRequestGate } from "../sonar.js";

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

async function gh(cwd, args) {
  const result = await run("gh", args, { cwd, timeoutMs: 2 * 60_000 });
  if (!result.ok) throw new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${tail(result.stderr || result.stdout, 4)}`);
  return result.stdout.trim();
}

function prBody(item) {
  const why =
    item.kind === "sonar"
      ? `SonarQube issue \`${item.issue.rule}\` in \`${item.issue.file}\`: ${item.issue.message}`
      : item.advisories.map((a) => `- **${a.severity}** ${a.title}: ${a.url}`).join("\n");
  const checks = (item.steps.checks?.summary ?? "").toString();
  return `Opened overnight by the Night Shift crew.\n\n### Why\n${why}\n\n### What Tirion changed\n${item.steps.fix?.summary ?? ""}\n\n${checks}\n\nThis pull request is merged only if the SonarQube quality gate passes.`;
}

export function realVerifyOps(config) {
  const { sonar } = config;
  return {
    async push(item) {
      await git(item.worktree, ["push", "--force", config.github.remote, `HEAD:refs/heads/${item.branch}`]);
      return { ok: true, sha: item.sha };
    },
    async openPullRequest(item) {
      const existing = await run("gh", ["pr", "view", item.branch, "--json", "number,url,state"], { cwd: config.targetRepo });
      if (existing.ok) {
        const pr = JSON.parse(existing.stdout);
        if (pr.state === "OPEN") return { ok: true, number: pr.number, url: pr.url };
      }
      const title = item.kind === "sonar" ? `Night Shift: ${item.issue.message.slice(0, 60)}` : `Night Shift: ${item.id.replace(/^dep:/, "update ")}`;
      const url = await gh(config.targetRepo, ["pr", "create", "--base", config.baseBranch, "--head", item.branch, "--title", title, "--body", prBody(item)]);
      const number = Number(url.split("/").pop());
      return { ok: true, number, url };
    },
    async waitForGate(item) {
      const deadline = Date.now() + sonar.gateTimeoutMinutes * 60_000;
      while (Date.now() < deadline) {
        const gate = await pullRequestGate(sonar, { number: item.pr.number, sha: item.sha }).catch(() => undefined);
        if (gate) return gate;
        await sleep(30_000);
      }
      return undefined;
    },
    async gateFeedback(item, gate) {
      const issues = await openIssues(sonar, { pullRequest: item.pr.number }).catch(() => []);
      const lines = issues.slice(0, 15).map((i) => `- ${i.file}:${i.line ?? "?"} ${i.rule} ${i.message}`);
      return `The SonarQube quality gate failed: ${gate.failed.join("; ") || gate.status}.\n${lines.join("\n")}`;
    },
    async merge(item) {
      await gh(config.targetRepo, ["pr", "merge", String(item.pr.number), "--squash", "--delete-branch"]);
      return { ok: true };
    },
    async upToDate(item) {
      const ref = await baseRef(config);
      const result = await run("git", ["merge-base", "--is-ancestor", ref, item.sha], { cwd: config.targetRepo });
      return result.code === 0;
    },
    cleanup: (item) => (item.worktree ? removeWorktree(config, item.worktree) : undefined)
  };
}

async function once(ledger, id, step, action) {
  const done = ledger.get(id).steps[step];
  if (done) return done;
  const result = await action(ledger.get(id));
  ledger.markStep(id, step, result);
  return result;
}

async function settle(ctx, id, status, note) {
  ctx.ledger.upsert(id, { status, note });
  ctx.log.write("verifier", `${id}: ${note}`);
  await ctx.ops.cleanup(ctx.ledger.get(id));
  return status;
}

async function gate(ctx, id) {
  const { ledger, log, ops, config } = ctx;
  const item = ledger.get(id);
  if (!(await ops.upToDate(item))) {
    ledger.upsert(id, {
      status: "stale",
      feedback: `${config.baseBranch} has moved on since this branch was made (another fix was merged). This is a fresh worktree from the latest ${config.baseBranch}: make the same change again here.`,
      note: `${config.baseBranch} moved on; PR #${item.pr.number} will be redone on the latest ${config.baseBranch}`
    });
    log.write("verifier", `${id}: ${config.baseBranch} moved on since this branch was made, so PR #${item.pr.number} is not merged as it is; sent back to be redone on the latest ${config.baseBranch}`);
    return "stale";
  }
  log.write("verifier", `${id}: waiting for the SonarQube quality gate on PR #${item.pr.number}`);
  const result = await ops.waitForGate(item);
  if (!result) {
    ledger.upsert(id, { status: "awaiting-gate" });
    log.write("verifier", `${id}: no SonarQube verdict yet, will check again next cycle`);
    return "awaiting-gate";
  }
  ledger.upsert(id, { gate: result });
  if (result.status === "OK") {
    await ops.cleanup(item); // free the local branch first, so the merge can delete it
    await once(ledger, id, "merge", ops.merge);
    return settle(ctx, id, "merged", `quality gate PASSED, merged PR #${item.pr.number}`);
  }
  const feedback = await ops.gateFeedback(item, result);
  if (item.attempts >= config.maxAttempts) return settle(ctx, id, "gave-up", `quality gate FAILED on the last attempt, PR #${item.pr.number} left for you`);
  ledger.upsert(id, { status: "rework", feedback });
  log.write("verifier", `${id}: quality gate FAILED, sent back to the fixer with SonarQube's findings`, { feedback });
  return "rework";
}

export async function verifyOne(ctx, id) {
  const { ledger, log, ops, config } = ctx;
  if (config.mergePolicy === "branch") return settle(ctx, id, "ready", `branch ${ledger.get(id).branch} ready for review`);
  if (ledger.get(id).status === "fixed") {
    ledger.markStep(id, "push", await ops.push(ledger.get(id)));
    const pr = await ops.openPullRequest(ledger.get(id));
    ledger.upsert(id, { pr: { number: pr.number, url: pr.url }, status: "pr-open" });
    log.write("verifier", `${id}: pushed ${ledger.get(id).sha.slice(0, 7)}, PR #${pr.number} ${pr.url}`);
  }
  if (config.mergePolicy === "pr") return settle(ctx, id, "ready", `PR #${ledger.get(id).pr.number} open for review`);
  return gate(ctx, id);
}

export async function runVerifier({ config, ledger, log, ops = realVerifyOps(config) }) {
  const waiting = ledger.all().filter((item) => ["fixed", "pr-open", "awaiting-gate"].includes(item.status));
  const outcomes = {};
  for (const { id } of waiting) {
    try {
      outcomes[id] = await verifyOne({ config, ledger, log, ops }, id);
    } catch (error) {
      log.write("verifier", `${id}: ${error.message}`);
      outcomes[id] = "error";
    }
  }
  return { verified: waiting.length, outcomes, digest: digest(ledger) };
}

/** A plain-text account of the ledger for the reporter agent. */
export function digest(ledger) {
  const lines = ledger.all().map((item) => {
    const where = item.pr?.url ?? item.branch ?? "";
    return `${item.id} [${item.status}] attempts=${item.attempts ?? 0} ${where} ${item.note ?? ""}`.trim();
  });
  return lines.join("\n") || "no work items yet";
}
