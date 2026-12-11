import { CalculatorDomainError } from "@pluma/contracts/primitives/errors";
import { CalculatorId, ProposalId, type ProtocolId } from "@pluma/contracts/primitives/ids";
import type { EngineStamp } from "@pluma/contracts/primitives/provenance";
import {
  PrescriptionProposal,
  type ProposedMedicationItem,
  type SafetyAlert,
} from "@pluma/contracts/rx/proposal";
import type { RenalAdjustmentRule, RxProtocol } from "@pluma/contracts/rx/protocol";
import { calculateEffect } from "@pluma/medcalc-core";
import { newId } from "@pluma/shared/ids";
import { Clock, Context, Effect, Layer, Schema } from "effect";
import { catalog, type Drug } from "./catalog";
import { medicationSafety, protocolInteractions, normalize, type RxPatientContext } from "./safety";

export type { RxPatientContext } from "./safety";

export class ProtocolNotFoundError extends Schema.TaggedError<ProtocolNotFoundError>()(
  "ProtocolNotFoundError",
  { protocolId: Schema.String, message: Schema.String },
) {}

const byId = new Map<string, (typeof catalog)[number]>(
  catalog.map((entry) => [entry.protocol.protocolId, entry]),
);
const protocols = catalog.map(({ protocol }) => protocol);

export function listProtocols(): ReadonlyArray<RxProtocol> {
  return protocols;
}

export function getProtocol(protocolId: ProtocolId | string): RxProtocol | undefined {
  return byId.get(protocolId)?.protocol;
}

interface ProtocolQuery {
  readonly clinicalContext?: string;
  readonly symptoms?: ReadonlyArray<string>;
  readonly tags?: ReadonlyArray<string>;
  readonly maxResults?: number;
  readonly groups?: readonly string[];
}

export function rxRoutingGroupId(careSetting: RxProtocol["careSetting"], specialty: string) {
  return `${careSetting}:${normalize(specialty).replaceAll(" ", "-")}`;
}

export function findCandidateProtocols(query: ProtocolQuery): ReadonlyArray<RxProtocol> {
  const signals = [query.clinicalContext ?? "", ...(query.symptoms ?? []), ...(query.tags ?? [])]
    .map(normalize)
    .filter(Boolean);
  if (!signals.length) return [];
  const matches = protocols
    .filter(
      (protocol) =>
        protocol.issuanceEligible &&
        (!query.groups?.length ||
          protocol.specialties.some((specialty) =>
            query.groups?.includes(rxRoutingGroupId(protocol.careSetting, specialty)),
          )),
    )
    .map((protocol) => ({
      protocol,
      score: protocol.keywords.reduce(
        (score, keyword) =>
          signals.some((signal) => ` ${signal} `.includes(` ${normalize(keyword)} `))
            ? score + 1
            : score,
        0,
      ),
    }));
  return matches
    .filter(({ score }) => score > 0)
    .toSorted((a, b) => b.score - a.score)
    .slice(0, Math.max(0, query.maxResults ?? matches.length))
    .map(({ protocol }) => protocol);
}

interface EvaluationInput {
  readonly protocolId: ProtocolId | string;
  readonly patient: RxPatientContext;
  readonly proposalId?: ProposalId;
  readonly now?: string;
}

const ckdEpi = CalculatorId.make("clearance-de-creatinina-ckd-epi");
const ckdEpiResult = Schema.Struct({
  egfrMlMin173m2: Schema.Finite.check(Schema.isGreaterThan(0)),
  gfrCategory: Schema.Literals(["G1", "G2", "G3a", "G3b", "G4", "G5"]),
});
type Metric = RenalAdjustmentRule["metric"];
const metricLabel: Record<Metric, string> = {
  indexedEgfr: "TFGe em mL/min/1,73 m²",
  creatinineClearance: "ClCr em mL/min",
  absoluteGfr: "TFG absoluta em mL/min",
};
const renalDosing = CalculatorId.make("renal-drug-dosing");
const renalDosingResult = Schema.Struct({
  cockcroftGault: Schema.Struct({ actualBodyWeight: Schema.Finite }),
  nonIndexedEgfr: Schema.NullOr(Schema.Finite),
});
type RenalEstimate = {
  readonly value: number;
  readonly unroundedGfrCategory?: typeof ckdEpiResult.Type.gfrCategory;
  readonly stamp?: Omit<EngineStamp, "computedAt">;
};

