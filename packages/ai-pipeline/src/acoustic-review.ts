import {
  acousticProposalReviewFields,
  type AcousticUncertainty,
  PendingReviewItem,
} from "@pluma/contracts/realtime/audio-stream";
import { Schema, SchemaGetter } from "effect";

import {
  acousticClause,
  claim,
  clauseBounds,
  contains,
  explicitMedicationDenial,
  location,
  normalize,
  type AcousticTurn,
} from "./acoustic-clause";

export { acousticClause, type AcousticTurn } from "./acoustic-clause";

export const modelAudioReviewFields = {
  ...acousticProposalReviewFields,
  pendingReview: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        ...PendingReviewItem.fields,
        clinicalImpact: Schema.Literals(["high", "medium", "low"]),
      }),
    ).pipe(
      Schema.decodeTo(Schema.Array(PendingReviewItem), {
        decode: SchemaGetter.transform((items) => items.filter(Schema.is(PendingReviewItem))),
        encode: SchemaGetter.passthrough(),
      }),
    ),
  ),
};

interface ReviewTarget {
  readonly domain: PendingReviewItem["targetDomain"];
  readonly path: string;
  readonly text: string;
  readonly sourceIds?: readonly string[];
  readonly evidenceText?: string;
  readonly criticalTerms?: readonly string[];
  readonly pendingReview?: readonly PendingReviewItem[];
}

export const acousticReviewInstructions = [
  "As marcações <amb> são dúvidas acústicas. alt lista alternativas, e conf é uma medida acústica não calibrada.",
  "As anotações manuais do médico prevalecem sobre o prontuário estruturado e o áudio. Se uma nota afirmar, corrigir ou negar diretamente o mesmo fato, use a nota, liste o ID em resolvedByDoctorNoteIds e não gere pendência para ele.",
  "Nunca adivinhe, substitua ou oculte um termo duvidoso que mude sintoma, polaridade, fármaco, dose, unidade, variável de escore ou conduta. Descarte variações sem consequência clínica.",
  "Para cada seção, variável ou item que dependa de uma dúvida aberta, anexe pendingReview com o uncertaintyId literal, targetDomain, targetPath, clinicalImpact (high ou medium) e reason em português. Cite o texto sem copiar as marcações.",
].join(" ");

const open = (span: AcousticUncertainty) => span.status === undefined || span.status === "open";
const choices = (span: AcousticUncertainty) => [
  span.surfaceText,
  ...span.alternatives.map(({ text }) => text),
];

