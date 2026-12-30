import { overviewFollowUps } from "../native-clinical/overview-follow-up";
import { requireUnconflicted } from "../native-clinical/care-plan";
import type { OverviewOrigin } from "@pluma/contracts/ai/assistant";
import { prepareSystemAudit } from "@pluma/clinical-facts/system-audit";
import { nativeSystemAuditReducer } from "@pluma/projections/system-audit";
import { currentLabTimeline, labReceipt, verifyLabReceipt } from "../native-clinical/lab-readers";
import { normalizeLabAnalyte, normalizeLabUnit } from "@pluma/contracts/clinical/lab-measurement";
import { labAvailableAt } from "@pluma/projections/longitudinal";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { clinicDate, clinicDayBoundary } from "@pluma/clinical-domain/clinic-calendar";
import { requireEncounterAi } from "../native-clinical/encounters";
import { patientPii } from "./patient-pii";
import { clinicalNoteEvidence, richTextToPlainText } from "@pluma/shared/rich-text";
import { foldPtBr } from "@pluma/shared/text";
import {
  ModelRegistry,
  localTextRedactor,
  ClinicalAssistantPipeline,
  reviewedTurnText,
  type AssistantContext,
  type SemanticSource,
  semanticTranscriptSource,
} from "@pluma/ai-pipeline";
import type {
  AssistantCitation,
  AssistantDocumentAssistInput,
  AssistantMessage,
  AssistantTurnReceipt,
  CreateAssistantThreadInput,
  SendAssistantMessageInput,
} from "@pluma/contracts/ai/assistant";
import type { LibraryScope } from "@pluma/contracts/clinical/library";
import type { NativeActor } from "@pluma/contracts/native-patient";
import { calculatorMetadata } from "@pluma/medcalc-core";
import type { ClinicalEntity, ClinicalRecord } from "@pluma/clinical-facts/record";
import {
  assistantHistoryMessages,
  encodeAssistantSegment,
  verifyAssistantAppend,
  assistantSegmentMaxBytes,
  publicAssistantThread,
  type AssistantSegment,
} from "@pluma/projections/assistant-history";
import { listEncounterTranscriptTurns } from "@pluma/projections/longitudinal";
import { AppError } from "@pluma/shared/errors";
import { newId } from "@pluma/shared/ids";
import { Context, Effect, Layer } from "effect";
import { aiSettings, AiSettingsService } from "./ai-settings";
import { measuredLab, measuredVitals } from "./encounter-ai";
import { vaultAccessId } from "./encounter-identity";
import { NativeClinicalService, type NativeClinicalRepository } from "./native-clinical";

interface ThreadQuery {
  trashed?: boolean;
  search?: string | undefined;
  patientId?: string | undefined;
  consultationId?: string | undefined;
}

/** Private to one SSE request. Never serialized into a frame or sent to a model. */
export type ClinicalAssistantStreamSource = {
  readonly vaultAccess: string;
  readonly labSource: ReturnType<typeof labReceipt> | null;
  lastVerifiedFactRoot: string | null;
  verifyRoute?: (repo: NativeClinicalRepository) => void;
};
interface SendOptions {
  onSource?: (source: ClinicalAssistantStreamSource) => void;
  expectedAiChoiceAt?: string | null;
  receipt?: boolean;
  baseRevision?: string | undefined;
  onDelta?: (chunk: string) => void;
  signal?: AbortSignal;
}

const normalize = foldPtBr;

function tokens(text: string) {
  return [...new Set(normalize(text).match(/[\p{L}\d]{3,}/gu))]
    .filter(
      (word) =>
        ![
          "dos",
          "das",
          "com",
          "que",
          "para",
          "uma",
          "sobre",
          "qual",
          "como",
          "pelo",
          "pela",
        ].includes(word),
    )
    .slice(0, 40);
}

function visible(scope: LibraryScope, ownerUserId: string, actor: NativeActor) {
  return scope === "organization" || ownerUserId === actor.id;
}

function linkedPatient(
  repo: NativeClinicalRepository,
  patientId: string | null,
  consultationId: string | null,
) {
  const encounter = consultationId ? repo.encounters.get(consultationId) : null;
  if (patientId && encounter && encounter.patientId !== patientId)
    throw new AppError("O atendimento não pertence ao paciente informado.", 409);
  const resolved = encounter?.patientId ?? patientId;
  return { encounter, patient: resolved ? repo.context.patient(resolved) : null };
}

function assistantGrant(
  repo: NativeClinicalRepository,
  consultationId: string | null,
  expectedChoiceAt?: string | null,
) {
  if (!consultationId) return null;
  const record = repo.context.require("consultation", consultationId);
  requireUnconflicted(repo.context, record.streamId);
  return requireEncounterAi(record.entity, expectedChoiceAt);
}

// A patient-level request has no consultation ID from the client. Its private
// grant must still change if any active consultation is refused, closed or reopened.
function patientGrant(repo: NativeClinicalRepository, patientId: string, expected?: string | null) {
  requireUnconflicted(repo.context, patientId);
  const active: string[] = [];
  for (const record of repo.context.listIncludingDeleted("consultation", patientId)) {
    requireUnconflicted(repo.context, record.streamId);
    if (!record.deleted && record.entity.status === "in_progress")
      active.push(JSON.stringify([record.entity.id, requireEncounterAi(record.entity)]));
  }
  const grant = active.length ? repo.context.intent(active.toSorted()) : null;
  if (expected !== undefined) repo.context.expected(grant, expected);
  return grant;
}

