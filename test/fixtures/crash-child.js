// Runs one crew cycle whose fixer never returns, so the crew test can kill it mid-job.
import { appendFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runCycle } from "../../src/crew.js";
import { NightLog } from "../../src/log.js";
import { Ledger } from "../../src/store.js";

export const fakeAgents = (dir, { fixerHangs }) => {
  const called = (name) => appendFileSync(join(dir, "calls.txt"), `${name}\n`);
  return {
    scout: () => (called("scout"), { vulnerablePackages: 3 }),
    triage: () => (called("triage"), { picked: ["dep:next"] }),
    fixer: async () => {
      called("fix");
      if (fixerHangs) await new Promise(() => setInterval(() => {}, 1_000));
      return { fixed: 1 };
    },
    verifier: () => (called("verify"), { verified: 1 })
  };
};

export function crewContext(dir) {
  const config = { stateDir: join(dir, "state"), runsDir: join(dir, "runs"), model: "offline", reportWebhook: "" };
  const night = { nightId: "night-test", startedAt: "2000-01-01T00:00:00.000Z", cycle: 1, restarts: [] };
  return { config, ledger: new Ledger(join(dir, "state", "ledger.json")), log: new NightLog(config.runsDir, night.nightId, { echo: false }), getNight: () => night };
}

// Only when started as a program: the crew test imports this file for its helpers.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  await runCycle(crewContext(dir), 1, { agents: fakeAgents(dir, { fixerHangs: true }) });
}
