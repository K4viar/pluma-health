import { calendarDayWindow, localCalendarDay } from "@pluma/shared/agenda-calendar";
import {
  auditEventSchema,
  auditEventListOutputSchema,
  auditEventListQuerySchema,
} from "@pluma/contracts/audit";
import type { AuditEvent, AuditEntityType } from "@pluma/contracts/audit";
import { auditTypeLabel } from "@pluma/shared/audit-labels";
import { formatCsvDocument } from "@pluma/shared/csv";
import { foldPtBr } from "@pluma/shared/text";
import {
  appSettingsSchema,
  updateSettingsInputSchema,
  unsignedDocumentFooter,
} from "@pluma/contracts/settings";
import {
  dashboardOutputSchema,
  dashboardQuerySchema,
  dashboardQueueOutputSchema,
} from "@pluma/contracts/dashboard";
import type { Appointment } from "@pluma/contracts/appointment";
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
import { examTrackingPending } from "./exam-order-tracking";

const readAuditEventTypes = new Set([
  "ClinicalDataAccessed.v1",
  "RecordAccessed.v1",
  "PatientSearchPerformed.v1",
  "JobProgressed.v1",
]);
const maxAuditCsvRows = 10_000;

const normalizeAuditSearch = foldPtBr;

const auditEntityLabels: Partial<Record<AuditEvent["entityType"], string>> = {
  user: "usuário",
  patient: "paciente",
  consultation: "consulta",
  encounterDocument: "documento de atendimento",
  letterhead: "papel timbrado",
  documentTemplate: "modelo de documento",
  savedPrompt: "prompt salvo",
  assistantMemory: "memória do assistente",
  knowledgeDocument: "base de conhecimento",
  clinicalLibraryReview: "revisão clínica",
  assistantThread: "conversa do assistente",
  clinicService: "serviço",
  clinicLocation: "local",
  scheduleAvailability: "disponibilidade",
  scheduleBlock: "bloqueio de agenda",
  holidayPreference: "feriados",
  waitlistEntry: "lista de espera",
  patientGroup: "grupo de pacientes",
  patientExtended: "cadastro ampliado",
  pendingItem: "pendência",
  notificationAlert: "notificação",
  notificationPreferences: "preferências de notificação",
  apiKey: "chave de API",
  mcpServer: "servidor MCP",
  googleCalendarBinding: "Google Agenda",
  prescription: "receita",
  examRequest: "pedido de exame",
  examOrderItem: "item de exame",
  patientDocument: "anexo do paciente",
  patientSafetyEntry: "segurança clínica",
  medicalCertificate: "atestado",
  clinicalRevision: "revisão clínica",
  pairingToken: "pareamento",
  appointment: "agendamento",
  clinicalSummary: "resumo clínico",
  vitalSigns: "sinais vitais",
  labResult: "resultado laboratorial",
  acceptedScore: "escore clínico aceito",
  scribeGeneration: "proposta do Scribe",
  scribeDecision: "revisão de uso do Scribe",
  transcriptFinal: "transcrição",
  settings: "configurações",
  session: "sessão",
  vault: "cofre",
  credential: "credencial",
  verification: "verificação",
  draft: "rascunho",
};

function matchesAuditSearch(entry: AuditEvent, nativeType: string, search: string): boolean {
  return [
    auditTypeLabel(entry.type),
    auditTypeLabel(nativeType),
    entry.type,
    nativeType,
    entry.entityType,
    auditEntityLabels[entry.entityType] ?? "",
    entry.entityId,
    entry.actorUserId ?? "",
    ...Object.values(entry.metadata).map((value) => JSON.stringify(value)),
  ].some((value) => normalizeAuditSearch(value).includes(search));
}

