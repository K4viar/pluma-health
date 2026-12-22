import { auditEventSchema, auditEventListQuerySchema } from "@pluma/contracts/audit";
import type { AuditEvent, AuditEntityType } from "@pluma/contracts/audit";
import {
  appSettingsSchema,
  updateSettingsInputSchema,
  unsignedDocumentFooter,
} from "@pluma/contracts/settings";
import { dashboardOutputSchema } from "@pluma/contracts/dashboard";
import { type Appointment, appointmentWindowSchema } from "@pluma/contracts/appointment";
import { consultationTemplateSchema } from "@pluma/contracts/clinical-summary";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { readClinicalRecordPayload, isClinicalRecordType } from "@pluma/clinical-facts/record";
import { decodeSystemEvent } from "@pluma/clinical-facts/system-audit";
import { searchNativePatients } from "@pluma/projections/patient";
import { AppError } from "@pluma/shared/errors";
import type { JsonValue } from "@pluma/contracts/shared";
import type { ClinicalContext } from "./context";
import { isNativeJobType } from "@pluma/clinical-facts/jobs";
import { NativeJobEventSchema } from "@pluma/contracts/vault-jobs";
import { Schema } from "effect";
import { isNativePairingType } from "@pluma/clinical-facts/pairing";
import { NativePairingEventSchema } from "@pluma/contracts/native-pairing";
import { StreamResolutionType } from "@pluma/vault-store";

