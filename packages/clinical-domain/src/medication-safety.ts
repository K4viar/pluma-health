import type { SafetyAlert } from "@pluma/contracts/rx/proposal";

import {
  groupMatches,
  groups,
  sharedIngredient,
  matchesDrugNames,
  normalizeDrugName,
} from "./medication-classes";
import { evaluatePrescriptionInteractions, valuesFor } from "./medication-interactions";

export {
  normalizeDrugName,
  sharedIngredient,
  normalizeMedicationSafetyText,
} from "./medication-classes";
export { evaluatePrescriptionInteractions } from "./medication-interactions";

const betaLactamReference = "https://www.cdc.gov/std/treatment-guidelines/penicillin-allergy.htm";

export interface MedicationSafetyDrug {
  readonly regimen: { readonly dcb: string };
  readonly drugClass: string;
  readonly activeIngredients: readonly string[];
  readonly pregnancy?: "block" | "review";
  readonly lactation?: "block" | "review";
}

export interface MedicationSafetyContext {
  readonly requiresSafetyReview?: boolean;
  readonly egfrMlMin173m2?: number | null;
  readonly egfrNeedsReview?: boolean;
  readonly sex?: "female" | "male";
  readonly pregnant?: boolean;
  readonly lactating?: boolean;
  readonly activeAllergies: ReadonlyArray<{
    readonly substance: string;
    readonly normalizedDcb?: string;
    readonly drugClass?: string;
    readonly severity?: string;
  }>;
  readonly activeMedications: ReadonlyArray<{
    readonly name: string;
    readonly dcb?: string;
    readonly drugClass?: string;
    readonly route?: string;
    readonly verifiedIngredients?: readonly string[];
    readonly ingredientsComplete?: boolean;
  }>;
}

function ingredientsMatch(drug: MedicationSafetyDrug, values: readonly string[]): boolean {
  return matchesDrugNames(values, drug.activeIngredients.map(normalizeDrugName));
}

function crossReacts(drugClass: string, values: readonly string[]): boolean {
  if (drugClass === "penicilina" || drugClass === "cefalosporina") {
    return (
      groupMatches(values, "penicilina") ||
      groupMatches(values, "cefalosporina") ||
      groupMatches(values, "betalactamico")
    );
  }
  return (
    groupMatches(values, drugClass) ||
    (drugClass === "aine" && groupMatches(values, "pirazolona")) ||
    (drugClass === "pirazolona" && groupMatches(values, "aine"))
  );
}

export function evaluateMedicationSafety(
  drug: MedicationSafetyDrug,
  patient: MedicationSafetyContext,
): readonly SafetyAlert[] {
  const alerts: SafetyAlert[] = [];
  const dcb = drug.regimen.dcb;
  const drugClass = normalizeDrugName(drug.drugClass);
  const allergy = patient.activeAllergies.map(
    ({ substance, normalizedDcb, drugClass: drugClassLocal }) =>
      [substance, normalizedDcb ?? "", drugClassLocal ?? ""].map(normalizeDrugName),
  );
  if (allergy.some((values) => ingredientsMatch(drug, values))) {
    alerts.push({
      code: "allergy",
      severity: "blocking",
      message: `Alergia ativa a ${dcb} ou a um de seus componentes.`,
    });
  } else if (allergy.some((values) => crossReacts(drugClass, values))) {
    alerts.push({
      code: "cross_reactive_allergy",
      severity: "blocking",
      message: `Possível reação cruzada com ${dcb}. Revisar o histórico de alergias.`,
      ...(["penicilina", "cefalosporina"].includes(drugClass) && {
        reference: betaLactamReference,
      }),
    });
  }

  const active = patient.activeMedications.map(
    ({ name, dcb: dcbLocal, drugClass: drugClassLocal2, verifiedIngredients }) =>
      [name, dcbLocal ?? "", drugClassLocal2 ?? "", ...(verifiedIngredients ?? [])].map(
        normalizeDrugName,
      ),
  );
  if (
    active.some(
      (values) =>
        ingredientsMatch(drug, values) ||
        groupMatches(values, drugClass) ||
        (drugClass === "bra" && groupMatches(values, "ieca")),
    )
  ) {
    alerts.push({
      code: "duplicate_therapy",
      severity: "blocking",
      message: `Possível duplicidade ou sobreposição terapêutica com ${dcb}. Conciliar a medicação ativa.`,
    });
  }
  if (patient.pregnant === true && drug.pregnancy) {
    alerts.push({
      code: "pregnancy",
      severity: drug.pregnancy === "block" ? "blocking" : "warning",
      message: `A gestação exige revisão de ${dcb} conforme o protocolo obstétrico.`,
    });
  }
  if (patient.lactating === true && drug.lactation) {
    alerts.push({
      code: "lactation",
      severity: drug.lactation === "block" ? "blocking" : "warning",
      message: `A amamentação exige revisão de ${dcb}.`,
    });
  }
  if (patient.pregnant === undefined && drug.pregnancy === "block") {
    alerts.push({
      code: "pregnancy_status_missing",
      severity: "blocking",
      message: `Verificar possibilidade de gestação antes de prescrever ${dcb}.`,
    });
  }

  return alerts;
}

export function evaluateManualPrescriptionSafety(
  proposed: MedicationSafetyContext["activeMedications"],
  patient: MedicationSafetyContext,
): readonly SafetyAlert[] {
  const allergyOnly = { ...patient, activeMedications: [] };
  const allergies = proposed.flatMap((drug) => {
    const values = valuesFor(drug);
    const direct = patient.activeAllergies.some(({ substance, normalizedDcb }) =>
      sharedIngredient(
        [drug.name, drug.dcb ?? "", ...(drug.verifiedIngredients ?? [])].map(normalizeDrugName),
        [substance, normalizedDcb ?? ""].map(normalizeDrugName),
      ),
    );
    if (direct)
      return [
        {
          code: "allergy",
          severity: "blocking" as const,
          message: `Alergia ativa a ${drug.name} ou a um de seus componentes.`,
        },
      ];
    const betaLactams = (["penicilina", "cefalosporina"] as const).filter((group) =>
      groupMatches(values, group),
    );
    if (betaLactams.length) {
      return betaLactams.flatMap((drugClass) =>
        evaluateMedicationSafety(
          {
            regimen: { dcb: drug.name },
            drugClass,
            activeIngredients: groups[drugClass].filter((name) => matchesDrugNames(values, [name])),
          },
          allergyOnly,
        ),
      );
    }
    const name = normalizeDrugName(drug.name);
    return patient.activeAllergies.flatMap(({ substance }) => {
      const allergen = normalizeDrugName(substance);
      return allergen && (name.includes(allergen) || allergen.includes(name))
        ? [
            {
              code: "manual_allergy_review",
              severity: "warning" as const,
              message: `Alergia ativa registrada para ${substance}. Conferir antes de prescrever ${drug.name}.`,
            },
          ]
        : [];
    });
  });
  return [
    ...new Map(
      [...allergies, ...evaluatePrescriptionInteractions(proposed, patient)].map((alert) => [
        `${alert.code}:${alert.message}`,
        alert,
      ]),
    ).values(),
  ];
}
