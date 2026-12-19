import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { summarizeAudit, summarizeOutdated } from "../src/agents/scout.js";
import { planDependencies, planSonar, selectWork } from "../src/agents/triage.js";
import { newLedger, tempDir } from "./helpers.js";

const audit = JSON.parse(readFileSync(new URL("./fixtures/audit-demo-shop.json", import.meta.url), "utf8").replace(/^\uFEFF/, ""));
const deps = { next: "14.1.0", axios: "1.6.0", lodash: "4.17.20", clsx: "1.2.1", react: "18.2.0", eslint: "8.56.0", "eslint-config-next": "14.1.0" };
const vulns = summarizeAudit(audit);

test("summarizeAudit reads every vulnerable package and its fix", () => {
  assert.equal(vulns.length, 14);
  const next = vulns.find((v) => v.name === "next");
  assert.equal(next.severity, "critical");
  assert.deepEqual(next.fix, { kind: "update", pkg: "next", version: "14.2.35" });
  assert.ok(next.advisories.length > 0);
  assert.equal(vulns.find((v) => v.name === "eslint").fix.kind, "major");
});

test("updates only what an advisory makes necessary, within the major version", () => {
  const outdated = summarizeOutdated({ clsx: { current: "1.2.1", wanted: "1.2.1", latest: "2.1.1" }, react: { current: "18.2.0", latest: "18.2.0" } });
  const plan = planDependencies({ vulns, outdated, deps }, "moderate");
  const ids = plan.items.map((i) => i.id).sort();
  assert.ok(ids.includes("dep:next@14.1.0->14.2.35"));
  assert.ok(ids.some((id) => id.startsWith("dep:axios@1.6.0->")));
  assert.ok(ids.some((id) => id.startsWith("dep:lodash@4.17.20->")));
  const next = plan.items.find((i) => i.pkg === "next");
  assert.equal(next.severity, "critical");
  assert.ok(next.covers.includes("postcss"), "transitive advisories ride along with the package that fixes them");
  assert.ok(plan.needsYou.some((n) => n.pkg === "eslint" && /major/.test(n.reason)));
  assert.deepEqual(plan.leftAlone.map((l) => l.pkg), ["clsx"], "old with no advisory is left alone; up to date is not listed");
});

test("a higher minimum severity drops moderate findings", () => {
  const plan = planDependencies({ vulns, outdated: [], deps }, "critical");
  assert.deepEqual(plan.items.map((i) => i.pkg), ["next"]);
});

test("only small, non-security SonarQube issues are safe to hand over", () => {
  const issue = (fields) => ({ key: "k", rule: "r", type: "CODE_SMELL", severity: "MAJOR", file: "a.js", message: "m", effortMinutes: 5, ...fields });
  const picked = planSonar([issue({ key: "ok" }), issue({ key: "vuln", type: "VULNERABILITY" }), issue({ key: "big", effortMinutes: 120 }), issue({ key: "blocker", severity: "BLOCKER" })]);
  assert.deepEqual(picked.map((p) => p.id), ["sonar:ok"]);
});

test("selectWork skips finished items, puts rework first and dependencies before tech debt", () => {
  const ledger = newLedger(tempDir());
  ledger.upsert("dep:done", { status: "merged" });
  ledger.upsert("dep:retry", { status: "rework", kind: "dependency", severity: "high" });
  const candidates = [
    { id: "dep:done", kind: "dependency", severity: "critical" },
    { id: "sonar:1", kind: "sonar", severity: "low" },
    { id: "dep:low", kind: "dependency", severity: "moderate" },
    { id: "dep:crit", kind: "dependency", severity: "critical" }
  ];
  assert.deepEqual(selectWork(candidates, ledger, 3).map((i) => i.id), ["dep:retry", "dep:crit", "dep:low"]);
});
