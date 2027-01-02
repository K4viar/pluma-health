import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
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
import { vaultAccessId } from "../services/encounter-identity";
import { projectAppointmentForActor } from "./agenda";
import { examTrackingPending } from "./exam-order-tracking";

export interface AuditScanLimits {
  readonly maxCsvRows?: number;
  readonly maxScanFacts?: number;
  readonly cursorTtlMs?: number;
}

const readAuditEventTypes = new Set([
  "ClinicalDataAccessed.v1",
  "RecordAccessed.v1",
  "PatientSearchPerformed.v1",
  "JobProgressed.v1",
]);
const defaultMaxAuditCsvRows = 10_000;
const defaultMaxAuditScanFacts = 25_000;
const defaultAuditCursorTtlMs = 15 * 60_000;
const auditTokenSecret = randomBytes(32);

type AuditTokenKind = "s" | "c";

interface AuditTokenBinding {
  readonly vaultId: string;
  readonly vaultAccess: string;
  readonly sessionId: string;
  readonly actorUserId: string;
  readonly actorRole: string;
  readonly filterHash: string;
  readonly cutHeadHash: string;
}

interface ParsedAuditToken {
  readonly kind: AuditTokenKind;
  readonly cutSeq: number;
  readonly beforeSeq: number;
  readonly expMs: number;
  readonly sig: string;
}

function hashAuditFilters(filters: {
  readonly patientId: string | null;
  readonly actorUserId: string | null;
  readonly type: string | null;
  readonly entityType: string | null;
  readonly search: string;
  readonly excludeReads: boolean;
  readonly from: string | null;
  readonly to: string | null;
}): string {
  return createHash("sha256").update(JSON.stringify(filters), "utf8").digest("base64url");
}

function computeAuditTokenMac(
  kind: AuditTokenKind,
  cutSeq: number,
  beforeSeq: number,
  expMs: number,
  binding: AuditTokenBinding,
): string {
  return createHmac("sha256", auditTokenSecret)
    .update(
      JSON.stringify([
        "pluma-audit-cut/v1",
        kind,
        cutSeq,
        beforeSeq,
        expMs,
        binding.vaultId,
        binding.vaultAccess,
        binding.sessionId,
        binding.actorUserId,
        binding.actorRole,
        binding.filterHash,
        binding.cutHeadHash,
      ]),
      "utf8",
    )
    .digest("base64url");
}

function signAuditToken(
  kind: AuditTokenKind,
  cutSeq: number,
  beforeSeq: number,
  expMs: number,
  binding: AuditTokenBinding,
): string {
  const sig = computeAuditTokenMac(kind, cutSeq, beforeSeq, expMs, binding);
  return `v1.${kind}.${cutSeq}.${beforeSeq}.${expMs}.${sig}`;
}

function parseAuditToken(raw: string): ParsedAuditToken {
  const parts = raw.split(".");
  if (parts.length !== 6 || parts[0] !== "v1") {
    throw new AppError("Cursor de auditoria inválido.", 400);
  }
  const [, kind, cutStr, beforeStr, expStr, sig] = parts;
  if (
    (kind !== "s" && kind !== "c") ||
    !/^\d+$/u.test(cutStr ?? "") ||
    !/^\d+$/u.test(beforeStr ?? "") ||
    !/^\d+$/u.test(expStr ?? "") ||
    !/^[A-Za-z0-9_-]{43}$/u.test(sig ?? "")
  ) {
    throw new AppError("Cursor de auditoria inválido.", 400);
  }
  const cutSeq = Number(cutStr);
  const beforeSeq = Number(beforeStr);
  const expMs = Number(expStr);
  if (
    !Number.isSafeInteger(cutSeq) ||
    !Number.isSafeInteger(beforeSeq) ||
    !Number.isSafeInteger(expMs) ||
    cutSeq < 0 ||
    beforeSeq < 0 ||
    beforeSeq > cutSeq + 1
  ) {
    throw new AppError("Cursor de auditoria inválido.", 400);
  }
  return { kind, cutSeq, beforeSeq, expMs, sig: sig! };
}

