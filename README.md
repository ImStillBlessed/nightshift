# Night Shift crew: CVE patrol and tech-debt cleanup while you sleep

An [Omega](https://github.com/future-agi/omega) agent crew that looks after a Next.js app overnight.
It updates dependencies **only when a security advisory makes it necessary**, pays down small
SonarQube issues, and hands every code change to **Tirion**. Nothing is merged until the
**SonarQube quality gate** passes. In the morning you get a short, honest report.

Built for the [WeMakeDevs Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift), with Tirion.

```
             every NIGHTSHIFT_CYCLE_MINUTES, for NIGHTSHIFT_HOURS (one Omega workflow per cycle)
 ┌───────┐   ┌────────┐   ┌──────────────┐   ┌───────────────────┐   ┌──────────┐   ┌─────────┐
 │ scout │ → │ triage │ → │ fix (Tirion) │ → │ verify (SonarQube)│ → │ reporter │ → │ publish │
 └───────┘   └────────┘   └──────────────┘   └───────────────────┘   └──────────┘   └─────────┘
 npm audit    "update      one git worktree    push, open PR, wait     Omega agent    runs/*.md
 npm outdated  only when   per item, checks,   for the gate on that    step: writes   + Slack /
 Sonar issues  necessary"  commit              commit; merge or        the morning    Discord
                                               send back as rework     report         webhook
        └──────── Omega checkpoints after every step; the ledger journals every sub-step ────────┘
```

## What each agent does

| Agent | Job |
| --- | --- |
| **scout** | Checks out the latest base branch into a worktree and runs `npm audit --json` (advisories from the GitHub Advisory Database, fresh on every run) and `npm outdated --json`, and reads open SonarQube issues through the Web API. |
| **triage** | Applies the rule *update only when necessary*. A package with an advisory at or above `NIGHTSHIFT_MIN_SEVERITY`, fixable within its major version, becomes work. A fix that needs a major upgrade goes under **Needs you** and is never applied unattended. A package that is only outdated is **left alone**. Small, non-security SonarQube code smells and bugs (effort ≤ 30 min) become work too. Finished items are never picked again. |
| **fixer** | For each item: fresh git worktree on a `nightshift/*` branch → `npm ci` → **Tirion** (`tirion --prompt`, run as an Omega `CommandSubagentRunner` subagent in a sandbox that keeps the crew's secrets out) → the target's `test` and `build` scripts, plus `npm audit` to prove the advisories are gone → commit. A failure goes back as *rework* with the error as feedback, up to `NIGHTSHIFT_MAX_ATTEMPTS`. |
| **verifier** | Pushes the branch and opens a PR with `gh`, then waits for the SonarQube quality gate **on that exact commit**. It merges only on `OK`. If the gate fails, SonarQube's findings go back to Tirion as feedback for the next attempt. |
| **reporter** | An Omega agent step that gets a factual draft (built from the ledger, with no model involved) and writes the morning report. It is offered no tools, so it can only write. |

## Surviving a crash (the pull-the-plug test)

Two layers make sure finished work is never repeated:

1. **Omega workflow checkpoints.** Each cycle is one `defineWorkflow` run. The runner's
   `workflow.checkpointed` event is written to `state/cycles/NNN/checkpoint.json` (temp file plus
   rename) before the next step starts. On restart, `AgentWorkflowRunner.resume` continues at the
   step that was in flight, with every earlier step's output restored.
2. **The work ledger** (`state/ledger.json`). Every item and each of its sub-steps (`prepare`,
   `install`, `fix`, `checks`, `commit`, `push`, `merge`) is journaled. A resumed fix step skips
   finished items and picks a half-done item up at its first unfinished sub-step.

On restart the log says, for example,
`the process stopped at 03:12; picked up again from step 3 of 7 (fix) of cycle 4`, and the
morning report lists the restart under *What went wrong*.

Try it yourself:

```bash
node scripts/pull-the-plug.js            # starts the crew, kills the whole process tree mid-fix, restarts it
```

or press Ctrl+C or close the terminal at any point, then run `npm start` again.
`test/crew.test.js` runs the same test in CI: it kills a cycle with `SIGKILL` during the fix step
and checks that scout and triage don't run again.

## Run it

Needs Node.js ≥ 22.18, git, [Tirion](https://github.com/tirioncode/tirion) set up with a model,
and, for the `sonar` merge policy, the [GitHub CLI](https://cli.github.com/) signed in (`gh auth login`).

```bash
npm install
cp .env.example .env        # then edit it
npm test                    # unit tests plus the crash/resume test
npm run once                # one cycle, to check your setup
npm start                   # the full shift: NIGHTSHIFT_HOURS of cycles, logged to runs/
npm run status              # the shift and every work item
```

The important settings, all in [.env.example](.env.example):

- `NIGHTSHIFT_TARGET_REPO`: a local clone of the app to look after, with an `origin` remote on GitHub.
- `NIGHTSHIFT_MERGE_POLICY`: `sonar` merges only through a passing quality gate. `pr` opens PRs for you to review. `branch` keeps everything local, with no GitHub or SonarQube.
- `NIGHTSHIFT_FIXER=tirion` hands changes to Tirion. `offline` uses a plain `npm install` for keyless dry runs.
- `NIGHTSHIFT_MODEL`: the reporter's model, as `vendor:model` (for example `anthropic:claude-sonnet-4-6` with `ANTHROPIC_API_KEY`). `offline` needs no key.
- `SONAR_TOKEN`, `SONAR_PROJECT_KEY`: the **target** repo's SonarQube Cloud project.

### Files it writes

- `runs/night-YYYY-MM-DD.log` and `.jsonl`: a timestamped line for every step of every agent (commit these for the 6-hour evidence).
  Only `runs/` holds real shift logs. The `runs-*/` folders from setup and dry runs are git-ignored and are not evidence.
- `runs/morning-report-night-YYYY-MM-DD.md`: the morning report, updated after every cycle.
- `state/`: checkpoints, the ledger, Tirion's prompts and answers per attempt, and worktrees. It's git-ignored.

## The demo target

With no app of my own to hand, the crew looks after
[`nightshift-demo-shop`](../nightshift-demo-shop): a small Next.js 14 storefront pinned to
versions with known advisories (`next@14.1.0` with the critical middleware auth bypass
CVE-2025-29927, `axios@1.6.0`, `lodash@4.17.20`), with deliberate code smells in `lib/cart.mjs`
and `lib/shipping.mjs`. On it the crew updates `next` → 14.2.35, `axios` → 1.22.0 and `lodash` →
4.18.1, flags `eslint` / `eslint-config-next` (fixes need a major upgrade) for a human, and leaves
`clsx`, `react` and `react-dom` alone (old, but no advisory).

`next` 14.2.35 is the last 14.x release and still has advisories that are only fixed in 15.5.x.
The crew merges the 14.2.35 update (it closes the critical middleware bypass) but reports it as a
**partial fix**: the morning report says `next` is still vulnerable and puts the major upgrade
under *Needs you*, instead of counting it as done.

The deliberate code smells in `lib/cart.mjs` and `lib/shipping.mjs` are not flagged by SonarQube
Cloud's current *Sonar way* profile (the demo project shows 0 issues on `main`), so on this target
the SonarQube side of the crew works through the pull request quality gate rather than through
tech-debt items.

To point the crew at a real app, change `NIGHTSHIFT_TARGET_REPO`. No code changes.

## SonarQube

- **This repo**: `.github/workflows/sonar.yml` runs the tests with coverage and the SonarQube scan
  on every push and PR. Fill in `sonar-project.properties` and add a `SONAR_TOKEN` secret.
- **The target repo**: import it in SonarQube Cloud (Automatic Analysis analyses its PRs). The
  verifier reads the PR quality gate through `/api/project_pull_requests/list` and
  `/api/qualitygates/project_status`, and the scout reads `/api/issues/search`.

## Tools used

Built with **Tirion** (Sonar's coding agent), the main coding tool for this project, and the crew
runs on **Omega** (`@future-agi/omega-core`: workflows, checkpoints, the subagent runner, the
sandbox and an agent step).

Other AI tools used: **Claude Code** (Anthropic), for research on the hackathon rules, reviewing
the code, and a few fixes before the overnight run (the honest partial-fix audit check, the
SonarQube path-traversal findings, the licence and setup).

## Licence

Apache-2.0, see [LICENSE](LICENSE).
