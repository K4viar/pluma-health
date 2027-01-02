import { provesScribeRecording, scribeOriginDigest } from "./scribe-proof";
import { examOccurrenceId } from "./exam-tracking";
import { StreamResolutionType } from "@pluma/vault-store";
import type { DocumentReuseSource } from "@pluma/contracts/clinical/document-issue";
import type { CareCourse } from "@pluma/contracts/clinical/care-plan";
import { Schema } from "effect";
import {
  readClinicalRecordPayload,
  clinicalRecordDefinitions,
  ClinicalRecordKindSchema,
} from "@pluma/clinical-facts/record";
import type { ClinicalRecord } from "@pluma/clinical-facts/record";
import { decodeClinicalRecord, getClinicalRecord, listClinicalRecords } from "./record";
import { readNativePatient } from "./patient";
import { nativeVaultReducer } from "./system-audit";
import type { Vault } from "@pluma/vault-store";
import { AppError } from "@pluma/shared/errors";
import { validateDocumentPayload } from "@pluma/clinical-domain/payload";
import { validateAcceptedScoreCoherence } from "@pluma/contracts/medcalc/score-trace";

import { verifyAssistantAppendBlob } from "./assistant-history";

export const nativeGraphPolicy = "pluma/native-graph/v11";

export function validateNativeVaultOnOpen(vault: Vault, forceFull = false) {
  return vault.validateOnOpen(
    nativeGraphPolicy,
    (since, source) => replayNativeGraph(source, since),
    forceFull,
  );
}

export function validateNativeGraph(vault: Vault): void {
  replayNativeGraph(vault, null);
}

function replayNativeGraph(vault: Vault, since: number | null): void {
  vault.readConsistently(() => {
    const check = referenceValidator(vault);
    const patientsWithChangedLinks = new Set<string>();
    vault.verifyProjectionReplay(
      nativeVaultReducer,
      since ?? undefined,
      (_, previous, current) => {
        if (
          previous?.lookups.some(
            (lookup) =>
              lookup.namespace === "clinical-record-kind/v1" &&
              (lookup.value === "appointment" || lookup.value === "consultation"),
          ) &&
          previous.lookups.some(
            (prior) =>
              !current.lookups.some(
                (next) => prior.namespace === next.namespace && prior.value === next.value,
              ),
          )
        ) {
          const { entity } = decodeClinicalRecord(previous.value);
          if ("patientId" in entity && entity.patientId)
            patientsWithChangedLinks.add(entity.patientId);
        }
        if (current.lookups.some((lookup) => lookup.namespace === "clinical-record-kind/v1")) {
          const record = decodeClinicalRecord(current.value);
          if (!record.deleted) check(record);
        }
      },
      (fact, previous, current) => {
        // Check the original issuance even if a later amendment is now the visible revision.
        if (
          fact.content.type === "ExamRequestCreated.v1" ||
          fact.content.type === "PrescriptionCreated.v1"
        ) {
          const { kind, entityId, entity } = decodeClinicalRecord(current.value);
          if (
            (kind === "examRequest" || kind === "prescription") &&
            "issue" in entity &&
            entity.issue?.reuseSource
          )
            validateDocumentReuseOrigin(
              vault,
              { kind, id: entityId, patientId: entity.patientId },
              entity.issue.reuseSource,
            );
          return;
        }
        if (fact.content.type !== "AssistantThreadTurnAppended.v1") return;
        const prior = previous && decodeClinicalRecord(previous.value);
        const next = decodeClinicalRecord(current.value);
        if (
          !prior ||
          prior.kind !== "assistantThread" ||
          !("messages" in prior.entity) ||
          next.kind !== "assistantThread" ||
          !("messages" in next.entity)
        )
          throw new AppError("Histórico da conversa inválido no cofre.", 503);
        verifyAssistantAppendBlob(vault, next.scopeId, prior.entity, next.entity);
      },
    );
    for (const patientId of patientsWithChangedLinks) {
      for (const kind of ClinicalRecordKindSchema.literals)
        for (const record of listClinicalRecords(vault, kind, patientId)) check(record);
    }
  });
}

