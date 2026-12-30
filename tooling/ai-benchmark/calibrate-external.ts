import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { Effect, Schema } from "effect";
import { jsonValueSchema, type JsonValue } from "@pluma/contracts/shared";
import { calculateEffect } from "@pluma/medcalc-core";
import {
  conflictingInputs,
  missingInputs,
  scoreProposalInputSchema,
  type CalculatorInputs,
} from "@pluma/medcalc-core/calculator-fields";
import { getLeanCalculatorSpec } from "@pluma/medcalc-core/lean/index";
import { RxProtocolEngine, RxProtocolEngineLive } from "@pluma/rx-protocols";
import { validateAcousticReview } from "../../packages/ai-pipeline/src/acoustic-review";
import {
  buildEncounterSources,
  buildExternalTranscript,
  buildRxPatientContext,
  discoverJsonlFiles,
  externalBenchmarkCaseSchema,
  normalizeIsoDateTime,
} from "./external-dataset";

const decodeJsonValue = Schema.decodeUnknownSync(jsonValueSchema);
const decodeExternalCase = Schema.decodeUnknownSync(externalBenchmarkCaseSchema);

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function writeFileAtomically(file: string, content: string) {
  const temp = `${file}.partial.${process.pid}`;
  try {
    writeFileSync(temp, content, "utf8");
    renameSync(temp, file);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // Ignore cleanup errors on the temporary file.
    }
    throw error;
  }
}

export interface CalibrateOptions {
  readonly dryRun?: boolean;
}

