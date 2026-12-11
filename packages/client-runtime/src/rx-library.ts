import {
  PediatricCheckInput,
  type PediatricCheckResult,
  type RxProtocol,
} from "@pluma/contracts/rx/protocol";
import { Schema } from "effect";

export const clinicalReviewFields = [
  ["pregnancy", "Gestação"],
  ["lactation", "Amamentação"],
  ["unstableCreatinine", "Creatinina instável ou lesão renal aguda"],
  ["kidneyReplacementTherapy", "Diálise ou terapia renal substitutiva"],
] as const;

export const clinicalReviewOptions = [
  ["unknown", "Desconhecida"],
  ["present", "Presente"],
  ["absent", "Ausente"],
] as const;

export const rxSettings = [
  ["", "Todos os cenários"],
  ["outpatient", "Ambulatório"],
  ["emergency", "PS"],
  ["pediatrics", "Pediatria"],
  ["palliative", "Paliativos"],
  ["reference", "Referência"],
] as const;

type FilterSetting = (typeof rxSettings)[number][0];
export type RxCatalogOrigin = "" | "validated" | "reference";
type ConsultationEntry = NonNullable<RxProtocol["consultationEntries"]>[number];

export type RxDraftOption = {
  readonly id: string;
  readonly entryId: string;
  readonly entryTitle: string;
  readonly label: string;
  readonly medicationName: string;
  readonly dosage: string;
  readonly route: string;
  readonly frequency: string;
  readonly duration: string;
  readonly instructions: string;
  readonly caution?: string;
  readonly sourceLabel: string;
  readonly requiresManualReview: boolean;
};

export type RxSuggestionContext = {
  readonly clinicalContext?: string;
  readonly title?: string;
  readonly chiefComplaint?: string;
  readonly assessment?: string;
  readonly plan?: string;
  readonly activeProblems?: string;
  readonly maxResults?: number;
  readonly origin?: RxCatalogOrigin;
};

export type RxReferenceSuggestion = {
  readonly protocol: RxProtocol;
  readonly score: number;
  readonly matchedTerms: readonly string[];
};

export function isReferenceProtocol(protocol: RxProtocol): boolean {
  return protocol.protocolId.startsWith("ref-") || !protocol.issuanceEligible;
}

export function rxSettingLabel(setting: RxProtocol["careSetting"] | "reference") {
  return setting === "both" ? "Ambulatório / PS" : rxSettings.find(([id]) => id === setting)?.[1];
}

export function rxAuditLabel(protocol: RxProtocol) {
  if (protocol.issuanceEligible) return "Revisão clínica antes da emissão";
  return protocol.auditStatus === "partial"
    ? "Auditoria parcial · Somente consulta"
    : "Rascunho sem aprovação · Somente consulta";
}

const normalize = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

const QUARANTINED_CODES = new Set(["historical_or_conflicting_instruction", "open_p0_review"]);

export function splitProtocolEntries(protocol: RxProtocol): {
  readonly readable: readonly ConsultationEntry[];
  readonly quarantined: readonly ConsultationEntry[];
} {
  const readable: ConsultationEntry[] = [];
  const quarantined: ConsultationEntry[] = [];
  for (const entry of protocol.consultationEntries ?? []) {
    const isQuarantined =
      !entry.text.trim() ||
      (entry.quarantine !== undefined && QUARANTINED_CODES.has(entry.quarantine.code));
    if (isQuarantined) {
      quarantined.push(entry);
    } else {
      readable.push(entry);
    }
  }
  return { readable, quarantined };
}

