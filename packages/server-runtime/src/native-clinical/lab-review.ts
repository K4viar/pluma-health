import { requireEncounterAi } from "./encounters";
import { validateLabMeasurement } from "@pluma/clinical-domain/lab-measurement";
import { extractReportLabs, refineLabLabels } from "@pluma/ai-pipeline";
import { labReviewNeedsPartialAcknowledgement } from "@pluma/contracts/ai/ocr";
import { labValueKind } from "@pluma/contracts/clinical/lab-measurement";
import type {
  ApproveLabExtractionInput,
  LabExtractionProposal,
  OcrExtractionResult,
  OcrUploadInput,
} from "@pluma/contracts/ai/ocr";
import { Effect } from "effect";
import { vaultAccessId } from "../services/encounter-identity";
import { aiSettings, AiSettingsService } from "../services/ai-settings";
import { patientPii } from "../services/patient-pii";
import { readVaultSession } from "../auth/local-auth";
import { parseClinicalEntity, readClinicalRecordPayload } from "@pluma/clinical-facts/record";
import { versionedLabResult } from "@pluma/projections/longitudinal";
import { AppError } from "@pluma/shared/errors";
import { newId } from "@pluma/shared/ids";
import type { Vault } from "@pluma/vault-store";
import type { NativeClinicalRepository } from "../services/native-clinical";
import type { ClinicalContext } from "./context";

type Pending = Omit<typeof LabExtractionProposal.Type, "report"> & {
  readonly sessionId: string;
  readonly expiresAt: number;
  readonly original: typeof OcrUploadInput.Type;
};
const pendingByVault = new WeakMap<Vault, Map<string, Pending>>();
const missingProposal = () => new AppError("Revisão indisponível. Importe o laudo novamente.", 404);

function pendingReviews(vault: Vault) {
  const entries = pendingByVault.get(vault) ?? new Map<string, Pending>();
  if (!pendingByVault.has(vault)) pendingByVault.set(vault, entries);
  for (const [id, review] of entries) {
    if (review.expiresAt <= Date.now()) entries.delete(id);
  }
  return entries;
}

function activeSession(context: ClinicalContext, headers: Headers) {
  context.writePermission("labResult");
  const active = readVaultSession(context.vault, headers);
  if (active?.user.id !== context.actor.id) throw new AppError("Autenticação necessária.", 401);
  return active;
}

function chartRevision(
  context: ClinicalContext,
  patientId: string,
  consultationId: string | null,
  expectedChoiceAt?: string | null,
) {
  context.link(patientId, consultationId);
  const patient = context.patient(patientId);
  const visits = context.listIncludingDeleted("consultation", patientId);
  const labs = context.listIncludingDeleted("labResult", patientId);
  if (
    context.vault.readStreamConflict(patientId) ||
    [...visits, ...labs].some((record) => context.vault.readStreamConflict(record.streamId))
  )
    throw new AppError("Resolva o conflito no prontuário antes de revisar o laudo.", 409);
  const active = visits.filter((r) => !r.deleted && r.entity.status === "in_progress");
  if (
    consultationId
      ? active.length !== 1 || active[0]?.entityId !== consultationId
      : active.length > 0
  )
    throw new AppError("O atendimento ativo mudou. Reabra o laudo no contexto correto.", 409);
  if (active[0]) requireEncounterAi(active[0].entity, expectedChoiceAt);
  return context.intent({
    vaultId: context.vault.vaultId,
    patient: patient.revision.head,
    consultationId,
    visits: visits.map((r) => r.revision.head).toSorted(),
    labs: labs.map((r) => r.revision.head).toSorted(),
  });
}

export function labReviewScope(
  context: ClinicalContext,
  headers: Headers,
  patientId: string,
  consultationId: string | null,
  expectedChoiceAt?: string | null,
) {
  const session = activeSession(context, headers);
  return {
    sessionId: session.sessionId,
    expiresAt: Math.min(session.expiresAt, Date.now() + 15 * 60_000),
    revision: chartRevision(context, patientId, consultationId, expectedChoiceAt),
  };
}

