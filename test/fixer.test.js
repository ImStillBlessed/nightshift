import assert from "node:assert/strict";
import { test } from "node:test";
import { fixOne, fixPrompt } from "../src/agents/fixer.js";
import { memoryLog, newLedger, tempDir, testConfig } from "./helpers.js";

const ITEM = { id: "dep:next@14.1.0->14.2.35", kind: "dependency", pkg: "next", from: "14.1.0", to: "14.2.35", severity: "critical", covers: ["next"], advisories: [{ title: "Auth bypass", severity: "critical", url: "https://github.com/advisories/GHSA-f82v-jwr5-mffw" }] };

/** Fake side effects that count calls; `failAt` makes one step fail, `crashAt` throws like a killed process. */
function fakeOps({ failAt, crashAt, sha = "abc1234def" } = {}) {
  const calls = [];
  const step = (name, result) => async () => {
    calls.push(name);
    if (crashAt === name) throw new Error("killed");
    if (failAt === name) return { ok: false, summary: `${name} broke`, results: [{ name: "test", ok: false, output: "1 failing" }] };
    return result;
  };
  return {
    calls,
    worktreeExists: () => true,
    prepare: step("prepare", { ok: true, worktree: "/wt", base: "base" }),
    install: step("install", { ok: true }),
    fix: step("fix", { ok: true, summary: "Updated next." }),
    checks: step("checks", { ok: true, results: [{ name: "test", ok: true }], summary: "passed: test" }),
    commit: step("commit", { ok: true, sha })
  };
}

function setup() {
  const dir = tempDir();
  const ledger = newLedger(dir);
  ledger.upsert(ITEM.id, ITEM);
  return { config: testConfig(dir), ledger, log: memoryLog() };
}

test("a clean run journals every step and commits", async () => {
  const ctx = { ...setup(), ops: fakeOps() };
  assert.equal(await fixOne(ctx, ITEM.id), "fixed");
  assert.deepEqual(ctx.ops.calls, ["prepare", "install", "fix", "checks", "commit"]);
  const item = ctx.ledger.get(ITEM.id);
  assert.equal(item.status, "fixed");
  assert.equal(item.attempts, 1);
  assert.equal(item.branch, "nightshift/dep-next-14.1.0-14.2.35");
});

test("after a crash, the item resumes at its first unfinished step", async () => {
  const base = setup();
  await assert.rejects(fixOne({ ...base, ops: fakeOps({ crashAt: "checks" }) }, ITEM.id), /killed/);
  const resumed = fakeOps();
  assert.equal(await fixOne({ ...base, ops: resumed }, ITEM.id), "fixed");
  assert.deepEqual(resumed.calls, ["checks", "commit"], "prepare, install and the Tirion fix are not repeated");
  assert.equal(base.ledger.get(ITEM.id).attempts, 1);
  assert.ok(base.log.lines.some((line) => line.includes("picking up attempt 1 at 'checks' (step 4 of 5)")));
});

test("failed checks go back as rework with feedback, then give up after the last attempt", async () => {
  const base = setup();
  assert.equal(await fixOne({ ...base, ops: fakeOps({ failAt: "checks" }) }, ITEM.id), "rework");
  assert.match(base.ledger.get(ITEM.id).feedback, /test failed:\n1 failing/);
  assert.match(fixPrompt(base.ledger.get(ITEM.id)), /earlier attempt was rejected[\s\S]*1 failing/);
  const second = fakeOps({ failAt: "checks" });
  assert.equal(await fixOne({ ...base, ops: second }, ITEM.id), "gave-up");
  assert.equal(second.calls[0], "prepare", "a new attempt starts from a fresh worktree");
  assert.equal(base.ledger.get(ITEM.id).attempts, 2);
});

test("a fix that changes nothing is closed as no-change", async () => {
  const ctx = { ...setup(), ops: fakeOps({ sha: null }) };
  assert.equal(await fixOne(ctx, ITEM.id), "no-change");
});

test("the Tirion prompt names the update, the advisories and the rules", () => {
  const prompt = fixPrompt(ITEM);
  assert.match(prompt, /npm install next@14\.2\.35/);
  assert.match(prompt, /GHSA-f82v-jwr5-mffw/);
  assert.match(prompt, /Do not commit, push/);
  const sonarPrompt = fixPrompt({ kind: "sonar", issue: { type: "CODE_SMELL", severity: "MINOR", rule: "js:S1481", file: "lib/cart.mjs", line: 9, message: "Remove unused" } });
  assert.match(sonarPrompt, /code smell \(MINOR, rule js:S1481\) in lib\/cart\.mjs at line 9/);
});

test("the audit check fails a fix that is incomplete, and flags a partial one instead of calling it fixed", async () => {
  const { auditAfterFix } = await import("../src/agents/fixer.js");
  const advisory = { title: "Cache poisoning", severity: "high", url: "https://github.com/advisories/GHSA-x" };
  const audit = (fixAvailable) => ({ vulnerabilities: { next: { name: "next", severity: "critical", isDirect: true, range: "<15.5.31", via: [advisory, advisory], fixAvailable } } });

  const partial = auditAfterFix(audit({ name: "next", version: "15.5.31", isSemVerMajor: true }), ITEM, "moderate");
  assert.deepEqual(partial.fixable, []);
  assert.deepEqual(partial.stillVulnerable, [{ name: "next", severity: "critical", advisories: 2, fix: "needs a major upgrade to next@15.5.31" }]);

  const incomplete = auditAfterFix(audit({ name: "next", version: "14.2.40", isSemVerMajor: false }), ITEM, "moderate");
  assert.equal(incomplete.fixable.length, 1);

  const clean = auditAfterFix({ vulnerabilities: {} }, ITEM, "moderate");
  assert.deepEqual(clean, { fixable: [], stillVulnerable: [] });
});

test("a stale item is redone from a fresh worktree without using up an attempt", async () => {
  const ctx = { ...setup(), ops: fakeOps() };
  ctx.ledger.upsert(ITEM.id, { status: "stale", attempts: 1, steps: { prepare: { ok: true }, push: { ok: true } } });
  assert.equal(await fixOne(ctx, ITEM.id), "fixed");
  assert.deepEqual(ctx.ops.calls, ["prepare", "install", "fix", "checks", "commit"], "every step runs again");
  const item = ctx.ledger.get(ITEM.id);
  assert.equal(item.attempts, 1);
  assert.equal(item.steps.push, undefined, "the old push is forgotten, so the new commit is pushed");
});