export function filterRxCatalog(
  catalog: readonly RxProtocol[],
  {
    setting,
    specialty,
    query,
    drug,
    origin = "",
    favoriteIds,
    onlyFavorites = false,
  }: {
    setting: FilterSetting;
    specialty: string;
    query: string;
    drug: string;
    origin?: RxCatalogOrigin;
    favoriteIds?: ReadonlySet<string>;
    onlyFavorites?: boolean;
  },
) {
  const search = normalize(query);
  const drugSearch = normalize(drug);
  const filtered = catalog.filter((protocol) => {
    const reference = ["blood_product", "clinical_reference"].includes(protocol.protocolKind);
    const settingMatches =
      !setting ||
      (setting === "reference" && reference) ||
      (setting === "pediatrics" && protocol.pediatricContent) ||
      protocol.careSetting === setting ||
      (protocol.careSetting === "both" && (setting === "outpatient" || setting === "emergency"));
    const originMatches =
      !origin ||
      (origin === "validated" && protocol.issuanceEligible) ||
      (origin === "reference" && isReferenceProtocol(protocol));
    const favoriteMatches = !onlyFavorites || Boolean(favoriteIds?.has(protocol.protocolId));
    return (
      settingMatches &&
      originMatches &&
      favoriteMatches &&
      (!specialty || protocol.specialties.includes(specialty)) &&
      (!search ||
        [
          protocol.name,
          protocol.indications,
          ...protocol.keywords,
          ...(protocol.sourceIds ?? []),
        ].some((label) => normalize(label).includes(search))) &&
      (!drugSearch ||
        [...protocol.drugs, ...(protocol.medicationMentions ?? [])].some(({ dcb }) =>
          normalize(dcb).includes(drugSearch),
        ))
    );
  });
  if (!favoriteIds?.size) return filtered;
  return filtered.toSorted((first, second) => {
    const firstFav = favoriteIds.has(first.protocolId) ? 1 : 0;
    const secondFav = favoriteIds.has(second.protocolId) ? 1 : 0;
    return secondFav - firstFav;
  });
}

export function rxSpecialties(protocols: readonly RxProtocol[]) {
  return [...new Set(protocols.flatMap(({ specialties }) => specialties))].toSorted((a, b) =>
    a.localeCompare(b, "pt-BR"),
  );
}

const DOSE_PATTERN =
  /\b\d[\d.,]*(?:\s*(?:a|-|–)\s*\d[\d.,]*)?\s*(?:mg|mcg|µg|g|mL|UI|U|mEq|mmol|%|gotas?|jatos?|ampolas?|comprimidos?|cápsulas?|sachês?|seringas?)(?:\s*\/\s*(?:\d[\d.,]*\s*)?(?:mL|L|kg|h|min|dia|dose|jato))?/iu;
const ROUTE_MATCHERS: readonly (readonly [RegExp, string])[] = [
  [/\b(?:EV|IV|endovenos[ao]|intravenos[ao]|bolus\s+(?:EV|IV)|em\s+BIC)\b/iu, "EV"],
  [/\b(?:IM|intramuscular)\b/iu, "IM"],
  [/\b(?:VO|via\s+oral|comprimidos?|cápsulas?|xarope|suspensão\s+oral)\b/iu, "VO"],
  [/\b(?:SC|subcutâne[ao])\b/iu, "SC"],
  [/\b(?:inalatóri[ao]|nebulizaç[aã]o|aerossol|spray\s+oral|jatos?\b|espaçador)\b/iu, "Inalatória"],
  [/\b(?:tópic[ao]|pomada|creme|loção|xampu|shampoo|gel\s+dermatológico)\b/iu, "Tópica"],
  [/\b(?:intravaginal|creme\s+vaginal|óvulo)\b/iu, "Intravaginal"],
  [/\b(?:oftálmic[ao]|colírio)\b/iu, "Oftálmica"],
  [/\b(?:otológic[ao]|gotas\s+otológicas)\b/iu, "Otológica"],
  [/\b(?:sublingual|\bSL\b)\b/iu, "Sublingual"],
  [/\b(?:intranasal|spray\s+nasal)\b/iu, "Intranasal"],
  [/\b(?:retal|supositório)\b/iu, "Retal"],
];
const FREQUENCY_PATTERN =
  /(?:dose\s+única|infusão\s+contínua|a\s+cada\s+\d+(?:\s*a\s*\d+)?\s*(?:min(?:utos?)?|h(?:oras?)?|dias?)|de\s+\d+\/\d+\s*h|\b\d+\/\d+\s*h|\b\d+\s*(?:x|vez(?:es)?)\s*(?:ao|por)\s*dia|uma\s+ou\s+duas\s+vezes\s+ao\s+dia|uma\s+vez\s+ao\s+dia|duas\s+vezes\s+ao\s+dia|três\s+vezes\s+ao\s+dia|à\s+noite|pela\s+manhã|em\s+bolus)/iu;