function invalidScribeRef(): never {
  throw new AppError("Origem histórica do uso de IA inválida.", 400);
}

function invalidExamRef(): never {
  throw new AppError("Referência histórica de acompanhamento de exame inválida.", 400);
}

function historicalClinicalSource(
  vault: Vault,
  patientId: string,
  sourceKind:
    | "prescription"
    | "examRequest"
    | "medicalCertificate"
    | "encounterDocument"
    | "patientDocument"
    | "labResult",
  id: string,
  head: string,
) {
  const record = getClinicalRecord(vault, sourceKind, id);
  if (!record || record.entity.patientId !== patientId) return null;
  if (!record.deleted && record.revision.head === head) return record.entity;
  const stream = vault.readStream(record.streamId);
  let fact = stream.find((f) => f.contentHash === head);
  // Resolution adopts its selected parent's clinical content; only the revision changes.
  while (fact?.content.type === StreamResolutionType) {
    const parent = fact.header.previousStreamHash;
    fact = stream.find((f) => f.contentHash === parent);
  }
  if (!fact) return null;
  const p = readClinicalRecordPayload(fact.content.payload);
  if (
    p.kind !== sourceKind ||
    p.entityId !== id ||
    p.tombstone ||
    !("patientId" in p.entity) ||
    p.entity.patientId !== patientId
  )
    return null;
  return p.entity;
}

export function validateDocumentReuseOrigin(
  vault: Vault,
  target: { kind: DocumentReuseSource["kind"]; id: string; patientId: string },
  source: DocumentReuseSource,
) {
  if (
    target.kind !== source.kind ||
    target.id === source.sourceId ||
    !historicalClinicalSource(
      vault,
      target.patientId,
      source.kind,
      source.sourceId,
      source.sourceHead,
    )
  )
    throw new AppError("Origem histórica da reutilização documental inválida.", 400);
}

