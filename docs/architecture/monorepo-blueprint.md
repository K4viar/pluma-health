# Pluma Health monorepo blueprint

Pluma Health uses **Electron (`apps/desktop`) as the primary host/server** across Windows, Linux, and
macOS for up to five concurrent clinicians over localhost, clinic LAN, or Tailscale. Electron
embeds `apps/server`, the native Lean calculator binary (`medcalc_native`), the encrypted SQLite
vault, and local AI sidecars, and renders `apps/web` inside its desktop window. Closing Electron
always shuts down the embedded server (including on macOS) and disconnects all Web and Android
clients.

`apps/web` (served same-origin by the Electron server) and `apps/android` (connecting over HTTPS,
such as Tailscale) are full-featured thin remote clients with zero local databases, processing, or
client-side Wasm engines. The clinical workspace owns patient records and encounter workflows.
MedCalc supplies a dedicated calculator Hub and scores embedded in encounters, backed exclusively
by the server's native Lean engine (`/api/medcalc/*`).

## Topology

```text
pluma-health/
  apps/
    desktop/                 Electron host (Windows/Linux/macOS): embedded server lifecycle, window, menu
    server/                  Bun.serve, Hono, local auth, REST/OpenAPI/MCP, native WS, static web host
    web/                     React, plain Vite, TanStack Router/Query, Tailwind, Shadcn/ui thin client
    android/                 React Native thin remote client over HTTPS (no local DB or offline engine)
  packages/
    shared/                  Pure helpers
    contracts/               Effect Schema wire DTOs, IDs, permissions, commands and events
    vault-crypto/            Encryption, key hierarchy, signatures
    vault-store/             SQLite WAL, immutable facts, snapshots, encrypted disk blobs and TTL
    realtime-sync/           Yjs rooms, presence, 16 kHz PCM ingestion
    client-runtime/          Promise API for HTTP/WS, Yjs and audio capture transport
    clinical-domain/         Pure clinical validation and safety policy
    clinical-facts/          Immutable, versioned records, TranscriptFinal and AcceptedScoreFact
    projections/             Rebuildable views and longitudinal reads
    medcalc-core/            Lean bindings (native Bun & thin browser HTTP), catalog, schemas, docs
    rx-protocols/            Deterministic protocols, dosing, adjustments and safety alerts
    ai-pipeline/             Transcription, model roles, de-identification and proposals
    server-runtime/          Effect layer composition, lifecycle, jobs and EventBus
    ui/                      Shared React design system
    medcalc-ui/              Calculator forms and EmbeddedScoreCard
  formal/
    medcalc-lean/            Lean, Lake and CheckAxioms.lean
    invariants/              Executable system specifications and verification
  packaging/
    electron-builder.yml     Windows NSIS, Linux AppImage, macOS DMG packaging config
  quality/
    e2e/                     Playwright tests through real application entry points
  tooling/
    check-boundaries.mjs     Workspace dependency guard
    lean-build.mjs           Native Lean build, axiom check, evidence & docs publishing
    build-standalone.ts      Bun server compilation and web asset embedding
  docs/
    architecture/            Architecture and policies
    clinical-references/     MedCalc evidence and future Rx references
  AGENTS.md
  bunfig.toml
  bun.lock
  knip.json
  package.json
  playwright.config.ts
  tsconfig.base.json
  tsconfig.json
```

## Layers 0–4 and application dependencies

Internal imports use public `@pluma/*` exports. The allowed edges below express ownership.
`tooling/check-boundaries.mjs` enforces the allowed imports.

