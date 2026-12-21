// The reporter: turns the ledger and this cycle's findings into the morning report. The draft is
// built from facts only; the reporter agent (an Omega agent step) rewrites it for a human, and the
// publish step writes it to runs/ and, if configured, posts it to a Slack or Discord webhook.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readJson } from "../store.js";

const time = (iso) => (iso ? new Date(iso).toTimeString().slice(0, 5) : "?");

export function describe(item) {
  if (item.kind === "sonar") return `${item.issue.rule} in ${item.issue.file}: ${item.issue.message}`;
  const count = item.advisories?.length ?? 0;
  const detail = count ? `${item.severity}, ${count} advisor${count === 1 ? "y" : "ies"}` : item.severity;
  if (item.kind === "audit-fix") return `npm audit fix for ${item.covers.join(", ")} (${detail})`;
  return `${item.pkg} ${item.from} -> ${item.to} (${detail})`;
}

/** A fix that left the package vulnerable (the rest needs a major upgrade) is a partial fix. */
const partial = (item) => (item.stillVulnerable?.length ?? 0) > 0;

const link = (item) => (item.pr?.url ? ` - ${item.pr.url}` : item.branch ? ` - branch \`${item.branch}\`` : "");

export function buildBrief({ ledger, night, cycleDir }) {
  const scout = readJson(join(cycleDir, "scout.json"), { vulns: [], sonarNote: "" });
  const plan = readJson(join(cycleDir, "triage.json"), { needsYou: [], leftAlone: [] });
  const tonight = ledger.all().filter((item) => item.updatedAt >= night.startedAt);
  const pick = (...statuses) => tonight.filter((item) => statuses.includes(item.status));
  return {
    nightId: night.nightId,
    startedAt: night.startedAt,
    cycles: night.cycle,
    restarts: night.restarts ?? [],
    vulnerablePackages: scout.vulns.length,
    sonarNote: scout.sonarNote,
    merged: pick("merged"),
    ready: pick("ready"),
    waiting: pick("fixed", "pr-open", "awaiting-gate"),
    inProgress: pick("queued", "fixing", "rework", "stale"),
    gaveUp: pick("gave-up"),
    needsYou: plan.needsYou,
    leftAlone: plan.leftAlone
  };
}

function section(title, lines) {
  return lines.length ? [`### ${title}`, ...lines, ""] : [];
}

export function renderReport(brief) {
  const items = (list) => list.map((item) => `- ${describe(item)}${partial(item) ? " (partial fix)" : ""}${link(item)}`);
  const done = [...brief.merged, ...brief.ready, ...brief.waiting];
  const stillVulnerable = done.filter(partial).flatMap((item) =>
    item.stillVulnerable.map((v) => `- ${v.name} is still ${v.severity} after ${describe(item).split(" (")[0]}: ${v.advisories} advisor${v.advisories === 1 ? "y" : "ies"} left, ${v.fix}`)
  );
  const restarts = brief.restarts.map(
    (r) => `- ${time(r.stoppedAt)}: the process stopped during cycle ${r.cycle}. ${time(r.resumedAt)}: picked up again from step ${r.step} of ${r.of} (${r.stepId}), finished work was not repeated.`
  );
  const gaveUp = brief.gaveUp.map((item) => `- ${describe(item)}${link(item)}: ${item.note ?? ""}`);
  const needsYou = brief.needsYou.map((n) => `- ${n.pkg}: ${n.reason} (${n.severity}, covers ${n.covers.join(", ")})`);
  const finished = [...brief.merged, ...brief.ready];
  const total = finished.length;
  const partCount = finished.filter(partial).length;
  const partText = partCount ? ` (${partCount} only partly: the package is still vulnerable)` : "";
  return [
    `## Good morning. Here is what the Night Shift did (${brief.nightId})`,
    "",
    `${brief.cycles} cycle${brief.cycles === 1 ? "" : "s"} since ${time(brief.startedAt)}. ${total} fix${total === 1 ? "" : "es"} done${partText}. ` +
      `At the start of the last cycle npm audit reported ${brief.vulnerablePackages} vulnerable packages on the base branch. ${brief.sonarNote}.`,
    "",
    ...section("Needs you", [...stillVulnerable, ...needsYou, ...gaveUp, ...items(brief.ready).map((line) => `${line} (review and merge)`)]),
    ...section("Fixed and merged (SonarQube quality gate passed)", items(brief.merged)),
    ...section("Waiting on SonarQube", items(brief.waiting)),
    ...section("Still in progress", items(brief.inProgress)),
    ...section("What went wrong", restarts),
    ...section("Left alone on purpose (old, but no advisory)", brief.leftAlone.map((l) => `- ${l.pkg} ${l.current} (latest ${l.latest})`))
  ].join("\n");
}

export async function publishReport({ config, night, report, fetchImpl = fetch }) {
  mkdirSync(config.runsDir, { recursive: true });
  const path = join(config.runsDir, `morning-report-${night.nightId}.md`);
  writeFileSync(path, `${report.trim()}\n`);
  let posted = false;
  if (config.reportWebhook) {
    const text = report.length > 1900 ? `${report.slice(0, 1900)}\n...` : report;
    const response = await fetchImpl(config.reportWebhook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: text, text })
    }).catch(() => undefined);
    posted = Boolean(response?.ok);
  }
  return { path, posted };
}
