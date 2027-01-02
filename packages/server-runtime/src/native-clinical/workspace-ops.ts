import { currentLabTimeline, labReceipt } from "./lab-readers";
import {
  labAvailableAt,
  latestLabsByAnalyte,
  listPatientLabTimeline,
} from "@pluma/projections/longitudinal";
import { labUnitCompatible } from "@pluma/contracts/clinical/lab-measurement";
import type { CarePlanCommand } from "@pluma/contracts/clinical/care-plan";
import { carePlanView, updateCarePlan, requireUnconflicted } from "./care-plan";
import { buildReturnReview } from "./return-review";
import { examTrackingPending } from "./exam-order-tracking";
import { createHash, randomBytes } from "node:crypto";
import { Record as EffectRecord, Schema } from "effect";
import type { ClinicalRecord, ClinicalEntity } from "@pluma/clinical-facts/record";
import { prepareSystemAudit } from "@pluma/clinical-facts/system-audit";
import { NativePatientSchema } from "@pluma/contracts/native-patient";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { foldPtBr } from "@pluma/shared/text";
import type {
  ApiKeyRecord,
  CreateApiKeyInput,
  CreateMcpServerInput,
  CreatePatientGroupInput,
  CreatePendingItemInput,
  McpServerConfig,
  NotificationAlert,
  NotificationPreferences,
  PatientExtendedProfile,
  PendingItem,
  TrashEntityType,
  TrashItemSummary,
  UpsertPatientExtendedProfileInput,
} from "@pluma/contracts/clinical/workspace-ops";
import { readNativePatient, projectionKindNamespace } from "@pluma/projections/patient";
import {
  listClinicalRecords,
  listClinicalRecordsIncludingDeleted,
} from "@pluma/projections/record";
import { nativeSystemAuditReducer } from "@pluma/projections/system-audit";
import { AppError } from "@pluma/shared/errors";
import { newId } from "@pluma/shared/ids";
import { maskCpf } from "@pluma/shared/patient-display";
import type { Vault } from "@pluma/vault-store";
import { readLocalAuthState } from "../auth/local-auth";
import type { ClinicalContext } from "./context";
import { NativeEncounters } from "./encounters";
import { NativeEncounterDocuments } from "./encounter-documents";
import { NativeLibrary } from "./library";

const restoreEvents = {
  consultation: "ConsultationRestored.v1",
  encounterDocument: "EncounterDocumentRestored.v1",
  documentTemplate: "DocumentTemplateRestored.v1",
  savedPrompt: "SavedPromptRestored.v1",
  assistantThread: "AssistantThreadRestored.v1",
  appointment: "AppointmentRestored.v1",
  pendingItem: "PendingItemRestored.v1",
};
type TombstoneKind = keyof typeof restoreEvents;
type MissingField = "birth" | "address" | "phone" | "email";

function addMissingFields(
  totals: Record<MissingField, number>,
  missing: Record<MissingField, boolean>,
) {
  if (missing.birth) totals.birth++;
  if (missing.address) totals.address++;
  if (missing.phone) totals.phone++;
  if (missing.email) totals.email++;
}

const searchable = foldPtBr;

function timeOrder(a: { createdAt: string }, b: { createdAt: string }) {
  return b.createdAt.localeCompare(a.createdAt);
}

const overdueEncounterCutoff = () => Date.now() - 24 * 60 * 60 * 1000;

function overdueEncounterItem(
  entity: ClinicalEntity<"consultation">,
  since: number,
): PendingItem | null {
  if (entity.status !== "in_progress" || !(Date.parse(entity.startedAt) < since)) return null;
  return {
    id: entity.id,
    title: "Atendimento em aberto há mais de 24 horas",
    description: "",
    area: "clinical",
    status: "open",
    priority: "high",
    assigneeUserId: entity.createdByUserId,
    patientId: entity.patientId,
    consultationId: entity.id,
    dueAt: null,
    createdByUserId: entity.createdByUserId,
    createdAt: entity.createdAt,
    updatedAt: entity.updatedAt,
  };
}

function unlinkedAppointmentItem({
  entity,
  actor,
}: ClinicalRecord<"appointment">): PendingItem | null {
  if (entity.status !== "scheduled" || entity.patientId) return null;
  return {
    id: entity.id,
    title: "Agendamento sem paciente vinculado",
    description: entity.patientName,
    area: "schedule",
    status: "open",
    priority: "medium",
    assigneeUserId: entity.clinicianUserId ?? null,
    patientId: null,
    consultationId: null,
    dueAt: entity.startsAt,
    createdByUserId: actor.id,
    createdAt: entity.createdAt,
    updatedAt: entity.updatedAt,
  };
}

function publicKey({ tokenHash: _, ...key }: ApiKeyRecord) {
  return key;
}

function mcpCredentialId(server: Pick<McpServerConfig, "id" | "url">) {
  return server.id + ":" + new URL(server.url).origin;
}

function publicServer({ authHeaderSecret, ...server }: McpServerConfig) {
  return { ...server, hasSecret: Boolean(authHeaderSecret) };
}

