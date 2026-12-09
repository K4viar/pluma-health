# Formal verification policy

Use owned temporary vaults and synthetic records for executable invariants and Playwright.
Run affected checks after a change and all five system invariants before release.

## Lean calculator core

Use the Lean and Lake toolchain pinned in `formal/medcalc-lean/lean-toolchain`. Run `bun run lean:verify` to build the native engine
(`medcalc_native`), run `CheckAxioms.lean`, and publish the derived evidence HTML dossier and
per-category public documentation JSON into `packages/medcalc-core/lean-engine/`. CI uses
`bun run lean:verify -- --check-only` to build the native engine, verify proofs and compare the
freshly generated documentation and evidence with the checked-in files. `CheckAxioms.lean`
rejects `sorry`, `admit` and custom axioms in the clinical proofs.
The evidence check validates claims against the catalog and checks hashes for local artifacts.

All MedCalc evaluations in Electron, Web, and Android run exclusively through the server's native
Lean engine (`/api/medcalc/*`, `engineRuntime: "lean-native"`). There is no client-side Wasm or
offline calculator runtime.

Each calculator declares its version, references and `ScientificEvidence` in Lean. Tie the
formula, cutoffs, classifications and recommendations to source passages and existing
implementation or theorem names. Record verified scope and clinical assumptions. Use
`.sourceVerified` only when a cited external passage has been checked against the implementation.
Use `.repositoryDocumented`, `.unverified` or `.projectDecision` when those descriptions apply.
External references can retain their URL, citation and version without a local artifact.
When a record cites a checked-in Markdown artifact, its SHA-256 covers the exact file bytes.

Check native outputs against independent reference cases. For a changed
cutoff, check below, at and above the boundary. A theorem verifies the stated property of
the encoded instrument. Reference checks establish whether the encoding matches its source.

## Executable system invariants

Run `bun run invariants:verify` for the current executable scope, bounds and entry points.
[System invariant specifications](../../formal/invariants/README.md)

| ID | Required property |
| --- | --- |
| INV-01 | A write from an AI proposal requires explicit approval by an authorized clinician for the current revision and pending proposal. Rejected, stale and retried commands cannot bypass approval. |
| INV-02 | The merge prefers Manual Note > Structured Chart Data > Audio Transcript. A conflicting structured or transcript value yields a `SourceConflict` with `resolution: "kept_manual"` when a manual value wins. |
| INV-03 | `Confirmed`, `ExplicitlyDenied` and `Missing` carry evidence. Only explicit denial can supply a negative answer. An unresolved required input yields a `PartialScoreCard` before evaluation. |
| INV-04 | Cloud ZDR generation, streaming and retries use an allowlisted HTTPS route and pass the textual policy boundary before transport. The default redacted route requires de-identification; direct text requires additional exact-credential authorization and is tested separately. `deidentifier` runs locally and supplies identifiers for reversible tokenization. Missing local configuration, failed inference, invalid output or an unsupported cloud route must yield zero cloud sends. Authorized output can resolve known tokens on the hub. |
| INV-05 | Any alert with `severity: "blocking"` forces `blocked: true` and prevents issuance at the server. Direct or stale requests cannot issue a prescription. |

INV-04 exercises the cloud wrapper with synthetic identifiers and a local-model fixture.
It checks streaming and retries, plus refusal when the local model is unavailable, fails,
returns invalid output or leaves a known identifier. Evaluate the configured local model's
identifier detection separately. The executable check covers the request path and fixtures.

When a finite model covers part of an invariant, document how its transitions map to the
product. Exercise the real entry point for the boundary it models. Record the tool version,
bounds, assumptions, covered code and reviewed revision. Demonstrate that a scratch variant
with the guard removed or reordered fails. Discard the scratch edit and retain the result
with the specification.
