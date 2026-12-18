# Managed hosting (synthetic staging)

The same repository and standalone server serve local, self-hosted and managed
deployments. Hosted staging is a separate deployment mode, not a second clinical
engine or a new vault format. Only synthetic data is authorized in staging.

## Workspace isolation

One rootless Podman container, named volume and encrypted SQLite vault per
workspace. The server listens on container loopback; a TCP forwarder exposes it
only on a host loopback port. Containers use a non-root UID, read-only root,
dropped capabilities, no-new-privileges and bounded CPU, memory and process
counts. No host clinic vault, GPU, container socket or model directories are
mounted. This is a staging isolation model, not a production security guarantee.
Only an operator can provision workspaces; no public registration or routing
control plane exists yet.

From the repository, with the native Lean binary available:

    bun run cloud:build
    bun run cloud:workspace start dev --port 18787
    bun run cloud:workspace status dev
    bun run cloud:workspace usage dev
    bun run cloud:workspace stop dev

Stopping removes the container, not its named volume. Start again with the same
workspace ID to reopen the same encrypted vault. Initialize it through the local
browser with synthetic credentials and retain the recovery key privately.
Never put vault passwords or recovery keys in an environment file.
Run `bun run cloud:smoke` to exercise disposable workspaces, tenant session
isolation, encrypted snapshot download and persistence after restart.

## Operator-managed vault custody

For a new synthetic workspace, create a private JSON secret with a randomly
generated passphrase (32–1024 characters), outside the repository. The secret
format is `{"passphrase":"..."}`. The initial admin input is a separate JSON
document matching the native setup schema; do not reuse the vault passphrase.
The operator must protect provisioning stdout, which includes the recovery key.

    podman secret create pluma-staging-managed-demo-unlock /absolute/private/unlock.json
    bun run cloud:workspace provision managed-demo < /absolute/private/admin.json
    bun run cloud:workspace start managed-demo --port 18788 --managed-unlock

Provisioning runs offline. Startup reads a private mounted secret and unlocks
before listening; account authentication is still required. A separate named
backup volume receives the automatic daily/close/lock snapshots. Users can
download snapshots but cannot rotate the operator key, lock the whole vault,
change backup destinations, restore over the managed vault or import deltas.
Portable recovery requires authorized release of the necessary key material.
Podman's default secret driver is not a production encrypted secret manager;
the backup volume is not offsite and may share the same physical disk.

## Protected external staging

The intended hostname is staging.plumahealth.com.br, separate from the future
production and telemetry origins. Configure the domain zone and registrar
nameservers in Cloudflare first. Create a Cloudflare Access self-hosted
application restricted to named development testers, with default deny, before
creating the named tunnel. Use a private copy of
`packaging/cloud/cloudflared.example.yml` and `.env.cloud.example`.
Keep tunnel credentials, Access configuration and OAuth secrets outside Git.

After initializing the synthetic vault on loopback, stop its container and start
it with the same workspace ID, port and:

    bun run cloud:workspace start dev --port 18787 --origin https://staging.plumahealth.com.br --env-file /absolute/private/path/cloud.env

Supply the Access team name and application audience. The tunnel must validate
Access and preserve the configured origin Host; the app independently verifies
the signed Access assertion on every request, including WS upgrades. Missing or
invalid assertions are denied. An uninitialized vault cannot start in remote
mode. Do not use an unauthenticated quick tunnel. Cloudflare terminates TLS; the
local Caddy transport guarantees do not automatically apply to that edge.

## Authentication and desktop

Optional Google OIDC uses authorization code, PKCE, one-time state, nonce and
verified issuer/audience/signature. Configure an HTTPS OAuth web client callback
at /api/auth/google/callback and explicit Google subject-to-existing-user-ID
bindings per workspace. No automatic linking by email or account creation.
Google login authenticates a user after vault unlock; it does not unlock or
recover encryption keys. Browser sign-in is available only when configured.

Electron accepts --remote-url with an exact HTTPS origin. In remote mode it
uses an origin-specific browser session and no embedded clinical server. Password
login remains available. Remote Electron and Android both support opt-in
system-browser Google OIDC handoff using PKCE and one-time start tokens under
`/api/auth/google/handoff*`. The system browser completes authorization without
receiving a clinical session cookie; the client exchanges the matching PKCE
verifier directly for its own session (and Android returns via the token-free
`plumahealth://auth-return` intent filter or manual app switch). Both flows
require HTTPS, an unlocked vault, and explicit subject-to-user-ID bindings, and
were verified against synthetic OIDC fixtures (real Google OAuth client
commissioning remains an operator step).

### Remote desktop execution bridge

Remote Electron exposes a separate narrow, version-3
`plumaExecution` preload, never the local host bridge. It has no renderer-provided
paths, URL targets, shell commands, environment variables, credentials, model
arbitrary installation or vault access. Every IPC invocation checks the exact configured
HTTPS origin, main frame and main-window identity. The native confirmation
dialog grants temporary execution; reload, main-frame navigation, renderer
failure, window close, explicit revocation and normal application-session
revocation disable it. This is a local resource permission, not an independent
attestation of the hosted clinical session.

The main process uses a fixed bundled executable (trusted source entrypoint in
development) in `--device-execution-worker` mode. It starts no clinical runtime,
vault, HTTP listener or telemetry exporter. A bounded, schema-validated private
stdin/stdout exchange carries one request and response at a time. A persistent
child reuses one Effect runtime, GPU scheduler and initialized model backends
within the authorization. OCR and PII idle unload defaults to 60 seconds;
Nemotron in device mode also has a 60-second idle unload instead of immediate
release. The parent stops the whole worker after 120 seconds without requests.
Parent EOF, cancellation, revocation or malformed framing stop the child and
dispose model resources; no job is replayed automatically. The existing authenticated loopback sidecars remain internal to that
child; the hosted renderer receives no sidecar addresses or tokens. Only one
job runs at a time, with explicit cancellation and a finite deadline. The worker
inherits a reduced environment and cannot receive provider keys via IPC.

