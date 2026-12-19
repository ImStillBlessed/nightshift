// The scout: looks at the latest base branch of the target repo and reports what it finds.
//   npm audit    -> known advisories (CVEs/GHSAs) in the installed dependency tree
//   npm outdated -> newer versions that exist (informational: old is not a reason to update)
//   SonarQube    -> open code issues on the base branch (tech debt)
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../exec.js";
import { baseRef, freshWorktree, worktreePath } from "../git.js";
import { openIssues } from "../sonar.js";
import { writeJsonAtomic } from "../store.js";

function parseJsonOutput(text, what) {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, "") || "{}");
  } catch {
    throw new Error(`${what} did not print JSON: ${text.slice(0, 200)}`);
  }
}

/** Normalize `npm audit --json` (report version 2) into one record per vulnerable package. */
export function summarizeAudit(audit) {
  return Object.values(audit.vulnerabilities ?? {}).map((vuln) => ({
    name: vuln.name,
    severity: vuln.severity,
    isDirect: vuln.isDirect,
    range: vuln.range,
    fix: describeFix(vuln),
    via: vuln.via.filter((entry) => typeof entry === "string"),
    advisories: vuln.via
      .filter((entry) => typeof entry === "object")
      .map((entry) => ({ title: entry.title, url: entry.url, severity: entry.severity }))
  }));
}

function describeFix(vuln) {
  const fix = vuln.fixAvailable;
  if (fix === true) return { kind: "audit-fix" };
  if (!fix) return { kind: "none" };
  return { kind: fix.isSemVerMajor ? "major" : "update", pkg: fix.name, version: fix.version };
}

export function summarizeOutdated(outdated) {
  return Object.entries(outdated).map(([pkg, info]) => ({ pkg, current: info.current, wanted: info.wanted, latest: info.latest }));
}

export async function scout({ config, cycleDir, log, exec = run, fetchIssues = openIssues }) {
  const ref = await baseRef(config);
  const cwd = worktreePath(config, "scout");
  const baseSha = await freshWorktree(config, { path: cwd, ref });
  log.write("scout", `checking ${ref} @ ${baseSha.slice(0, 7)}`);

  const audit = await exec("npm", ["audit", "--json"], { cwd, timeoutMs: 5 * 60_000 });
  const vulns = summarizeAudit(parseJsonOutput(audit.stdout, "npm audit"));
  const outdated = summarizeOutdated(parseJsonOutput((await exec("npm", ["outdated", "--json"], { cwd })).stdout, "npm outdated"));
  const manifest = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
  const deps = { ...manifest.devDependencies, ...manifest.dependencies };

  let sonarIssues = [];
  let sonarNote = "SonarQube not configured";
  if (config.sonar.projectKey) {
    try {
      sonarIssues = await fetchIssues(config.sonar, { branch: config.baseBranch });
      sonarNote = `${sonarIssues.length} open SonarQube issues`;
    } catch (error) {
      sonarNote = `SonarQube unreachable: ${error.message}`;
    }
  }

  const findings = { baseRef: ref, baseSha, vulns, outdated, deps, sonarIssues, sonarNote };
  writeJsonAtomic(join(cycleDir, "scout.json"), findings);
  const bySeverity = vulns.reduce((counts, v) => ({ ...counts, [v.severity]: (counts[v.severity] ?? 0) + 1 }), {});
  const severityText = Object.entries(bySeverity).map(([s, n]) => `${n} ${s}`).join(", ") || "none";
  log.write("scout", `advisories: ${severityText}; ${outdated.length} outdated packages; ${sonarNote}`);
  return { baseSha, vulnerablePackages: vulns.length, bySeverity, outdated: outdated.length, sonarIssues: sonarIssues.length };
}
