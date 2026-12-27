import type { SourceConflict } from "@pluma/contracts/ai/scribe";
import type { EvidenceRef } from "@pluma/contracts/primitives/provenance";
import { normalize } from "./acoustic-clause";

interface Claim {
  readonly fact: string;
  readonly scope: string;
  readonly denied: boolean;
  readonly value?: string;
}

const fieldPrefix =
  /^(?:nota|observac(?:ao|oes)|alergias|medicac(?:ao|oes)|medicamentos?|sinais? vitais?|exame(?: fisico)?|avaliacao|conduta|plano|motivo|queixa(?: principal)?|historia(?: da doenca atual)?|antecedentes?|resultados?(?: laboratoriais?)?|laboratorio|correcao|retificacao|atualizacao|revisao|evolucao)(?: registrad[oa] pel[oa] medic[oa])?\s*:\s*/iu;

function stripFieldPrefix(statement: string) {
  let clean = statement
    .trim()
    .normalize("NFD")
    .replaceAll(/\p{M}/gu, "")
    .toLocaleLowerCase("pt-BR");
  while (fieldPrefix.test(clean)) clean = clean.replace(fieldPrefix, "").trim();
  return clean;
}

const clinicalTerms =
  /\b(?:cansac[oa]s?|cansad[oa]s?|astenia|fadiga|febre|tosse|dispneia|falta de ar|dor de cabeca|dor|cefaleia|nauseas?|vomit[oa]s?|vomitou|diarreia|tontura|vertigem|sangramento|hemorragia|palpitacoes?|edema|calafrios|desmaios?|sincope)\b/gu;
const assertion =
  /\b(?:(?<denial>nao (?:refere|relata|apresenta|sente|tem|possui|mantem|ha|usa|toma|utiliza|esta com)|nega|negou|sem|ausencia de|nenhum[as]?)|refere|referiu|relata|relatou|registra|indica|menciona|apresenta|apresentou|sente|sinto|tem|tenho|possui|mantem|esta com|anda|com|apenas|somente|so(?: mesmo)?)\b/gu;
const unasserted =
  /\b(?:mae|pai|irmao|irma|familiares?|filh[oa]|acompanhante|espos[ao]|marido|conjuge|vizinh\w*|avo|ti[oa]|prim[oa]|cuidador\w*|suspeita|talvez|possivel|poderia|exemplo|hipotetic[oa]|supondo|investigar|orientad[oa] a|avaliar se|nao (?:descarta|nega|registra|indica|menciona)|notou|perguntou|confirmar se|no passado|anteriormente|antigamente|ontem|teve|tinha|suspendeu)\b/u;
const conditionalStart = /^\s*(?:se|caso|quando)\s+/u;
const nonMedicationWord =
  /^(?:refere|referiu|relata|relatou|apresenta|apresentou|possui|mantem|esta|estava|tomava|usava|teve|tinha|paciente|dose|cerca|apenas|somente|mais|menos|para|sobre|entre)$/u;

function statements(text: string) {
  return text.split(/\r?\n+|(?<=[.!?;])\s+|(?<=,)\s+(?=(?:mas|porém|apenas|somente|só)\s)/iu);
}

function concept(term: string) {
  if (/^(?:cans|asten)/u.test(term)) return "fadiga";
  if (term === "falta de ar") return "dispneia";
  if (term === "dor de cabeca") return "cefaleia";
  if (term === "nauseas") return "nausea";
  if (term === "sangramento" || term === "hemorragia") return "sangramento";
  return term;
}