The allowlist contains native OCR, OpenMed PII redaction, Nemotron PCM transcription sessions, d1-2B decisions, and fixed catalog resource management. Local
installation readiness is a file-presence probe, not a successful inference
guarantee. The resource paths come from existing local configuration (or the
operator's local CLI option). Remote desktop resource controls use the existing verified catalog for installation, testing, activation and download cancellation. Each resource mutation requires separate native approval except cancellation. Status omits local paths and internal diagnostics. A compromised trusted origin could
request these bounded operations while authorized, but cannot choose local files
or arbitrary executable operations. This is not a general sandbox for untrusted
native model binaries.

Native OCR is wired into lab import and scanned library PDF recognition.
Device-origin results remain untrusted and require clinician review and existing
server authorization. The redaction operation returns redacted text without the reidentification map. Hosted inference uses the independent server deidentifier when the authorized route requires pseudonymization; duplicate client detection is not performed. Direct text requires explicit role selection and server authorization for the exact credential. The client cannot bypass ZDR or required pseudonymization. The native Nemotron
adapter accepts an opaque local session UUID, 16 kHz mono signed 16-bit PCM
frames of up to 16,000 bytes, ordered frame sequences, poll, finish and cancel.
Only one session is active; OCR/PII are denied while it holds the worker.
At most 32 frames are buffered, a full queue returns explicit backpressure
without advancing sequence, and output is bounded to 128 events/512 KiB.
The stream is limited to 230.4 MB of PCM and 28,801 frame positions. The
adapter waits for the sidecar WebSocket ready event and requires explicit
completion; premature disconnects fail rather than report successful
finalization. Speaker-segment IDs, interim, final and refined events remain
model proposals, not clinician identity or clinical record authority.
Native desktop recording is explicitly selected in the consultation. Recognized turns travel with ordered PCM frames through the existing authenticated encrypted staging/review/archive pipeline, with server-assigned clinical identifiers and device recognition provenance. Full session access is required; mobile capture tokens cannot submit device recognition. Audio is still transmitted to the server for review.

Foreground score and prescription proposals prefer installed native d1-2B when authorized and selected; the server retains clinical calculation, validation and approval. A session/actor/encounter-bound in-memory broker serves one bounded task at a time, consumes replies once and expires after five minutes; no tasks persist or replay. The client waits for a decision task using a bounded ten-second long poll, rather than sending repeated requests during server work. Missing native capability uses the configured server route; failure after delegation does not silently retry on another provider. Background proposals retain server routing. Browser OCR and native OCR retain existing routing. Android remains a thin client.

Synthetic speech transport and encrypted clinical record integration, authenticated foreground decision delegation and real OCR are tested. The actual native worker has also been exercised on Linux with the installed d1-2B Q8 model, OpenMed Portuguese model and Nemotron ASR/diarization checkpoints using CPU inference and synthetic data. This checks startup, inference, ordered frames, explicit completion and shutdown; it does not establish clinical accuracy, multi-speaker diarization quality, CUDA performance, full remote resource downloads or packaged desktop compatibility. Worker stdout is reserved for strict request/reply framing; model diagnostics go to stderr.

Run `bun run cloud:test-bridge` on Linux with uv, OpenSSL and an Electron display
to exercise a disposable HTTPS renderer, mocked native dialog decisions, real
native OCR, strict IPC, cancellation and reload revocation. Windows/macOS and
packaged Electron require independent verification.

## AI usage and safety

Hosted staging has a private, persistent per-workspace SQLite usage meter,
separate from optional telemetry. Authorized cloud model requests reserve a
monthly request and conservative token-unit allowances before sending; both default to zero.
Each request reserves a fixed envelope of 81,920 units against the persistent request counter.
Managed transport rejects oversized bodies, non-text messages, multiple completions, unsupported
parameters and output caps above 8,192 tokens. Returned input/output token counts are best effort.
These units are deliberately conservative estimates, not provider-billed tokens or a monetary cap.
Configure provider-side hard spend limits and verify model-specific billing before enabling paid
production usage. No prices or payments are implemented.
The existing provider policy and ZDR checks continue to apply. Native inference
sidecar installation is not supplied by the container.

Device OCR uses a dedicated Web Worker with bundled Tesseract.js and Portuguese
language data served from the application origin, without an external CDN.
Hosted browsers prefer device OCR when supported; existing local deployments
default to server OCR. Users can explicitly switch routes; no automatic fallback
sends documents to another provider. The laboratory path uploads the original
and recognized text for existing authorization, review and archive; untrusted
device recognition is recorded as such in the approved result provenance.
The library can also recognize scanned PDFs locally before saving the text.
File and page bounds apply. Native OCR is preferred in an authorized remote desktop when available; ordinary hosted browsers retain the browser OCR default.
Run `bun run cloud:test-browser` after `bun run cloud:build` to verify packaged
browser OCR with a disposable vault.

The existing encrypted snapshot and recovery mechanisms are reused; local
snapshots in a separate named volume are not offsite disaster recovery. Before clinical
production, implement and verify independent backup destinations and restores,
key custody/unattended restart, tenant onboarding and routing, network and
filesystem isolation, abuse controls, subscription lifecycle, local/cloud AI
routing with explicit privacy policy, and production monitoring. Do not expose
this staging environment to real patient data.
