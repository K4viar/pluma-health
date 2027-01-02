import { requireUnconflicted } from "../native-clinical/care-plan";
import {
  formatLabValue,
  labAnalyteLabel,
  normalizeLabAnalyte,
  numericLabValue,
  labUnitCompatible,
} from "@pluma/contracts/clinical/lab-measurement";
import type { PrepareAiPrescriptionReview } from "@pluma/contracts/clinical/document-review";
import {
  ScribeDecisions,
  listScribeReviews,
  scribeSourceStamp,
} from "../native-clinical/scribe-review";
import type { ScribeDecisionInput } from "@pluma/contracts/ai/scribe-decision";
import { patientPii } from "./patient-pii";
import { stableJsonStringify } from "@pluma/shared/json";
import {
  clinicalNoteEvidence,
  clinicalTemplateFields,
  clinicalTemplateFieldKey,
  hasClinicalTemplatePolicy,
  richTextToPlainText,
} from "@pluma/shared/rich-text";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import {
  AiPipelineError,
  RxSuggestionPipeline,
  ScorePipeline,
  ScribeService,
  type ScorePipelineCard,
  type ScoreSource,
} from "@pluma/ai-pipeline";
import { AcceptedScoreFactSchema } from "@pluma/clinical-facts/record";
import type { NativeActor } from "@pluma/contracts/native-patient";
import { consultationAllowsAi } from "@pluma/contracts/consultation";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { PrescriptionSafetyBlockedError } from "@pluma/contracts/primitives/errors";
import { EncounterId, PatientId, ProposalId } from "@pluma/contracts/primitives/ids";
import type { TranscriptSpeaker } from "@pluma/contracts/realtime/audio-stream";
import type { RealtimeEnvelope } from "@pluma/contracts/realtime/protocol";
import {
  encounterProposalGenerationSeconds,
  type ApproveScoreInput,
  type ScribeProposalInput,
} from "@pluma/contracts/realtime/encounter-api";
import { ProposedMedicationItem, type PrescriptionProposal } from "@pluma/contracts/rx/proposal";
import {
  getPatientLongitudinalContext,
  latestLabsByAnalyte,
  listEncounterTranscriptTurns,
} from "@pluma/projections/longitudinal";
import { resolveVersionedLibraryReview } from "@pluma/contracts/clinical/library";
import type { ScoreClinicalReviewSnapshot } from "@pluma/contracts/medcalc/score-trace";
import {
  buildCanonicalScoreEvaluation,
  calculateEffect,
  getCalculator,
  validateScoreAgainstSpec,
} from "@pluma/medcalc-core";
import { knownInputs } from "@pluma/medcalc-core/calculator-fields";
import {
  getLeanCalculatorSpec,
  type LeanCalculatorCatalogEntry,
} from "@pluma/medcalc-core/lean/index";
import { RxProtocolEngine } from "@pluma/rx-protocols";
import { AppError } from "@pluma/shared/errors";
import { YjsRoomManager } from "@pluma/realtime-sync";
import type { Vault } from "@pluma/vault-store";
import { Context, Effect, Layer, PubSub, Schema } from "effect";
import { calculatorDiscovery, aiSettings, AiSettingsService } from "./ai-settings";
import { EncounterEvents, type EncounterAiGrant, type EncounterEvent } from "./encounter-events";
import type { EncounterScope } from "./encounter-collaboration";
import { roomKey, stableId, vaultAccessId } from "./encounter-identity";
import {
  ClinicalRequestSession,
  NativeClinicalService,
  NativeClinicalRepository,
} from "./native-clinical";
import { persistProposalReview, type ProposalAudioReview } from "./proposal-audio-review";
import { hasVaultSession } from "../auth/local-auth";
import { requireEncounterAi } from "../native-clinical/encounters";
import { MedCalcService } from "./medcalc";

import {
  encounterClinicalChart,
  patientRegistrationEvidence,
  rxPatient,
  prescriptionAmendmentPatientFromContext,
} from "../native-clinical/prescription-context";
export function encounterContext(repo: NativeClinicalRepository, id: string, write = false) {
  if (write) repo.context.writePermission();
  else if (!roleHasPermission(repo.context.actor.role, "records:read"))
    throw new AppError("Permissão insuficiente.", 403);
  const encounter = repo.encounters.get(id);
  const patient = repo.context.patient(encounter.patientId);
  if (write && encounter.status !== "in_progress")
    throw new AppError("O atendimento já foi concluído.", 409);
  return { encounter, patient };
}

function encounterChart(repo: NativeClinicalRepository, id: string, active = true) {
  return encounterClinicalChart(repo.context, id, active);
}

export function prescriptionAmendmentPatient(repo: NativeClinicalRepository, encounterId: string) {
  return prescriptionAmendmentPatientFromContext(repo.context, encounterId);
}

// Preserve the proven Portuguese wording for calculators and clinician-facing citations.
export function measuredLab(
  lab: Pick<ReturnType<typeof encounterChart>["labs"][number], "analyte" | "unit" | "value">,
  missingUnit = "",
) {
  const label =
    normalizeLabAnalyte(lab.analyte) === "creatinine" ? "Creatinina" : labAnalyteLabel(lab.analyte);
  const unit = lab.unit ?? missingUnit;
  return label + ": " + formatLabValue(lab.value) + (unit ? " " + unit : "");
}

export function measuredVitals(vital: ReturnType<typeof encounterChart>["vitals"][number]) {
  const pressure = vital.bloodPressure.trim();
  const isPressure =
    /^\d{1,3}(?:[.,]\d{1,2})?\s*(?:[/x]|por)\s*\d{1,3}(?:[.,]\d{1,2})?(?:\s*mmHg)?$/iu.test(
      pressure,
    );
  const readings: readonly [string, string | number | null | undefined, string][] = [
    ["PA", isPressure ? pressure : null, ""],
    ["FC", vital.heartRateBpm, " bpm"],
    ["FR", vital.respiratoryRateBpm, " irpm"],
    ["Temperatura", vital.temperatureC, " °C"],
    ["SpO₂", vital.oxygenSaturationPercent, "%"],
    ["Peso", vital.weightKg, " kg"],
    ["Altura", vital.heightCm, " cm"],
    ["IMC", vital.bmi, " kg/m²"],
  ];

  return readings
    .flatMap(([label, value, unit]) => (value == null ? [] : [`${label}: ${value}${unit}`]))
    .join("\n");
}

function templateHeadings(content: unknown): string[] {
  if (!content || typeof content !== "object") return [];
  const node = content as { type?: unknown; content?: unknown; text?: unknown };
  if (node.type === "heading") {
    const label = richTextToPlainText(node).trim();
    return label ? [label] : [];
  }
  if (!Array.isArray(node.content)) return [];
  return node.content.flatMap(templateHeadings);
}