| Layer | Package | Allowed workspace dependencies |
| --- | --- | --- |
| 0 | `shared`, `contracts` | None. Pure libraries such as Effect are allowed. |
| 1 | `vault-crypto` | `shared`, `contracts`. No storage or application dependencies. |
| 1 | `vault-store` | `shared`, `contracts`, `vault-crypto`. Stores opaque facts and projections. |
| 1 | `realtime-sync` | `shared`, `contracts`. Runtime injects blob and STT adapters. |
| 1 | `client-runtime` | `shared`, `contracts`, browser-safe `realtime-sync` exports. Promise entry points. |
| 2 | `clinical-domain` | `shared`, `contracts`. |
| 2 | `clinical-facts` | `shared`, `contracts`. |
| 2 | `projections` | `shared`, `contracts`, `clinical-domain`, `clinical-facts`, `vault-store`. Keep reducers deterministic. |
| 2 | `medcalc-core` | `shared`, `contracts`. Pure bindings and catalog. Native server (`lean/native`) and thin browser HTTP (`lean/http`) adapters have separate entry points. |
| 2 | `rx-protocols` | `shared`, `contracts`, `clinical-domain`, `medcalc-core`. |
| 3 | `ai-pipeline` | `shared`, `contracts`, `clinical-domain`, `medcalc-core`, `rx-protocols`. Receives authorized inputs as DTOs. |
| 4 | `server-runtime` | Server-facing packages in layers 0–3. |
| 4 | `design-tokens` | Defines semantic values and generates CSS for Tailwind and Uniwind. |
| 4 | `medcalc-presentation` | `medcalc-core` schemas, form metadata and display models. Clients load Lean descriptors from the server and pass the input schemas to presentation functions. |
| 4 | `ui` | `shared`, `contracts`. |
| 4 | `medcalc-ui` | `shared`, `contracts`, `ui`, `medcalc-presentation` and browser-safe `medcalc-core` exports. |
| Apps | `apps/desktop` | `shared`, `contracts`, Electron main/preload APIs. Launches and manages `apps/server` as a child process; never imports React, UI, vault, runtime, AI, or other apps. |
| Apps | `apps/server` | `server-runtime` and server-safe libraries. Endpoints delegate orchestration to the runtime. |
| Apps | `apps/web` | `shared`, `contracts`, `client-runtime`, `design-tokens`, `ui`, `medcalc-ui` and browser-safe `medcalc-core` exports. |
| Apps | `apps/android` | `shared`, `contracts`, `client-runtime`, `design-tokens`, `medcalc-core`, `medcalc-presentation`. |

`medcalc-core` and `rx-protocols` never import AI, vault storage, the server runtime or React/UI.
`ai-pipeline` never imports `vault-store` or `clinical-facts`. `apps/desktop` never imports React,
UI, `vault-store`, `server-runtime`, `ai-pipeline`, or other apps. `apps/web`, `apps/android`,
`ui` and `medcalc-ui` never import server/runtime, vault, AI or native Lean entry points. No React
code invokes `Effect.run*`. Run `bun run check:boundaries` for changes to these edges.

## Desktop host, HTTP, events and jobs

`apps/desktop` runs Electron as a single-instance desktop host. On startup, `DesktopServerManager`
spawns the embedded server (`apps/server/src/server.ts` in dev, or bundled `pluma-health(.exe)` +
`medcalc_native(.exe)` under `resources/server/` in packaged builds) with `--desktop-shell`,
`--no-open`, and `--shutdown-on-stdin-close`, awaits the `native-server.ready` handshake on stdout,
and opens a sandboxed `BrowserWindow` (`contextIsolation: true`, `nodeIntegration: false`,
`sandbox: true`, `webSecurity: true`) pointing at the server origin. On `window-all-closed` (across
Windows, Linux, and macOS), `before-quit`, or `SIGINT`/`SIGTERM`, Electron closes stdin and sends
`SIGTERM` so the embedded server drains HTTP, closes all WebSockets with code `1001`, disposes
`medcalc_native` and local AI sidecars, and closes SQLite WAL cleanly.

Desktop startup and uninstall cleanup share a per-profile Electron lock outside the profile
directory. Windows holds Electron's lockfile open during cleanup, so keeping it outside the
profile lets an exclusive cleanup delete the profile.

`Bun.serve()` owns WebSockets. Hono owns Pluma and MedCalc REST, OpenAPI and MCP. Hono checks
host, origin and session, decodes ingress with Effect Schema and encodes public responses.
Effect services in `server-runtime` enforce role, patient and encounter access and own
the vault lifecycle. The server exposes `capabilities.desktopShell` on `GET /api/environment` and
stores its installation UUID in `environment-id` beside the vault metadata. Snapshots carry
the vault identity. A restore retains the destination installation UUID.

