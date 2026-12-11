# Pluma Health

Pluma Health is a Brazilian Portuguese clinical workspace with MedCalc evaluation and scores
embedded in encounters. The primary host is the **Pluma Health Desktop**
Electron application (`apps/desktop`) for Windows, Linux, and macOS, supporting up to five
concurrent clinicians over localhost, clinic LAN, or Tailscale.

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

Launch the packaged **Pluma Health Desktop** application (Windows NSIS `.exe`, Linux `AppImage`, or
macOS `.dmg`), which bundles `pluma-health(.exe)` and `medcalc_native(.exe)` with embedded web assets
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

For alpha releases, the native smoke workflow packages and uploads the three validated desktop installers (Windows x64, Linux x64, and macOS arm64)
from a version-matched `v*-alpha*` tag. Intel macOS is currently a separate manual verification target due to a repeated Keychain auto-unlock failure; no Intel DMG is distributed in this alpha. Workflow tokens remain read-only. After every release target passes,
download the tag run’s `desktop-*` artifacts, verify the complete asset set, generate `SHA256SUMS.txt`,
and publish the GitHub prerelease using an authenticated release maintainer.

Include the Android release APK built from the same tagged source. With the Android SDK and JDK
installed, set `PLUMA_ANDROID_KEYSTORE` to the protected distribution keystore and
`PLUMA_ANDROID_STORE_PASSWORD` via a secure environment, then run `bun run --filter @pluma/android build:apk`.
Verify the APK using Android SDK `apksigner verify --print-certs` and `aapt dump badging`.
Keep the signing key backed up outside the repository and reuse it for all subsequent updates.
Never distribute a debug-signed or unsigned APK.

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