function encounterEvidence(
  repo: NativeClinicalRepository,
  id: string,
  readDraftText: (encounterId: EncounterId) => string | undefined,
  pendingIds?: ReadonlySet<string>,
) {
  const chart = encounterChart(repo, id);
  const { encounter, patient } = chart;
  const vaultId = vaultAccessId(repo.context.vault);
  const encounterId = EncounterId.make(id);
  const collaborativeNote = readDraftText(roomKey(vaultId, encounterId));
  const turns = listEncounterTranscriptTurns(repo.context.vault, patient.id, id);
  const draftRecord = repo.encounters.draftRecord(id);
  const draft = draftRecord?.entity;
  const summaryRecord = repo.context.find("clinicalSummary", patient.id);
  const note = richTextToPlainText((draft ?? encounter).richTextContentJson).trim();
  const manualSections = {
    motivo: draft?.reasonForEncounter ?? encounter.reasonForEncounter,
    avaliação: draft?.assessment ?? encounter.assessment,
    conduta: draft?.plan ?? encounter.plan,
    ...(note && { nota: note }),
  };
  const rawVital = chart.vitals.findLast((entry) => entry.consultationId === encounter.id);
  const vital = rawVital
    ? {
        ...rawVital,
        ...(rawVital.weightKg != null &&
          (chart.weight.status === "inconclusive" ||
            (chart.weight.observation !== null &&
              chart.weight.observation.sourceId !== rawVital.id)) && { weightKg: null }),
        ...(rawVital.heightCm != null &&
          (chart.height.status === "inconclusive" ||
            (chart.height.observation !== null &&
              chart.height.observation.sourceId !== rawVital.id)) && { heightCm: null }),
      }
    : undefined;
  const registration = patientRegistrationEvidence(chart);
  const noteRevision = {
    aiChoiceAt: encounter.aiPreferenceRecordedAt ?? null,
    updatedAt: encounter.updatedAt,
    draftFactId: draftRecord?.revision.factId ?? null,
    collaborativeDigest: noteDigest(collaborativeNote),
  };
  const digest = (reopen?: ReadonlySet<string>) =>
    createHash("sha256")
      .update(
        stableJsonStringify([
          patient.id,
          registration,
          manualSections,
          summaryRecord?.revision.factId,
          chart.labs,
          vital,
          turns.map(({ uncertainties, ...turn }) => [
            turn,
            uncertainties?.map(
              ({
                promoted: _promoted,
                status,
                chosenText,
                resolvedAt,
                noteScope,
                reviewTimeMs,
                ...acoustics
              }) =>
                !status || status === "open" || reopen?.has(acoustics.id)
                  ? acoustics
                  : { ...acoustics, status, chosenText, resolvedAt, noteScope, reviewTimeMs },
            ),
          ]),
        ]),
      )
      .digest("base64url");
  const clinicalEvidenceDigest = digest();
  const openAcousticIds = new Set(
    turns.flatMap((turn) =>
      (turn.uncertainties ?? [])
        .filter((span) => !span.status || span.status === "open")
        .map((span) => span.id),
    ),
  );
  return {
    chart,
    vaultId,
    encounterId,
    collaborativeNote,
    turns,
    draft,
    summary: summaryRecord?.entity,
    manualSections,
    vital,
    registration,
    noteRevision,
    clinicalEvidenceDigest,
    openAcousticIds,
    previousReviewDigest: pendingIds ? digest(pendingIds) : clinicalEvidenceDigest,
  };
}

function collect(
  repo: NativeClinicalRepository,
  id: string,
  readDraftText: (encounterId: EncounterId) => string | undefined,
  scribeOptions?: typeof ScribeProposalInput.Type,
) {
  const {
    chart,
    vaultId,
    encounterId,
    collaborativeNote,
    turns,
    draft,
    summary,
    manualSections,
    vital,
    registration,
    noteRevision,
    clinicalEvidenceDigest,
    openAcousticIds,
  } = encounterEvidence(repo, id, readDraftText);
  const { encounter, patient } = chart;
  const explicitSections = scribeOptions?.templateSections?.filter((section) => section.trim());
  const selectedTemplate = scribeOptions?.templateId
    ? repo.administration.templates().find((item) => item.id === scribeOptions.templateId)
    : undefined;
  const activeContent = draft?.richTextContentJson ?? encounter.richTextContentJson;
  const semanticFields = clinicalTemplateFields(activeContent);
  const fieldsOnlyTemplate = hasClinicalTemplatePolicy(activeContent);
  const protectedTemplate = fieldsOnlyTemplate || semanticFields.length > 0;
  const semanticManualSections = { ...manualSections, nota: clinicalNoteEvidence(activeContent) };
  const resolvedTemplateSections = semanticFields.length
    ? semanticFields.map(clinicalTemplateFieldKey)
    : explicitSections?.length
      ? explicitSections
      : selectedTemplate
        ? templateHeadings(selectedTemplate.contentJson)
        : templateHeadings(draft?.richTextContentJson ?? encounter.richTextContentJson);
  const latestLabs = latestLabsByAnalyte(chart.labs, (lab) => lab.latest);
  const laboratorySources = chart.labs.map(({ id: labId, analyte, value, unit, measuredAt }) => ({
    sourceKind: "lab_result" as const,
    sourceId: labId,
    exactScoreEvidence:
      numericLabValue(value) !== undefined &&
      labUnitCompatible(analyte, value, unit) &&
      latestLabs.get(normalizeLabAnalyte(analyte))?.id === labId,
    observedAt: measuredAt,
    text: measuredLab({ analyte, value, unit }),
  }));
  const measurements = vital ? measuredVitals(vital) : "";
  const summarySections = {
    problemas: summary?.activeProblems ?? "",
    alergias: summary?.allergies ?? "",
    medicamentos: summary?.currentMedications ?? "",
    antecedentes: summary?.relevantHistory ?? "",
    observações: summary?.importantNotes ?? "",
  };
  const structuredChartSections = {
    ...summarySections,
    ...(laboratorySources.length > 0 && {
      "exames laboratoriais": laboratorySources
        .map(({ text, observedAt }) => text + " (coleta: " + observedAt + ")")
        .join("\n"),
    }),
    ...(measurements &&
      vital && { "sinais vitais": measurements + "\nData da aferição: " + vital.takenAt }),
  };
  const sources: ScoreSource[] = [
    {
      sourceKind: "manual_note",
      sourceId: id,
      text: Object.values(protectedTemplate ? semanticManualSections : manualSections).join("\n"),
    },
    ...(registration.demographicsText
      ? [
          {
            sourceKind: "structured_chart" as const,
            sourceId: `${patient.id}:registration`,
            text: registration.demographicsText,
          },
        ]
      : []),
    {
      sourceKind: "structured_chart",
      sourceId: patient.id,
      text: Object.entries(summarySections)
        .filter(([, value]) => value.trim())
        .map(([label, value]) => label + ": " + value)
        .join("\n"),
    },
    ...laboratorySources,
    ...(vital && measurements
      ? [
          {
            sourceKind: "vital_sign" as const,
            sourceId: vital.id,
            text: measurements,
            observedAt: vital.takenAt,
          },
        ]
      : []),
    ...registration.priorAnthropometrics.map((entry) => ({
      sourceKind: "vital_sign" as const,
      sourceId: entry.id,
      text: entry.text,
      observedAt: entry.takenAt,
    })),
    ...turns.map(({ turnId, text, startedAtMs, uncertainties, speaker, recordedAt }) => ({
      sourceKind: "audio_transcript" as const,
      sourceId: turnId,
      text,
      timestampMs: startedAtMs,
      speaker,
      observedAt: recordedAt,
      ...(uncertainties && { uncertainties }),
    })),
  ];

  return {
    config: aiSettings(repo.context),
    discovery: calculatorDiscovery(repo.context),
    vaultId,
    noteRevision,
    clinicalEvidenceDigest,
    openAcousticIds,
    contextPii: patientPii(repo, patient),
    encounterId,
    patientId: PatientId.make(patient.id),
    sources:
      !protectedTemplate && collaborativeNote?.trim()
        ? [
            ...sources,
            { sourceKind: "manual_note" as const, sourceId: id, text: collaborativeNote },
          ]
        : sources,
    manualSections: protectedTemplate
      ? semanticManualSections
      : collaborativeNote?.trim()
        ? { ...manualSections, evolução: collaborativeNote }
        : manualSections,
    structuredChartSections,
    structuredSources: sources
      .filter((source) =>
        ["structured_chart", "lab_result", "vital_sign"].includes(source.sourceKind),
      )
      .map((source) => ({
        title:
          source.sourceKind === "lab_result"
            ? "Resultado laboratorial"
            : source.sourceKind === "vital_sign"
              ? "Sinais vitais"
              : source.sourceId.endsWith(":registration")
                ? "Cadastro do paciente"
                : "Resumo clínico",
        text: source.text,
        ref: {
          sourceKind: source.sourceKind,
          sourceId: source.sourceId,
          excerpt: source.text,
          ...(source.observedAt && { observedAt: source.observedAt }),
        },
      })),
    fieldsOnlyTemplate,
    ...(resolvedTemplateSections.length > 0 && { templateSections: resolvedTemplateSections }),
    ...(semanticFields.length > 0 && {
      templateFieldKinds: Object.fromEntries(
        semanticFields.flatMap((field) =>
          field.kind ? [[clinicalTemplateFieldKey(field), field.kind]] : [],
        ),
      ),
      templateFieldInstructions: Object.fromEntries(
        semanticFields.map((field) => [clinicalTemplateFieldKey(field), field.instruction]),
      ),
    }),
    transcriptTurns: turns,
    rxPatient: rxPatient(chart),
  };
}

