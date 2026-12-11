# Pluma Health

Pluma Health is a Brazilian Portuguese clinical workspace with MedCalc evaluation and scores
embedded in encounters. The primary host is the **Pluma Health Desktop**
Electron application (`apps/desktop`) for Windows, supporting up to five
concurrent clinicians over localhost, clinic LAN, or Tailscale. Linux and macOS desktop support is paused pending certificate-signing interoperability.

Pluma Health Desktop embeds `apps/server`, the native Lean clinical engine (`medcalc_native`),
the encrypted SQLite vault, and local AI sidecars, and renders `apps/web` inside its window.
Closing the Electron app gracefully shuts down the embedded server (including on macOS) and
disconnects all connected Web and Android clients.

`apps/web` (served same-origin by the Electron host) and `apps/android` (connecting over HTTPS,
such as Tailscale) are full-featured thin remote clients with no local database, local processing,
or client-side Wasm engine. All MedCalc evaluations run on the server's native Lean engine
(`/api/medcalc/*`). Clinicians can also pair a phone for encounter capture. Cloud ZDR uses reversible local pseudonymization by default; direct text requires an explicitly
authorized route and credential. Local inference does not require a PII model.
[Monorepo blueprint](docs/architecture/monorepo-blueprint.md)

## Run the application

Launch the packaged **Pluma Health Desktop** application (Windows NSIS `.exe`), which bundles `pluma-health(.exe)` and `medcalc_native(.exe)` with embedded web assets
and requires no Node or Bun installation on the operator's computer.

By default, the embedded server listens on `127.0.0.1:8787` and stores its vault in the operating
system's application-data directory. Pass `--vault`, `--host`, `--port`, or `--public-url` on the
command line (or persist non-secret server options in `desktop-config.json`). On first use, create
the vault with a master password and recovery key, then create the administrator. Closing the
desktop window stops the embedded server and closes active WebSocket sessions cleanly.
[Local access and recovery](docs/access-local.md)

Keep the active vault, WAL and attachments on the desktop host. Use verified encrypted snapshots
for external copies. Settings handles backup, restore preflight and recovery-passphrase
changes. Restore requires explicit confirmation and revokes existing sessions.
[Vault and recovery](docs/architecture/vault-and-recovery.md)

## Develop and verify

Install the Bun version declared in `.bun-version`, Node LTS for development tooling/Electron, and
elan for the Lean toolchain pinned in `formal/medcalc-lean/lean-toolchain`.

```sh
bun install --frozen-lockfile
bun run lean:verify
bun run dev:desktop
```

You can also run the server and Vite dev server separately with `bun run dev` (API port 8787 and
Vite port 5173, e.g. `http://127.0.0.1:5173`). `bun run lean:verify` rebuilds `medcalc_native`,
runs `medcalc_check_axioms`, and regenerates the published evidence HTML and category documentation
JSON. `bun run lean:verify -- --check-only` verifies proofs and compares freshly generated
documentation and evidence with the checked-in files.

Before release, install Chromium with `bun x playwright install chromium`, run `bun run verify`
and `bun run test:e2e`, then run `bun run security:audit` and `bun run verify:os-smoke` against
the expected local environment. Tests use synthetic records and temporary vaults. Use the actual
platform runner to verify platform behavior. [Formal verification policy](docs/architecture/formal-verification-policy.md)

## Build the desktop and server distribution

Run `bun run build` to build the Vite web bundle, compile the standalone server executable
(`output/release/pluma-health(.exe)` + `medcalc_native(.exe)`), and bundle the Electron main/preload
scripts (`apps/desktop/dist/`). Desktop installers use [electron-builder.yml](packaging/electron-builder.yml)
for Windows (NSIS), Linux (`AppImage`), and macOS (`.dmg`). Run `bun run package:desktop`
from the repository root to build the host platform's installer. Build each macOS DMG on its target architecture.
Packaging checks that both embedded executables support the architecture of the Electron app.

For alpha releases, the native smoke workflow packages and uploads only the Windows x64 installer
from a version-matched `v*-alpha*` tag. Linux and macOS desktop distribution and automatic native
smoke checks are paused; their code and explicit manual diagnostic targets remain available.
Shared Linux CI runners still validate common code and build Android. Workflow tokens remain read-only.
After the required release gates pass, download the Windows and signed Android artifacts from the
same tag, generate `SHA256SUMS.txt`, and publish the GitHub prerelease as an authenticated maintainer.

Android distribution uses `.github/workflows/android-release.yml`. Protect the `android-release`
GitHub Environment with required approval and allow alpha tags. Allow the `main` branch for
manual signed rebuilds. On `main`, dispatch **Android release** with the existing `v*-alpha*` tag
as `release_tag`. Both paths build the selected tag and sign under the same approval. Configure
`PLUMA_ANDROID_KEYSTORE_B64`, `PLUMA_ANDROID_STORE_PASSWORD`, and the environment variable
`PLUMA_ANDROID_CERT_SHA256` (lowercase SHA-256 of the DER certificate). Use the alias
`pluma-health-release`. Publish the APK and checksum from `android-signed-<tag>` after the workflow
verifies alignment and the pinned certificate. `android-signing-input` is the unsigned handoff
between jobs. Local signing uses `PLUMA_ANDROID_KEYSTORE` and `PLUMA_ANDROID_STORE_PASSWORD`.
The 0.0.2-alpha release starts a new Android signing identity: uninstall 0.0.1-alpha before installing
it. Keep the new key backed up offline and reuse it in subsequent releases.

For cross-platform standalone server builds, compile `medcalc_native` on the target platform from
the same revision and pass it with `--lean-bin`:
`bun run build:standalone --target=bun-windows-x64 --lean-bin=/path/to/medcalc_native.exe`.
The compiled server disables dotenv, bunfig, tsconfig and package.json autoload.

The unlocked desktop host processes plaintext in memory. AI proposals require explicit clinical
approval, and deterministic Rx checks prevent issuance when an alert is blocking.
[Security and deployment scope](docs/security-compliance.md)

## License and security reports

Pluma Health's code is available under the [Sustainable Use License v1.0](LICENSE).
You may use and modify it for your own internal business purposes or for personal or
non-commercial use. Redistribution is permitted free of charge for non-commercial purposes.
[Third-party notices](THIRD_PARTY_NOTICES.md) cover materials with separate terms.

[Report vulnerabilities privately](SECURITY.md).
