---
name: verify-ai-e2e
description: Run the full-stack AI E2E DX suite across all 14 FIAP consultation audios (OAW01..OAW14), Nemotron ASR/diarization, Scribe, MedCalc score extraction/Lean/MCP, deterministic Rx safety gates, local de-identification/ZDR, and real-browser Playwright UI.
---

# Verify AI and encounter E2E flows

Run `bun run verify:ai-e2e` from the repository root with the pinned Bun runtime (`.bun-version`). The tool enforces loopback origins and synthetic `.invalid` credentials so it never touches a live clinic vault.

## Inspect scenarios and preflight

```sh
bun run verify:ai-e2e --list
bun run verify:ai-e2e --origin http://127.0.0.1:18878 --credentials /path/to/synthetic.json --preflight-only --json
```

Dataset fixtures (`ana-barbosa/fiap-module-04-fake-consultation`, `OAW01`–`OAW14`) are cached outside the repository under `${XDG_CACHE_HOME:-~/.cache}/pluma-health/datasets/fiap-module-04-fake-consultation` (override with `--dataset-dir` or `PEP_LOCAL_DATASET_DIR`) and automatically downloaded and resampled to 16 kHz mono PCM + WAV when missing.

## Common agent workflows

- **Fast smoke (3 representative audios + MedCalc + ZDR/Deidentifier):**
  `bun run verify:ai-e2e --origin http://127.0.0.1:18878 --credentials /path/to/synthetic.json --profile smoke --report /tmp/ai-e2e-smoke.json`
- **Full 14-audio AI & clinical matrix (`OAW01`–`OAW14`):**
  `bun run verify:ai-e2e --origin http://127.0.0.1:18878 --credentials /path/to/synthetic.json --profile full --report /tmp/ai-e2e-full.json`
- **Include real-browser Playwright UI pass (desktop + mobile 390px + dark mode + keyboard focus + real WAV capture):**
  Add `--browser` (or `--suites preflight,browser` for browser-only verification).
- **Self-contained disposable vault (when no test server is running):**
  `bun run verify:ai-e2e --spawn --ai-url http://127.0.0.1:11234/v1 --ai-model inkling-2-mini-sq-10 --profile smoke`
  If an idle local test service holds VRAM needed by `--spawn`, stop its parent service as described
  in [AGENTS.md](../../../AGENTS.md) and restore it after the run. Check GPU usage with `nvidia-smi`.

## Interpreting results and exit codes

- Exit `0`: all preflight checks, MedCalc REST/MCP checks, ZDR fail-closed and live local de-identification checks, STT/diarization invariants (WER, cpWER, speaker separation, WS/REST parity), clinical safety gates (partial score HTTP 409, blocked Rx HTTP 409 `PrescriptionSafetyBlockedError`), and coverage gates passed.
- Exit `1`: one or more E2E assertions failed. Inspect `failures[]` and per-case `routingNotes[]` in `--report` or `--json`.
- Exit `2`: invalid CLI flags, non-loopback origin, non-`.invalid` credentials, unreachable LLM/server, or missing Nemotron/dataset prerequisites.