function xml(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function attribute(text: string) {
  return xml(text).replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

function tag(span: AcousticUncertainty, unlocated = false) {
  const alternatives = span.alternatives
    .map(({ text }) => attribute(text).replaceAll("|", "&#124;"))
    .join("|");
  const position = unlocated ? ' position="unknown"' : "";
  const attrs = `id="${attribute(span.id)}"${position}`;
  if (span.kind === "deletion") return `<amb ${attrs} kind="omission" alt="${alternatives}" />`;
  const conf = span.wordConfidence === null ? "" : ` conf="${span.wordConfidence}"`;
  return `<amb ${attrs} alt="${alternatives}"${conf}>${xml(span.surfaceText)}</amb>`;
}

function render(turn: AcousticTurn, marked: boolean, bounds?: readonly [number, number]) {
  const chars = Array.from(turn.text);
  const literal = (value: string) => (marked ? xml(value) : value);
  const loose: string[] = [];
  const spans = (turn.uncertainties ?? [])
    .flatMap((span) => {
      const at = span.noteScope === "clause" ? clauseBounds(turn, span) : location(turn, span);
      if (bounds && (!at || at[0] < bounds[0] || at[1] > bounds[1])) return [];
      if (at) return [{ span, at }];
      if (marked && open(span)) loose.push(tag(span, true));
      else if (!open(span) && span.chosenText !== undefined && span.chosenText !== span.surfaceText)
        loose.push(`[Trecho revisado: ${literal(span.chosenText)}]`);
      return [];
    })
    .toSorted((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1]);
  let cursor = bounds?.[0] ?? 0;
  let text = "";
  for (const {
    span,
    at: [start, end],
  } of spans) {
    if (
      start < cursor ||
      end > chars.length ||
      (span.noteScope !== "clause" && chars.slice(start, end).join("") !== span.surfaceText)
    )
      throw new Error("Posição de revisão acústica inválida.");
    text += literal(chars.slice(cursor, start).join(""));
    if (marked && open(span)) text += tag(span);
    else {
      let chosen = open(span) ? span.surfaceText : (span.chosenText ?? span.surfaceText);
      if (start === end && chosen) {
        if (/[\p{L}\p{N}]$/u.test(chars[start - 1] ?? "")) chosen = " " + chosen;
        if (/^[\p{L}\p{N}]/u.test(chars[end] ?? "")) chosen += " ";
      }
      text += literal(chosen);
    }
    cursor = end;
  }
  return [text + literal(chars.slice(cursor, bounds?.[1]).join("")), ...loose]
    .filter(Boolean)
    .join("\n");
}

export const serializeAcousticTurn = (turn: AcousticTurn) => render(turn, true);
export const reviewedTurnText = (turn: AcousticTurn) => render(turn, false);
export function reviewedAcousticClause(turn: AcousticTurn, span: AcousticUncertainty) {
  const bounds = clauseBounds(turn, span);
  return bounds ? render(turn, false, bounds) : "";
}

const negative = /\b(?:nao|nega|negou|negativo|negativa|ausencia|sem|nunca)\b/u;
const polarity = /\b(?:insegur[ao]|inseguranca|segur[ao]|positivo|negativo|presente|ausente)\b/u;
const numeric = /\b\d/u;
const unit = /^(?:mg|mcg|g|kg|ml|l|ui|mmhg|bpm|irpm|mmol|meq|unidades?|%)$/u;
const dose = /\b\d+(?:[,.]\d+)?\s*(?:mg|mcg|g|ml|ui|unidades?)\b/u;
const medicationUse = /\b(?:us[ao]|tom[ao]|utiliz[ao]|uso de|medicacao|medicamento)\b/u;
const nonPatient = /\b(?:mae|pai|irmao|irma|filho|filha|familiar|familiares)\b/u;
const uncertainNote =
  /\b(?:duvida|talvez|possivel|suspeita|avaliar se|considerar|investigar|confirmar se)\b/u;
const functionWord =
  /^(?:a|o|as|os|um|uma|e|em|de|do|da|dos|das|por|com|para|que|se|ao|isso|mais|mesmo)$/u;
const genericDoseAnchor =
  /^(?:dose|doses|valor|valores|comprimido|comprimidos|capsula|capsulas|gota|gotas|vezes|dia|dias|hora|horas|noite|manha|tarde|atual|atualizada|confirmada|confirmado|mantida|mantido|manter|mantem|manteve|prescrita|prescrito|prescricao|posologia|esquema|terapia|tratamento|receita|uso|usar|usando|utiliza|utilizando|utilizar|toma|tomar|tomando|iniciar|iniciado|aumentar|reduzir|passar|continuar|continua|seguir|segue|trocar|trocado|substituir|ajustar|ajustada|ajustado|administrar|administrado|aplicar|aplicado|ingerir|ingerido|fazer|feito|receber|recebendo|sodica|sodico|potassica|potassico|oral|sublingual|venosa|endovenosa|intravenosa|intramuscular|subcutanea|topica|nasal|inalatoria|retal|diaria|diario|inicial|unica|unico|maxima|maximo|minima|minimo|total|solucao|ampola|ampolas|frasco|frascos|xarope|suspensao|injetavel|revestido|revestidos|liberacao|prolongada|lenta|rapida|simples|composto|composta|sache|saches|adesivo|adesivos|pomada|creme|colirio|spray|jato|jatos|inalacao|meio|meia|cada|cerca|aproximadamente|pelo|menos|mais|outro|outra|novo|nova|anterior|medicacao|medicamento|farmaco|droga|drogas|remedio|para|com|de|em)$/u;
const historical =
  /\b(?:previo|previa|previamente|antigamente|anteriormente|usava|tomava|suspenso|suspensa|suspendeu|suspender|planeja|planejado)\b/u;
const clauseContextReset =
  /\b(?:hoje|atual|atualmente|agora|mantem|em uso|iniciou|mas|porem|entretanto|todavia|paciente)\b/u;

function anchorBeforeQuantity(text: string, quantityTerm: string): string | undefined {
  const tokens = text.split(" ").filter(Boolean);
  const qtyTokens = quantityTerm.split(" ").filter(Boolean);
  if (!qtyTokens.length) return undefined;
  for (let i = 1; i <= tokens.length - qtyTokens.length; i++) {
    let matches = true;
    for (let j = 0; j < qtyTokens.length; j++) {
      if (tokens[i + j] !== qtyTokens[j]) {
        matches = false;
        break;
      }
    }
    if (!matches) continue;
    const prev = tokens[i - 1]!;
    if (
      prev.length >= 4 &&
      !numeric.test(prev) &&
      !unit.test(prev) &&
      !functionWord.test(prev) &&
      !genericDoseAnchor.test(prev)
    ) {
      return prev;
    }
  }
  return undefined;
}

function clauses(text: string) {
  return text
    .split(/(?<!\d)\.|\.(?!\d)|[;!?\n]+/u)
    .map((line) => line.trim())
    .filter(Boolean);
}

function subclauses(text: string) {
  return text
    .split(/(?<!\d),(?!\d)/u)
    .map((part) => part.trim())
    .filter(Boolean);
}

function localAcousticSubclause(
  turn: AcousticTurn,
  span: AcousticUncertainty,
  replacement?: string,
) {
  return localAcousticSubclauseWithPrefix(turn, span, replacement).subclause;
}

function localAcousticSubclauseWithPrefix(
  turn: AcousticTurn,
  span: AcousticUncertainty,
  replacement?: string,
) {
  const clause = clauseBounds(turn, span);
  const at = location(turn, span);
  if (!clause || !at) return { prefix: "", subclause: acousticClause(turn, span, replacement) };
  const chars = Array.from(turn.text);
  const raw = chars.slice(clause[0], clause[1]).join("");
  const relStart = at[0] - clause[0];
  const relEnd = at[1] - clause[0];
  const rawChars = Array.from(raw);
  let start = 0;
  let end = rawChars.length;
  for (let i = relStart - 1; i >= 0; i--) {
    if (
      rawChars[i] === "," &&
      !(/\d/u.test(rawChars[i - 1] ?? "") && /\d/u.test(rawChars[i + 1] ?? ""))
    ) {
      start = i + 1;
      break;
    }
  }
  for (let i = relEnd; i < rawChars.length; i++) {
    if (
      rawChars[i] === "," &&
      !(/\d/u.test(rawChars[i - 1] ?? "") && /\d/u.test(rawChars[i + 1] ?? ""))
    ) {
      end = i;
      break;
    }
  }
  const prefix = rawChars.slice(0, start).join("").trim();
  const subclause =
    replacement === undefined
      ? rawChars.slice(start, end).join("").trim()
      : [
          rawChars.slice(start, relStart).join(""),
          replacement,
          rawChars.slice(relEnd, end).join(""),
        ]
          .join("")
          .trim();
  return { prefix, subclause };
}

function noteSubclausesWithContext(note: string) {
  const items: {
    readonly raw: string;
    readonly part: string;
    readonly nonPatient: boolean;
    readonly historical: boolean;
    readonly uncertain: boolean;
    readonly negative: boolean;
  }[] = [];
  for (const clause of clauses(note)) {
    let clauseNonPatient = false;
    let clauseHistorical = false;
    let clauseUncertain = false;
    let clauseNegative = false;
    for (const raw of subclauses(clause)) {
      const part = claim(raw);
      if (!part) continue;
      if (clauseContextReset.test(part)) {
        clauseNonPatient = false;
        clauseHistorical = false;
        clauseUncertain = false;
        clauseNegative = false;
      }
      clauseNonPatient = clauseNonPatient || nonPatient.test(part);
      clauseHistorical = clauseHistorical || historical.test(part);
      clauseUncertain = clauseUncertain || uncertainNote.test(part);
      clauseNegative = clauseNegative || negative.test(part);
      items.push({
        raw,
        part,
        nonPatient: clauseNonPatient,
        historical: clauseHistorical,
        uncertain: clauseUncertain,
        negative: clauseNegative,
      });
    }
  }
  return items;
}

function hasConcentrationRatioAfterUnit(raw: string, unitToken: string): boolean {
  return new RegExp(`\\b${RegExp.escape(unitToken)}\\s*/`, "iu").test(raw);
}

function verifyNote(turn: AcousticTurn, span: AcousticUncertainty, notes: readonly string[]) {
  const source = claim(acousticClause(turn, span));
  if (!source) return undefined;
  const localSpan = localAcousticSubclauseWithPrefix(turn, span);
  const localSource = claim(localSpan.subclause);
  const localPrefix = claim(localSpan.prefix);
  const localResets = clauseContextReset.test(localSource);
  const localNonPatient =
    nonPatient.test(localSource) || (!localResets && nonPatient.test(localPrefix));
  const localHistorical =
    historical.test(localSource) || (!localResets && historical.test(localPrefix));
  const matches = new Map<string, string>();
  const contradictory = new Set<string>();
  const candidates = new Set(choices(span));
  if (/^\d+(?:[.,]\d+)?$/u.test(span.surfaceText)) {
    const marker = "valoracustico";
    const pattern = claim(acousticClause(turn, span, marker));
    const [prefix, suffix] = pattern.split(marker);
    if (prefix !== undefined && suffix !== undefined && (prefix.trim() || suffix.trim())) {
      const template = new RegExp(
        "^" + RegExp.escape(prefix) + "(\\d+(?:[.,]\\d+)?)" + RegExp.escape(suffix) + "$",
        "u",
      );
      for (const note of notes) {
        const match = template.exec(claim(note));
        if (match?.[1]) candidates.add(match[1]);
      }
    }
  }
  for (const candidate of candidates) {
    const term = claim(candidate);
    if (functionWord.test(term)) continue;
    const corrected = claim(acousticClause(turn, span, candidate));
    const localCorrected = claim(localAcousticSubclause(turn, span, candidate));
    const localCorrectedNegative =
      negative.test(localCorrected) || (!localResets && negative.test(localPrefix));
    const doseInSource = dose.exec(source)?.[0];
    const quantity = numeric.test(term) || unit.test(term);
    const otherWords = claim(acousticClause(turn, span, "")).split(" ");
    if (
      quantity &&
      !otherWords.some(
        (word) =>
          word.length >= 2 && !numeric.test(word) && !unit.test(word) && !functionWord.test(word),
      )
    )
      continue;
    const expectedUnit =
      localCorrected.split(" ").find((word) => unit.test(word)) ??
      corrected.split(" ").find((word) => unit.test(word)) ??
      source.split(" ").find((word) => unit.test(word));
    const anchor = quantity ? anchorBeforeQuantity(localCorrected, term) : undefined;
    const sourceIsConcentration =
      expectedUnit !== undefined &&
      hasConcentrationRatioAfterUnit(localSpan.subclause, expectedUnit);
    const requiredPhrase =
      anchor !== undefined
        ? expectedUnit !== undefined && !contains(term, expectedUnit)
          ? `${anchor} ${term} ${expectedUnit}`
          : `${anchor} ${term}`
        : undefined;
    for (const note of notes) {
      const words = claim(note);
      const exactClaim = corrected !== term && contains(words, corrected);
      const matchingNotePart =
        quantity && anchor !== undefined && requiredPhrase !== undefined
          ? noteSubclausesWithContext(note).find(
              ({ raw, part }) =>
                contains(part, requiredPhrase) &&
                (expectedUnit === undefined ||
                  hasConcentrationRatioAfterUnit(raw, expectedUnit) === sourceIsConcentration) &&
                !Array.from(candidates).some((other) => {
                  const otherTerm = claim(other);
                  if (otherTerm === term) return false;
                  const otherPhrase =
                    expectedUnit !== undefined && !contains(otherTerm, expectedUnit)
                      ? `${anchor} ${otherTerm} ${expectedUnit}`
                      : `${anchor} ${otherTerm}`;
                  return contains(part, otherPhrase);
                }),
            )
          : undefined;
      const sameAnchorQuantity =
        matchingNotePart !== undefined &&
        matchingNotePart.nonPatient === localNonPatient &&
        matchingNotePart.historical === localHistorical &&
        !matchingNotePart.uncertain;
      if (sameAnchorQuantity) {
        if (matchingNotePart.negative !== localCorrectedNegative) {
          contradictory.add(candidate);
          continue;
        }
        matches.set(candidate, note);
        continue;
      }
      if (
        (!contains(words, term) && !exactClaim) ||
        (quantity && expectedUnit !== undefined && !contains(words, expectedUnit)) ||
        nonPatient.test(words) !== nonPatient.test(source) ||
        historical.test(words) !== historical.test(source) ||
        uncertainNote.test(words)
      )
        continue;
      if (doseInSource && dose.exec(words)?.[0] !== doseInSource && !numeric.test(term)) continue;
      const entireClaim =
        corrected === term &&
        !numeric.test(term) &&
        !unit.test(term) &&
        (polarity.test(term) || (medicationUse.test(words) && dose.test(words)));
      const sameDrugDose =
        !numeric.test(term) &&
        !unit.test(term) &&
        doseInSource !== undefined &&
        contains(words, term + " " + doseInSource) &&
        (medicationUse.test(source) || source === claim(span.surfaceText)) &&
        medicationUse.test(words);
      if (!exactClaim && !entireClaim && !sameDrugDose) continue;
      if (negative.test(words) !== negative.test(corrected)) {
        contradictory.add(candidate);
        continue;
      }
      matches.set(candidate, note);
    }
  }
  if (matches.size !== 1) return undefined;
  const match = matches.entries().next().value;
  return match && !contradictory.has(match[0]) ? match : undefined;
}

function criticalUse(turn: AcousticTurn, span: AcousticUncertainty, target: ReviewTarget) {
  const terms = choices(span).map(normalize).filter(Boolean);
  const output = normalize(target.text);
  const excerpt = normalize(target.evidenceText ?? "");
  const anchors = (target.criticalTerms ?? []).map(normalize).filter(Boolean);
  const matches = terms.some((term) => contains(output, term) || contains(excerpt, term));
  const source = normalize(acousticClause(turn, span));
  if (
    target.domain === "medcalc" &&
    anchors.some((anchor) => terms.some((term) => contains(term, anchor) || contains(anchor, term)))
  )
    return matches;
  if (
    target.domain === "prescription" &&
    anchors.some((anchor) => terms.some((term) => contains(term, anchor) || contains(anchor, term)))
  )
    return true;
  const numericChoice = terms.some((term) => numeric.test(term) || unit.test(term));
  if (
    target.domain === "prescription" &&
    numericChoice &&
    !anchors.some((anchor) => contains(source, anchor))
  )
    return false;
  const clinicallyMarked = terms.some((term) => {
    if (numeric.test(term) || negative.test(term) || polarity.test(term) || unit.test(term))
      return true;
    if (functionWord.test(term)) return false;
    const strength = dose.exec(source)?.[0];
    return (
      (strength !== undefined && contains(source, term + " " + strength)) ||
      contains(claim(source), "usa " + claim(term)) ||
      contains(claim(output), "usa " + claim(term))
    );
  });
  if (matches && clinicallyMarked) return true;
  if (terms.some((term) => negative.test(term) || polarity.test(term)) && excerpt) {
    return source
      .split(" ")
      .some(
        (word) =>
          word.length > 3 &&
          !functionWord.test(word) &&
          contains(excerpt, word) &&
          contains(output, word),
      );
  }
  return false;
}

export function validateAcousticReview(input: {
  readonly turns: readonly AcousticTurn[];
  readonly manualNotes: readonly string[];
  readonly targets: readonly ReviewTarget[];
  readonly resolvedByDoctorNoteIds?: readonly string[];
}) {
  const pendingReview = new Map<string, PendingReviewItem>();
  const verified = new Set<string>();
  const noteClauseIds: string[] = [];
  const noteChoices: Record<string, string> = Object.create(null);
  const noteEvidence: Record<string, string> = Object.create(null);
  const manual = input.manualNotes.flatMap(clauses);
  for (const turn of input.turns) {
    for (const span of turn.uncertainties ?? []) {
      if (!open(span) && span.status !== "resolved_by_note") continue;
      const denial =
        span.noteScope === "clause"
          ? span.chosenText
          : explicitMedicationDenial(turn, span, manual);
      const note = denial ? ([denial, denial] as const) : verifyNote(turn, span, manual);
      if (note && (open(span) || note[0] === span.chosenText)) {
        if (open(span)) verified.add(span.id);
        if (denial) noteClauseIds.push(span.id);
        [noteChoices[span.id], noteEvidence[span.id]] = note;
        continue;
      }
      if (!open(span)) continue;
      for (const target of input.targets) {
        if (target.sourceIds && !target.sourceIds.includes(turn.turnId ?? turn.sourceId ?? ""))
          continue;
        const reported = target.pendingReview?.find(
          (item) =>
            item.uncertaintyId === span.id &&
            item.targetDomain === target.domain &&
            item.targetPath === target.path,
        );
        const critical = criticalUse(turn, span, target);
        if (
          !critical &&
          (!reported ||
            /sem (?:alteracao|impacto|consequencia|mudanca) (?:de sentido |no sentido |do sentido )?clinic[oa]/u.test(
              normalize(reported.reason),
            ))
        )
          continue;
        pendingReview.set(
          JSON.stringify([span.id, target.domain, target.path]),
          reported ?? {
            uncertaintyId: span.id,
            targetDomain: target.domain,
            targetPath: target.path,
            clinicalImpact: target.domain === "anamnesis" ? "medium" : "high",
            reason: "Uma variação ouvida neste trecho pode alterar o dado clínico utilizado.",
          },
        );
      }
    }
  }
  return {
    pendingReview: Array.from(pendingReview.values()),
    resolvedByDoctorNoteIds: Array.from(
      new Set([
        ...(input.resolvedByDoctorNoteIds ?? []).filter((id) => verified.has(id)),
        ...verified,
      ]),
    ),
    noteChoices,
    noteEvidence,
    noteClauseIds,
  };
}

export function applyAcousticNoteReview<T extends AcousticTurn>(
  turn: T,
  review: {
    readonly noteChoices: Readonly<Record<string, string>>;
    readonly noteClauseIds: readonly string[];
  },
) {
  if (!turn.uncertainties?.length) return turn;
  const uncertainties = turn.uncertainties.map((span) => {
    const choice = review.noteChoices[span.id];
    if (choice === undefined || !open(span)) return span;
    return {
      ...span,
      chosenText: choice,
      status: "resolved_by_note" as const,
      ...(review.noteClauseIds.includes(span.id) && { noteScope: "clause" as const }),
    };
  });
  return { ...turn, uncertainties };
}

export function protectNoteFacts(
  content: string,
  turns: readonly AcousticTurn[],
  review: {
    readonly noteChoices: Readonly<Record<string, string>>;
    readonly noteEvidence: Readonly<Record<string, string>>;
    readonly noteClauseIds: readonly string[];
  },
) {
  const replacements = new Set<string>();
  const revised = content.split(/(?<=\.(?!\d)|[!?;\n])\s*/u).map((sentence) => {
    const manual = new Set<string>();
    let revisedSentence = sentence;
    const text = normalize(sentence);
    for (const turn of turns) {
      for (const span of turn.uncertainties ?? []) {
        const choice = review.noteChoices[span.id];
        const note = review.noteEvidence[span.id];
        if (choice === undefined || !note) continue;
        const variants = choices(span);
        if (
          review.noteClauseIds.includes(span.id) &&
          variants.some((term) => contains(text, normalize(term)))
        ) {
          manual.add(note);
          if (normalize(note) !== text) replacements.add(note);
          continue;
        }
        const wrong = variants.filter(
          (other) =>
            other &&
            other !== choice &&
            !contains(normalize(choice), normalize(other)) &&
            contains(text, normalize(other)),
        );
        const notePolarityChanged = negative.test(claim(sentence)) !== negative.test(claim(note));
        const factTokens = normalize(acousticClause(turn, span, choice))
          .split(" ")
          .filter(
            (word) =>
              word.length > 2 &&
              !functionWord.test(word) &&
              !negative.test(word) &&
              !/^(?:paciente|tem|refere|apresenta|relata|nega|usa|hoje)$/u.test(word),
          );
        const mentionsFact =
          variants.some((value) => contains(text, normalize(value))) ||
          factTokens.some((word) => contains(text, word) && contains(normalize(note), word));
        if (notePolarityChanged && mentionsFact) {
          manual.add(note);
          replacements.add(note);
          continue;
        }
        if (!wrong.length) continue;
        replacements.add(note);
        const expectedDose = dose.exec(normalize(note))?.[0];
        if (
          choice &&
          !numeric.test(choice) &&
          (!expectedDose || dose.exec(text)?.[0] === expectedDose)
        ) {
          let replaced = false;
          for (const value of wrong) {
            const pattern = new RegExp(
              "(?<![\\p{L}\\p{N}])" + RegExp.escape(value) + "(?![\\p{L}\\p{N}])",
              "giu",
            );
            revisedSentence = revisedSentence.replace(pattern, () => {
              replaced = true;
              return choice;
            });
          }
          if (replaced) continue;
        }
        manual.add(note);
      }
    }
    return manual.size ? Array.from(manual).join(" ") : revisedSentence;
  });
  return { text: replacements.size ? revised.join(" ") : content, replacements };
}