const DURATION_PATTERN =
  /(?:por\s+(?:\d+|um|uma|dois|duas|três|quatro|cinco|seis|sete|oito|dez|catorze)\s*(?:a\s*\d+\s*)?(?:dias?|semanas?|meses?|horas?|minutos?)|uso\s+contínuo|até\s+\d+\s*(?:dias?|semanas?))/iu;
const CAUTION_PATTERN =
  /\b(?:alerta|evitar|contraindicad[ao]|cautela|risco\s+de|extravasamento|não\s+(?:administrar|usar|utilizar)|atenção)\b/iu;
const NON_DRUG_HEADING =
  /^(?:objetivos|medidas\s+(?:gerais|de\s+suporte|iniciais|adicionais|citadas)|cuidados|avaliação|monitorização|marcapasso|elevação\s+pressórica|classificação|critérios|observações|orientações|precauções|manobras\s+vagais|oxigenoterapia|suporte|dieta|indicações|técnica|contraindicações|reavaliação|preparo(?:\s+\d)?|etapa\s+\d|passo\s+\d|fase\s+|sinais\s+de|quadro\s+|agente|fenótipos|princípios|conduta|prioridades|metas|ajustes\s+de\s+VNI|tratamento\s+após|antes\s+de|após\s+a|paciente\s+|se\s+houver|se\s+não|se\s+persistir|em\s+caso|ou,\s+)/iu;
const CONTINUATION_LINE =
  /^(?:apresenta[çc][ãa]o|preparo|dose|posologia|esquema|via|concentra[çc][ãa]o|in[ií]cio|manuten[çc][ãa]o|ataque|repeti[çc][ãa]o|para\s+|o\s+(?:guia|documento|pdf)\b|a\s+fonte\b|quando\s+|caso\s+|em\s+(?:pacientes|casos|crianças|adultos|gestantes)\b|infus[ãa]o\s+citada|bolus\s+citad[oa]s?)/iu;
const PHARMA_SIGNAL_PATTERN =
  /\b(?:mg|mcg|µg|mL|UI|mEq|mmol|ampola|comprimido|cápsula|gota|seringa|sachê|frasco|pomada|creme|colírio|spray|jato|EV|IV|IM|VO|SC|BIC|infusão)\b/iu;

function cleanHeadingPrefix(raw: string): string {
  return raw
    .replace(
      /^(?:op[çc][ãa]o\s*\d+\s*[:.-]\s*|ou\s*[:,.-]\s*|alternativa(?:\s+citada)?\s*[:.-]\s*)/iu,
      "",
    )
    .replace(/\*\*/gu, "")
    .trim();
}

function cleanMedicationName(heading: string): string {
  const withoutPrefix = cleanHeadingPrefix(heading);
  const beforeDash = withoutPrefix.split(/\s*[—–]\s*|\s+-\s+/u)[0] ?? withoutPrefix;
  const withoutDose = beforeDash
    .replace(/,?\s*frasco\s+de\s+.*$/iu, "")
    .replace(/,?\s*apresenta[çc][ãa]o.*$/iu, "")
    .replace(new RegExp(`\\s+${DOSE_PATTERN.source}.*$`, "iu"), "")
    .replace(
      /\s+\b(?:EV|IV|IM|VO|SC|em\s+infusão|oral|intravenos[ao]|intramuscular|tópic[ao]|intravaginal)\b.*$/iu,
      "",
    )
    .trim();
  const base = withoutDose.replace(/[:,;.-]+$/u, "").trim();
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : withoutPrefix;
}

function detectRoute(text: string): string {
  let bestRoute = "";
  let bestIndex = Infinity;
  for (const [pattern, route] of ROUTE_MATCHERS) {
    const match = pattern.exec(text);
    if (match && match.index < bestIndex) {
      bestIndex = match.index;
      bestRoute = route;
    }
  }
  return bestRoute;
}

function detectFirst(pattern: RegExp, text: string): string {
  const match = pattern.exec(text);
  return match?.[0]?.trim() ?? "";
}