function referenceValidator(vault: Vault) {
  const patients = new Set<string>();
  const references = {
    consultation: new Map<string, string | null>(),
    appointment: new Map<string, string | null>(),
  };
  const owner = (kind: keyof typeof references, id: string) => {
    const verified = references[kind].get(id);
    if (verified !== undefined) return verified;
    const record = getClinicalRecord(vault, kind, id);
    if (!record) return undefined;
    const patientId = record.entity.patientId;
    references[kind].set(id, patientId);
    return patientId;
  };
  const encounterHeads = new Map<string, Set<string>>();
  function checkCourse(patientId: string, course: CareCourse | undefined) {
    if (course?.source.kind !== "encounter") return;
    const { consultationId, sourceHead } = course.source;
    const source = getClinicalRecord(vault, "consultation", consultationId);
    if (!source || source.entity.patientId !== patientId)
      throw new AppError("Consulta de origem inválida no plano longitudinal.", 400);
    let heads = encounterHeads.get(consultationId);
    if (!heads) {
      heads = new Set(vault.readStream(source.streamId).map((f) => f.contentHash));
      encounterHeads.set(consultationId, heads);
    }
    if (!heads.has(sourceHead))
      throw new AppError("A revisão de origem não consta no histórico do atendimento.", 400);
  }
  return ({ kind, entity }: ClinicalRecord) => {
    if ("patientId" in entity && entity.patientId && !patients.has(entity.patientId)) {
      if (!readNativePatient(vault, entity.patientId))
        throw new AppError("Paciente ausente no arquivo de recuperação.", 400);
      patients.add(entity.patientId);
    }
    const encounterId =
      "encounterId" in entity
        ? entity.encounterId
        : "consultationId" in entity
          ? entity.consultationId
          : null;
    if (encounterId) {
      const patientId = owner("consultation", encounterId);
      if (patientId === undefined || !("patientId" in entity) || patientId !== entity.patientId)
        throw new AppError("Vínculo clínico inválido no arquivo.", 400);
    }
    if (kind === "acceptedScore") {
      const score = Schema.decodeUnknownSync(clinicalRecordDefinitions.acceptedScore.schema)(
        entity,
      );
      if (validateAcceptedScoreCoherence(score) !== null)
        throw new AppError("Rastreabilidade do escore clínico inválida no arquivo.", 400);
    }
    if ((kind === "scribeGeneration" || kind === "scribeDecision") && "noteSourceHead" in entity) {
      const visit = getClinicalRecord(vault, "consultation", entity.consultationId);
      if (!visit || visit.entity.patientId !== entity.patientId) invalidScribeRef();
      const stream = vault.readStream(visit.streamId);
      let prior = stream.find((f) => f.contentHash === entity.noteSourceHead);
      if (!prior) invalidScribeRef();
      const sourceHead = entity.noteSourceHead;
      while (prior?.content.type === StreamResolutionType) {
        const parent: string | null | undefined = prior.header.previousStreamHash;
        prior = stream.find((f) => f.contentHash === parent);
      }
      if (!prior) invalidScribeRef();
      const old = readClinicalRecordPayload(prior.content.payload);
      if (old.kind !== "consultation" || old.entityId !== entity.consultationId || old.tombstone)
        invalidScribeRef();
      const originVisit = Schema.decodeUnknownSync(clinicalRecordDefinitions.consultation.schema)(
        old.entity,
      );
      if (
        originVisit.status !== "in_progress" ||
        originVisit.aiPreference !== "informed" ||
        !originVisit.aiPreferenceRecordedAt
      )
        invalidScribeRef();
      if (kind === "scribeDecision" && "proposalId" in entity) {
        if (entity.grantAt !== originVisit.aiPreferenceRecordedAt) invalidScribeRef();
        const generated = getClinicalRecord(vault, "scribeGeneration", entity.proposalId)?.entity;
        if (
          !generated ||
          generated.decisionId !== entity.id ||
          generated.patientId !== entity.patientId ||
          generated.consultationId !== entity.consultationId ||
          generated.actorId !== entity.actorId ||
          generated.evidenceDigest !== entity.evidenceDigest ||
          generated.noteSourceHead !== entity.noteSourceHead ||
          generated.generation !== entity.generation ||
          generated.configuredModel !== entity.configuredModel
        )
          invalidScribeRef();
        let lastIndex = -1;
        for (const item of entity.items) {
          const nextIndex = generated.claimOrigins.indexOf(scribeOriginDigest(item), lastIndex + 1);
          if (nextIndex < 0) invalidScribeRef();
          lastIndex = nextIndex;
        }
        if (entity.recordedRevision) {
          const rev = entity.recordedRevision;
          const target = stream.find(
            (f) => f.contentHash === rev.sourceHead && f.header.factId === rev.revisionId,
          );
          if (
            !target ||
            target.header.previousStreamHash !== sourceHead ||
            target.content.type !== "ConsultationUpdated.v1" ||
            target.content.actorId !== entity.actorId ||
            target.content.recordedAt !== rev.recordedAt
          )
            invalidScribeRef();
          const fresh = readClinicalRecordPayload(target.content.payload);
          if (fresh.kind !== "consultation" || fresh.tombstone || fresh.entityId !== old.entityId)
            invalidScribeRef();
          const updated = Schema.decodeUnknownSync(clinicalRecordDefinitions.consultation.schema)(
            fresh.entity,
          );
          if (
            updated.aiPreference !== "informed" ||
            updated.aiPreferenceRecordedAt !== entity.grantAt ||
            !updated.yjsSnapshotBlobId ||
            updated.yjsSnapshotBlobId === originVisit.yjsSnapshotBlobId ||
            !provesScribeRecording(
              entity,
              originVisit.richTextContentJson,
              updated.richTextContentJson,
            )
          )
            invalidScribeRef();
          const blob = vault.blobInfo(updated.yjsSnapshotBlobId);
          if (
            blob.scopeId !== entity.patientId ||
            blob.retentionPolicy !== "durable" ||
            blob.digest !== entity.recordedSnapshotDigest
          )
            invalidScribeRef();
        }
      }
    }
    if (kind === "examOrderItem" && "issuedSourceHead" in entity) {
      if (
        entity.id !== examOccurrenceId(entity.orderId, entity.issuedSourceHead, entity.occurrence)
      )
        invalidExamRef();
      const historical = (
        sourceKind: "examRequest" | "patientDocument" | "labResult",
        id: string,
        head: string,
      ) =>
        historicalClinicalSource(vault, entity.patientId, sourceKind, id, head) ?? invalidExamRef();
      const order = historical("examRequest", entity.orderId, entity.issuedSourceHead);
      if (
        !("requestedExams" in order) ||
        order.requestedExams[entity.occurrence] !== entity.label ||
        order.consultationId !== entity.consultationId
      )
        invalidExamRef();
      for (const e of entity.evidence) {
        const source = historical(e.kind, e.id, e.sourceHead);
        if (
          "documentType" in source &&
          "mimeType" in source &&
          (source.signedPdf ||
            source.mimeType === "application/pkcs7-signature" ||
            !["exam_result", "report", "image"].includes(source.documentType))
        )
          invalidExamRef();
        if (
          "ocrSource" in source &&
          source.ocrSource &&
          !entity.evidence.some(
            (ref) =>
              ref.kind === "patientDocument" && ref.id === source.ocrSource?.evidence.sourceId,
          )
        )
          invalidExamRef();
      }
      if (
        entity.review?.returnConsultationId &&
        (entity.review.returnConsultationId === entity.consultationId ||
          owner("consultation", entity.review.returnConsultationId) !== entity.patientId)
      )
        invalidExamRef();
    }
    if (kind === "patientSafety") {
      const entry = Schema.decodeUnknownSync(clinicalRecordDefinitions.patientSafety.schema)(
        entity,
      );
      if (entry.course && entry.category !== "problem" && entry.category !== "medication")
        throw new AppError("Evolução incompatível com o tipo de item de segurança.", 400);
      checkCourse(entry.patientId, entry.course);
    }
    if (kind === "patientExtended") {
      const profile = Schema.decodeUnknownSync(clinicalRecordDefinitions.patientExtended.schema)(
          entity,
        ),
        goalIds = new Set(profile.careGoals.map((g) => g.id));
      for (const goal of profile.careGoals) checkCourse(profile.patientId, goal.course);
      for (const item of profile.careInterventions ?? []) {
        checkCourse(profile.patientId, item.course);
        if (item.goalId && !goalIds.has(item.goalId))
          throw new AppError("Meta de intervenção ausente no plano.", 400);
        if (item.problemId) {
          const problem = getClinicalRecord(vault, "patientSafety", item.problemId);
          if (
            !problem ||
            problem.deleted ||
            problem.entity.patientId !== profile.patientId ||
            problem.entity.category !== "problem"
          )
            throw new AppError(
              "O vínculo da intervenção não corresponde a um problema deste paciente.",
              400,
            );
        }
      }
    }
    if (kind === "consultation") {
      const consultation = Schema.decodeUnknownSync(clinicalRecordDefinitions.consultation.schema)(
        entity,
      );
      if (consultation.yjsSnapshotBlobId) {
        const snapshot = vault.blobInfo(consultation.yjsSnapshotBlobId);
        if (snapshot.retentionPolicy !== "durable" || snapshot.scopeId !== consultation.patientId)
          throw new AppError("Rascunho colaborativo inválido no arquivo.", 400);
      }
      if (consultation.appointmentId) {
        if (owner("appointment", consultation.appointmentId) !== consultation.patientId)
          throw new AppError("Agendamento inválido no arquivo.", 400);
      }
    }
    if (kind === "returnRequest") {
      const ret = Schema.decodeUnknownSync(clinicalRecordDefinitions.returnRequest.schema)(entity);
      if (ret.appointmentId && owner("appointment", ret.appointmentId) !== ret.patientId) {
        throw new AppError("Agendamento vinculado ao retorno é inválido no arquivo.", 400);
      }
      if (ret.consultationSourceHead) {
        if (!ret.consultationId) {
          throw new AppError("Revisão de consulta órfã na solicitação de retorno.", 400);
        }
        const visit = getClinicalRecord(vault, "consultation", ret.consultationId);
        if (!visit || visit.entity.patientId !== ret.patientId) {
          throw new AppError("Consulta vinculada ao retorno é inválida no arquivo.", 400);
        }
        let heads = encounterHeads.get(ret.consultationId);
        if (!heads) {
          heads = new Set(vault.readStream(visit.streamId).map((f) => f.contentHash));
          encounterHeads.set(ret.consultationId, heads);
        }
        if (!heads.has(ret.consultationSourceHead)) {
          throw new AppError(
            "A revisão do atendimento vinculada ao retorno não consta no histórico.",
            400,
          );
        }
      }
    }
    if (kind === "documentDelivery") {
      const delivery = Schema.decodeUnknownSync(clinicalRecordDefinitions.documentDelivery.schema)(
        entity,
      );
      const source = historicalClinicalSource(
        vault,
        delivery.patientId,
        delivery.documentType,
        delivery.documentId,
        delivery.sourceHead,
      );
      if (
        !source ||
        !("issue" in source) ||
        !source.issue ||
        source.issue.mode !== delivery.issueMode ||
        source.issue.reviewDigest !== delivery.issueReviewDigest
      ) {
        throw new AppError(
          "A revisão documental do recibo de entrega é inválida ou não corresponde ao histórico.",
          400,
        );
      }
      if (delivery.signedOriginal) {
        const archived = getClinicalRecord(
          vault,
          "patientDocument",
          delivery.signedOriginal.documentId,
        );
        const signed = archived?.entity.signedPdf;
        if (
          !archived ||
          archived.deleted ||
          archived.entity.patientId !== delivery.patientId ||
          !signed ||
          signed.sha256 !== delivery.signedOriginal.sha256 ||
          signed.sourceKind !== delivery.documentType ||
          signed.sourceId !== delivery.documentId ||
          signed.sourceHead !== delivery.sourceHead ||
          signed.issueReviewDigest !== delivery.issueReviewDigest
        ) {
          throw new AppError("Original assinado vinculado ao recibo de entrega é inválido.", 400);
        }
        if (delivery.signedOriginal.detachedSignatureDocumentId) {
          const detached = getClinicalRecord(
            vault,
            "patientDocument",
            delivery.signedOriginal.detachedSignatureDocumentId,
          );
          if (
            !detached ||
            detached.deleted ||
            detached.entity.patientId !== delivery.patientId ||
            signed.detachedSignatureDocumentId !== detached.entity.id ||
            signed.detachedSignature?.sha256 !== delivery.signedOriginal.detachedSignatureSha256
          ) {
            throw new AppError(
              "Assinatura destacada vinculada ao recibo de entrega é inválida.",
              400,
            );
          }
        }
      }
    }
    if (kind === "patientDocument") {
      const document = Schema.decodeUnknownSync(clinicalRecordDefinitions.patientDocument.schema)(
          entity,
        ),
        info = vault.blobInfo(document.id);
      if (
        info.retentionPolicy !== "durable" ||
        info.scopeId !== document.patientId ||
        info.bytes !== document.sizeBytes
      )
        throw new AppError("Documento inválido no arquivo.", 400);
      if (document.documentType === "consultation_audio") {
        const evidence = document.audioArchive;
        if (
          !evidence ||
          !document.archiveGovernance ||
          !document.consultationId ||
          evidence.archiveSha256 !== info.digest ||
          evidence.pcmBytes % 2 !== 0 ||
          document.contentBase64 !== ""
        )
          throw new AppError("Metadados de áudio arquivado inválidos.", 400);
        const consent = getClinicalRecord(vault, "patientDocument", evidence.consentDocumentId);
        if (
          !consent ||
          consent.deleted ||
          consent.entity.documentType !== "recording_consent" ||
          consent.entity.patientId !== document.patientId ||
          consent.entity.consultationId !== document.consultationId ||
          consent.entity.mimeType !== "application/pdf"
        )
          throw new AppError("Autorização do áudio arquivado inválida.", 400);
        return;
      }
      if (document.signedPdf) {
        const signature = document.signedPdf;
        if (
          (signature.sourceKind === "consultation" &&
            (document.consultationId !== signature.sourceId || signature.provider === "serpro")) ||
          Boolean(signature.previousSignedPdfSha256) !== Boolean(signature.previousSourceHead) ||
          (signature.previousSignedPdfSha256 &&
            (signature.sourceKind !== "consultation" ||
              signature.previousSourceHead === signature.sourceHead ||
              !listClinicalRecords(vault, "patientDocument", document.patientId).some(
                (prior) =>
                  !prior.deleted &&
                  prior.entity.id !== document.id &&
                  prior.entity.signedPdf?.sourceKind === "consultation" &&
                  prior.entity.signedPdf.sourceId === signature.sourceId &&
                  prior.entity.signedPdf.sha256 === signature.previousSignedPdfSha256 &&
                  prior.entity.signedPdf.sourceHead === signature.previousSourceHead,
              )))
        )
          throw new AppError("Histórico de assinatura inválido no arquivo.", 400);
        const evidence = getClinicalRecord(vault, "patientDocument", signature.evidenceDocumentId);
        const partIds = signature.evidencePartDocumentIds ?? [];
        if (
          new Set([signature.evidenceDocumentId, ...partIds]).size !== partIds.length + 1 ||
          partIds.some((id) => {
            const part = getClinicalRecord(vault, "patientDocument", id);
            return (
              !part ||
              part.deleted ||
              part.entity.patientId !== document.patientId ||
              part.entity.consultationId !== document.consultationId ||
              part.entity.mimeType !== "text/plain"
            );
          })
        )
          throw new AppError("Partes da evidência de assinatura inválidas.", 400);
        const source = getClinicalRecord(vault, signature.sourceKind, signature.sourceId);
        const detached = signature.detachedSignatureDocumentId
          ? getClinicalRecord(vault, "patientDocument", signature.detachedSignatureDocumentId)
          : null;
        if (
          signature.provider === "serpro"
            ? !detached ||
              detached.deleted ||
              detached.entity.patientId !== document.patientId ||
              detached.entity.consultationId !== document.consultationId ||
              detached.entity.mimeType !== "application/pkcs7-signature" ||
              signature.policyOid === "2.16.76.1.7.1.11.1.3"
            : signature.detachedSignatureDocumentId ||
              signature.detachedSignature ||
              signature.policyOid !== "2.16.76.1.7.1.11.1.3"
        )
          throw new AppError("Formato de assinatura inválido no arquivo.", 400);
        if (signature.detachedSignature) {
          const artifact = signature.detachedSignature;
          const detachedInfo = vault.blobInfo(artifact.id);
          if (
            !detached ||
            detached.entity.id === document.id ||
            detached.entity.signedPdf ||
            artifact.id !== detached.entity.id ||
            artifact.mimeType !== detached.entity.mimeType ||
            artifact.sizeBytes !== detached.entity.sizeBytes ||
            detachedInfo.retentionPolicy !== "durable" ||
            detachedInfo.scopeId !== document.patientId ||
            detachedInfo.bytes !== artifact.sizeBytes ||
            detachedInfo.digest !== Buffer.from(artifact.sha256, "hex").toString("base64url")
          )
            throw new AppError("Integridade da assinatura destacada inválida no arquivo.", 400);
        }
        if (
          document.documentType !== "pdf" ||
          document.mimeType !== "application/pdf" ||
          info.digest !== Buffer.from(signature.sha256, "hex").toString("base64url") ||
          !evidence ||
          evidence.deleted ||
          evidence.entity.patientId !== document.patientId ||
          evidence.entity.consultationId !== document.consultationId ||
          evidence.entity.mimeType !== "text/plain" ||
          !source ||
          source.entity.patientId !== document.patientId ||
          !vault
            .readStream(source.streamId)
            .some((fact) => fact.contentHash === signature.sourceHead)
        )
          throw new AppError("Evidência de assinatura inválida no arquivo.", 400);
        if (partIds.length) {
          const manifest = vault.readBlob(signature.evidenceDocumentId, 8192);
          try {
            const expected = JSON.stringify({
              version: 2,
              format: "utf8-json-parts",
              parts: partIds,
            });
            if (manifest.toString("utf8") !== expected)
              throw new AppError("Manifesto da evidência de assinatura inválido.", 400);
          } finally {
            manifest.fill(0);
          }
        }
      }
      if (document.historicalExternalPdf) {
        const meta = document.historicalExternalPdf;
        if (
          document.signedPdf ||
          document.audioArchive ||
          document.archiveGovernance ||
          document.documentType !== "pdf" ||
          document.mimeType !== "application/pdf" ||
          document.contentBase64 !== "" ||
          meta.verificationStatus !== "pending_external_verification" ||
          info.digest !== Buffer.from(meta.sha256, "hex").toString("base64url")
        )
          throw new AppError("Metadados de PDF histórico externo inválidos no arquivo.", 400);
        if (meta.reassociatedFrom) {
          const source = getClinicalRecord(
            vault,
            "patientDocument",
            meta.reassociatedFrom.documentId,
          );
          const directSupersededMatch =
            source?.entity.historicalExternalPdf?.supersededBy?.documentId === document.id &&
            source.entity.historicalExternalPdf.supersededBy.toPatientId === document.patientId;
          const conflictSupersededMatch =
            !directSupersededMatch &&
            source !== null &&
            (vault.readStreamConflict(source.streamId)?.alternatives ?? []).some((alt) => {
              const payload = alt.content.payload;
              if (!payload || typeof payload !== "object" || !("entity" in payload)) return false;
              const decoded = Schema.decodeUnknownResult(
                clinicalRecordDefinitions.patientDocument.schema,
              )(payload.entity);
              return (
                decoded._tag === "Success" &&
                decoded.success.historicalExternalPdf?.supersededBy?.documentId === document.id &&
                decoded.success.historicalExternalPdf.supersededBy.toPatientId ===
                  document.patientId
              );
            });
          if (
            !source ||
            source.deleted ||
            source.entity.patientId !== meta.reassociatedFrom.fromPatientId ||
            source.entity.historicalExternalPdf?.sha256 !== meta.sha256 ||
            (!directSupersededMatch && !conflictSupersededMatch)
          )
            throw new AppError("Vínculo de origem da reassociação de PDF histórico inválido.", 400);
        }
        if (meta.supersededBy) {
          const target = getClinicalRecord(vault, "patientDocument", meta.supersededBy.documentId);
          if (
            !target ||
            target.deleted ||
            target.entity.patientId !== meta.supersededBy.toPatientId ||
            target.entity.historicalExternalPdf?.sha256 !== meta.sha256 ||
            target.entity.historicalExternalPdf.reassociatedFrom?.documentId !== document.id ||
            target.entity.historicalExternalPdf.reassociatedFrom.fromPatientId !==
              document.patientId
          )
            throw new AppError(
              "Vínculo de destino da reassociação de PDF histórico inválido.",
              400,
            );
        }
        const bytes = vault.readBlob(document.id);
        try {
          if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-")))
            throw new AppError("PDF histórico externo sem assinatura de cabeçalho %PDF-.", 400);
          validateDocumentPayload({
            mimeType: document.mimeType,
            sizeBytes: document.sizeBytes,
            contentBase64: bytes.toString("base64"),
          });
        } finally {
          bytes.fill(0);
        }
        return;
      }
      if (document.audioArchive || document.archiveGovernance)
        throw new AppError("Metadados de áudio inesperados.", 400);
      const bytes = vault.readBlob(document.id);
      try {
        validateDocumentPayload({
          mimeType: document.mimeType,
          sizeBytes: document.sizeBytes,
          contentBase64: bytes.toString("base64"),
        });
      } finally {
        bytes.fill(0);
      }
    }
  };
}

export class OpenEncounterConflict extends AppError {
  constructor() {
    super(
      "Há dois atendimentos em andamento para o mesmo paciente. Revise os atendimentos nos dois dispositivos. Conclua um deles e repita a prévia. Se concluir na origem, exporte o delta incluindo a conclusão.",
      409,
    );
  }
}

export function validateDeltaGraph(vault: Vault): void {
  validateNativeGraph(vault);
  const activePatients = new Set<string>();
  for (const { entity } of listClinicalRecords(vault, "consultation")) {
    if (entity.status !== "in_progress") continue;
    if (activePatients.has(entity.patientId)) throw new OpenEncounterConflict();
    activePatients.add(entity.patientId);
  }
}
