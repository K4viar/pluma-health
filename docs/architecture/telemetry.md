# Technical telemetry

Pluma's local server owns instrumentation for the Web, Electron and Android clients. The
administrator's **Privacidade e diagnósticos** section manages independent local diagnostics,
product usage, performance/AI and errors. External sharing defaults to off. Clinical
features do not depend on any telemetry destination.

## Deployment and boundaries

Configure the optional exporters in the server environment (see `.env.example`).
`PLUMA_POSTHOG_HOST` is the HTTPS ingestion origin, not the project dashboard URL;
`PLUMA_POSTHOG_TOKEN` is a project ingestion token, never a personal/admin API key.
Use a dedicated project with ingestion and retention controls. The AI exporter uses
[Capture v1](https://posthog.com/docs/api/capture-v1); self-hosted instances need the
corresponding AI endpoint. Regular analytics use the supported legacy batch endpoint.
For optional [OTLP/HTTP](https://opentelemetry.io/docs/specs/otlp/) JSON signals, configure
`PLUMA_OTLP_ENDPOINT` as an HTTPS collector base URL and optionally a bearer token. A
collector can route signals to the selected compatible backends; the PostHog capture token
and OTLP token are not interchangeable. No collector or additional SDK is installed by Pluma.

A random installation identifier and preferences persist in the separate local telemetry configuration; local diagnostics additionally retain bounded daily aggregates for 30 days. Standalone server configurations are separated by a local hash of the vault path (never exported). It is not a person identifier, although installation activity
can still be linkable. Explicit opt-in in the environment applies only at first initialization;
existing preferences are not overridden by a restart. Revoking sharing discards the pending
queue and aborts exports where possible. Already delivered records remain subject to
the destination's retention and deletion policy. Local diagnostics can be disabled and cleared independently. History is flushed at ten-second intervals and at clean shutdown; a forced exit can lose recent observations. Failure to write or delete history is surfaced. It is not a clinical audit trail.

Telemetry is constructed from allowlisted operation types and scalar measurements, not by
serializing requests, prompts, model outputs, exception messages, stacks, URLs, paths,
patient or encounter identifiers, credentials, or audio. No automatic browser capture
or session replay is enabled. The OTLP runtime is isolated from the clinical runtime;
it records only explicit fixed-name operations, numerical metrics and categorized warnings.
Its spans measure individual operations, not a complete distributed clinical trace.

Delivery is bounded, in-memory, best-effort and batched, with backoff and terminal rejection
handling. Events have stable UUIDs across retries. No clinical database stores the queue.
Periodic sampling limits resource events; successful OTLP spans are sampled. A failed
export or offline installation must not interfere with clinical operations.

## Reading the metrics

The local view reports server CPU/RSS/host memory, observed managed child processes and
GPU scheduler state. Per-process CPU is OS-dependent and approximate; numeric-only process snapshots attribute live descendants to their nearest registered root, excluding unrelated and detached workers. RSS sums may count shared pages more than once. NVIDIA compute-process VRAM is measured when the driver reports a numeric value; unavailable readings are not replaced with zero. Scheduler reservations remain estimates. Local history stores daily operation totals and peak server RAM/CPU, not raw time-series or identifiers.

For a central PostHog dashboard, use distinct installation counts on `app_started` (not
physician counts), feature breakdowns on `feature_used`, latency percentiles on
`operation_performance` and timed `feature_used` events, categorized failure counts on
`operation_failed` and `app_start_failed`, and numeric resource properties on
`resource_sample`, `sidecar_resource_sample`, and `gpu_resource_sample`.
The AI Observability stream uses content-free `$ai_generation` events with latency,
token counts when provided, and role/backend breakdowns. Model identities and prices are
not inferred. Independent inference calls receive fresh trace identifiers, never clinical
conversation identifiers. Nonzero managed-process exits and the next startup after an unconfirmed shutdown are categorized separately. The local session marker contains a PID and random session marker solely to detect a dead prior process; neither is uploaded. Power loss, forced termination, and crashes cannot always be distinguished. Raw dumps, stacks, exception text and stderr remain deliberately excluded.
HTTP durations for accepted background jobs or streaming requests measure request handling,
not the full asynchronous task. Model boundary instrumentation measures generation and
stream completion separately.

The participating installations are a self-selected sample. Counts are not exhaustive
or suitable for clinical audit, billing, or evaluating care quality. Validate the
project's capture, quota and retention configuration with synthetic events before release.

## Open-source distribution and private analytics

The instrumentation and relay source are public. All collected analytics remain private.
Do not publish dashboards, reports, raw events, read credentials or central ingestion tokens.
For first-party distribution, use the relay as the only central ingestion destination.
Forks may configure their own PostHog instance or disable external telemetry.
A publicly distributed relay URL is not an authentication mechanism; its abuse controls
limit exposure but cannot verify a genuine installation.

### Relay deployment

`tooling/telemetry-relay.ts` implements the two capture paths used by Pluma. Run it in a
separate private server environment with `PLUMA_RELAY_UPSTREAM_ORIGIN` (PostHog Cloud
ingestion origin) and `PLUMA_RELAY_UPSTREAM_TOKEN` (dedicated project capture token).
Set `PLUMA_TELEMETRY_RELAY_URL` in clients to the public HTTPS origin of the relay; no
upstream token is shipped. The relay accepts a maximum of 20 validated events per request,
64 KiB body size, bounded concurrency, and fixed event/property schemas. Only the
upstream token is injected, not client headers or forwarded IP addresses. Default limits
are 10,000 events per UTC day globally and 1,000 per installation, configurable through
`PLUMA_RELAY_DAILY_EVENTS` and `PLUMA_RELAY_DAILY_INSTALLATION_EVENTS`; request limits
per immediate peer use `PLUMA_RELAY_DAILY_ADDRESS_REQUESTS`.

The relay listens on loopback by default. It requires a persistent quota SQLite database,
separate from any clinical data. Atomic reservations enforce the per-day global,
installation and request limits, plus separate calendar-month caps (300,000 ordinary
events and 80,000 AI events by default). Quotas count delivery attempts, including
ambiguous failures, and expire on UTC period boundaries. Only keyed subject hashes and
counts are retained. Do not use a separate database per replica. A database error
fails closed. Keep destination-side billing limits as independent protection.
The relay cannot prove that an event came from an authentic installation.

For a single Linux host:
1. Build a standalone relay with the pinned Bun version:
   `bun run build:telemetry-relay`.
2. Copy the executable to `/usr/local/bin/pluma-telemetry-relay`. Create a dedicated
   service account and provision `/etc/pluma/relay.env` (mode 0600) from
   `.env.relay.example`; use an absolute quota path
   `/var/lib/pluma-telemetry/quota.sqlite`.
3. Install the example unit in `packaging/telemetry/pluma-telemetry-relay.service`
   and configure a TLS reverse proxy using the Caddy example. Replace the example
   hostname with a domain you control. If enabling trusted loopback proxy mode,
   the proxy must overwrite the client-IP header and be the only public ingress.
4. Verify `GET /healthz` returns 204 via HTTPS, then send synthetic capture events.
   Do not enable client distribution until the relay is externally reachable.
5. Build official standalone binaries using the public origin:
   `bun tooling/build-standalone.ts --telemetry-relay-url https://YOUR-RELAY-HOST`
   (or set `PLUMA_RELEASE_RELAY_URL` in release build configuration).
   The first-party native release workflow reads the public GitHub repository variable
   `PLUMA_RELEASE_RELAY_URL` for release tags and same-repository release branches.
   Its compiled-artifact test requires a configured destination and disabled default
   sharing, without sending events to production. Ordinary CI and forks do not
   automatically embed the central endpoint.
   Only that public origin is embedded; no key. Consent remains off by default.
   Self-hosted deployments can override the destination with environment variables;
   an explicit empty `PLUMA_TELEMETRY_RELAY_URL` disables the compiled relay default.

Local development: use `bun run telemetry:relay` with a private `.env.relay.local`
file. It is intentionally not loaded by ordinary client builds. The relay's probe
event `telemetry_probe` and synthetic version `0.0.0-alpha.0` should be excluded
from real product metrics.

The project's PostHog settings should disable automatic capture, session replay,
heatmaps and console capture, and enable IP anonymization. The explicit event
allowlist prevents these categories from being sent by the relay regardless of
the project defaults. Do not enable public dashboard sharing.

### Cloudflare Workers deployment (first-party managed relay)

The production telemetry origin can also be served without a Linux server using
the independent project in `packaging/telemetry/cloudflare`. Both runtimes share
the exact strict schemas, upstream request logic and quota-reservation builder.
The Cloudflare deployment uses a single named SQLite-backed Durable Object;
request and event reservations are transactional across isolates and survive
deployments. The Worker reads Cloudflare's connecting IP header, hashes addresses
and installation identifiers before persistence, and does not forward them as
transport headers. Upstream errors are recorded only as bounded categorical
diagnostics. Do not enable invocation logs or payload capture.

Install the root workspace dependencies, then in the Cloudflare package run
`bun install --frozen-lockfile`, `cf auth login`, and `cf deploy --dry-run`.
The production custom hostname is `telemetry.plumahealth.com.br`. A first deploy
requires the private PostHog ingestion token in the `UPSTREAM_TOKEN` secret binding,
passed through the documented Cloudflare secrets workflow, never as a plaintext
variable or a repository file. `cf deploy` preserves the existing secret when it
is not supplied. Use a separate staging Worker and test PostHog project when
validating changes; do not point staging at the production project.

The current request and event caps are the original default limits; the free
Durable Object and Worker quotas still apply. The cap is counted globally before
forwarding; public requests rejected after reaching the Worker also consume the
account-level Worker request allowance. Each Worker isolate admits at most 16 concurrent ingestion requests, including quota waits. This is not a distributed concurrency cap; the Durable Object enforces global quotas. PostHog's own billing controls are
independent protection. Monitor CPU, storage reads/writes and quota exhaustion.
The local SQLite relay remains a supported fallback for self-hosting.

No clinical data belongs in this service. Validate both capture paths with
synthetic `0.0.0-alpha.0` events, reject unknown properties, and check `/healthz`
before releasing or switching DNS. Synthetic telemetry probes should be excluded
from production metrics.

#### December 2026 cutover and recovery

The production DNS cutover was completed on December 8, 2026. The legacy
SQLite counters were retained locally but were not imported; the new Durable
Object started with fresh counters. The transition month therefore has a
one-time additional allowance up to the old relay's usage; the old service
is disabled and must not run alongside the Worker. All subsequent reservations
survive deployments. For rollback, freeze ingestion first, confirm the
remaining daily/monthly allowance against both stores and apply conservative
caps before starting the legacy relay. Restore only the original telemetry
CNAME, verify ingestion and ensure the Worker no longer serves public traffic;
never operate both with independent quotas.

Set PLUMA_POSTHOG_ORIGIN to the exact approved US or EU ingestion origin
(default US); it is validated at build and runtime. A 3xx from upstream is
mapped to 502 without following the redirect. Synthetic probes are deliberately
limited to the strict schema; exclude telemetry_probe and the synthetic
0.0.0-alpha.0 version from analytics dashboards. The request quota is reserved
before reading/validating the body so malformed traffic cannot bypass it.
The CF CLI and compatible Vite plugin 2 are pinned release candidates; the
stable 1.x plugin does not understand the new config format. Upgrade together
after stable releases, with the local runtime tests as the deployment gate.