function extractEntryOptions(
  protocol: RxProtocol,
  entry: ConsultationEntry,
): readonly RxDraftOption[] {
  const mentions = (protocol.medicationMentions ?? []).map(({ dcb }) => normalize(dcb));
  const rawBlocks = entry.text
    .split(/\n\s*\n+/u)
    .map((block) => block.trim())
    .filter(Boolean);

  type RawOption = { heading: string; bullets: string[] };
  const grouped: RawOption[] = [];

  for (const block of rawBlocks) {
    const lines = block
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const first = lines[0];
    if (!first) continue;

    if (first.startsWith("- ") || CONTINUATION_LINE.test(first)) {
      const target = grouped.at(-1);
      const detailLines = lines.map((line) => line.replace(/^-\s+/u, "").trim()).filter(Boolean);
      if (target) {
        target.bullets.push(...detailLines);
      } else {
        grouped.push({ heading: entry.title, bullets: detailLines });
      }
      continue;
    }

    const bullets = lines
      .slice(1)
      .map((line) => line.replace(/^-\s+/u, "").trim())
      .filter(Boolean);
    grouped.push({ heading: first, bullets });
  }

  const options: RxDraftOption[] = [];
  for (const item of grouped) {
    const cleanedHeading = cleanHeadingPrefix(item.heading);
    if (!cleanedHeading || NON_DRUG_HEADING.test(cleanedHeading)) continue;

    const fullText = [cleanedHeading, ...item.bullets].join(" · ");
    const normalizedFull = normalize(fullText);
    const hasMention = mentions.some((dcb) => dcb.length >= 3 && normalizedFull.includes(dcb));
    const hasPharmaSignal = PHARMA_SIGNAL_PATTERN.test(fullText);
    if (!hasMention && !hasPharmaSignal) continue;

    const medicationName = cleanMedicationName(cleanedHeading);
    if (medicationName.length < 3 || NON_DRUG_HEADING.test(medicationName)) continue;

    const caution = item.bullets.find((line) => CAUTION_PATTERN.test(line));
    const regimenBullets = item.bullets.filter((line) => !CAUTION_PATTERN.test(line));
    const regimenText = [cleanedHeading, ...regimenBullets].join(" · ");
    const dosage =
      detectFirst(DOSE_PATTERN, cleanedHeading) ||
      detectFirst(DOSE_PATTERN, regimenBullets.join(" "));
    const route = detectRoute(cleanedHeading) || detectRoute(regimenBullets.join(" "));
    const frequency = detectFirst(FREQUENCY_PATTERN, regimenText);
    const duration = detectFirst(DURATION_PATTERN, regimenText).replace(
      /^(?:por|durante)\s+/iu,
      "",
    );
    const instructions = regimenBullets.join(" ");

    options.push({
      id: `${entry.id}:${options.length}`,
      entryId: entry.id,
      entryTitle: entry.title,
      label: cleanedHeading,
      medicationName,
      dosage,
      route,
      frequency,
      duration,
      instructions,
      ...(caution ? { caution } : {}),
      sourceLabel: `${protocol.name} · ${entry.title}`,
      requiresManualReview: true,
    });
  }

  return options;
}

