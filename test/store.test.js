import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Ledger, readJson, writeJsonAtomic } from "../src/store.js";
import { tempDir } from "./helpers.js";

test("writeJsonAtomic leaves no temp file and readJson reads it back", () => {
  const dir = tempDir();
  writeJsonAtomic(join(dir, "a.json"), { ok: true });
  assert.deepEqual(readJson(join(dir, "a.json")), { ok: true });
  assert.deepEqual(readdirSync(dir), ["a.json"]);
  assert.equal(readJson(join(dir, "missing.json"), "fallback"), "fallback");
});

test("the ledger journals steps and survives a reload", () => {
  const file = join(tempDir(), "ledger.json");
  const ledger = new Ledger(file);
  ledger.upsert("dep:x", { kind: "dependency" });
  ledger.markStep("dep:x", "prepare", { ok: true });
  const reloaded = new Ledger(file);
  assert.equal(reloaded.get("dep:x").status, "queued");
  assert.equal(reloaded.stepDone("dep:x", "prepare"), true);
  assert.equal(reloaded.stepDone("dep:x", "install"), false);
  reloaded.resetSteps("dep:x");
  assert.equal(new Ledger(file).stepDone("dep:x", "prepare"), false);
  assert.throws(() => reloaded.markStep("nope", "prepare", {}), /no ledger item/);
});
