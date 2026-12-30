import { normalizeLabAnalyte } from "@pluma/contracts/clinical/lab-measurement";
import type { Prescription, PrescriptionMedication } from "@pluma/contracts/prescription";
import type {
  PrescriptionClinicalEvidence,
  PrescriptionSafetyAssessment,
} from "@pluma/contracts/rx/prescription-safety";
import type { ClinicalRecord, ClinicalRecordKind } from "@pluma/clinical-facts/record";
import type { Consultation } from "@pluma/contracts/consultation";
import type { SafetyAlert } from "@pluma/contracts/rx/proposal";
import type { EvidenceRef } from "@pluma/contracts/primitives/provenance";
import { clinicDate, clinicDayBoundary } from "@pluma/clinical-domain/clinic-calendar";
import { normalizeMedicationSafetyText } from "@pluma/clinical-domain/medication-safety";
import { assessCatalogPrescription } from "@pluma/clinical-domain/prescription-assessment";
import {
  labAvailableAt,
  timedLabRecord,
  mostRecentLab,
  renalMeasurementDetails,
  versionedLabResult,
  versionedVitalSigns,
} from "@pluma/projections/longitudinal";
import { AppError } from "@pluma/shared/errors";
import type { ClinicalContext } from "./context";
import { prescribingLists, safetyChart } from "./safety-chart";

function completedMonths(from: string, today: string) {
  if (from > today) return null;
  const [fromYear, fromMonth, fromDay] = from.split("-").map(Number);
  const [year, month, day] = today.split("-").map(Number);
  if (
    fromYear === undefined ||
    fromMonth === undefined ||
    fromDay === undefined ||
    year === undefined ||
    month === undefined ||
    day === undefined
  )
    return null;
  const endOfMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return (year - fromYear) * 12 + month - fromMonth - Number(day < Math.min(fromDay, endOfMonth));
}

type VersionedLab = ReturnType<typeof versionedLabResult>;
type TimedLab = VersionedLab & { latest: number };
function reviewedLabs(records: readonly ClinicalRecord<"labResult">[], now: number): TimedLab[] {
  return records
    .flatMap((record) => {
      if (record.deleted) return [];
      const entry = timedLabRecord(record);
      return labAvailableAt(entry, now) ? [{ ...entry.lab, latest: entry.latest }] : [];
    })
    .toSorted((a, b) => a.latest - b.latest || a.id.localeCompare(b.id));
}

export {
  medicationCatalogNotice,
  searchMedicationPresentations,
} from "@pluma/clinical-domain/medication-catalog";

function renalEvidence(labs: readonly TimedLab[], day: string) {
  const { egfr } = renalMeasurementDetails(labs, (lab) => lab.latest);
  const observed = egfr.lab;
  const date =
    observed &&
    (observed.measuredAt.length === 10 ? observed.measuredAt : clinicDate(observed.measuredAt));
  const age = date ? completedMonths(date, day) : null;
  // These are conservative review intervals, not a clinical expiry date for an individual result.
  const followUpMonths = egfr.value != null && egfr.value < 60 ? 6 : 12;
  const followUp =
    egfr.status !== "documented" || age === null
      ? "unknown"
      : age >= followUpMonths
        ? "overdue"
        : "within_interval";
  const evidence: PrescriptionClinicalEvidence["renal"] = {
    status: egfr.status,
    value: egfr.value ?? null,
    observation: observed
      ? {
          sourceId: observed.id,
          sourceRevision: observed.revision,
          observedAt: observed.measuredAt,
        }
      : null,
    followUp,
  };
  return { egfr: egfr.value, evidence };
}