export function labRefinement(
  repo: NativeClinicalRepository,
  patientId: string,
  report: typeof OcrExtractionResult.Type,
  consultationId: string | null,
  before: ReturnType<typeof labReviewScope>,
) {
  const config = aiSettings(repo.context);
  const pii = patientPii(repo, repo.context.patient(patientId));
  return Effect.flatMap(AiSettingsService, (settings) =>
    settings.withSettings(config, refineLabLabels(report, pii), undefined, {
      actor: repo.context.actor,
      vaultId: vaultAccessId(repo.context.vault),
      sessionId: before.sessionId,
      scribeText: "local-or-pseudonymized",
      verify: (current) =>
        current.context.expected(
          chartRevision(current.context, patientId, consultationId),
          before.revision,
        ),
    }),
  );
}

export function proposeLabs(
  context: ClinicalContext,
  headers: Headers,
  patientId: string,
  consultationId: string | null,
  report: typeof OcrExtractionResult.Type,
  before: ReturnType<typeof labReviewScope>,
  original: typeof OcrUploadInput.Type,
  aliases?: Parameters<typeof extractReportLabs>[2],
  recognition?: "device",
): typeof LabExtractionProposal.Type {
  const current = labReviewScope(context, headers, patientId, consultationId);
  context.expected(current.sessionId, before.sessionId);
  context.expected(current.revision, before.revision);
  const proposalId = newId();
  const { rows: candidates, reviewSummary } = extractReportLabs(report, proposalId, aliases);
  const rows = candidates.map((row) => Object.assign(row, { id: newId() }));
  const pending = {
    ...current,
    original: { mediaType: original.mediaType, contentBase64: original.contentBase64 },
    ...(recognition && { recognition }),
    approvalRequired: true as const,
    patientId,
    consultationId,
    proposalId,
    reviewSummary,
    rows,
  };
  if (rows.length) {
    const entries = pendingReviews(context.vault);
    const sessionCount = [...entries.values()].filter(
      (entry) => entry.sessionId === current.sessionId,
    ).length;
    const retainedSize = (entry: Pending) =>
      entry.original.contentBase64.length +
      Buffer.byteLength(JSON.stringify([entry.rows, entry.reviewSummary]));
    const retainedBytes = [...entries.values()].reduce(
      (sum, entry) => sum + retainedSize(entry),
      retainedSize(pending),
    );
    if (entries.size >= 32 || sessionCount >= 4 || retainedBytes > 64 * 1024 * 1024)
      throw new AppError(
        "Há revisões de laudo pendentes. Cancele uma revisão antes de importar.",
        429,
      );
    entries.set(proposalId, pending);
    const memory = new WeakRef(entries);
    const timer = setTimeout(
      () => memory.deref()?.delete(proposalId),
      current.expiresAt - Date.now(),
    );
    timer.unref();
  }
  return {
    patientId,
    consultationId,
    proposalId,
    reviewSummary,
    rows,
    revision: current.revision,
    approvalRequired: true,
    ...(recognition && { recognition }),
    report,
  };
}

