# Pluma AI capabilities benchmark

This synthetic-only benchmark calls the application's real AI services through a
provider-compatible endpoint. It never opens a patient vault or applies clinical
proposals. The corpus contains 62 authored clinical vignettes plus specialized
routing, extraction, prescription, laboratory and privacy fixtures. Its 735
environments include task and evidence variants of the same underlying vignette;
they are not 735 statistically independent patients.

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
10 environments, balanced covers 35, and full covers the entire corpus. The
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