export function clinicMcpUrl(value: string): URL {
  try {
    const url = new URL(value);
    if (
      (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password &&
      !url.hash
    )
      return url;
  } catch {
    throw new AppError("Informe uma URL HTTP ou HTTPS válida.", 400);
  }
  throw new AppError("Informe uma URL HTTP ou HTTPS sem credenciais ou fragmento.", 400);
}

export function verifyApiKey(vault: Vault, bearerToken: string) {
  if (!/^ms_live_[a-f0-9]{64}$/u.test(bearerToken)) return null;
  const hash = createHash("sha256").update(bearerToken).digest("hex");
  const record = listClinicalRecords(vault, "apiKey").find(
    ({ entity }) =>
      entity.revokedAt === null && vault.readDeviceCredential("api-key", entity.id) === hash,
  )?.entity;
  if (!record) return null;
  const { state } = readLocalAuthState(vault);
  if (!state.users.some((user) => user.id === record.ownerUserId && user.role === "admin"))
    return null;
  return { keyRecord: publicKey(record), scopes: record.scopes, ownerUserId: record.ownerUserId };
}

const rule = () => ({ onReceive: true, open15m: false, open1h: false });
const decodePatient = Schema.decodeUnknownSync(NativePatientSchema);

export class NativeWorkspaceOps {
  constructor(readonly context: ClinicalContext) {}

  listGroups() {
    if (!roleHasPermission(this.context.actor.role, "records:read"))
      throw new AppError("Permissão insuficiente.", 403);
    return this.context
      .list("patientGroup")
      .map(({ entity }) => entity)
      .toSorted((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  }

  createGroup(input: CreatePatientGroupInput) {
    const patientIds = this.validatePatientIds(input.patientIds);
    const now = this.context.now();
    const id = newId();
    return this.context.save(
      "patientGroup",
      id,
      {
        ...input,
        patientIds,
        id,
        createdAt: now,
        updatedAt: now,
      },
      input,
      { reason: "Grupo de pacientes criado" },
    );
  }

  updateGroup(id: string, patch: Partial<CreatePatientGroupInput>) {
    const previous = this.context.require("patientGroup", id).entity;
    const patientIds = patch.patientIds
      ? this.validatePatientIds(patch.patientIds)
      : previous.patientIds;
    return this.context.save(
      "patientGroup",
      id,
      {
        ...previous,
        ...patch,
        patientIds,
        updatedAt: this.context.now(previous.updatedAt),
      },
      patch,
      { reason: "Grupo de pacientes atualizado" },
    );
  }

  deleteGroup(id: string) {
    const record = this.context.require("patientGroup", id);
    this.context.save(
      "patientGroup",
      id,
      record.entity,
      { id },
      {
        reason: "Grupo de pacientes removido",
        type: "PatientGroupDeleted.v1",
        tombstone: true,
      },
    );
  }

  assignPatientsToGroup(groupId: string, patientIds: string[]) {
    const group = this.context.require("patientGroup", groupId).entity;
    return this.updateGroup(groupId, { patientIds: [...group.patientIds, ...patientIds] });
  }

  removePatientsFromGroup(groupId: string, patientIds: string[]) {
    const group = this.context.require("patientGroup", groupId).entity;
    const removing = new Set(patientIds);
    return this.updateGroup(groupId, {
      patientIds: group.patientIds.filter((id) => !removing.has(id)),
    });
  }

  private validatePatientIds(patientIds: string[]) {
    const unique = [...new Set(patientIds)];
    for (const id of unique) this.context.patient(id);
    return unique;
  }

  getExtendedProfile(patientId: string): PatientExtendedProfile {
    const patient = this.context.patient(patientId);
    return (
      this.context.find("patientExtended", patientId)?.entity ?? {
        id: patientId,
        patientId,
        cns: "",
        maritalStatus: "",
        cep: "",
        additionalPhones: [],
        acquisitionChannel: "",
        acquisitionDetails: "",
        familyHistory: "",
        companions: [],
        vaccines: [],
        careGoals: [],
        consentNotes: "",
        archivedAt: null,
        updatedAt: patient.createdAt,
      }
    );
  }

  carePlan(patientId: string) {
    const record = this.context.find("patientExtended", patientId);
    return carePlanView(
      this.getExtendedProfile(patientId),
      record?.revision.head ?? null,
      Boolean(record && this.context.vault.readStreamConflict(record.streamId)),
    );
  }
  confirmCarePlan(patientId: string, command: CarePlanCommand) {
    return updateCarePlan(this.context, this.getExtendedProfile(patientId), command);
  }
  returnReview(patientId: string, consultationId: string) {
    return buildReturnReview(
      this.context,
      patientId,
      consultationId,
      this.carePlan(patientId),
      this.listPendingItems({ patientId, status: "open" }),
    );
  }
  reviewedExtendedProfile(patientId: string) {
    const record = this.context.find("patientExtended", patientId);
    if (record) requireUnconflicted(this.context, record.streamId);
    return this.getExtendedProfile(patientId);
  }
  upsertExtendedProfile(patientId: string, input: UpsertPatientExtendedProfileInput) {
    const previous = this.getExtendedProfile(patientId);
    this.context.expected(previous.updatedAt, input.expectedUpdatedAt);
    const record = this.context.find("patientExtended", patientId);
    if (record) requireUnconflicted(this.context, record.streamId);
    if (
      input.careGoals &&
      this.context.intent(input.careGoals) !== this.context.intent(previous.careGoals)
    )
      throw new AppError("Confirme a alteração de metas no plano longitudinal.", 409);
    const fields = {
      cns: input.cns ?? previous.cns,
      maritalStatus: input.maritalStatus ?? previous.maritalStatus,
      cep: input.cep ?? previous.cep,
      additionalPhones: input.additionalPhones ?? previous.additionalPhones,
      acquisitionChannel: input.acquisitionChannel ?? previous.acquisitionChannel,
      acquisitionDetails: input.acquisitionDetails ?? previous.acquisitionDetails,
      familyHistory: input.familyHistory ?? previous.familyHistory,
      companions: input.companions ?? previous.companions,
      vaccines: input.vaccines ?? previous.vaccines,
      careGoals: input.careGoals ?? previous.careGoals,
      consentNotes: input.consentNotes ?? previous.consentNotes,
    };
    return this.context.save(
      "patientExtended",
      patientId,
      {
        ...previous,
        ...fields,
        updatedAt: this.context.now(previous.updatedAt),
      },
      fields,
      { reason: "Perfil ampliado do paciente atualizado" },
    );
  }

  archivePatient(patientId: string, reason: string) {
    this.context.writePermission("patientExtended");
    const previous = this.getExtendedProfile(patientId);
    if (previous.archivedAt) return previous;
    const now = this.context.now(previous.updatedAt);
    return this.context.save(
      "patientExtended",
      patientId,
      {
        ...previous,
        updatedAt: now,
        archivedAt: now,
      },
      { patientId, reason },
      { reason },
    );
  }

  restoreArchivedPatient(patientId: string) {
    this.context.writePermission("patientExtended");
    const previous = this.getExtendedProfile(patientId);
    if (!previous.archivedAt) return previous;
    return this.context.save(
      "patientExtended",
      patientId,
      {
        ...previous,
        updatedAt: this.context.now(previous.updatedAt),
        archivedAt: null,
      },
      { patientId },
      { reason: "Paciente restaurado da lixeira" },
    );
  }

  listArchivedPatientIds() {
    return this.context
      .list("patientExtended")
      .flatMap(({ entity }) => (entity.archivedAt ? [entity.patientId] : []));
  }

  private visitActivePatients(
    visit: (
      patient: typeof NativePatientSchema.Type,
      missing: Record<MissingField, boolean>,
    ) => void,
  ) {
    const profiles = new Map(
      this.context.list("patientExtended").map(({ entity }) => [entity.patientId, entity]),
    );
    for (const { projection } of this.context.vault.readProjections(
      projectionKindNamespace,
      "patient",
    )) {
      const patient = decodePatient(projection.value);
      const profile = profiles.get(patient.id);
      if (!profile?.archivedAt) {
        visit(patient, {
          birth: !patient.dateOfBirth,
          address: !patient.address.trim(),
          phone: !patient.phone.trim() && !profile?.additionalPhones.length,
          email: !patient.email.trim(),
        });
      }
    }
  }

  completenessSummary() {
    const totals = { birth: 0, address: 0, phone: 0, email: 0 };
    this.visitActivePatients((_, missing) => addMissingFields(totals, missing));
    return totals;
  }

  listPatients(input: {
    search: string;
    order: "recent" | "name";
    groupId?: string;
    missing?: MissingField;
    includeCompleteness?: boolean;
    offset: number;
    limit: number;
  }) {
    const canReadClinical = roleHasPermission(this.context.actor.role, "records:read");
    if (input.groupId && !canReadClinical) throw new AppError("Permissão insuficiente.", 403);
    const term = searchable(input.search.trim());
    // Group records are only needed to resolve a group filter or a
    // group-name search match; the plain directory page skips decrypting
    // them. Clinical groups stay hidden from roles without clinical read access.
    const groups = canReadClinical && (input.groupId || term) ? this.listGroups() : [];
    const group = groups.find((groupLocal) => groupLocal.id === input.groupId);
    const groupMatches = new Set(
      groups
        .filter(({ name }) => searchable(name).includes(term))
        .flatMap(({ patientIds }) => patientIds),
    );
    const selected = new Set(group?.patientIds);
    const digits = /^[\d\s()+.-]+$/u.test(term) ? term.replace(/\D/gu, "") : "";
    const totals = input.includeCompleteness
      ? { birth: 0, address: 0, phone: 0, email: 0 }
      : undefined;
    const patients: (typeof NativePatientSchema.Type)[] = [];
    this.visitActivePatients((patient, missing) => {
      if (totals) addMissingFields(totals, missing);
      if (
        (!input.groupId || selected.has(patient.id)) &&
        (!input.missing || missing[input.missing]) &&
        (!term ||
          groupMatches.has(patient.id) ||
          searchable(patient.fullName).includes(term) ||
          (digits &&
            (patient.documentId.includes(digits) ||
              patient.phone.replace(/\D/gu, "").includes(digits))))
      )
        patients.push(patient);
    });
    patients.sort(
      (a, b) =>
        (input.order === "name"
          ? a.fullName.localeCompare(b.fullName, "pt-BR")
          : timeOrder(a, b)) || a.id.localeCompare(b.id),
    );
    return {
      patients: patients.slice(input.offset, input.offset + input.limit).map((patient) =>
        canReadClinical
          ? patient
          : {
              ...patient,
              notes: "",
              documentId: maskCpf(patient.documentId),
            },
      ),
      total: patients.length,
      ...(totals ? { completeness: totals } : {}),
    };
  }

  private patientIsArchived(patientId: string) {
    return listClinicalRecords(this.context.vault, "patientExtended", patientId).some(
      ({ entity }) => entity.archivedAt,
    );
  }

  private automaticPendingItems(patientId?: string): PendingItem[] {
    // Archived patients can still have explicit pending items, but never
    // inferred ones. A patient filter cannot match an unlinked appointment.
    if (patientId && this.patientIsArchived(patientId)) return [];
    const archived = patientId ? null : new Set(this.listArchivedPatientIds());
    const since = overdueEncounterCutoff();
    const items: PendingItem[] = [];
    for (const { entity } of listClinicalRecords(this.context.vault, "consultation", patientId)) {
      if (archived?.has(entity.patientId)) continue;
      const item = overdueEncounterItem(entity, since);
      if (item) items.push(item);
    }
    if (!patientId) {
      for (const record of this.context.list("appointment")) {
        const item = unlinkedAppointmentItem(record);
        if (item) items.push(item);
      }
    }
    return items;
  }

  listPendingItems(
    filter: {
      scope?: "mine" | "area" | "all";
      search?: string;
      status?: PendingItem["status"];
      patientId?: string;
    } = {},
  ) {
    const records = listClinicalRecordsIncludingDeleted(
      this.context.vault,
      "pendingItem",
      filter.patientId,
    );
    const existing = new Set(records.map(({ entityId }) => entityId));
    const tracked = examTrackingPending(this.context, filter.patientId);
    const ids = new Set(tracked.map((item) => item.id));
    const rows = [
      ...tracked,
      ...records
        .filter(({ deleted, entityId }) => !deleted && !ids.has(entityId))
        .map(({ entity }) => entity),
      // A materialized override (even a tombstone) takes precedence by ID
      // globally, including when an operator moved it to a different patient.
      ...this.automaticPendingItems(filter.patientId).filter(
        ({ id }) =>
          !ids.has(id) &&
          !existing.has(id) &&
          (!filter.patientId || !this.context.find("pendingItem", id)),
      ),
    ];

    const term = searchable(filter.search?.trim() ?? "");
    const userId = this.context.actor.id;
    const belongsToMe = (item: PendingItem) =>
      (item.assigneeUserId ?? item.createdByUserId) === userId;
    const areas =
      this.context.actor.role === "admin"
        ? ["schedule", "administrative"]
        : ["clinical", "documentation"];
    const patientNameCache = new Map<string, string>();
    const patientName = (patientId: string | null) => {
      if (!patientId) return "";
      const cached = patientNameCache.get(patientId);
      if (cached !== undefined) return cached;
      const name = readNativePatient(this.context.vault, patientId)?.fullName ?? "";
      patientNameCache.set(patientId, name);
      return name;
    };
    return rows
      .filter(
        (item) =>
          (!filter.status || item.status === filter.status) &&
          (!filter.patientId || item.patientId === filter.patientId) &&
          (filter.scope !== "mine" || belongsToMe(item)) &&
          (filter.scope !== "area" || areas.includes(item.area)) &&
          (!term ||
            searchable(
              [item.title, item.description, item.area, patientName(item.patientId)].join(" "),
            ).includes(term)),
      )
      .toSorted(timeOrder);
  }

  createPendingItem(input: CreatePendingItemInput) {
    this.validatePendingLink(input);
    const id = newId();
    const now = this.context.now();
    return this.context.save(
      "pendingItem",
      id,
      {
        ...input,
        id,
        status: "open",
        createdByUserId: this.context.actor.id,
        createdAt: now,
        updatedAt: now,
      },
      input,
      { reason: "Pendência criada" },
    );
  }

  private validatePendingLink(item: Pick<PendingItem, "patientId" | "consultationId">) {
    if (item.patientId) this.context.link(item.patientId, item.consultationId);
    else if (item.consultationId) throw new AppError("Informe o paciente do atendimento.", 400);
  }

  private pendingItem(id: string) {
    if (this.context.find("examOrderItem", id))
      throw new AppError("Use o acompanhamento do exame para alterar esta pendência.", 409);
    const record = this.context.find("pendingItem", id);
    if (record && !record.deleted) return record.entity;
    if (!record) {
      const consultation = this.context.find("consultation", id);
      if (consultation && !consultation.deleted) {
        const item = overdueEncounterItem(consultation.entity, overdueEncounterCutoff());
        if (item && !this.patientIsArchived(consultation.entity.patientId)) return item;
      }
      const appointment = this.context.find("appointment", id);
      if (appointment && !appointment.deleted) {
        const item = unlinkedAppointmentItem(appointment);
        if (item) return item;
      }
    }
    throw new AppError("Pendência não encontrada.", 404);
  }

  updatePendingItem(
    id: string,
    patch: Partial<CreatePendingItemInput> & { status?: PendingItem["status"] },
  ) {
    const previous = this.pendingItem(id);
    const entity = { ...previous, ...patch, updatedAt: this.context.now(previous.updatedAt) };
    this.validatePendingLink(entity);
    return this.context.save("pendingItem", id, entity, patch, { reason: "Pendência atualizada" });
  }

  trashPendingItem(id: string, reason: string) {
    const entity = this.pendingItem(id);
    if (!this.context.find("pendingItem", id)) {
      this.context.save(
        "pendingItem",
        id,
        entity,
        { id },
        { reason: "Pendência operacional registrada" },
      );
    }
    this.context.save(
      "pendingItem",
      id,
      entity,
      { id, reason },
      {
        reason,
        type: "PendingItemTrashed.v1",
        tombstone: true,
      },
    );
  }

  trashAppointment(id: string, reason: string) {
    const record = this.context.find("appointment", id);
    if (!record) throw new AppError("Agendamento não encontrado.", 404);
    this.context.writePermission("appointment");
    if (record.deleted) return;
    if (record.entity.status === "in_progress")
      throw new AppError("Conclua o atendimento antes de enviar o agendamento à lixeira.", 409);
    if (record.entity.status === "completed")
      throw new AppError("Não é possível enviar à lixeira um agendamento já concluído.", 409);
    if (
      listClinicalRecordsIncludingDeleted(this.context.vault, "consultation").some(
        ({ entity }) => entity.appointmentId === id,
      )
    )
      throw new AppError(
        "Não é possível enviar à lixeira um agendamento vinculado a um atendimento.",
        409,
      );
    this.context.save(
      "appointment",
      id,
      {
        ...record.entity,
        updatedAt: this.context.now(record.entity.updatedAt),
      },
      { id, reason },
      { reason, type: "AppointmentTrashed.v1", tombstone: true },
    );
  }

  listAlerts() {
    return this.context
      .list("notificationAlert")
      .map(({ entity }) => entity)
      .filter((item) => item.targetUserId === this.context.actor.id)
      .toSorted(timeOrder);
  }

  createAlert(input: Omit<NotificationAlert, "id" | "readAt" | "createdAt">) {
    if (
      input.href &&
      (!/^\/(?!\/)/u.test(input.href) ||
        input.href.includes("\\") ||
        Array.from(input.href).some((character) => character.charCodeAt(0) < 32))
    )
      throw new AppError("Informe um caminho interno para o aviso.", 400);
    const { state } = readLocalAuthState(this.context.vault);
    const targets = input.targetUserId ? [input.targetUserId] : state.users.map(({ id }) => id);
    if (targets.length === 0) targets.push(this.context.actor.id);
    if (state.users.length && targets.some((id) => !state.users.some((user) => user.id === id)))
      throw new AppError("Destinatário do aviso não encontrado.", 404);
    return targets.map((targetUserId) => {
      const id = newId();
      return this.context.save(
        "notificationAlert",
        id,
        {
          ...input,
          targetUserId,
          id,
          readAt: null,
          createdAt: this.context.now(),
        },
        input,
        { reason: "Aviso publicado" },
      );
    });
  }

  markAlertRead(id: string) {
    const { entity } = this.context.require("notificationAlert", id);
    if (entity.targetUserId !== this.context.actor.id)
      throw new AppError("Aviso não encontrado.", 404);
    return entity.readAt
      ? entity
      : this.context.save(
          "notificationAlert",
          id,
          {
            ...entity,
            readAt: this.context.now(),
          },
          { id },
          { reason: "Aviso marcado como lido" },
        );
  }

  markAllAlertsRead() {
    for (const item of this.listAlerts()) if (!item.readAt) this.markAlertRead(item.id);
  }

  getNotificationPreferences(): NotificationPreferences {
    const userId = this.context.actor.id;
    return (
      this.context.list("notificationPreferences").find(({ entity }) => entity.userId === userId)
        ?.entity ?? {
        id: newId(),
        userId,
        browserEnabled: false,
        bellSoundEnabled: false,
        dailySummaryEnabled: false,
        dailySummaryTime: "08:00",
        rules: {
          encounter: rule(),
          schedule: rule(),
          clinical: rule(),
          administration: rule(),
          audit: rule(),
        },
        deadlines: { halfway: false, quarterRemaining: false, onDue: false },
        updatedAt: this.context.now(),
      }
    );
  }

  saveNotificationPreferences(input: Omit<NotificationPreferences, "id" | "userId" | "updatedAt">) {
    const { id, userId, updatedAt } = this.getNotificationPreferences();
    return this.context.save(
      "notificationPreferences",
      id,
      {
        ...input,
        id,
        userId,
        updatedAt: this.context.now(updatedAt),
      },
      input,
      { reason: "Preferências de notificação atualizadas" },
    );
  }

  private mayAccessTrash(entity: ClinicalEntity<TombstoneKind>) {
    return (
      !("ownerUserId" in entity) ||
      !entity.ownerUserId ||
      entity.ownerUserId === this.context.actor.id ||
      ("scope" in entity && entity.scope === "organization" && this.context.actor.role === "admin")
    );
  }

  listTrash(filter: { entityType?: TrashEntityType; search?: string } = {}): TrashItemSummary[] {
    const canWriteClinical = roleHasPermission(this.context.actor.role, "clinical:write");
    if (!canWriteClinical) {
      if (filter.entityType !== "appointment") throw new AppError("Permissão insuficiente.", 403);
      this.context.writePermission("appointment");
    }
    const kinds = EffectRecord.keys(restoreEvents);
    const summarize = (record: ClinicalRecord<TombstoneKind>): TrashItemSummary => {
      const { entity } = record;
      const title =
        "title" in entity
          ? entity.title
          : "patientName" in entity
            ? entity.patientName
            : "name" in entity
              ? entity.name
              : "";
      return {
        entityType: record.kind,
        entityId: record.entityId,
        title,
        subtitle:
          "patientId" in entity && entity.patientId
            ? (readNativePatient(this.context.vault, entity.patientId)?.fullName ?? "")
            : "",
        deletedAt: record.recordedAt,
        deletedByName: record.actor.name,
        reason: record.reason,
      };
    };
    const items = kinds
      .filter((kind) => !filter.entityType || kind === filter.entityType)
      .flatMap((kind) =>
        this.context
          .listDeleted(kind)
          .filter(({ entity }) => this.mayAccessTrash(entity))
          .map(summarize),
      );
    if (!filter.entityType || filter.entityType === "patient") {
      for (const record of this.context.list("patientExtended")) {
        if (!record.entity.archivedAt) continue;
        const archive = this.context.vault.readStream(record.streamId).find((fact) => {
          const payload = fact.content.payload;
          const entity =
            payload && typeof payload === "object" && !Array.isArray(payload)
              ? payload.entity
              : null;
          return (
            entity &&
            typeof entity === "object" &&
            !Array.isArray(entity) &&
            entity.archivedAt === record.entity.archivedAt
          );
        });
        const payload = archive?.content.payload;
        const details =
          payload && typeof payload === "object" && !Array.isArray(payload) ? payload : null;
        const actor = details?.actor;
        items.push({
          entityType: "patient",
          entityId: record.entity.patientId,
          title: this.context.patient(record.entity.patientId).fullName,
          subtitle: "",
          deletedAt: record.entity.archivedAt,
          deletedByName:
            actor &&
            typeof actor === "object" &&
            !Array.isArray(actor) &&
            typeof actor.name === "string"
              ? actor.name
              : record.actor.name,
          reason: typeof details?.reason === "string" ? details.reason : record.reason,
        });
      }
    }
    const term = searchable(filter.search?.trim() ?? "");
    return items
      .filter((item) =>
        searchable([item.title, item.subtitle, item.reason].join(" ")).includes(term),
      )
      .toSorted((a, b) => b.deletedAt.localeCompare(a.deletedAt));
  }

  restoreFromTrash(entityType: TrashEntityType, entityId: string) {
    if (entityType === "pendingItem" && this.context.find("examOrderItem", entityId))
      throw new AppError("Este item pertence ao acompanhamento de exames.", 409);
    if (entityType === "patient") {
      this.restoreArchivedPatient(entityId);
      return;
    }
    this.context.writePermission(entityType);
    const record = this.context.find(entityType, entityId);
    if (!record || !this.mayAccessTrash(record.entity))
      throw new AppError("Item não encontrado na lixeira.", 404);
    if (!record.deleted) return;
    if (entityType === "consultation" || entityType === "encounterDocument") {
      const documents = new NativeEncounterDocuments(
        this.context,
        new NativeEncounters(this.context),
      );
      if (entityType === "consultation") documents.restoreEncounter(entityId);
      else documents.restoreDocument(entityId);
      return;
    }
    if (entityType === "documentTemplate" || entityType === "savedPrompt") {
      const library = new NativeLibrary(this.context);
      if (entityType === "documentTemplate") library.restoreStoredTemplate(entityId);
      else library.restorePrompt(entityId);
      return;
    }
    this.context.save<TombstoneKind>(
      entityType,
      entityId,
      {
        ...record.entity,
        updatedAt: this.context.now(record.entity.updatedAt),
      },
      { entityId },
      {
        tombstone: false,
        type: restoreEvents[entityType],
        reason: "Registro restaurado da lixeira",
      },
    );
  }

  listApiKeys() {
    this.context.writePermission("apiKey");
    return this.context
      .list("apiKey")
      .map(({ entity }) => publicKey(entity))
      .toSorted(timeOrder);
  }

  createApiKey(input: CreateApiKeyInput) {
    this.context.writePermission("apiKey");
    if (!input.scopes.length) throw new AppError("Selecione ao menos um escopo.", 400);
    const token = "ms_live_" + randomBytes(32).toString("hex");
    const id = newId();
    const { vault } = this.context;
    const hash = createHash("sha256").update(token).digest("hex");
    const key = vault.transaction(() => {
      vault.replaceDeviceCredential("api-key", id, hash);
      return this.context.save(
        "apiKey",
        id,
        {
          ...input,
          scopes: [...new Set(input.scopes)],
          id,
          ownerUserId: this.context.actor.id,
          tokenPrefix: token.slice(0, 16),
          revokedAt: null,
          createdAt: this.context.now(),
        },
        input,
        { reason: "Chave de API criada" },
      );
    });
    return { key: publicKey(key), token };
  }

  revokeApiKey(id: string) {
    this.context.writePermission("apiKey");
    const { entity } = this.context.require("apiKey", id);
    if (entity.revokedAt) return;
    const { vault } = this.context;
    vault.transaction(() => {
      vault.replaceDeviceCredential("api-key", id, null);
      this.context.save(
        "apiKey",
        id,
        {
          ...entity,
          revokedAt: this.context.now(),
        },
        { id },
        { reason: "Chave de API revogada", type: "ApiKeyRevoked.v1" },
      );
    });
  }

  listMcpServers() {
    this.context.writePermission("mcpServer");
    return this.context
      .list("mcpServer")
      .map(({ entity }) => publicServer(this.withMcpCredential(entity)))
      .toSorted(timeOrder);
  }

  private withMcpCredential(entity: McpServerConfig) {
    const { vault } = this.context;
    return {
      ...entity,
      authHeaderSecret: vault.readDeviceCredential("mcp-header", mcpCredentialId(entity)),
    };
  }

  private saveMcp(entity: McpServerConfig, reason: string, previous?: McpServerConfig) {
    const { vault } = this.context;
    return vault.transaction(() => {
      const key = mcpCredentialId(entity);
      const oldKey = previous && mcpCredentialId(previous);
      if (oldKey && oldKey !== key) vault.replaceDeviceCredential("mcp-header", oldKey, null);
      vault.replaceDeviceCredential("mcp-header", key, entity.authHeaderSecret || null);
      const saved = this.context.save(
        "mcpServer",
        entity.id,
        {
          ...entity,
          authHeaderSecret: null,
        },
        { id: entity.id },
        { reason },
      );
      return publicServer(this.withMcpCredential(saved));
    });
  }

  createMcpServer(input: CreateMcpServerInput) {
    clinicMcpUrl(input.url);
    const now = this.context.now();
    return this.saveMcp(
      {
        ...input,
        id: newId(),
        lastTestedAt: null,
        lastTestStatus: null,
        lastTestMessage: "",
        createdAt: now,
        updatedAt: now,
      },
      "Servidor MCP cadastrado",
    );
  }

  mcpTestConfiguration(id: string) {
    this.context.writePermission("mcpServer");
    return this.withMcpCredential(this.context.require("mcpServer", id).entity);
  }

  updateMcpServer(id: string, patch: Partial<CreateMcpServerInput>) {
    const previous = this.mcpTestConfiguration(id);
    const originChanged =
      patch.url !== undefined && clinicMcpUrl(patch.url).origin !== new URL(previous.url).origin;
    const reset =
      patch.url !== undefined || patch.authHeaderSecret !== undefined
        ? { lastTestedAt: null, lastTestStatus: null, lastTestMessage: "" }
        : {};
    return this.saveMcp(
      {
        ...previous,
        ...(originChanged && { authHeaderSecret: null }),
        ...patch,
        ...reset,
        updatedAt: this.context.now(previous.updatedAt),
      },
      "Configuração MCP atualizada",
      previous,
    );
  }

  deleteMcpServer(id: string) {
    const entity = this.mcpTestConfiguration(id);
    const { vault } = this.context;
    vault.transaction(() => {
      vault.replaceDeviceCredential("mcp-header", mcpCredentialId(entity), null);
      this.context.save(
        "mcpServer",
        id,
        { ...entity, authHeaderSecret: null },
        { id },
        {
          reason: "Servidor MCP removido",
          type: "McpServerDeleted.v1",
          tombstone: true,
        },
      );
    });
  }

  recordMcpTestResult(
    id: string,
    status: "ok" | "error",
    message: string,
    expectedUpdatedAt?: string,
  ) {
    const previous = this.mcpTestConfiguration(id);
    if (expectedUpdatedAt) this.context.expected(previous.updatedAt, expectedUpdatedAt);
    const now = this.context.now(previous.updatedAt);
    return publicServer(
      this.withMcpCredential(
        this.context.save(
          "mcpServer",
          id,
          {
            ...previous,
            authHeaderSecret: null,
            lastTestedAt: now,
            lastTestStatus: status,
            lastTestMessage: message,
            updatedAt: now,
          },
          { id, status },
          { reason: "Teste de conexão MCP registrado" },
        ),
      ),
    );
  }

  caseSummary(patientId: string) {
    return this.prepareCaseSummary(patientId).summary;
  }
  prepareCaseSummary(patientId: string) {
    this.context.writePermission();
    const patient = this.context.patient(patientId);
    const summary = this.context.find("clinicalSummary", patientId)?.entity;
    const profile = this.getExtendedProfile(patientId);
    const identifiers = [
      patient.id,
      patient.fullName,
      ...patient.fullName.split(/\s+/u).filter((part) => part.length > 2),
      patient.documentId,
      patient.phone,
      patient.email,
      patient.address,
      patient.dateOfBirth,
      profile.cns,
      profile.cep,
      ...profile.additionalPhones.map(({ number }) => number),
      ...profile.companions.flatMap(({ name, phone }) => [name, phone]),
    ]
      .map((value) => value.trim())
      .filter(Boolean)
      .toSorted((a, b) => b.length - a.length);
    const scrub = (value: string) => {
      let text = value;
      for (const identifier of identifiers) {
        const pattern = identifier.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
        text = text.replace(new RegExp(pattern, "giu"), "[removido]");
      }
      return text
        .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/giu, "[removido]")
        .replace(/\b\d{3}[.\s]?\d{3}[.\s]?\d{3}[-\s]?\d{2}\b/gu, "[removido]")
        .replace(/(?:\+\d{1,3}[\s.-]?)?(?:\(?\d{2}\)?[\s.-]?)\d{4,5}[-.\s]?\d{4}\b/gu, "[removido]")
        .replace(/\b(?:\d{4}[-/]\d{2}[-/]\d{2}|\d{2}[-/]\d{2}[-/]\d{4})\b/gu, "[removido]");
    };
    const date = new Date().toISOString().slice(0, 10);
    const ageYears =
      Number(date.slice(0, 4)) -
      Number(patient.dateOfBirth.slice(0, 4)) -
      Number(date.slice(5) < patient.dateOfBirth.slice(5));
    const vital = this.context
      .list("vitalSigns", patientId)
      .map(({ entity }) => entity)
      .filter(({ takenAt }) => Date.parse(takenAt) <= Date.now())
      .toSorted((a, b) => Date.parse(b.takenAt) - Date.parse(a.takenAt))[0];
    const now = Date.now();
    const timeline = currentLabTimeline(listPatientLabTimeline(this.context.vault, patientId));
    const labs = timeline
      .filter((entry) => labAvailableAt(entry, now))
      .map(({ lab, latest }) => ({ ...lab, latest }));
    const latestLabs = [...latestLabsByAnalyte(labs, (lab) => lab.latest).values()];
    const encounters = this.context
      .list("consultation", patientId)
      .map(({ entity }) => entity)
      .toSorted(timeOrder);
    return {
      labSource: labReceipt(this.context, patientId, timeline),
      summary: {
        ageYears,
        sex: patient.sexGender,
        activeProblems: scrub(summary?.activeProblems ?? ""),
        allergies: scrub(summary?.allergies ?? ""),
        medications: scrub(summary?.currentMedications ?? ""),
        latestVitals: vital
          ? {
              bloodPressure: /^\s*\d{1,3}\s*\/\s*\d{1,3}\s*$/u.test(vital.bloodPressure)
                ? vital.bloodPressure
                : "",
              heartRateBpm: vital.heartRateBpm,
              respiratoryRateBpm: vital.respiratoryRateBpm ?? null,
              weightKg: vital.weightKg,
              heightCm: vital.heightCm,
              bmi: vital.bmi,
              temperatureC: vital.temperatureC,
              oxygenSaturationPercent: vital.oxygenSaturationPercent,
            }
          : null,
        latestLabs: latestLabs.flatMap((lab) =>
          lab &&
          typeof lab.value === "number" &&
          lab.unit &&
          labUnitCompatible(lab.analyte, lab.value, lab.unit)
            ? [{ analyte: scrub(lab.analyte), value: lab.value, unit: scrub(lab.unit) }]
            : [],
        ),
        encounters: encounters.map(({ status, modality }) => ({
          status,
          modality: modality ?? null,
        })),
      },
    };
  }
  recordCaseExport(patientId: string) {
    this.context.writePermission();
    this.context.vault.appendSystem(
      prepareSystemAudit(
        {
          type: "PatientChartExported.v1",
          actor: this.context.actor,
          data: { patientId, purpose: "Exportação de resumo de caso anonimizado" },
        },
        newId(),
      ),
      nativeSystemAuditReducer,
    );
  }
}
