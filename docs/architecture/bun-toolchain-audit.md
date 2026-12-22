# Bun 1.5 toolchain audit

Base: `c7acf4b` on `dev`. Source: [Bun 1.5 release notes](https://bun.com/blog/bun-v1.5).
These are development/CI measurements, not client, server or patient-workload benchmarks.

## Decisions

- Keep the existing exact `.bun-version`, `packageManager`, Bun engine and SHA-pinned
  setup-bun actions. There is no Bun container image to upgrade: the Debian runtime
  image executes the existing compiled standalone binary. Do not switch the server,
  Electron or the project-reference typechecker.
- Format CI directly with `bun fmt --no-script --check`; keep package-script aliases
  for developers. The former check went through two extra package-script dispatches before reaching the same
  native formatter. The file-list diff is **0**; all 2,472 baseline files passed both checks.
  A deliberately misformatted CSS/Tailwind + TSX sample failed both checks and both writers
  produced identical bytes, preserving class order.
- Retain native lint and its zero-warning gate. Cap full-repository lint at four
  threads for CI memory, **not** as a speedup. The file-mode, Oxc suppression and Babel
  React Compiler checks are not redundant lint rules. Preserve all four scope overrides,
  three enabled categories and eleven explicitly configured rules. Native lint already
  rejects stale directives; do not remove active, justified suppressions.
- No direct external formatter or overlapping linter package, rule file, hook, ignore list
  or programmatic formatter caller existed to retire. Removed: zero packages and zero active
  rules. No framework or production code changed as a side effect of formatting.
- `bun lint --doctor` finds 2,336 baseline files and 291 active rules: eslint 86,
  typescript-eslint 53, jsx-a11y 35, react 28, unicorn 26, oxc 19, react-hooks 19,
  import 8, bun:test 6, promise 6, react-perf 4 and n 1. No external JS lint plugin was
  reported. The custom/Oxc/Babel checks run separately. A typed object→String negative
  fixture proves the ordinary **capped** run still enforces the configured
  `@typescript-eslint/no-base-to-string`. Passing `--type-aware` additionally enables
  a wider set of checks and finds 27 errors and 1,795 warnings on the *unchanged* baseline;
  it is not a parity-preserving tool swap. These diagnostics need separate rule-by-rule
  triage and are not 1,822 confirmed application bugs.
- `bun fmt --doctor` reports native formatting for all 2,472 paths selected by both
  old/new commands: 1,846 TS, 474 TSX, 88 JSON, 25 Markdown, 12 YAML, 9 MJS,
  6 JS, 4 CSS, 4 HTML, 3 TOML, 1 CJS. Four stylesheets include Tailwind and
  generated Uniwind/web CSS; the project has no formatter class-sorting plugin to replace.
  Lean/Kotlin/Python/bin/fonts and excluded generated/evidence files remain out of
  formatter scope. No `.prettierrc`, `.prettierignore` or tracked pre-commit hook was present.
- Keep built-in Bun test (including `bun:test` and `bun:sqlite`), Bun design-token codegen,
  compile/AOT and standalone scripts, `bun check` and its existing incremental/project
  reference settings. Keep Electron/Windows native packaging, Gradle/Metro/Hermes, Lean
  and Python tooling on their native runtimes; a faster CLI is not a replacement for
  an ABI, a proof compiler or a platform toolchain.

## Local measurements

Linux x86-64 cloud, 9 CPUs available, Bun 1.5.0 (9749a871a), Node 22.23.3 as pinned in CI,
frozen install. Per row: first run (cold process) then two new-process warm repeats;
baseline/candidate order reversed in repeat 1. Filesystem page cache was not dropped, so
do not interpret “first” as cold machine/disk. Each matched family ran under the same
exclusive benchmark lock; no unrelated suite was intentionally run under that lock.
RSS is MiB, max of the aggregate process-tree sample at ~10 ms and OS child max RSS;
shared memory may be counted more than once across processes. Values include the launcher
and sampling overhead. Rows show **wall seconds / peak MiB** (not a retained-heap reading).

| Exact workload | First | Warm 1 | Warm 2 |
| --- | ---: | ---: | ---: |
| CI: `bun run fmt:check` | 0.2038 / 46.246 | 0.1469 / 47.176 | 0.1886 / 46.910 |
| CI: `bun fmt --no-script --check` | 0.1234 / 35.289 | 0.1203 / 33.734 | 0.1154 / 34.527 |
| Native lint, uncapped, zero warnings | 12.2659 / 974.074 | 14.0153 / 938.305 | 12.8157 / 947.809 |
| Same rules, `--threads=4` | 15.5914 / 723.566 | 19.6969 / 701.051 | 11.9593 / 688.152 |
| Four threads plus broader `--type-aware` (exit 1) | 14.8664 / 767.531 | 14.1664 / 694.539 | 15.4367 / 735.160 |
| Knip on Node (`bunx knip`) | 19.3339 / 540.895 | 12.1467 / 509.367 | 8.4038 / 511.301 |
| Knip forced to Bun (`bunx --bun knip`) | 19.4671 / 333.117 | 24.1923 / 350.262 | 9.0194 / 382.402 |
| Web Vite build (Node) | 83.8215 / 1140.223 | 90.3026 / 1212.375 | not repeated |
| Web Vite build (Bun forced) | 110.3606 / 1038.742 | 90.4385 / 1055.535 | not repeated |
| Design token generator, check mode (already Bun) | 0.0343 / 20.535 | 0.0478 / 23.590 | 0.1014 / 21.777 |
| Shared unit tests (already Bun) | 0.0541 / 27.754 | 0.1081 / 28.727 | 0.0542 / 28.254 |

“Web Vite build” runs `bun run build` versus `bun run --bun build` inside `apps/web`,
using the same Vite configuration, React Compiler, Tailwind plugin and assets. A second
warm pair was not needed once the candidate failed both time and artifact parity.
“Native lint” compares `bun lint --no-script --max-warnings=0` with the indicated
flags; these rows time the native linter and exclude the three unchanged supplemental checks.
The tests use `bun test packages/shared/test packages/design-tokens/test` and tokens use
`bun run tokens:check`. They were already Bun scripts; there is no Bun migration gain
to claim. Spot controls on Node 22.23.3 cannot run those commands unchanged: the token
generator raises `ERR_UNSUPPORTED_DIR_IMPORT`, a shared unit raises `ERR_MODULE_NOT_FOUND`
under Node's ESM resolution. Do not rewrite imports to manufacture a comparison.

**Result.** Native format dispatch crosses the 1.2× bar on both the first run (1.65×)
and the warm median (1.42×), on identical inputs. The lint thread cap reduces first-run
peak RSS by 250.508 MiB, but is slower; it is a CI memory bound, not a speed win.
Forcing Knip onto Bun lowers RSS but fails the speed threshold; keep its Node shebang.

Vite on Node took 83.8215 s first and 90.3026 s warm versus 110.3606 s and 90.4385 s on Bun.
Across repeats each runtime reproduced its own 484-file SHA-256 manifest. Across runtimes,
146 file names differed in each direction; the common `index.html` also changed.
Keep the original Node Vite build and development server. This comparison does not imply
a patient-facing bug, but it does not satisfy byte parity or the speed threshold.


## Isolated Cloudflare Worker: retain Node

The telemetry worker has its own lockfile, independent of the root workspace. Build
and test are different steps: keep the existing `cf deploy --dry-run` and
`node runtime-test.mjs`; nothing was deployed. One matched warm dry-run pair using the
existing CLI (whose Vite child stayed on Node) was 3.9125 s / 360.559 MiB vs 3.5509 s /
329.402 MiB with the CLI launched by Bun (1.10×; four generated files hash-identical).
Further local CLI dry-run benchmarking was restricted by the environment, so no validated
cold CLI speedup or production-comparison claim is made.

Against the **same previously generated local bundle**, with local synthetic upstreams
and isolated writable HOME/XDG directories, Node 22.23.3 passed the Miniflare/workerd
runtime checks in 5.9321 s / 316.223 MiB (first) and 5.0091 s / 313.191 MiB (first warm).
Bun 1.5.0 failed before the first health check could complete: 1.3076 s / 169.055 MiB
and 0.7454 s / 169.461 MiB. Those are **failure times, not speedups**. A separate
two-endpoint, loopback-only control reproduced the cause: Node's `undici.fetch` honored
the supplied custom Agent dispatcher and reached the intended backend; Bun reached the
original endpoint instead. Do not rewrite this test to hide the runtime difference.

## Verification checkpoint

On the candidate, frozen install, all 2,474 formatter inputs, the toolchain/workflow
contracts, CI planner, package boundaries, platform parity, generated tokens, root
project-reference and tooling typechecks passed. Native lint checked 2,338 files without
warnings or errors; React Compiler verified 714 files and compiled 835 functions with
no skipped functions. A checksum-verified Linux Lean binary, the pinned Chromium 159
headless shell and the pinned OCR runtime are available for functional verification.
Full build/test/browser and host-native outcomes are reported separately by the verification
run; these static checks alone do not establish that all clinical or platform tests passed.
