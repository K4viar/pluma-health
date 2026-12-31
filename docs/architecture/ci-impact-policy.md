# Impact-aware CI and release validation

## Validation contract

The protected `release-gate` context remains mandatory. The planner reads the checked-out PR merge tree and diffs it against the exact event base SHA. It includes both sides of renames/deletions, follows reverse workspace dependencies (including development, peer and optional dependencies), and adds explicit integration consumers whose dependencies are outside package manifests. Missing ancestry falls back to full validation; a planner error blocks the gate. Every selected job must succeed, and unselected jobs must be skipped. The gate never treats a selected skipped/cancelled job or draft PR as green. Read-only workflow permissions, pinned external actions and the existing independent CodeQL rule are unchanged.

| Scope | Selected checks |
| --- | --- |
| Plain documentation | Planner self-tests and the final gate; no package install. Embedded operator documents, parity matrix and Lean evidence are not plain documentation. |
| A single Bun test file | Run that file, static policy, and the artifacts it actually requires. Compiled-binary tests run with the compiled server rather than being silently skipped. |
| Web feature | Affected workspace tests, web build, mapped Playwright journeys and smoke; shared UI, auth, settings and uncertain routes widen the browser scope. |
| Isolated server route | Server and integration-consumer tests, executable clinical invariants, standalone build and relevant journeys. Cross-cutting auth, vault, patient identity and shared services use the full browser scope. |
| Native Android / Android dependency | Affected tests, debug APK build, JVM tests and release JS bundle; no production signing key. |
| Cloudflare Worker | Locked workspace + Worker install (shared contracts and Effect are imported), dry-run build, actual Worker/Durable Object runtime tests and dependency audit. Shared quota/relay logic also selects the Node/Bun relay tests. |
| Python sidecar | Relevant server/clinical validation and CPU inference-selection, PII, refinement and WebSocket fallback checks. No GPU model downloads in hosted PR jobs. |
| Lean source / clinical evidence / shared contracts | Verified native engine, affected consumers, safety invariants; evidence hashes and cache inputs are checked. |
| Unknown global files, package manifests, root lock/config, CI selection policy | Full validation. |
| `release/*` PR, `v*` tag or `workflow_dispatch` | Full shared CI suite plus the applicable Windows x64 smoke workflow. |

Workspace-level selection is intentionally conservative, not a claim of perfect file-level call-graph coverage. When you add a Playwright journey, add a tracked source file that should select it to the planner tests. Exercise a source-only change in both profiles: changing the spec itself already selects it and does not prove that the feature is covered. Update the feature map in `tooling/ci-impact.py` for cross-feature dependencies too, such as the registration drawer used by the agenda. Shared clinical fixtures under `quality/seed/` keep full validation because Android, API and web tests can all consume them. Do not weaken the global lint, compiler, typecheck, boundary, parity, hygiene or dependency audit gates for code PRs. Do not mock or reduce Argon2id parameters just to improve test duration.

## Execution stages and resource isolation

- PRs targeting `dev` use the development profile and report `dev-gate`, never the protected `release-gate`. They keep all affected Bun tests, static checks and safety-critical checks. Pure shared presentation changes can defer extended browser journeys (smoke and responsive keyboard still run); isolated Android JS/TS or presentation-token edits can defer native compilation. Native Android edits, unknown scope, shared clinical dependencies, auth/vault and explicit E2E edits keep the normal checks. PRs targeting `main` recompute cumulative impact against their current base and run the promotion profile, including deferred checks. Release branches/tags and full manual dispatches override either profile. The same workflow and planner live on both branches; merge `main` into `dev` after changing CI, not the reverse.
- A PR is the unit of verification; pushes to `dev` no longer duplicate the entire PR CI. Use a PR for incremental validation, or dispatch the full workflow for a direct commit that needs immediate validation. `main` pushes touching proof/cache inputs only publish verified Lean caches on the default branch, because PR-scoped caches are not shared with subsequent PRs. Version tags still run full CI. The exact proof cache key includes toolchain, proof source, evidence, registry/contracts, scripts and dependency lock inputs.
- Bun tests are planned as pure/unit, encrypted/native integration, and browser lanes using duration-weighted LPT bin-packing across isolated shards. Integration and browser shards run with parallelism one on separate runners; pure tests may use two. The selected files are explicit arguments, not shell-evaluated patterns. Each successful Bun run must report timings for every selected file. Web asset bundling (`build`) runs in parallel with `lean` and unblocks `e2e` without waiting for standalone compilation or `test:aot` (`standalone` runs in parallel with `e2e`). When `.lean` sources are unchanged, `lean` reuses the cached proof binary and `clinical-evidence.json` report (`--reuse-report`) while still running the full clinical-evidence SHA-256 and registry alignment check. Chromium is installed only for browser jobs and only invokes `install-deps` if the real Chromium launch probe fails; OCR is installed only for the dedicated OCR journey. CI uses Ubuntu 24.04 instead of the moving `ubuntu-latest` image; Lean cache keys distinguish the OS baseline. The Android setup caches the declared NDK and Gradle build cache and only installs missing SDK packages. Playwright's setup project remains an implicit dependency.
- Test resource diagnostics log wall time, child CPU time, maximum child RSS (not aggregate process-tree memory), and the slowest test files even on failed runs when timing data exists. These observations should drive future sharding/fixture changes, not blanket timeout increases.
- Native smoke remains separately path-triggered on platform-sensitive main PRs and full on version tags. Cloudflare-only packaging changes no longer trigger native desktop smoke. Hosted/cloud integration, actual GPU models, Torch tensor tests and physical Android performance still require their appropriate specialist environments; the ordinary hosted CI does not claim to validate those. Run these separately when releasing those capabilities. Release Android CI compiles a debug APK and release JS bundle; the actual signed distribution remains a separate release task.

