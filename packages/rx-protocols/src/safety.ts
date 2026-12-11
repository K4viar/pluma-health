import {
  evaluateMedicationSafety,
  evaluatePrescriptionInteractions,
  normalizeMedicationSafetyText,
  type MedicationSafetyContext,
} from "@pluma/clinical-domain/medication-safety";
import type { PrescriptionProposal, SafetyAlert } from "@pluma/contracts/rx/proposal";
import type { Drug } from "./catalog";

export interface RxPatientContext extends MedicationSafetyContext {
  readonly patientId: PrescriptionProposal["patientId"];
  readonly encounterId: PrescriptionProposal["encounterId"];
  readonly ageYears?: number;
  readonly weightKg?: number;
  readonly serumCreatinineMgDl?: number;
  readonly unstableCreatinine?: boolean;
  readonly kidneyReplacementTherapy?: boolean;
  readonly heightCm?: number;
  readonly creatinineClearanceMlMin?: number | null;
  readonly absoluteGfrMlMin?: number | null;
}

export { normalizeMedicationSafetyText as normalize };

export function medicationSafety(drug: Drug, patient: RxPatientContext): readonly SafetyAlert[] {
  const alerts = [...evaluateMedicationSafety(drug, patient)];
  const { sex, ageYears, pregnant, lactating } = patient;
  const { dcb } = drug.regimen;
  if (
    sex === "female" &&
    ageYears !== undefined &&
    ageYears >= 12 &&
    ageYears <= 55 &&
    pregnant === undefined &&
    (drug.pregnancy === "block" || drug.renalRules.length > 0)
  )
    alerts.push({
      code: "confirm_pregnancy_status",
      severity: "warning",
      message: `Confirme a ausência de gestação antes de prescrever ${dcb}.`,
    });
  if (lactating === undefined && drug.lactation === "block")
    alerts.push({
      code: "confirm_lactation_status",
      severity: "warning",
      message: `Confirme o estado de amamentação antes de prescrever ${dcb}.`,
    });
  return alerts;
}

export function protocolInteractions(drugs: readonly Drug[], patient: RxPatientContext) {
  return evaluatePrescriptionInteractions(
    drugs.map(({ regimen, drugClass }) => ({
      name: regimen.dcb,
      drugClass,
      route: regimen.route,
    })),
    patient,
  );
}