function threadGrant(
  repo: NativeClinicalRepository,
  thread: ClinicalEntity<"assistantThread">,
  expected?: string | null,
) {
  if (thread.consultationId) return assistantGrant(repo, thread.consultationId, expected);
  return thread.patientId ? patientGrant(repo, thread.patientId, expected) : null;
}

function chartContext(
  repo: NativeClinicalRepository,
  patientId: string | null,
  consultationId: string | null,
  semantic = false,
) {
  const { patient, encounter } = linkedPatient(repo, patientId, consultationId);
  if (encounter) requireEncounterAi(encounter);
  const contextPii: AssistantContext["contextPii"] = { clinicianNames: [repo.context.actor.name] };
  const sources: AssistantCitation[] = [];
  const semanticSources: SemanticSource[] = [];
  if (!patient) return { labSource: null, sources, contextPii, semanticSources };
  const add = (
    sourceKind: AssistantCitation["sourceKind"],
    sourceId: string,
    title: string,
    excerpt: string,
    authority: SemanticSource["ref"]["sourceKind"] = "structured_chart",
    observedAt?: string,
  ) => {
    if (!excerpt.trim()) return;
    sources.push({ sourceKind, sourceId, title, excerpt: excerpt.slice(0, 5000) });
    if (sourceKind === "chart")
      semanticSources.push({
        title,
        text: excerpt,
        ref: { sourceKind: authority, sourceId, excerpt, ...(observedAt && { observedAt }) },
      });
  };
  if (encounter) {
    const draft = repo.encounters.getDraft(encounter.id);
    add(
      "chart",
      encounter.id,
      "Anotação manual do atendimento",
      [
        ["Motivo", draft?.reasonForEncounter ?? encounter.reasonForEncounter],
        ["Avaliação", draft?.assessment ?? encounter.assessment],
        ["Conduta registrada", draft?.plan ?? encounter.plan],
        [
          "Nota",
          (semantic ? clinicalNoteEvidence : richTextToPlainText)(
            (draft ?? encounter).richTextContentJson,
          ).trim(),
        ],
      ]
        .filter(([, value]) => value)
        .map(([label, value]) => label + ": " + value)
        .join("\n"),
      "manual_note",
    );
    const turns = listEncounterTranscriptTurns(repo.context.vault, patient.id, encounter.id);
    for (const turn of turns.slice(-12))
      add(
        "transcript",
        turn.turnId,
        `Trecho da transcrição (${turn.speaker}, ${turn.recordedAt})`,
        reviewedTurnText(turn),
      );
    const includedTurns = semantic ? turns : turns.slice(-12);
    semanticSources.push(...includedTurns.map(semanticTranscriptSource));
  }
  const summary = repo.structured.summary(patient.id);
  if (summary)
    add(
      "chart",
      patient.id,
      "Resumo clínico",
      [
        ["Problemas ativos", summary.activeProblems],
        ["Alergias registradas", summary.allergies],
        ["Medicações registradas", summary.currentMedications],
        ["Antecedentes", summary.relevantHistory],
      ]
        .filter(([, value]) => value)
        .map(([label, value]) => label + ": " + value)
        .join("\n"),
    );
  const alerts = repo.structured.safety(patient.id).filter(({ status }) => status === "active");
  for (const alert of alerts.slice(0, 12))
    add("chart", alert.id, "Registro de segurança", alert.label);
  const cutoff = Math.min(
    Date.now(),
    encounter ? clinicDayBoundary(encounter.consultationDate, "end") : Date.now(),
  );
  const timeline = currentLabTimeline(repo.structured.labTimeline(patient.id));
  const labs = timeline.filter((entry) => labAvailableAt(entry, cutoff));
  for (const { lab } of labs.slice(-8))
    add(
      "chart",
      lab.id,
      "Resultado laboratorial",
      measuredLab(lab) + " (" + lab.measuredAt + ")",
      "lab_result",
      lab.measuredAt,
    );
  for (const record of repo.context.listIncludingDeleted("vitalSigns", patient.id))
    requireUnconflicted(repo.context, record.streamId);
  const vitals = repo.structured
    .vitals(patient.id)
    .filter(({ takenAt }) => Date.parse(takenAt) <= cutoff);
  const dayStart = encounter ? clinicDayBoundary(encounter.consultationDate, "start") : null;
  const relevantVitals = encounter
    ? vitals
        .filter(
          (entry) =>
            entry.consultationId === encounter.id ||
            (dayStart !== null && Date.parse(entry.takenAt) >= dayStart),
        )
        .slice(0, 4)
    : vitals.slice(0, 4);
  for (const vital of relevantVitals) {
    const readings = measuredVitals(vital);
    if (!readings) continue;
    add(
      "chart",
      vital.id,
      "Sinais vitais",
      `${readings}\nData da aferição: ${vital.takenAt}`,
      "vital_sign",
      vital.takenAt,
    );
  }
  return {
    sources,
    labSource: labReceipt(repo.context, patient.id, timeline),
    contextPii: patientPii(repo, patient),
    semanticSources,
  };
}

const overviewCollectionDay = (date: string) => (date.length === 10 ? date : clinicDate(date));

