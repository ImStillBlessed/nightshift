// Triage: turns the scout's findings into work, following one rule: update only when necessary.
//   - a package with an advisory at or above the minimum severity, fixable within its major -> update
//   - a fix that needs a major upgrade, or no fix at all -> "needs you" in the morning report
//   - outdated with no advisory -> left alone
//   - small, safe SonarQube code smells and bugs -> hand to the fixer
import { createHash } from "node:crypto";
import { join } from "node:path";
import { SEVERITY_RANK } from "../config.js";
import { isSafeIssue } from "../sonar.js";
import { readJson, writeJsonAtomic } from "../store.js";

export const TERMINAL = new Set(["merged", "ready", "gave-up", "no-change", "superseded"]);
const WORKABLE = new Set(["queued", "fixing", "rework", "stale"]);

const maxSeverity = (a, b) => (SEVERITY_RANK[a] >= SEVERITY_RANK[b] ? a : b);

function addTo(groups, key, create, vuln) {
  const group = groups.get(key) ?? create();
  group.covers.push(vuln.name);
  group.advisories.push(...vuln.advisories);
  group.severity = maxSeverity(group.severity, vuln.severity);
  groups.set(key, group);
}

function dependencyItem(vuln, deps) {
  const { pkg, version } = vuln.fix;
  const from = deps[pkg] ?? "transitive";
  return () => ({ id: `dep:${pkg}@${from}->${version}`, kind: "dependency", pkg, from, to: version, severity: "info", covers: [], advisories: [] });
}

function auditFixItem(names) {
  const digest = createHash("sha1").update([...names].sort((a, b) => a.localeCompare(b)).join(",")).digest("hex").slice(0, 10);
  return { id: `dep:audit-fix:${digest}`, kind: "audit-fix", pkg: "transitive dependencies", covers: [], advisories: [], severity: "info" };
}

export function planDependencies({ vulns, outdated, deps }, minSeverity) {
  const groups = new Map();
  const needsYou = new Map();
  const relevant = vulns.filter((v) => SEVERITY_RANK[v.severity] >= SEVERITY_RANK[minSeverity]);
  const auditFixNames = relevant.filter((v) => v.fix.kind === "audit-fix").map((v) => v.name);
  for (const vuln of relevant) {
    if (vuln.fix.kind === "update") addTo(groups, vuln.fix.pkg, dependencyItem(vuln, deps), vuln);
    else if (vuln.fix.kind === "audit-fix") addTo(groups, "audit-fix", () => auditFixItem(auditFixNames), vuln);
    else {
      const pkg = vuln.fix.pkg ?? vuln.name;
      const reason = vuln.fix.kind === "major" ? `fix needs a major upgrade to ${pkg}@${vuln.fix.version}` : "no fixed version published yet";
      addTo(needsYou, pkg, () => ({ pkg, reason, severity: "info", covers: [], advisories: [] }), vuln);
    }
  }
  const flagged = new Set([...groups.values(), ...needsYou.values()].flatMap((g) => g.covers));
  const leftAlone = outdated
    .filter((o) => !flagged.has(o.pkg) && o.latest !== (o.current ?? deps[o.pkg]))
    .map((o) => ({ pkg: o.pkg, current: o.current ?? deps[o.pkg], latest: o.latest, reason: "outdated, but no advisory: left alone" }));
  return { items: [...groups.values()], needsYou: [...needsYou.values()], leftAlone };
}

export function planSonar(sonarIssues) {
  return sonarIssues.filter((issue) => isSafeIssue(issue)).map((issue) => ({
    id: `sonar:${issue.key}`,
    kind: "sonar",
    severity: "low",
    issue
  }));
}

/** Pick this cycle's work: rework first, then new items by severity, dependencies before tech debt. */
export function selectWork(candidates, ledger, maxItems) {
  const fresh = candidates.filter((item) => {
    const known = ledger.get(item.id);
    return !known || WORKABLE.has(known.status);
  });
  const rework = ledger.all().filter((item) => WORKABLE.has(item.status) && !fresh.some((f) => f.id === item.id));
  const rank = (item) => (item.kind === "sonar" ? 0 : 10) + SEVERITY_RANK[item.severity];
  return [...rework, ...fresh.sort((a, b) => rank(b) - rank(a))].slice(0, maxItems);
}

/** An open item for a package that now has a newer target is replaced by the new one. */
function supersede(ledger, items, log) {
  for (const item of items.filter((i) => i.kind === "dependency")) {
    for (const old of ledger.all()) {
      if (old.kind === "dependency" && old.pkg === item.pkg && old.id !== item.id && !TERMINAL.has(old.status) && old.status !== "awaiting-gate") {
        ledger.upsert(old.id, { status: "superseded", note: `replaced by ${item.id}` });
        log.write("triage", `${old.id} superseded by ${item.id}`);
      }
    }
  }
}

export function triage({ config, cycleDir, ledger, log }) {
  const findings = readJson(join(cycleDir, "scout.json"));
  if (!findings) throw new Error("triage found no scout.json for this cycle");
  const deps = planDependencies(findings, config.minSeverity);
  const candidates = [...deps.items, ...planSonar(findings.sonarIssues)];
  supersede(ledger, deps.items, log);
  const picked = selectWork(candidates, ledger, config.maxItemsPerCycle);
  for (const item of picked) {
    const known = ledger.get(item.id);
    ledger.upsert(item.id, { ...item, status: known?.status ?? "queued", baseSha: findings.baseSha });
  }
  writeJsonAtomic(join(cycleDir, "triage.json"), { picked: picked.map((i) => i.id), needsYou: deps.needsYou, leftAlone: deps.leftAlone });
  const skipped = candidates.filter((c) => TERMINAL.has(ledger.get(c.id)?.status)).length;
  log.write("triage", `${picked.length} to work on, ${skipped} already handled, ${deps.needsYou.length} need you, ${deps.leftAlone.length} left alone`);
  for (const item of picked) log.write("triage", `  picked ${item.id} (${item.severity})`);
  return { picked: picked.map((i) => i.id), needsYou: deps.needsYou.length, leftAlone: deps.leftAlone.length };
}