function latestUnambiguousVital(
  records: readonly ClinicalRecord<"vitalSigns">[],
  now: number,
  pick: (record: ReturnType<typeof versionedVitalSigns>) => number | null,
) {
  const values = records
    .filter((record) => !record.deleted)
    .map(versionedVitalSigns)
    .filter((record) => Date.parse(record.takenAt) <= now && pick(record) !== null)
    .toSorted((a, b) => Date.parse(a.takenAt) - Date.parse(b.takenAt) || a.id.localeCompare(b.id));
  const last = values.at(-1);
  const value = last ? pick(last) : null;
  if (!last || value === null) return { status: "missing" as const };
  if (
    values.some(
      (other) =>
        other.id !== last.id &&
        Date.parse(other.takenAt) === Date.parse(last.takenAt) &&
        pick(other) !== value,
    )
  )
    return { status: "inconclusive" as const };
  return {
    status: "documented" as const,
    value,
    observation: { sourceId: last.id, sourceRevision: last.revision, observedAt: last.takenAt },
  };
}

export function weightEvidence(
  records: readonly ClinicalRecord<"vitalSigns">[],
  now: number,
  day: string,
): PrescriptionClinicalEvidence["weight"] {
  const latest = latestUnambiguousVital(records, now, (record) => record.weightKg);
  if (latest.status !== "documented")
    return { valueKg: null, observation: null, status: latest.status };
  return {
    valueKg: latest.value,
    observation: latest.observation,
    // The product-specific minimum-weight check requires a weight in the current review date.
    status: clinicDate(latest.observation.observedAt) === day ? "same_day" : "previous_day",
  };
}

export function heightEvidence(records: readonly ClinicalRecord<"vitalSigns">[], now: number) {
  const latest = latestUnambiguousVital(records, now, (record) => record.heightCm);
  if (latest.status !== "documented")
    return { valueCm: null, observation: null, status: latest.status };
  return {
    valueCm: latest.value,
    observation: latest.observation,
    status: "documented" as const,
  };
}

export type ClinicalReviewKey = keyof NonNullable<Consultation["clinicalReview"]>;
export const positiveClinicalReviewLabels = {
  pregnancy: /^(?:gestante|gestacao|gravidez)(?: em curso| confirmada)?$/u,
  lactation: /^(?:lactante|amamentacao|lactacao)(?: em curso)?$/u,
  unstableCreatinine:
    /^(?:lesao renal aguda|creatinina instavel|aki|lra)(?: em curso| (?:kdigo|estagio) [123])?$/u,
  kidneyReplacementTherapy: /^(?:hemodialise|dialise(?: peritoneal)?|terapia renal substitutiva)$/u,
} satisfies Record<ClinicalReviewKey, RegExp>;

export function reviewedActiveSafetyLabels(
  entries: readonly {
    readonly category: string;
    readonly status: string;
    readonly onsetDate: string | null;
    readonly label: string;
  }[],
  day: string,
): string[] {
  return entries
    .filter(
      ({ category, status, onsetDate }) =>
        status === "active" &&
        (category === "problem" || category === "alert") &&
        (onsetDate === null || onsetDate <= day),
    )
    .toSorted((a, b) => a.category.localeCompare(b.category) || a.label.localeCompare(b.label))
    .map(({ label }) => normalizeMedicationSafetyText(label));
}

export function clinicalReviewStatus(
  encounter: Consultation | undefined,
  labels: readonly string[],
  currentDay: string,
  key: ClinicalReviewKey,
): PrescriptionClinicalEvidence["pregnancy"] {
  const affirmative = labels.some((label) => positiveClinicalReviewLabels[key].test(label));
  const reviewed =
    encounter?.consultationDate === currentDay ? encounter.clinicalReview?.[key] : undefined;
  if (affirmative) return reviewed === "absent" ? "conflicting" : "present";
  return reviewed === "present" || reviewed === "absent" ? reviewed : "unknown";
}

export function requireUnconflictedClinicalStreams(
  context: ClinicalContext,
  streamIds: readonly string[],
): void {
  // A divergent stream projects its common ancestor. Never review a prescription
  // against that older projection while a clinical alternative awaits reconciliation.
  if (streamIds.some((streamId) => context.vault.readStreamConflict(streamId)))
    throw new AppError(
      "Há versões clínicas divergentes aguardando revisão. Resolva os conflitos do prontuário antes de prescrever.",
      409,
    );
}

