// The crew as one Omega workflow per cycle. Each agent is a workflow step; Omega checkpoints the
// workflow after every step, and the checkpoint goes to disk before the next step starts, so a
// killed process resumes the cycle at the step it was in, with every earlier step's output intact.
//
//   scout -> triage -> fix (Tirion) -> verify (SonarQube gate) -> brief -> report (agent) -> publish
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agentStep,
  createProviderFromModel,
  defineWorkflow,
  inputStep,
  messageToText,
  outputStep,
  tool,
  toolStep
} from "@future-agi/omega-core";
import { functionModel } from "@future-agi/omega-core/testing";
import { runFixer } from "./agents/fixer.js";
import { buildBrief, publishReport, renderReport } from "./agents/reporter.js";
import { scout } from "./agents/scout.js";
import { triage } from "./agents/triage.js";
import { runVerifier } from "./agents/verifier.js";
import { readJson, writeJsonAtomic } from "./store.js";

export const WORK_STEPS = ["scout", "triage", "fix", "verify", "brief", "report", "publish"];

export const realAgents = { scout, triage, fixer: runFixer, verifier: runVerifier };

/** `offline` is a keyless model that passes the factual draft through unchanged. */
export function createModel(spec) {
  if (spec === "offline") {
    return functionModel({
      id: "offline-reporter",
      respond: (request) => messageToText(request.messages.findLast((message) => message.role === "user"))
    });
  }
  return createProviderFromModel(spec);
}

export const reporterSpec = (model) => ({
  id: "morning-reporter",
  name: "Morning reporter",
  instructions:
    "You write the Night Shift morning report for a developer who just woke up. You get a factual draft in Markdown. " +
    "Rewrite it as a short, friendly, honest report: put what needs the reader first, keep every number, package, " +
    "version, link and every problem or restart, invent nothing, and stay under 250 words. Reply with Markdown only.",
  model: model.id,
  tools: [] // offered no tools: the reporter can only write, never touch the repo
});

export function crewWorkflow(model) {
  const cycle = { cycle: "{{input.cycle}}" };
  const retry = { maxAttempts: 3, backoffMs: 30_000 };
  return defineWorkflow({
    id: "night-shift-cycle",
    name: "Night Shift cycle",
    steps: [
      inputStep(),
      toolStep("scout", "scout", { arguments: cycle, retry }),
      toolStep("triage", "triage", { arguments: cycle }),
      toolStep("fix", "fix", { arguments: cycle }),
      toolStep("verify", "verify", { arguments: cycle }),
      toolStep("brief", "brief", { arguments: cycle }),
      agentStep("report", reporterSpec(model), { input: "{{nodes.brief.content.draft}}", retry }),
      toolStep("publish", "publish_report", { arguments: { ...cycle, report: "{{nodes.report.content}}" } }),
      outputStep("final", { inputFrom: "nodes.publish.content" })
    ]
  }).workflow;
}

export const cycleDirFor = (config, cycle) => join(config.stateDir, "cycles", String(cycle).padStart(3, "0"));
const checkpointFile = (config, cycle) => join(cycleDirFor(config, cycle), "checkpoint.json");

/** The crew's agents as Omega tools. Each reads and writes the shared ledger, never each other. */
export function crewTools(ctx, agents = realAgents) {
  const withCycle = (cycle) => {
    const cycleDir = cycleDirFor(ctx.config, cycle);
    mkdirSync(cycleDir, { recursive: true });
    return { ...ctx, night: ctx.getNight(), cycleDir };
  };
  const agentTool = (name, description, fn) =>
    tool({ name, description, inputSchema: { cycle: "number" }, execute: ({ cycle }) => fn(withCycle(cycle)) });
  return [
    agentTool("scout", "Scan the target repo for advisories, outdated packages and SonarQube issues.", (c) => agents.scout(c)),
    agentTool("triage", "Decide which findings to work on tonight.", (c) => agents.triage(c)),
    agentTool("fix", "Hand each picked item to Tirion and run the checks.", (c) => agents.fixer(c)),
    agentTool("verify", "Open pull requests and merge only what passes the SonarQube quality gate.", (c) => agents.verifier(c)),
    agentTool("brief", "Collect the facts for the morning report.", (c) => ({ draft: renderReport(buildBrief(c)) })),
    tool({
      name: "publish_report",
      description: "Write the morning report to runs/ and post it to the webhook.",
      inputSchema: { cycle: "number", report: "string" },
      execute: ({ cycle, report }) => publishReport({ ...withCycle(cycle), report })
    })
  ];
}

export function checkpointSaver(ctx, cycle) {
  return (event) => {
    if (event.kind !== "workflow.checkpointed") return;
    const { checkpoint } = event;
    writeJsonAtomic(checkpointFile(ctx.config, cycle), { workflowRunId: event.workflowRunId, savedAt: new Date().toISOString(), checkpoint });
    const done = checkpoint.completedNodeIds.filter((id) => WORK_STEPS.includes(id));
    if (checkpoint.phase === "after_superstep" && done.length > 0 && checkpoint.nextNodeIds.length > 0) {
      ctx.log.write("omega", `checkpoint saved: ${done.at(-1)} done (${done.length} of ${WORK_STEPS.length}), next ${checkpoint.nextNodeIds.join(", ")}`);
    }
  };
}

export function createRunner(ctx, cycle, { model, agents } = {}) {
  const tools = new ToolRegistry();
  for (const definition of crewTools(ctx, agents)) tools.register(definition);
  const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry().register(model) });
  return new AgentWorkflowRunner({ runtime, agents: [reporterSpec(model)], onEvent: checkpointSaver(ctx, cycle) });
}

export function savedCheckpoint(config, cycle) {
  return readJson(checkpointFile(config, cycle));
}

/** Where a saved checkpoint will pick up: the first work step it has not completed. */
export function resumePoint(checkpoint) {
  const stepId = checkpoint.nextNodeIds.find((id) => WORK_STEPS.includes(id)) ?? WORK_STEPS.find((id) => !checkpoint.completedNodeIds.includes(id));
  return { stepId, step: WORK_STEPS.indexOf(stepId) + 1, of: WORK_STEPS.length };
}

export async function runCycle(ctx, cycle, { model = createModel(ctx.config.model), agents } = {}) {
  const runner = createRunner(ctx, cycle, { model, agents });
  const saved = savedCheckpoint(ctx.config, cycle);
  if (saved) return runner.resume(crewWorkflow(model), { input: saved.checkpoint.state.input }, { checkpoint: saved.checkpoint });
  return runner.run(crewWorkflow(model), { input: { cycle, nightId: ctx.getNight().nightId } });
}

/** The time of the last line in a night's JSON log: roughly when a killed process stopped. */
export function lastLogTime(jsonFile) {
  if (!existsSync(jsonFile)) return undefined;
  const lines = readFileSync(jsonFile, "utf8").trim().split(/\r?\n/);
  try {
    return JSON.parse(lines.at(-1)).at;
  } catch {
    return undefined;
  }
}
