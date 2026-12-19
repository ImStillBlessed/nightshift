// Every setting the crew reads, from the environment (a .env file is loaded by night.js).
import { isAbsolute, relative, resolve, sep } from "node:path";

const DEFAULT_PASS_ENV = [
  "APPDATA",
  "LOCALAPPDATA",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "SystemRoot",
  "SystemDrive",
  "ComSpec",
  "PATHEXT",
  "ProgramData",
  "ProgramFiles",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME"
];

function readNumber(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a non-negative number, got '${raw}'`);
  return value;
}

function readList(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  return raw.split(",").map((item) => item.trim()).filter(Boolean);
}

function readChoice(env, name, choices, fallback) {
  const value = env[name] || fallback;
  if (!choices.includes(value)) throw new Error(`${name} must be one of ${choices.join(", ")}, got '${value}'`);
  return value;
}

/** A directory the crew writes to, resolved under `base`; a value that escapes it is refused. */
export function dirInside(base, value, name) {
  const root = resolve(base);
  const dir = resolve(root, value);
  const rel = relative(root, dir);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`${name} must be a folder inside ${root}, got '${value}'`);
  }
  return dir;
}

export function loadConfig(env = process.env, cwd = process.cwd()) {
  const targetRepo = env.NIGHTSHIFT_TARGET_REPO;
  if (!targetRepo) throw new Error("Set NIGHTSHIFT_TARGET_REPO to the path of the repository the crew should look after.");
  const config = buildConfig(env, cwd, targetRepo);
  if (config.mergePolicy === "sonar" && !config.sonar.projectKey) {
    throw new Error("NIGHTSHIFT_MERGE_POLICY=sonar needs SONAR_PROJECT_KEY (the target repo's SonarQube Cloud project). Use NIGHTSHIFT_MERGE_POLICY=branch to run without SonarQube.");
  }
  return config;
}

function buildConfig(env, cwd, targetRepo) {
  return {
    targetRepo: resolve(cwd, targetRepo),
    baseBranch: env.NIGHTSHIFT_BASE_BRANCH || "main",
    stateDir: dirInside(cwd, env.NIGHTSHIFT_STATE_DIR || "state", "NIGHTSHIFT_STATE_DIR"),
    runsDir: dirInside(cwd, env.NIGHTSHIFT_RUNS_DIR || "runs", "NIGHTSHIFT_RUNS_DIR"),
    model: env.NIGHTSHIFT_MODEL || "offline",
    hours: readNumber(env, "NIGHTSHIFT_HOURS", 7),
    cycleMinutes: readNumber(env, "NIGHTSHIFT_CYCLE_MINUTES", 45),
    maxItemsPerCycle: readNumber(env, "NIGHTSHIFT_MAX_ITEMS_PER_CYCLE", 4),
    maxAttempts: readNumber(env, "NIGHTSHIFT_MAX_ATTEMPTS", 2),
    minSeverity: readChoice(env, "NIGHTSHIFT_MIN_SEVERITY", ["low", "moderate", "high", "critical"], "moderate"),
    mergePolicy: readChoice(env, "NIGHTSHIFT_MERGE_POLICY", ["sonar", "pr", "branch"], "sonar"),
    fixer: readChoice(env, "NIGHTSHIFT_FIXER", ["tirion", "offline"], "tirion"),
    checks: readList(env, "NIGHTSHIFT_CHECKS", ["test", "build"]),
    gitName: env.NIGHTSHIFT_GIT_NAME || "Night Shift crew",
    gitEmail: env.NIGHTSHIFT_GIT_EMAIL || "nightshift-crew@users.noreply.github.com",
    tirion: {
      bin: env.TIRION_BIN || "tirion",
      timeoutMinutes: readNumber(env, "TIRION_TIMEOUT_MINUTES", 30),
      access: env.TIRION_ACCESS || "auto",
      allowNetwork: env.TIRION_ALLOW_NETWORK || "",
      passEnv: readList(env, "TIRION_PASS_ENV", DEFAULT_PASS_ENV)
    },
    sonar: {
      token: env.SONAR_TOKEN || "",
      host: (env.SONAR_HOST_URL || "https://sonarcloud.io").replace(/\/$/, ""),
      projectKey: env.SONAR_PROJECT_KEY || "",
      gateTimeoutMinutes: readNumber(env, "SONAR_GATE_TIMEOUT_MINUTES", 20)
    },
    github: {
      remote: env.NIGHTSHIFT_GIT_REMOTE || "origin",
      openPullRequests: env.NIGHTSHIFT_OPEN_PRS !== "false"
    },
    reportWebhook: env.NIGHTSHIFT_REPORT_WEBHOOK || ""
  };
}

export const SEVERITY_RANK = { info: 0, low: 1, moderate: 2, high: 3, critical: 4 };