function statusReference(
  encounter: ClinicalRecord<"consultation"> | null,
  safetyRecords: readonly ClinicalRecord<"patientSafety">[],
  day: string,
  key: ClinicalReviewKey,
): EvidenceRef {
  const matches = safetyRecords
    .filter(
      ({ deleted, entity }) =>
        !deleted &&
        entity.status === "active" &&
        (entity.category === "problem" || entity.category === "alert") &&
        (entity.onsetDate === null || entity.onsetDate <= day) &&
        positiveClinicalReviewLabels[key].test(normalizeMedicationSafetyText(entity.label)),
    )
    .toSorted((a, b) => a.entityId.localeCompare(b.entityId));
  const reviewed =
    encounter?.entity.consultationDate === day &&
    encounter.entity.clinicalReview?.[key] !== undefined
      ? encounter
      : null;
  const first = matches[0];
  const checkedSources: [string, ...string[]] = [
    "Problemas e alertas ativos do paciente",
    "Revisão clínica do atendimento na data atual",
    ...matches.map(
      ({ entityId, revision }) => "patientSafety/" + entityId + "@" + revision.version,
    ),
    ...(reviewed ? ["consultation/" + reviewed.entityId + "@" + reviewed.revision.version] : []),
  ];
  return {
    sourceKind: "structured_chart",
    sourceId: first?.entityId ?? reviewed?.entityId ?? null,
    ...(first
      ? { observedAt: first.entity.updatedAt }
      : reviewed
        ? { observedAt: reviewed.entity.consultationDate }
        : {}),
    checkedSources,
  };
}

function attachClinicalReferences(
  alerts: readonly SafetyAlert[],
  clinicalEvidence: PrescriptionClinicalEvidence,
  patientId: string,
  patientRevision: number,
  encounter: ClinicalRecord<"consultation"> | null,
  safetyRecords: readonly ClinicalRecord<"patientSafety">[],
  latestCreatinine: TimedLab | null,
  day: string,
): SafetyAlert[] {
  const ageSource = "patient/" + patientId + "@" + patientRevision;
  const renal = clinicalEvidence.renal.observation;
  const weight = clinicalEvidence.weight.observation;
  return alerts.map((alert) => {
    let evidence: EvidenceRef | undefined;
    if (
      ["losartan_pregnancy", "losartan_pregnancy_unknown", "metamizole_pregnancy_review"].includes(
        alert.code,
      )
    )
      evidence = statusReference(encounter, safetyRecords, day, "pregnancy");
    else if (["losartan_lactation_review", "metamizole_lactation_review"].includes(alert.code))
      evidence = statusReference(encounter, safetyRecords, day, "lactation");
    else if (
      [
        "metformin_egfr",
        "renal_data_missing",
        "renal_measurement_review",
        "renal_follow_up_overdue",
      ].includes(alert.code)
    )
      evidence = {
        sourceKind: "lab_result",
        sourceId: renal?.sourceId ?? latestCreatinine?.id ?? null,
        ...(renal || latestCreatinine
          ? { observedAt: renal?.observedAt ?? latestCreatinine!.measuredAt }
          : {}),
        checkedSources: [
          "TFGe indexada e creatinina até a data atual",
          ...(renal ? ["labResult/" + renal.sourceId + "@" + renal.sourceRevision] : []),
          ...(latestCreatinine
            ? ["labResult/" + latestCreatinine.id + "@" + latestCreatinine.revision]
            : []),
        ],
      };
    else if (["presentation_age_review", "presentation_age_contraindicated"].includes(alert.code))
      evidence = {
        sourceKind: "structured_chart",
        sourceId: patientId,
        checkedSources: [ageSource + " — data de nascimento"],
      };
    else if (
      ["presentation_age_weight_review", "presentation_age_weight_contraindicated"].includes(
        alert.code,
      )
    )
      evidence = {
        sourceKind: weight ? "vital_sign" : "structured_chart",
        sourceId: weight?.sourceId ?? patientId,
        ...(weight && { observedAt: weight.observedAt }),
        checkedSources: [
          ageSource + " — data de nascimento",
          weight
            ? "vitalSigns/" + weight.sourceId + "@" + weight.sourceRevision
            : "Peso na data da revisão",
        ],
      };
    return evidence ? { ...alert, evidence } : alert;
  });
}

