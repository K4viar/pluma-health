import { localCalendarDay } from "@pluma/shared/agenda-calendar";
import type { ScoreProposalCard, TriStateField } from "@pluma/contracts/medcalc/extraction";
import type { PendingReviewItem } from "@pluma/contracts/realtime/audio-stream";
import { jsonValueSchema, type JsonValue } from "@pluma/contracts/shared";
import { fieldSchemas } from "@pluma/medcalc-core/calculator-fields";
import { Schema } from "effect";
import type { LeanCalculatorCatalogEntry } from "@pluma/medcalc-core/lean/index";
import { acousticSources, scoreEvidenceRef, type ScoreSource } from "./acoustic-sources";
import { acousticClause, reviewedAcousticClause, validateAcousticReview } from "./acoustic-review";
import {
  createScoreEvidenceTextIndex,
  type ScoreEvidenceTextIndex,
  type scoreEvidenceRules,
  supportsScoreEvidence,
} from "./score-evidence";

const sameValue = Schema.toEquivalence(jsonValueSchema);

type Rules = ReturnType<typeof scoreEvidenceRules>;
type Observed = Exclude<TriStateField, { state: "Missing" }>;

function observations(
  spec: LeanCalculatorCatalogEntry,
  field: string,
  rules: NonNullable<ReturnType<Rules["get"]>>,
  source: ScoreSource,
  text: string,
  index: ScoreEvidenceTextIndex = createScoreEvidenceTextIndex(),
) {
  const matches: { value: JsonValue; excerpt: string; source: ScoreSource }[] = [];
  const choices: JsonValue[] = [true, false];
  const units = new Set<string>();
  for (const { terms, rule } of rules) {
    for (const [key, part] of fieldSchemas(rule)) {
      if (key === "unit" && Array.isArray(part.enum))
        for (const unit of part.enum) if (typeof unit === "string") units.add(unit);
    }
    for (const option of terms.options) {
      if (typeof option.const === "number" || typeof option.const === "string")
        choices.push(option.const);
      if (Array.isArray(option.enum))
        choices.push(
          ...option.enum.filter(
            (item): item is string | number => typeof item === "string" || typeof item === "number",
          ),
        );
    }
    if (Array.isArray(rule.enum))
      choices.push(...rule.enum.filter((item): item is string => typeof item === "string"));
  }
  for (const { excerpt, numbers } of index(text)) {
    const measured = numbers.flatMap((value) => Array.from(units, (unit) => ({ value, unit })));
    for (const value of new Set([...choices, ...numbers, ...measured])) {
      if (supportsScoreEvidence(spec, field, rules, value, excerpt, text, index))
        matches.push({ value, excerpt, source });
    }
  }
  return matches;
}

// Date-only observations overlap every precise observation on that day.
const observationDay = (date: string) =>
  date.length === 10 ? date : localCalendarDay(new Date(date));
function sameObservationTime(a: string, b: string) {
  if (a.length === 10 || b.length === 10) return observationDay(a) === observationDay(b);
  return Date.parse(a) === Date.parse(b);
}

const contextualAttributionOrRecency =
  /\b(?:terceir[oa]s?|outra pessoa|nao (?:e |pertence a[o]? )?d[eo] paciente|pertence a[o]?|historia familiar|antecedente familiar|exame propri[oa]|(?:exame|resultado|valor|dado|relato)s? d[aeo] (?:mae|pai|irma|irmao|filh[oa]|espos[oa]|marido|conjuge|acompanhante|vizinh[oa]|familiar)|(?:mae|pai|irma|irmao|filh[oa]|espos[oa]|marido|conjuge|acompanhante|vizinh[oa]|familiar)(?:\s*[:=]|\b[^.;\n]{0,40}\b(?:teve|tinha|tem|apresenta|apresentou|trouxe|com|fez|relata|relatou))|desatualizad[oa]s?|antig[oa]s?|anterior(?:es|mente)?|ano passado|mes passado|ha \d+ (?:anos|meses)|nao (?:e |esta )?atual|desconsiderar|nao usar|aguard(?:ando|ar) nova coleta|pendente nova coleta|repetir exame|erro laboratorial|amostra hemolisada|hemolise|coleta incorreta|hipotese|hipotetic[oa]|exemplo|meta de|alvo de|valor de referencia|limite de referencia|suponha)(?![a-z0-9])/u;

