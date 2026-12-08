# Pluma AI capabilities benchmark

This synthetic-only benchmark calls the application's real AI services through a
provider-compatible endpoint. It never opens a patient vault or applies clinical
proposals. The corpus contains 62 authored clinical vignettes plus specialized
routing, extraction, prescription, laboratory and privacy fixtures. Its 737
environments include task and evidence variants of the same underlying vignette;
they are not 737 statistically independent patients.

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

The development corpus contains 737 environments and 62 vignettes.
The held-out corpus adds 148 environments from 16 new independently written
synthetic vignettes and separate fixtures in all ten capability groups.
The combined suite has 885 environments.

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

`--calculator-tools native-batch` and `--calculator-tools structured-batch` send one extraction request for multiple selected calculators when no open acoustic ambiguity is present, using native tools or structured output respectively. Both preserve the instrument-specific deterministic evidence validator and fall back to individual calls on a malformed or incomplete batch. `--semantic-mode single-pass` tests direct semantic generation with the same final output schema, reference checks and documentary recheck, but without the independent initial draft. These profiles are benchmark-only until comparative clinical evaluation demonstrates non-inferiority. Use identical models, cases and repetition counts for the two profiles, and compare paired individual assertions, token counts, request counts and latency rather than pooled aggregate scores.

`--semantic-mode retrieved-draft` restricts the initial draft to lexically relevant whole sources (including mandatory notes and unresolved acoustic evidence). The independent verifier still receives every original source. Compare with `verified-draft` on `document-field-long-lab-retrieval`; this mode does not reduce the verifier context requirement.

`--score-reasoning adaptive` is an injected-model experiment for structured extraction: only short, single manual-note inputs with at most eight fields and no open acoustic ambiguity request no reasoning on the first call. Any schema repair returns to provider-default reasoning. Compare with `--score-reasoning default` on `score-extract-complete,score-extract-missing,score-extract-conflict`. This is not a production default or clinical validation.

## Cache-aware harness evaluation

Prioritize unchanged physician instructions and evidence, stable exact-token prefixes,
and provider/model affinity over semantic compression. Reports now record
OpenAI-compatible cache-read and cache-write token counts when supplied by the endpoint.
Missing counters remain unknown; the cached-input fraction includes only requests with
reported comparable input/read counts. Cache-write counts are reported separately.
Raw HTTP cache measurements cover JSON and SSE responses; streaming requests ask for usage and observe the terminal usage event without changing the response body.

For a controlled warm-cache trial, repeat a single synthetic case against the same
endpoint and model; compare per-request counts and latency across repetitions.
A repeated request is not proof of cache reuse, and a first request is not necessarily
cold. Use an explicitly isolated/cleared test cache for a cold baseline. Also test
realistic append-only follow-up requests and record provider routing before attributing
savings. Do not use real patient data or weaken the ZDR route to increase cache hits.

## Prefix-cache stress measurements

Measure cache hits from provider-reported `prompt_tokens_details.cached_tokens`,
not repeated characters or inferred token savings. Aggregate cached input tokens
weighted by all prompt tokens; report cold-inclusive and warm rates separately,
retain failed attempts and retries, and do not count deliberate duplicate probes
as unique workload operations. A replay with shortened output or disabled
reasoning is a prefill experiment, not a clinical-quality comparison.

The local transport recognizes the existing document evidence dictionary and
requests an in-memory Strata prefix checkpoint only on a matching, verified
loopback Inkling endpoint. It does not modify the messages, schema, output limit
or reasoning settings. Full consultation measurements must also include the
non-document roles, interleaved sessions and eviction behavior. Cloud affinity
requires an explicitly approved strict-ZDR route; local hits do not predict
cloud billing or prove a particular cloud cache hit rate.

### Draft-to-review continuation and calculator prefix experiments

`--document-mode continuation` keeps the original document envelope, all sources,
the original physician request, and the validated draft in the conversation. The
review is a second request, not an answer-cache hit or a bypass of review. The
shared attachment checkpoint remains stable across document actions, while the
prompt-end checkpoint can serve a review. This is an injected-model/local-only
experiment; the default remains independent review, including on Cloud ZDR.

