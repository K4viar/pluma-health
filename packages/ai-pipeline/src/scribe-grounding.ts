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

const contextCue =
  /(?:[:?;“”"'«»]|\b(?:mãe|pai|irmã[os]?|filh[oa]|familiar|companheir[oa]|terceiro|anterior|históric[oa]|passad[oa]|ontem|antes|suspeit\p{L}*|hipótese|talvez|possível|caso|condicional|planejad[oa]|aguarda)\b)/iu;
const incomplete = /(?:\?|\.\.\.|…|<\/?amb\b)/iu;
const implicit =
  /^(?:eu\b|(?:não\s+)?(?:tenho|sinto|tomo|uso|estou|estava|tive|sentia|fico|fiquei|fiz|acho|senti)\b|meu\b|minha\b)/iu;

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

function basis(text: string, candidate: string, source: ClaimSource, fieldLabel?: string) {
  if (incomplete.test(candidate) || incomplete.test(text)) return null;
  if (
    (implicit.test(candidate) || implicit.test(text)) &&
    (source.originalTranscript || source.ref.sourceKind === "audio_transcript") &&
    (source.originalTranscript?.ref.speaker ?? source.ref.speaker) !== "patient"
  )
    return null;
  if (fieldLabel !== undefined) {
    const value = boundFieldValue(fieldLabel, candidate);
    if (!value) return null;
    if (comparable(text) === comparable(value)) return "bounded_paraphrase" as const;
  }
  if (comparable(text) === comparable(candidate)) return "literal" as const;
  if (
    bounded(text, source.originalTranscript?.ref.speaker ?? source.ref.speaker, "claim") ===
    bounded(candidate, source.originalTranscript?.ref.speaker ?? source.ref.speaker, "source")
  )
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

function assertionKey(text: string) {
  return comparable(text)
    .toLocaleLowerCase("pt-BR")
    .replace(/^(?:(?:[oa] )?paciente |eu )/u, "")
    .replace(
      /^(?:(?:não )?(?:tem|tenho|refere|relata|apresenta|sente|sinto|usa|usava|utiliza|toma|tomava|teve) |(?:em |faz )?uso de |nega (?:ter |usar |uso de )?|sem |ausência de |suspeita de |hipótese de )/u,
      "",
    )
    .replace(
      /(?:[<>≤≥=+−-]?\s*\d+(?:[.,]\d+)?(?:\s*(?:mg|mcg|g|kg|mL|mmol|mEq|ng|L|h|UI|mmHg|bpm|irpm|%)(?:\/(?:dL|mL|L|min|h|dia))?)?)/giu,
      "",
    )
    .replaceAll(/\s+/gu, " ")
    .trim();
}
const flags = (s: string) => [
  /\b(?:não|nega|sem|ausência)\b/iu.test(s),
  /\b(?:usava|tomava|teve|passado|anterior)\b/iu.test(s),
  /\b(?:suspeita|hipótese|talvez)\b/iu.test(s),
  s
    .match(/[<>≤≥=+−-]?\s*\d+(?:[.,]\d+)?(?:\s*(?:[\p{L}µμ%]+(?:\/[\p{L}µμ]+)?))?/gu)
    ?.map((x) => x.trim())
    .join("|") ?? "",
];
function discordant(text: string, doc: string) {
  const key = assertionKey(text);
  if (!key || assertionKey(doc) !== key) return false;
  return JSON.stringify(flags(text)) !== JSON.stringify(flags(doc));
}
const rank = (ref: EvidenceRef) =>
  ref.sourceKind === "audio_transcript"
    ? 2
    : ref.sourceKind === "manual_note" || ref.sourceKind === "clinician_input"
      ? 0
      : 1;

export function createScribeGrounding(records: readonly ClaimSource[] = []) {
  const snapshots = new WeakMap<ClaimSource, string>();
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
          if (!force && !source.uncertain && basis(text, passage, source, typedFieldLabel)) {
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
        const supported = basis(text, passage, source, typedFieldLabel);
        if (supported) {
          // Do not let a model select a lower authority while omitting a contradictory
          // dose/polarity/status recorded for the same proposition.
          const competing = records.find(
            (other) =>
              rank(other.ref) < rank(source.originalTranscript?.ref ?? ref) &&
              candidatePassages(other).some(
                (part) => discordant(text, part) || discordant(passage, part),
              ),
          );
          if (competing) {
            const original = candidatePassages(competing).find(
              (part) => discordant(text, part) || discordant(passage, part),
            )!;
            const higher = evidence(competing, original, snapshots);
            const claim: ScribeClaim = {
              ...identity,
              status: "held",
              reason: "manual_precedence",
              evidence: higher ? [higher, ref] : [ref],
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
