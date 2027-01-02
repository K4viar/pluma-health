import { createHash } from "node:crypto";
import type { ClinicalRecord } from "@pluma/clinical-facts/record";
import { documentView } from "./document-review";
import {
  approvedModel,
  assertPatientRecord,
  assertUnconflictedStream,
  loadReviewedRecord,
} from "./document-output";
import { requirePrescriptionDelivery } from "../services/prescription-delivery";
import { requirePrescriptionClinicalOutput } from "../services/prescription-output-safety";
import { clinicDate, clinicDayBoundary } from "@pluma/clinical-domain/clinic-calendar";
import { Context, Effect, Schema } from "effect";
import { prescriptionPreviewInputSchema } from "@pluma/contracts/prescription";
import {
  AudioArchiveGovernanceInput,
  createPatientDocumentInputSchema,
} from "@pluma/contracts/patient-document";
import type { PatientDocument } from "@pluma/contracts/patient-document";
import type {
  ExternalPrescriptionProviderPort,
  PrescriptionProviderDraft,
} from "@pluma/contracts/rx/provider";
import { isDeepStrictEqual } from "node:util";
import type { PrescriptionProposal, SafetyAlert } from "@pluma/contracts/rx/proposal";
import type {
  Prescription,
  UpdatePrescriptionInput,
  PrescriptionMedication,
} from "@pluma/contracts/prescription";
import { newId } from "@pluma/shared/ids";
import { AppError } from "@pluma/shared/errors";
import { expectEncounterContext, validateDocumentPayload } from "@pluma/clinical-domain/payload";
import type { ClinicalContext } from "./context";
import type { NativeEncounters } from "./encounters";
import { listProtocols, pediatricCheck } from "@pluma/rx-protocols";
import { PediatricWeightInput } from "@pluma/contracts/rx/protocol";

import {
  documentDeliveryListQuerySchema,
  documentDeliveryViewSchema,
  recordDocumentDeliveryInputSchema,
  recordDocumentDeliveryOutputSchema,
  type DeliverableDocumentType,
  type DocumentDeliveryRecord,
  type DocumentDeliveryView,
  type RecordDocumentDeliveryOutput,
} from "@pluma/contracts/clinical/document-delivery";
import {
  requireUnconflictedClinicalStreams,
  resolvePrescriptionSafety,
  weightEvidence,
} from "./prescription-safety";

function deliveryKey(
  documentType: DeliverableDocumentType,
  documentId: string,
  sourceHead: string,
) {
  return `${documentType}:${documentId}:${sourceHead}`;
}

function isDeliverableIssuedRecord(
  record: ClinicalRecord<DeliverableDocumentType>,
  archivedPatients: ReadonlySet<string>,
  activeConsultationIds: ReadonlySet<string>,
): boolean {
  const { entity } = record;
  if (archivedPatients.has(entity.patientId)) return false;
  if ("certification" in entity) {
    if (!entity.certification || !activeConsultationIds.has(entity.consultationId)) return false;
  }
  const issue = entity.issue;
  return Boolean(
    issue &&
    issue.kind === record.kind &&
    issue.mode !== "clinical_record" &&
    issue.identity.kind === "complete",
  );
}