function renalEstimate(
  metric: Metric,
  patient: RxPatientContext,
): Effect.Effect<RenalEstimate | undefined, CalculatorDomainError> {
  const { ageYears, sex, weightKg, heightCm, serumCreatinineMgDl, egfrMlMin173m2 } = patient;
  if (
    patient.pregnant === true ||
    patient.unstableCreatinine === true ||
    patient.kidneyReplacementTherapy === true
  )
    return Effect.succeed(undefined);
  if (
    metric !== "indexedEgfr" &&
    (patient.unstableCreatinine !== false || patient.kidneyReplacementTherapy !== false)
  )
    return Effect.succeed(undefined);
  const documented = {
    indexedEgfr: egfrMlMin173m2,
    creatinineClearance: patient.creatinineClearanceMlMin,
    absoluteGfr: patient.absoluteGfrMlMin,
  }[metric];
  if (documented !== undefined)
    return Effect.succeed(
      documented !== null && Number.isFinite(documented) && documented >= 0
        ? { value: documented }
        : undefined,
    );
  if (
    !validAdultAge(ageYears) ||
    !sex ||
    serumCreatinineMgDl === undefined ||
    patient.pregnant !== false ||
    patient.unstableCreatinine !== false ||
    patient.kidneyReplacementTherapy !== false
  )
    return Effect.succeed(undefined);

  const base = {
    ageYears,
    sex,
    serumCreatinineMgDl,
    isPregnant: patient.pregnant,
    hasUnstableCreatinine: patient.unstableCreatinine,
  };
  const calculatorId = metric === "indexedEgfr" ? ckdEpi : renalDosing;
  const failure = (message: string) => new CalculatorDomainError({ calculatorId, message });
  return Effect.gen(function* () {
    if (metric === "indexedEgfr") {
      const evaluation = yield* calculateEffect(ckdEpi, base).pipe(
        Effect.mapError(({ reason }) => failure(reason)),
      );
      const result = yield* Schema.decodeUnknownEffect(ckdEpiResult)(evaluation.value).pipe(
        Effect.mapError(() => failure("Resultado de TFGe inválido.")),
      );
      return {
        value: result.egfrMlMin173m2,
        unroundedGfrCategory: result.gfrCategory,
        stamp: evaluation.engineStamp,
      };
    }
    if (
      weightKg === undefined ||
      heightCm === undefined ||
      (metric === "absoluteGfr" && egfrMlMin173m2 == null)
    )
      return undefined;
    const evaluation = yield* calculateEffect(renalDosing, {
      ...base,
      weightKg,
      heightCm,
      isReceivingKidneyReplacementTherapy: patient.kidneyReplacementTherapy,
      ...(metric === "absoluteGfr" && { indexedEgfr: egfrMlMin173m2 }),
    }).pipe(Effect.mapError(({ reason }) => failure(reason)));
    const result = yield* Schema.decodeUnknownEffect(renalDosingResult)(evaluation.value).pipe(
      Effect.mapError(() => failure("Resultado de função renal inválido.")),
    );
    const value =
      metric === "creatinineClearance"
        ? result.cockcroftGault.actualBodyWeight
        : result.nonIndexedEgfr;
    return value === null ? undefined : { value, stamp: evaluation.engineStamp };
  });
}

function validAdultAge(age: number | undefined) {
  return age !== undefined && Number.isInteger(age) && age >= 18 && age <= 120;
}

const categoryMinimum = { G1: 90, G2: 60, G3a: 45, G3b: 30, G4: 15, G5: 0 };

function isBelowCutoff(estimate: RenalEstimate, cutoff: number): boolean {
  if (estimate.unroundedGfrCategory && Object.values(categoryMinimum).includes(cutoff)) {
    return categoryMinimum[estimate.unroundedGfrCategory] < cutoff;
  }
  return estimate.value < cutoff;
}

