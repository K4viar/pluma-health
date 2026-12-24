import { Schema } from "effect";
import {
  regimeAssessmentSchema,
  type PrescriptionDeliveryDecision,
  type PrescriptionDeliveryOperation,
  type RegimeAssessment,
  type RegimeItem,
  type RxRegime,
} from "@pluma/contracts/rx/regime";
import { isoDateTimeSchema } from "@pluma/contracts/shared";
import { clinicDate } from "./clinic-calendar";

export const prescriptionRegimePolicyVersion = "br-2026-12-24.v1";
export const officialSncrCapability = {
  kind: "disabled",
  reason: "Integração oficial ao SNCR não habilitada.",
} as const;
export const sncrTransitionEnd = "2027-03-03";

const controlledSource =
  "https://anvisalegis.datalegis.net/action/UrlPublicasAction.php?acao=abrirAtoPublico&cod_menu=9434&cod_modulo=310&num_ato=00001052&seq_ato=000&sgl_orgao=RDC%2FDC%2FANVISA%2FMS&sgl_tipo=RDC&vlr_ano=2026";
const retentionSource =
  "https://anvisalegis.datalegis.net/action/UrlPublicasAction.php?acao=abrirAtoPublico&cod_menu=9434&cod_modulo=310&num_ato=00000360&seq_ato=000&sgl_orgao=DC%2FANVISA%2FMS&sgl_tipo=INM&vlr_ano=2025";

export const electronicPrescriptionModels =
  "https://www.gov.br/anvisa/pt-br/assuntos/medicamentos/controlados/sncr/receituario-eletronico";
export const physicalPrescriptionModels =
  "https://www.gov.br/anvisa/pt-br/assuntos/medicamentos/controlados/sncr/receituario-fisico";

type Rule = { readonly regime: RxRegime; readonly sourceRef: string };
const ordinary = {
  regime: "ordinary",
  sourceRef: `Conferência de identidade nas listas vigentes, RDC 1.052/2026 e IN 360/2025: ${controlledSource} ; ${retentionSource}`,
} satisfies Rule;

const oralRules: Readonly<Record<string, Rule>> = {
  metformin: ordinary,
  losartan: ordinary,
  hydrochlorothiazide: ordinary,
  metamizole: ordinary,
  paracetamol: ordinary,
  caffeine: ordinary,
  warfarin: ordinary,
  simvastatin: ordinary,
  omeprazole: ordinary,
  aspirin: ordinary,
  amoxicillin: {
    regime: "RET",
    sourceRef: `IN 360/2025, art. 1º, item 7: ${retentionSource}`,
  },
  "clavulanic-acid": {
    regime: "RET",
    sourceRef: `IN 360/2025, art. 1º, item 1: ${retentionSource}`,
  },
  methylphenidate: {
    regime: "NRA",
    sourceRef: `RDC 1.052/2026, lista A3, item 12: ${controlledSource}`,
  },
  clonazepam: {
    regime: "NRB",
    sourceRef: `RDC 1.052/2026, lista B1, item 21: ${controlledSource}`,
  },
  sibutramine: {
    regime: "NRB2",
    sourceRef: `RDC 1.052/2026, lista B2, item 8: ${controlledSource}`,
  },
  sertraline: {
    regime: "RCE",
    sourceRef: `RDC 1.052/2026, lista C1, item 181: ${controlledSource}`,
  },
  isotretinoin: {
    regime: "NRR",
    sourceRef: `RDC 1.052/2026, lista C2, item 4 e adendo 2 (uso sistêmico): ${controlledSource}`,
  },
  thalidomide: {
    regime: "NRT",
    sourceRef: `RDC 1.052/2026, lista C3, item 1: ${controlledSource}`,
  },
};

export type RegimeResolvedLine = {
  readonly lineIndex: number;
  readonly medicationName: string;
  readonly status: "presentation" | "ingredients" | "partial" | "unknown";
  readonly ingredients: readonly { readonly ingredientId: string }[];
  readonly normalizedRoute: string | null;
  readonly presentation: {
    readonly presentationId: string;
    readonly catalogVersion: string;
  } | null;
  readonly reason?: string;
};

