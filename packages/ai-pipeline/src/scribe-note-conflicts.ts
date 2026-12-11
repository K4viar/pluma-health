import type { SourceConflict } from "@pluma/contracts/ai/scribe";
import type { EvidenceRef } from "@pluma/contracts/primitives/provenance";
import { normalize } from "./acoustic-clause";

interface Claim {
  readonly fact: string;
  readonly scope: string;
  readonly denied: boolean;
}

const clinicalTerms =
  /\b(?:cansac[oa]s?|cansad[oa]s?|astenia|fadiga|febre|tosse|dispneia|falta de ar|dor de cabeca|dor|cefaleia|nauseas?|vomit[oa]s?|vomitou|diarreia|tontura|vertigem|sangramento|hemorragia|palpitacoes?|edema|calafrios|desmaios?|sincope)\b/gu;
const assertion =
  /\b(?:(?<denial>nao (?:refere|relata|apresenta|sente|tem|ha|usa|toma|utiliza)|nega|negou|sem|ausencia de|nenhum[as]?)|refere|relata|registra|indica|menciona|apresenta|sente|sinto|tem|tenho|possui|anda|com|apenas|somente|so(?: mesmo)?)\b/gu;
const unasserted =
  /\b(?:mae|pai|irmao|irma|familiares?|filh[oa]|suspeita|talvez|possivel|poderia|investigar|orientad[oa] a|avaliar se|nao (?:descarta|nega|registra|indica|menciona)|notou|perguntou|confirmar se|no passado|anteriormente|antigamente|ontem|teve|tinha|suspendeu)\b/u;

function statements(text: string) {
  return text.split(/\n+|(?<=[.!?;])\s+|(?<=,)\s+(?=(?:mas|porém|apenas|somente|só)\s)/iu);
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
  const text = normalize(statement);
  if (statement.trimEnd().endsWith("?") || unasserted.test(text)) return [];
  const result: Claim[] = [];
  for (const match of text.matchAll(clinicalTerms)) {
    const before = text.slice(0, match.index).trim();
    const after = text.slice(match.index + match[0].length).trim();
    const verb = Array.from(before.matchAll(assertion)).at(-1);
    if (!verb && before && !/^(?:[oa] )?paciente$/u.test(before)) continue;
    const denied = Boolean(verb?.groups?.denial);
    const negationObject = verb && before.slice(verb.index + verb[0].length).trim();
    if (
      denied &&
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
    /^(?:(?:[oa] )?paciente )?(?:(?<denial>nega|sem|nao (?:refere|relata|tem|sente|apresenta))|refere|relata|tem|sente|apresenta) (?<fact>\p{L}{4,})$/u.exec(
      text,
    )?.groups;
  if (direct?.fact && result.length === 0)
    result.push({ fact: concept(direct.fact), scope: "", denied: Boolean(direct.denial) });
  const impact = /\b(?:sem|nega) impacto (?:em|nas) (?:suas )?atividades (?:domesticas|de casa)\b/u;
  if (
    impact.test(text) ||
    /\bparar para descansar antes de terminar (?:as )?tarefas de casa\b/u.test(text)
  )
    result.push({ fact: "atividades domésticas", scope: "", denied: impact.test(text) });

  for (const { groups } of text.matchAll(
    /\b(?:(?<denial>nao|nega|sem) )?(?<exposure>usa|uso de|toma|utiliza|alergia a) (?:a |o )?(?<targets>\p{L}{4,}(?: (?:e|ou|nem) \p{L}{4,})*)\b/gu,
  )) {
    if (!groups?.targets) continue;
    const exposure = groups.exposure === "alergia a" ? "alergia" : "medicamento";
    for (const target of groups.targets.split(/ (?:e|ou|nem) /u))
      result.push({ fact: `${exposure}:${target}`, scope: "", denied: Boolean(groups.denial) });
  }
  const dose = /^(?<target>\p{L}{4,}) \d+(?:[.,]\d+)? (?:mg|mcg|g|ui)(?: |$)/u.exec(text)?.groups;
  if (dose?.target) result.push({ fact: `medicamento:${dose.target}`, scope: "", denied: false });
  return result;
}

function covers(general: Claim, specific: Claim) {
  return general.fact === specific.fact && (!general.scope || general.scope === specific.scope);
}

function contradicts(a: Claim, b: Claim) {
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
          (note) => note.claim.denied === claim.denied && covers(note.claim, claim),
        );
        if (agrees) continue;
        for (const note of notes) {
          if (!contradicts(note.claim, claim)) continue;
          isContradictory = true;
          const evidence = sources.find(({ claims: sourceClaims }) =>
            sourceClaims.some(
              (source) =>
                source.denied === claim.denied &&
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
  const prefix = /^(?:motivo|avaliacao|conduta|nota)(?: registrad[oa] pel[oa] medic[oa])?\s*:\s*/iu;
  const original = statements(manual).flatMap(claims);
  const other = statements(competing).flatMap(claims);
  return (
    normalize(manual.replace(prefix, "")) === normalize(competing.replace(prefix, "")) ||
    (original.some((expected) =>
      other.some(
        (claim) =>
          expected.denied === claim.denied && (covers(expected, claim) || covers(claim, expected)),
      ),
    ) &&
      !original.some((expected) => other.some((claim) => contradicts(expected, claim))))
  );
}