// Spread the laboratory budget across comparable series before adding history.
// A repeated panel must not displace an older, different analyte.
function overviewLabSelection(
  timeline: ReturnType<NativeClinicalRepository["structured"]["labTimeline"]>,
) {
  type Entry = (typeof timeline)[number] & { day: string };
  const groups = new Map<string, Entry[]>();
  // A plain reverse would invert the required ID order for equal collection times.
  for (const entry of timeline.toSorted(
    (a, b) => b.latest - a.latest || a.lab.id.localeCompare(b.lab.id),
  )) {
    const { lab } = entry;
    const key = JSON.stringify([normalizeLabAnalyte(lab.analyte), normalizeLabUnit(lab.unit)]);
    const dated = { ...entry, day: overviewCollectionDay(lab.measuredAt) };
    const group = groups.get(key);
    if (group) group.push(dated);
    else groups.set(key, [dated]);
  }
  const budget = 32;
  const latest: Entry[] = [];
  const simultaneous: Entry[] = [];
  const historical: Entry[] = [];
  for (const group of groups.values()) {
    const first = group[0]!;
    latest.push(first);
    if (latest.length === budget) break;
    // A date-only result keeps all results on that collection day. Otherwise only
    // exact collection-time ties qualify, even when offsets differ.
    const unknownTime = group.some(
      ({ day, lab }) => day === first.day && lab.measuredAt.length === 10,
    );
    for (const item of group) {
      if (simultaneous.length === budget) break;
      if (
        item.lab.id !== first.lab.id &&
        (unknownTime ? item.day === first.day : item.latest === first.latest)
      )
        simultaneous.push(item);
    }
    const previous = group.find((item) => item.day !== first.day);
    const earliest = group.at(-1)!;
    if (previous && historical.length < budget) historical.push(previous);
    if (previous && earliest.day !== previous.day && historical.length < budget)
      historical.push(earliest);
  }
  // The cap applies after coverage selection; exact original results are never averaged.
  const selected = [...latest, ...simultaneous, ...historical]
    .slice(0, budget)
    .map(({ lab }) => lab);
  return { selected, omitted: timeline.length - selected.length };
}

// A bounded, explicit snapshot of finalized records. No transcripts, active drafts,
// external knowledge, personal instructions, or unrelated patients enter this request.
function patientOverviewContext(repo: NativeClinicalRepository, patientId: string) {
  const patient = repo.context.patient(patientId);
  // An overview without a consultation ID is still about this patient. Bind every
  // active grant to the snapshot so a denied or stale linked choice cannot be bypassed.
  const visits = repo.context.list("consultation", patientId);
  const active = visits.flatMap((record) => {
    // The common ancestor can be closed even while a peer is revoking an active choice.
    requireUnconflicted(repo.context, record.streamId);
    return record.entity.status === "in_progress"
      ? [[record.entity.id, requireEncounterAi(record.entity), record.revision.head]]
      : [];
  });
  const sources: AssistantCitation[] = [];
  const origins: OverviewOrigin[] = [];
  let omittedSources = 0;
  const truncatedSources = 0;
  let remaining = 14_000;
  const add = (
    kind: "clinicalSummary" | "patientSafety" | "consultation" | "labResult" | "vitalSigns",
    sourceId: string,
    field: string,
    title: string,
    excerpt: string,
  ) => {
    if (!excerpt.trim()) return;
    // A fragment could cut off a negation or qualification. Skip rather than turn
    // an incomplete sentence into an apparently complete chart finding.
    if (excerpt.length > Math.min(remaining, 4000)) {
      omittedSources++;
      return;
    }
    const record = repo.context.require(kind, sourceId);
    requireUnconflicted(repo.context, record.streamId);
    remaining -= excerpt.length;
    sources.push({ sourceKind: "chart", sourceId, title, excerpt });
    origins.push({
      kind: kind === "patientSafety" ? "patientSafetyEntry" : kind,
      sourceId,
      sourceHead: record.revision.head,
      field,
    });
  };
  const bounded = <T>(items: readonly T[], limit: number) => {
    omittedSources += Math.max(0, items.length - limit);
    return items.slice(0, limit);
  };
  const summary = repo.structured.summary(patientId);
  for (const [label, value] of [
    ["Problemas", summary.activeProblems],
    ["Alergias", summary.allergies],
    ["Medicações", summary.currentMedications],
    ["História", summary.relevantHistory],
    ["Notas", summary.importantNotes],
  ] as const) {
    if (value.trim())
      add(
        "clinicalSummary",
        patientId,
        label,
        "Resumo registrado: " + label + " · atualizado em " + summary.updatedAt,
        value,
      );
  }
  remaining = 14_000;
  const safety = repo.structured.safety(patientId);
  const encounters = repo.encounters.list(patientId, "completed");
  const timeline = currentLabTimeline(repo.structured.labTimeline(patientId));
  const vitals = repo.structured.vitals(patientId);
  for (const item of bounded(
    safety.toSorted(
      (a, b) =>
        Number(b.status === "active") - Number(a.status === "active") ||
        Number(b.category === "allergy" || b.category === "alert") -
          Number(a.category === "allergy" || a.category === "alert") ||
        b.updatedAt.localeCompare(a.updatedAt),
    ),
    48,
  ))
    add(
      "patientSafety",
      item.id,
      "label/details",
      "Segurança clínica · atualizado em " + item.updatedAt,
      "Registro " +
        { active: "ativo", inactive: "inativo", resolved: "resolvido" }[item.status] +
        " (" +
        item.category +
        "): " +
        item.label +
        "\n" +
        item.details,
    );
  remaining = 16_000;
  // Repeated identical notes must not crowd distinct older clinical evidence out of the context.
  const distinctEncounters = new Map<
    string,
    { newest: (typeof encounters)[number]; oldest: (typeof encounters)[number] }
  >();
  for (const item of encounters) {
    const text = [
      ["Motivo", item.reasonForEncounter],
      ["Avaliação", item.assessment],
      ["Conduta registrada", item.plan],
      ["Nota", clinicalNoteEvidence(item.richTextContentJson)],
    ]
      .filter(([, value]) => value?.trim())
      .map(([label, value]) => label + ": " + value)
      .join("\n");
    if (!text.trim()) continue;
    const group = distinctEncounters.get(text);
    if (group) group.oldest = item;
    else distinctEncounters.set(text, { newest: item, oldest: item });
  }
  const groups = [...distinctEncounters.entries()];
  const selectedGroups =
    groups.length > 12 ? [...groups.slice(0, 10), ...groups.slice(-2)] : groups;
  const omittedBeforeEncounters = omittedSources;
  let includedEncounters = 0;
  const addEncounter = (text: string, item: (typeof encounters)[number]) => {
    const before = sources.length;
    add(
      "consultation",
      item.id,
      "nota concluída",
      "Atendimento concluído · " + item.consultationDate,
      text,
    );
    includedEncounters += sources.length - before;
  };
  for (const [text, group] of selectedGroups) addEncounter(text, group.newest);
  for (const [text, group] of selectedGroups) {
    if (includedEncounters >= 12 || remaining < 200) break;
    if (group.oldest.id !== group.newest.id) addEncounter(text, group.oldest);
  }
  // Count skipped consultations once, including those excluded by the text budget.
  omittedSources = omittedBeforeEncounters + encounters.length - includedEncounters;
  remaining = 4_000;
  const labs = overviewLabSelection(timeline);
  omittedSources += labs.omitted;
  for (const lab of labs.selected)
    add(
      "labResult",
      lab.id,
      "value",
      "Resultado laboratorial · coleta " +
        lab.measuredAt +
        (lab.revision > 1 ? " · versão retificada" : ""),
      measuredLab(lab, "(unidade não informada)"),
    );
  remaining = 4_000;
  for (const vital of bounded(vitals, 16))
    add(
      "vitalSigns",
      vital.id,
      "aferição",
      "Sinais vitais · " + vital.takenAt,
      measuredVitals(vital),
    );
  const followUp = overviewFollowUps(repo, patientId);
  omittedSources += followUp.omitted;
  for (const fact of followUp.facts) {
    sources.push({
      sourceKind: "chart",
      sourceId: fact.origin.sourceId,
      title: fact.status + (fact.order ? " · ocorrência " + (fact.order.occurrence + 1) : ""),
      excerpt:
        fact.title + "\n" + (fact.due ? "Prazo registrado: " + fact.due : "Sem prazo registrado"),
    });
    origins.push(fact.origin);
  }
  const context: AssistantContext = {
    sources,
    contextPii: patientPii(repo, patient),
    memories: [],
  };
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        patientGrant(repo, patientId),
        summary,
        safety,
        encounters.map(({ id, updatedAt }) => [id, updatedAt]),
        timeline.map(({ lab }) => lab),
        vitals,
        context.contextPii,
        active,
        origins,
        followUp.items,
        sources,
        omittedSources,
        truncatedSources,
      ]),
    )
    .digest("hex");
  return { context, digest, omittedSources, truncatedSources, origins, followUps: followUp.items };
}

