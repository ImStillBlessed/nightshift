// The night log: a human-readable runs/<night>.log and a machine-readable runs/<night>.jsonl.
// Every line is written synchronously, so the log is complete up to the moment a process dies.
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export class NightLog {
  constructor(runsDir, nightId, { echo = true } = {}) {
    mkdirSync(runsDir, { recursive: true });
    this.textFile = join(runsDir, `${nightId}.log`);
    this.jsonFile = join(runsDir, `${nightId}.jsonl`);
    this.echo = echo;
  }

  write(agent, message, data = {}) {
    const at = new Date();
    const line = `${localStamp(at)}  ${agent.padEnd(9)} ${message}`;
    appendFileSync(this.textFile, `${line}\n`);
    appendFileSync(this.jsonFile, `${JSON.stringify({ at: at.toISOString(), agent, message, ...data })}\n`);
    if (this.echo) console.log(line);
  }
}

const pad = (value) => String(value).padStart(2, "0");
const localDate = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** Local wall-clock time, the same clock the morning report uses, e.g. 2026-12-20 03:12:09. */
export function localStamp(date) {
  return `${localDate(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** A night is named after the local date it started on, e.g. night-2026-12-19. */
export function nightIdFor(date = new Date()) {
  return `night-${localDate(date)}`;
}
