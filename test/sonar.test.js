import assert from "node:assert/strict";
import { test } from "node:test";
import { openIssues, parseEffort, pullRequestGate } from "../src/sonar.js";

const sonar = { host: "https://sonar.test", token: "t", projectKey: "demo" };

function fakeFetch(routes) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url: String(url), init });
    const route = Object.keys(routes).find((path) => url.pathname === path);
    if (!route) return { ok: false, status: 404 };
    return { ok: true, json: async () => routes[route](url.searchParams) };
  };
  return { impl, calls };
}

test("parseEffort reads SonarQube durations; unknown effort is never small", () => {
  assert.equal(parseEffort("5min"), 5);
  assert.equal(parseEffort("1h5min"), 65);
  assert.equal(parseEffort("1d"), 480);
  assert.equal(parseEffort(undefined), Number.POSITIVE_INFINITY);
  assert.equal(parseEffort("2h"), 120);
  assert.equal(parseEffort("5weeks"), Number.POSITIVE_INFINITY);
  assert.equal(parseEffort("min"), Number.POSITIVE_INFINITY);
});

test("openIssues strips the project key from file paths and sends the token", async () => {
  const { impl, calls } = fakeFetch({
    "/api/issues/search": () => ({ issues: [{ key: "A1", rule: "js:S1481", type: "CODE_SMELL", severity: "MINOR", component: "demo:lib/cart.mjs", line: 9, message: "Remove unused", effort: "5min" }] })
  });
  const [issue] = await openIssues(sonar, { branch: "main" }, impl);
  assert.equal(issue.file, "lib/cart.mjs");
  assert.equal(issue.effortMinutes, 5);
  assert.equal(calls[0].init.headers.authorization, "Bearer t");
  assert.match(calls[0].url, /branch=main/);
});

test("pullRequestGate waits for an analysis of the exact commit", async () => {
  const routes = (sha, gate) => ({
    "/api/project_pull_requests/list": () => ({ pullRequests: [{ key: "7", commit: { sha }, status: { qualityGateStatus: gate } }] }),
    "/api/qualitygates/project_status": () => ({
      projectStatus: { status: gate, conditions: [{ status: "ERROR", metricKey: "new_coverage", actualValue: "10", comparator: "LT", errorThreshold: "80" }] }
    })
  });
  assert.equal(await pullRequestGate(sonar, { number: 7, sha: "new" }, fakeFetch(routes("old", "OK")).impl), undefined);
  const failed = await pullRequestGate(sonar, { number: 7, sha: "new" }, fakeFetch(routes("new", "ERROR")).impl);
  assert.equal(failed.status, "ERROR");
  assert.deepEqual(failed.failed, ["new_coverage is 10 (needs >= 80)"]);
});
