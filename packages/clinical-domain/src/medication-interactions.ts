import type { SafetyAlert } from "@pluma/contracts/rx/proposal";
import type { MedicationSafetyContext } from "./medication-safety";
import {
  groupMatches,
  groups,
  matchesDrugNames as matches,
  normalizeDrugName,
} from "./medication-classes";

const label = (id: string) => `https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=${id}`;
const rivaroxabanAzoles =
  "https://www.ema.europa.eu/en/documents/product-information/xarelto-epar-product-information_en.pdf";
const warfarinMiconazole =
  "https://www.gov.uk/drug-safety-update/topical-miconazole-including-oral-gel-reminder-of-potential-for-serious-interactions-with-warfarin";
const metformin = label("c3dfa8a1-d10a-4a1a-8eba-5f4e2a5a2949");
const diclofenac = label("4dde6e36-7540-1cc3-e063-6294a90a3941");
const spironolactone = label("bb29ea6f-c294-4895-9e9b-544d69651a35");
const amiodarone = label("924c9359-ebc4-62a7-e053-2a95a90a4327");
const haloperidol = label("7d1a9689-23c8-44ef-a474-8c607e13d794");
const ciprofloxacin = label("888dc7f9-ad9c-4c00-8d50-8ddfd9bd27c0");
const ondansetron = label("7ab3210e-eed1-479a-afc0-f72b5b776883");
const anticoagulants = [
  {
    names: ["varfarina", "warfarin", "marevan"],
    reference: label("388bfa49-f4f7-412a-80ff-d09442489e2b"),
  },
  {
    names: ["rivaroxabana", "rivaroxaban", "xarelto"],
    reference: label("10db92f9-2300-4a80-836b-673e1ae91610"),
  },
  {
    names: ["apixabana", "apixaban", "eliquis"],
    reference: label("e9481622-7cc6-418a-acb6-c5450daae9b0"),
  },
  {
    names: ["dabigatrana", "dabigatran", "pradaxa"],
    reference: label("ba74e3cd-b06f-4145-b284-5fd6b84ff3c9"),
  },
  {
    names: ["edoxabana", "edoxaban", "lixiana", "savaysa"],
    reference: label("e77d3400-56ad-11e3-949a-0800200c9a66"),
  },
  {
    names: ["heparina", "enoxaparina", "clexane"],
    reference: "https://www.accessdata.fda.gov/drugsatfda_docs/label/2025/019953s048lbl.pdf",
  },
] satisfies readonly { names: readonly string[]; reference: string }[];

type Medication = MedicationSafetyContext["activeMedications"][number];
export const valuesFor = ({ name, dcb, drugClass, verifiedIngredients }: Medication) =>
  [name, dcb ?? "", drugClass ?? "", ...(verifiedIngredients ?? [])].map(normalizeDrugName);
const nsaid = (values: readonly string[]) =>
  groupMatches(values, "aine") && !matches(values, ["acido acetilsalicilico", "aas", "aspirina"]);
const raas = (values: readonly string[]) =>
  groupMatches(values, "bra") || groupMatches(values, "ieca");
const systemic = (route: string | undefined, values: readonly string[]) =>
  !matches(
    [normalizeDrugName(route ?? ""), ...values],
    [
      "topico",
      "topica",
      "cutanea",
      "creme",
      "pomada",
      "gel",
      "shampoo",
      "oftalmico",
      "oftalmica",
      "ophthalmic",
      "colirio",
      "otico",
      "otica",
      "otologico",
      "otologica",
      "auricular",
      "otic",
    ],
  );
const group = (name: string) => (values: readonly string[]) => groupMatches(values, name);
const isOrganicNitrate = (values: readonly string[]) =>
  matches(values, groups.nitrato) ||
  values.some((value) =>
    ["nitrato", "nitratos", "organic nitrates", "nitratos organicos"].includes(value),
  );
const isAmiodarone = (values: readonly string[]) => matches(values, ["amiodarona", "cordarone"]);

function separateIngredients(drug: Medication): readonly Medication[] {
  const ingredients =
    drug.ingredientsComplete && drug.verifiedIngredients?.length
      ? drug.verifiedIngredients
      : drug.name
          .split("+")
          .map((part) => part.trim())
          .filter(Boolean);
  if (ingredients.length <= 1) return [drug];
  const { route } = drug;
  return route
    ? ingredients.map((name) => ({ name, route }))
    : ingredients.map((name) => ({ name }));
}

