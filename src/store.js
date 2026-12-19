// Small crash-safe JSON files: write to a temp file, then rename over the old one, so a kill in the
// middle of a write leaves the previous version whole.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export function writeJsonAtomic(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temp, file);
}

export function readJson(file, fallback) {
  if (!file.endsWith(".json")) throw new Error(`refusing to read ${file}: not a .json file`);
  if (!existsSync(file)) return fallback;
  return JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

/**
 * The work ledger: one record per work item (a dependency update or a SonarQube issue), keyed by a
 * stable id, with every finished sub-step journaled. It survives restarts and spans every cycle of
 * the night, so finished work is never repeated, and an item cut off mid-way resumes at its next
 * unfinished sub-step.
 */
export class Ledger {
  constructor(file) {
    this.file = file;
    this.data = readJson(file, { items: {} });
  }

  get(id) {
    return this.data.items[id];
  }

  all() {
    return Object.values(this.data.items);
  }

  upsert(id, fields) {
    const now = new Date().toISOString();
    const previous = this.data.items[id] ?? { id, createdAt: now, steps: {}, attempts: 0, status: "queued" };
    this.data.items[id] = { ...previous, ...fields, updatedAt: now };
    this.save();
    return this.data.items[id];
  }

  /** Record a finished sub-step before the next one starts. */
  markStep(id, step, result) {
    const item = this.data.items[id];
    if (!item) throw new Error(`no ledger item ${id}`);
    item.steps = { ...item.steps, [step]: { at: new Date().toISOString(), ...result } };
    item.updatedAt = new Date().toISOString();
    this.save();
    return item;
  }

  stepDone(id, step) {
    return Boolean(this.data.items[id]?.steps?.[step]);
  }

  resetSteps(id) {
    const item = this.data.items[id];
    item.steps = {};
    this.save();
  }

  save() {
    writeJsonAtomic(this.file, this.data);
  }
}
