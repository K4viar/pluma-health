import { currentLabTimeline } from "./lab-readers";
import { clinicDate, clinicDayBoundary } from "@pluma/clinical-domain/clinic-calendar";
import { EncounterId, PatientId } from "@pluma/contracts/primitives/ids";
import {
  listPatientLabTimeline,
  labAvailableAt,
  renalMeasurements,
} from "@pluma/projections/longitudinal";
import type { RxPatientContext } from "@pluma/rx-protocols";
import { AppError } from "@pluma/shared/errors";
import type { ClinicalContext } from "./context";
import {
  clinicalReviewStatus,
  latestUnambiguousHeightCm,
  requireUnconflictedClinicalStreams,
  reviewedActiveSafetyLabels,
  weightEvidence,
  type ClinicalReviewKey,
} from "./prescription-safety";
import { prescribingLists, safetyChart } from "./safety-chart";

export function encounterClinicalChart(context: ClinicalContext, id: string, active = true) {
  if (active) context.writePermission();
  const vault = context.vault;
  return vault.readConsistently(() => {
    const encounterRecord = context.require("consultation", id);
    const encounter = encounterRecord.entity;
    const patient = context.patient(encounter.patientId);
    if (active && encounter.status !== "in_progress")
      throw new AppError("O atendimento já foi concluído.", 409);
    const timeline = currentLabTimeline(listPatientLabTimeline(vault, patient.id));
    const summary = context.find("clinicalSummary", patient.id);
    const safetyRecords = context.listIncludingDeleted("patientSafety", patient.id);
    const vitalRecords = context.listIncludingDeleted("vitalSigns", patient.id);
    requireUnconflictedClinicalStreams(context, [
      patient.id,
      encounterRecord.streamId,
      ...(summary ? [summary.streamId] : []),
      ...safetyRecords.map(({ streamId }) => streamId),
      ...vitalRecords.map(({ streamId }) => streamId),
    ]);
    const chart = safetyChart(context, patient.id, { summaryRecord: summary, safetyRecords });
    const cutoff = Math.min(Date.now(), clinicDayBoundary(encounter.consultationDate, "end"));
    const reviewDay = encounter.consultationDate;
    return {
      encounter,
      patient,
      prescribing: prescribingLists(chart),
      safetyLabels: reviewedActiveSafetyLabels(chart.entries, reviewDay),
      labs: timeline
        .filter((entry) => labAvailableAt(entry, cutoff))
        .map(({ lab, latest }) => ({ ...lab, latest })),
      vitals: vitalRecords
        .filter(({ deleted, entity }) => !deleted && Date.parse(entity.takenAt) <= cutoff)
        .map(({ entity }) => entity)
        .toSorted(
          (a, b) => a.takenAt.localeCompare(b.takenAt) || a.createdAt.localeCompare(b.createdAt),
        ),
      weightKg: weightEvidence(vitalRecords, cutoff, clinicDate(new Date(cutoff).toISOString()))
        .valueKg,
      heightCm: latestUnambiguousHeightCm(vitalRecords, cutoff),
    };
  });
}

