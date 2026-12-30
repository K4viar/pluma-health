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
  heightEvidence,
  requireUnconflictedClinicalStreams,
  reviewedActiveSafetyLabels,
  weightEvidence,
  type ClinicalReviewKey,
} from "./prescription-safety";
import { prescribingLists, safetyChart } from "./safety-chart";

function patientAgeYears(consultationDate: string, dateOfBirth: string) {
  return (
    Number(consultationDate.slice(0, 4)) -
    Number(dateOfBirth.slice(0, 4)) -
    Number(consultationDate.slice(5) < dateOfBirth.slice(5))
  );
}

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
    const weight = weightEvidence(vitalRecords, cutoff, clinicDate(new Date(cutoff).toISOString()));
    const height = heightEvidence(vitalRecords, cutoff);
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
          (a, b) =>
            Date.parse(a.takenAt) - Date.parse(b.takenAt) ||
            a.createdAt.localeCompare(b.createdAt) ||
            a.id.localeCompare(b.id),
        ),
      weight,
      height,
      weightKg: weight.valueKg,
      heightCm: height.valueCm,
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
  const ageYears = patientAgeYears(date, patient.dateOfBirth);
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
  const date = chart.encounter.consultationDate;
  const ageYears = patientAgeYears(date, chart.patient.dateOfBirth);
  const sex = chart.patient.sexGender;
  const lines: string[] = [];
  if (ageYears >= 0) lines.push(`Idade: ${ageYears} anos`);
  if (sex === "female") lines.push("Sexo: feminino");
  else if (sex === "male") lines.push("Sexo: masculino");
  const statusLine = (key: ClinicalReviewKey, label: string) => {
    const status = clinicalReviewStatus(chart.encounter, chart.safetyLabels, date, key);
    if (status === "present") lines.push(`${label}: sim`);
    else if (status === "absent") lines.push(`${label}: não`);
  };
  statusLine("pregnancy", "Gestante");
  statusLine("lactation", "Lactante");
  statusLine("unstableCreatinine", "Creatinina instável");
  statusLine("kidneyReplacementTherapy", "Terapia renal substitutiva");

  const currentVital = chart.vitals.findLast(
    (entry) => entry.consultationId === chart.encounter.id,
  );
  const priorAnthropometrics: {
    readonly id: string;
    readonly takenAt: string;
    readonly text: string;
  }[] = [];
  if (
    chart.weight.valueKg !== null &&
    chart.weight.observation !== null &&
    chart.weight.observation.sourceId !== currentVital?.id
  ) {
    priorAnthropometrics.push({
      id: chart.weight.observation.sourceId,
      takenAt: chart.weight.observation.observedAt,
      text: `Peso: ${chart.weight.valueKg} kg`,
    });
  }
  if (
    chart.height.valueCm !== null &&
    chart.height.observation !== null &&
    chart.height.observation.sourceId !== currentVital?.id
  ) {
    const sameEntry = priorAnthropometrics.find(
      (entry) => entry.id === chart.height.observation?.sourceId,
    );
    if (sameEntry) {
      priorAnthropometrics[priorAnthropometrics.indexOf(sameEntry)] = {
        ...sameEntry,
        text: `${sameEntry.text}\nAltura: ${chart.height.valueCm} cm`,
      };
    } else {
      priorAnthropometrics.push({
        id: chart.height.observation.sourceId,
        takenAt: chart.height.observation.observedAt,
        text: `Altura: ${chart.height.valueCm} cm`,
      });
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
