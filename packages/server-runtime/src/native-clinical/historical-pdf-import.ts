import { createHash } from "node:crypto";
import { Schema } from "effect";
import { maskCpf } from "@pluma/clinical-domain/patient-import";
import { validateDocumentPayload } from "@pluma/clinical-domain/payload";
import type { PatientDocument } from "@pluma/contracts/patient-document";
import {
  historicalPdfImportCommitInputSchema,
  historicalPdfImportCommitOutputSchema,
  historicalPdfImportPreviewInputSchema,
  historicalPdfImportPreviewOutputSchema,
  historicalPdfReassociateCommitInputSchema,
  historicalPdfReassociateCommitOutputSchema,
  historicalPdfReassociatePreviewInputSchema,
  historicalPdfReassociatePreviewOutputSchema,
  type HistoricalPdfIdentitySummary,
  type HistoricalPdfImportCommitOutput,
  type HistoricalPdfImportPreviewOutput,
  type HistoricalPdfReassociateCommitOutput,
  type HistoricalPdfReassociatePreviewOutput,
} from "@pluma/contracts/patient-import";
import { AppError } from "@pluma/shared/errors";
import { newId } from "@pluma/shared/ids";
import type { ClinicalContext } from "./context";

const HISTORICAL_VERIFICATION_NOTICE =
  "Original externo preservado byte a byte. Autenticidade e eventuais assinaturas visuais não foram verificadas e não constituem ato clínico validado.";