const legacyAuditTypes: Record<string, string> = {
  PatientRegistered: "patient.created",
  PatientDemographicsCorrected: "patient.updated",
  RecordAccessed: "RecordAccessed.v1",
  AppointmentScheduled: "appointment.created",
  AppointmentUpdated: "appointment.updated",
  AppointmentStarted: "appointment.started",
  ConsultationStarted: "consultation.started",
  ConsultationUpdated: "consultation.updated",
  ConsultationCompleted: "consultation.completed",
  ConsultationReopened: "consultation.reopened",
  ClinicalSummaryUpdated: "clinicalSummary.updated",
  VitalSignsRecorded: "vitalSigns.created",
  PatientSafetyEntryAdded: "patientSafety.created",
  PatientSafetyEntryUpdated: "patientSafety.updated",
  PrescriptionCreated: "prescription.created",
  PrescriptionUpdated: "prescription.updated",
  PrescriptionReviewed: "prescription.updated",
  ExamRequestCreated: "examRequest.created",
  ExamRequestUpdated: "examRequest.updated",
  ExamRequestReviewed: "examRequest.updated",
  PatientDocumentArchived: "patientDocument.created",
  MedicalCertificateCreated: "certificate.created",
  MedicalCertificateUpdated: "certificate.updated",
  MedicalCertificateReviewed: "certificate.updated",
  SettingsUpdated: "settings.changed",
  UserCreated: "user.created",
  UserRoleChanged: "user.updated",
  UserProfileChanged: "user.updated",
  PasswordCredentialChanged: "user.passwordReset",
  SessionStarted: "auth.login",
  SessionRevoked: "session.revoked",
  StreamResolved: "clinicalRevision.created",
};
function publicAuditType(type: string): string {
  return legacyAuditTypes[type.split(".")[0]!] ?? type;
}
export class NativeAdministration {
  constructor(private readonly context: ClinicalContext) {}
  settings() {
    if (!roleHasPermission(this.context.actor.role, "settings:read"))
      throw new AppError("Permissão insuficiente.", 403);
    return (
      this.context.find("settings", this.context.vault.vaultId)?.entity ??
      Schema.decodeUnknownSync(appSettingsSchema)({
        clinicName: "Clínica Pluma Health",
        physicianName: "",
        crmUf: "",
        clinicAddress: "",
        clinicPhone: "",
        documentFooter: unsignedDocumentFooter,
      })
    );
  }
  saveSettings(input: unknown) {
    this.context.writePermission("settings");
    const data = Schema.decodeUnknownSync(updateSettingsInputSchema)(input),
      current = this.settings();
    const patch = Object.fromEntries(
      Object.entries(data).filter(([, value]) => value !== undefined),
    );
    if (!Object.keys(patch).length) return current;
    return this.context.save(
      "settings",
      this.context.vault.vaultId,
      Schema.decodeUnknownSync(appSettingsSchema)({ ...current, ...patch }),
      data,
      { reason: "Configuração dos documentos atualizada" },
    );
  }
  dashboard(input: unknown) {
    const { startsFrom, startsBefore } = Schema.decodeUnknownSync(appointmentWindowSchema)(input);
    const patients = searchNativePatients(this.context.vault, { limit: 5, offset: 0 });
    const now = new Date(),
      start = new Date(now.getFullYear(), now.getMonth(), now.getDate()),
      end = new Date(start);
    end.setDate(end.getDate() + 1);
    const since = startsFrom ? Date.parse(startsFrom) : start.getTime();
    const until = startsBefore ? Date.parse(startsBefore) : end.getTime();
    const matches: { appointment: Appointment; timestamp: number }[] = [];
    for (const { entity: appointment } of this.context.list("appointment")) {
      const timestamp = Date.parse(appointment.startsAt);
      if (timestamp >= since && timestamp < until) matches.push({ appointment, timestamp });
    }
    matches.sort((a, b) => a.timestamp - b.timestamp);
    const appointments = matches.map(({ appointment }) => appointment);
    return Schema.decodeUnknownSync(dashboardOutputSchema)({
      stats: {
        totalPatients: patients.total,
        totalConsultations: this.context.list("consultation").length,
        totalPrescriptions: this.context.vault.countExact(
          "clinical-record-kind/v1",
          "prescription",
        ),
        totalExamRequests: this.context.vault.countExact("clinical-record-kind/v1", "examRequest"),
        totalMedicalCertificates: this.context.vault.countExact(
          "clinical-record-kind/v1",
          "medicalCertificate",
        ),
        todayAppointments: appointments.length,
      },
      todayAppointments: appointments,
      recentPatients: patients.patients,
    });
  }
  templates() {
    let createdAt = this.context.now();
    this.context.vault.visitFacts((fact) => {
      createdAt = fact.content.recordedAt;
      return false;
    });
    const headings = [
      {
        id: "11111111-1111-4111-8111-111111111111",
        title: "Retorno - Clínica Médica",
        labels: [
          "Queixa principal",
          "HDA / evolução",
          "Exame físico",
          "Hipóteses diagnósticas",
          "Conduta",
        ],
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        title: "Primeira consulta - Clínica Médica",
        labels: [
          "Motivo da consulta",
          "História clínica",
          "Antecedentes / medicamentos / alergias",
          "Exame físico",
          "Avaliação e plano",
        ],
      },
    ];
    return headings.map((template) =>
      Schema.decodeUnknownSync(consultationTemplateSchema)({
        id: template.id,
        title: template.title,
        createdAt,
        contentJson: {
          type: "doc",
          content: template.labels.flatMap((text) => [
            { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text }] },
            { type: "paragraph" },
          ]),
        },
      }),
    );
  }
  audit(input: unknown, unbounded = false) {
    if (!roleHasPermission(this.context.actor.role, "audit:read"))
      throw new AppError("Permissão insuficiente.", 403);
    const query = Schema.decodeUnknownSync(auditEventListQuerySchema)(input),
      result: AuditEvent[] = [];
    this.context.vault.visitFacts(
      (fact, proof) => {
        let entityType: AuditEntityType = "vault",
          entityId = fact.header.vaultId,
          patientId: string | null = null,
          consultationId: string | null = null;
        let metadata: Record<string, JsonValue> = {};
        if (isNativePairingType(fact.content.type)) {
          const payload = fact.content.payload;
          if (!payload || typeof payload !== "object" || Array.isArray(payload))
            throw new AppError("Auditoria inválida.", 503);
          const event = Schema.decodeUnknownSync(NativePairingEventSchema)({
            type: fact.content.type,
            ...payload,
          });
          entityType = "pairingToken";
          entityId = event.data.token.id;
          metadata = { tokenId: event.data.token.id, expiresAt: event.data.token.expiresAt };
        } else if (isNativeJobType(fact.content.type)) {
          const payload = fact.content.payload;
          if (!payload || typeof payload !== "object" || Array.isArray(payload))
            throw new AppError("Auditoria inválida.", 503);
          const event = Schema.decodeUnknownSync(NativeJobEventSchema)({
            type: fact.content.type,
            ...payload,
          });
          entityType = "settings";
          entityId = event.data.job.id;
          metadata = {
            jobId: event.data.job.id,
            jobType: event.data.job.type,
            status: event.data.job.status,
          };
        } else if (fact.content.type === StreamResolutionType) {
          entityType = "clinicalRevision";
          entityId = fact.header.streamId;
          patientId = fact.header.scopeId === fact.header.vaultId ? null : fact.header.scopeId;
          metadata = {
            selectedHead: fact.header.previousStreamHash ?? null,
            otherReviewedHeads: [...(fact.header.mergeParents ?? [])],
          };
        } else if (isClinicalRecordType(fact.content.type)) {
          const record = readClinicalRecordPayload(fact.content.payload);
          entityType =
            record.kind === "backupPolicy" || record.kind === "aiSettings"
              ? "settings"
              : record.kind === "patientSafety"
                ? "patientSafetyEntry"
                : record.kind === "encounterDraft" || record.kind === "clinicalFormDraft"
                  ? "draft"
                  : record.kind;
          entityId = record.entityId;
          patientId = "patientId" in record.entity ? record.entity.patientId : null;
          consultationId =
            record.kind === "consultation"
              ? entityId
              : "consultationId" in record.entity
                ? record.entity.consultationId
                : null;
          metadata = { reason: record.reason, supersedes: record.supersedes?.factId ?? null };
        } else if (
          ["PatientRegistered.v1", "PatientDemographicsCorrected.v1", "RecordAccessed.v1"].includes(
            fact.content.type,
          )
        ) {
          entityType = "patient";
          entityId = fact.header.scopeId;
          patientId = fact.header.scopeId;
        } else {
          const payload = fact.content.payload;
          if (!payload || typeof payload !== "object" || Array.isArray(payload))
            throw new AppError("Auditoria inválida.", 503);
          const event = decodeSystemEvent({
            type: fact.content.type,
            actor: payload.actor,
            data: payload.data,
          });
          metadata =
            event.type === "NativeArtifactPublished.v1"
              ? {
                  artifactId: event.data.artifactId,
                  fileName: event.data.fileName,
                  sha256: event.data.sha256,
                }
              : event.type === "NativeArtifactReplicated.v1" ||
                  event.type === "NativeArtifactReplicationRequested.v1"
                ? { artifactId: event.data.artifactId, sha256: event.data.sha256 }
                : event.type === "ArchiveTimestampVerified.v1"
                  ? {
                      generatedAt: event.data.generatedAt,
                      signerSha256: event.data.signerSha256,
                      policy: event.data.policy,
                      throughGlobalSeq: event.data.checkpoint.throughGlobalSeq,
                    }
                  : { ...event.data };
          if ("patientId" in event.data) {
            patientId = event.data.patientId;
            entityType = "patient";
            entityId = patientId;
          }
          if ("sessionId" in event.data) {
            entityType = "session";
            entityId = event.data.sessionId;
          } else if ("accountId" in event.data) {
            entityType = "credential";
            entityId = event.data.accountId;
          } else if ("verificationId" in event.data) {
            entityType = "verification";
            entityId = event.data.verificationId;
          } else if ("userId" in event.data) {
            entityType = "user";
            entityId = event.data.userId;
          }
        }
        const entry = Schema.decodeUnknownSync(auditEventSchema)({
          id: fact.header.factId,
          type: publicAuditType(fact.content.type),
          actorUserId: fact.content.actorId === "system:vault" ? null : fact.content.actorId,
          patientId,
          consultationId,
          entityType,
          entityId,
          metadata: {
            ...metadata,
            nativeType: fact.content.type,
            signature: proof.signature,
            signerPublicKey: proof.publicKey,
            deviceSequence: fact.header.deviceSeq,
            deviceId: fact.header.deviceId,
          },
          previousHash: fact.header.previousDeviceHash ?? "",
          hash: fact.contentHash,
          createdAt: fact.content.recordedAt,
        });
        if (
          (!query.patientId || entry.patientId === query.patientId) &&
          (!query.actorUserId || entry.actorUserId === query.actorUserId) &&
          (!query.type || entry.type === query.type || fact.content.type === query.type) &&
          (!query.from || entry.createdAt >= query.from) &&
          (!query.to || entry.createdAt <= query.to)
        ) {
          result.push(entry);
          if (!unbounded && result.length === query.limit) return false;
        }
        return true;
      },
      "newest",
      0,
      query.patientId,
    );
    return result;
  }
}