function noteDigest(note: string | undefined) {
  return note?.trim() ? createHash("sha256").update(note).digest("base64url") : null;
}

type Proposal = ScorePipelineCard | PrescriptionProposal;
type ProposalEvent = Extract<EncounterEvent, { type: "proposal" }>["payload"];
type ProposalGeneration = Extract<EncounterEvent, { type: "proposal.generation" }>["payload"];
interface AutomaticProposalRun {
  streamId: string;
  sessionId: string;
  choiceAt: string | null;
  expiresAt: number;
  generation: ProposalGeneration;
  proposals: readonly ProposalEvent[];
}
const automaticKey = (actor: NativeActor, encounterId: string) =>
  JSON.stringify([encounterId, actor.id]);
const sameMedications = Schema.toEquivalence(Schema.Array(ProposedMedicationItem));
function scoreReviewSnapshot(
  repo: NativeClinicalRepository,
  calculatorId: string,
  calculatorVersion: string,
  variantId: string,
): ScoreClinicalReviewSnapshot {
  const reviews = repo.library.listClinicalLibraryReviews({
    itemKind: "medcalc",
    itemId: calculatorId,
  });
  const exactVariant = variantId !== calculatorId ? variantId : undefined;
  const variantResolved = exactVariant
    ? resolveVersionedLibraryReview(reviews, {
        itemKind: "medcalc",
        itemId: calculatorId,
        currentVersion: calculatorVersion,
        variantId: exactVariant,
      })
    : null;
  const resolved = variantResolved?.currentReview
    ? variantResolved
    : resolveVersionedLibraryReview(reviews, {
        itemKind: "medcalc",
        itemId: calculatorId,
        currentVersion: calculatorVersion,
        variantId: undefined,
      });
  return {
    kind: "recorded",
    status: resolved.effectiveStatus,
    humanReviewConfirmed: resolved.humanReviewConfirmed,
    itemVersion: calculatorVersion,
    ...(resolved.currentReview?.variantId && {
      variantId: resolved.currentReview.variantId,
    }),
    ...(resolved.currentReview?.temporalProvenance.reviewedAt && {
      reviewedAt: resolved.currentReview.temporalProvenance.reviewedAt,
    }),
    ...(resolved.currentReview?.id && { reviewId: resolved.currentReview.id }),
  };
}

function rejectBlocked(proposal: PrescriptionProposal) {
  if (proposal.blocked || proposal.alerts.some(({ severity }) => severity === "blocking"))
    throw new PrescriptionSafetyBlockedError({
      proposalId: proposal.proposalId,
      message: "A proposta contém um bloqueio de segurança.",
    });
}

