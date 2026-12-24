import type { PrescriptionMedication } from "@pluma/contracts/prescription";
import type {
  MedicationIngredient,
  MedicationPresentation,
  MedicationResolvedLine,
  NormalizedMedicationRoute,
  PrescriptionSafetyAssessment,
} from "@pluma/contracts/rx/prescription-safety";
import { normalizeMedicationSafetyText } from "./medication-classes";
import {
  catalogIdentities,
  catalogIngredients,
  medicationPresentations,
  medicationCatalogVersion,
} from "./medication-catalog-data";

export { medicationPresentations, medicationCatalogVersion } from "./medication-catalog-data";
export const medicationCatalogNotice =
  "Catálogo local curado de apresentações selecionadas, não é o Bulário da Anvisa nem uma lista completa. Concentração não é dose prescrita. Confirme o produto, a via e a bula aplicável.";
export const medicationSafetyRuleVersion = "2026-12-24.1";

const routeAliases = [
  ["oral", ["vo", "v o", "oral", "via oral", "por via oral"]],
  ["inhalation", ["inalatoria", "via inalatoria", "inalacao", "inalado", "inalada", "inhalation"]],
  ["topical", ["topica", "topico", "via topica", "cutanea", "via cutanea"]],
  ["ophthalmic", ["oftalmica", "oftalmico", "via oftalmica", "ocular", "colirio"]],
  ["otic", ["otica", "otico", "otologica", "otologico", "auricular"]],
  ["intravenous", ["iv", "ev", "intravenosa", "endovenosa", "via intravenosa", "via endovenosa"]],
  ["intramuscular", ["im", "intramuscular", "via intramuscular"]],
  ["subcutaneous", ["sc", "subcutanea", "via subcutanea"]],
  ["rectal", ["retal", "via retal"]],
  ["vaginal", ["vaginal", "via vaginal"]],
  ["sublingual", ["sublingual", "via sublingual"]],
  ["nasal", ["nasal", "intranasal", "via nasal", "via intranasal"]],
] as const satisfies readonly (readonly [NormalizedMedicationRoute, readonly string[]])[];

const normalizedRoutes = new Map<string, NormalizedMedicationRoute>(
  routeAliases.flatMap(([route, aliases]) => aliases.map((alias) => [alias, route] as const)),
);
export function normalizeMedicationRoute(route: string): NormalizedMedicationRoute | null {
  return normalizedRoutes.get(normalizeMedicationSafetyText(route)) ?? null;
}

// Compare only mass strengths in the same dimensions, using decimal digits rather than floating point.
// A comma or one/two decimal places are accepted; grouping like 1.000 is intentionally ambiguous.
function exactMicrograms(value: string, unit: string) {
  const [whole = "", fraction = ""] = value.replace(",", ".").split(".");
  const digits = (whole + fraction).replace(/^0+(?=\d)/u, "");
  const places = (unit === "g" ? 6 : unit === "mg" ? 3 : 0) - fraction.length;
  if (places >= 0) return digits + "0".repeat(places);
  const padded = digits.padStart(1 - places, "0");
  const split = padded.length + places;
  const decimals = padded.slice(split).replace(/0+$/u, "");
  return padded.slice(0, split) + (decimals ? "." + decimals : "");
}

export function normalizeCatalogIdentityText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[µμ]/gu, "u")
    .replace(
      /(?<![\d.,])(\d+(?:[.,]\d{1,2})?)\s*(mcg|ug|mg|g)\b/gu,
      (_, mass: string, unit: string) => " " + exactMicrograms(mass, unit) + "mcg",
    )
    .replace(/\s*([+/])\s*/gu, "$1")
    .replace(/\s+/gu, " ")
    .trim();
}

const normalize = normalizeCatalogIdentityText;
const presentationsById = new Map(
  medicationPresentations.map((item) => [item.presentationId, item]),
);
const presentationNames = (presentation: MedicationPresentation) =>
  [presentation.name, ...presentation.aliases].map(normalize);
const presentationsByName = new Map<string, MedicationPresentation[]>();
for (const item of medicationPresentations) {
  for (const label of new Set(presentationNames(item))) {
    const matches = presentationsByName.get(label) ?? [];
    matches.push(item);
    presentationsByName.set(label, matches);
  }
}
const identitiesByAlias = new Map(
  catalogIdentities.flatMap((item) =>
    item.aliases.map((alias) => [normalize(alias), item] as const),
  ),
);

function presentationIngredients(item: MedicationPresentation): MedicationIngredient[] {
  return item.ingredients.map(({ ingredientId, dcb }) => ({
    ingredientId,
    dcb,
    source: item.source,
  }));
}

