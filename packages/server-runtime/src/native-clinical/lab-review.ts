import { requireEncounterAi } from "./encounters";
import { clinicDayBoundary } from "@pluma/clinical-domain/clinic-calendar";
import { extractReportLabs, refineLabLabels } from "@pluma/ai-pipeline";
import type {
  ApproveLabExtractionInput,
  LabExtractionProposal,
  OcrExtractionResult,
  OcrUploadInput,
} from "@pluma/contracts/ai/ocr";
import { Effect } from "effect";
import { aiSettings, AiSettingsService } from "../services/ai-settings";
import { patientPii } from "../services/patient-pii";
import { readVaultSession } from "../auth/local-auth";
import { parseClinicalEntity, readClinicalRecordPayload } from "@pluma/clinical-facts/record";
import { listPatientLabs, versionedLabResult } from "@pluma/projections/longitudinal";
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
  const encounter = consultationId ? context.require("consultation", consultationId) : null;
  if (encounter && encounter.entity.status !== "in_progress")
    throw new AppError("O atendimento já foi concluído.", 409);
  if (encounter) requireEncounterAi(encounter.entity, expectedChoiceAt);
  return context.intent({
    vaultId: context.vault.vaultId,
    patient: patient.updatedAt,
    encounter: encounter?.revision.version ?? null,
    labs: listPatientLabs(context.vault, patientId).map(({ id, revision }) => [id, revision]),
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
) {
  const config = aiSettings(repo.context);
  if (
    config.scribe?.kind !== "cloud_zdr" ||
    !config.scribe.requireDeidentification ||
    !config.deidentifier ||
    config.deidentifier.kind === "cloud_zdr"
  )
    throw new AppError(
      "Configure o Scribe em uma rota ZDR autorizada e um desidentificador local para revisar os rótulos.",
    );
  const pii = patientPii(repo, repo.context.patient(patientId));
  return Effect.flatMap(AiSettingsService, (settings) =>
    settings.withSettings(config, refineLabLabels(report, pii)),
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
  const rows = extractReportLabs(report, proposalId, aliases).map((row) =>
    Object.assign(row, { id: newId() }),
  );
  const pending = {
    ...current,
    original: { mediaType: original.mediaType, contentBase64: original.contentBase64 },
    ...(recognition && { recognition }),
    approvalRequired: true as const,
    patientId,
    consultationId,
    proposalId,
    rows,
  };
  if (rows.length) {
    const entries = pendingReviews(context.vault);
    const sessionCount = [...entries.values()].filter(
      (entry) => entry.sessionId === current.sessionId,
    ).length;
    const retainedBytes = [...entries.values()].reduce(
      (sum, entry) => sum + entry.original.contentBase64.length,
      original.contentBase64.length,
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
  const replay = context.replay("labResult", proposalId, intent);
  if (replay) {
    return {
      labs: input.rows.map(({ id }) => {
        if (id === replay.entity.id) return { ...replay.entity, revision: replay.version };
        const current = context.require("labResult", id);
        if (current.revision.version === 1) return versionedLabResult(current);
        const first = context.vault
          .readStream(current.streamId)
          .find((fact) => fact.header.streamSeq === 1);
        if (!first) throw missingProposal();
        const payload = readClinicalRecordPayload(first.content.payload);
        if (payload.kind !== "labResult" || payload.entityId !== id) throw missingProposal();
        const entity = parseClinicalEntity("labResult", payload.entity);
        if (entity.ocrSource?.proposalId !== proposalId || entity.patientId !== patientId)
          throw missingProposal();
        return { ...entity, revision: first.header.streamSeq };
      }),
      release,
    };
  }
  const pending = entries.get(proposalId);
  if (pending?.sessionId !== sessionId || pending.patientId !== patientId) throw missingProposal();
  context.expected(pending.revision, input.expectedRevision);
  context.expected(chartRevision(context, patientId, pending.consultationId), pending.revision);

  const reviewedAt = context.now();
  const ids = new Set<string>();
  const entriesToSave = input.rows.map(({ id, value, unit, collectionDate }) => {
    const source = pending.rows.find((row) => row.id === id);
    if (!source || ids.has(id))
      throw new AppError("Os exames não correspondem à revisão do laudo.");
    ids.add(id);
    if (typeof value === "number" && !unit)
      throw new AppError("Informe a unidade do resultado numérico.");
    if (clinicDayBoundary(collectionDate, "start") > Date.parse(reviewedAt))
      throw new AppError("A data da coleta não pode estar no futuro.");
    return {
      id,
      patientId,
      consultationId: pending.consultationId,
      analyte: source.analyte,
      value,
      unit,
      measuredAt: collectionDate,
      ocrSource: {
        ...(pending.recognition && { recognition: pending.recognition }),
        proposalId,
        rawLabel: source.rawLabel,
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
      ...(index === 0 && { requestId: proposalId }),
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
