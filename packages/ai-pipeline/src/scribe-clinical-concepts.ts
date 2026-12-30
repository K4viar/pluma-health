import { foldPtBr } from "@pluma/shared/text";

const clinicalFieldPrefix =
  /^(?:nota|observac(?:ao|oes)|observa[cç](?:[aã]o|[oõ]es)|alergias|medicac(?:ao|oes)|medica[cç](?:[aã]o|[oõ]es)|medicamentos?|sinais? vitais?|exame(?: f[ií]sico)?|avaliac(?:ao|oes)|avalia[cç](?:[aã]o|[oõ]es)|conduta|plano|motivo|queixa(?: principal)?|hist[oó]ria(?: da doen[cç]a atual)?|antecedentes?|resultados?(?: laboratoriais?)?|laborat[oó]rio|corre[cç][aã]o|retifica[cç][aã]o|atualiza[cç][aã]o|revis[aã]o|evolu[cç][aã]o)(?: registrad[oa] pel[oa] m[eé]dic[oa])?\s*:\s*/iu;

export function stripClinicalFieldPrefix(text: string): string {
  let clean = text.trim();
  while (clinicalFieldPrefix.test(clean)) clean = clean.replace(clinicalFieldPrefix, "").trim();
  return clean;
}

export function stripFoldedFieldPrefix(text: string): string {
  return stripClinicalFieldPrefix(foldPtBr(text));
}

export function canonicalizeClinicalSynonyms(folded: string): string {
  return folded
    .replace(/\b(?:cansac[oa]s?|cansad[oa]s?|astenia)\b/gu, "fadiga")
    .replace(/\bfalta de ar\b/gu, "dispneia")
    .replace(/\bdor de cabeca\b/gu, "cefaleia")
    .replace(/\bnauseas\b/gu, "nausea")
    .replace(/\bhemorragia\b/gu, "sangramento")
    .replace(/\bpressao arterial\b/gu, "pa")
    .replace(/\bfrequencia cardiaca\b/gu, "fc")
    .replace(/\bfrequencia respiratoria\b/gu, "fr")
    .replace(/\balergias\b/gu, "alergia");
}

function isSpecificAllergyFact(fact: string): boolean {
  return fact.startsWith("alergia:") || fact.startsWith("alergia a ");
}

export function allergyClaimsConflict(
  a: { readonly fact: string; readonly denied: boolean },
  b: { readonly fact: string; readonly denied: boolean },
): boolean {
  return (
    (a.fact === "alergia" && isSpecificAllergyFact(b.fact) && a.denied && !b.denied) ||
    (b.fact === "alergia" && isSpecificAllergyFact(a.fact) && b.denied && !a.denied)
  );
}