function verifyAuditTokenSignature(
  parsed: ParsedAuditToken,
  binding: AuditTokenBinding,
  nowMs: number,
): void {
  if (nowMs > parsed.expMs) {
    throw new AppError("O recorte de auditoria expirou. Recarregue a consulta.", 409);
  }
  const expected = computeAuditTokenMac(
    parsed.kind,
    parsed.cutSeq,
    parsed.beforeSeq,
    parsed.expMs,
    binding,
  );
  const expectedBuf = Buffer.from(expected, "ascii");
  const actualBuf = Buffer.from(parsed.sig, "ascii");
  if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
    throw new AppError(
      "O recorte de auditoria não é válido para esta sessão, papel, filtros ou estado do cofre. Recarregue a consulta.",
      409,
    );
  }
}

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
  constructor(
    private readonly context: ClinicalContext,
    private readonly sessionId?: string,
    private readonly auditLimits?: AuditScanLimits,
  ) {}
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
        todayAppointments: appointments.map((appointment) =>
          projectAppointmentForActor(appointment, this.context.actor.role),
        ),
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
    options: {
      unbounded?: boolean;
      maxRows?: number;
      mode?: "page" | "csv";
    } = {},
  ) {
    if (!roleHasPermission(this.context.actor.role, "audit:read"))
      throw new AppError("Permissão insuficiente.", 403);
    const query = Schema.decodeUnknownSync(auditEventListQuerySchema)(input);
    const excludeReads = query.excludeReads === true || query.excludeReads === "true";
    const searchTerm = query.search ? normalizeAuditSearch(query.search.trim()) : "";
    const fromMs = query.from ? Date.parse(query.from) : null;
    const toMs = query.to ? Date.parse(query.to) : null;
    const filterHash = hashAuditFilters({
      patientId: query.patientId ?? null,
      actorUserId: query.actorUserId ?? null,
      type: query.type ?? null,
      entityType: query.entityType ?? null,
      search: searchTerm,
      excludeReads,
      from: query.from ?? null,
      to: query.to ?? null,
    });
    const nowMs = Date.now();
    const cursorTtlMs = this.auditLimits?.cursorTtlMs ?? defaultAuditCursorTtlMs;
    const maxScanFacts = options.unbounded
      ? Infinity
      : (this.auditLimits?.maxScanFacts ?? defaultMaxAuditScanFacts);
    const maxRows = options.unbounded ? Infinity : (options.maxRows ?? query.limit);
    const baseBinding = {
      vaultId: this.context.vault.vaultId,
      vaultAccess: vaultAccessId(this.context.vault),
      sessionId: this.sessionId ?? "",
      actorUserId: this.context.actor.id,
      actorRole: this.context.actor.role,
      filterHash,
    };

    const verifyToken = (raw: string, expectedKind?: AuditTokenKind) => {
      const parsed = parseAuditToken(raw);
      if (expectedKind && parsed.kind !== expectedKind) {
        throw new AppError("Cursor de auditoria inválido.", 400);
      }
      const cutHeadHash =
        parsed.cutSeq === 0 ? "" : this.context.vault.factContentHashAt(parsed.cutSeq);
      if (parsed.cutSeq > 0 && cutHeadHash === null) {
        throw new AppError(
          "O recorte de auditoria não corresponde mais ao estado atual do cofre. Recarregue a consulta.",
          409,
        );
      }
      verifyAuditTokenSignature(parsed, { ...baseBinding, cutHeadHash: cutHeadHash ?? "" }, nowMs);
      return { parsed, cutHeadHash: cutHeadHash ?? "" };
    };

    let cutSeq: number;
    let cutHeadHash: string;
    let expMs: number;
    let throughSeq: number;

    if (query.cursor || query.snapshot) {
      const verifiedSnapshot = query.snapshot ? verifyToken(query.snapshot, "s") : null;
      const verifiedCursor = query.cursor
        ? verifyToken(query.cursor, options.mode === "csv" ? undefined : "c")
        : null;
      if (
        verifiedSnapshot &&
        verifiedCursor &&
        verifiedSnapshot.parsed.cutSeq !== verifiedCursor.parsed.cutSeq
      ) {
        throw new AppError("Cursor e recorte de auditoria inconsistentes.", 400);
      }
      const anchor = verifiedCursor ?? verifiedSnapshot!;
      cutSeq = anchor.parsed.cutSeq;
      cutHeadHash = anchor.cutHeadHash;
      expMs = anchor.parsed.expMs;
      throughSeq =
        options.mode === "csv"
          ? cutSeq
          : verifiedCursor
            ? Math.min(cutSeq, Math.max(0, verifiedCursor.parsed.beforeSeq - 1))
            : cutSeq;
    } else {
      const latest = this.context.vault.latestFactAnchor();
      cutSeq = latest.globalSeq;
      cutHeadHash = latest.contentHash ?? "";
      expMs = nowMs + cursorTtlMs;
      throughSeq = cutSeq;
    }

    const fullBinding: AuditTokenBinding = { ...baseBinding, cutHeadHash };
    const result: AuditEvent[] = [];
    let lastReturnedGlobalSeq: number | null = null;
    let hasMore = false;
    let scannedFacts = 0;
    this.context.vault.visitFacts(
      (fact, proof) => {
        scannedFacts++;
        if (scannedFacts > maxScanFacts) {
          throw new AppError(
            "A consulta excedeu o limite de varredura de auditoria. Aplique filtros mais específicos.",
            options.mode === "csv" ? 413 : 422,
          );
        }
        if (excludeReads && readAuditEventTypes.has(fact.content.type)) return true;
        const publicType = publicAuditType(fact.content.type);
        if (excludeReads && readAuditEventTypes.has(publicType)) return true;
        if (query.type && publicType !== query.type && fact.content.type !== query.type)
          return true;
        const recordedMs = Date.parse(fact.content.recordedAt);
        if (fromMs !== null && recordedMs < fromMs) return true;
        if (toMs !== null && recordedMs > toMs) return true;
        const actorUserId = fact.content.actorId === "system:vault" ? null : fact.content.actorId;
        if (query.actorUserId && actorUserId !== query.actorUserId) return true;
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
        if (query.patientId && patientId !== query.patientId) return true;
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
        lastReturnedGlobalSeq = proof.globalSeq;
        return true;
      },
      "newest",
      0,
      throughSeq,
    );
    const snapshot = signAuditToken("s", cutSeq, cutSeq + 1, expMs, fullBinding);
    const nextCursor =
      hasMore && lastReturnedGlobalSeq !== null
        ? signAuditToken("c", cutSeq, lastReturnedGlobalSeq, expMs, fullBinding)
        : null;
    return { auditEvents: result, nextCursor, hasMore, snapshot };
  }
  audit(input: unknown, unbounded = false): AuditEvent[] {
    return this.scanAudit(input, { unbounded }).auditEvents;
  }
  auditPage(input: unknown) {
    return Schema.decodeUnknownSync(auditEventListOutputSchema)(
      this.scanAudit(input, { mode: "page" }),
    );
  }
  auditCsv(input: unknown): { csv: string; snapshot: string } {
    const maxCsvRows = this.auditLimits?.maxCsvRows ?? defaultMaxAuditCsvRows;
    const { auditEvents, hasMore, snapshot } = this.scanAudit(input, {
      maxRows: maxCsvRows,
      mode: "csv",
    });
    if (hasMore) {
      throw new AppError(
        `A exportação excede o limite de ${maxCsvRows} registros por arquivo CSV. Aplique filtros de período ou tipo para reduzir o volume.`,
        413,
      );
    }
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
    return { csv, snapshot };
  }
}
