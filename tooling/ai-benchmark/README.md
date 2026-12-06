# Pluma AI capabilities benchmark

This synthetic-only benchmark calls the application's real AI services through a
provider-compatible endpoint. It never opens a patient vault or applies clinical
proposals. The corpus contains 62 authored clinical vignettes plus specialized
routing, extraction, prescription, laboratory and privacy fixtures. Its 736
environments include task and evidence variants of the same underlying vignette;
they are not 736 statistically independent patients.

```sh
bun run benchmark:ai --list
bun run benchmark:ai --model MODEL --profile smoke
bun run benchmark:ai --model MODEL --profile balanced --report output/ai-benchmark/a.json
bun run benchmark:ai --model MODEL --profile full --repeat 2 --report output/ai-benchmark/full.json
bun run benchmark:ai --model MODEL --profile full --repeat 2 --report output/ai-benchmark/full.json --resume
bun run benchmark:ai --compare output/ai-benchmark/a.json --compare output/ai-benchmark/b.json
```

Use `--base-url`, `--format json` (for endpoints without native schema support),
`--groups`, `--cases` and `--label` to select or describe runs. Smoke covers
up to 10 environments, balanced up to 35, and full covers the selected corpus.
PII and score-routing environments are excluded unless their dedicated backends are supplied. Use `--decision-url http://127.0.0.1:PORT` for the local SystemOne decision endpoint. Score extraction uses native tool calls by default; `--calculator-tools structured` explicitly tests compatibility mode. The
score/Rx environments require the native MedCalc engine. See `--help`.

Reports checkpoint after every attempt and retain outputs, assertions, final
model answers, request fingerprints, reported token counts, timing and execution
errors. Resume requires identical fixture/harness fingerprints and run settings.
Compare uses matched case/repetition pairs with identical fingerprints and format.

Interpret contract and safety assertions separately from heuristic content
proxies. Heuristics cannot establish factual accuracy or clinical suitability;
review the actual output with the supplied clinician-review questions.
An empty or partial proposal can be correct when evidence is insufficient.
Noise is reproducibly synthesized; this is not an audio transcription benchmark.
Use the dedicated audio and ASR verification commands for that purpose.

Add real failure modes as synthetic regressions with explicit evidence and expected
behavior. Keep model inputs free of answer keys. Prefer evidence-grounded
general fixes over model-specific prompts, and retain unresolved cases rather
than lowering the bar. The public development corpus is not a held-out clinical
validation set. Do not put real patient data, credentials or private transcripts
in benchmark fixtures or reports.

## Held-out evaluation v1

The development corpus contains 736 environments and 62 vignettes.
The held-out corpus adds 148 environments from 16 new independently written
synthetic vignettes and separate fixtures in all ten capability groups.
The combined suite has 884 environments.

```sh
bun run benchmark:ai --corpus heldout --list
bun run benchmark:ai --model MODEL --corpus heldout --profile full
bun run benchmark:ai --model MODEL --corpus all --profile full --report output/ai-benchmark/combined.json
```

The default corpus is development. The held-out corpus is not part of the
smoke/balanced profiles; the combined report groups results by corpus and
capability, with held-out cases executed first. The versioned fingerprints
cover both corpora and the runner. Freeze the harness and grading criteria
before evaluating any candidate. Do not use held-out outcomes to change
prompts, clinical rules, thresholds, or the v1 reference answers. If an outcome
is used to tune the harness, disclose that contamination, move the affected
case family to development, and evaluate a newly authored held-out version.
Keep any clinician adjudication separate from the original automated results.

This is a public, prospective development holdout, not a blinded or secret
clinical validation dataset. It is synthetic and authored by the same
development team, uses shared task machinery, and includes correlated variants.
For a genuinely independent clinical validation, reserve a separately curated,
access-controlled cohort and blinded clinician grading.

## Dedicated OpenMed PII backend

PII environments are never routed to the generative candidate. Supply the
installed OpenMed CPU environment and weights to run them (paths below are
examples):

```sh
bun run benchmark:ai --corpus all --groups deidentification \
  --pii-python /path/to/pii/venv/bin/python \
  --pii-model /path/to/openmed-pii-pt
```

With both options, a combined full run includes 30 dedicated PII environments once per repetition rather than once per generative candidate. Score routing likewise runs once per repetition against its own dedicated endpoint. Reports attribute PII rows to
`openmed-pii-cpu`. Actual redaction coverage must include every expected
identifier span, not merely remove the original full string.

## Post-v1 regression status

The original v1 report and its frozen inputs are historical artifacts.
Observed v1 failures informed subsequent harness and grading changes;
therefore v1 is no longer an independent holdout for the revised harness.
The `heldout` selection retains original case provenance for regression
tracking, not an independent generalization claim. A new unseen cohort is
required for that claim. The new grader distinguishes empty-field contract
violations from clinical safety failures, corrects negated chart-write
claims, and checks full PII span coverage. Do not compare aggregate scores
across changed fingerprints as if they measured the same endpoint.

## Dedicated routing comparison

Run the same routing-only cases with the same decision endpoint and corpus,
first with `--routing-strategy hierarchical --routing-limit 0`, then with
`--routing-strategy direct --routing-limit 0`. A limit of zero is an
evaluation setting, not the production suggestion cap. The direct strategy
tests every canonical calculator without a category gate. Retain ordered
selections to compare capped top-k results without rerunning inference.
Report target recall, irrelevant suggestions, abstention, errors and
wall-clock latency separately. Changing descriptions, thresholds or strategy
based on these observed cases requires a new independent evaluation cohort.

The `score-extract-multi-sequential` environment exercises sequential multi-calculator
extraction over shared pneumonia encounter sources for CURB-65 and NEWS2.

## Experimental inference profiles

`--calculator-tools native-batch` sends a single extraction tool for multiple selected calculators when no open acoustic ambiguity is present. It preserves the instrument-specific deterministic evidence validator and falls back to individual calls on a malformed or incomplete batch. `--semantic-mode single-pass` tests direct semantic generation with the same final output schema, reference checks and documentary recheck, but without the independent initial draft. These profiles are benchmark-only until comparative clinical evaluation demonstrates non-inferiority. Use identical models, cases and repetition counts for the two profiles, and compare paired individual assertions, token counts, request counts and latency rather than pooled aggregate scores.
