// Git helpers for the target repo. Every change happens in a worktree under state/worktrees, so the
// target's own checkout is never touched.
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { run, tail } from "./exec.js";

export async function git(cwd, args, options = {}) {
  const result = await run("git", args, { cwd, ...options });
  if (!result.ok) throw new Error(`git ${args.join(" ")} failed: ${tail(result.stderr || result.stdout, 6)}`);
  return result.stdout.trim();
}

export async function hasRemote(repo, remote) {
  const result = await run("git", ["remote", "get-url", remote], { cwd: repo });
  return result.ok;
}

/** The ref new work starts from: the remote's base branch when there is a remote, else the local one. */
export async function baseRef(config) {
  const { targetRepo, baseBranch, github } = config;
  if (await hasRemote(targetRepo, github.remote)) {
    await git(targetRepo, ["fetch", github.remote, baseBranch]);
    return `${github.remote}/${baseBranch}`;
  }
  return baseBranch;
}

/** Branch-safe name: lowercase letters, digits and dots, every other run of characters one dash. */
export function slugFor(id) {
  let slug = "";
  for (const ch of id.toLowerCase()) {
    const keep = (ch >= "a" && ch <= "z") || (ch >= "0" && ch <= "9") || ch === ".";
    if (keep) slug += ch;
    else if (slug !== "" && !slug.endsWith("-")) slug += "-";
  }
  if (slug.endsWith("-")) slug = slug.slice(0, -1);
  return slug.slice(0, 60);
}

export function worktreePath(config, slug) {
  return join(config.stateDir, "worktrees", slug);
}

export async function removeWorktree(config, path) {
  if (existsSync(path)) {
    await run("git", ["worktree", "remove", "--force", path], { cwd: config.targetRepo });
    rmSync(path, { recursive: true, force: true });
  }
  await run("git", ["worktree", "prune"], { cwd: config.targetRepo });
}

/** Paths of other worktrees that have `branch` checked out (git refuses to check it out twice). */
export function worktreesHolding(porcelain, branch) {
  return porcelain
    .split(/\r?\n\r?\n/)
    .filter((block) => block.split(/\r?\n/).includes(`branch refs/heads/${branch}`))
    .map((block) => block.split(/\r?\n/)[0].replace(/^worktree /, ""));
}

/** A fresh worktree on `branch`, reset to `ref`. Any earlier worktree at that path is discarded. */
export async function freshWorktree(config, { path, branch, ref }) {
  await removeWorktree(config, path);
  if (branch?.startsWith("nightshift/")) {
    // Only the crew's own branches: release them from a worktree a crashed or older run left behind.
    for (const holder of worktreesHolding(await git(config.targetRepo, ["worktree", "list", "--porcelain"]), branch)) {
      await removeWorktree(config, holder);
    }
  }
  const args = branch ? ["worktree", "add", "-B", branch, path, ref] : ["worktree", "add", "--detach", path, ref];
  await git(config.targetRepo, args);
  return git(path, ["rev-parse", "HEAD"]);
}

export async function commitAll(config, cwd, message) {
  await git(cwd, ["add", "-A"]);
  const status = await git(cwd, ["status", "--porcelain"]);
  if (status === "") return undefined;
  await git(cwd, ["-c", `user.name=${config.gitName}`, "-c", `user.email=${config.gitEmail}`, "commit", "-q", "-m", message]);
  return git(cwd, ["rev-parse", "HEAD"]);
}