function evaluateDrug(
  drug: Drug,
  patient: RxPatientContext,
  estimates: ReadonlyMap<Metric, RenalEstimate | undefined>,
): { medication: ProposedMedicationItem; alerts: readonly SafetyAlert[] } {
  const { dcb, renameSus, route, duration } = drug.regimen;
  let { dose, frequency } = drug.regimen;
  const instructions = drug.instructions ? [drug.instructions] : [];
  const alerts = [...medicationSafety(drug, patient)];

  for (const metric of new Set(drug.renalRules.map((rule) => rule.metric))) {
    const estimate = estimates.get(metric);
    const rules = drug.renalRules.filter((rule) => rule.metric === metric);
    if (patient.unstableCreatinine || patient.kidneyReplacementTherapy) {
      alerts.push({
        code: patient.unstableCreatinine ? "unstable_creatinine" : "kidney_replacement_therapy",
        severity: "blocking",
        message: `Creatinina instável ou terapia renal substitutiva exige revisão individual de ${dcb}.`,
      });
    } else if (
      !estimate ||
      (metric !== "indexedEgfr" &&
        estimate.stamp &&
        rules.some(
          (rule) => rule.maximum === estimate.value || rule.minInclusive === estimate.value,
        ))
    ) {
      alerts.push({
        code: "renal_data_missing",
        severity: "blocking",
        message: `Confirme ${metricLabel[metric]} atual para ${dcb}. Revise os dados, a estabilidade da creatinina e a presença de diálise. Registre a medida se a estimativa não definir a faixa.`,
      });
    } else {
      const rule = rules.find(
        ({ minInclusive, maximum, includesMaximum }) =>
          !isBelowCutoff(estimate, minInclusive) &&
          (maximum === undefined ||
            isBelowCutoff(estimate, maximum) ||
            (includesMaximum && estimate.value === maximum)),
      );
      if (rule) {
        alerts.push({
          code:
            rule.action === "block"
              ? "renal_block"
              : rule.action === "adjust"
                ? "renal_adjustment"
                : "renal_caution",
          severity: rule.action === "block" ? "blocking" : "warning",
          message: `${dcb}. ${rule.instruction}`,
        });
        if (rule.action === "adjust") {
          dose = rule.dose ?? dose;
          frequency = rule.frequency ?? frequency;
          instructions.push(rule.instruction);
        }
      }
    }
  }

  if (dcb === "apixabana") {
    const { ageYears, weightKg, serumCreatinineMgDl } = patient;
    if (
      ageYears === undefined ||
      !Number.isFinite(ageYears) ||
      weightKg === undefined ||
      !Number.isFinite(weightKg) ||
      weightKg <= 0 ||
      serumCreatinineMgDl === undefined ||
      !Number.isFinite(serumCreatinineMgDl) ||
      serumCreatinineMgDl <= 0
    ) {
      alerts.push({
        code: "apixaban_dose_data_missing",
        severity: "blocking",
        message: "Informe idade, peso e creatinina sérica para selecionar a dose de apixabana.",
      });
    } else if (
      [ageYears >= 80, weightKg <= 60, serumCreatinineMgDl >= 1.5].filter(Boolean).length >= 2
    ) {
      dose = { value: 2.5, unit: "mg" };
      instructions.push("Dose reduzida por pelo menos dois critérios de idade, peso e creatinina.");
    }
  }

  return {
    medication: {
      dcb,
      renameSus,
      ...(drug.conditional && { conditional: true }),
      dose,
      route,
      frequency,
      duration,
      ...(instructions.length ? { instructions: instructions.join(" ") } : {}),
    },
    alerts,
  };
}