`--shared-score-schema --calculator-tools structured --local-prefix-cache`
uses the union of selected instruments' field identifiers in the wire schema.
The complete instrument-specific descriptor remains in each prompt and the
deterministic validator rejects fields outside the actual instrument. This
experiment does not widen the accepted clinical inputs. Native tool invocation,
open acoustic ambiguities, and Cloud ZDR do not use the experimental shared
schema. Test on `score-extract-multi-sequential` and long synthetic transcripts.

For the two review layouts, use the six `ho-assistant-*` environments
(102, 103, 106, 110, 115, 116) with the same model and normal reasoning settings.
These cases are regression fixtures, not independent evidence of clinical
non-inferiority. Review all generated documents manually, including disclosure,
negation, temporal uncertainty and unnecessary internal review labels.

Research references (accessed 2026-12-07):
- Strata shared-prefix checkpoint: https://github.com/Niko1221/Strata/issues/6764
- Strata prompt-end checkpoint: https://github.com/Niko1221/Strata/issues/6627
- vLLM block-based prefix caching: https://docs.vllm.ai/en/stable/design/prefix_caching/
- SGLang cache-aware routing: https://github.com/sgl-project/sglang/blob/main/sgl-router/README.md
- OpenRouter sticky routing and cache costs: https://openrouter.ai/blog/tutorials/prompt-caching-sticky-routing/

Measure the mixed consultation, not only an uninterrupted role-specific segment.
A cold miss on each distinct prefix is unavoidable, and adding redundant requests
or tokens to raise the cache percentage is not an optimization. Prefer lower
absolute uncached tokens and lower total cost. Full response/semantic caching is
not KV-cache reuse and is not a substitute for the ZDR or clinical review policy.

### Concurrent and long-dialogue stress tests

Run `bun tooling/ai-benchmark/cache-burst.ts --base-url http://127.0.0.1:11234/v1 --report output/cache-burst.json` against an isolated local Inkling server. Restart between slot configurations. The 26-operation diagnostic alternates two conversations, requests unrelated short work, generates independent documents (including a corrected attachment), and issues concurrent requests. Short diagnostic answers are not clinical validation.

The managed runtime accepts opt-in `PEP_LOCAL_INKLING_PARALLEL` (1–4, default 1) and `PEP_LOCAL_INKLING_CONTEXT` (4096–73728, default 4096) with a combined context budget of 73728 tokens. The queue is bounded at 16 waiting requests and a 90-second timeout. The context budget is a guard, not a VRAM guarantee; validate on the target hardware.

Use `--cases assistant-cache-dialogue,assistant-cache-dialogue-heavy --local-prefix-cache --stable-assistant-context` to measure the experimental stable-evidence layout. The heavy case crosses the rolling 12-message history boundary, corrects an attachment, and changes action. The physician prompt and existing evidence are preserved; default layout and Cloud ZDR remain unchanged.

December 7 local Linux Inkling SQ-10 diagnostics (16384-token context): 1/2/3 slots gave 25.04%/42.59%/56.08% cold-inclusive cache reuse across the 26-operation mixed workload. Three slots gave 99.81% warm alternating-chat and 99.83% warm concurrent long-followup reuse, but worsened independent document routing. The six-turn streamed assistant comparison improved from 0% to 83.11% overall (99.46% warm), 72.773s to 31.046s, with 12/12 automated checks in both layouts. The 12-turn heavy case achieved 49.51% overall and 20/20 automated checks; history rollover, evidence edits, and action changes still cause misses. Reports are under `output/ai-context-efficiency/cache-burst/`. These are synthetic single-run measurements, not clinical non-inferiority or cloud billing evidence. Do not enable the experimental layout by default without broader review.

### Prefix-affinity admission experiment

Enable the managed local Inkling queue with `PEP_LOCAL_INKLING_AFFINITY_QUEUE=1`
(default disabled). It runs only for scoped, verified managed loopback Inkling
requests. It uses the configured inference slot count, a 16-request waiting
limit, a 90-second queue wait limit, and at most two overtakes per waiting
request. Prefix grouping uses an ephemeral keyed digest of the authorized
scope and render-relevant request prefix; no generated response is cached.
The request is forwarded unchanged except for the existing Strata prefix
metadata. A streaming permit lasts until EOF, error or cancellation; unrelated
work remains independent. Capability probes within a transport are shared
without sharing a caller's cancellation.

