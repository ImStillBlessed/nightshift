## Good morning. Here is what the Night Shift did (night-2026-12-21)

10 cycles since 13:22. 2 fixes done. At the start of the last cycle npm audit reported 6 vulnerable packages on the base branch. 0 open SonarQube issues.

### Needs you
- eslint-config-next: fix needs a major upgrade to eslint-config-next@16.5.3 (high, covers @next/eslint-plugin-next, eslint-config-next, glob, minimatch)
- next: fix needs a major upgrade to next@16.5.3 (critical, covers next, postcss)

### Fixed and merged (SonarQube quality gate passed)
- npm audit fix for @typescript-eslint/parser, @typescript-eslint/typescript-estree (high) - https://github.com/ImStillBlessed/nightshift-demo-shop/pull/4
- lodash 4.17.20 -> 4.18.1 (high, 4 advisories) - https://github.com/ImStillBlessed/nightshift-demo-shop/pull/3

### Left alone on purpose (old, but no advisory)
- clsx 1.2.1 (latest 2.1.1)
- react 18.2.0 (latest 19.3.1)
- react-dom 18.2.0 (latest 19.3.1)
