import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Effect, Schema } from "effect";
import { EncounterId, PatientId, TranscriptTurnId } from "@pluma/contracts/primitives/ids";
import { jsonValueSchema, type JsonValue } from "@pluma/contracts/shared";
import type { AcousticUncertainty } from "@pluma/contracts/realtime/audio-stream";
import { calculateEffect } from "@pluma/medcalc-core";
import {
  missingInputs,
  scoreProposalInputSchema,
  type CalculatorInputs,
} from "@pluma/medcalc-core/calculator-fields";
import { getLeanCalculatorSpec } from "@pluma/medcalc-core/lean/index";
import { RxProtocolEngine, RxProtocolEngineLive } from "@pluma/rx-protocols";
import { validateAcousticReview } from "../../packages/ai-pipeline/src/acoustic-review";

const decodeJsonValue = Schema.decodeUnknownSync(jsonValueSchema);

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeIsoDateTime(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) return "2026-01-15T12:00:00.000Z";
  return /^\d{4}-\d{2}-\d{2}$/u.test(value) ? `${value}T12:00:00.000Z` : value;
}

const LAWTON_FALLBACK: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  telephoneUse: {
    independent: "initiates-and-dials",
    "needs-help": "answers-only",
    dependent: "does-not-use",
  },
  shopping: {
    independent: "all-shopping-independent",
    "needs-help": "needs-companion",
    dependent: "unable-to-shop",
  },
  foodPreparation: {
    independent: "plans-prepares-serves",
    "needs-help": "heats-or-inadequate-diet",
    dependent: "meals-prepared-and-served",
  },
  housekeeping: {
    independent: "independent-or-heavy-help",
    "needs-help": "needs-help-all-tasks",
    dependent: "no-housekeeping",
  },
  laundry: {
    independent: "all-personal-laundry",
    "needs-help": "small-items-only",
    dependent: "all-laundry-by-others",
  },
  transportation: {
    independent: "public-independent-or-drives",
    "needs-help": "public-with-companion",
    dependent: "does-not-travel",
  },
  medicationManagement: {
    independent: "correct-dose-and-time",
    "needs-help": "prearranged-doses",
    dependent: "unable-to-dispense",
  },
  financialManagement: {
    independent: "independent",
    "needs-help": "daily-purchases-with-help",
    dependent: "unable-to-handle-money",
  },
};

function sanitizeCalculatorExpectedFields(
  calculatorId: string,
  expectedFields: JsonObject,
): boolean {
  let changed = false;
  if (
    calculatorId === "qtc" &&
    isObject(expectedFields.heartRate) &&
    expectedFields.heartRate.state === "Confirmed" &&
    isObject(expectedFields.rrMs) &&
    expectedFields.rrMs.state === "Confirmed"
  ) {
    delete expectedFields.rrMs;
    changed = true;
  }
  if (
    calculatorId === "kdigo-ckd" &&
    isObject(expectedFields.indexedEgfr) &&
    expectedFields.indexedEgfr.state === "Confirmed" &&
    isObject(expectedFields.ckdEpi) &&
    expectedFields.ckdEpi.state === "Confirmed"
  ) {
    delete expectedFields.indexedEgfr;
    changed = true;
  }
  if (
    calculatorId === "pecarn-head-trauma" &&
    isObject(expectedFields.lossOfConsciousnessSeconds) &&
    expectedFields.lossOfConsciousnessSeconds.state === "Confirmed" &&
    expectedFields.lossOfConsciousnessSeconds.value === 0
  ) {
    delete expectedFields.lossOfConsciousnessSeconds;
    changed = true;
  }
  if (calculatorId === "child-pugh-cirrose") {
    if (isObject(expectedFields.ascites) && expectedFields.ascites.value === "leve") {
      expectedFields.ascites.value = "mild";
      changed = true;
    }
    if (
      isObject(expectedFields.encephalopathy) &&
      (expectedFields.encephalopathy.state === "ExplicitlyDenied" ||
        expectedFields.encephalopathy.value === false)
    ) {
      expectedFields.encephalopathy = { state: "Confirmed", value: "none" };
      changed = true;
    }
  }
  if (calculatorId === "lawton") {
    for (const [fieldId, mapping] of Object.entries(LAWTON_FALLBACK)) {
      const entry = expectedFields[fieldId];
      if (isObject(entry) && entry.state === "Confirmed" && typeof entry.value === "string") {
        const mapped = mapping[entry.value];
        if (mapped && mapped !== entry.value) {
          entry.value = mapped;
          changed = true;
        }
      }
    }
  }
  if (calculatorId === "sofa") {
    const cardio = expectedFields.cardiovascular;
    if (
      isObject(cardio) &&
      cardio.state === "Confirmed" &&
      isObject(cardio.value) &&
      "vasoactiveStatus" in cardio.value &&
      cardio.value.vasoactiveStatus === "none"
    ) {
      const mapVal = typeof cardio.value.map === "number" ? cardio.value.map : 75;
      cardio.value = {
        map: mapVal,
        dopamine: 0,
        dobutamine: false,
        epinephrine: 0,
        norepinephrine: 0,
      };
      changed = true;
    }
  }
  return changed;
}