export function evaluatePrescriptionInteractions(
  proposed: readonly Medication[],
  patient: MedicationSafetyContext,
): readonly SafetyAlert[] {
  const alerts: SafetyAlert[] = [];
  if (patient.requiresSafetyReview)
    alerts.push({
      code: "safety_reconciliation",
      severity: "blocking",
      message:
        "Concilie o relato e a lista de alergias ou medicações em Segurança clínica antes de prescrever.",
    });
  const hasProposed = (values: readonly string[]) =>
    proposed.some((drug) => matches(valuesFor(drug), values));
  if (
    patient.egfrMlMin173m2 != null &&
    patient.egfrMlMin173m2 >= 0 &&
    patient.egfrMlMin173m2 < 30 &&
    hasProposed(["metformina", "glifage"])
  ) {
    alerts.push({
      code: "metformin_egfr",
      severity: "blocking",
      reference: metformin,
      message: "Metformina contraindicada com TFGe documentada abaixo de 30 mL/min/1,73 m².",
    });
  }
  if (patient.egfrNeedsReview && hasProposed(["metformina"]))
    alerts.push({
      code: "renal_data_missing",
      severity: "blocking",
      reference: metformin,
      message:
        "Confirme a TFGe atual em mL/min/1,73 m² antes de prescrever metformina. Há exames renais superados ou inconclusivos.",
    });
  const proposedIngredients = proposed.flatMap(separateIngredients);
  const activeIngredients = patient.activeMedications.flatMap(separateIngredients);
  const drugs = [...proposedIngredients, ...activeIngredients].map((drug) => ({
    name: drug.name,
    route: drug.route,
    values: valuesFor(drug),
  }));
  for (const [index, first] of drugs.entries()) {
    if (index >= proposedIngredients.length) break;
    for (const second of drugs.slice(index + 1)) {
      const a = first.values;
      const b = second.values;
      const pair = (
        left: (v: readonly string[]) => boolean,
        right: (v: readonly string[]) => boolean,
      ) => (left(a) && right(b)) || (left(b) && right(a));
      const alert = (
        code: string,
        severity: "blocking" | "warning",
        message: string,
        reference: string,
      ) =>
        alerts.push({
          code,
          severity,
          message: `${first.name} + ${second.name}: ${message}`,
          reference,
        });

      if (
        pair(
          (values) => matches(values, ["ciprofloxacino"]),
          (values) => matches(values, ["tizanidina"]),
        ) &&
        systemic(first.route, a) &&
        systemic(second.route, b)
      ) {
        alert(
          "ciprofloxacin_tizanidine",
          "blocking",
          "Associação contraindicada pelo risco de hipotensão e sedação.",
          ciprofloxacin,
        );
      }
      if (pair(isOrganicNitrate, group("pde5"))) {
        alert(
          "nitrate_pde5",
          "blocking",
          "Associação contraindicada pelo risco de hipotensão grave.",
          label("d905dc8d-917f-4ea3-a4ee-a1ecf6967d4e"),
        );
      }
      if (
        groupMatches(a, "qt") &&
        groupMatches(b, "qt") &&
        systemic(first.route, a) &&
        systemic(second.route, b)
      ) {
        const amiodaronePresent = isAmiodarone(a) || isAmiodarone(b);
        const haloperidolNames = ["haloperidol", "haldol"];
        const ciproAvoid = pair(
          (values) => matches(values, ["ciprofloxacino"]),
          (values) => matches(values, haloperidolNames) || groupMatches(values, "macrolideo"),
        );
        const haloperidolPresent = matches(a, haloperidolNames) || matches(b, haloperidolNames);
        alert(
          "qt_interaction",
          amiodaronePresent || ciproAvoid ? "blocking" : "warning",
          amiodaronePresent || ciproAvoid
            ? "Evitar a associação pelo risco de prolongamento do QT e torsades de pointes."
            : "Risco aditivo de prolongamento do QT. Rever ECG, potássio e magnésio.",
          amiodaronePresent
            ? amiodarone
            : ciproAvoid
              ? ciprofloxacin
              : haloperidolPresent
                ? haloperidol
                : ondansetron,
        );
      }
      if (pair(raas, (values) => matches(values, ["espironolactona", "aldactone"]))) {
        alert(
          "hyperkalemia_interaction",
          "warning",
          "Risco de hipercalemia. Rever potássio e função renal.",
          spironolactone,
        );
      }
      if (pair(raas, nsaid)) {
        alert(
          "raas_nsaid",
          "warning",
          "Rever pressão arterial, hidratação e função renal.",
          diclofenac,
        );
      }
      if (pair(group("ieca"), group("bra"))) {
        alert(
          "dual_raas",
          "warning",
          "Duplo bloqueio do SRAA. Rever pressão, potássio e função renal.",
          "https://kdigo.org/wp-content/uploads/2024/03/KDIGO-2024-CKD-Guideline.pdf",
        );
      }
      if (nsaid(a) && nsaid(b)) {
        alert(
          "duplicate_nsaid",
          "blocking",
          "Duplicidade de AINE. Risco gastrointestinal e renal aumentado.",
          diclofenac,
        );
      }
      if (groupMatches(a, "benzodiazepinico") && groupMatches(b, "benzodiazepinico")) {
        alert(
          "duplicate_benzodiazepine",
          "warning",
          "Duplicidade de benzodiazepínico. Rever sedação e depressão respiratória.",
          label("260e2041-2bb3-482f-850e-b5d47a7bdbe6"),
        );
      }
      for (const [anticoagulant, other] of [
        [first, second],
        [second, first],
      ] as const) {
        const product = anticoagulants.find(({ names }) => matches(anticoagulant.values, names));
        if (!product && !groupMatches(anticoagulant.values, "anticoagulante")) continue;
        const reference = product?.reference ?? diclofenac;
        if (nsaid(other.values)) {
          alert(
            "bleeding_interaction",
            "blocking",
            "AINE com anticoagulante aumenta o risco de sangramento.",
            reference,
          );
        } else if (groupMatches(other.values, "antiagregante")) {
          alert(
            "antiplatelet_anticoagulant",
            "warning",
            "Risco aumentado de sangramento. Rever indicação da associação.",
            reference,
          );
        }
        const drugName = product?.names[0];
        const miconazole = drugName === "varfarina" && matches(other.values, ["miconazol"]);
        if (!drugName || (!miconazole && !systemic(other.route, other.values))) continue;
        const affected = {
          varfarina: [
            "azitromicina",
            "claritromicina",
            "eritromicina",
            "fluconazol",
            "cetoconazol",
            "itraconazol",
            "voriconazol",
            "posaconazol",
            "miconazol",
          ],
          rivaroxabana: [
            "eritromicina",
            "cetoconazol",
            "itraconazol",
            "posaconazol",
            "voriconazol",
          ],
          apixabana: ["cetoconazol", "itraconazol", "posaconazol"],
          dabigatrana: ["cetoconazol"],
          edoxabana: ["eritromicina", "claritromicina", "cetoconazol", "itraconazol"],
        } as const;
        const affectedDrugs: Readonly<Record<string, readonly string[]>> = affected;
        if (matches(other.values, affectedDrugs[drugName] ?? [])) {
          const avoid = drugName === "rivaroxabana" && !matches(other.values, ["eritromicina"]);
          alert(
            "anticoagulant_exposure",
            avoid ? "blocking" : "warning",
            drugName === "varfarina"
              ? "A exposição ao anticoagulante pode mudar. Rever e monitorar INR."
              : "A exposição ao anticoagulante pode aumentar. Rever indicação, função renal e bula da apresentação.",
            avoid ? rivaroxabanAzoles : miconazole ? warfarinMiconazole : reference,
          );
        }
      }
    }
  }
  if (
    drugs.some(({ values }) => raas(values)) &&
    drugs.some(({ values }) => nsaid(values)) &&
    drugs.some(({ values }) => groupMatches(values, "diuretico")) &&
    drugs
      .slice(0, proposedIngredients.length)
      .some(({ values }) => raas(values) || nsaid(values) || groupMatches(values, "diuretico"))
  ) {
    alerts.push({
      code: "triple_whammy",
      severity: "warning",
      reference: "https://www.bmj.com/content/346/bmj.e8525",
      message:
        "IECA ou BRA, diurético e AINE em conjunto elevam o risco de lesão renal aguda. Rever alternativa e monitorar função renal.",
    });
  }
  return [...new Map(alerts.map((alert) => [`${alert.code}:${alert.message}`, alert])).values()];
}
