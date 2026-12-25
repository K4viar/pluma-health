# Pluma Health agent guide

This file governs the Pluma Health monorepo. The [blueprint](docs/architecture/monorepo-blueprint.md)
defines the architecture, and the [app UI graph](docs/architecture/app-ui-graph.md) maps every
route, button, modal, shortcut, Omni command, permission gate, and API/WS action across the web
app. The app has never shipped and requires no legacy-data importer, conversion, or
migration-equivalence gate.

Clinical safety, vault cryptography, Lean proofs, and process/data isolation are hard rules.
Guidelines under [Taste](#taste) are strong defaults. If any rule here conflicts with the task,
call it out explicitly and get human sign-off before breaking it.

## Ways to hurt yourself

1. **Managing background services.** To free RAM, VRAM, or ports for repository work, agents may
   temporarily stop idle local development or test services, including ones started in another
   session. Identify the exact service and confirm how to restart it before stopping it. Use the
   service manager for a known unit. For a standalone service, use the PID captured at launch or
   verify the exact PID, owner, and command before sending `SIGTERM`. Never target processes by
   pattern. Restore services that were running before the task and verify they are back, even if
   the task fails. Get explicit approval before interrupting active work or a live clinic service.
2. **Touching live vaults or real patient data.** Never test against operator vaults, open live
   clinic databases read-write, or commit secrets, real patient data, plaintext exports, or
   generated databases. Use owned temporary directories and synthetic records only.
3. **Client origins.** Keep origins relative or endpoint-driven so clinic LAN, Tailscale, and QR
   mobile capture continue to work.

## Where code lives

- `apps/desktop` — Electron host (Windows x64) embedding `apps/server`, `medcalc_native`,
  encrypted SQLite vault, and local AI sidecars, rendering `apps/web`, and shutting down the
  embedded server cleanly when the window closes.
- `apps/server` — `Bun.serve()` WebSockets, Hono HTTP/OpenAPI/MCP routes, standalone server binary
  embedded by `apps/desktop`.
- `apps/web` — React + Vite + TanStack Router/Query + Tailwind/Shadcn thin remote Web client
  (served same-origin by `apps/desktop`) and QR capture.
- `apps/android` — React Native thin remote Android client connecting over HTTPS (e.g., Tailscale)
  with no local database or client-side clinical engine.
- `packages/contracts`, `packages/shared` — Effect Schema wire contracts and pure utilities (zero
  internal or I/O dependencies).
- `packages/vault-crypto`, `packages/vault-store`, `packages/clinical-facts`,
  `packages/projections`, `packages/clinical-domain`, `packages/rx-protocols`,
  `packages/realtime-sync`, `packages/ai-pipeline`, `packages/server-runtime` — encrypted SQLite
  vault, deterministic clinical/Rx engines, Yjs/PCM sync, AI proposals, and Effect services.
- `packages/client-runtime`, `packages/ui`, `packages/design-tokens`, `packages/medcalc-core`,
  `packages/medcalc-presentation`, `packages/medcalc-ui` — shared client runtime, UI primitives,
  and MedCalc adapters/components.
- `formal/` — Lean calculators/evidence (`formal/medcalc-lean`) and system invariants
  (`formal/invariants`). `tooling/` — boundary/comment/build/CLI checks. `quality/e2e/` —
  Playwright suites.

### Docs by area

Read the matching doc before changing code in that area:

| Area | Read first |
| --- | --- |
| Hosted synthetic staging & workspace operations | [cloud-hosting.md](docs/architecture/cloud-hosting.md) |
| Monorepo layout & dependency boundaries | [monorepo-blueprint.md](docs/architecture/monorepo-blueprint.md) |
| Web routes, modals, shortcuts, Omni & gates | [app-ui-graph.md](docs/architecture/app-ui-graph.md) |
| Autonomous state and UI verification | [autonomous-verification.md](docs/architecture/autonomous-verification.md) |
| Vault crypto, WAL, backup & restore | [vault-and-recovery.md](docs/architecture/vault-and-recovery.md) |
| Signed multi-device delta transfer | [plumadelta-protocol.md](docs/architecture/plumadelta-protocol.md) |
| Lean, axioms & system invariants | [formal-verification-policy.md](docs/architecture/formal-verification-policy.md) |
| Local, LAN, Tailscale & QR access | [access-local.md](docs/access-local.md) |
| Security boundaries & compliance claims | [security-compliance.md](docs/security-compliance.md) |
| Multiplatform parity (Web / Electron / Android) | [multiplatform-parity.md](docs/architecture/multiplatform-parity.md) |
| UI design rules (unslop + interaction details guides) & UI audit | [guia-ui-unslop.md](docs/design/guia-ui-unslop.md), [guia-ui-detalhes.md](docs/design/guia-ui-detalhes.md), [auditoria-ui-2026-12-24.md](docs/design/auditoria-ui-2026-12-24.md) |

## Scope and stack

- Ship Electron (`apps/desktop`) as the primary host/server for Windows x64 (up to
  five concurrent clinicians over localhost, clinic LAN, or Tailscale). Closing Electron always
  shuts down the embedded server and disconnects all Web and Android clients.
  Web (`apps/web`, served same-origin by the Electron host) and Android (`apps/android`, over
  HTTPS/Tailscale) are full-featured thin remote clients with no local database, processing, or
  client-side Wasm engine. VPS hosting is not part of the primary architecture. Integrate the
  MedCalc Hub and embedded scores into the clinical workspace. Keep contracts, clinical logic, crypto and sync
  platform-agnostic. QR mobile capture opens the encounter in the phone browser or Android app.
- Use the Bun version pinned in `.bun-version` and a frozen `bun.lock`. Use native `bun fmt --no-script`,
  `bun check`, `bun test`, `bun build --compile`, and `bunx knip`. Keep standalone server binaries
  (`pluma-health.exe` and `medcalc_native.exe`) with embedded web assets for packaging inside
  `apps/desktop` (Windows x64 NSIS). Node is used by development tooling
  and the Electron main process. Shared Linux runners support build tooling, server and Web tests,
  and Android CI. Run desktop verification and packaging on Windows x64.
- Run `bun run lint` to use the built-in linter in the pinned Bun release. The lint gate rejects
  every warning and error, caps native lint at four threads, then checks every frontend source with React Compiler.
  CI formats directly with `bun fmt --no-script --check` (no nested script launch).
  Keep lint and formatting in the root `bunfig.toml`; do not reintroduce alternate toolchains.
  See the [toolchain audit](docs/architecture/bun-toolchain-audit.md) for measured exceptions. Web and
  Android builds also reject compiler errors instead of silently
  skipping components. Do not add a warning baseline or weaken checks to pass the gate. Reviewed
  exceptions must describe an actual API contract or ordering requirement; see
  [lint policy](docs/architecture/lint-policy.md). `bun run lint` also runs
  `tooling/check-comments.mjs`, which forbids `@ts-ignore`/`@ts-nocheck` and requires a `-- <reason>`
  justification on every lint or `@ts-expect-error` suppression directive.
- `Bun.serve()` owns native WebSockets for 16 kHz PCM, Yjs, presence and events. Hono owns
  HTTP, including Pluma REST and MedCalc REST, OpenAPI and MCP. The browser uses React,
  plain Vite, TanStack Router/Query, Tailwind CSS and Shadcn/ui. Tiptap uses
  `@tiptap/extension-collaboration` for Yjs editing.
- Use `@pluma/*` workspace packages and run `bun run check:boundaries` after boundary changes.
  `shared` and `contracts` have no internal or I/O dependencies. Domain engines and facts are
  AI-free. AI returns typed proposals and cannot import the store or clinical facts. React imports
  browser-safe APIs only. Follow the blueprint's dependency matrix.
- Use Effect Schema as the sole schema library in `@pluma/contracts`. Do not add a
  `zod-adapter.ts`. Use Effect for core and backend programs. React uses
  Promises and `async/await`. Components and hooks must never call `Effect.run*`.
- Use the Vercel AI SDK (`ai`, `@ai-sdk/openai-compatible`). Configure
  `stt`, `deidentifier`, `scribe`, `score_router` and `rx_selector` independently. Keep STT and
  the LLM de-identifier on trusted local endpoints. Cloud Zero Data Retention (ZDR) requires an
  allowlisted endpoint and the textual policy boundary through `wrapLanguageModel`. Local
  pseudonymization is the default; direct text requires explicit per-role selection and an
  operator-attested authorization bound to the exact route and credential. Fail closed when
  required pseudonymization or route validation fails; never switch to direct text on error.

## AI harness efficiency

- Optimize execution before changing the model's task: prefer stable exact-token prefixes,
  provider-authorized KV/prompt cache reuse, model residency, deduplicated identical in-flight
  work and request-local deterministic processing. Preserve clinician-authored prompts verbatim,
  including free-form instructions and saved prompt bodies. Never silently summarize, compress,
  rewrite or truncate them for cacheability.
- Context pruning, prompt compression, reduced reasoning, changed prompt/schema semantics and
  generative-output reuse can change clinical results. Keep them explicit experiments until
  validated; do not treat them as lossless harness changes. Preserve source provenance,
  permission checks, clinical revisions and clinician approval.
- Measure provider-reported cache reads/writes, input and output tokens, latency and clinical
  regressions. Missing cache telemetry is unknown, not a miss or a hit. Prefix similarity is
  not proof of a cache hit. Only use provider caching that is compatible with the authorized
  ZDR route; never bypass required local pseudonymization, or share patient-specific state across
  unauthorized patients, users, tenants or vault sessions.

## Clinical safety

- Every AI proposal needs explicit clinician approval before any chart write. Merge in this
  order: Manual Note > Structured Chart Data > Audio Transcript. Emit a `SourceConflict`
  for a disagreement and keep the manual value with `resolution: "kept_manual"`.
- Every extracted calculator field uses `Confirmed | ExplicitlyDenied | Missing` with
  `EvidenceRef`. For missing data the reference records what was checked, without inventing
  evidence. Never collapse `Missing` to `false`, invent a number or apply a fallback score.
  Follow an instrument's source-backed handling of unmeasured inputs in Lean.
- Persist one encrypted SQLite WAL row per consolidated `TranscriptFinal`. Stream 16 kHz PCM
  in 250–500 ms frames through the WebSocket and stage the audio on encrypted disk. Interim
  transcript tokens live in memory and authorized WebSocket messages only.
- Keep labs as structured, versioned facts. Validate patient linkage and measurement time
  before using results in encounter and Rx context.
- Any Rx alert with `severity: "blocking"` forces `blocked: true` and prevents issuance.
  AI proposals have no one-click emission path. Only the deterministic Rx engine computes
  doses, adjustments and safety alerts. Explicit clinician approval is required for an eligible
  prescription proposal.
- Preserve patient linkage, current role and permission checks, clinical revisions, audit
  hash chains, document payload validation, restore preflight and plaintext export confirmation.
  Keep clinician-facing strings in Brazilian Portuguese. MVP prescription signatures are symbolic
  metadata. Do not add autonomous diagnosis or treatment, billing, insurance, FHIR or official
  CID/drug ingestion.

## MedCalc and Lean

- The instrument's module in `formal/medcalc-lean/MedCalc/Calculators` owns domain validation,
  formulas, cutoffs, classifications, warnings, version and clinical references. Register a
  descriptor in `MedCalc/Catalog.lean`. Keep evaluation deterministic and side-effect free.
  The UI parses form state, awaits a typed result from the server's native Lean engine
  (`/api/medcalc/*`) and renders it. Neither Web nor Android runs a client-side Wasm or offline
  calculator engine; when the Electron server closes, MedCalc disconnects with the rest of the app.
  Keep formulas, thresholds and interpretation logic out of React, hooks and duplicated helpers.
- Keep structured `ScientificEvidence` with each instrument and register it in
  `MedCalc/EvidenceCatalog.lean`. Tie every formula, cutoff, classification and recommendation to
  source passages and real implementation or theorem names. Keep `descriptor.references` aligned
  with `evidence.bibliographicReferences`. Generate the derived HTML evidence dossier and
  per-category public documentation JSON from Lean (`packages/medcalc-core/lean-engine/`).
- Preserve evidence status. Use `.sourceVerified` only after checking a cited non-internal
  passage and recording the comparison's scope. Keep `.repositoryDocumented`, `.unverified`
  and `.projectDecision` where those descriptions apply.
- Declare which source applies when guidelines diverge. Use explicit constants and tables.
  For a clinical change, edit Lean first, update the instrument version and references, and explain
  threshold changes in the change summary. Check meaningful cutoffs below, at and above the boundary
  against independent clinical references. Check that normalization preserves score, category,
  threshold, interpretation and charts. Keep external field names at typed ingress boundaries.
- Keep calculator adapters, schema, metadata and fixtures with the instrument in `medcalc-core`.
  Keep calculator forms and presentation in `medcalc-ui`. When metadata or exports change, check
  registry discovery, navigation and search. Lazy-load the calculator route through the registry
  and keep layout in the route. Use shared calculator components, preserving unanswered inputs,
  keyboard access, visible focus, labels, mobile layout and dark mode.
- Verify the canonical evaluation path and reference cases. Follow the
  [formal verification policy](docs/architecture/formal-verification-policy.md) for the pinned
  Lean/Lake toolchain, `CheckAxioms.lean` and the system invariants. Proofs must contain no
  `sorry`, `admit` or custom axioms.

## Vault and runtime

See the [vault and recovery architecture](docs/architecture/vault-and-recovery.md).

- Use `bun:sqlite` in WAL mode. Seal sensitive data before every database or disk write using
  versioned AES-256-GCM envelopes, a random vault master key (VMK), random patient data keys
  (DEKs), calibrated bounded Argon2id for recovery and purpose-separated HKDF. Keep vault unlock
  separate from user authentication sessions (`packages/server-runtime/src/auth/local-auth.ts`).
  Clear authorized browser state when access ends.
- Append immutable versioned facts and update encrypted, rebuildable projections in the same
  transaction. Use HMAC for exact lookup and memory-only rich search. Preserve signed device
  histories and signed Merkle checkpoints. Rollback detection needs an independently retained
  newer checkpoint. Keep large payloads in authenticated encrypted chunked disk blobs. Apply
  TTL to ephemeral audio and preserve referenced durable clinical attachments.
- Keep the active database, WAL and blob files on the hub. E2EE for optional filesystem transport
  keeps artifact keys with authorized endpoints. Transport only verified immutable `.plumavault`
  snapshots and signed encrypted `.plumadelta` artifacts between enrolled peers. Snapshots and deltas
  must cover referenced durable blobs. Preserve original signed branches, keep conflicting fields
  pending review, and merge only the Yjs collaboration updates. Keep device credentials and
  ephemeral audio out of deltas. Never synchronize a live database or use last-write-wins
  for clinical text.
- Change public contracts first, then authorization, validations, persistence, revisions, audit,
  runtime and UI. Hono decodes and encodes at the boundary and invokes the managed Effect runtime.
  Keep orchestration in `server-runtime` layers and scoped services. Publish typed change events
  after commit and omit clinical payloads from general notifications.
- Use `NativeBackupService` and `NativeJobsService` for backup and restore. Preflight
  authenticates the artifact and binds approval to the reviewed source and current state. Preserve
  encrypted safety copies, exclusive publication, interrupted-restore recovery and session
  revocation. The automatic backup scheduler is scoped and stops with the runtime.
- Limit deployment claims to evidence. The authorized desktop host processes plaintext in memory
  after unlock. Do not claim LGPD, SBIS, CFM, ICP-Brasil, ANVISA, legal prescription
  validity, legal signatures or medical-device certification.

## Hit every surface

Before calling a feature or fix done, check every surface that applies:

- **UI entry points.** Routes, modals, keyboard shortcuts, and Omni commands (see
  [app-ui-graph.md](docs/architecture/app-ui-graph.md)). Fixing one entry point is not fixing the
  feature.
- **Reverse states.** Every way in needs a way out and visible status (lock/unlock vault, lock/sign
  out session, complete/reopen encounter, discard restore preflight). A one-way door is a bug.
- **Contracts and permissions.** Change `@pluma/contracts` first, enforce roles and authority on
  the server (authoritative), and mirror permission gates in the UI.
- **Access modes.** Check loopback, clinic LAN / Tailscale, and QR mobile capture behavior (for
  example, loopback-only profile selection by default and encounter-scoped capture tokens).
- **Platforms.** Check each change against Web, Electron, and Android, and update
  [multiplatform-parity.md](docs/architecture/multiplatform-parity.md) when a capability or its
  verification status changes. Put shared behavior in `client-runtime` and keep platform APIs in
  adapters. Record any surface whose verification is pending.

## Taste

- Favor simplicity and YAGNI. Do not preserve complexity just because it already exists or add
  machinery because it looks impressive; aim for the smallest model that makes correct behavior
  obvious.
- Complexity belongs at adapter boundaries. Domain logic and orchestration stay pure; React UI
  stays dumb.
- Prefer inferred types over redundant annotations. Avoid `any`.
- Outside `apps/web/src/features/`, use React `useEffect` only to synchronize with external systems.
  Derive values during render and act in event handlers. Avoid continuously repainting animations
  that peg the GPU.

## Documentation and artifacts

- Most code changes do not need an internal documentation update—agents can read the code. Use
  `docs/` for architectural decisions, cross-boundary constraints, and traps that are hard to infer
  from source. Do not enumerate fields, constants, file catalogs, change summaries, or pinned
  toolchain/dependency versions that drift—manifests (`.bun-version`, `package.json`, `bun.lock`,
  `formal/medcalc-lean/lean-toolchain`) are the source of truth.
- When a documented decision or constraint changes, rewrite or remove the outdated text instead of
  appending another account.
- Never commit implementation plans, research notes, or temporary scratch files into the
  repository.

## Verification and working scope

- Use focused checks when editing. Before release run the gates in the blueprint, including
  Lean and system invariants, Playwright in `quality/e2e/`, audit and smoke. Vault format changes
  require authenticated-envelope, replay, checkpoint, snapshot/restore and plaintext-sentinel
  checks with owned temporary vaults and synthetic records. Run `bun run vault:delta-proof`
  when changing delta format, history replay, or apply.
- For user-visible web UI changes, do one real-browser pass inspecting layout, keyboard focus,
  mobile viewport, and dark mode before handing back.
- MedCalc clinical tests specify independent reference cases and contracts. Do not add or
  maintain bug-history regression suites, snapshots or coverage quotas for calculators.
  Playwright covers critical user workflows. Keep clinical and security assertions intact.
- Keep the Bun test suite lean and parallel-safe (`bun test --parallel`, isolated temp dirs,
  `port: 0`). Register new MedCalc calculator reference cases in
  `packages/medcalc-core/test/reference-fixtures.test.ts` and test shared UI contracts in
  `packages/medcalc-ui` instead of adding per-calculator test files. Group related contract and
  integration scenarios per capability, reuse `createNativeHttpFixture().cookie`, and clone a
  closed temporary vault (`copyFileSync`) for destructive tampering cases instead of running
  calibrated Argon2id per assertion. Never weaken production KDF bounds to speed up tests.
- Preserve unrelated work. Manage background services as described above. Do not commit or push
  unless explicitly asked.

For the web production build, use the existing workspace build command. Keep strict cached AOT and the original Node path byte-equivalent, including the OCR/PDF/Lean resources. Do not share executable caches or enable Windows AOT automatically. See [Vite builder operation and verification](docs/architecture/vite-builder.md).