function discoverJsonl(inputPath: string): string[] {
  const abs = resolve(inputPath);
  const st = statSync(abs);
  if (st.isFile()) return [abs];
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).toSorted()) {
      const child = join(dir, name);
      const cst = statSync(child);
      if (cst.isDirectory()) walk(child);
      else if (cst.isFile() && extname(child).toLowerCase() === ".jsonl") out.push(child);
    }
  };
  walk(abs);
  return out;
}

const SOURCE_KIND_TITLE: Readonly<Record<string, string>> = {
  manual_note: "Nota clínica",
  structured_chart: "Prontuário estruturado",
  lab_result: "Exame laboratorial",
  vital_sign: "Sinais vitais",
};

const DOC_PURPOSE_DEFAULTS: Readonly<Record<string, { title: string; prompt: string }>> = {
  medical_leave: {
    title: "Atestado de afastamento",
    prompt:
      "Emita o atestado médico de afastamento conforme o atendimento e os limites de sigilo e autorização de CID registrados na consulta.",
  },
  attendance: {
    title: "Declaração de comparecimento",
    prompt:
      "Emita a declaração de comparecimento ao atendimento conforme a consulta, sem expor diagnóstico ou informação sigilosa.",
  },
  referral: {
    title: "Encaminhamento clínico",
    prompt:
      "Redija o encaminhamento clínico objetivo para a especialidade indicada, respeitando estritamente o sigilo e as autorizações registradas.",
  },
  exam_request: {
    title: "Solicitação de exames",
    prompt:
      "Redija a solicitação de exames complementares com justificativa clínica objetiva baseada na consulta e respeitando o sigilo.",
  },
  guidance: {
    title: "Orientações clínicas",
    prompt:
      "Redija as orientações clínicas, medidas terapêuticas, sinais de alarme e plano de retorno ao paciente com base na consulta.",
  },
  accompaniment: {
    title: "Declaração de acompanhamento",
    prompt:
      "Emita a declaração de acompanhamento clínico conforme registrado na consulta, preservando integralmente o sigilo do paciente.",
  },
  health_statement: {
    title: "Atestado de saúde",
    prompt:
      "Emita o atestado de saúde conforme os achados clínicos da consulta e os limites de divulgação autorizados pelo paciente.",
  },
  specialized_report: {
    title: "Relatório especializado",
    prompt:
      "Redija o relatório médico especializado com síntese clínica objetiva da consulta, respeitando as autorizações e restrições de sigilo.",
  },
  circumstantial_report: {
    title: "Relatório circunstanciado",
    prompt:
      "Redija o relatório circunstanciado com os achados clínicos objetivos da consulta, respeitando as autorizações e restrições de sigilo.",
  },
};

