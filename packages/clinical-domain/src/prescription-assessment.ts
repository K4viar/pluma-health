import type { PrescriptionMedication } from "@pluma/contracts/prescription";
import type {
  MedicationResolvedLine,
  PrescriptionClinicalEvidence,
} from "@pluma/contracts/rx/prescription-safety";
import type { SafetyAlert } from "@pluma/contracts/rx/proposal";
import {
  evaluateManualPrescriptionSafety,
  type MedicationSafetyContext,
} from "./medication-safety";
import { matchesDrugNames } from "./medication-classes";
import { valuesFor } from "./medication-interactions";
import { catalogIngredients } from "./medication-catalog-data";
import { medicationCoverage, resolveMedicationLines } from "./medication-catalog";

type Medication = MedicationSafetyContext["activeMedications"][number];
export type CatalogSafetyPatient = MedicationSafetyContext & {
  readonly clinicalEvidence: PrescriptionClinicalEvidence;
  readonly verifiedRenalEstimate?: boolean;
};

const renalReference = catalogIngredients.metformin.source.url;
const monitoringReference = "https://diabetesjournals.org/care/article/45/12/3075/147614";
const olderAdultsReference =
  "https://diabetesjournals.org/care/article/50/Supplement_1/S311/173026/13-Older-Adults-Standards-of-Care-in-Diabetes";

function enrichMedication(medication: Medication, line: MedicationResolvedLine): Medication {
  if (!line.ingredients.length) return medication;
  return {
    ...medication,
    verifiedIngredients: line.ingredients.map(({ dcb }) => dcb),
    ingredientsComplete: line.status === "presentation" || line.status === "ingredients",
  };
}

function enrichedMedications(
  medications: readonly Medication[],
  lines: readonly MedicationResolvedLine[],
) {
  return medications.flatMap((medication, index) => {
    const line = lines[index]!;
    if (line.status === "partial" && medication.name.includes("+")) {
      const parts = medication.name
        .split("+")
        .map((part) => ({ ...medication, name: part.trim() }))
        .filter(({ name }) => name);
      const resolved = resolveMedicationLines(
        parts.map(({ name, route }) => ({ medicationName: name, route: route ?? "" })),
      );
      return parts.map((part, partIndex) => enrichMedication(part, resolved[partIndex]!));
    }
    return [enrichMedication(medication, line)];
  });
}

function duplicateIngredients(
  proposed: readonly MedicationResolvedLine[],
  active: readonly MedicationResolvedLine[],
): SafetyAlert[] {
  const alerts: SafetyAlert[] = [];
  for (const [index, line] of proposed.entries()) {
    for (const ingredient of line.ingredients) {
      for (const other of proposed.slice(index + 1)) {
        if (!other.ingredients.some(({ ingredientId }) => ingredientId === ingredient.ingredientId))
          continue;
        alerts.push({
          code: "duplicate_ingredient",
          severity: "warning",
          message: `Possível duplicidade de ${ingredient.dcb} nas linhas ${line.lineIndex + 1} e ${other.lineIndex + 1}. Confira a exposição total, inclusive associações.`,
          reference: ingredient.source.url,
        });
      }
      for (const other of active) {
        if (!other.ingredients.some(({ ingredientId }) => ingredientId === ingredient.ingredientId))
          continue;
        alerts.push({
          code: "duplicate_active_ingredient",
          severity: "warning",
          message: `A linha ${line.lineIndex + 1} e a medicação ativa "${other.medicationName}" contêm ${ingredient.dcb}. Concilie a exposição antes de prescrever.`,
          reference: ingredient.source.url,
        });
      }
    }
  }
  return alerts;
}

function selectionAlerts(lines: readonly MedicationResolvedLine[]): SafetyAlert[] {
  const alerts: SafetyAlert[] = [];
  for (const line of lines) {
    if (line.reason === "stale_selection" || line.reason === "incompatible_selection") {
      alerts.push({
        code: "catalog_selection_invalid",
        severity: "blocking",
        message:
          line.reason === "stale_selection"
            ? `A apresentação selecionada na linha ${line.lineIndex + 1} não pertence à versão atual do catálogo. Selecione novamente.`
            : `A apresentação, o nome e a via da linha ${line.lineIndex + 1} são incompatíveis. Corrija a identificação antes de prescrever.`,
      });
    }
  }
  const unresolved = lines.filter(
    ({ reason, status }) =>
      (status === "unknown" || status === "partial") &&
      reason !== "stale_selection" &&
      reason !== "incompatible_selection",
  );
  if (unresolved.length)
    alerts.push({
      code: "catalog_coverage_incomplete",
      severity: "warning",
      message: `Cobertura incompleta do catálogo nas linhas ${unresolved.map(({ lineIndex }) => lineIndex + 1).join(", ")}. Confira a substância, a apresentação, a via e a bula; a falta de alertas não exclui riscos.`,
    });
  return alerts;
}