function formatAuditCsvDate(date: string): string {
  return new Date(date).toLocaleString("pt-BR");
}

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
  VitalSignsCorrected: "vitalSigns.corrected",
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
    const { startsFrom, startsBefore, view } =
      Schema.decodeUnknownSync(dashboardQuerySchema)(input);
    const canReadRecords = roleHasPermission(this.context.actor.role, "records:read");
    if (view !== "queue" && !canReadRecords) throw new AppError("Permissão insuficiente.", 403);
    if (view === "queue" && !roleHasPermission(this.context.actor.role, "schedule:read"))
      throw new AppError("Permissão insuficiente.", 403);
    const nowMs = Date.now();
    const window = calendarDayWindow(localCalendarDay(new Date(nowMs)));
    const since = Date.parse(startsFrom ?? window.startsFrom);
    const until = Date.parse(startsBefore ?? window.startsBefore);
    const allAppointments = this.context.list("appointment").map(({ entity }) => entity);
    const matches: { appointment: Appointment; timestamp: number }[] = [];
    for (const appointment of allAppointments) {
      const timestamp = Date.parse(appointment.startsAt);
      if (timestamp >= since && timestamp < until) matches.push({ appointment, timestamp });
    }
    matches.sort((a, b) => a.timestamp - b.timestamp);
    const appointments = matches.map(({ appointment }) => appointment);
    if (!canReadRecords) {
      return Schema.decodeUnknownSync(dashboardQueueOutputSchema)({
        todayAppointments: appointments,
      });
    }
    const archivedPatients = new Set(
      this.context
        .list("patientExtended")
        .filter(({ entity }) => Boolean(entity.archivedAt))
        .map(({ entity }) => entity.patientId),
    );
    const isActivePatient = (patientId: string | null | undefined) =>
      !patientId || !archivedPatients.has(patientId);
    const activeConsultations = this.context
      .list("consultation")
      .filter(({ entity }) => isActivePatient(entity.patientId));
    const activeConsultationIds = new Set(activeConsultations.map(({ entity }) => entity.id));
    const openEncounters = activeConsultations.filter(
      ({ entity }) => entity.status === "in_progress",
    ).length;
    const deliverable = (entity: {
      patientId: string;
      deliveredAt?: string | null | undefined;
      issue?: { mode: string } | undefined;
    }) =>
      isActivePatient(entity.patientId) &&
      entity.issue?.mode !== "clinical_record" &&
      !entity.deliveredAt;
    const undeliveredDocuments =
      this.context.list("prescription").filter(({ entity }) => deliverable(entity)).length +
      this.context.list("examRequest").filter(({ entity }) => deliverable(entity)).length +
      this.context.list("medicalCertificate").filter(({ entity }) => deliverable(entity)).length +
      this.context
        .list("encounterDocument")
        .filter(
          ({ entity }) =>
            deliverable(entity) &&
            activeConsultationIds.has(entity.consultationId) &&
            Boolean(entity.certification),
        ).length;
    const pendingExams = examTrackingPending(this.context).filter(
      (item) => item.status === "open" && isActivePatient(item.patientId),
    ).length;
    const openPendingItems = this.context
      .list("pendingItem")
      .filter(({ entity }) => entity.status === "open" && isActivePatient(entity.patientId)).length;
    const futureReturnAppointments = allAppointments.filter(
      (appointment) =>
        appointment.status === "scheduled" &&
        Date.parse(appointment.startsAt) >= nowMs &&
        /\bretorno\b/iu.test(appointment.reason),
    ).length;
    const worklist = {
      openEncounters,
      undeliveredDocuments,
      pendingExams,
      pendingReturns: openPendingItems + futureReturnAppointments,
    };
    if (view === "queue")
      return Schema.decodeUnknownSync(dashboardQueueOutputSchema)({
        todayAppointments: appointments,
        worklist,
      });
    const patients = searchNativePatients(this.context.vault, { limit: 5, offset: 0 });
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
      worklist,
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
  private scanAudit(
    input: unknown,
    options: { unbounded?: boolean; maxRows?: number; ignoreCursor?: boolean } = {},
  ) {
    if (!roleHasPermission(this.context.actor.role, "audit:read"))
      throw new AppError("Permissão insuficiente.", 403);
    const query = Schema.decodeUnknownSync(auditEventListQuerySchema)(input);
    const excludeReads = query.excludeReads === true || query.excludeReads === "true";
    const searchTerm = query.search ? normalizeAuditSearch(query.search.trim()) : "";
    const fromMs = query.from ? Date.parse(query.from) : null;
    const toMs = query.to ? Date.parse(query.to) : null;
    const cursor = options.ignoreCursor ? undefined : query.cursor;
    const maxRows = options.unbounded ? Infinity : (options.maxRows ?? query.limit);
    let seenCursor = !cursor;
    const result: AuditEvent[] = [];
    let hasMore = false;
    this.context.vault.visitFacts((fact, proof) => {
      if (!seenCursor) {
        if (fact.header.factId === cursor) seenCursor = true;
        return true;
      }
      if (excludeReads && readAuditEventTypes.has(fact.content.type)) return true;
      const publicType = publicAuditType(fact.content.type);
      if (excludeReads && readAuditEventTypes.has(publicType)) return true;
      if (query.type && publicType !== query.type && fact.content.type !== query.type) return true;
      const recordedMs = Date.parse(fact.content.recordedAt);
      if (fromMs !== null && recordedMs < fromMs) return true;
      if (toMs !== null && recordedMs > toMs) return true;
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
      const actorUserId = fact.content.actorId === "system:vault" ? null : fact.content.actorId;
      if (query.patientId && patientId !== query.patientId) return true;
      if (query.actorUserId && actorUserId !== query.actorUserId) return true;
      if (query.entityType && entityType !== query.entityType) return true;
      const entry = Schema.decodeUnknownSync(auditEventSchema)({
        id: fact.header.factId,
        type: publicType,
        actorUserId,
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
      if (searchTerm && !matchesAuditSearch(entry, fact.content.type, searchTerm)) return true;
      if (Number.isFinite(maxRows) && result.length === maxRows) {
        hasMore = true;
        return false;
      }
      result.push(entry);
      return true;
    }, "newest");
    const nextCursor = hasMore ? (result.at(-1)?.id ?? null) : null;
    return { auditEvents: result, nextCursor, hasMore };
  }
  audit(input: unknown, unbounded = false): AuditEvent[] {
    return this.scanAudit(input, { unbounded }).auditEvents;
  }
  auditPage(input: unknown) {
    return Schema.decodeUnknownSync(auditEventListOutputSchema)(this.scanAudit(input));
  }
  auditCsv(input: unknown): { csv: string; truncated: boolean } {
    const { auditEvents, hasMore } = this.scanAudit(input, {
      maxRows: maxAuditCsvRows,
      ignoreCursor: true,
    });
    const csv = formatCsvDocument(
      ["Data/Hora", "Ação", "Tipo", "Registro", "Usuário"],
      auditEvents.map((event) => [
        formatAuditCsvDate(event.createdAt),
        auditTypeLabel(event.type),
        event.entityType,
        event.entityId,
        event.actorUserId ?? "",
      ]),
    );
    return { csv, truncated: hasMore };
  }
}