export function searchMedicationPresentations(search: string, limit: number) {
  const query = normalize(search);
  if (!query) return [];
  const terms = query.split(" ");
  return medicationPresentations
    .map((item) => ({
      item,
      haystack: normalize(
        [
          item.name,
          ...item.aliases,
          ...item.ingredients.map(({ dcb }) => dcb),
          ...catalogIdentities
            .filter(({ ingredientIds }) =>
              ingredientIds.every((id) =>
                item.ingredients.some(({ ingredientId }) => id === ingredientId),
              ),
            )
            .flatMap(({ aliases }) => aliases),
        ].join(" "),
      ),
    }))
    .filter(({ haystack }) => terms.every((term) => haystack.includes(term)))
    .toSorted(
      (a, b) =>
        Number(presentationNames(b.item).includes(query)) -
          Number(presentationNames(a.item).includes(query)) ||
        a.item.name.localeCompare(b.item.name, "pt-BR"),
    )
    .slice(0, limit)
    .map(({ item }) => item);
}

const formSuffix =
  /\s+(?:comprimidos?|capsulas?|gotas|solucao oral|suspensao oral|creme|pomada|gel|spray|injetavel|adesivo)$/u;
const massSuffix = /\s+\d+(?:\.\d+)?mcg(?:\/(?:ml|dose|comprimido|capsula))?$/u;

function exactIdentity(segment: string) {
  const stripped = segment.replace(formSuffix, "").replace(massSuffix, "").replace(formSuffix, "");
  const entry = identitiesByAlias.get(segment) ?? identitiesByAlias.get(stripped);
  if (!entry) return null;
  return {
    ingredients: entry.ingredientIds.map((ingredientId) => {
      const base = catalogIngredients[ingredientId];
      return entry.source ? { ...base, source: entry.source } : base;
    }),
    partial: entry.partial === true,
  };
}

type MedicationInput = Pick<
  PrescriptionMedication,
  "medicationName" | "route" | "catalogSelection"
>;
function resolveMedicationLine(
  medication: MedicationInput,
  lineIndex: number,
): MedicationResolvedLine {
  const { medicationName, route, catalogSelection } = medication;
  const normalizedRoute = normalizeMedicationRoute(route);
  const key = normalize(medicationName);
  const base = { lineIndex, medicationName, normalizedRoute, presentation: null };
  const unknown = (
    reason: NonNullable<MedicationResolvedLine["reason"]>,
  ): MedicationResolvedLine => ({
    ...base,
    status: "unknown",
    ingredients: [],
    reason,
  });
  const resolved = (presentation: MedicationPresentation): MedicationResolvedLine => ({
    ...base,
    status: "presentation",
    presentation,
    ingredients: presentationIngredients(presentation),
  });
  if (catalogSelection) {
    const item = presentationsById.get(catalogSelection.presentationId);
    if (catalogSelection.catalogVersion !== medicationCatalogVersion || !item)
      return unknown("stale_selection");
    return presentationNames(item).includes(key) && item.normalizedRoute === normalizedRoute
      ? resolved(item)
      : unknown("incompatible_selection");
  }

  const candidates = presentationsByName.get(key) ?? [];
  const sameRoute = candidates.filter((item) => item.normalizedRoute === normalizedRoute);
  if (sameRoute.length === 1) return resolved(sameRoute[0]!);
  if (candidates.length === 1) {
    return {
      ...base,
      status: "partial",
      ingredients: presentationIngredients(candidates[0]!),
      reason: normalizedRoute === null ? "ambiguous" : "incompatible_selection",
    };
  }
  if (candidates.length > 1) return unknown("ambiguous");

  const exact = exactIdentity(key);
  const segments = exact ? [exact] : key.split("+").map((part) => exactIdentity(part.trim()));
  const ingredients = [
    ...new Map(
      segments
        .flatMap((segment) => segment?.ingredients ?? [])
        .map((item) => [item.ingredientId, item]),
    ).values(),
  ];
  if (ingredients.length === 0) return unknown("unrecognized");
  const contradictoryForm =
    normalizedRoute !== null &&
    ((/\b(?:creme|pomada)\b/u.test(key) && normalizedRoute === "oral") ||
      (/\binjetavel\b/u.test(key) &&
        !["intravenous", "intramuscular", "subcutaneous"].includes(normalizedRoute)));
  const partial = contradictoryForm || segments.some((segment) => !segment || segment.partial);
  return {
    ...base,
    ingredients,
    status: partial ? "partial" : "ingredients",
    ...(partial && { reason: "ambiguous" as const }),
  };
}

export function resolveMedicationLines(
  medications: readonly MedicationInput[],
): MedicationResolvedLine[] {
  return medications.map(resolveMedicationLine);
}

export function medicationCoverage(
  lines: readonly MedicationResolvedLine[],
): PrescriptionSafetyAssessment["coverage"] {
  const unknownLineIndexes = lines
    .filter(({ status }) => status === "unknown" || status === "partial")
    .map(({ lineIndex }) => lineIndex);
  return {
    catalogVersion: medicationCatalogVersion,
    ruleVersion: medicationSafetyRuleVersion,
    status:
      lines.length && lines.every(({ status }) => status === "presentation")
        ? "all_presentations"
        : lines.length &&
            lines.every(({ status }) => status === "presentation" || status === "ingredients")
          ? "ingredients_only"
          : lines.every(({ status }) => status === "unknown")
            ? "unknown"
            : "partial",
    unknownLineIndexes,
    limitedRuleSet: true,
  };
}
