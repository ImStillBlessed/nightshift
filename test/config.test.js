import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { dirInside, loadConfig } from "../src/config.js";

const base = resolve("/", "crew");

test("dirInside keeps the crew's folders inside the project", () => {
  assert.equal(dirInside(base, "state", "X"), join(base, "state"));
  assert.equal(dirInside(base, "runs/night", "X"), join(base, "runs", "night"));
  assert.throws(() => dirInside(base, "../elsewhere", "X"), /X must be a folder inside/);
  assert.throws(() => dirInside(base, "..", "X"), /X must be a folder inside/);
  assert.throws(() => dirInside(base, resolve("/", "tmp", "x"), "X"), /X must be a folder inside/);
});

test("loadConfig validates settings", () => {
  const env = { NIGHTSHIFT_TARGET_REPO: "../shop", NIGHTSHIFT_MERGE_POLICY: "branch" };
  const config = loadConfig(env, base);
  assert.equal(config.stateDir, join(base, "state"));
  assert.equal(config.targetRepo, resolve("/", "shop"));
  assert.throws(() => loadConfig({}, base), /NIGHTSHIFT_TARGET_REPO/);
  assert.throws(() => loadConfig({ ...env, NIGHTSHIFT_MERGE_POLICY: "sonar" }, base), /SONAR_PROJECT_KEY/);
  assert.throws(() => loadConfig({ ...env, NIGHTSHIFT_HOURS: "-1" }, base), /non-negative/);
  assert.throws(() => loadConfig({ ...env, NIGHTSHIFT_STATE_DIR: "../x" }, base), /inside/);
});
