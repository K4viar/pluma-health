import { Schema } from "effect";
import { clinicalRecordDefinitions, ClinicalRecordKindSchema } from "@pluma/clinical-facts/record";
import type { ClinicalRecord } from "@pluma/clinical-facts/record";
import { decodeClinicalRecord, getClinicalRecord, listClinicalRecords } from "./record";
import { readNativePatient } from "./patient";
import { nativeVaultReducer } from "./system-audit";
import type { Vault } from "@pluma/vault-store";
import { AppError } from "@pluma/shared/errors";
import { validateDocumentPayload } from "@pluma/clinical-domain/payload";

import { verifyAssistantAppendBlob } from "./assistant-history";

export const nativeGraphPolicy = "pluma/native-graph/v5";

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