## Reproduce and inspect

```sh
python3 -B tooling/ci-impact-test.py
python3 -B tooling/ci-impact.py apps/web/src/features/agenda/agenda-list.tsx
python3 -B tooling/ci-impact.py --base origin/main
python3 -B tooling/ci-impact.py --dev apps/android/src/ui.tsx
python3 -B tooling/ci-impact.py --full
gh workflow run ci.yml --ref <branch>
```

During the first remote run of PR #19, Worker setup lacked workspace dependencies, the new Ubuntu 26.04 runner did not expose `sdkmanager`, and a Chromium dependency installation consumed almost the entire 20-minute job budget. The corrected policy addresses the environment rather than changing test assertions or extending timeouts.

The GitHub Actions job summary contains the full selected-file list and test timing summaries. For a release, run the full workflow on the exact release candidate and the native smoke matrix; require success before distributing artifacts. Tag CI verifies the tagged tree but does not publish or sign an Android installer automatically.

## Investigation: PR #18 library timeout (2026-12-08)

The original failing job was `48097327841` / `147587017791`: the template usage permission test reached 5,307 ms with a 5,000 ms test limit. The same commit on the push run (`48097309054` / `147586952877`) passed in 1,951 ms; other tests and all E2E shards passed. The earlier PR #17 cancellation occurred during Ubuntu package downloads for Chromium, not during test execution. These are distinct failure modes.

On the same desktop, on base `88f4138`, a temporary instrumented copy of the original test (restored after the run) measured fixture/vault+admin, viewer account+sign-in, clinician account+sign-in, HTTP assertions and disposal. Both conditions were pinned to CPUs 0 and 1 with `taskset`. Three isolated runs were compared with three `bun test --parallel=2` runs alongside `overlapping favorites survive independent renderer writes on an HTTP clinic hub` in `calculatorPreferences.test.ts`. The real crypto, vault and HTTP paths were retained; the diagnostic test limit was temporarily 30 s to observe durations, not to assert performance.

| Condition | Total median (range) | Vault+admin median | Viewer median | Clinician median | HTTP median | Cleanup median |
| --- | --- | --- | --- | --- | --- | --- |
| Isolated | 1,492 ms (1,457–1,496) | 983 ms | 236 ms | 230 ms | 30 ms | 7 ms |
| Paired with Chromium | 1,963 ms (1,805–2,362) | 1,371 ms | 304 ms | 260 ms | 50 ms | 11 ms |

The paired median was ~32% slower, mainly during encrypted fixture setup. This confirms resource contention can materially inflate this test's duration; it does not reproduce the exact remote 5.3 s event or establish whether runner CPU throttling, host load or another factor accounted for the remainder. No production security change is justified. The CI redesign removes that specific mixed browser/native workload; evaluate the already-increased timeout in PR #18 only after observing multiple stable isolated CI runs. The benchmark is not a latency SLO.

At this baseline the release inventory contains 183 Bun test files (181 ordinary files plus two compiled-binary suites) and 19 Playwright spec files including setup. Illustrative affected plans select 18 Bun files and four journeys for a Web agenda edit, one Bun file for the library test edit, six Bun files and no browser journeys for an Android-only edit, and no Bun/E2E jobs for a plain README or Cloudflare-only edit. These are planner counts, not measured remote runtime savings. Shared safety-critical changes intentionally retain broader coverage.
The planning job validates the Brazilian regulatory control inventory on every checkout.
An edit to `docs/compliance/brazil.json` selects static verification even without a code
change. Static verification executes the named synthetic behavioral evidence and rejects
missing, skipped or failing cases. The matrix reports scope and limitations, not certification.
An explanatory README-only change still does not select expensive application jobs.
