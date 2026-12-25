import { currentLabTimeline } from "./lab-readers";
import { clinicDayBoundary } from "@pluma/clinical-domain/clinic-calendar";
import { normalizeMedicationSafetyText } from "@pluma/clinical-domain/medication-safety";
import { EncounterId, PatientId } from "@pluma/contracts/primitives/ids";
import {
  listPatientLabTimeline,
  labAvailableAt,
  listPatientVitals,
  renalMeasurements,
} from "@pluma/projections/longitudinal";
import type { RxPatientContext } from "@pluma/rx-protocols";
import { AppError } from "@pluma/shared/errors";
import type { ClinicalContext } from "./context";
import { prescribingLists, safetyChart } from "./safety-chart";

export function encounterClinicalChart(context: ClinicalContext, id: string, active = true) {
  if (active) context.writePermission();
  const vault = context.vault;
  return vault.readConsistently(() => {
    const encounter = context.require("consultation", id).entity;
    const patient = context.patient(encounter.patientId);
    if (active && encounter.status !== "in_progress")
      throw new AppError("O atendimento já foi concluído.", 409);
    const timeline = currentLabTimeline(listPatientLabTimeline(vault, patient.id));
    const chart = safetyChart(context, patient.id);
    const vitals = listPatientVitals(vault, patient.id);
    const cutoff = Math.min(Date.now(), clinicDayBoundary(encounter.consultationDate, "end"));
    return {
      encounter,
      patient,
      prescribing: prescribingLists(chart),
      safetyLabels: chart.entries
        .filter(
          ({ category, status }) =>
            status === "active" && (category === "problem" || category === "alert"),
        )
        .toSorted((a, b) => a.category.localeCompare(b.category) || a.label.localeCompare(b.label))
        .map(({ label }) => normalizeMedicationSafetyText(label)),
      labs: timeline
        .filter((entry) => labAvailableAt(entry, cutoff))
        .map(({ lab, latest }) => ({ ...lab, latest })),
      vitals: vitals.filter(({ takenAt }) => Date.parse(takenAt) <= cutoff),
    };
  });
}

export function rxPatient({
  encounter,
  patient,
  prescribing,
  safetyLabels,
  labs,
  vitals,
}: ReturnType<typeof encounterClinicalChart>): RxPatientContext {
  const renal = renalMeasurements(labs, (lab) => lab.latest);
  const date = encounter.consultationDate;
  const ageYears =
    Number(date.slice(0, 4)) -
    Number(patient.dateOfBirth.slice(0, 4)) -
    Number(date.slice(5) < patient.dateOfBirth.slice(5));
  const weightKg = vitals.findLast((entry) => entry.weightKg != null)?.weightKg;
  const heightCm = vitals.findLast((entry) => entry.heightCm != null)?.heightCm;
  const sex = patient.sexGender;
  const reviewed = (
    key: keyof NonNullable<typeof encounter.clinicalReview>,
    affirmative: RegExp,
  ) => {
    if (safetyLabels.some((label) => affirmative.test(label))) return true;
    const status = encounter.clinicalReview?.[key];
    return status === "present" ? true : status === "absent" ? false : undefined;
  };
  const pregnant = reviewed(
    "pregnancy",
    /^(?:gestante|gestacao|gravidez)(?: em curso| confirmada)?$/u,
  );
  const lactating = reviewed("lactation", /^(?:lactante|amamentacao|lactacao)(?: em curso)?$/u);
  const unstableCreatinine = reviewed(
    "unstableCreatinine",
    /\b(?:lesao renal aguda|creatinina instavel|aki|lra)\b/u,
  );
  const kidneyReplacementTherapy = reviewed(
    "kidneyReplacementTherapy",
    /^(?:hemodialise|dialise(?: peritoneal)?|terapia renal substitutiva)$/u,
  );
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

export function prescriptionAmendmentPatientFromContext(
  context: ClinicalContext,
  encounterId: string,
) {
  return rxPatient(encounterClinicalChart(context, encounterId, false));
}
