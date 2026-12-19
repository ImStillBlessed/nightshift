// A small SonarQube Cloud Web API client: open issues, pull request quality gates.
const SAFE_TYPES = new Set(["CODE_SMELL", "BUG"]);
const SAFE_SEVERITIES = new Set(["INFO", "MINOR", "MAJOR"]);

export async function sonarGet(sonar, path, params, fetchImpl = fetch) {
  const url = new URL(`${sonar.host}${path}`);
  for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, String(value));
  const headers = sonar.token ? { authorization: `Bearer ${sonar.token}` } : {};
  const response = await fetchImpl(url, { headers });
  if (!response.ok) throw new Error(`SonarQube ${path} answered ${response.status}`);
  return response.json();
}

export async function openIssues(sonar, { branch, pullRequest } = {}, fetchImpl = fetch) {
  const body = await sonarGet(
    sonar,
    "/api/issues/search",
    { componentKeys: sonar.projectKey, resolved: "false", types: "CODE_SMELL,BUG,VULNERABILITY", ps: 100, branch, pullRequest },
    fetchImpl
  );
  return body.issues.map((issue) => ({
    key: issue.key,
    rule: issue.rule,
    type: issue.type,
    severity: issue.severity,
    file: issue.component.includes(":") ? issue.component.slice(issue.component.indexOf(":") + 1) : issue.component,
    line: issue.line,
    message: issue.message,
    effortMinutes: parseEffort(issue.effort)
  }));
}

const UNIT_MINUTES = { d: 480, h: 60, min: 1 };

/** "1h5min" -> 65, read in one pass. Missing or unknown effort counts as large, so it is never picked as safe. */
export function parseEffort(effort) {
  if (!effort) return Number.POSITIVE_INFINITY;
  let total = 0;
  let digits = "";
  let unit = "";
  const flush = () => {
    if (digits === "" || !Object.hasOwn(UNIT_MINUTES, unit)) total = Number.POSITIVE_INFINITY;
    else total += Number(digits) * UNIT_MINUTES[unit];
    digits = "";
    unit = "";
  };
  for (const ch of effort) {
    if (ch >= "0" && ch <= "9") {
      if (unit !== "") flush();
      digits += ch;
    } else {
      unit += ch;
    }
  }
  flush();
  return total;
}

/** Issues the crew may hand to Tirion unattended: small, local code smells and bugs, never security. */
export function isSafeIssue(issue, maxEffortMinutes = 30) {
  return SAFE_TYPES.has(issue.type) && SAFE_SEVERITIES.has(issue.severity) && issue.effortMinutes <= maxEffortMinutes && Boolean(issue.file);
}

/** The quality gate of one pull request, once SonarQube has analysed `sha`; undefined while pending. */
export async function pullRequestGate(sonar, { number, sha }, fetchImpl = fetch) {
  const list = await sonarGet(sonar, "/api/project_pull_requests/list", { project: sonar.projectKey }, fetchImpl);
  const pr = list.pullRequests.find((entry) => entry.key === String(number));
  if (!pr?.status?.qualityGateStatus || (pr.commit?.sha && sha && pr.commit.sha !== sha)) return undefined;
  const gate = await sonarGet(sonar, "/api/qualitygates/project_status", { projectKey: sonar.projectKey, pullRequest: number }, fetchImpl);
  const failed = (gate.projectStatus.conditions ?? []).filter((condition) => condition.status === "ERROR");
  return {
    status: gate.projectStatus.status,
    failed: failed.map((c) => `${c.metricKey} is ${c.actualValue} (needs ${c.comparator === "GT" ? "<=" : ">="} ${c.errorThreshold})`)
  };
}

export async function branchGate(sonar, branch, fetchImpl = fetch) {
  const gate = await sonarGet(sonar, "/api/qualitygates/project_status", { projectKey: sonar.projectKey, branch }, fetchImpl);
  return gate.projectStatus.status;
}