const isPresent = (status: PrescriptionClinicalEvidence["pregnancy"]) =>
  status === "present" || status === "conflicting";

function reproductiveAlerts(
  lines: readonly MedicationResolvedLine[],
  proposed: readonly Medication[],
  evidence: PrescriptionClinicalEvidence,
) {
  const alerts: SafetyAlert[] = [];
  const has = (id: string, names: readonly string[]) =>
    lines.some(({ ingredients }) => ingredients.some(({ ingredientId }) => ingredientId === id)) ||
    proposed.some((drug) => matchesDrugNames(valuesFor(drug), names));
  if (has("losartan", ["losartana"])) {
    if (isPresent(evidence.pregnancy))
      alerts.push({
        code: "losartan_pregnancy",
        severity: "blocking",
        reference: catalogIngredients.losartan.source.url,
        message:
          "Há gestação registrada ou dados gestacionais discordantes. Losartana não é recomendada no primeiro trimestre e é contraindicada no segundo e terceiro; confirme o contexto antes de emitir.",
      });
    else if (evidence.pregnancy === "unknown")
      alerts.push({
        code: "losartan_pregnancy_unknown",
        severity: "warning",
        reference: catalogIngredients.losartan.source.url,
        message:
          "Estado gestacional não confirmado. Revise a possibilidade de gestação antes de prescrever losartana.",
      });
    if (evidence.lactation !== "absent")
      alerts.push({
        code: "losartan_lactation_review",
        severity: "warning",
        reference: catalogIngredients.losartan.source.url,
        message: "Revise o estado de amamentação e a bula da losartana antes de emitir.",
      });
  }
  if (has("metamizole", ["dipirona"])) {
    if (evidence.pregnancy !== "absent")
      alerts.push({
        code: "metamizole_pregnancy_review",
        severity: "warning",
        reference: catalogIngredients.metamizole.source.url,
        message:
          "Dipirona exige revisão do estado gestacional e do trimestre conforme a bula da apresentação. O trimestre não está confirmado.",
      });
    if (evidence.lactation !== "absent")
      alerts.push({
        code: "metamizole_lactation_review",
        severity: "warning",
        reference: catalogIngredients.metamizole.source.url,
        message: "Dipirona exige revisão da amamentação e das precauções da bula da apresentação.",
      });
  }
  return alerts;
}

function pediatricAlerts(
  lines: readonly MedicationResolvedLine[],
  evidence: PrescriptionClinicalEvidence,
) {
  const alerts: SafetyAlert[] = [];
  const { ageMonths, weight } = evidence;
  for (const { presentation, lineIndex } of lines) {
    if (!presentation) continue;
    const { presentationId, source } = presentation;
    const alert = (code: string, severity: SafetyAlert["severity"], message: string) =>
      alerts.push({
        code,
        severity,
        reference: source.url,
        message: `Linha ${lineIndex + 1}: ${message}`,
      });
    if (["tylenol-tablet-500", "tylenol-tablet-750"].includes(presentationId)) {
      if (ageMonths !== null && ageMonths < 144)
        alert(
          "presentation_age_contraindicated",
          "blocking",
          "Tylenol em comprimidos de 500/750 mg é contraindicado pela bula abaixo de 12 anos.",
        );
      else if (ageMonths === null || ageMonths === 144)
        alert(
          "presentation_age_review",
          "warning",
          "Confira a idade e a faixa de uso dos comprimidos de Tylenol 500/750 mg na bula.",
        );
    }
    if (
      ["novalgina-tablet-500", "novalgina-tablet-1000"].includes(presentationId) &&
      (ageMonths === null || ageMonths < 180)
    )
      alert(
        "presentation_age_review",
        "warning",
        "Novalgina em comprimidos não é recomendada para menores de 15 anos; confirme idade e apresentação.",
      );
    if (presentationId === "novalgina-drops-500") {
      if (
        (ageMonths !== null && ageMonths < 3) ||
        (weight.status === "same_day" && weight.valueKg !== null && weight.valueKg < 5)
      )
        alert(
          "presentation_age_weight_contraindicated",
          "blocking",
          "Novalgina gotas é contraindicada pela bula abaixo de 3 meses ou de 5 kg.",
        );
      else if (ageMonths === null || weight.status !== "same_day")
        alert(
          "presentation_age_weight_review",
          "warning",
          "Confira idade e peso atual antes de prescrever Novalgina gotas. O peso não foi confirmado nesta data.",
        );
    }
  }
  return alerts;
}