function hasContextualQualifier(text: string) {
  return contextualAttributionOrRecency.test(
    text
      .normalize("NFKD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase()
      .replace(/\s+/gu, " "),
  );
}

function eligibleScoreSources(sources: readonly ScoreSource[]) {
  const manual = sources.filter(
    ({ sourceKind }) => sourceKind === "manual_note" || sourceKind === "clinician_input",
  );
  const manualSignalsQualifier = manual.some((source) => hasContextualQualifier(source.text));
  const cleanManual = manual.filter((source) => !hasContextualQualifier(source.text));
  const cleanStructured = manualSignalsQualifier
    ? []
    : sources.filter(
        ({ sourceKind, text, exactScoreEvidence }) =>
          exactScoreEvidence !== false &&
          (sourceKind === "lab_result" ||
            sourceKind === "vital_sign" ||
            sourceKind === "structured_chart") &&
          !hasContextualQualifier(text),
      );
  return {
    manual: cleanManual,
    structured: cleanStructured,
    eligible: [
      ...cleanManual,
      ...cleanStructured,
      ...sources.filter(
        (source) =>
          source.sourceKind === "audio_transcript" && !hasContextualQualifier(source.text),
      ),
    ],
  };
}

/** Recover explicit, validated observations from authoritative notes and structured clinical records.
 * Ambiguous same-authority observations must remain missing until reviewed.
 * Skip heuristic recovery when source or manual context signals third-party, outdated, or hypothetical data.
 */
function reconcileExplicitClinicianFields(
  spec: LeanCalculatorCatalogEntry,
  rules: Rules,
  sources: readonly ScoreSource[],
  known: Map<string, Observed>,
  index: ScoreEvidenceTextIndex,
) {
  const {
    manual: cleanManual,
    structured: cleanStructured,
    eligible,
  } = eligibleScoreSources(sources);
  const ineligibleFields = new Set<string>();
  // The same source admission policy applies to explicit model selections and
  // to deterministic recovery. A literal quotation is not enough to establish
  // clinical applicability when the source has been invalidated.
  for (const [field, observation] of known) {
    if (
      !eligible.some(
        (source) =>
          source.sourceKind === observation.evidence.sourceKind &&
          source.sourceId === observation.evidence.sourceId,
      )
    ) {
      known.delete(field);
      ineligibleFields.add(field);
    }
  }
  for (const [field, fieldRules] of rules) {
    const manualHits = cleanManual.flatMap((source) =>
      observations(spec, field, fieldRules, source, source.text, index),
    );
    const hits = manualHits.length
      ? manualHits
      : cleanStructured.flatMap((source) =>
          observations(spec, field, fieldRules, source, source.text, index),
        );
    const first = hits[0];
    if (!first) continue;
    if (hits.some((hit) => !sameValue(hit.value, first.value))) {
      const selected = known.get(field);
      const selectedSource =
        selected &&
        hits.find(
          (hit) =>
            hit.source.sourceId === selected.evidence.sourceId &&
            hit.source.sourceKind === selected.evidence.sourceKind &&
            sameValue(hit.value, selected.state === "Confirmed" ? selected.value : false),
        );
      if (
        selectedSource &&
        (selectedSource.source.sourceKind === "lab_result" ||
          selectedSource.source.sourceKind === "vital_sign") &&
        selectedSource.source.observedAt &&
        hits.every(
          (hit) =>
            sameValue(hit.value, selectedSource.value) ||
            (hit.source.sourceKind === selectedSource.source.sourceKind &&
              hit.source.observedAt &&
              !sameObservationTime(hit.source.observedAt, selectedSource.source.observedAt!)),
        )
      )
        continue;
      known.delete(field);
      continue;
    }
    const previous = known.get(field);
    if (
      previous &&
      (previous.evidence.sourceKind === "manual_note" ||
        previous.evidence.sourceKind === "clinician_input") &&
      sameValue(previous.state === "Confirmed" ? previous.value : false, first.value)
    )
      continue;
    const { value, excerpt, source } = first;
    const evidence = scoreEvidenceRef(source, excerpt);
    known.set(
      field,
      value === false
        ? { state: "ExplicitlyDenied", evidence }
        : { state: "Confirmed", value, evidence },
    );
  }
  return ineligibleFields;
}

export function reviewScoreExtraction(
  spec: LeanCalculatorCatalogEntry,
  rules: Rules,
  sources: readonly ScoreSource[],
  known: Map<string, Observed>,
  candidate: {
    readonly fields: readonly {
      readonly field: string;
      readonly pendingReview?: readonly PendingReviewItem[];
    }[];
    readonly pendingReview?: readonly PendingReviewItem[];
    readonly resolvedByDoctorNoteIds?: readonly string[];
  },
  index: ScoreEvidenceTextIndex = createScoreEvidenceTextIndex(),
) {
  const ineligibleFields = reconcileExplicitClinicianFields(spec, rules, sources, known, index);
  const context = acousticSources(sources);
  if (!context.turns.length)
    return { pendingReview: [], resolvedByDoctorNoteIds: [], ineligibleFields };
  const passages = context.turns.flatMap(
    (source) =>
      source.uncertainties
        ?.filter((span) => !span.status || span.status === "open")
        .map((span) => ({
          source,
          span,
          original: acousticClause(source, span),
          alternatives: span.alternatives.length
            ? span.alternatives.map(({ text }) => acousticClause(source, span, text))
            : [acousticClause(source, span, "")],
        })) ?? [],
  );
  const openIds = new Set(passages.map(({ span }) => span.id));
  const targets = new Map<
    string,
    Parameters<typeof validateAcousticReview>[0]["targets"][number]
  >();
  for (const [field, fieldRules] of rules) {
    let observed = known.get(field);
    const path = `fields.${field}`;
    const reported = [
      ...(candidate.pendingReview ?? []),
      ...candidate.fields
        .filter((item) => item.field === field)
        .flatMap((item) => item.pendingReview ?? []),
    ].filter(
      (item) =>
        openIds.has(item.uncertaintyId) &&
        item.targetDomain === "medcalc" &&
        item.targetPath === path,
    );
    if (observed && observed.evidence.sourceKind !== "audio_transcript") continue;
    const matchingAudio = passages.filter(({ source, original, alternatives }) => {
      if (!original && !alternatives.some(Boolean)) return false;
      if (observed) {
        if (observed.evidence.sourceId !== source.sourceId) return false;
        const value = observed.state === "Confirmed" ? observed.value : false;
        return (
          supportsScoreEvidence(spec, field, fieldRules, value, original, original) &&
          alternatives.some(
            (clause) => !supportsScoreEvidence(spec, field, fieldRules, value, clause, clause),
          )
        );
      }
      const originalValues = observations(spec, field, fieldRules, source, original, index).map(
        ({ value }) => value,
      );
      return alternatives.some((clause) => {
        const values = observations(spec, field, fieldRules, source, clause, index).map(
          ({ value }) => value,
        );
        return (
          originalValues.length !== values.length ||
          originalValues.some(
            (value) => !values.some((alternative) => sameValue(value, alternative)),
          )
        );
      });
    });
    if (!matchingAudio.length && !reported.length) continue;
    const higherPriority = eligibleScoreSources(sources)
      .eligible.filter(({ sourceKind }) => sourceKind !== "audio_transcript")
      .flatMap((source) => observations(spec, field, fieldRules, source, source.text, index));
    const priority = higherPriority.filter(
      ({ source }) =>
        source.sourceKind === "manual_note" || source.sourceKind === "clinician_input",
    );
    const authoritative = priority.length ? priority : higherPriority;
    if (
      authoritative[0] &&
      authoritative.every(({ value }) => sameValue(value, authoritative[0]!.value))
    ) {
      const { source, value, excerpt } = authoritative[0];
      const evidence = scoreEvidenceRef(source, excerpt);
      observed =
        value === false
          ? { state: "ExplicitlyDenied", evidence }
          : { state: "Confirmed", value, evidence };
      known.set(field, observed);
      continue;
    }
    if (authoritative.length) known.delete(field);
    targets.set(path, {
      domain: "medcalc" as const,
      path,
      text: observed?.state === "Confirmed" ? JSON.stringify(observed.value) : "",
      ...(matchingAudio.length && {
        sourceIds: matchingAudio.map(({ source }) => source.sourceId),
      }),
      evidenceText: matchingAudio.map(({ original }) => original).join("\n"),
      criticalTerms: matchingAudio.flatMap(({ span }) => [
        span.surfaceText,
        ...span.alternatives.map(({ text }) => text),
      ]),
      pendingReview: [
        ...reported,
        ...matchingAudio.map(({ span }) => ({
          uncertaintyId: span.id,
          targetDomain: "medcalc" as const,
          targetPath: path,
          clinicalImpact: "high" as const,
          reason: "As leituras do áudio dão respostas diferentes para esta variável.",
        })),
      ],
    });
  }
  const review = validateAcousticReview({
    ...context,
    targets: [...targets.values()],
    ...(candidate.resolvedByDoctorNoteIds && {
      resolvedByDoctorNoteIds: candidate.resolvedByDoctorNoteIds,
    }),
  });
  return {
    ...review,
    ineligibleFields,
    pendingReview: review.pendingReview.filter((item) =>
      targets
        .get(item.targetPath)
        ?.pendingReview?.some((suggestion) => suggestion.uncertaintyId === item.uncertaintyId),
    ),
  };
}

export function resolvedScoreFields(
  card: ScoreProposalCard,
  spec: LeanCalculatorCatalogEntry,
  rules: Rules,
  sources: readonly ScoreSource[],
  previouslyOpen?: ReadonlySet<string>,
) {
  const spans = new Map(
    sources.flatMap((source) =>
      (source.uncertainties ?? []).map((span) => [span.id, { span, source }] as const),
    ),
  );
  const pendingReview = (card.pendingReview ?? []).filter((item) => {
    const found = spans.get(item.uncertaintyId);
    return !found?.span.status || found.span.status === "open";
  });
  const changedReadings = Array.from(spans.values())
    .filter(
      ({ span }) =>
        previouslyOpen?.has(span.id) &&
        span.chosenText !== undefined &&
        span.chosenText !== span.surfaceText,
    )
    .map(({ source, span }) => ({
      id: span.id,
      source,
      before: acousticClause(source, span),
      after: reviewedAcousticClause(source, span),
    }));
  const fields = { ...card.fields };
  for (const [field, previous] of Object.entries(fields)) {
    const path = "fields." + field;
    const dependencies = card.pendingReview?.filter((item) => item.targetPath === path) ?? [];
    for (const { id, source, before, after } of changedReadings) {
      if (
        dependencies.some((item) => item.uncertaintyId === id) ||
        (previous.state !== "Missing" && previous.evidence.sourceKind !== "audio_transcript")
      )
        continue;
      const fieldRules = rules.get(field) ?? [];
      if (!after && previous.evidence.sourceId === source.sourceId) return null;
      const prior = observations(spec, field, fieldRules, source, before);
      const next = observations(spec, field, fieldRules, source, after);
      if (
        prior.some((hit) => !next.some((other) => sameValue(hit.value, other.value))) ||
        next.some((hit) => !prior.some((other) => sameValue(hit.value, other.value)))
      )
        return null;
      const observed = previous.state === "Confirmed" ? previous.value : false;
      if (
        previous.state !== "Missing" &&
        previous.evidence.sourceId === source.sourceId &&
        supportsScoreEvidence(spec, field, fieldRules, observed, before, before) &&
        !supportsScoreEvidence(spec, field, fieldRules, observed, after, after)
      )
        return null;
    }
    const decisions = dependencies.flatMap((item) => {
      const found = spans.get(item.uncertaintyId);
      return found?.span.status && found.span.status !== "open" ? [found] : [];
    });
    const [firstDecision, ...rest] = decisions;
    if (!firstDecision) continue;
    const remaining = pendingReview.filter((item) => item.targetPath === path);
    const { pendingReview: _previousReview, ...original } = previous;
    let value: TriStateField = original;
    if (decisions.some(({ span }) => span.status !== "dismissed")) {
      const readings = decisions
        .filter(({ span }) => span.status !== "dismissed")
        .map(({ span, source }) => {
          const clause = reviewedAcousticClause(source, span);
          return observations(spec, field, rules.get(field) ?? [], source, clause).map((match) => ({
            value: match.value,
            excerpt: match.excerpt,
            span,
          }));
        });
      const first = readings[0]?.[0];
      if (
        first &&
        readings.every(
          (candidates) =>
            candidates.length > 0 && candidates.every((hit) => sameValue(hit.value, first.value)),
        )
      ) {
        const evidence = {
          sourceKind:
            first.span.status === "resolved_by_note"
              ? ("manual_note" as const)
              : ("clinician_input" as const),
          sourceId: first.span.id,
          timestampMs: first.span.startMs,
          excerpt: first.excerpt,
        };
        value =
          first.value === false
            ? { state: "ExplicitlyDenied", evidence }
            : { state: "Confirmed", value: first.value, evidence };
      } else {
        value = {
          state: "Missing",
          evidence: {
            sourceKind: "clinician_input",
            sourceId: null,
            checkedSources: [firstDecision.span.id, ...rest.map(({ span }) => span.id)],
          },
          reason: "O trecho revisado não identifica um valor único válido para este campo.",
        };
      }
    }
    fields[field] = remaining.length ? { ...value, pendingReview: remaining } : value;
  }
  return { fields, pendingReview };
}