function sha256Hex(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function decodePdfBytes(contentBase64: string, sizeBytes: number): Buffer {
  validateDocumentPayload({
    mimeType: "application/pdf",
    sizeBytes,
    contentBase64,
  });
  const bytes = Buffer.from(contentBase64, "base64");
  if (bytes.byteLength !== sizeBytes || !bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
    bytes.fill(0);
    throw new AppError("O arquivo enviado não possui cabeçalho PDF válido (%PDF-).", 400);
  }
  return bytes;
}

function patientIdentityBinding(context: ClinicalContext, patientId: string) {
  const patient = context.patient(patientId);
  const summary: HistoricalPdfIdentitySummary = {
    patientId: patient.id,
    fullName: patient.fullName,
    dateOfBirth: patient.dateOfBirth,
    cpfMasked: maskCpf(patient.documentId),
    patientHead: patient.revision.head,
  };
  const confirmedIdentityDigest = sha256Hex(
    JSON.stringify({
      id: patient.id,
      documentId: patient.documentId,
      dateOfBirth: patient.dateOfBirth,
      fullName: patient.fullName,
    }),
  );
  return { patient, summary, confirmedIdentityDigest };
}

function findActiveHistoricalDuplicate(
  context: ClinicalContext,
  patientId: string,
  sha256: string,
): PatientDocument | null {
  for (const record of context.list("patientDocument", patientId)) {
    const meta = record.entity.historicalExternalPdf;
    if (meta && !meta.supersededBy && meta.sha256 === sha256) {
      return record.entity;
    }
  }
  return null;
}

function computeHistoricalImportPreview(
  context: ClinicalContext,
  input: {
    readonly patientId: string;
    readonly consultationId?: string | null | undefined;
    readonly title: string;
    readonly fileName: string;
    readonly originLabel: string;
    readonly externalReference?: string | undefined;
    readonly originalDocumentDate?: string | undefined;
    readonly notes?: string | undefined;
    readonly sizeBytes: number;
    readonly contentBase64: string;
  },
  retainBytes: boolean,
) {
  context.link(input.patientId, input.consultationId ?? null);
  const { summary, confirmedIdentityDigest } = patientIdentityBinding(context, input.patientId);
  const bytes = decodePdfBytes(input.contentBase64, input.sizeBytes);
  let keepBytes = false;
  try {
    const sha256 = sha256Hex(bytes);
    const duplicate = findActiveHistoricalDuplicate(context, input.patientId, sha256);
    const previewDigest = sha256Hex(
      JSON.stringify({
        kind: "historical_pdf_import_v1",
        patientId: input.patientId,
        patientHead: summary.patientHead,
        confirmedIdentityDigest,
        consultationId: input.consultationId ?? null,
        title: input.title,
        fileName: input.fileName,
        originLabel: input.originLabel,
        externalReference: input.externalReference ?? "",
        originalDocumentDate: input.originalDocumentDate ?? "",
        notes: input.notes ?? "",
        sha256,
        sizeBytes: input.sizeBytes,
      }),
    );
    const preview = Schema.decodeUnknownSync(historicalPdfImportPreviewOutputSchema)({
      previewDigest,
      sha256,
      sizeBytes: input.sizeBytes,
      fileName: input.fileName,
      title: input.title,
      originLabel: input.originLabel,
      ...(input.externalReference ? { externalReference: input.externalReference } : {}),
      ...(input.originalDocumentDate ? { originalDocumentDate: input.originalDocumentDate } : {}),
      patient: summary,
      verificationStatus: "pending_external_verification",
      verificationNotice: HISTORICAL_VERIFICATION_NOTICE,
      duplicateDocumentId: duplicate?.id ?? null,
    });
    if (retainBytes) keepBytes = true;
    return {
      bytes: retainBytes ? bytes : null,
      sha256,
      confirmedIdentityDigest,
      preview,
    };
  } finally {
    if (!keepBytes) bytes.fill(0);
  }
}

export function previewHistoricalPdfImport(
  context: ClinicalContext,
  rawInput: unknown,
): HistoricalPdfImportPreviewOutput {
  context.writePermission("patientDocument");
  const input = Schema.decodeUnknownSync(historicalPdfImportPreviewInputSchema, {
    onExcessProperty: "error",
  })(rawInput);
  return context.vault.readConsistently(
    () => computeHistoricalImportPreview(context, input, false).preview,
  );
}

export function commitHistoricalPdfImport(
  context: ClinicalContext,
  rawInput: unknown,
): HistoricalPdfImportCommitOutput {
  context.writePermission("patientDocument");
  const input = Schema.decodeUnknownSync(historicalPdfImportCommitInputSchema, {
    onExcessProperty: "error",
  })(rawInput);

  return context.vault.transaction(() => {
    const rawBytes = decodePdfBytes(input.contentBase64, input.sizeBytes);
    let sha256: string;
    try {
      sha256 = sha256Hex(rawBytes);
    } finally {
      rawBytes.fill(0);
    }
    const intent = {
      kind: "historical_pdf_import_v1",
      patientId: input.patientId,
      consultationId: input.consultationId ?? null,
      title: input.title,
      fileName: input.fileName,
      originLabel: input.originLabel,
      externalReference: input.externalReference ?? "",
      originalDocumentDate: input.originalDocumentDate ?? "",
      notes: input.notes ?? "",
      sha256,
      sizeBytes: input.sizeBytes,
      expectedPatientHead: input.expectedPatientHead,
      expectedPreviewDigest: input.expectedPreviewDigest,
    };
    const replay = context.replay("patientDocument", input.requestId, intent);
    if (replay) {
      return Schema.decodeUnknownSync(historicalPdfImportCommitOutputSchema)({
        replayed: true,
        patientDocument: replay.entity,
      });
    }

    const computed = computeHistoricalImportPreview(context, input, true);
    try {
      if (
        computed.preview.patient.patientHead !== input.expectedPatientHead ||
        computed.preview.previewDigest !== input.expectedPreviewDigest
      ) {
        throw new AppError(
          "A identidade do paciente ou o conteúdo/origem do PDF mudou desde a pré-visualização. Gere nova pré-visualização antes de confirmar.",
          409,
        );
      }

      if (computed.preview.duplicateDocumentId) {
        throw new AppError(
          "Este PDF histórico (mesmo SHA-256) já está preservado neste prontuário.",
          409,
        );
      }

      const id = newId();
      const now = context.now();
      context.vault.writeBlob(input.patientId, id, [computed.bytes!]);
      const saved = context.save(
        "patientDocument",
        id,
        {
          id,
          patientId: input.patientId,
          consultationId: input.consultationId ?? null,
          documentType: "pdf",
          historicalExternalPdf: {
            kind: "external_historical_pdf",
            sha256: computed.sha256,
            verificationStatus: "pending_external_verification",
            verificationNote: HISTORICAL_VERIFICATION_NOTICE,
            originLabel: input.originLabel,
            ...(input.externalReference ? { externalReference: input.externalReference } : {}),
            ...(input.originalDocumentDate
              ? { originalDocumentDate: input.originalDocumentDate }
              : {}),
            confirmedPatientHead: computed.preview.patient.patientHead,
            confirmedIdentityDigest: computed.confirmedIdentityDigest,
            previewDigest: computed.preview.previewDigest,
            importedByUserId: context.actor.id,
            importedAt: now,
          },
          title: input.title,
          fileName: input.fileName,
          mimeType: "application/pdf",
          sizeBytes: input.sizeBytes,
          contentBase64: "",
          resultText: "",
          notes: input.notes ?? "",
          createdByUserId: context.actor.id,
          createdAt: now,
          updatedAt: now,
        },
        intent,
        {
          reason: `Importação de PDF histórico externo (${input.originLabel})`,
          requestId: input.requestId,
          type: "PatientDocumentHistoricalImported.v1",
        },
      );

      return Schema.decodeUnknownSync(historicalPdfImportCommitOutputSchema)({
        replayed: false,
        patientDocument: saved,
      });
    } finally {
      computed.bytes?.fill(0);
    }
  });
}

function computeHistoricalReassociatePreview(
  context: ClinicalContext,
  documentId: string,
  targetPatientId: string,
  reason: string,
  retainBytes: boolean,
) {
  const record = context.require("patientDocument", documentId);
  const meta = record.entity.historicalExternalPdf;
  if (!meta) {
    throw new AppError(
      "Somente PDFs históricos externos importados podem ser reassociados por este fluxo.",
      400,
    );
  }
  if (meta.supersededBy) {
    throw new AppError("Este PDF histórico já foi reassociado para outro prontuário.", 409);
  }
  if (record.entity.patientId === targetPatientId) {
    throw new AppError("Escolha um paciente de destino diferente do prontuário atual.", 400);
  }

  const sourceBinding = patientIdentityBinding(context, record.entity.patientId);
  const targetBinding = patientIdentityBinding(context, targetPatientId);
  const blobBytes = context.vault.readBlob(record.entity.id);
  let keepBytes = false;
  try {
    const actualSha256 = sha256Hex(blobBytes);
    if (actualSha256 !== meta.sha256) {
      throw new AppError("Integridade do PDF histórico original inválida.", 500);
    }
    const duplicate = findActiveHistoricalDuplicate(context, targetPatientId, meta.sha256);
    const previewDigest = sha256Hex(
      JSON.stringify({
        kind: "historical_pdf_reassociate_v1",
        documentId: record.entity.id,
        documentHead: record.revision.head,
        sha256: meta.sha256,
        sourcePatientId: sourceBinding.summary.patientId,
        sourcePatientHead: sourceBinding.summary.patientHead,
        sourceIdentityDigest: sourceBinding.confirmedIdentityDigest,
        targetPatientId: targetBinding.summary.patientId,
        targetPatientHead: targetBinding.summary.patientHead,
        targetIdentityDigest: targetBinding.confirmedIdentityDigest,
        reason,
      }),
    );
    const preview = Schema.decodeUnknownSync(historicalPdfReassociatePreviewOutputSchema)({
      previewDigest,
      documentId: record.entity.id,
      documentHead: record.revision.head,
      sha256: meta.sha256,
      title: record.entity.title,
      fileName: record.entity.fileName,
      sourcePatient: sourceBinding.summary,
      targetPatient: targetBinding.summary,
      duplicateInTargetDocumentId: duplicate?.id ?? null,
      verificationStatus: "pending_external_verification",
      reason,
    });
    if (retainBytes) keepBytes = true;
    return {
      record,
      meta,
      sourceBinding,
      targetBinding,
      bytes: retainBytes ? blobBytes : null,
      preview,
    };
  } finally {
    if (!keepBytes) blobBytes.fill(0);
  }
}

export function previewHistoricalPdfReassociation(
  context: ClinicalContext,
  documentId: string,
  rawInput: unknown,
): HistoricalPdfReassociatePreviewOutput {
  context.writePermission("patientDocument");
  const input = Schema.decodeUnknownSync(historicalPdfReassociatePreviewInputSchema, {
    onExcessProperty: "error",
  })(rawInput);
  return context.vault.readConsistently(
    () =>
      computeHistoricalReassociatePreview(
        context,
        documentId,
        input.targetPatientId,
        input.reason,
        false,
      ).preview,
  );
}

export function commitHistoricalPdfReassociation(
  context: ClinicalContext,
  documentId: string,
  rawInput: unknown,
): HistoricalPdfReassociateCommitOutput {
  context.writePermission("patientDocument");
  const input = Schema.decodeUnknownSync(historicalPdfReassociateCommitInputSchema, {
    onExcessProperty: "error",
  })(rawInput);

  return context.vault.transaction(() => {
    const intent = {
      kind: "historical_pdf_reassociate_v1",
      documentId,
      targetPatientId: input.targetPatientId,
      expectedDocumentHead: input.expectedDocumentHead,
      expectedSourcePatientHead: input.expectedSourcePatientHead,
      expectedTargetPatientHead: input.expectedTargetPatientHead,
      expectedPreviewDigest: input.expectedPreviewDigest,
      reason: input.reason,
    };
    const replay = context.replay("patientDocument", input.requestId, intent);
    if (replay) {
      const superseded = context.require("patientDocument", documentId).entity;
      return Schema.decodeUnknownSync(historicalPdfReassociateCommitOutputSchema)({
        replayed: true,
        supersededDocumentId: superseded.id,
        patientDocument: replay.entity,
        reassociatedAt:
          replay.entity.historicalExternalPdf?.reassociatedFrom?.reassociatedAt ??
          replay.entity.updatedAt,
      });
    }

    const computed = computeHistoricalReassociatePreview(
      context,
      documentId,
      input.targetPatientId,
      input.reason,
      true,
    );
    try {
      if (
        computed.preview.documentHead !== input.expectedDocumentHead ||
        computed.preview.sourcePatient.patientHead !== input.expectedSourcePatientHead ||
        computed.preview.targetPatient.patientHead !== input.expectedTargetPatientHead ||
        computed.preview.previewDigest !== input.expectedPreviewDigest
      ) {
        throw new AppError(
          "Os dados de identidade (CPF/cadastro) ou o documento mudaram desde a pré-visualização. Gere nova pré-visualização antes de reassociar.",
          409,
        );
      }

      if (computed.preview.duplicateInTargetDocumentId) {
        throw new AppError(
          "O paciente de destino já possui este mesmo PDF histórico (mesmo SHA-256).",
          409,
        );
      }

      const newDocId = newId();
      const now = context.now(computed.record.entity.updatedAt);

      context.vault.writeBlob(input.targetPatientId, newDocId, [computed.bytes!]);
      const createdTarget = context.save(
        "patientDocument",
        newDocId,
        {
          ...computed.record.entity,
          id: newDocId,
          patientId: input.targetPatientId,
          consultationId: null,
          historicalExternalPdf: {
            kind: "external_historical_pdf",
            sha256: computed.meta.sha256,
            verificationStatus: "pending_external_verification",
            verificationNote: computed.meta.verificationNote,
            originLabel: computed.meta.originLabel,
            ...(computed.meta.externalReference
              ? { externalReference: computed.meta.externalReference }
              : {}),
            ...(computed.meta.originalDocumentDate
              ? { originalDocumentDate: computed.meta.originalDocumentDate }
              : {}),
            confirmedPatientHead: computed.targetBinding.summary.patientHead,
            confirmedIdentityDigest: computed.targetBinding.confirmedIdentityDigest,
            previewDigest: computed.preview.previewDigest,
            importedByUserId: context.actor.id,
            importedAt: now,
            reassociatedFrom: {
              documentId: computed.record.entity.id,
              fromPatientId: computed.record.entity.patientId,
              fromPatientHead: computed.sourceBinding.summary.patientHead,
              reassociatedByUserId: context.actor.id,
              reassociatedAt: now,
              reason: input.reason,
            },
          },
          createdByUserId: context.actor.id,
          createdAt: now,
          updatedAt: now,
        },
        intent,
        {
          reason: `Reassociação de PDF histórico externo: ${input.reason}`,
          requestId: input.requestId,
          type: "PatientDocumentHistoricalImported.v1",
        },
      );

      context.save(
        "patientDocument",
        computed.record.entity.id,
        {
          ...computed.record.entity,
          historicalExternalPdf: {
            ...computed.meta,
            supersededBy: {
              documentId: newDocId,
              toPatientId: input.targetPatientId,
              toPatientHead: computed.targetBinding.summary.patientHead,
              reassociatedByUserId: context.actor.id,
              reassociatedAt: now,
              reason: input.reason,
            },
          },
          updatedAt: now,
        },
        { ...intent, supersededBy: newDocId },
        {
          reason: `PDF histórico reassociado para outro paciente: ${input.reason}`,
          type: "PatientDocumentHistoricalReassociated.v1",
        },
      );

      return Schema.decodeUnknownSync(historicalPdfReassociateCommitOutputSchema)({
        replayed: false,
        supersededDocumentId: computed.record.entity.id,
        patientDocument: createdTarget,
        reassociatedAt: now,
      });
    } finally {
      computed.bytes?.fill(0);
    }
  });
}