export function countUndeliveredDocuments(
  context: ClinicalContext,
  archivedPatients: ReadonlySet<string>,
  activeConsultationIds: ReadonlySet<string>,
): number {
  const confirmedKeys = new Set<string>();
  for (const record of context.list("documentDelivery")) {
    if (record.entity.status !== "confirmed") continue;
    if (context.vault.readStreamConflict(record.streamId)) continue;
    confirmedKeys.add(
      deliveryKey(record.entity.documentType, record.entity.documentId, record.entity.sourceHead),
    );
  }
  let count = 0;
  const kinds: readonly DeliverableDocumentType[] = [
    "prescription",
    "examRequest",
    "medicalCertificate",
    "encounterDocument",
  ];
  for (const kind of kinds) {
    for (const record of context.list(kind)) {
      if (!isDeliverableIssuedRecord(record, archivedPatients, activeConsultationIds)) {
        continue;
      }
      const sourceHead = context.clinicalSourceHead(record);
      if (!confirmedKeys.has(deliveryKey(kind, record.entity.id, sourceHead))) {
        count++;
      }
    }
  }
  return count;
}
export class NativeDocuments {
  constructor(
    private readonly context: ClinicalContext,
    private readonly encounters: NativeEncounters,
    private readonly prescriptionProvider: Context.Service.Shape<
      typeof ExternalPrescriptionProviderPort
    >,
  ) {}
  reviewedPrescription(prescription: PrescriptionProviderDraft["prescription"]) {
    if (
      this.prescriptionProvider.providerId !== "local-symbolic" ||
      this.prescriptionProvider.requiresCloudTransmission ||
      this.prescriptionProvider.supportsDigitalSignature
    )
      throw new AppError("Provedor de receita local indisponível.", 500);
    const { symbolicSignature } = Effect.runSync(
      this.prescriptionProvider.createDraft({
        prescription,
        issuer: this.context.actor,
      }),
    );
    if (!symbolicSignature) throw new AppError("Assinatura simbólica indisponível.", 500);
    return {
      ...prescription,
      signatureDigital: "Revisão clínica registrada; não é assinatura digital ICP-Brasil.",
    };
  }
  catalog() {
    return { protocols: listProtocols() };
  }
  pediatricCheck(input: unknown) {
    return pediatricCheck(input);
  }
  pediatricWeight(input: unknown) {
    const { patientId, consultationId } = Schema.decodeUnknownSync(PediatricWeightInput)(input);
    return this.context.vault.readConsistently(() => {
      this.context.link(patientId, consultationId);
      const encounter = consultationId ? this.encounters.get(consultationId) : null;
      const vitalRecords = this.context.listIncludingDeleted("vitalSigns", patientId);
      requireUnconflictedClinicalStreams(this.context, [
        patientId,
        ...vitalRecords.map(({ streamId }) => streamId),
      ]);
      const cutoff = Math.min(
        Date.now(),
        encounter ? clinicDayBoundary(encounter.consultationDate, "end") : Infinity,
      );
      const weight = weightEvidence(
        vitalRecords,
        cutoff,
        clinicDate(new Date(cutoff).toISOString()),
      );
      return {
        weightKg: weight.valueKg,
        measuredAt: weight.observation?.observedAt ?? null,
      };
    });
  }
  private alerts(
    patientId: string,
    medications: readonly PrescriptionMedication[],
    consultationId?: string | null,
    verifiedRenalEstimate = false,
  ) {
    return resolvePrescriptionSafety(
      this.context,
      patientId,
      medications,
      consultationId,
      verifiedRenalEstimate,
    ).alerts;
  }