function claims(statement: string): Claim[] {
  const clean = stripFieldPrefix(statement);
  const text = normalize(clean);
  if (statement.trimEnd().endsWith("?") || unasserted.test(text) || conditionalStart.test(text))
    return [];
  const result: Claim[] = [];
  for (const match of clean.matchAll(
    /(?<![a-z0-9])(?:pressao arterial|pa)\s*:?\s*(\d{2,3})\s*\/\s*(\d{2,3})(?:\s*(mmhg))?(?![a-z0-9])/gu,
  )) {
    result.push({
      fact: "vital:pa",
      scope: "",
      denied: false,
      value: `${match[1]}/${match[2]}${match[3] ? " mmhg" : ""}`,
    });
  }
  for (const match of clean.matchAll(
    /(?<![a-z0-9])(?:frequencia cardiaca|fc)\s*:?\s*(\d+(?:[.,]\d+)?)(?:\s*(bpm))?(?![a-z0-9])/gu,
  )) {
    result.push({
      fact: "vital:fc",
      scope: "",
      denied: false,
      value: `${match[1]!.replace(",", ".")}${match[2] ? " bpm" : ""}`,
    });
  }
  for (const match of clean.matchAll(
    /(?<![a-z0-9])(?:frequencia respiratoria|fr)\s*:?\s*(\d+(?:[.,]\d+)?)(?:\s*(irpm))?(?![a-z0-9])/gu,
  )) {
    result.push({
      fact: "vital:fr",
      scope: "",
      denied: false,
      value: `${match[1]!.replace(",", ".")}${match[2] ? " irpm" : ""}`,
    });
  }
  for (const match of text.matchAll(clinicalTerms)) {
    const before = text.slice(0, match.index).trim();
    const after = text.slice(match.index + match[0].length).trim();
    const verb = Array.from(before.matchAll(assertion)).at(-1);
    if (!verb && before && !/^(?:[oa] )?paciente$/u.test(before)) continue;
    const denied = Boolean(verb?.groups?.denial) || /^(?:ausente|negativ[oa])\b/u.test(after);
    const negationObject = verb && before.slice(verb.index + verb[0].length).trim();
    if (
      verb?.groups?.denial &&
      negationObject
        ?.replaceAll(clinicalTerms, "")
        .replace(/\b(?:e|ou|nem|de|qualquer)\b/gu, "")
        .trim()
    )
      continue;
    const fact = concept(match[0]);
    const scope =
      /^(?:(?:leve|intensa?|aguda?|cronica?) )?((?:ao|quando|no|na|nos|nas|em) .+?)(?=\b(?:mas|porem|sem|somente|refere|nega)\b|$)/u
        .exec(after)?.[1]
        ?.trim() ??
      /^(?:limitante|produtiva|seca|intensa)\b/u.exec(after)?.[0] ??
      "";
    result.push({ fact, scope, denied });
  }
  const direct =
    /^(?:(?:[oa] )?paciente )?(?:(?<denial>nega|negou|sem|nao (?:refere|relata|tem|possui|mantem|sente|apresenta|esta com))|refere|referiu|relata|relatou|tem|possui|mantem|sente|apresenta|apresentou|esta com) (?<fact>\p{L}{4,})$/u.exec(
      text,
    )?.groups;
  if (direct?.fact && result.length === 0)
    result.push({ fact: concept(direct.fact), scope: "", denied: Boolean(direct.denial) });
  const trailingPolarity =
    /^(?:(?:[oa] )?paciente )?(?<fact>[a-z][a-z0-9 -]{2,}?)\s+(?<pol>presente|ausente|positiv[oa]|negativ[oa])$/u.exec(
      text,
    )?.groups;
  if (trailingPolarity?.fact && trailingPolarity.pol && result.length === 0) {
    result.push({
      fact: concept(trailingPolarity.fact.trim()),
      scope: "",
      denied: /^(?:ausente|negativ)/u.test(trailingPolarity.pol),
    });
  }
  const impact = /\b(?:sem|nega) impacto (?:em|nas) (?:suas )?atividades (?:domesticas|de casa)\b/u;
  if (
    impact.test(text) ||
    /\bparar para descansar antes de terminar (?:as )?tarefas de casa\b/u.test(text)
  )
    result.push({ fact: "atividades domésticas", scope: "", denied: impact.test(text) });

  const dosedDrugs = new Set<string>();
  for (const match of text.matchAll(
    /\b(?:(?<denial>nao|nega|negou|sem) )?(?:(?:usa|uso de|toma|utiliza|em uso de|faz uso de|mantem(?: uso de)?) )?(?<target>\p{L}{4,}) (?<amount>\d+(?:[.,]\d+)?) (?<unit>mg|mcg|g|ui|ml)(?=$| (?:ao dia|por dia|diariamente|vo|v o|ev|iv|im|sc|sl|oral|via oral)\b)/gu,
  )) {
    const target = match.groups?.target;
    if (!target || nonMedicationWord.test(target)) continue;
    dosedDrugs.add(target);
    result.push({
      fact: `medicamento:${target}`,
      scope: "",
      denied: Boolean(match.groups?.denial),
      ...(match.groups?.denial
        ? {}
        : { value: `${match.groups!.amount!.replace(",", ".")} ${match.groups!.unit!}` }),
    });
  }
  for (const match of text.matchAll(
    /\b(?:(?<denial>nao|nega|negou|sem) )?(?<exposure>usa|uso de|toma|utiliza|mantem(?: uso de)?|alergia a) (?:a |o )?(?<targets>\p{L}{4,}(?: (?:e|ou|nem) \p{L}{4,})*)\b/gu,
  )) {
    const { groups } = match;
    if (!groups?.targets) continue;
    const after = text.slice(match.index + match[0].length).trim();
    const denied = Boolean(groups.denial) || /^(?:negativ[oa]|ausente)\b/u.test(after);
    const exposure = groups.exposure === "alergia a" ? "alergia" : "medicamento";
    for (const target of groups.targets.split(/ (?:e|ou|nem) /u)) {
      if (exposure === "medicamento" && dosedDrugs.has(target)) continue;
      result.push({ fact: `${exposure}:${target}`, scope: "", denied });
    }
  }
  return result;
}

