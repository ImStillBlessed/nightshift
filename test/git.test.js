import assert from "node:assert/strict";
import { test } from "node:test";
import { slugFor, worktreesHolding } from "../src/git.js";

test("slugFor makes branch-safe names from item ids", () => {
  assert.equal(slugFor("dep:next@14.1.0->14.2.35"), "dep-next-14.1.0-14.2.35");
  assert.equal(slugFor("sonar:AY-x_1"), "sonar-ay-x-1");
  assert.equal(slugFor("--a::b--"), "a-b");
  assert.equal(slugFor("x".repeat(80)).length, 60);
});

test("worktreesHolding finds the worktree that has a branch checked out", () => {
  const porcelain = [
    "worktree C:/repo\nHEAD aaa\nbranch refs/heads/main",
    "worktree C:/state/worktrees/dep-next\nHEAD bbb\nbranch refs/heads/nightshift/dep-next",
    "worktree C:/state/worktrees/scout\nHEAD ccc\ndetached"
  ].join("\n\n");
  assert.deepEqual(worktreesHolding(porcelain, "nightshift/dep-next"), ["C:/state/worktrees/dep-next"]);
  assert.deepEqual(worktreesHolding(porcelain, "nightshift/other"), []);
});