`client-runtime` owns the typed HTTP operations, the access epoch, and the general and encounter
event processing. Effect Atom exposes access and live connection state to React. TanStack Router
handles navigation and TanStack Query caches server reads. The Web adapter applies the runtime's
query invalidations and provides browser lifecycle and capture APIs. Vite builds the Web assets
that the standalone Bun executable embeds. The build stores Brotli and gzip variants when their
combined size is smaller than the original. The server negotiates those static responses and
streams decompressed bytes for clients that require identity encoding.

Native builds trim the runtime and compile the server and its archive worker ahead of time
without embedding function source. Linux builds first record startup order with a temporary
home and vault on loopback, then use that profile for the final build. Cross-platform and
explicit baseline CPU builds use Bun's bundled JIT runtime because AOT targets the build host.
The build receipt records which mode was used.
Node is used by development tooling and the Electron main process. See the
[multiplatform parity matrix](multiplatform-parity.md) for the state of each surface.

The Web adapter resolves the installation descriptor without credentials before reading vault
and session state. The access gate observes both vault status polling and `serverConnectionAtom`
disconnection events so closing the Electron server disconnects Web clients almost immediately
and clears private client state. The client runtime releases audio capture resources when the
capture session or runtime closes.

Services publish typed events after their transactions commit. The general event bus carries
identifiers and job summaries in protocol-v2 `server.event` envelopes with an explicit audience.
The WebSocket adapter checks current access before forwarding. Clients mint a ticket at
`POST /api/ws-tickets` before opening the general event channel or a full encounter channel.
A ticket lasts up to 30 seconds and binds the session, unlocked vault generation, origin and
route. Reconnects mint a new ticket. QR capture uses its separate encounter-scoped grant.
Clinical payloads travel through authorized encounter channels. The shared client runtime
selects the queries to invalidate. Lock, logout and access loss clear authorized client state.

`CommandService` and `JobQueueService` run backup and restore outside HTTP handlers. Clients follow
the returned job ID through authorized job reads and events. Job records store safe lifecycle
summaries. Stale queued or running jobs become cancelled on restart. The automatic backup
scheduler stops with the runtime. [Vault and recovery](vault-and-recovery.md)

### Google Calendar

The hub owns the optional Google Calendar OAuth grant for each authorized clinical user.
The callback consumes one short-lived state and checks the initiating session, current role, and
unlocked vault instance, independently of the callback browser's cookie jar. Calendar credentials,
private event identifiers, and the incremental sync cursor stay in the encrypted vault. A grant is
usable only under the device identity that established it.