function revisionHeads<K extends ClinicalRecordKind>(records: readonly ClinicalRecord<K>[]) {
  return records
    .map(({ entityId, revision, deleted }) => ({ entityId, head: revision.head, deleted }))
    .toSorted((a, b) => a.entityId.localeCompare(b.entityId));
}

export function resolvePrescriptionSafety(
  context: ClinicalContext,
  patientId: string,
  medications: readonly PrescriptionMedication[],
  consultationId?: string | null,
  verifiedRenalEstimate = false,
): PrescriptionSafetyAssessment {
  return context.vault.readConsistently(() => {
    const patient = context.patient(patientId);
    const encounterRecord = consultationId ? context.require("consultation", consultationId) : null;
    const encounter = encounterRecord?.entity;
    if (encounter && encounter.patientId !== patientId)
      throw new AppError("O atendimento não pertence ao paciente informado.", 409);

    const now = context.now();
    const instant = Date.parse(now);
    const day = clinicDate(now);
    const ageMonths = completedMonths(patient.dateOfBirth, day);
    const chart = safetyChart(context, patientId);
    const safety = prescribingLists(chart);
    const safetyRecords = context.listIncludingDeleted("patientSafety", patientId);
    const summary = context.find("clinicalSummary", patientId);
    const labRecords = context.listIncludingDeleted("labResult", patientId);
    const vitalRecords = context.listIncludingDeleted("vitalSigns", patientId);
    const clinicalStreams = [
      patientId,
      ...(encounterRecord ? [encounterRecord.streamId] : []),
      ...(summary ? [summary.streamId] : []),
      ...safetyRecords.map(({ streamId }) => streamId),
      ...labRecords.map(({ streamId }) => streamId),
      ...vitalRecords.map(({ streamId }) => streamId),
    ];
    requireUnconflictedClinicalStreams(context, clinicalStreams);
    const labs = reviewedLabs(labRecords, instant);
    const { egfr, evidence: renal } = renalEvidence(labs, day);
    const labels = reviewedActiveSafetyLabels(chart.entries, day);

    const clinicalEvidence = {
      ageMonths,
      pregnancy: clinicalReviewStatus(encounter, labels, day, "pregnancy"),
      lactation: clinicalReviewStatus(encounter, labels, day, "lactation"),
      unstableCreatinine: clinicalReviewStatus(encounter, labels, day, "unstableCreatinine"),
      kidneyReplacementTherapy: clinicalReviewStatus(
        encounter,
        labels,
        day,
        "kidneyReplacementTherapy",
      ),
      renal,
      weight: weightEvidence(vitalRecords, instant, day),
    } satisfies PrescriptionClinicalEvidence;

    const encounterCutoff =
      verifiedRenalEstimate && encounter
        ? Math.min(instant, clinicDayBoundary(encounter.consultationDate, "end"))
        : -Infinity;
    const egfrNeedsReview =
      egfr == null &&
      labs.some(
        ({ analyte, latest }) =>
          ["egfr", "creatinine"].includes(normalizeLabAnalyte(analyte)) && latest > encounterCutoff,
      );

    // The protocol engine's encounter-cutoff estimate is not silently treated as current
    // indefinitely. If only creatinine was used, an older observation calls for new review.
    const estimateInput = mostRecentLab(labs, "creatinine", (lab) => lab.latest);
    const estimateInputDate =
      estimateInput &&
      (estimateInput.measuredAt.length === 10
        ? estimateInput.measuredAt
        : clinicDate(estimateInput.measuredAt));
    const estimateAge = estimateInputDate ? completedMonths(estimateInputDate, day) : null;
    const verifiedForCurrentReview =
      verifiedRenalEstimate && estimateAge !== null && estimateAge < 6;
    const assessment = assessCatalogPrescription(medications, {
      ...safety,
      ...(egfr != null && { egfrMlMin173m2: egfr }),
      egfrNeedsReview,
      verifiedRenalEstimate: verifiedForCurrentReview,
      clinicalEvidence,
    });
    const alerts = attachClinicalReferences(
      assessment.alerts,
      clinicalEvidence,
      patientId,
      patient.revision.version,
      encounterRecord,
      safetyRecords,
      estimateInput,
      day,
    );
    const evidence = {
      patientId,
      patientHead: patient.revision.head,
      consultationId: consultationId ?? null,
      safetyReviews: chart.reviews.map(({ category, revision, state, lastReview }) => ({
        category,
        revision,
        state,
        lastReview,
      })),
      summaryHead: summary?.revision.head ?? null,
      safetyHeads: revisionHeads(safetyRecords),
      labHeads: revisionHeads(labRecords),
      vitalHeads: revisionHeads(vitalRecords),
      // Eligibility can change when the clock passes a previously stored observation.
      // Bind the effective membership, without making every tick invalidate approval.
      effectiveLabRevisions: labs
        .map(({ id, revision }) => ({ id, revision }))
        .toSorted((a, b) => a.id.localeCompare(b.id)),
      effectiveVitalRevisions: vitalRecords
        .filter(({ deleted, entity }) => !deleted && Date.parse(entity.takenAt) <= instant)
        .map(({ entityId, revision }) => ({ id: entityId, revision: revision.version }))
        .toSorted((a, b) => a.id.localeCompare(b.id)),
      clinicalEvidence,
      verifiedRenalEstimate,
      verifiedForCurrentReview,
      egfrNeedsReview,
      resolvedLines: assessment.resolvedLines,
      coverage: assessment.coverage,
    };
    const evidenceRevision = context.intent({
      ...evidence,
      consultationHead: encounterRecord?.revision.head ?? null,
      alerts,
    });
    // Closing an encounter changes its revision without changing the reviewed clinical facts.
    // Retain strict provenance in the review, normalize only its lifecycle-sensitive reference
    // in the delivery digest; all clinical values and other evidence references remain bound.
    const deliveryAlerts = encounterRecord
      ? alerts.map((alert) =>
          alert.evidence
            ? {
                ...alert,
                evidence: {
                  ...alert.evidence,
                  ...(alert.evidence.checkedSources && {
                    checkedSources: alert.evidence.checkedSources.map((source) =>
                      source ===
                      "consultation/" +
                        encounterRecord.entityId +
                        "@" +
                        encounterRecord.revision.version
                        ? "consultation/" + encounterRecord.entityId
                        : source,
                    ),
                  }),
                },
              }
            : alert,
        )
      : alerts;
    const deliveryEvidenceRevision = context.intent({
      ...evidence,
      consultationSafety: encounter
        ? {
            consultationDate: encounter.consultationDate,
            clinicalReview: encounter.clinicalReview ?? null,
          }
        : null,
      alerts: deliveryAlerts,
    });
    return { ...assessment, alerts, clinicalEvidence, evidenceRevision, deliveryEvidenceRevision };
  });
}

/** Releases re-check the current chart without rewriting the immutable reviewed issue. */
export function requireCurrentPrescriptionSafety(
  context: ClinicalContext,
  prescription: Prescription,
): PrescriptionSafetyAssessment {
  const frozen = prescription.issue?.prescriptionSafety;
  if (!frozen) throw new AppError("Revise a receita antes de emitir uma nova via.", 409);
  const current = resolvePrescriptionSafety(
    context,
    prescription.patientId,
    prescription.medications,
    prescription.consultationId,
    prescription.issue?.issues.some(({ code }) => code === "renal_estimate") ?? false,
  );
  if (
    current.deliveryEvidenceRevision !== frozen.deliveryEvidenceRevision ||
    current.alerts.some(({ severity }) => severity === "blocking")
  )
    throw new AppError(
      "O contexto clínico da receita mudou. Revise novamente antes de emitir.",
      409,
    );
  return current;
}
