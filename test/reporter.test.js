import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { publishReport, renderReport } from "../src/agents/reporter.js";
import { tempDir, testConfig } from "./helpers.js";

const brief = {
  nightId: "night-2026-12-19",
  startedAt: "2026-12-19T23:00:00.000Z",
  cycles: 9,
  restarts: [{ cycle: 4, stoppedAt: "2026-12-20T03:12:00.000Z", resumedAt: "2026-12-20T03:13:00.000Z", step: 3, of: 7, stepId: "fix" }],
  vulnerablePackages: 3,
  sonarNote: "2 open SonarQube issues",
  merged: [{ kind: "dependency", pkg: "next", from: "14.1.0", to: "14.2.35", severity: "critical", advisories: [{}, {}], pr: { url: "https://github.com/o/r/pull/1" } }],
  ready: [],
  waiting: [],
  inProgress: [],
  gaveUp: [{ kind: "sonar", issue: { rule: "js:S3776", file: "lib/cart.mjs", message: "Reduce complexity" }, note: "quality gate FAILED" }],
  needsYou: [{ pkg: "eslint", reason: "fix needs a major upgrade to eslint@10.17.0", severity: "moderate", covers: ["eslint", "rimraf"] }],
  leftAlone: [{ pkg: "clsx", current: "1.2.1", latest: "2.1.1" }]
};

test("the report is honest: what needs you, what was merged, and what went wrong", () => {
  const report = renderReport(brief);
  assert.match(report, /### Needs you\n- eslint: fix needs a major upgrade/);
  assert.match(report, /js:S3776 in lib\/cart\.mjs: Reduce complexity: quality gate FAILED/);
  assert.match(report, /next 14\.1\.0 -> 14\.2\.35 \(critical, 2 advisories\) - https:\/\/github\.com\/o\/r\/pull\/1/);
  assert.match(report, /### What went wrong\n- .*the process stopped during cycle 4\..*step 3 of 7 \(fix\)/);
  assert.match(report, /clsx 1\.2\.1 \(latest 2\.1\.1\)/);
  assert.doesNotMatch(report, /Still in progress/, "empty sections are left out");
});

test("publishReport writes runs/ and posts to the webhook", async () => {
  const dir = tempDir();
  const posts = [];
  const fetchImpl = async (url, init) => {
    posts.push({ url, body: JSON.parse(init.body) });
    return { ok: true };
  };
  const config = testConfig(dir, { reportWebhook: "https://hooks.test/x" });
  const result = await publishReport({ config, night: { nightId: "night-1" }, report: "Good morning.", fetchImpl });
  assert.equal(readFileSync(result.path, "utf8"), "Good morning.\n");
  assert.equal(result.posted, true);
  assert.equal(posts[0].body.content, "Good morning.");
});

test("a partial fix is reported as partial, and the package that is still vulnerable goes under Needs you", () => {
  const still = { name: "next", severity: "critical", advisories: 39, fix: "needs a major upgrade to next@15.5.31" };
  const report = renderReport({ ...brief, merged: [{ ...brief.merged[0], stillVulnerable: [still] }] });
  assert.match(report, /1 fix done \(1 only partly: the package is still vulnerable\)/);
  assert.match(report, /### Needs you\n- next is still critical after next 14\.1\.0 -> 14\.2\.35: 39 advisories left, needs a major upgrade to next@15\.5\.31/);
  assert.match(report, /next 14\.1\.0 -> 14\.2\.35 \(critical, 2 advisories\) \(partial fix\) - https/);
});