The scoped scheduler uses the native job queue for automatic and requested sync. The hub stages
all event pages before applying imported intervals and advancing the cursor in a transaction.
Google's `410 Gone` response triggers a full fetch and reconciliation. Outbound updates use opaque
identifiers and Google entity tags to restrict changes to verified Pluma Health mirrors. The agenda
uses the resulting timed intervals for conflict checks. [Google Calendar sync protocol](https://developers.google.com/workspace/calendar/api/guides/sync)

## MedCalc Hub and encounter scores

Lean owns calculator validation, formulas, interpretations, versions and evidence. The Hub is
the dedicated calculator entry point. Embedded encounter scores use the same catalog and engine
through `medcalc-ui`. Calculator pages use the lazy registry. Components parse form state and
render typed results.

REST, MCP, Web, Electron, and Android ALL evaluate exclusively through the server's native Lean
engine (`engineRuntime: "lean-native"` over `/api/medcalc/*`). There is no browser Wasm runtime or
offline calculator mode; `/calculators/*` routes sit behind the vault and session gates so closing
the Electron host disconnects MedCalc along with the rest of the application. The Lean build
compiles `medcalc_native`, runs `medcalc_check_axioms`, and publishes only the derived HTML
evidence dossier and per-category documentation JSON (`packages/medcalc-core/lean-engine/`).

`score_router` selects catalog IDs (using only the local CPU decision model `d1_2b` over `/v1/systemone`). `score_extractor` (falling back only to `scribe`) invokes only a selected calculator through a native AI SDK tool call (or structured-input compatibility mode for unsupported providers and Cloud ZDR). The local MCP client negotiates, discovers and calls the same JSON-RPC handler as the external MCP endpoint; it sends only validated calculator arguments, not chart state. Decision questions and MCP descriptions reuse canonical Lean evidence documentation. Routing uses original sources rather than feeding generated Scribe text back into selection, and retains clinical relevance instructions in each compact question. MCP advertises short tool names derived from canonical calculator IDs; the AI tool receives only the selected instrument schema and a brief description. Full MCP discovery retains documented inputs and limitations. Once the validated tool returns, the result is used directly without a second generation step. Independent calculator calls are used; the multi-tool batching experiment was removed after measuring worse latency. Personal calculator discovery preferences are encrypted in the clinician settings record, edited by a separate authenticated endpoint, and applied before category/instrument questions and before background extraction. The physician may pause automatic discovery or exclude instruments from the current proposal card or AI settings. Explicit calculator commands, manual completion and previously approved scores remain available. A missing decision model causes a visible configuration error for explicit suggestion requests; background proposals report selection unavailable while preserving other successful outputs. Dated and speaker-attributed sources are preserved in clinical context and evidence. The adapter supplies inputs carrying `EvidenceRef` with `Confirmed`, `ExplicitlyDenied` or `Missing`. An extracted answer must be supported by the cited source statement for that specific field. An unverified answer remains missing. A missing input required by the applicable schema branch produces a `PartialScoreCard`. Complete inputs go to Lean through MCP for evaluation; the full formal result is returned and retained. If the clinician completes a partial proposal, the server evaluates the updated inputs through the native engine before acceptance. The approval transaction rechecks the collected evidence, including eligible lab revisions and the current note, summary, vitals and transcript. Explicit approval appends an `AcceptedScoreFact` with the reviewed inputs, evidence, instrument version and engine stamp.

## Encounter collaboration and mobile capture

One authorized Yjs room holds each encounter draft. Tiptap exchanges edits and presence over
the encounter WebSocket. An explicit commit validates the observed revision and patient
linkage before recording a chart revision and its audit entry. Reconnection resynchronizes
the draft within the authorized room.

The QR capture workflow opens the encounter's `/capture/:encounterId` URL on a phone with a
short-lived token. The token grants capture, draft editing and live transcript for that encounter.
Chart commits, proposal approvals and administration require a clinician session. The capture
client hides clinical content while reconnecting and discards it on expiry or failed
reauthorization. The browser sends sequenced 16 kHz PCM in 250–500 ms frames. The host stages
audio in encrypted disk blobs with a retention deadline. Interim transcript tokens stay in
memory and on the authorized socket. Each stable `TranscriptFinal` gets one encrypted WAL
row, with retry deduplication. When a capture grant expires during a recording, the host
finalizes the audio it already accepted if the originating clinician session and encounter
still authorize it. Expiry finalization uses local transcription and skips proposal jobs.

The server ships its Nemotron sidecar next to the standalone binary. The installer pins NeMo
Speech and the NVIDIA checkpoints. The runtime reads the installed environment and weights,
starts Python in a private temporary directory and sends PCM over an authenticated loopback
WebSocket. The sidecar loads the weights once and opens independent streaming ASR and diarization
state per recording. PCM accumulation runs independently of GPU work. Between streaming chunks,
the beam decoder uses bounded, absolute-frame slices of the same post-prompt encoder output.
The hub commits one encrypted greedy final before broadcasting it. A later signed acoustic
revision updates the same turn and preserves the original, even across an interruption. Acoustic speaker IDs
are scoped to the recording. A clinician can separately assign a clinical role to each turn.
If the sidecar disconnects, the host retries once by replaying the encrypted staging stream from
the beginning. Proposal jobs wait for the final transcript. Authenticated desktop capture with
Nemotron accepts up to 120 minutes. Mobile capture still observes its encounter grant expiry.

## AI roles, GPU scheduler and Cloud ZDR

Configure `stt`, `deidentifier`, `scribe`, `score_router`, `score_extractor` (optional) and
`rx_selector` independently. Transcription (`local` or `nemotron`) and `deidentifier` (`local`
OpenAI-compatible loopback endpoint or local GPU `openmed_pii`) stay on the trusted desktop host.
`score_router` and `rx_selector` also support the local CPU decision model `d1_2b` via
`llama-server` (`/v1/systemone`). `GpuScheduler` in `server-runtime` coordinates leases for
`nemotron`, `openmed_pii`, `d1_2b`, `ocr` and exclusive heavy local LLMs such as Strata. Lightweight
models share available VRAM. CPU OCR uses a zero-VRAM lease and can run alongside a heavy LLM.
The scheduler evicts idle GPU models to make room for exclusive workloads and calls Strata's
`POST /unload` when other GPU models need the card. The VRAM probe has a deadline. Runtime shutdown
interrupts lease work and unloads the sidecars. Post-recording proposals run `d1_2b` routing before
a single heavy LLM window for Scribe prose anamnesis and score extraction.

The hub applies a generation deadline to each encounter proposal stage, including time spent
waiting for the GPU. An authenticated proposal request with a valid body can keep its HTTP
connection idle during generation. The client allows time to receive the hub's timeout response.
Disconnecting a request interrupts its pending lease or provider call.

The `deidentifier` receives authorized text and returns identifier spans for reversible
tokenization. The host validates the structured response, checks for known identifiers that remain,
and restores known tokens only in authorized outputs. The mapping stays in memory. Raw PCM stays
on the trusted host.

For cloud text generation, the Vercel AI SDK `wrapLanguageModel` boundary checks the HTTPS
provider, endpoint and model against the operator's ZDR allowlist. Reversible pseudonymization
is the default for generation, streaming and retries. Direct text requires an explicit role
setting and an additional operator authorization for the exact credential and route. Required
redaction failures or invalid cloud routes refuse the request before transport. There is
no automatic Cloud ZDR fallback. The operator supplies the allowed provider, endpoint and model
tuples in `PLUMA_ZDR_ALLOWLIST` and resolves cloud credentials through `PLUMA_ZDR_KEY_<REF>`.

Unresolved acoustic spans enter the text prompts with encounter-scoped IDs. A local validator
checks whether the clinician's note resolves the same fact and attaches clinically relevant IDs
to the affected Scribe section, calculator field or protocol item. The live monitor stays quiet.
After recording, the clinician can hear the authenticated clip and resolve the point. One signed
review records the choice for every dependent proposal. A changed calculator input is evaluated
again by the native Lean engine before separate approval. These reviews update encounter-level
counters inside the vault. Beam support and word confidence are uncalibrated acoustic measures.

## Structured labs and prescriptions

The longitudinal chart carries typed lab results with analyte, value, unit and measurement
time. Lab corrections retain prior facts. Encounter context includes eligible measurements
through the consultation date in the host's time zone. An active consultation today uses
the server read time as its cutoff. The server uses the same rule on Rx approval.

The Scribe drafts structured Brazilian Portuguese clinical anamnesis prose following active
consultation template headings (or default clinical sections), requiring verified verbatim
`EvidenceRef` citations from transcript turns for every drafted section, and merges in the order
Manual Note > Structured Chart Data > Audio Transcript. A disagreement with a manual value emits
`SourceConflict` with `resolution: "kept_manual"`. All proposal writes require explicit clinician
approval.

`rx_selector` supplies candidate IDs from the protocol catalog. `rx-protocols` computes
doses, adjustments and alerts from current patient context. A blocking alert forces
`blocked: true` and prevents issuance at the server, including direct requests.
An eligible proposal needs explicit approval and a current revision. MVP prescription
signatures are symbolic metadata.

## Dependency and toolchain management

Exact dependency and toolchain versions live only in repository manifests so documentation never
drifts:

- `.bun-version` and `package.json` (`engines`, `packageManager`) pin Bun and supported Node ranges.
- `package.json` (`workspaces.catalog` and workspace manifests) and `bun.lock` pin JS/TS packages.
  Use `catalog:` for shared versions and `bun install --frozen-lockfile` for a reproducible install.
- `formal/medcalc-lean/lean-toolchain` and `formal/medcalc-lean/lake-manifest.json` pin Lean and
  Lake.
- `apps/android/android/gradle/wrapper/gradle-wrapper.properties` and
  `apps/android/android/build.gradle` pin Gradle and Android build dependencies.
- `bunfig.toml` owns Bun format, lint and test discovery settings.

## Root scripts and release checks

| Run with `bun run` | Purpose |
| --- | --- |
| `dev`, `dev:desktop`, `dev:server`, `dev:web` | Run the Electron desktop host, the paired server+web dev mode, or either application. |
| `fmt`, `fmt:check`, `lint` | Bun native formatting and lint, comment policy and React Compiler checks. |
| `check`, `typecheck`, `tools:typecheck` | CI and release verification run a full `check`. Use `typecheck` for incremental local checks and `tools:typecheck` for tooling. |
| `check:boundaries` | Enforce workspace dependencies and the React runtime rule for application and package sources. |
| `tokens:generate`, `tokens:check` | Regenerate or check the Web and Uniwind stylesheets. |
| `test`, `test:native`, `test:aot` | Run the regular suite, focused server tests or the AOT compatibility suite. |
| `build`, `build:standalone`, `build:desktop` | Build the Vite app, compile the Bun standalone server with embedded web assets, and bundle Electron main/preload. |
| `verify` | Format check, lint, boundaries, typecheck, native Lean proofs, tests, invariants, hygiene and build. |
| `lean:verify` | Rebuild native Lean, verify axioms, and regenerate published documentation and evidence HTML. Use `--check-only` to verify proofs and compare generated docs/evidence with checked-in files. |
| `hygiene` | Run `bunx knip` for unused exports, files and dependencies. |
| `test:e2e`, `security:audit`, `smoke` | Run Playwright, audit dependencies and exercise the local server and web ports. |
| `recover:admin`, `vault:proof`, `vault:checkpoint`, `vault:snapshot`, `auth:proof` | Scoped administrator recovery and vault/auth operations and checks. |

The AOT suite compiles the encounter tests separately. A combined test bundle can mask
initialization failures in dependencies such as the signing renderer's PDF fonts.

Before running `verify` or `test:e2e`, install Chromium with `bun x playwright install chromium`.
For release, also run `security:audit` and `verify:os-smoke`. Follow the
[formal verification policy](formal-verification-policy.md) when changing Lean or the system
invariants.

## Prepare a pull request for CI

Use a draft pull request while pushing intermediate commits. On a draft, the required
`release-gate` stops before checkout and displays a notice. Mark the pull request **Ready for
review** to run the impact-selected gate on the current merge revision. PRs targeting `dev` use a faster development profile (`dev-gate`); promotion PRs targeting `main` recompute impact with the protected `release-gate`. Each later push to a ready
pull request starts a new run and cancels the previous run if it is still in progress. Direct pushes
to `dev` do not duplicate PR checks. Release branches, version tags and manual dispatches run the
complete Linux CI suite. See [CI impact policy](ci-impact-policy.md) for scope, release requirements,
cache warming and the conservative fallback rules.

## Run the native smoke check in GitHub Actions

Once `os-native-verify.yml` is on the default branch, dispatch it against the branch you want to
test. Windows is the default; `macos`, `macos-intel`, and `linux` remain manual diagnostic targets only.

```sh
gh workflow run os-native-verify.yml --ref <branch> -f target=windows
gh run watch
gh run view --log-failed
```

Select the dispatched run when prompted. The workflow automatically checks only Windows on version tags and ready pull requests to `main` that touch platform-sensitive paths. Linux and macOS desktop development and distribution are paused pending signing interoperability. Shared Linux CI and Android builds remain required.

To run the check locally, build with `bun run build` and then run `bun run verify:os-smoke`.

## Managed deployment

The same standalone executable supports an operator-provisioned, synthetic-only hosted staging mode with separate container/vault per workspace. See [cloud hosting](cloud-hosting.md) for scope, security boundaries and operation. Local Electron remains the default host; remote Electron is an HTTPS thin client without the local native bridge.