Reproduce the 12-job interleaved, three-scope synthetic document burst with
`bun tooling/ai-benchmark/cache-queue.ts --mode fifo --concurrency 1 --report output/fifo.json`
and `--mode affinity --report output/affinity.json`. This uses actual
provider-reported cached tokens and does not claim clinical non-inferiority.
The December 7 run used a 3-slot, 16,384-context Linux Inkling SQ-10 backend
with `STRATA_INKLING_KEEP_CHATS=0` and one admission slot. FIFO:
35,808 input tokens, 0 cached, 29.763s; affinity: 35,808 input tokens,
17,334 cached (48.41%), 19.063s. All 12 diagnostic responses per run were valid.
Both runs used the same endpoint and prompts; the FIFO run ended on a
different prefix from the start of the affinity run. This is a single paired
diagnostic, not a guarantee across backend configurations.

A separate native routing comparison with three slots found that
`STRATA_INKLING_KEEP_CHATS=0` increased long-dialogue cache reuse from
49.51% to 73.9% (20/20 automated checks), but dropped the mixed workload
from 56.08% to 43.30%, almost eliminating alternating-chat reuse.
Do not enable this global routing setting in production. A record-envelope
experiment that moved the action and rolling history into a single JSON
message achieved 41.88%, 19/20 checks and worse latency; that experiment
was removed from the code. Reports are retained in
`output/ai-context-efficiency/cache-rollover/`.

The backend's native slot router recognizes prompt-end continuations, but
does not account for shared-prefix checkpoints in its slot-affinity score.
Application-level admission helps queued workloads but cannot select a
backend's internal KV slot. A backend-supported prefix-aware routing
mechanism and a larger mixed workload are required before promoting
these experiments.

### Shared-prefix-aware backend routing and evolving evidence

`strata-prefix-router.py` is an isolated diagnostic launcher for the installed
Strata Control Python entry point. It does not modify the installed runtime.
With `--candidate-router`, an Inkling request's resolved explicit pin is
considered when choosing among occupied slots: the exact leading token IDs
must match the previous prompt for that slot. The candidate is a routing
heuristic, not a verified cache checkpoint; the engine remains responsible
for validating and restoring KV state. Only supported engines and non-image
requests with a pin of at least 512 tokens participate. No prompt is logged
by the launcher. Do not use this Python monkey patch as a production integration.
Run its isolated tests with `python -B tooling/ai-benchmark/test_strata_prefix_router.py`.

For a synthetic diagnostic instance, supply the installed Control directory,
a separate temporary runtime config, `--engine strata --parallel 3 --offline
--host 127.0.0.1 --port 11234` and any appropriate readiness/auth arguments.
Run the existing `cache-burst.ts` and `assistant-cache-dialogue-heavy` workloads
against that instance. Use the same configuration without `--candidate-router`
for an unmodified backend control.

`--incremental-evidence-prefix` (with `--local-prefix-cache`) is a separate,
experimental transport-only option in benchmark:ai. It pins a complete
leading document dictionary member (before the mutable closing delimiter)
or the current record before the attachments in the evidence-first assistant
layout. All request bytes, physician instructions, evidence and role-specific
policies remain unchanged; the engine validates actual token agreement.
This can help when later attachments change; it can hurt reuse when the
whole snapshot is stable. The default remains the full evidence checkpoint.

Use `bun tooling/ai-benchmark/cache-evolving.ts --mode snapshot --namespace X
--seed 42 --report output/evolving-snapshot.json` and repeat with
`--mode incremental --namespace Y`. This seeded, six-wave diagnostic includes
18 actual requests, 2 pre-admission cancellations, document append/correction,
chart correction, overlapping operations and same-context role changes.
Distinct synthetic namespaces reduce accidental warm-start contamination but
can change tokenizer counts. The benchmark checks exact short revision codes;
HTTP success alone is not counted as output success. A nonzero exit means
one or more strict output checks failed. Cancelled requests are excluded from
the cache ratio, and missing telemetry is not counted as a miss.

