import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { Ledger } from "../src/store.js";

export function tempDir(prefix = "nightshift-test-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A log that keeps its lines in memory. */
export function memoryLog() {
  const lines = [];
  return { lines, write: (agent, message) => lines.push(`${agent}: ${message}`), jsonFile: "" };
}

export function testConfig(dir, overrides = {}) {
  return {
    targetRepo: join(dir, "target"),
    baseBranch: "main",
    stateDir: join(dir, "state"),
    runsDir: join(dir, "runs"),
    model: "offline",
    maxItemsPerCycle: 4,
    maxAttempts: 2,
    minSeverity: "moderate",
    mergePolicy: "sonar",
    fixer: "offline",
    checks: ["test"],
    sonar: { projectKey: "demo", host: "https://sonar.test", token: "t", gateTimeoutMinutes: 1 },
    github: { remote: "origin" },
    reportWebhook: "",
    ...overrides
  };
}

export const newLedger = (dir) => new Ledger(join(dir, "ledger.json"));