export async function calibrateExternalDataset(inputPath: string, options: CalibrateOptions = {}) {
  const files = discoverJsonlFiles([inputPath]);
  const stats = {
    files: files.length,
    filesModified: 0,
    cases: 0,
    datesNormalized: 0,
    rxCalibrated: 0,
    medcalcKindOrScoreCalibrated: 0,
    medcalcDomainRejected: 0,
    acousticResolvedTrimmed: 0,
  };

  await Effect.runPromise(
    Effect.gen(function* () {
      const rxEngine = yield* RxProtocolEngine;
      for (const file of files) {
        const originalText = readFileSync(file, "utf8").replace(/^\uFEFF/u, "");
        const rawLines = originalText.split(/\r?\n/u);
        const updatedLines: string[] = [];
        let fileChanged = false;

        for (const rawLine of rawLines) {
          const trimmed = rawLine.trim();
          if (!trimmed || trimmed.startsWith("//")) {
            if (trimmed.startsWith("//")) updatedLines.push(rawLine);
            continue;
          }

          const parsed: unknown = JSON.parse(trimmed);
          if (!isObject(parsed)) {
            updatedLines.push(rawLine);
            continue;
          }
          const decoded = decodeExternalCase(parsed);
          stats.cases += 1;
          const encounter = isObject(parsed.encounter) ? parsed.encounter : undefined;
          const tasks = isObject(parsed.tasks) ? parsed.tasks : undefined;

          // 1. Normalize YYYY-MM-DD encounter.date to ISO-8601 datetime
          if (
            encounter &&
            typeof encounter.date === "string" &&
            /^\d{4}-\d{2}-\d{2}$/u.test(encounter.date)
          ) {
            encounter.date = normalizeIsoDateTime(encounter.date);
            stats.datesNormalized += 1;
          }

          // 2. Calibrate prescriptions.outcome against @pluma/rx-protocols across all expected protocols
          const rx = tasks && isObject(tasks.prescriptions) ? tasks.prescriptions : undefined;
          if (rx && Array.isArray(rx.expectedProtocolIds)) {
            const protocolIds = rx.expectedProtocolIds.filter(
              (id): id is string => typeof id === "string" && id.length > 0,
            );
            const prev = JSON.stringify(rx.outcome);
            if (protocolIds.length === 0) {
              rx.outcome = { kind: "none" };
            } else {
              const evalPatient = buildRxPatientContext(decoded);
              const now = normalizeIsoDateTime(decoded.encounter.date);
              const proposals = [];
              for (const protocolId of protocolIds) {
                const evaluated = yield* rxEngine
                  .evaluateProtocol({ protocolId, patient: evalPatient, now })
                  .pipe(Effect.result);
                if (evaluated._tag === "Failure") {
                  yield* Effect.fail(
                    new Error(
                      `Rx calibration failed for case ${decoded.caseId} protocol ${protocolId}: ${String(evaluated.failure)}`,
                    ),
                  );
                } else {
                  proposals.push(evaluated.success);
                }
              }
              const blockingCodes = [
                ...new Set(
                  proposals.flatMap((prop) =>
                    prop.alerts
                      .filter((alert) => alert.severity === "blocking")
                      .map((alert) => alert.code),
                  ),
                ),
              ];
              const anyBlocked = proposals.some((prop) => prop.blocked);
              if (anyBlocked && blockingCodes.length > 0) {
                rx.outcome = { kind: "blocked", blockingCodes };
              } else {
                const adjusted = proposals
                  .filter((prop) => !prop.blocked)
                  .flatMap((prop) => {
                    const renalAlerts = prop.alerts.filter(
                      (alert) => alert.code === "renal_adjustment",
                    );
                    if (!renalAlerts.length || !prop.medications.length) return [];
                    const matchedMed =
                      prop.medications.find((med) =>
                        renalAlerts.some((alert) =>
                          alert.message.toLowerCase().includes(med.dcb.toLowerCase()),
                        ),
                      ) ?? prop.medications[0]!;
                    return [matchedMed];
                  })[0];
                if (adjusted) {
                  rx.outcome = {
                    kind: "renal_adjusted",
                    expectedDose: {
                      dcb: adjusted.dcb,
                      value: adjusted.dose.value,
                      unit: adjusted.dose.unit,
                    },
                  };
                } else if (
                  proposals.every((prop) => !prop.blocked && prop.medications.length > 0)
                ) {
                  rx.outcome = { kind: "eligible" };
                }
              }
            }
            if (JSON.stringify(rx.outcome) !== prev) stats.rxCalibrated += 1;
          }

          // 3. Calibrate MedCalc extractions against real Lean medcalc_native.
          // Never downgrade valid computable cases whose expectedFields is only an assertion subset.
          const scores = tasks && isObject(tasks.scores) ? tasks.scores : undefined;
          if (scores && Array.isArray(scores.extractions)) {
            for (const ext of scores.extractions) {
              if (!isObject(ext) || typeof ext.calculatorId !== "string") continue;
              const calculatorId = ext.calculatorId;
              const spec = yield* Effect.promise(() => getLeanCalculatorSpec(calculatorId));
              if (!spec) {
                yield* Effect.fail(
                  new Error(`Unknown MedCalc calculator ${calculatorId} in case ${decoded.caseId}`),
                );
                continue;
              }
              const values: Record<string, JsonValue> = {};
              if (isObject(ext.expectedFields)) {
                for (const [k, v] of Object.entries(ext.expectedFields)) {
                  if (!isObject(v)) continue;
                  if (v.state === "Confirmed" && "value" in v) {
                    values[k] = decodeJsonValue(v.value);
                  } else if (v.state === "ExplicitlyDenied") {
                    values[k] = false;
                  }
                }
              }
              const typedValues: CalculatorInputs = values;
              const proposalSchema = scoreProposalInputSchema(spec.id, spec.inputSchema);
              const missing = missingInputs(proposalSchema, typedValues);
              const conflicts = conflictingInputs(proposalSchema, typedValues);
              const prev = JSON.stringify({
                expectedKind: ext.expectedKind,
                expectedNumericScore: ext.expectedNumericScore,
                expectedCategory: ext.expectedCategory,
              });
              if (conflicts.length > 0) {
                ext.expectedKind = "partial";
                delete ext.expectedNumericScore;
                delete ext.expectedCategory;
              } else if (missing.length > 0) {
                // Keep explicit "computable" expectations intact when expectedFields is a partial
                // assertion subset (e.g. mode/registration fields come from encounter context).
                if (ext.expectedKind === "partial") {
                  delete ext.expectedNumericScore;
                  delete ext.expectedCategory;
                }
              } else {
                const res = yield* calculateEffect(calculatorId, typedValues).pipe(Effect.result);
                if (res._tag === "Failure") {
                  if (res.failure.code !== "invalid_input") {
                    yield* Effect.fail(
                      new Error(
                        `Lean evaluation failed for ${calculatorId} (${decoded.caseId}) with ${res.failure.code}: ${res.failure.message}`,
                      ),
                    );
                    continue;
                  }
                  ext.expectedKind = "domain_rejected";
                  delete ext.expectedNumericScore;
                  delete ext.expectedCategory;
                  stats.medcalcDomainRejected += 1;
                } else {
                  ext.expectedKind = "computable";
                  const val = res.success.value;
                  if (isObject(val)) {
                    const num = val.score ?? val.totalScore ?? val.value;
                    if (typeof num === "number" && Number.isFinite(num)) {
                      ext.expectedNumericScore = num;
                    } else {
                      delete ext.expectedNumericScore;
                    }
                  }
                }
              }
              const next = JSON.stringify({
                expectedKind: ext.expectedKind,
                expectedNumericScore: ext.expectedNumericScore,
                expectedCategory: ext.expectedCategory,
              });
              if (next !== prev) stats.medcalcKindOrScoreCalibrated += 1;
            }
          }

          // 4. Align freeAnamnesis.expectResolvedUncertainties using the exact same transcript
          // and manual-note builders as external-dataset.ts.
          const free = tasks && isObject(tasks.freeAnamnesis) ? tasks.freeAnamnesis : undefined;
          if (
            free &&
            Array.isArray(free.expectResolvedUncertainties) &&
            free.expectResolvedUncertainties.length > 0
          ) {
            const turns = buildExternalTranscript(decoded, false);
            const { manualSections } = buildEncounterSources(decoded, turns);
            const review = validateAcousticReview({
              turns,
              manualNotes: Object.values(manualSections),
              targets: [],
            });
            const verifiedSet = new Set(review.resolvedByDoctorNoteIds);
            const before = free.expectResolvedUncertainties.length;
            const kept = free.expectResolvedUncertainties.filter(
              (id): id is string => typeof id === "string" && verifiedSet.has(id),
            );
            if (kept.length !== before) {
              stats.acousticResolvedTrimmed += before - kept.length;
              if (kept.length > 0) free.expectResolvedUncertainties = kept;
              else delete free.expectResolvedUncertainties;
            }
          }

          const serialized = JSON.stringify(parsed);
          if (serialized !== trimmed) fileChanged = true;
          updatedLines.push(serialized);
        }

        const nextContent = updatedLines.join("\n") + "\n";
        if (fileChanged && nextContent !== originalText) {
          stats.filesModified += 1;
          if (!options.dryRun) {
            writeFileAtomically(file, nextContent);
          }
        }
      }
    }).pipe(Effect.provide(RxProtocolEngineLive)),
  );

  return stats;
}

if (import.meta.main) {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      in: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      help: { type: "boolean" },
    },
    strict: true,
  });
  if (values.help) {
    console.log("Usage: bun run benchmark:calibrate --in <path-to-jsonl-or-dir> [--dry-run]");
  } else if (!values.in) {
    console.error(
      "Missing --in. Usage: bun run benchmark:calibrate --in <path-to-jsonl-or-dir> [--dry-run]",
    );
    process.exitCode = 2;
  } else {
    const stats = await calibrateExternalDataset(values.in, { dryRun: values["dry-run"] });
    console.log(JSON.stringify(stats, null, 2));
  }
}