function assistantContext(
  repo: NativeClinicalRepository,
  patientId: string | null,
  consultationId: string | null,
  query: string,
  semantic = false,
): { context: AssistantContext; labSource: ReturnType<typeof labReceipt> | null } {
  const { labSource, ...chart } = chartContext(repo, patientId, consultationId, semantic);
  if (semantic) return { labSource, context: { ...chart, memories: [] } };
  const words = tokens(query);
  const score = (value: string) => {
    const terms = new Set(normalize(value).match(/[\p{L}\d]+/gu));
    return words.filter((word) => terms.has(word)).length;
  };
  const knowledge: AssistantCitation[] = repo.library.searchKnowledge(query, 5).map((hit) => ({
    sourceKind: "knowledge_base",
    sourceId: hit.documentId,
    title: hit.title,
    excerpt: [hit.sourceReference, hit.excerpt].filter(Boolean).join("\n"),
  }));
  const calculators: AssistantCitation[] = calculatorMetadata
    .filter((entry) => entry.references.length > 0)
    .map(({ id, name, description, tags, references }) => ({
      id,
      name,
      description,
      references,
      relevance: score([name, description, ...tags].join(" ")),
    }))
    .filter(({ relevance }) => relevance > 0)
    .toSorted((a, b) => b.relevance - a.relevance)
    .slice(0, 6)
    .map(({ id, name, description, references }) => ({
      sourceKind: "medcalc",
      sourceId: id,
      title: name,
      excerpt: [description, ...references].join("\n").slice(0, 1300),
    }));
  const memories = repo.library.activeInstructionsForActor().slice(0, 16);
  return {
    labSource,
    context: { ...chart, sources: [...chart.sources, ...knowledge, ...calculators], memories },
  };
}

function ownedThread(repo: NativeClinicalRepository, id: string, deleted = false) {
  repo.context.writePermission("assistantThread");
  const record = repo.context.find("assistantThread", id);
  if (!record || record.deleted !== deleted || record.entity.ownerUserId !== repo.context.actor.id)
    throw new AppError("Conversa não encontrada.", 404);
  return record;
}