export function evaluateProtocol(
  input: EvaluationInput,
): Effect.Effect<PrescriptionProposal, ProtocolNotFoundError | CalculatorDomainError> {
  return Effect.gen(function* () {
    const { patient } = input;
    const entry = byId.get(input.protocolId);
    if (!entry) {
      return yield* new ProtocolNotFoundError({
        protocolId: input.protocolId,
        message: "Protocolo de prescrição não encontrado.",
      });
    }
    const proposed = entry.protocol.issuanceEligible
      ? entry.drugs.filter(({ selection }) => selection === "proposed")
      : [];
    const estimates = new Map<Metric, RenalEstimate | undefined>();
    for (const metric of new Set(
      proposed.flatMap((drug) => drug.renalRules.map((rule) => rule.metric)),
    )) {
      estimates.set(metric, yield* renalEstimate(metric, patient));
    }
    const evaluated = proposed.map((drug) => evaluateDrug(drug, patient, estimates));
    const alerts: SafetyAlert[] = [
      { code: "clinical_review", severity: "warning", message: entry.review },
      ...evaluated.flatMap(({ alerts: alertsLocal }) => alertsLocal),
      ...protocolInteractions(proposed, patient),
    ];

    if (!entry.protocol.issuanceEligible)
      alerts.push({
        code: "catalog_issuance_blocked",
        severity: "blocking",
        message: "Este protocolo do acervo está disponível apenas para consulta.",
      });
    if (entry.protocol.issuanceEligible && !validAdultAge(patient.ageYears)) {
      alerts.push({
        code: "adult_protocol",
        severity: "blocking",
        message: "Protocolo destinado a adultos de 18 a 120 anos.",
      });
    }
    if (entry.protocol.protocolId === "cistite-nao-complicada" && patient.sex !== "female") {
      alerts.push({
        code: "protocol_population",
        severity: "blocking",
        message: "Este esquema para cistite não complicada destina-se a mulheres adultas.",
      });
    }
    let renalStamp: RenalEstimate["stamp"];
    for (const [metric, estimate] of estimates) {
      if (!estimate?.stamp) continue;
      renalStamp = estimate.stamp;
      const method =
        metric === "indexedEgfr"
          ? "TFGe CKD-EPI 2021"
          : metric === "creatinineClearance"
            ? "ClCr Cockcroft–Gault (peso atual)"
            : "TFG absoluta (superfície corporal)";
      const unit = metric === "indexedEgfr" ? "mL/min/1,73 m²" : "mL/min";
      alerts.push({
        code: "renal_estimate",
        severity: "warning",
        message: `${method} estimada em ${estimate.value.toLocaleString("pt-BR")} ${unit}. Confirme a aplicabilidade antes da prescrição.`,
      });
    }
    const computedAt = input.now ?? new Date(yield* Clock.currentTimeMillis).toISOString();
    const blocked = alerts.some(({ severity }) => severity === "blocking");
    return yield* Schema.decodeUnknownEffect(PrescriptionProposal)({
      proposalId: input.proposalId ?? ProposalId.make(newId()),
      patientId: patient.patientId,
      encounterId: patient.encounterId,
      protocolId: entry.protocol.protocolId,
      medications: blocked ? [] : evaluated.map(({ medication }) => medication),
      alerts,
      blocked,
      approvalRequired: true,
      engineStamp: {
        ...(renalStamp ?? {
          engine: "rx-protocols",
          engineVersion: "1.0.0",
          calculatorVersion: entry.protocol.version,
        }),
        computedAt,
      },
      createdAt: computedAt,
    }).pipe(
      Effect.mapError(
        () =>
          new CalculatorDomainError({
            calculatorId: CalculatorId.make(entry.protocol.protocolId),
            message: "Proposta de prescrição inválida.",
          }),
      ),
    );
  });
}

export class RxProtocolEngine extends Context.Service<
  RxProtocolEngine,
  {
    readonly listProtocols: typeof listProtocols;
    readonly getProtocol: typeof getProtocol;
    readonly findCandidateProtocols: typeof findCandidateProtocols;
    readonly evaluateProtocol: typeof evaluateProtocol;
  }
>()("@pluma/rx-protocols/RxProtocolEngine") {}

export const RxProtocolEngineLive = Layer.succeed(RxProtocolEngine, {
  listProtocols,
  getProtocol,
  findCandidateProtocols,
  evaluateProtocol,
});

export { pediatricCheck } from "./pediatric";