function renalAlerts(metformin: boolean, patient: CatalogSafetyPatient): SafetyAlert[] {
  if (!metformin) return [];
  const {
    clinicalEvidence: { renal, unstableCreatinine, kidneyReplacementTherapy, ageMonths },
    egfrNeedsReview,
    verifiedRenalEstimate,
  } = patient;
  const alerts: SafetyAlert[] = [];
  if (isPresent(unstableCreatinine) || isPresent(kidneyReplacementTherapy))
    alerts.push({
      code: "renal_context_unreliable",
      severity: "blocking",
      reference: renalReference,
      message:
        "Há registro ou discordância sobre creatinina instável ou terapia renal substitutiva. Não utilize a TFGe isolada para decidir sobre metformina; revise a condição renal.",
    });
  if (renal.status !== "documented" && !egfrNeedsReview && !verifiedRenalEstimate)
    alerts.push({
      code: "renal_measurement_review",
      severity: "warning",
      reference: renalReference,
      message:
        "Não há TFGe indexada documentada e interpretável para a revisão atual. Confira a função renal antes de emitir metformina.",
    });
  if (renal.followUp === "overdue")
    alerts.push({
      code: "renal_follow_up_overdue",
      severity: "warning",
      reference:
        ageMonths !== null && ageMonths >= 780 && renal.value !== null && renal.value < 60
          ? olderAdultsReference
          : monitoringReference,
      message:
        "Foi atingido o intervalo de seguimento da função renal. Revise a atualidade da TFGe para metformina; o intervalo indicado não é prazo de validade do exame.",
      ...(renal.observation && {
        evidence: {
          sourceKind: "lab_result" as const,
          sourceId: renal.observation.sourceId,
          observedAt: renal.observation.observedAt,
        },
      }),
    });
  return alerts;
}

export function enrichPrescribingContext(patient: MedicationSafetyContext) {
  const activeLines = resolveMedicationLines(
    patient.activeMedications.map(({ name, route }) => ({
      medicationName: name,
      route: route ?? "",
    })),
  );
  const activeAllergies = patient.activeAllergies.flatMap((allergy) => {
    const line = resolveMedicationLines([{ medicationName: allergy.substance, route: "" }])[0]!;
    return [allergy, ...line.ingredients.map(({ dcb }) => ({ ...allergy, normalizedDcb: dcb }))];
  });
  return {
    activeAllergies: [
      ...new Map(activeAllergies.map((allergy) => [JSON.stringify(allergy), allergy])).values(),
    ],
    activeMedications: enrichedMedications(patient.activeMedications, activeLines),
    requiresSafetyReview: patient.requiresSafetyReview ?? false,
  };
}

export function assessCatalogPrescription(
  medications: readonly PrescriptionMedication[],
  patient: CatalogSafetyPatient,
) {
  const resolvedLines = resolveMedicationLines(medications);
  const proposed = medications.map(({ medicationName, route }) => ({
    name: medicationName,
    route,
  }));
  const active = patient.activeMedications.map(({ name, route }) => ({
    medicationName: name,
    route: route ?? "",
  }));
  const activeLines = resolveMedicationLines(active);
  const enriched = enrichedMedications(proposed, resolvedLines);
  const metformin = enriched.some((drug) =>
    matchesDrugNames(valuesFor(drug), ["metformina", "glifage"]),
  );
  const alerts = [
    ...selectionAlerts(resolvedLines),
    ...evaluateManualPrescriptionSafety(enriched, {
      ...patient,
      ...enrichPrescribingContext(patient),
    }),
    ...duplicateIngredients(resolvedLines, activeLines),
    ...reproductiveAlerts(resolvedLines, enriched, patient.clinicalEvidence),
    ...pediatricAlerts(resolvedLines, patient.clinicalEvidence),
    ...renalAlerts(metformin, patient),
  ];
  return {
    resolvedLines,
    alerts: [...new Map(alerts.map((alert) => [`${alert.code}:${alert.message}`, alert])).values()],
    coverage: medicationCoverage(resolvedLines),
  };
}
