import { createHash } from "node:crypto";
import type { ScribeClaim, ScribeClaimEvidence, ScribeGrounding } from "@pluma/contracts/ai/scribe";
import type { EvidenceRef } from "@pluma/contracts/primitives/provenance";

export interface ClaimSource {
  /** Complete source, not the model's excerpt. Clinical operators may precede the excerpt. */
  readonly text: string;
  readonly ref: EvidenceRef;
  readonly locus?: string;
  readonly uncertain?: boolean;
  readonly sourceState?: string;
  /** Existing manual/chart record that may only corroborate as non-insertable documented content. */
  readonly documentedOnly?: boolean;
  /** Reviewed wording is not a literal excerpt of the original ASR turn. */
  readonly originalTranscript?: ClaimSource;
}
type Held = Extract<ScribeClaim, { status: "held" }>["reason"];
const maxClaims = 128;
const maxText = 2400;
const maxSources = 12;

export function claimSentences(text: string) {
  if (
    contextCue.test(text) ||
    /\n/u.test(text) ||
    /\b(?:nega|sem|se|talvez|antes|depois|não)[.!?]\s/iu.test(text)
  )
    return text.trim() ? [text.trim()] : [];
  return text
    .split(/(?<=[.!?])\s+/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

// Do not fold accents, signs, unit case, internal punctuation, numerical separators or word order.
// A question, ellipsis or qualification is not equivalent to an affirmative full stop.
function comparable(text: string) {
  return text
    .normalize("NFC")
    .trim()
    .replace(/(?<!\.)\.$/u, "")
    .replaceAll(/\s+/gu, " ")
    .replace(
      /^(?:Paciente|Eu|Tenho|Sinto|Uso|Nega|Não|Refere|Relata|Informa|Em|Faz|Frequência|Pressão|O|A)\b/u,
      (word) => word.toLocaleLowerCase("pt-BR"),
    );
}

const thirdPartyWords =
  "mãe|pai|irmã[os]?|irmão[s]?|filh[oa]s?|familiar(?:es)?|companheir[oa]|acompanhante|espos[ao]|marido|cônjuge|vizinh\\p{L}*|av[óô]s?|ti[oa]s?|prim[oa]s?|cuidador\\p{L}*|terceir[oa]s?";
const hypotheticalWords =
  "suspeit\\p{L}*|hipótese|talvez|possível|exemplo|hipotétic[oa]|hipoteticamente|supondo";
const conditionalWords = "caso|condicional|planejad[oa]|aguarda|se|quando";
const contextCue = new RegExp(
  `(?:[:?;“”"'«»]|(?<![\\p{L}\\p{N}_])(?:${thirdPartyWords}|anterior|históric[oa]|passad[oa]|ontem|antes|${hypotheticalWords}|${conditionalWords})(?![\\p{L}\\p{N}_]))`,
  "iu",
);
const thirdPartyCue = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:${thirdPartyWords}|outra pessoa)(?![\\p{L}\\p{N}_])`,
  "iu",
);
const hypotheticalLeadCue =
  /(?<![\p{L}\p{N}_])(?:exemplo|hipotétic[oa]|hipoteticamente|supondo|hipótese|imagin\p{L}*|simul\p{L}*|citação|citando)(?![\p{L}\p{N}_])/iu;
const conditionalLeadCue = /^\s*(?:se|caso|quando)\s+/iu;
const leadInFraming =
  /(?<![\p{L}\p{N}_])(?:vou (?:falar|ler|repetir|contar|citar)|falando (?:da|do|de|sobre)|lendo (?:o|a|um|uma)|repetindo|citando|relato (?:da|do|de)|palavras (?:da|do|de)|sobre (?:a|o) (?:minha|meu)|no caso (?:da|do|de)|quanto (?:à|a|ao)|o seguinte|a seguir)(?![\p{L}\p{N}_])/iu;
const hypotheticalStatement =
  /(?<![\p{L}\p{N}_])(?:exemplo|hipotétic[oa]|hipoteticamente|supondo)(?![\p{L}\p{N}_])/iu;
const conditionalStatement =
  /^\s*(?:se|caso|quando)\s+|(?<![\p{L}\p{N}_])caso\s+(?:tiver|apresentar|apresente|sentir|sinta|desenvolver|desenvolva|houver|surgir|surgirem|piorar|piore|persistir|persista)\b|(?<![\p{L}\p{N}_])se\s+(?:tiver|apresentar|apresente|sentir|sinta|desenvolver|desenvolva|houver|surgir|surgirem|piorar|piore|persistir|persista|ocorrer|ocorra|voltar|volte|notar|perceber)\b[^.]*(?:,|;|\b(?:procur\p{L}*|retorn\p{L}*|busqu\p{L}*|volt\p{L}*|ligu\p{L}*|avis\p{L}*|avali\p{L}*|intern\p{L}*|realiz\p{L}*|consider\p{L}*|encaminh\p{L}*|v[áa]\b))/iu;
const incomplete = /(?:\?|\.\.\.|…|<\/?amb\b)/iu;
const implicit =
  /^(?:eu\b|(?:não\s+)?(?:tenho|sinto|tomo|uso|estou|estava|tive|sentia|fico|fiquei|fiz|acho|senti)\b|meu\b|minha\b)/iu;
const explicitPatientSubject = /^(?:(?:o|a)\s+)?paciente\b/iu;

function isGuidanceSection(section: string) {
  const normalized = section
    .trim()
    .toLocaleLowerCase("pt-BR")
    .normalize("NFD")
    .replaceAll(/\p{Diacritic}/gu, "")
    .replaceAll(/[_-]+/gu, " ");
  return /(?:^|[^a-z0-9])(?:conduta|plano|orientac(?:ao|oes)|recomendac(?:ao|oes)|instruc(?:ao|oes)|retorno|sinais? de alarme|prescricao|encaminhamento)(?:$|[^a-z0-9])/u.test(
    normalized,
  );
}

function isScopeLeadIn(text: string) {
  const trimmed = text.trim();
  if (!trimmed || trimmed.endsWith("?")) return false;
  const introducesNext = /[:…]$|\.\.\.$/u.test(trimmed);
  if (
    introducesNext &&
    (thirdPartyCue.test(trimmed) ||
      hypotheticalLeadCue.test(trimmed) ||
      conditionalLeadCue.test(trimmed) ||
      leadInFraming.test(trimmed))
  )
    return true;
  if (hypotheticalLeadCue.test(trimmed) && (trimmed.length <= 120 || leadInFraming.test(trimmed)))
    return true;
  return thirdPartyCue.test(trimmed) && leadInFraming.test(trimmed);
}

function isUnassertedCompeting(text: string) {
  const trimmed = text.trim();
  if (!trimmed || trimmed.endsWith("?")) return true;
  return (
    hypotheticalStatement.test(trimmed) ||
    conditionalStatement.test(trimmed) ||
    isScopeLeadIn(trimmed)
  );
}

function recordStatements(text: string): string[] {
  if (text.length > 32_768) return [];
  const parts = text
    .split(/\r?\n+|(?<=[.!?;])\s+/u)
    .map((part) => part.trim())
    .filter(Boolean);
  const result: string[] = [];
  let skipNext = false;
  for (const part of parts) {
    const headerOnly = /[:…]$|\.\.\.$/u.test(part);
    if (
      headerOnly &&
      (isScopeLeadIn(part) ||
        thirdPartyCue.test(part) ||
        /(?<![\p{L}\p{N}_])(?:passad[oa]|anterior(?:es)?|famili\p{L}*|antecedentes? familiares?)(?![\p{L}\p{N}_])/iu.test(
          part,
        ))
    ) {
      skipNext = true;
      continue;
    }
    if (skipNext) {
      skipNext = false;
      continue;
    }
    result.push(part);
  }
  return result;
}

const countWords: Readonly<Record<string, string>> = {
  dois: "2",
  duas: "2",
  três: "3",
  quatro: "4",
  cinco: "5",
  seis: "6",
  sete: "7",
  oito: "8",
  nove: "9",
  dez: "10",
};

function bounded(text: string, speaker: EvidenceRef["speaker"], from: "claim" | "source") {
  let s = comparable(text);
  const named = /^(?:o |a )?paciente /iu.test(s);
  const self = speaker === "patient" && implicit.test(s);
  if (named) s = s.replace(/^(?:o |a )?paciente /iu, "");
  if (self) s = s.replace(/^eu /u, "");
  // Rephrase only the initial predicate and keep the entire argument. A clinician's
  // "não relatou" does not establish an explicit denial. The reverse entails nonreport.
  s = s.replace(/^nega ter /u, "nega ");
  if (self)
    s = s.replace(/^não (?:tenho|sinto) /u, "nega ").replace(/^(?:tenho|sinto) /u, "refere ");
  if (from === "claim") s = s.replace(/^não refere /u, "nega ");
  s = s.replace(/^(?:relata|informa) /u, "refere ");
  s = s.replace(/^(?:refere (?:uso de|usar)|em uso de|faz uso de) /u, "usa ");
  if (self) s = s.replace(/^uso /u, "usa ");
  s = s.replace(/\bdor de cabeça\b/gu, "cefaleia").replace(/\bfalta de ar\b/gu, "dispneia");
  // Narrow notation equivalences. Never convert units or detach a number from its label.
  s = s
    .replace(/^(?:frequência cardíaca|FC)\s*:?\s+(\d+(?:[.,]\d+)? bpm)$/u, "FC $1")
    .replace(/^(?:frequência respiratória|FR)\s*:?\s+(\d+(?:[.,]\d+)? irpm)$/u, "FR $1")
    .replace(/^(?:pressão arterial|PA)\s*:?\s+(\d+\/\d+ mmHg)$/u, "PA $1")
    .replace(
      /(?<![\p{L}\p{N}-])(dois|duas|três|quatro|cinco|seis|sete|oito|nove|dez)(?= (?:dias|semanas|horas|vezes ao dia|comprimidos)\b)/gu,
      (word) => countWords[word] ?? word,
    );
  return (named || self ? "paciente " : "") + s;
}

// Adverbs, quantifiers and pronouns can follow "usa/toma" as anaphoric qualifiers ("Não usa mais.",
// "Usa apenas 25 mg.") and must never be mistaken for an independent medication identity.
const nonMedicationWord =
  /^(?:mais|menos|apenas|somente|só|agora|hoje|nunca|jamais|nem|nada|tudo|tanto|assim|isso|isto|aquilo|ele|ela|nenhum|nenhuma|outro|outra|mesmo|mesma|metade|quase|até|cerca|uns|umas|pouco|muito|bem|mal|direito|antes|depois|ainda|sempre|cedo|tarde|ontem|aqui|ali|lá|errado)|mente$/iu;

// Only split complete, bounded lists. A first-person prefix does not establish
// independence: an earlier sentence can introduce someone else's quoted speech.
function listEntry(text: string) {
  // Symptom qualifiers stay attached to the required source wording, not a new symptom identity.
  const symptom =
    /^(?:(?:[oa] paciente|paciente|eu) )?(?:nega|refere|relata|apresenta|tenho|sinto) (?:(tosse)(?: (?:seca|produtiva))?|(dispneia)(?: (?:em repouso|aos esforços))?|(febre|cefaleia|náusea|dor|asma))\.?$/iu.exec(
      text,
    );
  const subject = symptom?.[1] ?? symptom?.[2] ?? symptom?.[3];
  if (subject) return { kind: "symptom", subject, selectable: true };
  // Negated medications may omit a dose ("Não usa varfarina."), while affirmative entries require
  // an explicit dose+unit so bare adverbial/anaphoric follow-ups never split a turn.
  const drug =
    /^(?:(?:[oa] paciente|paciente|eu) )?(?:não (?:usa|toma|uso|tomo) ([\p{L}-]+)(?: \d+(?:[.,]\d+)? (?:mg|g|mcg|mL))?|(?:usa|toma|uso|tomo) ([\p{L}-]+) \d+(?:[.,]\d+)? (?:mg|g|mcg|mL))\.?$/iu.exec(
      text,
    );
  const drugName = drug?.[1] ?? drug?.[2];
  if (drugName && !nonMedicationWord.test(drugName))
    return { kind: "medication", subject: drugName, selectable: true };
  const dose = /^([\p{L}-]+) \d+(?:[.,]\d+)? (?:mg|g|mcg|mL)\.?$/u.exec(text);
  return dose?.[1] && !nonMedicationWord.test(dose[1])
    ? { kind: "medication", subject: dose[1], selectable: false }
    : null;
}

function candidatePassages(source: ClaimSource) {
  if (source.text.length > 32_768) return [];
  const full = source.text.trim();
  const pieces = claimSentences(full);
  const candidates = [full];
  // If the turn contains a scope cue, only the entire statement can supply its subject,
  // condition or denial. Do not turn a later sentence/line into a free-standing fact.
  if (pieces.length > 1 && pieces.length <= 64) {
    const entries = pieces.map(listEntry);
    // Keep contradictory/differently qualified statements about the same subject together.
    if (
      entries.every((entry) => entry && entry.kind === entries[0]?.kind) &&
      new Set(entries.map((entry) => entry?.subject.toLocaleLowerCase("pt-BR"))).size ===
        pieces.length
    )
      candidates.push(...pieces.filter((_, index) => entries[index]?.selectable));
  }
  const locus = source.locus?.trim().toLocaleLowerCase("pt-BR");
  return candidates.filter((s) => !locus || s.toLocaleLowerCase("pt-BR").includes(locus));
}
// Typed slots change the meaning of an isolated value. The title of an arbitrary template
// is not proof: require the analyte/measurement label *in the cited statement itself*.
function boundFieldValue(label: string, statement: string) {
  const aliases = new Map([
    ["pressão arterial", ["pressão arterial", "pa"]],
    ["frequência cardíaca", ["frequência cardíaca", "fc"]],
    ["frequência respiratória", ["frequência respiratória", "fr"]],
  ]);
  const key = label.trim().toLocaleLowerCase("pt-BR");
  const options = aliases.get(key) ?? [key];
  const whole = comparable(statement);
  for (const option of options) {
    if (!option || !whole.toLocaleLowerCase("pt-BR").startsWith(option)) continue;
    const tail =
      /^\s*(?::|=)\s*(.+)$/u.exec(whole.slice(option.length)) ??
      /^\s+((?:[<>=≤≥+−-]?\d|positivo\b|negativo\b|detectad|não detectad).*)$/iu.exec(
        whole.slice(option.length),
      );
    if (tail?.[1]) return tail[1];
  }
  return null;
}

function basis(
  section: string,
  text: string,
  candidate: string,
  source: ClaimSource,
  fieldLabel?: string,
) {
  if (incomplete.test(candidate) || incomplete.test(text)) return null;
  if (hypotheticalStatement.test(text) || hypotheticalStatement.test(candidate)) return null;
  if (
    (fieldLabel !== undefined || !isGuidanceSection(section)) &&
    (conditionalStatement.test(text) || conditionalStatement.test(candidate))
  )
    return null;
  const fromAudio = Boolean(
    source.originalTranscript || source.ref.sourceKind === "audio_transcript",
  );
  const speaker = source.originalTranscript?.ref.speaker ?? source.ref.speaker;
  if (
    fromAudio &&
    (speaker === "companion" ||
      speaker === "other" ||
      (fieldLabel !== undefined && speaker !== "patient" && speaker !== "clinician") ||
      (speaker === "unknown" &&
        !(
          explicitPatientSubject.test(candidate.trim()) && explicitPatientSubject.test(text.trim())
        )))
  )
    return null;
  if ((implicit.test(candidate) || implicit.test(text)) && fromAudio && speaker !== "patient")
    return null;
  if (fieldLabel !== undefined) {
    const value = boundFieldValue(fieldLabel, candidate);
    if (!value) return null;
    if (comparable(text) === comparable(value)) return "bounded_paraphrase" as const;
  }
  if (comparable(text) === comparable(candidate)) return "literal" as const;
  if (bounded(text, speaker, "claim") === bounded(candidate, speaker, "source"))
    return "bounded_paraphrase" as const;
  return null;
}

function evidence(
  source: ClaimSource,
  excerpt: string,
  snapshots: WeakMap<ClaimSource, string>,
): ScribeClaimEvidence | null {
  const id = source.ref.sourceId;
  if (!id || !excerpt.trim() || excerpt.length > maxText) return null;
  let sourceSnapshot = snapshots.get(source);
  if (!sourceSnapshot) {
    sourceSnapshot = createHash("sha256")
      .update(
        JSON.stringify([
          source.ref.sourceKind,
          id,
          source.text,
          source.ref.speaker ?? null,
          source.ref.observedAt ?? null,
          source.ref.timestampMs ?? null,
          Boolean(source.uncertain),
          source.sourceState ?? null,
        ]),
      )
      .digest("hex");
    snapshots.set(source, sourceSnapshot);
  }
  return { ...source.ref, sourceId: id, excerpt, sourceSnapshot };
}

const fieldPrefix =
  /^(?:nota|observac(?:ao|oes)|observaç(?:ão|ões)|alergias|medicac(?:ao|oes)|medicaç(?:ão|ões)|medicamentos?|sinais? vitais?|exame(?: fisico| físico)?|avaliac(?:ao|oes)|avaliaç(?:ão|ões)|conduta|plano|motivo|queixa(?: principal)?|hist[oó]ria(?: da doen[cç]a atual)?|antecedentes?|resultados?(?: laboratoriais?)?|laborat[oó]rio|corre[cç][aã]o|retifica[cç][aã]o|atualiza[cç][aã]o|revis[aã]o|revisao|evolu[cç][aã]o)(?: registrad[oa] pel[oa] medic[oa])?\s*:\s*/iu;

function stripFieldPrefix(text: string) {
  let s = text.trim();
  while (fieldPrefix.test(s)) s = s.replace(fieldPrefix, "").trim();
  return s;
}

const trailingQualifier =
  /(?:\s+(?:ao dia|por dia|diariamente|v\.?o\.?|ev|iv|im|sc|sl|t[óo]pic[oa]|inalat[óo]ri[oa]|oral|via oral|a cada \d+\s*h(?:oras?)?|de \d+\/\d+\s*h|\d+\/\d+\s*h|[1-6]x\s*(?:ao dia|\/dia)|(?:uma|duas|três|tres|quatro) vezes ao dia|à noite|a noite|pela manhã|pela manha|manhã|manha|noite))+$/iu;

function assertionKey(text: string) {
  let s = stripFieldPrefix(comparable(text))
    .toLocaleLowerCase("pt-BR")
    .replace(/[.;,]+$/u, "")
    .replace(/^(?:(?:[oa] )?paciente |eu )/u, "")
    .replace(
      /^(?:(?:não|nao) )?(?:tem|tenho|está com|esta com|estava com|fica com|tem apresentado|apresenta|apresentou|possui|mantém|mantem|tem mantido|refere|referiu|relata|relatou|informa|informou|sente|sinto|sentiu|usa|usava|utiliza|toma|tomava|teve|faz|em)\s+(?:uso de\s+)?|^(?:nega|negou)(?: ter| usar| uso de)?\s+|^(?:sem|ausência de|ausencia de|suspeita de|hipótese de|hipotese de)\s+/u,
      "",
    )
    .replace(/\bfalta de ar\b/gu, "dispneia")
    .replace(/\bdor de cabe[çc]a\b/gu, "cefaleia")
    .replace(/\bpress[ãa]o arterial\b/gu, "pa")
    .replace(/\bfrequ[êe]ncia card[íi]aca\b/gu, "fc")
    .replace(/\bfrequ[êe]ncia respirat[óo]ria\b/gu, "fr")
    .replace(/(?:\s*[:=]\s*|\s+)(?:presente|ausente|positiv[oa]|negativ[oa])$/u, "")
    .replace(
      /(?:\s*[:=]\s*|\s+)?[<>≤≥=+−-]?\s*\d+(?:[.,]\d+)?(?:\s*\/\s*\d+(?:[.,]\d+)?)?(?:\s*(?:mg|mcg|g|kg|mL|mmol|mEq|ng|L|h|UI|mmHg|bpm|irpm|%)(?:\/(?:dL|mL|L|min|h|dia))?)?/giu,
      " ",
    )
    .replaceAll(/\s+/gu, " ")
    .replace(/^[:=\s]+|[:=\s]+$/gu, "")
    .trim();
  while (trailingQualifier.test(s)) s = s.replace(trailingQualifier, "").trim();
  return s === "alergias" ? "alergia" : s;
}
const flags = (raw: string) => {
  const s = stripFieldPrefix(comparable(raw));
  return [
    /(?<![\p{L}\p{N}_])(?:não|nao|nega|negou|sem|ausência|ausencia|ausente|negativ[oa])(?![\p{L}\p{N}_])/iu.test(
      s,
    ),
    /(?<![\p{L}\p{N}_])(?:usava|tomava|teve|passado|anterior)(?![\p{L}\p{N}_])/iu.test(s),
    /(?<![\p{L}\p{N}_])(?:suspeit\p{L}*|hipótese|hipotese|talvez)(?![\p{L}\p{N}_])/iu.test(s),
    s
      .match(/[<>≤≥=+−-]?\s*\d+(?:[.,]\d+)?(?:\s*(?:[\p{L}µμ%]+(?:\/[\p{L}µμ]+)?))?/gu)
      ?.map((x) => x.trim())
      .join("|") ?? "",
  ] as const;
};
function discordant(text: string, doc: string) {
  const ka = assertionKey(text);
  const kb = assertionKey(doc);
  if (!ka || !kb) return false;
  const fa = flags(text);
  const fb = flags(doc);
  if (ka === kb) return JSON.stringify(fa) !== JSON.stringify(fb);
  return (
    (ka === "alergia" && kb.startsWith("alergia a ") && fa[0] && !fb[0]) ||
    (kb === "alergia" && ka.startsWith("alergia a ") && fb[0] && !fa[0])
  );
}
const rank = (ref: EvidenceRef) =>
  ref.sourceKind === "audio_transcript"
    ? 2
    : ref.sourceKind === "manual_note" || ref.sourceKind === "clinician_input"
      ? 0
      : 1;

function findRecordIndex(
  source: ClaimSource,
  originRef: EvidenceRef,
  records: readonly ClaimSource[],
) {
  const direct = records.indexOf(source);
  if (direct >= 0) return direct;
  const originText = comparable(source.originalTranscript?.text ?? source.text);
  const exact = records.findIndex(
    (other) =>
      other.ref.sourceKind === originRef.sourceKind &&
      other.ref.sourceId === originRef.sourceId &&
      (other.ref.observedAt ?? null) === (originRef.observedAt ?? null) &&
      (other.ref.timestampMs ?? null) === (originRef.timestampMs ?? null) &&
      comparable(other.text) === originText,
  );
  if (exact >= 0) return exact;
  if (
    originRef.sourceKind === "audio_transcript" ||
    originRef.sourceKind === "lab_result" ||
    originRef.sourceKind === "vital_sign"
  ) {
    return records.findIndex(
      (other) =>
        other.ref.sourceKind === originRef.sourceKind && other.ref.sourceId === originRef.sourceId,
    );
  }
  return -1;
}

function isLaterRecord(
  other: ClaimSource,
  otherIndex: number,
  originRef: EvidenceRef,
  originIndex: number,
) {
  const tOther = other.ref.observedAt ? Date.parse(other.ref.observedAt) : Number.NaN;
  const tOrigin = originRef.observedAt ? Date.parse(originRef.observedAt) : Number.NaN;
  if (Number.isFinite(tOther) && Number.isFinite(tOrigin) && tOther !== tOrigin)
    return tOther > tOrigin;
  if (
    other.ref.timestampMs !== undefined &&
    originRef.timestampMs !== undefined &&
    other.ref.timestampMs !== originRef.timestampMs
  )
    return other.ref.timestampMs > originRef.timestampMs;
  if (originIndex >= 0 && otherIndex !== originIndex) return otherIndex > originIndex;
  return false;
}

function buildPriorScopeMap(records: readonly ClaimSource[]) {
  const orderedTurns = records
    .map((source, index) => ({ source, index }))
    .filter(({ source }) => source.ref.sourceKind === "audio_transcript" && source.ref.sourceId);
  const allHaveObservedAt = orderedTurns.every(({ source }) =>
    Boolean(source.ref.observedAt && Number.isFinite(Date.parse(source.ref.observedAt))),
  );
  const allHaveTimestamp = orderedTurns.every(({ source }) => source.ref.timestampMs !== undefined);
  orderedTurns.sort((a, b) => {
    if (allHaveObservedAt) {
      const diff = Date.parse(a.source.ref.observedAt!) - Date.parse(b.source.ref.observedAt!);
      if (diff !== 0) return diff;
    }
    if (allHaveTimestamp) {
      const diff = a.source.ref.timestampMs! - b.source.ref.timestampMs!;
      if (diff !== 0) return diff;
    }
    return a.index - b.index;
  });
  const map = new Map<string, ClaimSource>();
  for (let i = 1; i < orderedTurns.length; i++) {
    const prev = orderedTurns[i - 1]!.source;
    const curr = orderedTurns[i]!.source;
    if (curr.ref.sourceId && isScopeLeadIn(prev.text)) map.set(curr.ref.sourceId, prev);
  }
  return map;
}

export function createScribeGrounding(records: readonly ClaimSource[] = []) {
  const snapshots = new WeakMap<ClaimSource, string>();
  const priorScopeByTurnId = buildPriorScopeMap(records);
  const claims: ScribeClaim[] = [];
  let omitted = 0;
  let bytes = 0;
  function keep(claim: ScribeClaim) {
    const length = Buffer.byteLength(JSON.stringify(claim));
    if (bytes + length > 128_000) {
      omitted++;
      return undefined;
    }
    bytes += length;
    claims.push(claim);
    return claim;
  }
  function add(
    section: string,
    text: string,
    sources: readonly ClaimSource[],
    force?: Held | "documented",
    typedFieldLabel?: string,
  ) {
    if (!text.trim() || !section.trim()) return undefined;
    if (text.length > maxText || section.length > 500 || claims.length >= maxClaims) {
      omitted++;
      return undefined;
    }
    const identity = { id: "claim-" + (claims.length + 1), section, text };
    const refs: ScribeClaimEvidence[] = [];
    for (const source of sources.slice(0, maxSources)) {
      // Never insert clipped evidence as if it were a complete claim. A long source can still
      // ground one complete, independently scoped sentence under the same source fingerprint.
      for (const passage of candidatePassages(source)) {
        const ref = evidence(source, passage, snapshots);
        if (!ref) continue;
        if (source.documentedOnly) {
          if (
            !force &&
            !source.uncertain &&
            basis(section, text, passage, source, typedFieldLabel)
          ) {
            const claim: ScribeClaim = {
              ...identity,
              status: "documented",
              basis: "existing_record",
              evidence: [ref],
            };
            return keep(claim);
          }
          continue;
        }
        if (
          !refs.some((r) => r.sourceSnapshot === ref.sourceSnapshot && r.excerpt === ref.excerpt) &&
          refs.length < maxSources
        )
          refs.push(ref);
        if (force === "documented" && comparable(text) === comparable(passage)) {
          const claim: ScribeClaim = {
            ...identity,
            status: "documented",
            basis: "existing_record",
            evidence: [ref],
          };
          return keep(claim);
        }
        if (force || source.uncertain) continue;
        const originRef = source.originalTranscript?.ref ?? ref;
        const leadIn =
          originRef.sourceKind === "audio_transcript" && originRef.sourceId
            ? priorScopeByTurnId.get(originRef.sourceId)
            : undefined;
        if (leadIn) {
          const leadRef = evidence(leadIn, leadIn.text, snapshots);
          if (leadRef && !refs.some((r) => r.sourceSnapshot === leadRef.sourceSnapshot))
            refs.push(leadRef);
          continue;
        }
        const supported = basis(section, text, passage, source, typedFieldLabel);
        if (supported) {
          const hasMismatch = (part: string) =>
            !isUnassertedCompeting(part) &&
            (discordant(text, part) ||
              discordant(passage, part) ||
              (typedFieldLabel !== undefined && discordant(`${typedFieldLabel}: ${text}`, part)));
          // Do not let a model select a lower authority while omitting a contradictory
          // dose/polarity/status recorded for the same proposition.
          let higherMatch: { source: ClaimSource; excerpt: string } | undefined;
          let supersededMatch: { source: ClaimSource; excerpt: string } | undefined;
          const originIndex = findRecordIndex(source, originRef, records);
          for (let otherIndex = 0; otherIndex < records.length; otherIndex++) {
            const other = records[otherIndex]!;
            const otherRank = rank(other.ref);
            const originRank = rank(originRef);
            if (otherRank > originRank) continue;
            if (
              otherRank === originRank &&
              !isLaterRecord(other, otherIndex, originRef, originIndex)
            )
              continue;
            const mismatch = recordStatements(other.text).find(hasMismatch);
            if (!mismatch) continue;
            if (otherRank < originRank) {
              higherMatch = { source: other, excerpt: mismatch };
              break;
            }
            if (!supersededMatch) supersededMatch = { source: other, excerpt: mismatch };
          }
          if (!higherMatch && !supersededMatch) {
            const ownParts = recordStatements(source.text);
            if (ownParts.length > 1) {
              const ownPartIndex = ownParts.findIndex(
                (part) =>
                  comparable(part) === comparable(passage) ||
                  Boolean(basis(section, text, part, source, typedFieldLabel)),
              );
              if (ownPartIndex >= 0) {
                const laterPart = ownParts.slice(ownPartIndex + 1).find(hasMismatch);
                if (laterPart) supersededMatch = { source, excerpt: laterPart };
              }
            }
          }
          if (higherMatch) {
            const higher = evidence(higherMatch.source, higherMatch.excerpt, snapshots);
            const claim: ScribeClaim = {
              ...identity,
              status: "held",
              reason: "manual_precedence",
              evidence: higher ? [higher, ref] : [ref],
            };
            return keep(claim);
          }
          if (supersededMatch) {
            const newer = evidence(supersededMatch.source, supersededMatch.excerpt, snapshots);
            const claim: ScribeClaim = {
              ...identity,
              status: "held",
              reason: "insufficient_support",
              evidence: newer ? [newer, ref] : [ref],
            };
            return keep(claim);
          }
          const original = source.originalTranscript;
          const rawEvidence = original && evidence(original, original.text, snapshots);
          if (original && original.text.trim() && !rawEvidence) continue;
          const claim: ScribeClaim = {
            ...identity,
            status: "supported",
            basis: supported,
            evidence: rawEvidence ? [ref, rawEvidence] : [ref],
          };
          return keep(claim);
        }
      }
    }
    const reason =
      force && force !== "documented"
        ? force
        : !sources.length
          ? "no_citation"
          : sources.some((s) => s.uncertain)
            ? "acoustic_uncertainty"
            : "insufficient_support";
    const claim: ScribeClaim = { ...identity, status: "held", reason, evidence: refs };
    return keep(claim);
  }
  return {
    add,
    snapshot: (): ScribeGrounding => ({ version: "scribe-claims-v1", claims, omitted }),
  };
}
