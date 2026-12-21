#!/usr/bin/env node
// Clock in: run the crew every NIGHTSHIFT_CYCLE_MINUTES for NIGHTSHIFT_HOURS, then leave the
// morning report in runs/. Kill it at any point and start it again: an unfinished cycle resumes
// from its last Omega checkpoint, and finished work in the ledger is never repeated.
//
//   node night.js              start (or resume) tonight's shift
//   node night.js --once       run (or resume) one cycle and exit
//   node night.js --new-night  forget the current shift and start a new one
//   node night.js --status     print the shift and ledger state
import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./src/config.js";
import { WORK_STEPS, lastLogTime, resumePoint, runCycle, savedCheckpoint } from "./src/crew.js";
import { NightLog, nightIdFor } from "./src/log.js";
import { Ledger, readJson, writeJsonAtomic } from "./src/store.js";

if (existsSync(".env")) process.loadEnvFile(".env");

const HEARTBEAT_MS = 15 * 60_000;
const args = new Set(process.argv.slice(2));
const config = loadConfig();
const nightFile = join(config.stateDir, "night.json");
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
const clock = (ms) => new Date(ms).toTimeString().slice(0, 5);

function newNight() {
  const now = Date.now();
  return {
    nightId: nightIdFor(new Date(now)),
    startedAt: new Date(now).toISOString(),
    endsAt: now + config.hours * 3_600_000,
    cycle: 0,
    cycleDone: true,
    nextCycleAt: now,
    restarts: []
  };
}

let night = readJson(nightFile);
const ledger = new Ledger(join(config.stateDir, "ledger.json"));

if (args.has("--status")) {
  console.log(JSON.stringify({ night, items: ledger.all().map(({ id, status, attempts, note }) => ({ id, status, attempts, note })) }, null, 2));
  process.exit(0);
}

if (!night || night.endedAt || args.has("--new-night")) {
  // Cycle checkpoints belong to one night: move the last night's aside, so the new night's cycle 1
  // never resumes the old cycle 1. The ledger stays, so finished work is still never repeated.
  const cyclesDir = join(config.stateDir, "cycles");
  if (night && existsSync(cyclesDir)) renameSync(cyclesDir, join(config.stateDir, `cycles-${night.nightId}-${Date.parse(night.startedAt)}`));
  night = newNight();
}
const save = () => writeJsonAtomic(nightFile, night);
save();

const log = new NightLog(config.runsDir, night.nightId);
const ctx = { config, ledger, log, getNight: () => night };

async function cycle(number) {
  const startedAt = Date.now();
  let status = "failed";
  try {
    const result = await runCycle(ctx, number);
    status = result.status;
    if (status === "succeeded") log.write("reporter", `morning report updated: ${result.output.path}${result.output.posted ? " (posted)" : ""}`);
    else log.write("system", `cycle ${number} ended ${status}: ${result.error?.message ?? "see state/cycles"}`);
  } catch (error) {
    log.write("system", `cycle ${number} crashed: ${error.message}`);
  }
  night.cycleDone = true;
  night.nextCycleAt = Math.max(Date.now(), startedAt + config.cycleMinutes * 60_000);
  save();
  return status;
}

async function waitForNextCycle() {
  while (Date.now() < night.nextCycleAt && Date.now() < night.endsAt) {
    log.write("system", `on shift until ${clock(night.endsAt)}, next cycle at ${clock(night.nextCycleAt)}`);
    await sleep(Math.min(night.nextCycleAt - Date.now(), HEARTBEAT_MS));
  }
}

async function main() {
  if (night.cycleDone) {
    log.write("system", `clocked in: ${night.nightId}, ${config.hours}h shift until ${clock(night.endsAt)}, a cycle every ${config.cycleMinutes} min, target ${config.targetRepo}, merge policy '${config.mergePolicy}', fixer '${config.fixer}', model '${config.model}'`);
  } else {
    const saved = savedCheckpoint(config, night.cycle);
    const point = saved ? resumePoint(saved.checkpoint) : { stepId: WORK_STEPS[0], step: 1, of: WORK_STEPS.length };
    const stoppedAt = lastLogTime(log.jsonFile);
    night.restarts.push({ cycle: night.cycle, stoppedAt, resumedAt: new Date().toISOString(), ...point });
    save();
    log.write("system", `the process stopped at ${stoppedAt ? clock(Date.parse(stoppedAt)) : "?"}; picked up again from step ${point.step} of ${point.of} (${point.stepId}) of cycle ${night.cycle}`);
    await cycle(night.cycle);
    if (args.has("--once")) return;
  }
  while (Date.now() < night.endsAt) {
    if (!args.has("--once")) await waitForNextCycle();
    if (Date.now() >= night.endsAt) break;
    night.cycle += 1;
    night.cycleDone = false;
    save();
    log.write("system", `cycle ${night.cycle} started`);
    await cycle(night.cycle);
    if (args.has("--once")) return;
  }
  night.endedAt = new Date().toISOString();
  save();
  log.write("system", `shift over after ${night.cycle} cycles; morning report: ${join(config.runsDir, `morning-report-${night.nightId}.md`)}`);
}

await main();