  previewPrescription(input: unknown) {
    this.context.writePermission();
    const data = Schema.decodeUnknownSync(prescriptionPreviewInputSchema)(input);
    this.context.link(data.patientId, data.consultationId);
    expectEncounterContext(data.consultationId, data.outsideEncounterReason);
    const alerts = this.alerts(data.patientId, data.medications, data.consultationId);
    return {
      alerts,
      blocked: alerts.some(({ severity }) => severity === "blocking"),
      interactionWarnings: [
        ...new Set(
          alerts.filter(({ severity }) => severity === "warning").map(({ message }) => message),
        ),
      ],
    };
  }
  prescriptions(patientId: string) {
    return this.context
      .list("prescription", patientId)
      .map(documentView)
      .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  prescription(id: string) {
    return documentView(this.context.require("prescription", id));
  }
  createPrescription(
    _input: unknown,
    _protocol?: Pick<PrescriptionProposal, "protocolId" | "alerts">,
  ): Prescription {
    throw new AppError("Revise e confirme o documento antes de registrar.", 409);
  }
  amendmentReview(
    current: Prescription,
    data: UpdatePrescriptionInput,
    protocolAlerts: readonly SafetyAlert[],
  ) {
    const medications = data.medications ?? current.medications;
    const sameRegimen = isDeepStrictEqual(medications, current.medications);
    const alerts = [
      ...protocolAlerts,
      ...this.alerts(
        current.patientId,
        medications,
        current.consultationId,
        protocolAlerts.some(({ code }) => code === "renal_estimate"),
      ),
    ];
    const interactionWarnings = [
      ...new Set([
        ...alerts.filter(({ severity }) => severity === "warning").map(({ message }) => message),
        ...(sameRegimen && current.protocolId === undefined ? current.interactionWarnings : []),
      ]),
    ];
    const blocked = alerts.some(({ severity }) => severity === "blocking");
    const acknowledged =
      !blocked &&
      sameRegimen &&
      current.warningAcknowledgedAt &&
      isDeepStrictEqual(new Set(interactionWarnings), new Set(current.interactionWarnings));
    return {
      alerts,
      blocked,
      interactionWarnings,
      ...(acknowledged &&
        current.warningAcknowledgementReason && {
          priorAcknowledgementReason: current.warningAcknowledgementReason,
        }),
    };
  }
  exams(patientId: string) {
    return this.context
      .list("examRequest", patientId)
      .map(documentView)
      .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  exam(id: string) {
    return documentView(this.context.require("examRequest", id));
  }
  createExam(_input: unknown): import("@pluma/contracts/exam-request").ExamRequest {
    throw new AppError("Revise e confirme o documento antes de registrar.", 409);
  }
  updateExam(_id: string, _input: unknown): import("@pluma/contracts/exam-request").ExamRequest {
    throw new AppError("Revise e confirme o documento antes de registrar.", 409);
  }
  certificates(patientId: string) {
    return this.context
      .list("medicalCertificate", patientId)
      .map(documentView)
      .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  certificate(id: string) {
    return documentView(this.context.require("medicalCertificate", id));
  }
  private deliveryView(
    entity: DocumentDeliveryRecord,
    targetCache?: Map<string, ClinicalRecord<DeliverableDocumentType> | null>,
  ): DocumentDeliveryView {
    const cacheKey = `${entity.documentType}:${entity.documentId}`;
    let target = targetCache?.get(cacheKey);
    if (target === undefined) {
      target = this.context.find(entity.documentType, entity.documentId);
      targetCache?.set(cacheKey, target);
    }
    const currentRevision = Boolean(
      target &&
      !target.deleted &&
      target.entity.patientId === entity.patientId &&
      this.context.clinicalSourceHead(target) === entity.sourceHead,
    );
    return Schema.decodeUnknownSync(documentDeliveryViewSchema)({
      ...entity,
      currentRevision,
    });
  }
  listDeliveries(rawQuery: unknown): DocumentDeliveryView[] {
    const query = Schema.decodeUnknownSync(documentDeliveryListQuerySchema)(rawQuery);
    this.context.patient(query.patientId);
    const targetCache = new Map<string, ClinicalRecord<DeliverableDocumentType> | null>();
    return this.context
      .list("documentDelivery", query.patientId)
      .map(({ entity }) => entity)
      .filter(
        (entity) =>
          (!query.documentType || entity.documentType === query.documentType) &&
          (!query.documentId || entity.documentId === query.documentId),
      )
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id))
      .map((entity) => this.deliveryView(entity, targetCache));
  }
  recordDelivery(input: unknown): RecordDocumentDeliveryOutput {
    const data = Schema.decodeUnknownSync(recordDocumentDeliveryInputSchema, {
      onExcessProperty: "error",
    })(input);
    this.context.writePermission("documentDelivery");
    this.context.writePermission(data.documentType);

    const replay = this.context.replay("documentDelivery", data.requestId, data);
    if (replay) {
      return Schema.decodeUnknownSync(recordDocumentDeliveryOutputSchema)({
        delivery: this.deliveryView(replay.entity),
      });
    }

    if (data.action === "withdraw") {
      const existing = this.context.require("documentDelivery", data.deliveryId);
      assertUnconflictedStream(this.context, existing.streamId);
      if (
        existing.entity.patientId !== data.patientId ||
        existing.entity.documentType !== data.documentType ||
        existing.entity.documentId !== data.documentId
      ) {
        throw new AppError("O registro de entrega não corresponde ao documento informado.", 409);
      }
      this.context.expected(existing.entity.updatedAt, data.expectedUpdatedAt);
      if (existing.entity.status !== "confirmed") {
        throw new AppError("Esta confirmação de entrega já foi retirada.", 409);
      }
      const now = this.context.now(existing.entity.updatedAt);
      const updated = this.context.save(
        "documentDelivery",
        existing.entity.id,
        {
          ...existing.entity,
          status: "withdrawn",
          withdrawal: {
            withdrawnAt: now,
            withdrawnByUserId: this.context.actor.id,
            withdrawnByName: this.context.actor.name,
            reason: data.reason,
          },
          updatedAt: now,
        },
        data,
        {
          reason: data.reason,
          requestId: data.requestId,
          type: "DocumentDeliveryWithdrawn.v1",
        },
      );
      return Schema.decodeUnknownSync(recordDocumentDeliveryOutputSchema)({
        delivery: this.deliveryView(updated),
      });
    }

    const patient = this.context.patient(data.patientId);
    assertUnconflictedStream(this.context, data.patientId);
    const record = loadReviewedRecord(this.context, data.documentType, data.documentId);
    assertPatientRecord(this.context, record, data.patientId);
    if (record.kind === "encounterDocument") {
      if (!record.entity.certification) {
        throw new AppError("Somente documentos aprovados podem ser marcados como entregues.", 409);
      }
      const encounter = this.context.require("consultation", record.entity.consultationId);
      assertUnconflictedStream(this.context, encounter.streamId);
    }
    const sourceHead = this.context.clinicalSourceHead(record);
    this.context.expected(sourceHead, data.expectedSourceHead);
    const approved = approvedModel(this.context, record);
    const { issue } = approved;
    if (issue.mode === "clinical_record") {
      throw new AppError(
        "Registro clínico interno não pode ser marcado como entregue ao paciente.",
        409,
      );
    }
    if (issue.identity.kind !== "complete") {
      throw new AppError("Identificação documental incompleta. Revise a emissão.", 409);
    }
    if (issue.identity.attestation.patientDemographicsHead !== patient.revision.head) {
      throw new AppError(
        "O cadastro conferido do paciente mudou. Revise novamente a emissão.",
        409,
      );
    }
    if (issue.layout) {
      const layout = this.context.require("letterhead", issue.layout.letterheadId);
      assertUnconflictedStream(this.context, layout.streamId);
      if (layout.revision.head !== issue.layout.sourceHead) {
        throw new AppError("O timbrado aprovado mudou. Revise novamente a emissão.", 409);
      }
    }
    if (record.kind === "prescription") {
      requirePrescriptionDelivery(
        record.entity,
        issue.mode === "paper" ? "paper" : "electronic",
        new Date().toISOString(),
      );
      requirePrescriptionClinicalOutput(this.context, record.entity);
    }

    if (issue.mode === "paper") {
      if (data.channel !== "paper_handover" || data.signedOriginal !== undefined) {
        throw new AppError(
          "Emissão revisada para papel exige confirmação de entrega em papel, sem original digital.",
          409,
        );
      }
    } else {
      if (data.channel !== "electronic_signed_original" || !data.signedOriginal) {
        throw new AppError(
          "Candidato eletrônico só pode ser marcado como entregue após assinatura e verificação do PDF original.",
          409,
        );
      }
      const signedRef = data.signedOriginal;
      const archived = this.context.find("patientDocument", signedRef.documentId);
      if (!archived || archived.deleted) {
        throw new AppError("Original assinado não encontrado no prontuário.", 409);
      }
      assertUnconflictedStream(this.context, archived.streamId);
      const pdf = archived.entity.signedPdf;
      if (
        archived.entity.patientId !== data.patientId ||
        !pdf ||
        pdf.sourceOrigin === "external_reviewed" ||
        pdf.sourceKind !== data.documentType ||
        pdf.sourceId !== data.documentId ||
        pdf.sourceHead !== sourceHead ||
        pdf.issueReviewDigest !== issue.reviewDigest ||
        pdf.patientHead !== patient.revision.head ||
        pdf.sha256 !== signedRef.sha256
      ) {
        throw new AppError(
          "O arquivo informado não corresponde ao original assinado e verificado desta revisão.",
          409,
        );
      }
      const verifiedOriginal = this.archiveFile(archived.entity.id, "original", signedRef.sha256);
      verifiedOriginal.file.fill(0);
      if (pdf.provider === "serpro") {
        const detached = pdf.detachedSignature;
        if (
          !detached ||
          signedRef.detachedSignatureDocumentId !== detached.id ||
          signedRef.detachedSignatureSha256 !== detached.sha256
        ) {
          throw new AppError(
            "Assinatura destacada (P7S) obrigatória e correspondente para confirmar a entrega.",
            409,
          );
        }
        const verifiedSig = this.archiveFile(
          archived.entity.id,
          "signature",
          signedRef.detachedSignatureSha256,
        );
        verifiedSig.file.fill(0);
      } else if (signedRef.detachedSignatureDocumentId || signedRef.detachedSignatureSha256) {
        throw new AppError("Este original assinado não utiliza assinatura destacada (P7S).", 409);
      }
    }

    const activeDelivery = this.context
      .list("documentDelivery", data.patientId)
      .find(
        ({ entity }) =>
          entity.status === "confirmed" &&
          entity.documentType === data.documentType &&
          entity.documentId === data.documentId &&
          entity.sourceHead === sourceHead,
      );
    if (activeDelivery) {
      throw new AppError(
        "A entrega desta revisão já foi confirmada. Atualize antes de continuar.",
        409,
      );
    }

    const id = newId();
    const now = this.context.now();
    const saved = this.context.save(
      "documentDelivery",
      id,
      {
        id,
        patientId: data.patientId,
        patientDemographicsHead: patient.revision.head,
        documentType: data.documentType,
        documentId: data.documentId,
        sourceHead,
        issueReviewDigest: issue.reviewDigest,
        issueMode: issue.mode,
        channel: data.channel,
        status: "confirmed",
        confirmedAt: now,
        confirmedByUserId: this.context.actor.id,
        confirmedByName: this.context.actor.name,
        signedOriginal: data.signedOriginal ?? null,
        note: data.note?.trim() ?? "",
        withdrawal: null,
        createdAt: now,
        updatedAt: now,
      },
      data,
      {
        reason:
          data.channel === "electronic_signed_original"
            ? "Entrega de original assinado confirmada ao paciente"
            : "Entrega em papel confirmada ao paciente",
        requestId: data.requestId,
        type: "DocumentDeliveryConfirmed.v1",
      },
    );
    return Schema.decodeUnknownSync(recordDocumentDeliveryOutputSchema)({
      delivery: this.deliveryView(saved),
    });
  }
  createCertificate(_input: unknown): import("@pluma/contracts/certificate").MedicalCertificate {
    throw new AppError("Revise e confirme o documento antes de registrar.", 409);
  }
  updateCertificate(
    _id: string,
    _input: unknown,
  ): import("@pluma/contracts/certificate").MedicalCertificate {
    throw new AppError("Revise e confirme o documento antes de registrar.", 409);
  }
  archives(patientId: string) {
    return this.context
      .list("patientDocument", patientId)
      .map((record) => {
        const document = record.entity;
        const signature = document.signedPdf;
        if (!signature || signature.sourceUpdatedAt) return document;
        // Older archives have the source head but not its timestamp. Resolve only an exact
        // current-head match, without modifying the immutable archived clinical fact.
        const source = this.context.find(signature.sourceKind, signature.sourceId);
        if (
          !source ||
          source.deleted ||
          source.entity.patientId !== patientId ||
          this.context.clinicalSourceHead(source) !== signature.sourceHead
        )
          return document;
        return {
          ...document,
          signedPdf: { ...signature, sourceUpdatedAt: source.entity.updatedAt },
        };
      })
      .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  archive(id: string) {
    const document = this.context.require("patientDocument", id).entity;
    if (document.historicalExternalPdf?.supersededBy)
      throw new AppError(
        "Este PDF histórico foi reassociado para outro prontuário e não pode ser baixado por este registro.",
        409,
      );
    return this.hydrate(document);
  }
  archiveFile(id: string, part: "original" | "signature", expected?: string) {
    const original = this.context.require("patientDocument", id).entity;
    if (original.historicalExternalPdf?.supersededBy)
      throw new AppError(
        "Este PDF histórico foi reassociado para outro prontuário e não pode ser baixado por este registro.",
        409,
      );
    let document = original;
    let sha256 = original.signedPdf?.sha256 ?? original.historicalExternalPdf?.sha256;
    if (part === "signature") {
      const signature = original.signedPdf;
      const detached = signature?.detachedSignature;
      if (
        !detached ||
        signature.provider !== "serpro" ||
        signature.detachedSignatureDocumentId !== detached.id
      )
        throw new AppError("O vínculo criptográfico do par PDF e P7S não está confirmado.", 409);
      document = this.context.require("patientDocument", detached.id).entity;
      if (
        document.id === original.id ||
        document.patientId !== original.patientId ||
        document.consultationId !== original.consultationId ||
        document.signedPdf ||
        document.mimeType !== detached.mimeType ||
        document.sizeBytes !== detached.sizeBytes
      )
        throw new AppError("A assinatura destacada não corresponde ao PDF arquivado.", 409);
      this.withVerifiedArchiveBytes(original, () => undefined);
      sha256 = detached.sha256;
    }
    if (expected !== undefined && expected !== sha256)
      throw new AppError("O arquivo não corresponde ao original assinado solicitado.", 409);
    return this.withVerifiedArchiveBytes(
      document,
      (bytes) => ({
        file: Buffer.from(bytes),
        fileName: document.fileName,
        mimeType: document.mimeType,
        signedPdf: document.signedPdf,
      }),
      sha256,
    );
  }
  private hydrate(document: PatientDocument): PatientDocument {
    return this.withVerifiedArchiveBytes(document, (bytes) => ({
      ...document,
      contentBase64: bytes.toString("base64"),
    }));
  }
  private withVerifiedArchiveBytes<A>(
    document: PatientDocument,
    project: (bytes: Buffer) => A,
    expectedSha256 = document.signedPdf?.sha256 ?? document.historicalExternalPdf?.sha256,
  ): A {
    const info = this.context.vault.blobInfo(document.id);
    if (info.scopeId !== document.patientId || info.bytes !== document.sizeBytes)
      throw new AppError("Integridade do documento inválida.", 500);
    const bytes = this.context.vault.readBlob(
      document.id,
      document.documentType === "consultation_audio" ? 240 * 1024 * 1024 : undefined,
    );
    try {
      if (expectedSha256 && createHash("sha256").update(bytes).digest("hex") !== expectedSha256)
        throw new AppError("Integridade do arquivo assinado inválida.", 500);
      return project(bytes);
    } finally {
      bytes.fill(0);
    }
  }
  updateArchiveGovernance(id: string, input: unknown) {
    const data = Schema.decodeUnknownSync(AudioArchiveGovernanceInput, {
      onExcessProperty: "error",
    })(input);
    const replay = this.context.replay("patientDocument", data.requestId, { id, ...data });
    if (replay) return replay.entity;
    const current = this.context.require("patientDocument", id).entity;
    const governance = current.archiveGovernance;
    if (current.documentType !== "consultation_audio" || !governance)
      throw new AppError("Somente gravações arquivadas permitem gestão de guarda.", 400);
    this.context.expected(current.updatedAt, data.expectedUpdatedAt);
    const now = this.context.now(current.updatedAt);
    let next: typeof governance;
    let type: string;
    if (data.action === "retention") {
      if (data.retention.mode === "review" && data.retention.reviewDate <= now.slice(0, 10))
        throw new AppError("A data de revisão da guarda deve ser futura.", 400);
      next = { ...governance, retention: data.retention };
      type = "PatientDocumentRetentionReviewed.v1";
    } else if (data.action === "place-hold") {
      if (governance.legalHold)
        throw new AppError("A gravação já está sob preservação legal.", 409);
      next = {
        ...governance,
        legalHold: { placedAt: now, placedByUserId: this.context.actor.id, reason: data.reason },
      };
      type = "PatientDocumentLegalHoldPlaced.v1";
    } else {
      if (!governance.legalHold)
        throw new AppError("A gravação não está sob preservação legal.", 409);
      next = { ...governance, legalHold: null };
      type = "PatientDocumentLegalHoldReleased.v1";
    }
    return this.context.save(
      "patientDocument",
      id,
      { ...current, archiveGovernance: next, updatedAt: now },
      { id, ...data },
      { reason: data.reason, requestId: data.requestId, type },
    );
  }
  createArchive(input: unknown, signedPdf?: PatientDocument["signedPdf"]) {
    return this.hydrate(this.persistArchive(input, signedPdf));
  }
  createArchiveReceipt(input: unknown, signedPdf?: PatientDocument["signedPdf"]) {
    const document = this.persistArchive(input, signedPdf);
    return this.withVerifiedArchiveBytes(document, () => ({
      id: document.id,
      sizeBytes: document.sizeBytes,
    }));
  }
  private persistArchive(input: unknown, signedPdf?: PatientDocument["signedPdf"]) {
    const data = Schema.decodeUnknownSync(createPatientDocumentInputSchema)(input);
    const replay = this.context.replay("patientDocument", data.requestId, data);
    if (replay) return replay.entity;
    this.context.link(data.patientId, data.consultationId);
    validateDocumentPayload(data);
    if (
      data.documentType === "recording_consent" &&
      (!data.consultationId ||
        data.mimeType !== "application/pdf" ||
        !Buffer.from(data.contentBase64.slice(0, 8), "base64")
          .subarray(0, 5)
          .equals(Buffer.from("%PDF-")))
    )
      throw new AppError("Vincule o PDF de autorização assinada ao atendimento.", 400);
    const id = newId(),
      now = this.context.now(),
      bytes = Buffer.from(data.contentBase64, "base64");
    try {
      this.context.vault.writeBlob(data.patientId, id, [bytes]);
    } finally {
      bytes.fill(0);
    }
    return this.context.save(
      "patientDocument",
      id,
      {
        id,
        patientId: data.patientId,
        consultationId: data.consultationId ?? null,
        documentType: data.documentType,
        ...(signedPdf ? { signedPdf } : {}),
        title: data.title,
        fileName: data.fileName,
        mimeType: data.mimeType,
        sizeBytes: data.sizeBytes,
        contentBase64: "",
        resultText: data.resultText,
        notes: data.notes,
        createdByUserId: this.context.actor.id,
        createdAt: now,
        updatedAt: now,
      },
      data,
      {
        reason: signedPdf ? "PDF assinado e verificado ICP-Brasil" : "Documento clínico arquivado",
        ...(data.requestId ? { requestId: data.requestId } : {}),
      },
    );
  }
}
