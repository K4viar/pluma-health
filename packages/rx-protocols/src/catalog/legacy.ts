import {
  RxProtocol,
  type RegimenDrug,
  type RenalAdjustmentRule,
} from "@pluma/contracts/rx/protocol";
import { Schema } from "effect";

type PregnancyPolicy = "block" | "review";

type RenalRule = RenalAdjustmentRule &
  (
    | { readonly action: "block" | "warn" }
    | {
        readonly action: "adjust";
        readonly dose?: RegimenDrug["dose"];
        readonly frequency?: string;
      }
  );

export interface Drug {
  readonly regimen: RegimenDrug;
  readonly drugClass: string;
  readonly activeIngredients: readonly string[];
  readonly renalRules: readonly RenalRule[];
  readonly pregnancy?: PregnancyPolicy;
  readonly lactation?: PregnancyPolicy;
  readonly selection: "proposed" | "alternative";
  readonly conditional?: boolean;
  readonly instructions?: string;
}

export interface Entry {
  readonly protocol: RxProtocol;
  readonly drugs: readonly Drug[];
  readonly review: string;
}

interface DrugOptions {
  readonly unit?: RegimenDrug["dose"]["unit"];
  readonly route?: string;
  readonly renameSus?: boolean;
  readonly activeIngredients?: readonly string[];
  readonly renalRules?: readonly RenalRule[];
  readonly pregnancy?: PregnancyPolicy;
  readonly lactation?: PregnancyPolicy;
  readonly selection?: Drug["selection"];
  readonly conditional?: boolean;
  readonly instructions?: string;
}

export function drug(
  dcb: string,
  drugClass: string,
  value: number,
  frequency: string,
  duration: string,
  options: DrugOptions = {},
): Drug {
  const renalRules = options.renalRules ?? [];
  return {
    ...options,
    regimen: {
      dcb,
      renameSus: options.renameSus ?? true,
      dose: { value, unit: options.unit ?? "mg" },
      route: options.route ?? "oral",
      frequency,
      duration,
      renalAdjustments: renalRules,
    },
    drugClass,
    activeIngredients: options.activeIngredients ?? [dcb],
    renalRules,
    selection: options.selection ?? "proposed",
  };
}

export function renalRange(
  metric: RenalAdjustmentRule["metric"],
  minInclusive: number,
  maximum: number,
  instruction: string,
): RenalAdjustmentRule {
  const bounds = { minInclusive, maximum, instruction };
  return metric === "indexedEgfr"
    ? { ...bounds, metric, unit: "mL/min/1.73m2" }
    : { ...bounds, metric, unit: "mL/min" };
}

const rename =
  "https://bvsms.saude.gov.br/bvs/publicacoes/relacao_nacional_medicamentos_2024_2ed.pdf";
export const urinary = "https://uroweb.org/guidelines/urological-infections/chapter/the-guideline";
export const asthma =
  "https://linhasdecuidado.saude.gov.br/portal/asma/unidade-hospitalar/avaliacao-conduta/";
export const copd =
  "https://linhasdecuidado.saude.gov.br/portal/doenca-pulmonar-obstrutiva-cronica/unidade-de-atencao-primaria/avaliacao-inicial-conduta/";
export const kidney = "https://kdigo.org/wp-content/uploads/2024/03/KDIGO-2024-CKD-Guideline.pdf";
export const migraine = "https://pubmed.ncbi.nlm.nih.gov/39133176/";

export function protocol(
  protocolId: string,
  name: string,
  keywords: readonly string[],
  specialty: string,
  indications: string,
  review: string,
  drugs: readonly [Drug, ...Drug[]],
  references: readonly string[],
): Entry {
  return {
    protocol: Schema.decodeUnknownSync(RxProtocol)({
      protocolId,
      name,
      version: "1.1.0",
      protocolKind: "outpatient_prescription",
      careSetting: "outpatient",
      specialties: [specialty],
      keywords,
      indications,
      auditStatus: "legacy_review",
      issuanceEligible: true,
      drugs: drugs.map(({ regimen }) => regimen),
      references: [...references, rename],
    }),
    drugs,
    review,
  };
}

export const amoxicillinRenal: readonly RenalRule[] = [
  {
    ...renalRange(
      "absoluteGfr",
      0,
      10,
      "Revisar TFG absoluta em mL/min e individualizar a dose, inclusive em diálise.",
    ),
    action: "block",
  },
  {
    ...renalRange(
      "absoluteGfr",
      10,
      30,
      "Usar intervalo de 12 horas após confirmar a TFG absoluta em mL/min e a dose apropriada.",
    ),
    includesMaximum: true,
    action: "adjust",
    dose: { value: 500, unit: "mg" },
    frequency: "a cada 12 horas",
  },
];

export const amoxicillinClavulanate = (selection: Drug["selection"] = "proposed") =>
  drug("amoxicilina + clavulanato de potássio", "penicilina", 500, "a cada 8 horas", "5 dias", {
    selection,
    activeIngredients: ["amoxicilina", "clavulanato de potássio"],
    renalRules: amoxicillinRenal,
    instructions:
      "Usar comprimido de 500 mg de amoxicilina + 125 mg de clavulanato, no início da refeição.",
  });

export const prednisone = drug("prednisona", "corticoide sistêmico", 40, "1 vez ao dia", "5 dias");
export const dipyrone = (selection: Drug["selection"] = "proposed") =>
  drug("dipirona", "pirazolona", 500, "a cada 6 horas se dor", "até 3 dias", {
    selection,
    pregnancy: "review",
    lactation: "review",
  });
export const ibuprofen = (frequency: string, duration: string) =>
  drug("ibuprofeno", "AINE", 400, frequency, duration, {
    conditional: true,
    pregnancy: "block",
    renalRules: [
      {
        ...renalRange("indexedEgfr", 0, 30, "Evitar AINE com TFGe abaixo de 30 mL/min/1,73 m²."),
        action: "block",
      },
      {
        ...renalRange(
          "indexedEgfr",
          30,
          60,
          "Evitar uso prolongado e revisar risco de lesão renal antes do uso.",
        ),
        action: "warn",
      },
    ],
    instructions: "Opção se indicada após revisão do risco renal, gastrointestinal e hemorrágico.",
  });