export function extractProtocolDraftOptions(protocol: RxProtocol): readonly RxDraftOption[] {
  if (protocol.drugs.length > 0) {
    return protocol.drugs.map((drug, index) => {
      const dosage = `${drug.dose.value} ${drug.dose.unit}`;
      const instructions = [drug.presentation, drug.dilutionOrAdministration, drug.infusionRate]
        .filter(Boolean)
        .join(" · ");
      return {
        id: `${protocol.protocolId}:drug:${index}`,
        entryId: `${protocol.protocolId}:drugs`,
        entryTitle: "Esquema validado",
        label: `${drug.dcb} ${dosage}`,
        medicationName: drug.dcb,
        dosage,
        route: drug.route,
        frequency: drug.frequency,
        duration: drug.duration,
        instructions,
        sourceLabel: `${protocol.name} · Protocolo validado`,
        requiresManualReview: false,
      };
    });
  }

  const { readable } = splitProtocolEntries(protocol);
  return readable.flatMap((entry) => extractEntryOptions(protocol, entry));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

const NEGATION_PREFIX =
  /(?:^|[\s,;.(-])(?:sem(?:\s+(?:criterios|sinais|suspeita|evidencia|evidencias|sintomas|quadro)\s+(?:de|para))?|nega|ausencia\s+de|descarta(?:do|da)?|exclui(?:do|da)?|afasta(?:do|da)?|nao\s+(?:apresenta|refere|ha|tem|sugere))\s*$/u;

function hasPositiveWordMatch(normalizedHaystack: string, normalizedNeedle: string): boolean {
  if (!normalizedHaystack || !normalizedNeedle || normalizedNeedle.length < 2) return false;
  const pattern = new RegExp(
    `(?:^|[^a-z0-9])(${escapeRegExp(normalizedNeedle)})(?:$|[^a-z0-9])`,
    "gu",
  );
  for (const match of normalizedHaystack.matchAll(pattern)) {
    const matched = match[1] ?? normalizedNeedle;
    const tokenStart = match.index + match[0].indexOf(matched);
    const before = normalizedHaystack.slice(Math.max(0, tokenStart - 40), tokenStart);
    if (!NEGATION_PREFIX.test(before)) return true;
  }
  return false;
}

export function suggestReferenceProtocols(
  catalog: readonly RxProtocol[],
  input: RxSuggestionContext,
): readonly RxReferenceSuggestion[] {
  const highPriority = normalize(
    [input.chiefComplaint ?? "", input.assessment ?? "", input.title ?? ""].join(" "),
  );
  const body = normalize(
    [input.clinicalContext ?? "", input.plan ?? "", input.activeProblems ?? ""].join(" "),
  );
  if (!highPriority && !body) return [];

  const limit = Math.max(0, input.maxResults ?? 6);
  if (limit === 0) return [];

  const scored: RxReferenceSuggestion[] = [];
  for (const protocol of catalog) {
    if (input.origin === "validated" && !protocol.issuanceEligible) continue;
    if (input.origin === "reference" && !isReferenceProtocol(protocol)) continue;

    let score = 0;
    let clinicalConditionMatched = false;
    const matchedTerms: string[] = [];
    const seenTerms = new Set<string>();
    const addMatch = (label: string, points: number, isCondition: boolean) => {
      score += points;
      if (isCondition) clinicalConditionMatched = true;
      const key = normalize(label);
      if (!seenTerms.has(key)) {
        seenTerms.add(key);
        matchedTerms.push(label);
      }
    };

    const normalizedName = normalize(protocol.name);
    if (normalizedName.length >= 4) {
      if (hasPositiveWordMatch(highPriority, normalizedName)) {
        addMatch(protocol.name, 7, true);
      } else if (hasPositiveWordMatch(body, normalizedName)) {
        addMatch(protocol.name, 5, true);
      }
    }

    for (const keyword of protocol.keywords) {
      const normKey = normalize(keyword);
      if (normKey.length < 2) continue;
      const isPhrase = normKey.includes(" ");
      if (hasPositiveWordMatch(highPriority, normKey)) {
        addMatch(keyword, isPhrase ? 5 : 4, true);
      } else if (hasPositiveWordMatch(body, normKey)) {
        addMatch(keyword, isPhrase ? 3.5 : 3, true);
      }
    }

    const drugMatches: string[] = [];
    const allDrugs = [...protocol.drugs, ...(protocol.medicationMentions ?? [])];
    const seenDrug = new Set<string>();
    for (const { dcb } of allDrugs) {
      const normDrug = normalize(dcb);
      if (normDrug.length < 4 || seenDrug.has(normDrug)) continue;
      if (hasPositiveWordMatch(highPriority, normDrug) || hasPositiveWordMatch(body, normDrug)) {
        seenDrug.add(normDrug);
        drugMatches.push(dcb);
      }
    }

    if (clinicalConditionMatched && drugMatches.length > 0) {
      for (const drug of drugMatches.slice(0, 2)) {
        addMatch(drug, 1.5, false);
      }
    } else if (!clinicalConditionMatched && drugMatches.length >= 2) {
      for (const drug of drugMatches.slice(0, 3)) {
        addMatch(drug, 1.5, false);
      }
    }

    if (score >= 3 && matchedTerms.length > 0) {
      scored.push({ protocol, score, matchedTerms });
    }
  }

  return scored
    .toSorted(
      (first, second) =>
        second.score - first.score ||
        second.matchedTerms.length - first.matchedTerms.length ||
        first.protocol.name.localeCompare(second.protocol.name, "pt-BR"),
    )
    .slice(0, limit);
}

export function formatRxConductText(protocol: RxProtocol, option?: RxDraftOption): string {
  const originTag = protocol.issuanceEligible
    ? "protocolo validado"
    : "acervo clínico · revisar antes de emitir";
  if (!option) {
    return `Referência clínica (${protocol.name} · ${originTag}): ${protocol.indications}`;
  }
  const parts = [
    option.medicationName,
    option.dosage,
    option.route,
    option.frequency,
    option.duration,
  ].filter(Boolean);
  const detail = option.instructions ? ` ${option.instructions}` : "";
  return `Conduta sugerida (${protocol.name} · ${originTag}): ${parts.join(" · ")}.${detail}`.trim();
}

export const pediatricModes = [
  ["medication", "Medicamento (mg → mL)"],
  ["volume", "Volume por peso (mL/kg)"],
] as const;
export const pediatricRules = [
  ["per_dose", "mg/kg/dose"],
  ["per_day", "mg/kg/dia"],
] as const;

type PediatricKind = PediatricCheckInput["kind"];
type PediatricRule = Extract<PediatricCheckInput, { kind: "medication" }>["rule"];
type PediatricField = readonly [name: string, label: string, kind: "decimal" | "text" | "url"];

const commonFields = [
  ["ageMonths", "Idade atual (meses)", "decimal"],
  ["weightKg", "Peso atual (kg)", "decimal"],
  ["minimumAgeMonths", "Idade mínima segundo a fonte (meses)", "decimal"],
  ["indication", "Indicação ou contexto conferido", "text"],
] as const satisfies readonly PediatricField[];
const medicationFields = [
  ["medicine", "Medicamento e apresentação", "text"],
  ["mgKg", "Valor da regra (mg/kg)", "decimal"],
  ["administrationsPerDay", "Administrações por dia", "decimal"],
  ["maximumMgPerDose", "Limite por administração (mg)", "decimal"],
  ["maximumMgPerDay", "Limite diário (mg/dia)", "decimal"],
  ["strengthMg", "Concentração da apresentação (mg)", "decimal"],
  ["strengthMl", "Volume da apresentação (mL)", "decimal"],
  ["dropsPerMl", "Gotas por mL do produto (opcional)", "decimal"],
] as const satisfies readonly PediatricField[];
const volumeFields = [
  ["mlKg", "Volume confirmado (mL/kg)", "decimal"],
  ["maximumMl", "Limite por administração (mL)", "decimal"],
] as const satisfies readonly PediatricField[];
const sourceFields = [
  ["sourceDocument", "Documento, versão e data", "text"],
  ["sourceLocation", "Seção ou página da fonte", "text"],
  ["sourceUrl", "URL HTTPS da fonte", "url"],
] as const satisfies readonly PediatricField[];

export function pediatricFields(kind: PediatricKind) {
  return [
    ...commonFields,
    ...(kind === "medication" ? medicationFields : volumeFields),
    ...sourceFields,
  ];
}

export function parsePediatricFields(
  kind: PediatricKind,
  rule: PediatricRule,
  fields: Record<string, string>,
) {
  const input = Object.fromEntries(
    pediatricFields(kind).flatMap(([name, , format]) => {
      const value = fields[name]?.trim();
      if (!value && name === "dropsPerMl") return [];
      return [
        [
          name,
          format === "decimal" ? (value ? Number(value.replace(",", ".")) : undefined) : value,
        ],
      ];
    }),
  );
  const result = Schema.decodeUnknownOption(PediatricCheckInput)({ ...input, kind, rule });
  if (result._tag === "None")
    throw new Error("Preencha os campos obrigatórios com valores válidos.");
  return result.value;
}

const format = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 4 });

export function pediatricResultText(result: PediatricCheckResult) {
  if (result.kind === "blocked") return result.message;
  if (result.kind === "volume") return `${format.format(result.ml)} mL de volume teórico.`;
  const drops =
    result.dropsPerDose === undefined
      ? ""
      : ` · ${format.format(result.dropsPerDose)} gotas teóricas por administração`;
  return `${format.format(result.mgPerDose)} mg · ${format.format(result.mlPerDose)} mL por administração · ${format.format(result.mgPerDay)} mg/dia · ${format.format(result.concentrationMgMl)} mg/mL${drops}`;
}