export function approveLabs(
  repo: NativeClinicalRepository,
  headers: Headers,
  patientId: string,
  proposalId: string,
  input: typeof ApproveLabExtractionInput.Type,
) {
  const { context } = repo;
  const { sessionId } = activeSession(context, headers);
  const intent = { operation: "ocr_lab_approval", patientId, proposalId, sessionId, input };
  const entries = pendingReviews(context.vault);
  const release = () => entries.delete(proposalId);
  const replay = context.replayLab(proposalId, intent);
  if (replay) {
    return {
      labs: input.rows.map(({ id }) => {
        if (id === replay.id) return replay;
        const issued = context.replayLab(id, intent);
        if (issued) return issued;
        // Older batches indexed just their first row. Read the original
        // version, never the later corrected projection, for an exact retry.
        const current = context.require("labResult", id);
        const first = context.vault
          .readStream(current.streamId)
          .find((fact) => fact.header.streamSeq === 1);
        if (!first) throw missingProposal();
        const payload = readClinicalRecordPayload(first.content.payload);
        if (
          payload.kind !== "labResult" ||
          payload.entityId !== id ||
          payload.intent !== context.intent(intent) ||
          payload.actor.id !== context.actor.id
        )
          throw missingProposal();
        const entity = parseClinicalEntity("labResult", payload.entity);
        if (entity.ocrSource?.proposalId !== proposalId || entity.patientId !== patientId)
          throw missingProposal();
        return { ...entity, revision: first.header.streamSeq, sourceHead: first.contentHash };
      }),
      release,
    };
  }
  const pending = entries.get(proposalId);
  if (pending?.sessionId !== sessionId || pending.patientId !== patientId) throw missingProposal();
  context.expected(pending.revision, input.expectedRevision);
  context.expected(chartRevision(context, patientId, pending.consultationId), pending.revision);

  if (
    labReviewNeedsPartialAcknowledgement(pending.reviewSummary) &&
    !input.partialReviewAcknowledged
  )
    throw new AppError("Confira as omissões da leitura parcial antes de aprovar.");
  const reviewedAt = context.now();
  const dateOfBirth = context.patient(patientId).dateOfBirth;
  const ids = new Set<string>();
  const entriesToSave = input.rows.map(({ id, value, unit, collectionDate }) => {
    const source = pending.rows.find((row) => row.id === id);
    if (!source || ids.has(id))
      throw new AppError("Os exames não correspondem à revisão do laudo.");
    ids.add(id);
    if (labValueKind(value) !== labValueKind(source.value))
      throw new AppError("O tipo de resultado mudou; registre a correção manualmente.");
    const measurement = validateLabMeasurement(
      { analyte: source.analyte, value, unit, measuredAt: collectionDate },
      { now: new Date(reviewedAt), dateOfBirth },
    );
    return {
      id,
      patientId,
      consultationId: pending.consultationId,
      ...measurement,
      ocrSource: {
        ...(pending.recognition && { recognition: pending.recognition }),
        proposalId,
        rawLabel: source.rawLabel,
        line: source.line,
        reviewCoverage: {
          currentCandidates: pending.rows.length,
          counts: pending.reviewSummary.counts,
          partialReviewAcknowledged: input.partialReviewAcknowledged === true,
        },
        evidence: source.evidence,
        collectionEvidence: source.collectionEvidence,
        referenceRange: source.referenceRange,
        reviewedRevision: pending.revision,
        reviewedAt,
        extracted: {
          value: source.value,
          unit: source.unit,
          collectionDate: source.collectionDate,
        },
      },
    };
  });
  const { contentBase64, mediaType } = pending.original;
  const document = repo.documents.createArchiveReceipt({
    patientId,
    consultationId: pending.consultationId,
    documentType: "exam_result",
    title: "Laudo laboratorial revisado",
    fileName: "laudo." + mediaType.split("/")[1],
    mimeType: mediaType,
    sizeBytes: Buffer.byteLength(contentBase64, "base64"),
    contentBase64,
  });
  const labs = entriesToSave.map((record, index) => {
    record.ocrSource.evidence = { ...record.ocrSource.evidence, sourceId: document.id };
    if (record.ocrSource.collectionEvidence)
      record.ocrSource.collectionEvidence = {
        ...record.ocrSource.collectionEvidence,
        sourceId: document.id,
      };
    context.save("labResult", record.id, record, intent, {
      reason: "Resultados de laudo conferidos e aprovados pelo profissional",
      requestId: index === 0 ? proposalId : record.id,
    });
    return versionedLabResult(context.require("labResult", record.id));
  });
  return { labs, release };
}

export function discardLabReview(
  context: ClinicalContext,
  headers: Headers,
  patientId: string,
  proposalId: string,
) {
  const { sessionId } = activeSession(context, headers);
  const entries = pendingReviews(context.vault);
  const pending = entries.get(proposalId);
  if (pending?.sessionId === sessionId && pending.patientId === patientId)
    entries.delete(proposalId);
}

export function clearLabReviews(vault: Vault) {
  pendingByVault.get(vault)?.clear();
  pendingByVault.delete(vault);
}