function covers(general: Claim, specific: Claim) {
  return general.fact === specific.fact && (!general.scope || general.scope === specific.scope);
}

function contradicts(a: Claim, b: Claim) {
  if (a.fact === b.fact && a.value !== undefined && b.value !== undefined)
    return a.value !== b.value;
  return a.denied !== b.denied && (a.denied ? covers(a, b) : covers(b, a));
}

export function protectScribeNotes(manualSections: Readonly<Record<string, string>>) {
  const notes = Object.entries(manualSections).flatMap(([field, manualValue]) =>
    statements(manualValue).flatMap((statement) =>
      claims(statement).map((claim) => ({ field, manualValue, claim })),
    ),
  );
  const reported = new Set<string>();
  return (
    text: string,
    refs: readonly EvidenceRef[],
    competingSource: SourceConflict["competingSource"],
  ) => {
    const sources = refs
      .filter((ref) => ref.sourceKind === competingSource)
      .map((ref) => ({
        ref,
        claims: statements(ref.excerpt ?? "").flatMap(claims),
      }));
    const conflicts: SourceConflict[] = [];
    const clauses = statements(text);
    const kept = clauses.filter((statement) => {
      let isContradictory = false;
      for (const claim of claims(statement)) {
        const agrees = notes.some(
          (note) =>
            note.claim.denied === claim.denied &&
            note.claim.value === claim.value &&
            covers(note.claim, claim),
        );
        if (agrees) continue;
        for (const note of notes) {
          if (!contradicts(note.claim, claim)) continue;
          isContradictory = true;
          const evidence = sources.find(({ claims: sourceClaims }) =>
            sourceClaims.some(
              (source) =>
                source.denied === claim.denied &&
                source.value === claim.value &&
                covers(claim, source) &&
                contradicts(note.claim, source),
            ),
          )?.ref;
          const key = `${note.field}\0${claim.fact}\0${claim.scope}\0${competingSource}`;
          if (!evidence || reported.has(key)) continue;
          reported.add(key);
          conflicts.push({
            field: note.field,
            manualValue: note.manualValue,
            competingSource,
            competingValue: statement.trim(),
            resolution: "kept_manual",
            evidence,
          });
        }
      }
      return !isContradictory;
    });
    return {
      text:
        kept.length === clauses.length
          ? text
          : kept.map((clause) => clause.trim().replace(/[;,]$/u, ".")).join(" "),
      conflicts,
    };
  };
}

export function concordantScribeClaims(manual: string, competing: string) {
  const original = statements(manual).flatMap(claims);
  const other = statements(competing).flatMap(claims);
  return (
    normalize(stripFieldPrefix(manual)) === normalize(stripFieldPrefix(competing)) ||
    (original.some((expected) =>
      other.some(
        (claim) =>
          expected.denied === claim.denied &&
          expected.value === claim.value &&
          (covers(expected, claim) || covers(claim, expected)),
      ),
    ) &&
      !original.some((expected) => other.some((claim) => contradicts(expected, claim))))
  );
}
