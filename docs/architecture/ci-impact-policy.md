# CI profiles and release validation

CI checks the merge revision against the exact pull request base. Promotion to `main` therefore includes the cumulative changes since the branches diverged. A draft, failed plan, or selected job that was skipped, cancelled or failed blocks the gate. Unselected jobs must be skipped. The independent CodeQL rule still applies.

| Ready pull request or event | Checks |
| --- | --- |
| `dev` | `dev-gate` checks formatting, lint and React Compiler, types, workspace boundaries, parity, tokens and affected unit tests. Lean source changes also verify the proofs and evidence. Integration, browser and platform builds wait for promotion. |
| `main` | `release-gate` adds tooling types, hygiene, dependency audit, Lean, affected integration and browser tests, system invariants, named compliance evidence, the web build, core Playwright journeys, a focused AOT check and compiled server smoke. Android native builds, Windows smoke, synthetic signing, Worker and Python checks follow their inputs. |
| `release/*` PR to either branch, version tag or manual CI dispatch | Run the full suite regardless of changed files, including every Playwright journey, OCR, full AOT, both Android debug architectures, synthetic certificate interoperability and Windows installation and upgrade. |

Plain documentation changes need only planner checks, the evidence inventory and the final gate outside releases. Operator assets embedded in the binary, parity policy, regulatory evidence and clinical references count as executable inputs.

## Selecting and executing tests

The planner reads both sides of renames and walks reverse workspace dependencies, including peer, optional and development dependencies. It includes clients that use the server in their fixtures. Shared configuration, unknown paths and missing ancestry widen selection across workspaces within the destination profile. Keep heavy fixtures out of the unit lane. When adding a new native engine, vault or browser fixture, verify the planned lane before merging.

Promotion and release always include the files named by the Brazilian control matrix. Each shard with named cases verifies its own fresh Bun JUnit report against the exact file, name and assertion count requirements. Missing, duplicate, skipped and failed evidence blocks the job. The planner checks that the shards cover all evidence files exactly once. This verifies scoped controls and makes no certification claim.

Bun lists are passed as arguments and checked against execution timings. Encrypted integration tests and browser jobs use one worker per shard. The web build and Lean verification run independently. Playwright consumes both outputs and runs its own initial setup per shard. OCR has a dedicated release shard. The standalone job uses the same web build and verified engine. The full AOT run keeps encounter tests in a separate bundle to catch initialization failures.

## Caches and distribution

Direct pushes to `dev` do not repeat pull request checks. Selected `main` pushes populate shared compiler, browser and Lean caches. Lean proof outputs can be reused for unchanged Lean inputs. A change to evidence or registry inputs still requires verification against the checked-in assets. Windows refreshes its native engine cache when the Lean tree or setup action changes.

CI calls the Windows and synthetic signing workflows directly when selected. On a version tag the separate Native smoke run supplies the installer and upgrade evidence used by the [release verifier](../releases/prepare-candidate.md). Android distribution signing remains independently approval-gated. Manual CI dispatch does not sign or publish a release.

## Inspect a plan locally

```sh
python3 -B tooling/ci-impact-test.py
python3 -B tooling/ci-impact.py --dev apps/android/src/ui.tsx
python3 -B tooling/ci-impact.py --base origin/main
python3 -B tooling/ci-impact.py --full
```

Use the GitHub Actions job summary for selected files and timings. Hosted checks use synthetic fixtures. Real signing devices, hosted integrations, GPU models and physical Android performance need their own environments.
