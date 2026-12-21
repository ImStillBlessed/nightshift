## Good morning. Here is what the Night Shift did (night-2026-12-21)

1 cycle since 12:54. 2 fixes done (1 only partly: the package is still vulnerable). At the start of the last cycle npm audit reported 14 vulnerable packages on the base branch. 0 open SonarQube issues.

### Needs you
- next is still critical after next 14.1.0 -> 14.2.35: 26 advisories left, needs a major upgrade to next@16.5.3
- postcss is still high after next 14.1.0 -> 14.2.35: 4 advisories left, needs a major upgrade to next@16.5.3
- eslint-config-next: fix needs a major upgrade to eslint-config-next@16.5.3 (high, covers @next/eslint-plugin-next, eslint-config-next, glob, minimatch)
- eslint: fix needs a major upgrade to eslint@10.17.0 (moderate, covers eslint, file-entry-cache, flat-cache, rimraf)

### Fixed and merged (SonarQube quality gate passed)
- next 14.1.0 -> 14.2.35 (critical, 41 advisories) (partial fix) - https://github.com/ImStillBlessed/nightshift-demo-shop/pull/1
- axios 1.6.0 -> 1.22.0 (high, 31 advisories) - https://github.com/ImStillBlessed/nightshift-demo-shop/pull/2

### Waiting on SonarQube
- lodash 4.17.20 -> 4.18.1 (high, 4 advisories) - https://github.com/ImStillBlessed/nightshift-demo-shop/pull/3

### Still in progress
- npm audit fix for @typescript-eslint/parser, @typescript-eslint/typescript-estree (high) - branch `nightshift/dep-audit-fix-881e956e7d`

### Left alone on purpose (old, but no advisory)
- clsx 1.2.1 (latest 2.1.1)
- react 18.2.0 (latest 19.3.1)
- react-dom 18.2.0 (latest 19.3.1)