function classify(line: RegimeResolvedLine): RegimeItem {
  const row = { lineIndex: line.lineIndex, medicationName: line.medicationName };
  if (line.status !== "presentation" && line.status !== "ingredients")
    return {
      ...row,
      status: "unresolved",
      reason:
        line.reason === "stale_selection"
          ? "staleEvidence"
          : line.reason === "incompatible_selection"
            ? "incompatible"
            : line.reason === "ambiguous"
              ? "ambiguous"
              : "unknown",
    };
  if (line.status === "presentation" && !line.presentation)
    return { ...row, status: "unresolved", reason: "incompatible" };
  const ids = [...new Set(line.ingredients.map(({ ingredientId }) => ingredientId))].toSorted();
  const rules = ids.map((id) =>
    line.normalizedRoute === "oral" && Object.hasOwn(oralRules, id)
      ? oralRules[id]
      : line.normalizedRoute === "inhalation" && id === "salbutamol"
        ? ordinary
        : undefined,
  );
  const first = rules[0];
  if (!first || !rules.every((rule) => rule?.regime === first.regime))
    return {
      ...row,
      status: "unresolved",
      reason: rules.every(Boolean) ? "incompatible" : "unknown",
    };
  return {
    ...row,
    status: "verified",
    regime: first.regime,
    presentationIdentity: line.presentation
      ? `${line.presentation.catalogVersion}:${line.presentation.presentationId}`
      : `ingredients:${ids.join("+")}:${line.normalizedRoute}`,
    sourceVersion: prescriptionRegimePolicyVersion,
    sourceRef: [...new Set(rules.flatMap((rule) => (rule ? [rule.sourceRef] : [])))].join(" | "),
  };
}

// Only a hub-resolved identity enters here; patient-facing text alone is not classification.
export function assessPrescriptionRegime(lines: readonly RegimeResolvedLine[]): RegimeAssessment {
  const policyVersion = prescriptionRegimePolicyVersion;
  const items = lines.map(classify);
  if (items.length === 0) throw new Error("Nenhum medicamento para classificar.");
  const verified = items.filter((item) => item.status === "verified");
  if (verified.length !== items.length) return { kind: "needs_review", policyVersion, items };
  const regime = verified[0]!.regime;
  return verified.every((item) => item.regime === regime) &&
    (regime === "ordinary" || regime === "RCE" || regime === "RET" || verified.length === 1)
    ? { kind: "single", regime, policyVersion, items: verified }
    : { kind: "split_required", policyVersion, items: verified };
}

export function prescriptionDeliveryDecision(
  assessment: RegimeAssessment | undefined,
  operation: PrescriptionDeliveryOperation,
  issuedAt: string,
): PrescriptionDeliveryDecision {
  const base = { operation, policyVersion: prescriptionRegimePolicyVersion };
  if (!Schema.is(isoDateTimeSchema)(issuedAt))
    return {
      ...base,
      status: "blocked",
      code: "invalid_issue_date",
      sncrNumberRequirement: "unknown",
      guidance: "Data de emissão inválida. Confira a data do atendimento.",
    };
  const classified =
    assessment &&
    Schema.is(regimeAssessmentSchema)(assessment) &&
    assessment.policyVersion === prescriptionRegimePolicyVersion &&
    assessment.items.every(
      (item) =>
        item.status === "unresolved" || item.sourceVersion === prescriptionRegimePolicyVersion,
    )
      ? assessment
      : undefined;
  const regime = classified?.kind === "single" ? classified.regime : undefined;
  const sncrNumberRequirement =
    regime === undefined
      ? "unknown"
      : regime === "ordinary" ||
          operation === "internal_record" ||
          (operation === "paper" && (regime === "RCE" || regime === "RET"))
        ? "not_required"
        : (regime === "RET" || regime === "RCE") && clinicDate(issuedAt) <= sncrTransitionEnd
          ? "transition"
          : "required";
  if (operation === "internal_record")
    return {
      ...base,
      status: "allowed",
      sncrNumberRequirement,
      guidance: "Registro clínico interno. Não é um receituário para dispensação.",
    };
  if (!classified || classified.kind === "needs_review")
    return {
      ...base,
      status: "blocked",
      code: "classification_required",
      sncrNumberRequirement,
      guidance:
        "O regime de todos os medicamentos precisa ser conferido. Mantenha como registro clínico até revisar.",
    };
  if (classified.kind === "split_required")
    return {
      ...base,
      status: "blocked",
      code: "split_required",
      sncrNumberRequirement,
      guidance:
        "Separe os itens em receituários regulamentares compatíveis antes de emitir pelo Pluma.",
    };
  if (classified.regime === "ordinary")
    return {
      ...base,
      status: "allowed",
      sncrNumberRequirement,
      guidance: "Receita comum: confira os demais requisitos de emissão e assinatura.",
    };
  if (operation === "paper")
    return {
      ...base,
      status: "blocked",
      code: "paper_model_not_supported",
      sncrNumberRequirement,
      guidance: `O Pluma não emite o modelo físico regulamentar desta categoria (${classified.regime}). Utilize o receituário físico oficial, numerado/autorizado quando exigido. Modelos: ${physicalPrescriptionModels}`,
    };
  return {
    ...base,
    status: "blocked",
    code: "sncr_not_supported",
    sncrNumberRequirement,
    guidance:
      `O Pluma não integra o SNCR. Utilize o fluxo regulamentar para ${classified.regime}.` +
      (sncrNumberRequirement === "transition"
        ? " A dispensa temporária de numeração até 03/03/2027 não dispensa os demais requisitos; o modo eletrônico desta categoria não é suportado pelo Pluma."
        : " A numeração oficial e a assinatura aplicável não podem ser substituídas por uma receita comum."),
  };
}