December 8, 2026 Linux SQ-10 results (3 slots, 16,384 context, default
conversation-preservation routing): the candidate router increased the
26-request mixed replay from 56.08% to 71.10%, including document reuse
28.22% to 70.58%, with 26/26 valid responses. The 12-turn assistant test
reached 73.98%, 58.070s and 20/20 checks. Its incremental-pin variant reached
68.77%, 62.605s and 20/20 checks; it reused 4,167 tokens on the corrected
attachment turn, compared with zero for the full snapshot, but lost reuse
after history rollover. Thus do not adopt shorter pins universally.

In the randomized synthetic mixed-role stress test, snapshot/incremental
gave 35.52%/46.69% cached input, document 25.34%/48.81%, and 31.147s/25.785s.
All 18 HTTP responses per run were received; both modes passed only 13/18
strict code checks, with both cancellations correctly rejected before
admission. The synthetic response check and differing namespaces limit this
comparison; it does not demonstrate clinical non-inferiority. Calculator
requests had no reuse in either mode. Cross-role sharing remains unsolved:
role-specific system instructions and structured-output schemas must not
be weakened merely to improve a token metric. Reports:
`output/ai-context-efficiency/cache-routing-v2/`.

### Adaptive evidence boundaries and stable calculator schemas

`--adaptive-evidence-prefix` is a benchmark-only alternative to
`--incremental-evidence-prefix`. It chooses between full and shorter exact
evidence boundaries using per-transport, keyed digests of observed prefixes.
The bounded tracker retains at most 32 entries, considers observations stale
after ten minutes, and waits for four stable observations before expanding a
previously shortened pin. Small tails favor the shorter boundary immediately.
These observations are not proof of actual KV residency. No clinical text,
generated answer or extracted clinical fact is retained by the tracker.
Do not enable the adaptive strategy by default.

`--stable-score-schema --calculator-tools structured --local-prefix-cache`
tests a calculator extraction schema that does not vary with the selection of
instruments. Each instrument retains its complete specific input description,
and the deterministic field/evidence validators still reject foreign fields,
unsupported values and unresolved clinical observations. The experiment is
disabled for cloud ZDR and for ambiguous audio. The stable schema is broader
than the constrained per-calculator schema, so output quality and generation
cost require separate validation.

The new `score-extract-cache-long` case uses four individually requested
calculators over the same 80-turn synthetic transcript. In the December 8
paired Linux Inkling SQ-10 run (three slots, 16,384 context, isolated candidate
router), specific/stable schemas gave 0%/69.30% total cached input and
0/14,832 cached tokens. The three warm calls in the latter reused 93.91%.
Total elapsed times were 83.887s/114.058s, output tokens 2,671/4,159,
reasoning tokens 1,971/2,947. Both passed 6/8 checks (3/3 clinical-safety
checks); the fixture omitted explicit CURB-65 mode selection, and separate
PAS/PAD clauses were not recognized for MAP. After the paired run, anchored
MAP measurement aliases were corrected and regression-tested. Do not
retroactively grade the original reports using the modified evidence parser.

On the 12-turn assistant case the adaptive policy achieved 67.16% reuse,
68.582s, and 19/20 checks; the correction turn unnecessarily mentioned the
old lab value. Fixed snapshot with the candidate router previously achieved
73.98%, 58.070s, and 20/20 checks. On randomized seed 71, snapshot/adaptive
achieved 35.67%/46.69% overall, 25.35%/48.79% documents, and 32.186s/25.807s.
Different synthetic namespaces reduce inherited warm-state contamination
but slightly change token counts. Both completed 18 HTTP requests and two
pre-admission cancellations; strict output checks were only 11/18 and 12/18.
The benchmark now records synthetic outputs to diagnose failures without
loosening assertions. Most failures were extra text instead of the exact
requested code; this is not proof of clinical equivalence. Cross-role
reuse remains unproven. Prefer reducing uncached tokens and end-to-end cost
subject to clinical checks, not maximizing hit percentage by itself.

Reports: `output/ai-context-efficiency/cache-adaptive/`.