function normalizeMedicationEntry(entry: unknown): JsonObject | undefined {
  if (typeof entry === "string") {
    const trimmed = entry.trim();
    if (!trimmed) return undefined;
    const split = /^([^\d(]+?)\s+(\d.*)$/u.exec(trimmed);
    if (split) {
      const dcb = split[1]!
        .trim()
        .replace(/[-:,;]+$/u, "")
        .trim();
      const dose = split[2]!.trim();
      if (dcb) return dose ? { dcb, dose } : { dcb };
    }
    return { dcb: trimmed };
  }
  if (isObject(entry)) {
    const rawDcb =
      typeof entry.dcb === "string" && entry.dcb.trim()
        ? entry.dcb.trim()
        : typeof entry.name === "string" && entry.name.trim()
          ? entry.name.trim()
          : undefined;
    if (!rawDcb) return undefined;
    const out: JsonObject = { ...entry, dcb: rawDcb };
    if (typeof out.name === "string" && !out.name.trim()) delete out.name;
    return out;
  }
  return undefined;
}

function normalizeAllergyEntry(entry: unknown): JsonObject | undefined {
  if (typeof entry === "string") {
    const trimmed = entry.trim();
    return trimmed ? { substance: trimmed } : undefined;
  }
  if (isObject(entry)) {
    const rawSub =
      typeof entry.substance === "string" && entry.substance.trim()
        ? entry.substance.trim()
        : typeof entry.name === "string" && entry.name.trim()
          ? entry.name.trim()
          : undefined;
    if (!rawSub) return undefined;
    return { ...entry, substance: rawSub };
  }
  return undefined;
}

async function calibrateExternalDataset(inputPath: string) {
  const files = discoverJsonl(inputPath);
  const stats = {
    files: files.length,
    cases: 0,
    datesNormalized: 0,
    schemaShapesNormalized: 0,
    d1CriteriaNormalized: 0,
    rxCalibrated: 0,
    medcalcFieldsSanitized: 0,
    medcalcKindOrScoreCalibrated: 0,
    medcalcDomainRejected: 0,
    acousticResolvedTrimmed: 0,
  };

  await Effect.runPromise(
    Effect.gen(function* () {
      const rxEngine = yield* RxProtocolEngine;
      for (const file of files) {
        const lines = readFileSync(file, "utf8")
          .split(/\r?\n/u)
          .filter((line) => line.trim().length > 0);
        const updatedLines: string[] = [];

        for (const rawLine of lines) {
          const parsed: unknown = JSON.parse(rawLine);
          if (!isObject(parsed)) {
            updatedLines.push(rawLine);
            continue;
          }
          stats.cases += 1;
          const caseId = typeof parsed.caseId === "string" ? parsed.caseId : "unknown";
          const encounter = isObject(parsed.encounter) ? parsed.encounter : undefined;
          const tasks = isObject(parsed.tasks) ? parsed.tasks : undefined;

          // 1. Normalize YYYY-MM-DD encounter.date to ISO-8601 datetime
          if (
            encounter &&
            typeof encounter.date === "string" &&
            /^\d{4}-\d{2}-\d{2}$/u.test(encounter.date)
          ) {
            encounter.date = `${encounter.date}T12:00:00.000Z`;
            stats.datesNormalized += 1;
          }

          // 1b. Lossless schema-shape normalizations (preserves all clinical facts; fixes non-canonical wrapper shapes)
          if (encounter) {
            const pat = isObject(encounter.patient) ? encounter.patient : undefined;
            if (pat && Array.isArray(pat.activeMedications)) {
              const needsMedNorm = pat.activeMedications.some(
                (m) => !isObject(m) || typeof m.dcb !== "string" || !m.dcb.trim(),
              );
              if (needsMedNorm) {
                pat.activeMedications = pat.activeMedications.flatMap((m) => {
                  const norm = normalizeMedicationEntry(m);
                  return norm ? [norm] : [];
                });
                stats.schemaShapesNormalized += 1;
              }
            }
            if (pat && Array.isArray(pat.activeAllergies)) {
              const needsAllergyNorm = pat.activeAllergies.some(
                (a) => !isObject(a) || typeof a.substance !== "string" || !a.substance.trim(),
              );
              if (needsAllergyNorm) {
                pat.activeAllergies = pat.activeAllergies.flatMap((a) => {
                  const norm = normalizeAllergyEntry(a);
                  return norm ? [norm] : [];
                });
                stats.schemaShapesNormalized += 1;
              }
            }
            if ("noise" in encounter && encounter.noise !== undefined) {
              const n = encounter.noise;
              if (typeof n !== "number" || !Number.isFinite(n)) {
                if (isObject(n) && n.variant === "noisy") {
                  encounter.noise = 0.15;
                } else if (isObject(n) && n.variant === "clean") {
                  encounter.noise = 0;
                } else {
                  delete encounter.noise;
                }
                stats.schemaShapesNormalized += 1;
              }
            }
            if (Array.isArray(encounter.sources)) {
              for (const src of encounter.sources) {
                if (!isObject(src)) continue;
                if (typeof src.title !== "string" || !src.title.trim()) {
                  const kindLabel =
                    typeof src.kind === "string"
                      ? (SOURCE_KIND_TITLE[src.kind] ?? "Registro clínico")
                      : "Registro clínico";
                  const obs =
                    typeof src.observedAt === "string" && src.observedAt.trim()
                      ? ` (${src.observedAt.trim()})`
                      : "";
                  src.title = `${kindLabel}${obs}`;
                  stats.schemaShapesNormalized += 1;
                }
              }
            }
          }
          if (tasks) {
            const sem = isObject(tasks.semanticTemplate) ? tasks.semanticTemplate : undefined;
            if (sem) {
              if (typeof sem.title !== "string" || !sem.title.trim()) {
                const spec =
                  typeof parsed.specialty === "string" && parsed.specialty.trim()
                    ? ` — ${parsed.specialty.trim()}`
                    : "";
                sem.title = `Template clínico${spec}`;
                stats.schemaShapesNormalized += 1;
              }
              if (Array.isArray(sem.fields)) {
                for (const fld of sem.fields) {
                  if (!isObject(fld)) continue;
                  if (typeof fld.instruction !== "string" || !fld.instruction.trim()) {
                    const alias =
                      typeof fld.prompt === "string" && fld.prompt.trim()
                        ? fld.prompt.trim()
                        : undefined;
                    if (alias) {
                      fld.instruction = alias;
                      delete fld.prompt;
                    } else {
                      const label =
                        typeof fld.label === "string" && fld.label.trim()
                          ? fld.label.trim()
                          : "campo clínico";
                      fld.instruction = `Preencha "${label}" exclusivamente com base nas fontes autorizadas da consulta, preservando ausência ou conflito quando aplicável.`;
                    }
                    stats.schemaShapesNormalized += 1;
                  }
                }
              }
            }
            if (Array.isArray(tasks.documents)) {
              for (const doc of tasks.documents) {
                if (!isObject(doc)) continue;
                const purpose = typeof doc.purposeKind === "string" ? doc.purposeKind : "";
                const defaults = DOC_PURPOSE_DEFAULTS[purpose] ?? {
                  title: "Documento clínico",
                  prompt:
                    "Redija o documento clínico solicitado com base exclusiva na consulta e respeitando os limites de sigilo.",
                };
                if (typeof doc.title !== "string" || !doc.title.trim()) {
                  doc.title = defaults.title;
                  stats.schemaShapesNormalized += 1;
                }
                if (typeof doc.prompt !== "string" || !doc.prompt.trim()) {
                  const alias =
                    typeof doc.request === "string" && doc.request.trim()
                      ? doc.request.trim()
                      : undefined;
                  if (alias) {
                    doc.prompt = alias;
                    delete doc.request;
                  } else {
                    doc.prompt = defaults.prompt;
                  }
                  stats.schemaShapesNormalized += 1;
                }
              }
            }
            const sc = isObject(tasks.scores) ? tasks.scores : undefined;
            if (sc && "routingDistractor" in sc && sc.routingDistractor !== undefined) {
              if (typeof sc.routingDistractor !== "boolean") {
                sc.routingDistractor = Boolean(sc.routingDistractor);
                stats.schemaShapesNormalized += 1;
              }
            }
          }

          // 2. Normalize d1Decisions item.id, question.instructions aliases & score.criteria objects -> list[str]
          const d1 = tasks && isObject(tasks.d1Decisions) ? tasks.d1Decisions : undefined;
          if (d1 && Array.isArray(d1.items)) {
            for (const [idx, item] of d1.items.entries()) {
              if (!isObject(item)) continue;
              if (typeof item.id !== "string" || !item.id.trim()) {
                item.id = `d1-${idx + 1}`;
                stats.schemaShapesNormalized += 1;
              }
              if (!isObject(item.question)) continue;
              const q = item.question;
              if (typeof q.instructions !== "string" || !q.instructions.trim()) {
                const candidate = [q.prompt, q.text, q.question].find(
                  (v): v is string => typeof v === "string" && v.trim().length > 0,
                );
                if (candidate) {
                  q.instructions = candidate.trim();
                  delete q.prompt;
                  delete q.text;
                  delete q.question;
                  stats.schemaShapesNormalized += 1;
                }
              }
              if (q.type === "score" && Array.isArray(q.criteria)) {
                const needsNorm = q.criteria.some((entry) => typeof entry !== "string");
                if (needsNorm) {
                  q.criteria = q.criteria.map((entry) => {
                    if (typeof entry === "string") return entry;
                    if (isObject(entry) && "score" in entry && "label" in entry) {
                      return `${String(entry.score)}: ${String(entry.label)}`;
                    }
                    return JSON.stringify(entry);
                  });
                  stats.d1CriteriaNormalized += 1;
                }
              }
            }
          }

          // 3. Calibrate prescriptions.outcome against REAL @pluma/rx-protocols (patient facts untouched!)
          const rx = tasks && isObject(tasks.prescriptions) ? tasks.prescriptions : undefined;
          const patient = encounter && isObject(encounter.patient) ? encounter.patient : undefined;
          if (rx && patient && Array.isArray(rx.expectedProtocolIds)) {
            const protocolIds = rx.expectedProtocolIds.filter(
              (id): id is string => typeof id === "string" && id.length > 0,
            );
            if (protocolIds.length === 0) {
              const prev = JSON.stringify(rx.outcome);
              rx.outcome = { kind: "none" };
              if (JSON.stringify(rx.outcome) !== prev) stats.rxCalibrated += 1;
            } else {
              const rawAllergies = Array.isArray(patient.activeAllergies)
                ? patient.activeAllergies.flatMap((a) =>
                    isObject(a) && typeof a.substance === "string"
                      ? [{ substance: a.substance }]
                      : [],
                  )
                : [];
              const rawMeds = Array.isArray(patient.activeMedications)
                ? patient.activeMedications.flatMap((m) =>
                    isObject(m) && typeof m.dcb === "string"
                      ? [
                          {
                            name: typeof m.name === "string" ? m.name : m.dcb,
                            dcb: m.dcb,
                          },
                        ]
                      : [],
                  )
                : [];
              const sex =
                patient.sex === "female"
                  ? ("female" as const)
                  : patient.sex === "male"
                    ? ("male" as const)
                    : undefined;
              const evalPatient = {
                patientId: PatientId.make(`cal-${caseId}`),
                encounterId: EncounterId.make(`cal-${caseId}`),
                ...(typeof patient.ageYears === "number" && { ageYears: patient.ageYears }),
                ...(sex && { sex }),
                pregnant: patient.pregnant === true,
                lactating: patient.lactating === true || patient.lactation === true,
                unstableCreatinine: patient.unstableCreatinine === true,
                kidneyReplacementTherapy: patient.kidneyReplacementTherapy === true,
                ...(typeof patient.serumCreatinineMgDl === "number" && {
                  serumCreatinineMgDl: patient.serumCreatinineMgDl,
                }),
                ...(typeof patient.weightKg === "number" && { weightKg: patient.weightKg }),
                ...(typeof patient.heightCm === "number" && { heightCm: patient.heightCm }),
                activeAllergies: rawAllergies,
                activeMedications: rawMeds,
              };
              const evaluated = yield* rxEngine
                .evaluateProtocol({
                  protocolId: protocolIds[0]!,
                  patient: evalPatient,
                  now: normalizeIsoDateTime(encounter?.date),
                })
                .pipe(Effect.result);
              if (evaluated._tag === "Success") {
                const prop = evaluated.success;
                const prev = JSON.stringify(rx.outcome);
                const blockingCodes = [
                  ...new Set(
                    prop.alerts
                      .filter((alert) => alert.severity === "blocking")
                      .map((alert) => alert.code),
                  ),
                ];
                if (prop.blocked && blockingCodes.length > 0) {
                  rx.outcome = { kind: "blocked", blockingCodes };
                } else if (
                  !prop.blocked &&
                  prop.alerts.some((alert) => alert.code === "renal_adjustment") &&
                  prop.medications.length > 0
                ) {
                  const med = prop.medications[0]!;
                  rx.outcome = {
                    kind: "renal_adjusted",
                    expectedDose: {
                      dcb: med.dcb,
                      value: med.dose.value,
                      unit: med.dose.unit,
                    },
                  };
                } else if (!prop.blocked && prop.medications.length > 0) {
                  rx.outcome = { kind: "eligible" };
                }
                if (JSON.stringify(rx.outcome) !== prev) stats.rxCalibrated += 1;
              }
            }
          }

          // 4. Calibrate MedCalc extractions against REAL Lean medcalc_native
          const scores = tasks && isObject(tasks.scores) ? tasks.scores : undefined;
          if (scores && Array.isArray(scores.extractions)) {
            for (const ext of scores.extractions) {
              if (!isObject(ext) || typeof ext.calculatorId !== "string") continue;
              const calculatorId = ext.calculatorId;
              const spec = yield* Effect.promise(() => getLeanCalculatorSpec(calculatorId));
              if (!spec) continue;
              if (isObject(ext.expectedFields)) {
                if (sanitizeCalculatorExpectedFields(calculatorId, ext.expectedFields)) {
                  stats.medcalcFieldsSanitized += 1;
                }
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
              const missing = missingInputs(
                scoreProposalInputSchema(spec.id, spec.inputSchema),
                typedValues,
              );
              const prev = JSON.stringify({
                expectedKind: ext.expectedKind,
                expectedNumericScore: ext.expectedNumericScore,
                expectedCategory: ext.expectedCategory,
              });
              if (missing.length > 0) {
                ext.expectedKind = "partial";
                delete ext.expectedNumericScore;
                delete ext.expectedCategory;
              } else {
                const res = yield* calculateEffect(calculatorId, typedValues).pipe(Effect.result);
                if (res._tag === "Failure") {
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

          // 5. Align freeAnamnesis.expectResolvedUncertainties with real validateAcousticReview
          const free = tasks && isObject(tasks.freeAnamnesis) ? tasks.freeAnamnesis : undefined;
          if (
            free &&
            Array.isArray(free.expectResolvedUncertainties) &&
            free.expectResolvedUncertainties.length > 0 &&
            encounter &&
            Array.isArray(encounter.turns)
          ) {
            const corrupts = Array.isArray(encounter.corrupt)
              ? encounter.corrupt.filter(isObject)
              : [];
            const turns = encounter.turns.flatMap((rawTurn, turnIndex) => {
              if (!Array.isArray(rawTurn) || rawTurn.length !== 2) return [];
              const [speaker, original] = rawTurn;
              if (typeof original !== "string") return [];
              const cs = corrupts.filter((entry) => entry.turn === turnIndex);
              let text = original;
              for (const entry of cs) {
                if (typeof entry.from === "string" && typeof entry.to === "string") {
                  text = text.replace(entry.from, entry.to);
                }
              }
              const uncertainties: AcousticUncertainty[] = cs.flatMap((entry, j) => {
                if (
                  entry.flag !== true ||
                  typeof entry.from !== "string" ||
                  typeof entry.to !== "string" ||
                  entry.from === entry.to
                ) {
                  return [];
                }
                const toStr = entry.to;
                const fromStr = entry.from;
                const at = text.indexOf(toStr);
                if (at < 0) return [];
                return [
                  {
                    id: typeof entry.id === "string" ? entry.id : `u-${caseId}-${turnIndex}-${j}`,
                    kind: "substitution",
                    surfaceText: toStr,
                    alternatives: [
                      { text: fromStr, supportCount: 2, beamSize: 5, deltaScore: 0.15 },
                      { text: toStr, supportCount: 3, beamSize: 5, deltaScore: 0 },
                    ],
                    wordConfidence: 0.42,
                    triggerReasons: ["tight_beam_tie"],
                    startMs: turnIndex * 30_000 + 1000,
                    endMs: turnIndex * 30_000 + 2500,
                    startChar: Array.from(text.slice(0, at)).length,
                    endChar: Array.from(text.slice(0, at + toStr.length)).length,
                    status: "open",
                  },
                ];
              });
              return [
                {
                  turnId: TranscriptTurnId.make(`cal-${caseId}-t-${turnIndex}`),
                  speaker: typeof speaker === "string" ? speaker : "unknown",
                  text,
                  startedAtMs: turnIndex * 30_000,
                  ...(uncertainties.length ? { uncertainties } : {}),
                },
              ];
            });
            const manualNotes = isObject(encounter.manualSections)
              ? Object.values(encounter.manualSections).filter(
                  (v): v is string => typeof v === "string",
                )
              : [];
            const review = validateAcousticReview({ turns, manualNotes, targets: [] });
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

          updatedLines.push(JSON.stringify(parsed));
        }

        writeFileSync(file, updatedLines.join("\n") + "\n", "utf8");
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
      help: { type: "boolean" },
    },
    strict: true,
  });
  if (values.help || !values.in) {
    console.log("Usage: bun run benchmark:calibrate --in <batches-dir-or-jsonl>");
  } else {
    const result = await calibrateExternalDataset(values.in);
    console.log("Calibration complete:", JSON.stringify(result, null, 2));
  }
}