export function rxPatient({
  encounter,
  patient,
  prescribing,
  safetyLabels,
  labs,
  weightKg,
  heightCm,
}: ReturnType<typeof encounterClinicalChart>): RxPatientContext {
  const renal = renalMeasurements(labs, (lab) => lab.latest);
  const date = encounter.consultationDate;
  const ageYears =
    Number(date.slice(0, 4)) -
    Number(patient.dateOfBirth.slice(0, 4)) -
    Number(date.slice(5) < patient.dateOfBirth.slice(5));
  const sex = patient.sexGender;
  const reviewed = (key: ClinicalReviewKey) => {
    const status = clinicalReviewStatus(encounter, safetyLabels, date, key);
    return status === "present" || status === "conflicting"
      ? true
      : status === "absent"
        ? false
        : undefined;
  };
  const pregnant = reviewed("pregnancy");
  const lactating = reviewed("lactation");
  const unstableCreatinine = reviewed("unstableCreatinine");
  const kidneyReplacementTherapy = reviewed("kidneyReplacementTherapy");
  return {
    patientId: PatientId.make(patient.id),
    encounterId: EncounterId.make(encounter.id),
    ...(ageYears >= 0 && { ageYears }),
    ...((sex === "female" || sex === "male") && { sex }),
    ...(weightKg != null && { weightKg }),
    ...(heightCm != null && { heightCm }),
    ...(pregnant !== undefined && { pregnant }),
    ...(lactating !== undefined && { lactating }),
    ...(unstableCreatinine !== undefined && { unstableCreatinine }),
    ...(kidneyReplacementTherapy !== undefined && { kidneyReplacementTherapy }),
    ...(renal.serumCreatinineMgDl !== undefined && {
      serumCreatinineMgDl: renal.serumCreatinineMgDl,
    }),
    ...(renal.egfrMlMin173m2 !== undefined && { egfrMlMin173m2: renal.egfrMlMin173m2 }),
    ...(renal.creatinineClearanceMlMin !== undefined && {
      creatinineClearanceMlMin: renal.creatinineClearanceMlMin,
    }),
    ...(renal.absoluteGfrMlMin !== undefined && { absoluteGfrMlMin: renal.absoluteGfrMlMin }),
    ...prescribing,
  };
}

export function patientRegistrationEvidence(chart: ReturnType<typeof encounterClinicalChart>) {
  const rx = rxPatient(chart);
  const lines: string[] = [];
  if (rx.ageYears !== undefined) lines.push(`Idade: ${rx.ageYears} anos`);
  if (rx.sex === "female") lines.push("Sexo: feminino");
  else if (rx.sex === "male") lines.push("Sexo: masculino");
  if (rx.pregnant !== undefined) lines.push(`Gestante: ${rx.pregnant ? "sim" : "não"}`);
  if (rx.lactating !== undefined) lines.push(`Lactante: ${rx.lactating ? "sim" : "não"}`);
  if (rx.unstableCreatinine !== undefined)
    lines.push(`Creatinina instável: ${rx.unstableCreatinine ? "sim" : "não"}`);
  if (rx.kidneyReplacementTherapy !== undefined)
    lines.push(`Terapia renal substitutiva: ${rx.kidneyReplacementTherapy ? "sim" : "não"}`);

  const currentVital = chart.vitals.findLast(
    (entry) => entry.consultationId === chart.encounter.id,
  );
  const priorAnthropometrics: {
    readonly id: string;
    readonly takenAt: string;
    readonly text: string;
  }[] = [];
  if (currentVital?.weightKg == null) {
    const priorWeight = chart.vitals.findLast((entry) => entry.weightKg != null);
    if (priorWeight?.weightKg != null) {
      priorAnthropometrics.push({
        id: priorWeight.id,
        takenAt: priorWeight.takenAt,
        text: `Peso: ${priorWeight.weightKg} kg`,
      });
    }
  }
  if (currentVital?.heightCm == null) {
    const priorHeight = chart.vitals.findLast((entry) => entry.heightCm != null);
    if (priorHeight?.heightCm != null) {
      const sameEntry = priorAnthropometrics.find((entry) => entry.id === priorHeight.id);
      if (sameEntry) {
        priorAnthropometrics[priorAnthropometrics.indexOf(sameEntry)] = {
          ...sameEntry,
          text: `${sameEntry.text}\nAltura: ${priorHeight.heightCm} cm`,
        };
      } else {
        priorAnthropometrics.push({
          id: priorHeight.id,
          takenAt: priorHeight.takenAt,
          text: `Altura: ${priorHeight.heightCm} cm`,
        });
      }
    }
  }
  return {
    demographicsText: lines.join("\n"),
    priorAnthropometrics,
  };
}

export function prescriptionAmendmentPatientFromContext(
  context: ClinicalContext,
  encounterId: string,
) {
  return rxPatient(encounterClinicalChart(context, encounterId, false));
}