const cancelled = () => new AppError("Geração interrompida.", 409);

function save(
  repo: NativeClinicalRepository,
  thread: ClinicalEntity<"assistantThread">,
  reason: string,
  type?: string,
  tombstone?: boolean,
) {
  return repo.context.save(
    "assistantThread",
    thread.id,
    thread,
    { action: reason },
    {
      reason,
      ...(type && { type }),
      ...(tombstone !== undefined && { tombstone }),
    },
  );
}

function completeThread(repo: NativeClinicalRepository, record: ClinicalRecord<"assistantThread">) {
  return publicAssistantThread(
    record.entity,
    assistantHistoryMessages(repo.context.vault, record.scopeId, record.entity),
  );
}

function appendTurn(
  repo: NativeClinicalRepository,
  record: ClinicalRecord<"assistantThread">,
  messages: [AssistantMessage, AssistantMessage],
  options: SendOptions,
) {
  const thread = record.entity;
  const previous = thread.history ?? null;
  const segment: AssistantSegment = {
    version: 1,
    threadId: thread.id,
    ownerUserId: thread.ownerUserId,
    patientId: thread.patientId,
    consultationId: thread.consultationId,
    previous,
    // The first append copies any original v1 inline messages once. No prior signed fact is modified.
    messages: previous ? messages : [...thread.messages, ...messages],
  };
  verifyAssistantAppend(thread, segment);
  const blobId = newId();
  const json = encodeAssistantSegment(segment);
  if (Buffer.byteLength(json) > assistantSegmentMaxBytes)
    throw new AppError(
      "O conteúdo desta interação excede o limite de armazenamento por resposta.",
      413,
    );
  const bytes = Buffer.from(json);
  try {
    // clinical.perform owns one SQLite transaction covering both blob and fact.
    repo.context.vault.writeBlob(record.scopeId, blobId, [bytes]);
  } finally {
    bytes.fill(0);
  }
  const saved = save(
    repo,
    {
      ...thread,
      updatedAt: messages[1].createdAt,
      messages: [],
      history: {
        blobId,
        previousBlobId: previous?.blobId ?? null,
        count: (previous?.count ?? thread.messages.length) + 2,
      },
    },
    "Mensagens da conversa salvas",
    "AssistantThreadTurnAppended.v1",
  );
  const committed = options.receipt
    ? repo.context.require("assistantThread", thread.id).revision.factId
    : undefined;
  if (committed && options.baseRevision === record.revision.factId) {
    const { messages: _messages, history: _history, ...metadata } = saved;
    return {
      kind: "assistant.turn.v1",
      baseRevision: record.revision.factId,
      messageCount: saved.history!.count,
      thread: { ...metadata, revision: committed },
      messages,
    } satisfies AssistantTurnReceipt;
  }
  // A stale/missing base gets the authoritative full result. Never retry a committed POST.
  return {
    ...publicAssistantThread(saved, [
      ...assistantHistoryMessages(repo.context.vault, record.scopeId, thread),
      ...messages,
    ]),
    ...(committed && { revision: committed }),
  };
}

