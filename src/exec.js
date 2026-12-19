// Run a command and capture its output. npm and npx are .cmd shims on Windows, which Node can only
// start through a shell; every other program is started directly, with no shell.
import { spawn } from "node:child_process";

const SHIM_COMMANDS = new Set(["npm", "npx"]);

export function run(command, args, { cwd, timeoutMs = 10 * 60_000, env = process.env, input } = {}) {
  const useShell = process.platform === "win32" && SHIM_COMMANDS.has(command);
  return new Promise((resolveRun) => {
    const child = spawn(command, args, { cwd, env, shell: useShell, windowsHide: true });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolveRun({ code: -1, stdout, stderr: `${stderr}${error.message}`, ok: false });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolveRun({ code, stdout, stderr, ok: code === 0 });
    });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

/** The last `lines` lines of a command's output, for logs and reports. */
export function tail(text, lines = 12) {
  return text.trim().split(/\r?\n/).slice(-lines).join("\n");
}