const makeEncounterAi = Effect.gen(function* () {
  const clinical = yield* NativeClinicalService;
  const rooms = yield* YjsRoomManager;
  const events = yield* EncounterEvents;
  const settings = yield* AiSettingsService;
  const scribe = yield* ScribeService;
  const scores = yield* ScorePipeline;
  const medcalc = yield* MedCalcService;
  const rx = yield* RxSuggestionPipeline;
  const engine = yield* RxProtocolEngine;
  const automatic = new WeakMap<Vault, Map<string, AutomaticProposalRun>>();
  const scribeDecisions = new ScribeDecisions();
  const proposals = new Map<
    string,
    Pick<
      ReturnType<typeof collect>,
      "vaultId" | "noteRevision" | "clinicalEvidenceDigest" | "openAcousticIds"
    > & {
      proposal: Proposal;
      originalScore?: ScorePipelineCard;
      actorId: string;
      sessionId: string | undefined;
      expiresAt: number;
    }
  >();
  const publish = (
    vaultId: string,
    grant: EncounterAiGrant,
    payload: Extract<RealtimeEnvelope, { type: "proposal" }>["payload"],
  ) =>
    PubSub.publish(events, { vaultId, grant, message: { version: 1, type: "proposal", payload } });
  const remember = (
    proposal: Proposal,
    actorId: string,
    {
      vaultId,
      noteRevision,
      clinicalEvidenceDigest,
      openAcousticIds,
    }: Pick<
      ReturnType<typeof collect>,
      "vaultId" | "noteRevision" | "clinicalEvidenceDigest" | "openAcousticIds"
    >,
    sessionId: string | undefined,
    originalScore?: ScorePipelineCard,
  ) => {
    const oldest = proposals.keys().next();
    if (proposals.size >= 512 && !oldest.done) proposals.delete(oldest.value);
    proposals.set(proposal.proposalId, {
      proposal,
      ...(originalScore && { originalScore }),
      actorId,
      sessionId,
      vaultId,
      noteRevision,
      clinicalEvidenceDigest,
      openAcousticIds,
      expiresAt: Date.now() + 60 * 60_000,
    });
  };
  const lookup = (repo: NativeClinicalRepository, encounterId: string, proposalId: ProposalId) => {
    const { encounter } = encounterContext(repo, encounterId, true);
    requireEncounterAi(encounter);
    const saved = proposals.get(proposalId);
    if (
      !saved ||
      saved.expiresAt <= Date.now() ||
      saved.actorId !== repo.context.actor.id ||
      (saved.sessionId !== undefined &&
        !hasVaultSession(repo.context.vault, saved.sessionId, saved.actorId)) ||
      saved.vaultId !== vaultAccessId(repo.context.vault) ||
      saved.proposal.encounterId !== encounterId ||
      saved.noteRevision.aiChoiceAt !== (encounter.aiPreferenceRecordedAt ?? null)
    )
      throw new AppError("Proposta indisponível. Gere uma nova proposta.", 404);
    return saved;
  };
  const find = (repo: NativeClinicalRepository, encounterId: string, proposalId: ProposalId) => {
    const saved = lookup(repo, encounterId, proposalId);
    if ("protocolId" in saved.proposal) rejectBlocked(saved.proposal);
    if (saved.proposal.pendingReview?.length)
      throw new AppError(
        "Revise os pontos de áudio e atualize a proposta antes da aprovação.",
        409,
      );
    const current = encounterEvidence(repo, encounterId, rooms.readDraftText);
    if (
      !isDeepStrictEqual(current.noteRevision, saved.noteRevision) ||
      current.clinicalEvidenceDigest !== saved.clinicalEvidenceDigest
    )
      throw new AppError("As fontes clínicas foram alteradas. Gere uma nova proposta.", 409);
    return saved.proposal;
  };
  type CollectedSources = {
    readonly input: ReturnType<typeof collect>;
    readonly choiceAt: string | undefined;
    readonly roomVersion: ReturnType<typeof rooms.readDraftVersion>;
    readonly noteHead: string;
    readonly scribeStamp: string | null;
  };
  const collectSources = (
    actor: NativeActor,
    id: string,
    scribeOptions?: typeof ScribeProposalInput.Type,
    expectedChoiceAt?: string | null,
    includeScribeStamp = false,
  ) =>
    clinical.perform(actor, (repo) => {
      const { encounter } = encounterContext(repo, id, true);
      requireEncounterAi(encounter, expectedChoiceAt);
      return {
        input: collect(repo, id, rooms.readDraftText, scribeOptions),
        roomVersion: rooms.readDraftVersion(
          roomKey(vaultAccessId(repo.context.vault), EncounterId.make(id)),
        ),
        noteHead: repo.context.require("consultation", id).revision.head,
        scribeStamp: includeScribeStamp
          ? scribeSourceStamp(repo.context, encounter.patientId, id, scribeOptions?.templateId)
          : null,
        choiceAt: encounter.aiPreferenceRecordedAt,
      } satisfies CollectedSources;
    });
  const fromSources = <A, E>(
    actor: NativeActor,
    id: string,
    run: (context: ReturnType<typeof collect>) => Effect.Effect<A, E>,
    reviews?: (output: A) => readonly ProposalAudioReview[],
    scribeOptions?: typeof ScribeProposalInput.Type,
    // A bundle collects once and shares the snapshot across its stages.
    // Every stage still revalidates choice, vault and (where reviews apply)
    // the evidence digest before publishing, so a mid-bundle edit fails the
    // affected stage visibly instead of mixing evidence revisions.
    shared?: CollectedSources,
    originalScribeStamp: string | null = null,
  ) =>
    Effect.gen(function* () {
      let verifiedScribeStamp = originalScribeStamp;
      const { input, choiceAt } = shared ?? (yield* collectSources(actor, id, scribeOptions));
      // Recheck before the next stage, not only after expensive model work.
      if (shared)
        yield* clinical.perform(actor, (repo) => {
          const { encounter } = encounterContext(repo, id, true);
          requireEncounterAi(encounter, choiceAt ?? null);
          if (vaultAccessId(repo.context.vault) !== input.vaultId)
            throw new AppError("O cofre ativo mudou.", 409);
        });
      const output = yield* settings.withSettings(
        input.config,
        run(input),
        {
          vaultId: input.vaultId,
          actorId: actor.id,
          kind: "encounter",
          subjectId: input.encounterId,
          patientId: input.patientId,
        },
        {
          actor,
          vaultId: input.vaultId,
          verify: (repo) => {
            const { encounter } = encounterContext(repo, id, true);
            requireUnconflicted(repo.context, repo.context.require("consultation", id).streamId);
            requireUnconflicted(repo.context, input.patientId);
            if (encounter.patientId !== input.patientId)
              throw new AppError("O prontuário ativo mudou.", 409);
            requireEncounterAi(encounter, choiceAt ?? null);
          },
        },
      );
      const latest = yield* clinical.perform(actor, (repo) => {
        const { encounter } = encounterContext(repo, id, true);
        requireEncounterAi(encounter);
        if (encounter.aiPreferenceRecordedAt !== choiceAt)
          throw new AppError("A escolha de uso da IA mudou. Gere uma nova proposta.", 409);
        if (vaultAccessId(repo.context.vault) !== input.vaultId)
          throw new AppError("O cofre ativo mudou.", 409);
        if (
          originalScribeStamp !== null &&
          scribeSourceStamp(repo.context, encounter.patientId, id, scribeOptions?.templateId) !==
            originalScribeStamp
        )
          throw new AppError(
            "As versões das fontes clínicas mudaram. Gere uma nova proposta.",
            409,
          );
        if (reviews) {
          const current = encounterEvidence(repo, id, rooms.readDraftText);
          if (
            !isDeepStrictEqual(current.noteRevision, input.noteRevision) ||
            current.clinicalEvidenceDigest !== input.clinicalEvidenceDigest
          )
            throw new AppError("As fontes clínicas mudaram. Gere uma nova proposta.", 409);
          if (
            input.transcriptTurns.some((turn) => turn.uncertainties?.length) &&
            persistProposalReview(repo, input, reviews(output))
          ) {
            // A resolution authored by this very operation advances the transcript head.
            if (originalScribeStamp !== null)
              verifiedScribeStamp = scribeSourceStamp(
                repo.context,
                encounter.patientId,
                id,
                scribeOptions?.templateId,
              );
            return encounterEvidence(repo, id, rooms.readDraftText);
          }
        }
        return input;
      });
      return {
        input: {
          ...input,
          clinicalEvidenceDigest: latest.clinicalEvidenceDigest,
          openAcousticIds: latest.openAcousticIds,
        },
        output,
        verifiedScribeStamp,
      };
    }).pipe(
      Effect.timeoutOrElse({
        duration: encounterProposalGenerationSeconds * 1000,
        orElse: () =>
          Effect.fail(new AppError("O modelo excedeu o prazo para gerar a proposta.", 504)),
      }),
    );
  const scribeProof = (repo: NativeClinicalRepository, id: string, templateId?: string) => {
    const data = encounterEvidence(repo, id, rooms.readDraftText);
    const head = repo.context.require("consultation", id).revision.head;
    const room = rooms.readDraftVersion(roomKey(data.vaultId, EncounterId.make(id)));
    const stamp = scribeSourceStamp(repo.context, data.chart.patient.id, id, templateId);
    return {
      proof: repo.context.intent([
        data.clinicalEvidenceDigest,
        data.noteRevision,
        room,
        head,
        stamp,
      ]),
      stamp,
      head,
      room,
      data,
    };
  };
  const proposeScribeWithSources = (
    actor: NativeActor,
    id: string,
    options?: typeof ScribeProposalInput.Type,
    shared?: CollectedSources,
  ) =>
    Effect.gen(function* () {
      const snapshot = shared ?? (yield* collectSources(actor, id, options, undefined, true));
      const { input, output, verifiedScribeStamp } = yield* fromSources(
        actor,
        id,
        (source) =>
          Effect.gen(function* () {
            if (source.fieldsOnlyTemplate && !source.templateFieldInstructions)
              return yield* Effect.fail(
                new AppError(
                  "O modelo não possui campos IA pendentes. Edite o texto diretamente no editor.",
                  409,
                ),
              );
            return yield* scribe.draft(source);
          }),
        (draft) => [draft],
        options,
        snapshot,
        snapshot.scribeStamp,
      );
      const proposal = { ...output, aiChoiceAt: input.noteRevision.aiChoiceAt };
      const session = yield* ClinicalRequestSession;
      yield* clinical.perform(actor, (repo) => {
        const current = scribeProof(repo, id, options?.templateId);
        const choiceAt = requireEncounterAi(
          current.data.chart.encounter,
          input.noteRevision.aiChoiceAt,
        );
        if (
          !choiceAt ||
          current.data.vaultId !== input.vaultId ||
          current.head !== snapshot.noteHead ||
          !isDeepStrictEqual(current.room, snapshot.roomVersion) ||
          current.stamp !== verifiedScribeStamp ||
          !isDeepStrictEqual(current.data.noteRevision, input.noteRevision) ||
          current.data.clinicalEvidenceDigest !== input.clinicalEvidenceDigest
        )
          throw new AppError("As fontes clínicas mudaram. Gere uma nova proposta.", 409);
        scribeDecisions.register(repo.context, {
          proposal,
          session,
          choiceAt,
          proof: current.proof,
          noteHead: current.head,
          configuredModel:
            proposal.generation === "model"
              ? input.config.scribe?.model?.slice(0, 300) || null
              : null,
          ...(options?.templateId && { templateId: options.templateId }),
        });
      });
      yield* publish(
        input.vaultId,
        {
          choiceAt: input.noteRevision.aiChoiceAt,
          sessionId: yield* ClinicalRequestSession,
          issuerId: actor.id,
        },
        { kind: "scribe", proposal },
      );
      return {
        output: proposal,
        digestChanged:
          shared !== undefined &&
          input.clinicalEvidenceDigest !== shared.input.clinicalEvidenceDigest,
      };
    });
  const proposeScribe = (
    actor: NativeActor,
    id: string,
    options?: typeof ScribeProposalInput.Type,
    shared?: CollectedSources,
  ) => Effect.map(proposeScribeWithSources(actor, id, options, shared), ({ output }) => output);
  const proposeRx = (actor: NativeActor, id: string, shared?: CollectedSources) =>
    Effect.gen(function* () {
      const { input, output } = yield* fromSources(
        actor,
        id,
        (source) =>
          rx.propose({
            patient: source.rxPatient,
            contextPii: source.contextPii,
            sources: source.sources,
            clinicalContext: source.sources.map(({ text }) => text).join("\n"),
          }),
        (items) => items,
        undefined,
        shared,
      );
      for (const proposal of output) {
        remember(proposal, actor.id, input, yield* ClinicalRequestSession);
        yield* publish(
          input.vaultId,
          {
            choiceAt: input.noteRevision.aiChoiceAt,
            sessionId: yield* ClinicalRequestSession,
            issuerId: actor.id,
          },
          { kind: "rx", proposal },
        );
      }
      return output;
    });
  const reportProposalGeneration = (
    vault: Vault,
    actor: NativeActor,
    scope: EncounterScope,
    streamId: string,
    sessionId: string,
    choiceAt: string | null,
    status: ProposalGeneration["status"],
    result?: readonly ProposalEvent[],
  ) =>
    Effect.gen(function* () {
      const grant = { choiceAt, sessionId, issuerId: actor.id };
      const key = automaticKey(actor, scope.encounterId);
      const runs = automatic.get(vault) ?? new Map<string, AutomaticProposalRun>();
      if (result && runs.get(key)?.streamId !== streamId) return;
      automatic.set(vault, runs);
      const generation = { encounterId: scope.encounterId, patientId: scope.patientId, status };
      runs.delete(key);
      const oldest = runs.keys().next();
      if (runs.size >= 128 && !oldest.done) runs.delete(oldest.value);
      runs.set(key, {
        streamId,
        sessionId,
        choiceAt,
        generation,
        proposals: result ?? [],
        expiresAt: Date.now() + 60 * 60_000,
      });
      for (const payload of result ?? [])
        yield* PubSub.publish(events, {
          vaultId: scope.vaultId,
          grant,
          actorId: actor.id,
          message: { version: 1, type: "proposal", payload },
        });
      yield* PubSub.publish(events, {
        vaultId: scope.vaultId,
        grant,
        actorId: actor.id,
        message: { version: 1, type: "proposal.generation", payload: generation },
      });
    });
  return {
    proposalGeneration: (actor: NativeActor, scope: EncounterScope) =>
      clinical.perform(actor, (repo) => {
        const { encounter, patient } = encounterContext(repo, scope.encounterId);
        const state = automatic
          .get(repo.context.vault)
          ?.get(automaticKey(actor, scope.encounterId));
        if (
          !state ||
          state.expiresAt <= Date.now() ||
          !hasVaultSession(repo.context.vault, state.sessionId, actor.id) ||
          state.choiceAt !== (encounter.aiPreferenceRecordedAt ?? null) ||
          encounter.status !== "in_progress" ||
          !consultationAllowsAi(encounter.aiPreference) ||
          vaultAccessId(repo.context.vault) !== scope.vaultId ||
          patient.id !== scope.patientId
        )
          return undefined;
        return state;
      }),
    reportProposalGeneration,
    failProposalGeneration: (
      vault: Vault,
      actor: NativeActor,
      scope: EncounterScope,
      streamId: string,
      sessionId: string,
      choiceAt: string | null,
    ) =>
      Effect.suspend(() =>
        automatic.get(vault)?.get(automaticKey(actor, scope.encounterId))?.generation.status ===
        "generating"
          ? reportProposalGeneration(
              vault,
              actor,
              scope,
              streamId,
              sessionId,
              choiceAt,
              "failed",
              [],
            )
          : Effect.void,
      ),
    longitudinal: (actor: NativeActor, id: string) =>
      clinical.perform(
        actor,
        ({ context }) => {
          context.patient(id);
          return getPatientLongitudinalContext(context.vault, id);
        },
        { operation: "/api/patients/:patientId/longitudinal", subjectId: id },
      ),
    transcripts: (actor: NativeActor, id: string) =>
      clinical.perform(
        actor,
        (repo) => {
          const { patient } = encounterContext(repo, id);
          return listEncounterTranscriptTurns(repo.context.vault, patient.id, id);
        },
        { operation: "/api/encounters/:encounterId/transcripts", subjectId: id },
      ),
    updateTranscriptSpeaker: (
      actor: NativeActor,
      id: string,
      turnId: string,
      speaker: TranscriptSpeaker,
    ) =>
      clinical.perform(actor, (repo) => {
        const { context } = repo;
        context.writePermission("transcriptFinal");
        const { patient } = encounterContext(repo, id);
        const current = context.require("transcriptFinal", turnId).entity;
        if (current.encounterId !== id || current.patientId !== patient.id)
          throw new AppError("Turno de transcrição não encontrado neste atendimento.", 404);
        if (current.speaker === speaker && current.diarizationReconciled) return current;
        return context.save(
          "transcriptFinal",
          turnId,
          { ...current, speaker, diarizationReconciled: true },
          { speaker },
          { reason: "Identificação do falante revisada pelo profissional" },
        );
      }),
    proposeScribe,
    decideScribe: (actor: NativeActor, id: string, input: ScribeDecisionInput) =>
      Effect.gen(function* () {
        const session = yield* ClinicalRequestSession;
        return yield* clinical.perform(actor, (repo) =>
          scribeDecisions.decide(repo.context, id, input, session, (template) => {
            const { data, proof, room } = scribeProof(repo, id, template);
            return {
              proof,
              roomId: room?.instanceId,
              roomNote: rooms.readDraftNote(roomKey(data.vaultId, data.encounterId)),
              notes: [data.collaborativeNote, ...Object.values(data.manualSections)],
            };
          }),
        );
      }),
    scribeReceipts: (actor: NativeActor, id: string) =>
      clinical.perform(actor, (repo) => listScribeReviews(repo.context, id), {
        operation: "/api/encounters/:encounterId/scribe/decisions",
        subjectId: id,
      }),
    proposeScores: (actor: NativeActor, id: string, calculatorId?: string) =>
      Effect.gen(function* () {
        const { input, output } = yield* fromSources(
          actor,
          id,
          (inputLocal2) =>
            calculatorId
              ? scores.extractCalculators(inputLocal2, [calculatorId])
              : scores.propose(inputLocal2),
          (items) => items,
        );
        for (const proposal of output) {
          remember(proposal, actor.id, input, yield* ClinicalRequestSession);
          yield* publish(
            input.vaultId,
            {
              choiceAt: input.noteRevision.aiChoiceAt,
              sessionId: yield* ClinicalRequestSession,
              issuerId: actor.id,
            },
            { kind: "score", proposal },
          );
        }
        return output;
      }),
    proposeRx,
    proposeEncounterBundle: (
      actor: NativeActor,
      id: string,
      roles: ReturnType<typeof AiSettingsService.Service.proposalRoles>,
      expectedChoiceAt: string | null,
    ) =>
      Effect.gen(function* () {
        // Collect the encounter sources once for the whole bundle instead
        // of once per stage; if Scribe persists an acoustic review resolution,
        // refresh the shared snapshot so downstream stages do not fail 409
        // against the pre-review evidence digest.
        let sharedOutcome =
          roles.scribe || roles.score || roles.rx
            ? yield* Effect.result(
                collectSources(actor, id, undefined, expectedChoiceAt, roles.scribe),
              )
            : undefined;
        let shared = sharedOutcome?._tag === "Success" ? sharedOutcome.success : undefined;
        const scribeRun = yield* !roles.scribe
          ? Effect.result(Effect.succeed({ output: null, digestChanged: false }))
          : sharedOutcome?._tag === "Failure"
            ? Effect.result(Effect.fail(sharedOutcome.failure))
            : Effect.result(proposeScribeWithSources(actor, id, undefined, shared));
        const scribeOutcome =
          scribeRun._tag === "Success"
            ? ({ _tag: "Success", success: scribeRun.success.output } as const)
            : scribeRun;
        if (
          scribeRun._tag === "Success" &&
          scribeRun.success.digestChanged &&
          (roles.score || roles.rx)
        ) {
          sharedOutcome = yield* Effect.result(
            collectSources(actor, id, undefined, expectedChoiceAt),
          );
          shared = sharedOutcome._tag === "Success" ? sharedOutcome.success : undefined;
        }
        const selectionOutcome = !roles.score
          ? undefined
          : sharedOutcome?._tag === "Failure"
            ? yield* Effect.result(Effect.fail(sharedOutcome.failure))
            : yield* Effect.result(
                fromSources(
                  actor,
                  id,
                  (input) =>
                    scores
                      .selectCalculators(input)
                      .pipe(
                        Effect.catch((error) =>
                          error instanceof AiPipelineError &&
                          error.code === "score_router_unconfigured"
                            ? Effect.succeed(null)
                            : Effect.fail(error),
                        ),
                      ),
                  undefined,
                  undefined,
                  shared,
                ),
              );
        const scoreRun =
          selectionOutcome?._tag === "Success"
            ? yield* Effect.result(
                Effect.gen(function* () {
                  const selectedIds = selectionOutcome.success.output;
                  if (!selectedIds?.length) return { output: [], digestChanged: false };
                  const { input, output } = yield* fromSources(
                    actor,
                    id,
                    (inputLocal6) =>
                      scores.extractCalculators(
                        inputLocal6,
                        inputLocal6.discovery.enabled
                          ? selectedIds.filter(
                              (calculatorId) =>
                                !inputLocal6.discovery.excludedIds.includes(calculatorId),
                            )
                          : [],
                      ),
                    (items) => items,
                    undefined,
                    shared,
                  );
                  for (const proposal of output) {
                    remember(proposal, actor.id, input, yield* ClinicalRequestSession);
                    yield* publish(
                      input.vaultId,
                      {
                        choiceAt: input.noteRevision.aiChoiceAt,
                        sessionId: yield* ClinicalRequestSession,
                        issuerId: actor.id,
                      },
                      { kind: "score", proposal },
                    );
                  }
                  return {
                    output,
                    digestChanged:
                      shared !== undefined &&
                      input.clinicalEvidenceDigest !== shared.input.clinicalEvidenceDigest,
                  };
                }),
              )
            : undefined;
        const scoreOutcome =
          scoreRun?._tag === "Success"
            ? ({ _tag: "Success", success: scoreRun.success.output } as const)
            : scoreRun;
        if (scoreRun?._tag === "Success" && scoreRun.success.digestChanged && roles.rx) {
          sharedOutcome = yield* Effect.result(
            collectSources(actor, id, undefined, expectedChoiceAt),
          );
          shared = sharedOutcome._tag === "Success" ? sharedOutcome.success : undefined;
        }
        const rxOutcome = yield* !roles.rx
          ? Effect.result(Effect.succeed([]))
          : sharedOutcome?._tag === "Failure"
            ? Effect.result(Effect.fail(sharedOutcome.failure))
            : Effect.result(proposeRx(actor, id, shared));
        const result: ProposalEvent[] = [];
        if (scribeOutcome._tag === "Success" && scribeOutcome.success)
          result.push({ kind: "scribe", proposal: scribeOutcome.success });
        if (scoreOutcome?._tag === "Success")
          for (const proposal of scoreOutcome.success) result.push({ kind: "score", proposal });
        if (rxOutcome._tag === "Success")
          for (const proposal of rxOutcome.success) result.push({ kind: "rx", proposal });
        const failure = [scribeOutcome, selectionOutcome, scoreOutcome, rxOutcome].find(
          (outcome) => outcome?._tag === "Failure",
        );
        const scoreRouting =
          !selectionOutcome ||
          (selectionOutcome._tag === "Success" && selectionOutcome.success.output === null)
            ? ("unconfigured" as const)
            : selectionOutcome._tag === "Success" &&
                !selectionOutcome.success.input.discovery.enabled
              ? ("disabled" as const)
              : ("evaluated" as const);
        return { result, failure, scoreRouting };
      }),
    recalculateReviewedScore: (actor: NativeActor, id: string, proposalId: ProposalId) =>
      Effect.gen(function* () {
        const candidate = yield* clinical.perform(actor, (repo) => {
          const { patient } = encounterContext(repo, id, true);
          const saved = lookup(repo, id, proposalId);
          const card = saved.proposal;
          if (!("kind" in card) || card.patientId !== patient.id)
            throw new AppError("Proposta de escore indisponível.", 404);
          const current = encounterEvidence(repo, id, rooms.readDraftText, saved.openAcousticIds);
          if (
            !isDeepStrictEqual(current.noteRevision, saved.noteRevision) ||
            current.previousReviewDigest !== saved.clinicalEvidenceDigest
          )
            throw new AppError("As fontes clínicas foram alteradas. Gere uma nova proposta.", 409);
          if (current.clinicalEvidenceDigest === saved.clinicalEvidenceDigest)
            return { ready: card };
          const original = saved.originalScore ?? card;
          const nextId = ProposalId.make(
            stableId("reviewed-score", original.proposalId, current.clinicalEvidenceDigest),
          );
          const cached = proposals.get(nextId)?.proposal;
          if (cached && "kind" in cached) return { ready: cached };
          const sources = current.turns.map(
            ({ turnId, text, startedAtMs, uncertainties, speaker, recordedAt }) => ({
              sourceKind: "audio_transcript" as const,
              sourceId: turnId,
              text,
              timestampMs: startedAtMs,
              speaker,
              observedAt: recordedAt,
              ...(uncertainties && { uncertainties }),
            }),
          );
          return { saved, card: original, nextId, sources, digest: current.clinicalEvidenceDigest };
        });
        if (candidate.ready) return candidate.ready;
        const result = yield* scores
          .recalculateReviewed(
            candidate.card,
            candidate.sources,
            candidate.nextId,
            candidate.saved.openAcousticIds,
          )
          .pipe(
            Effect.mapError((error) =>
              error._tag === "CalculatorError" && error.code === "invalid_input"
                ? new AppError(
                    "O valor revisado foi recusado pelo motor do escore. Confira a medida no trecho e na evolução.",
                    422,
                  )
                : error,
            ),
          );
        if (!result)
          return yield* Effect.fail(
            new AppError("A revisão alterou outra fonte do escore. Gere uma nova proposta.", 409),
          );
        const verified = yield* clinical.perform(actor, (repo) => {
          encounterContext(repo, id, true);
          if (lookup(repo, id, proposalId) !== candidate.saved)
            throw new AppError("A proposta mudou. Gere uma nova proposta.", 409);
          const current = encounterEvidence(repo, id, rooms.readDraftText);
          if (
            candidate.digest !== current.clinicalEvidenceDigest ||
            !isDeepStrictEqual(current.noteRevision, candidate.saved.noteRevision)
          )
            throw new AppError("As fontes clínicas mudaram. Gere uma nova proposta.", 409);
          const cached = proposals.get(candidate.nextId)?.proposal;
          if (cached && "kind" in cached) return cached;
          remember(result, actor.id, current, candidate.saved.sessionId, candidate.card);
          return result;
        });
        if (verified === result)
          yield* publish(
            candidate.saved.vaultId,
            {
              choiceAt: candidate.saved.noteRevision.aiChoiceAt,
              sessionId: candidate.saved.sessionId,
              issuerId: actor.id,
            },
            { kind: "score", proposal: verified },
          );
        return verified;
      }),
    approveScoreProposal: (
      actor: NativeActor,
      id: string,
      { proposalId, fields }: typeof ApproveScoreInput.Type,
    ) =>
      Effect.gen(function* () {
        const scoreId = stableId("accepted-score", proposalId);
        const existingScore = (repo: NativeClinicalRepository, patientId: string) => {
          const existing = repo.context.find("acceptedScore", scoreId)?.entity;
          if (
            existing?.acceptedByClinicianId === actor.id &&
            existing.encounterId === id &&
            existing.patientId === patientId
          )
            return existing;
          return undefined;
        };
        const save = (
          repo: NativeClinicalRepository,
          verified: Extract<ScorePipelineCard, { kind: "computable" }>,
          spec: LeanCalculatorCatalogEntry,
        ) => {
          const registered = getCalculator(verified.calculatorId);
          if (!registered)
            throw new AppError("Calculadora não reconhecida no catálogo clínico.", 409);
          if (verified.calculatorVersion !== registered.version)
            throw new AppError("A versão da calculadora mudou. Gere uma nova proposta.", 409);
          const { kind: _, fields: inputs, trace, ...rest } = verified;
          const clinicalReview = trace
            ? scoreReviewSnapshot(
                repo,
                verified.calculatorId,
                verified.calculatorVersion,
                trace.variantId,
              )
            : undefined;
          const score = Schema.decodeUnknownSync(AcceptedScoreFactSchema)({
            ...rest,
            ...(trace && clinicalReview ? { trace: { ...trace, clinicalReview } } : {}),
            scoreId,
            inputs,
            factType: "accepted_score",
            acceptedAt: repo.context.now(),
            acceptedByClinicianId: actor.id,
          });
          const validationError = validateScoreAgainstSpec(score, spec);
          if (validationError) throw new AppError(validationError, 409);
          return repo.context.save(
            "acceptedScore",
            scoreId,
            score,
            { proposalId },
            {
              reason: "Escore aceito pelo profissional",
            },
          );
        };

        const candidate = yield* clinical.perform(actor, (repo) => {
          const { patient } = encounterContext(repo, id, true);
          const existing = existingScore(repo, patient.id);
          if (existing) return existing;
          const proposal = find(repo, id, proposalId);
          if (!("kind" in proposal) || proposal.patientId !== patient.id)
            throw new AppError("A proposta ainda não tem um escore calculado.", 409);
          return proposal;
        });
        if ("factType" in candidate) return candidate;

        const spec = yield* Effect.tryPromise({
          try: (signal) => getLeanCalculatorSpec(candidate.calculatorId, { signal }, medcalc),
          catch: () => new AppError("Descritor da calculadora indisponível.", 503),
        });
        if (!spec || spec.id !== candidate.calculatorId)
          return yield* Effect.fail(new AppError("Descritor da calculadora indisponível.", 409));

        if (candidate.kind === "computable") {
          const values = knownInputs(candidate.fields);
          const evaluated = yield* calculateEffect(candidate.calculatorId, values, medcalc).pipe(
            Effect.mapError(
              () => new AppError("Não foi possível verificar o escore no motor clínico.", 409),
            ),
          );
          const canonical = yield* Effect.try({
            try: () =>
              buildCanonicalScoreEvaluation({
                calculatorId: candidate.calculatorId,
                spec,
                fields: candidate.fields,
                values,
                evaluated,
                computedAt: candidate.engineStamp.computedAt,
              }),
            catch: (error) =>
              new AppError(
                error instanceof Error && error.message.trim()
                  ? error.message
                  : "O resultado do escore divergiu do motor clínico.",
                409,
              ),
          });
          if (
            candidate.scoreDisplay !== canonical.scoreDisplay ||
            candidate.numericScore !== canonical.numericScore ||
            candidate.category !== canonical.category ||
            candidate.severity !== canonical.severity ||
            candidate.interpretation !== canonical.interpretation ||
            candidate.calculatorName !== canonical.calculatorName ||
            !isDeepStrictEqual(candidate.engineResult, canonical.engineResult)
          )
            return yield* Effect.fail(
              new AppError(
                "O resultado da proposta divergiu do contrato atual do motor clínico. Gere uma nova proposta.",
                409,
              ),
            );
          const verified: Extract<ScorePipelineCard, { kind: "computable" }> = {
            ...candidate,
            ...canonical,
          };
          return yield* clinical.perform(actor, (repo) => {
            const { patient } = encounterContext(repo, id, true);
            const existing = existingScore(repo, patient.id);
            if (existing) return existing;
            if (find(repo, id, proposalId) !== candidate)
              throw new AppError("A proposta do escore mudou.", 409);
            return save(repo, verified, spec);
          });
        }

        if (!fields)
          return yield* Effect.fail(
            new AppError("Preencha os campos obrigatórios do escore.", 409),
          );
        const completed = yield* scores
          .complete(candidate, fields)
          .pipe(
            Effect.mapError(
              () => new AppError("Não foi possível verificar os campos do escore.", 409),
            ),
          );

        return yield* clinical.perform(actor, (repo) => {
          const { patient } = encounterContext(repo, id, true);
          const existing = existingScore(repo, patient.id);
          if (existing) return existing;
          if (
            find(repo, id, proposalId) !== candidate ||
            completed.patientId !== patient.id ||
            completed.calculatorId !== candidate.calculatorId ||
            completed.calculatorVersion !== candidate.calculatorVersion
          )
            throw new AppError("A proposta do escore mudou.", 409);
          return save(repo, completed, spec);
        });
      }),
    preparePrescriptionProposal: (
      actor: NativeActor,
      id: string,
      command: PrepareAiPrescriptionReview,
    ) =>
      Effect.gen(function* () {
        const session = yield* ClinicalRequestSession;
        if (command.editorScope.kind !== "active" || command.editorScope.consultationId !== id)
          return yield* Effect.fail(new AppError("Revise a proposta no atendimento ativo.", 409));

        const candidate = yield* clinical.perform(actor, (repo) => {
          const patient = rxPatient(encounterChart(repo, id));
          const stored = lookup(repo, id, command.proposalId);
          if (!session || stored.sessionId !== session)
            throw new AppError("Proposta de outra sessão. Gere novamente.", 409);
          const saved = stored.proposal;
          if (!("protocolId" in saved) || saved.patientId !== patient.patientId)
            throw new AppError("Proposta de prescrição indisponível.", 404);
          rejectBlocked(saved);
          return { saved, patient, vaultId: vaultAccessId(repo.context.vault) };
        });
        const reevaluated = yield* engine.evaluateProtocol({
          protocolId: candidate.saved.protocolId,
          patient: candidate.patient,
          proposalId: command.proposalId,
        });
        return yield* clinical.perform(actor, (repo) => {
          rejectBlocked(reevaluated);
          find(repo, id, command.proposalId);
          if (
            vaultAccessId(repo.context.vault) !== candidate.vaultId ||
            !isDeepStrictEqual(rxPatient(encounterChart(repo, id)), candidate.patient) ||
            !sameMedications(candidate.saved.medications, reevaluated.medications)
          )
            throw new AppError("O contexto da prescrição mudou. Gere uma nova proposta.", 409);
          const selection = command.selectedMedications;
          if (selection && (!selection.length || new Set(selection).size !== selection.length))
            throw new AppError("Selecione pelo menos um medicamento sem repetir itens.");
          const selected = selection
            ? selection.map((dcb) => {
                const item = reevaluated.medications.find((medication) => medication.dcb === dcb);
                if (!item)
                  throw new AppError("O medicamento selecionado não faz parte da proposta.");
                return item;
              })
            : reevaluated.medications;
          const quantities = command.quantities;
          if (!quantities || quantities.length !== selected.length)
            throw new AppError("Informe a quantidade de cada medicamento selecionado.");
          const medications = selected.map((item, index) => ({
            medicationName: item.dcb,
            dosage: `${item.dose.value} ${item.dose.unit}`,
            route: item.route,
            frequency: item.frequency,
            duration: item.duration,
            quantity: quantities[index],
            instructions: item.instructions ?? "",
          }));
          return repo.documentReviews.prepare(
            {
              target: { operation: "create" },
              editorScope: command.editorScope,
              mode: command.mode,
              ...(command.identityCheck && { identityCheck: command.identityCheck }),
              ...(command.letterheadId && {
                letterheadId: command.letterheadId,
                expectedLetterheadSourceHead: command.expectedLetterheadSourceHead,
              }),
              content: {
                kind: "prescription",
                purpose: { kind: "prescription" },
                medications,
                notes: "",
                outsideEncounterReason: null,
              },
            },
            {
              protocol: reevaluated,
              protocolContextRevision: repo.context.intent(candidate.patient),
              proposal: {
                id: command.proposalId,
                documentId: stableId("approved-rx", command.proposalId),
                verify: (context) => {
                  const currentRepo = new NativeClinicalRepository(context);
                  if (
                    lookup(currentRepo, id, command.proposalId).sessionId !== session ||
                    find(currentRepo, id, command.proposalId) !== candidate.saved ||
                    !isDeepStrictEqual(
                      rxPatient(encounterChart(currentRepo, id)),
                      candidate.patient,
                    )
                  )
                    throw new AppError("A proposta mudou. Gere nova revisão.", 409);
                },
              },
            },
          );
        });
      }),
    clear: Effect.sync(() => {
      proposals.clear();
      scribeDecisions.clear();
    }),
  };
});

export class EncounterAiService extends Context.Service<
  EncounterAiService,
  Effect.Success<typeof makeEncounterAi>
>()("@pluma/EncounterAiService") {}
export const EncounterAiLive = Layer.effect(EncounterAiService, makeEncounterAi);