const makeClinicalAssistant = Effect.gen(function* () {
  const clinical = yield* NativeClinicalService;
  const settings = yield* AiSettingsService;
  const pipeline = yield* ClinicalAssistantPipeline;
  const registry = yield* ModelRegistry;
  const active = new Map<string, AbortController>();
  // Tokens validate client-held results, not server-side copies of clinical text.
  const snapshotKey = randomBytes(32);
  const snapshotToken = (
    vaultId: string,
    actorId: string,
    patientId: string,
    digest: string,
    config: unknown,
  ) =>
    createHmac("sha256", snapshotKey)
      .update(JSON.stringify([vaultId, actorId, patientId, digest, config]))
      .digest("hex");

  const clear = Effect.sync(() => {
    for (const controller of active.values()) controller.abort();
    active.clear();
  });
  yield* Effect.addFinalizer(() => clear);

  function withGeneration<A, E>(
    key: string,
    signal: AbortSignal | undefined,
    work: (signal: AbortSignal) => Effect.Effect<A, E>,
  ) {
    return Effect.acquireUseRelease(
      Effect.suspend(() => {
        if (signal?.aborted) return Effect.fail(cancelled());
        if (active.has(key))
          return Effect.fail(new AppError("Já existe uma geração nesta conversa.", 409));
        const controller = new AbortController();
        active.set(key, controller);
        return Effect.succeed(controller);
      }),
      (controller) => {
        const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
        const stop = Effect.callback<never, AppError>((resume) => {
          const abort = () => resume(Effect.fail(cancelled()));
          if (combined.aborted) abort();
          else combined.addEventListener("abort", abort, { once: true });
          return Effect.sync(() => combined.removeEventListener("abort", abort));
        });
        return Effect.raceFirst(work(combined), stop);
      },
      (controller) =>
        Effect.sync(() => {
          if (active.get(key) === controller) active.delete(key);
        }),
    );
  }

  return {
    clear,
    exportCase: (actor: NativeActor, patientId: string) =>
      withGeneration(newId(), undefined, (signal) =>
        Effect.gen(function* () {
          const { summary, config, pii, vaultId, labSource, grant } = yield* clinical.perform(
            actor,
            (repo) => ({
              ...repo.workspaceOps.prepareCaseSummary(patientId),
              grant: patientGrant(repo, patientId),
              config: aiSettings(repo.context),
              pii: patientPii(repo, repo.context.patient(patientId)),
              vaultId: vaultAccessId(repo.context.vault),
            }),
          );
          let verifyRoute: ((repo: NativeClinicalRepository) => void) | undefined;
          const detector = yield* settings.withSettings(
            config,
            registry.getDeidentifierDetector(),
            undefined,
            {
              actor,
              vaultId,
              onRoute: (check) => {
                verifyRoute = check;
              },
              verify: (repo) => {
                patientGrant(repo, patientId, grant);
                verifyLabReceipt(repo.context, labSource);
              },
            },
          );
          if (!detector)
            return yield* Effect.fail(
              new AppError("Configure a desidentificação local antes de exportar o resumo.", 409),
            );
          const fields = [
            summary.activeProblems,
            summary.allergies,
            summary.medications,
            ...summary.latestLabs.flatMap(({ analyte, unit }) => [analyte, unit]),
          ];
          const redacted = yield* Effect.tryPromise({
            try: async () => {
              const redact = await localTextRedactor(fields, detector, pii, signal);
              return {
                ...summary,
                activeProblems: redact(summary.activeProblems),
                allergies: redact(summary.allergies),
                medications: redact(summary.medications),
                latestLabs: summary.latestLabs.map((lab) => ({
                  ...lab,
                  analyte: redact(lab.analyte),
                  unit: redact(lab.unit),
                })),
              };
            },
            catch: () =>
              new AppError("A desidentificação local falhou. O resumo não foi exportado.", 409),
          });
          yield* clinical.perform(actor, (repo) => {
            if (signal.aborted || !verifyRoute) throw cancelled();
            // Redaction uses the detector after registry lookup. Check its original
            // policy again inside the transaction that records a successful export.
            verifyRoute(repo);
            verifyLabReceipt(repo.context, labSource);
            patientGrant(repo, patientId, grant);
            repo.workspaceOps.recordCaseExport(patientId);
          });
          return redacted;
        }),
      ),
    overviewVersion: (actor: NativeActor, patientId: string) =>
      clinical.perform(actor, (repo) => {
        repo.context.writePermission("assistantThread");
        return {
          snapshot: snapshotToken(
            vaultAccessId(repo.context.vault),
            actor.id,
            patientId,
            patientOverviewContext(repo, patientId).digest,
            aiSettings(repo.context),
          ),
        };
      }),
    summarizePatient: (
      actor: NativeActor,
      patientId: string,
      requestSignal?: AbortSignal,
      knownSnapshot?: string,
    ) =>
      withGeneration("patient-overview:" + actor.id + ":" + patientId, requestSignal, (signal) =>
        Effect.gen(function* () {
          const prepared = yield* clinical.perform(
            actor,
            (repo) => {
              repo.context.writePermission("assistantThread");
              return {
                ...patientOverviewContext(repo, patientId),
                config: aiSettings(repo.context),
                vaultId: vaultAccessId(repo.context.vault),
              };
            },
            { operation: "/api/assistant/patients/:id/overview-summary", subjectId: patientId },
          );
          const snapshot = snapshotToken(
            prepared.vaultId,
            actor.id,
            patientId,
            prepared.digest,
            prepared.config,
          );
          if (knownSnapshot === snapshot) return { unchanged: true as const, snapshot };
          const verify = (repo: NativeClinicalRepository) => {
            repo.context.writePermission("assistantThread");
            if (signal.aborted || vaultAccessId(repo.context.vault) !== prepared.vaultId)
              throw cancelled();
            if (
              snapshotToken(
                prepared.vaultId,
                actor.id,
                patientId,
                patientOverviewContext(repo, patientId).digest,
                aiSettings(repo.context),
              ) !== snapshot
            )
              throw new AppError("O prontuário mudou durante a geração. Atualize a síntese.", 409);
          };
          const slots = yield* settings.withSettings(
            prepared.config,
            pipeline.summarizePatient(prepared.context, signal),
            {
              vaultId: prepared.vaultId,
              actorId: actor.id,
              kind: "patient-overview",
              subjectId: patientId,
              patientId,
            },
            { actor, vaultId: prepared.vaultId, verify },
          );
          return yield* clinical.perform(actor, (repo) => {
            verify(repo);
            const items = slots.map((slot) => {
              const citation = prepared.context.sources[slot]!;
              return {
                text: citation.title + ":\n" + citation.excerpt,
                citations: [citation],
                origin: prepared.origins[slot]!,
              };
            });
            if (prepared.context.sources.length)
              repo.context.vault.appendSystem(
                prepareSystemAudit(
                  {
                    type: "OverviewSourcesSelected.v1",
                    actor: repo.context.actor,
                    data: {
                      patientId,
                      snapshot,
                      sources: items.length,
                      followUps: prepared.followUps.length,
                    },
                  },
                  newId(),
                ),
                nativeSystemAuditReducer,
              );
            return {
              snapshot,
              selection: "source-slots-v1" as const,
              followUps: prepared.followUps,
              generatedAt: repo.context.now(),
              includedSources: prepared.context.sources.length,
              omittedSources: prepared.omittedSources,
              truncatedSources: prepared.truncatedSources,
              items,
            };
          });
        }),
      ),
    listThreads: (actor: NativeActor, query: ThreadQuery = {}) =>
      clinical.perform(actor, (repo) => {
        repo.context.writePermission("assistantThread");
        const search = normalize(query.search?.trim() ?? "");
        const records = query.trashed
          ? repo.context
              .listIncludingDeleted("assistantThread", query.patientId)
              .filter(({ deleted }) => deleted)
          : repo.context.list("assistantThread", query.patientId);
        return records
          .map(({ entity }) => entity)
          .filter(
            (thread) =>
              thread.ownerUserId === repo.context.actor.id &&
              (!query.consultationId || query.consultationId === thread.consultationId) &&
              (!search || normalize(thread.title).includes(search)),
          )
          .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .map((thread) => publicAssistantThread(thread, []));
      }),
    checkThread: (
      actor: NativeActor,
      threadId: string,
      expectedChoiceAt?: string | null,
      source?: ClinicalAssistantStreamSource,
    ) =>
      clinical.perform(actor, (repo) => {
        const record = ownedThread(repo, threadId).entity;
        const choice = threadGrant(repo, record, expectedChoiceAt);
        if (source) {
          source.verifyRoute?.(repo);
          if (
            vaultAccessId(repo.context.vault) !== source.vaultAccess ||
            (source.labSource?.patientId ?? null) !== record.patientId
          )
            throw cancelled();
          if (source.labSource) {
            const factRoot = repo.context.vault.verifiedFactRoot();
            if (factRoot !== source.lastVerifiedFactRoot) {
              verifyLabReceipt(repo.context, source.labSource);
              source.lastVerifiedFactRoot = factRoot;
            }
          }
        }
        return choice;
      }),
    getThread: (actor: NativeActor, threadId: string, includeRevision = false) =>
      clinical.perform(actor, (repo) => {
        const record = ownedThread(repo, threadId);
        return {
          ...completeThread(repo, record),
          ...(includeRevision && { revision: record.revision.factId }),
        };
      }),
    createThread: (
      actor: NativeActor,
      input: CreateAssistantThreadInput,
      includeRevision = false,
    ) =>
      clinical.perform(actor, (repo) => {
        repo.context.writePermission("assistantThread");
        const { patient, encounter } = linkedPatient(repo, input.patientId, input.consultationId);
        const now = repo.context.now();
        const title = input.title.trim();
        if (!title) throw new AppError("Informe um título para a conversa.");
        const saved = save(
          repo,
          {
            id: newId(),
            title,
            patientId: patient?.id ?? null,
            consultationId: encounter?.id ?? null,
            ownerUserId: repo.context.actor.id,
            messages: [],
            createdAt: now,
            updatedAt: now,
          },
          "Conversa criada",
        );
        return {
          ...saved,
          ...(includeRevision && {
            revision: repo.context.require("assistantThread", saved.id).revision.factId,
          }),
        };
      }),
    renameThread: (actor: NativeActor, threadId: string, title: string) =>
      clinical.perform(actor, (repo) => {
        const record = ownedThread(repo, threadId);
        const thread = record.entity;
        if (!title.trim()) throw new AppError("Informe um título para a conversa.");
        const saved = save(
          repo,
          { ...thread, title: title.trim(), updatedAt: repo.context.now(thread.updatedAt) },
          "Conversa renomeada",
        );
        return completeThread(repo, { ...record, entity: saved });
      }),
    trashThread: (actor: NativeActor, threadId: string, reason = "Conversa enviada à lixeira") =>
      clinical.perform(actor, (repo) => {
        const record = ownedThread(repo, threadId);
        const thread = record.entity;
        const saved = save(
          repo,
          { ...thread, updatedAt: repo.context.now(thread.updatedAt) },
          reason,
          "AssistantThreadTrashed.v1",
          true,
        );
        active.get(threadId)?.abort();
        return completeThread(repo, { ...record, entity: saved });
      }),
    restoreThread: (actor: NativeActor, threadId: string) =>
      clinical.perform(actor, (repo) => {
        const record = ownedThread(repo, threadId, true);
        const thread = record.entity;
        const saved = save(
          repo,
          { ...thread, updatedAt: repo.context.now(thread.updatedAt) },
          "Conversa restaurada",
          "AssistantThreadRestored.v1",
        );
        return completeThread(repo, { ...record, entity: saved });
      }),
    cancelGeneration: (actor: NativeActor, threadId: string) =>
      clinical.perform(actor, (repo) => {
        ownedThread(repo, threadId);
        active.get(threadId)?.abort();
        return { cancelled: true };
      }),
    sendMessage: (
      actor: NativeActor,
      threadId: string,
      input: SendAssistantMessageInput,
      options: SendOptions = {},
    ) =>
      Effect.gen(function* () {
        const prepared = yield* clinical.perform(actor, (repo) => {
          const { entity: thread } = ownedThread(repo, threadId);
          const choiceAt = threadGrant(repo, thread, options.expectedAiChoiceAt);
          if (
            input.attachments.length > 5 ||
            input.attachments.some(
              ({ mimeType }) => !["text/plain", "text/markdown"].includes(mimeType),
            )
          )
            throw new AppError("Anexe até cinco arquivos de texto ou Markdown.");
          const content = input.content.trim();
          if (!content) throw new AppError("Escreva uma mensagem.");
          const prompt = input.promptId
            ? repo.context.require("savedPrompt", input.promptId).entity
            : null;
          if (prompt && !visible(prompt.scope, prompt.ownerUserId, repo.context.actor))
            throw new AppError("Prompt não encontrado.", 404);
          return {
            content,
            choiceAt,
            instruction: prompt ? `${prompt.body}\n\n${content}` : content,
            config: aiSettings(repo.context),
            vaultId: vaultAccessId(repo.context.vault),
          };
        });
        return yield* withGeneration(threadId, options.signal, (signal) =>
          Effect.gen(function* () {
            const snapshot = yield* clinical.perform(
              actor,
              (repo) => {
                const { entity: thread, scopeId, revision } = ownedThread(repo, threadId);
                if (signal.aborted || vaultAccessId(repo.context.vault) !== prepared.vaultId)
                  throw cancelled();
                return {
                  patientId: thread.patientId,
                  choiceAt: threadGrant(repo, thread, prepared.choiceAt),
                  expectedHead: revision.head,
                  history: assistantHistoryMessages(repo.context.vault, scopeId, thread, 12),
                  ...assistantContext(
                    repo,
                    thread.patientId,
                    thread.consultationId,
                    prepared.instruction,
                  ),
                };
              },
              { operation: "/api/assistant/threads/:id/messages", subjectId: threadId },
            );
            const source: ClinicalAssistantStreamSource = {
              vaultAccess: prepared.vaultId,
              labSource: snapshot.labSource,
              lastVerifiedFactRoot: null,
            };
            options.onSource?.(source);
            const message = {
              ...snapshot.context,
              effort: input.effort,
              quickAction: input.quickAction,
              history: snapshot.history,
              attachments: input.attachments,
              content: prepared.instruction,
            };
            const response = yield* settings.withSettings(
              prepared.config,
              options.onDelta
                ? pipeline.streamRespond(message, options.onDelta, signal)
                : pipeline.respond(message),
              {
                vaultId: prepared.vaultId,
                actorId: actor.id,
                kind: "assistant-thread",
                subjectId: threadId,
                patientId: snapshot.patientId,
              },
              {
                actor,
                vaultId: prepared.vaultId,
                onRoute: (check) => {
                  source.verifyRoute = check;
                },
                verify: (repo) => {
                  const current = ownedThread(repo, threadId);
                  repo.context.expected(current.revision.head, snapshot.expectedHead);
                  threadGrant(repo, current.entity, snapshot.choiceAt);
                  verifyLabReceipt(repo.context, snapshot.labSource);
                },
              },
            );
            return yield* clinical.perform(actor, (repo) => {
              if (signal.aborted || vaultAccessId(repo.context.vault) !== prepared.vaultId)
                throw cancelled();
              source.verifyRoute?.(repo);
              const record = ownedThread(repo, threadId);
              repo.context.expected(record.revision.head, snapshot.expectedHead);
              const thread = record.entity;
              threadGrant(repo, thread, snapshot.choiceAt);
              verifyLabReceipt(repo.context, snapshot.labSource);
              const base = { effort: input.effort, quickAction: input.quickAction };
              const createdAt = repo.context.now(thread.updatedAt);
              const updatedAt = repo.context.now(createdAt);
              const messages: [AssistantMessage, AssistantMessage] = [
                {
                  ...base,
                  id: newId(),
                  role: "user",
                  content: prepared.content,
                  attachments: input.attachments,
                  citations: [],
                  createdAt,
                },
                {
                  ...base,
                  ...response,
                  id: newId(),
                  role: "assistant",
                  attachments: [],
                  createdAt: updatedAt,
                },
              ];
              return appendTurn(repo, record, messages, options);
            });
          }),
        );
      }),
    improveDocument: (actor: NativeActor, input: AssistantDocumentAssistInput) =>
      Effect.gen(function* () {
        const prepared = yield* clinical.perform(
          actor,
          (repo) => {
            repo.context.writePermission("assistantThread");
            return {
              config: aiSettings(repo.context),
              vaultId: vaultAccessId(repo.context.vault),
              choiceAt: assistantGrant(repo, input.consultationId, input.expectedAiChoiceAt),
              ...assistantContext(
                repo,
                null,
                input.consultationId,
                input.documentTitle + " " + input.instruction,
                Boolean(input.templateField),
              ),
            };
          },
          { operation: "/api/assistant/improve-document", subjectId: input.consultationId },
        );
        return yield* withGeneration(newId(), undefined, (signal) =>
          Effect.gen(function* () {
            const proposal = yield* settings.withSettings(
              prepared.config,
              pipeline.improveDocument({ ...input, ...prepared.context }),
              input.consultationId
                ? {
                    vaultId: prepared.vaultId,
                    actorId: actor.id,
                    kind: "document",
                    subjectId: input.consultationId,
                  }
                : undefined,
              {
                actor,
                vaultId: prepared.vaultId,
                verify: (repo) => {
                  assistantGrant(repo, input.consultationId, prepared.choiceAt);
                  verifyLabReceipt(repo.context, prepared.labSource);
                },
              },
            );
            return yield* clinical.perform(actor, (repo) => {
              repo.context.writePermission("assistantThread");
              if (signal.aborted || vaultAccessId(repo.context.vault) !== prepared.vaultId)
                throw cancelled();
              assistantGrant(repo, input.consultationId, prepared.choiceAt);
              verifyLabReceipt(repo.context, prepared.labSource);
              return proposal;
            });
          }),
        );
      }),
  };
});

export class ClinicalAssistantService extends Context.Service<
  ClinicalAssistantService,
  Effect.Success<typeof makeClinicalAssistant>
>()("@pluma/ClinicalAssistantService") {}

export const ClinicalAssistantLive = Layer.effect(ClinicalAssistantService, makeClinicalAssistant);
