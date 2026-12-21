import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyOne } from "../src/agents/verifier.js";
import { memoryLog, newLedger, tempDir, testConfig } from "./helpers.js";

const ID = "dep:axios@1.6.0->1.22.0";

function fakeOps(gates, { upToDate = true } = {}) {
  const calls = [];
  const record = (name, result) => async () => {
    calls.push(name);
    return result;
  };
  return {
    calls,
    push: record("push", { ok: true }),
    openPullRequest: record("pr", { ok: true, number: 7, url: "https://github.com/o/r/pull/7" }),
    waitForGate: async () => {
      calls.push("gate");
      return gates.shift();
    },
    gateFeedback: async () => "new_coverage is 10",
    upToDate: async () => (calls.push("current"), upToDate),
    merge: record("merge", { ok: true }),
    cleanup: record("cleanup")
  };
}

function setup(policy, attempts = 1) {
  const dir = tempDir();
  const ledger = newLedger(dir);
  ledger.upsert(ID, { kind: "dependency", status: "fixed", sha: "abc1234", branch: "nightshift/x", attempts });
  return { config: testConfig(dir, { mergePolicy: policy }), ledger, log: memoryLog() };
}

test("sonar policy: merges only after the quality gate passes", async () => {
  const ctx = { ...setup("sonar"), ops: fakeOps([{ status: "OK", failed: [] }]) };
  assert.equal(await verifyOne(ctx, ID), "merged");
  assert.deepEqual(ctx.ops.calls, ["push", "pr", "current", "gate", "cleanup", "merge", "cleanup"]);
  assert.equal(ctx.ledger.get(ID).pr.number, 7);
});

test("sonar policy: a failed gate sends the item back with SonarQube's findings", async () => {
  const ctx = { ...setup("sonar"), ops: fakeOps([{ status: "ERROR", failed: ["new_coverage"] }]) };
  assert.equal(await verifyOne(ctx, ID), "rework");
  assert.equal(ctx.ledger.get(ID).feedback, "new_coverage is 10");
  assert.ok(!ctx.ops.calls.includes("merge"));
});

test("sonar policy: a failed gate on the last attempt is left for a human", async () => {
  const ctx = { ...setup("sonar", 2), ops: fakeOps([{ status: "ERROR", failed: [] }]) };
  assert.equal(await verifyOne(ctx, ID), "gave-up");
  assert.ok(!ctx.ops.calls.includes("merge"));
});

test("sonar policy: no verdict yet waits, and the next cycle does not push again", async () => {
  const base = setup("sonar");
  const first = fakeOps([undefined]);
  assert.equal(await verifyOne({ ...base, ops: first }, ID), "awaiting-gate");
  const second = fakeOps([{ status: "OK", failed: [] }]);
  assert.equal(await verifyOne({ ...base, ops: second }, ID), "merged");
  assert.deepEqual(second.calls.slice(0, 2), ["current", "gate"], "no second push");
});

test("branch and pr policies never merge", async () => {
  const branch = { ...setup("branch"), ops: fakeOps([]) };
  assert.equal(await verifyOne(branch, ID), "ready");
  assert.deepEqual(branch.ops.calls, ["cleanup"]);
  const pr = { ...setup("pr"), ops: fakeOps([]) };
  assert.equal(await verifyOne(pr, ID), "ready");
  assert.deepEqual(pr.ops.calls, ["push", "pr", "cleanup"]);
});

test("sonar policy: a branch made from an older main is never merged as it is; it is redone on the latest main", async () => {
  const ctx = { ...setup("sonar"), ops: fakeOps([{ status: "OK", failed: [] }], { upToDate: false }) };
  assert.equal(await verifyOne(ctx, ID), "stale");
  assert.deepEqual(ctx.ops.calls, ["push", "pr", "current"], "no gate wait and no merge");
  const item = ctx.ledger.get(ID);
  assert.equal(item.status, "stale");
  assert.match(item.feedback, /moved on/);
});
