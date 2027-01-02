import type { SessionStatus } from "@pluma/contracts/auth";
import type { JobProgress, JobSummary } from "@pluma/contracts/jobs";
import type { PlumaServerEvent } from "@pluma/contracts/server-event";
import type { ServerRuntimeEvent } from "../connection/supervisor";
import type { createQueryKeys } from "./query-keys";

type ClientQueryKey = readonly (string | number)[];
type JobDetails = JobSummary | { id: string; progress: JobProgress };

type QueryKeys = ReturnType<typeof createQueryKeys>;

export interface ServerEventCache {
  invalidate(key: ClientQueryKey): void;
  invalidateDraft(key: ClientQueryKey, revision: string | null): void;
  setSession(key: ClientQueryKey, session: SessionStatus): void;
  updateJob(key: ClientQueryKey, update: (previous?: JobDetails) => JobDetails | undefined): void;
  clearPrivate(): void;
}

export function applyServerEvent(
  event: ServerRuntimeEvent,
  keys: QueryKeys,
  cache: ServerEventCache,
  revokeAccess: () => void,
): void {
  switch (event.type) {
    case "session.status":
      cache.setSession(keys.session, event.session);
      if (!event.session.authenticated) {
        revokeAccess();
        cache.clearPrivate();
      }
      break;
    case "audit.appended":
      cache.invalidate(keys.auditEvents);
      break;
    case "server.ready":
      cache.invalidate(keys.environment);
      break;
    case "record.changed": {
      if (event.draft) {
        const key =
          event.draft.kind === "encounterDraft"
            ? keys.encounterDraft(event.entityId)
            : keys.clinicalFormDraft(event.entityId, event.draft.formType);
        cache.invalidateDraft(key, event.draft.revision);
        break;
      }
      if (
        event.patientId &&
        [
          "consultation",
          "patientExtended",
          "patientSafetyEntry",
          "clinicalSummary",
          "pendingItem",
          "examRequest",
          "examOrderItem",
          "patientDocument",
          "appointment",
          "labResult",
        ].includes(event.entityType)
      )
        cache.invalidate([...keys.workspaceRoot, "return-review", event.patientId]);
      const patient = event.patientId ?? (event.entityType === "patient" ? event.entityId : null);
      if (
        patient &&
        [
          "patient",
          "clinicalSummary",
          "patientSafetyEntry",
          "consultation",
          "labResult",
          "vitalSigns",
          "examOrderItem",
          "examRequest",
          "patientDocument",
          "patientExtended",
        ].includes(event.entityType)
      )
        cache.invalidate([...keys.workspaceRoot, "overview-version", patient]);
      for (const key of keysForChangedRecord(event, keys)) cache.invalidate(key);
      break;
    }
    case "encounter.focus.changed":
      cache.invalidate(keys.activeEncounter);
      break;
    case "ai.settings.changed":
      cache.invalidate([...keys.workspaceRoot, "overview-version"]);
      cache.invalidate(keys.aiSettings);
      cache.invalidate(keys.aiServicesStatus);
      break;
    case "job.created":
      cache.updateJob(keys.job(event.job.id), () => event.job);
      cache.invalidate(keys.jobs);
      break;
    case "job.progress":
      cache.updateJob(keys.job(event.jobId), (previous) => ({
        ...previous,
        id: event.jobId,
        progress: event.progress,
      }));
      break;
    case "job.completed":
    case "job.failed":
      cache.updateJob(keys.job(event.jobId), (previous) => {
        if (!previous || !("status" in previous)) return previous;
        return event.type === "job.completed"
          ? { ...previous, status: "succeeded" }
          : { ...previous, status: "failed", error: event.error.message };
      });
      cache.invalidate(keys.jobs);
      break;
  }
}

function keysForChangedRecord(
  event: Extract<PlumaServerEvent, { type: "record.changed" }>,
  keys: QueryKeys,
): ClientQueryKey[] {
  const patientId = event.patientId ?? (event.entityType === "patient" ? event.entityId : null);
  const trash = [...keys.workspaceRoot, "trash"];
  const pending = [...keys.workspaceRoot, "pending"];
  const patientKeys = patientId ? [keys.patient(patientId)] : [];

  switch (event.entityType) {
    case "appointment":
      return [
        keys.dashboard,
        keys.appointmentsRoot,
        keys.returnRequestsRoot,
        keys.scheduleRoot,
        pending,
        trash,
        ...patientKeys,
      ];
    case "returnRequest":
      return [
        keys.dashboard,
        keys.returnRequestsRoot,
        keys.appointmentsRoot,
        pending,
        ...patientKeys,
      ];
    case "scheduleAvailability":
    case "scheduleBlock":
    case "holidayPreference":
    case "clinicLocation":
    case "clinicService":
      return [keys.scheduleRoot, keys.appointmentsRoot];
    case "waitlistEntry":
      return [keys.scheduleRoot, keys.appointmentsRoot, ...patientKeys];
    case "letterhead":
      return [keys.letterheads, keys.clinicalLibraryRoot];
    case "documentTemplate":
    case "savedPrompt":
      return [keys.clinicalLibraryRoot, keys.consultationTemplates, trash];
    case "knowledgeDocument":
    case "assistantMemory":
    case "clinicalLibraryReview":
      return [keys.clinicalLibraryRoot, keys.consultationTemplates];
    case "assistantThread":
      return [keys.assistantThreadsRoot, keys.assistantThreadRoot, trash, ...patientKeys];
    case "notificationPreferences":
      return [[...keys.workspaceRoot, "notification-preferences"], ...patientKeys];
    case "apiKey":
      return [[...keys.workspaceRoot, "keys"], ...patientKeys];
    case "mcpServer":
      return [[...keys.workspaceRoot, "mcp"], ...patientKeys];
    case "googleCalendarBinding":
      return [[...keys.workspaceRoot, "calendar"], ...patientKeys];
    case "pendingItem":
      return [pending, trash, ...patientKeys];
    case "patientGroup":
      return [
        [...keys.workspaceRoot, "groups"],
        [...keys.workspaceRoot, "directory"],
        ...patientKeys,
      ];
    case "notificationAlert":
      return [[...keys.workspaceRoot, "notifications"], ...patientKeys];
    case "patientExtended":
      // Archive/restore changes the directory, automatic pending items, worklist and trash.
      return [
        keys.dashboard,
        keys.patientsRoot,
        keys.returnRequestsRoot,
        [...keys.workspaceRoot, "directory"],
        [...keys.workspaceRoot, "profile", ...(patientId ? [patientId] : [])],
        pending,
        trash,
        ...patientKeys,
      ];
    case "consultation":
      return [
        keys.consultationAiChoice(event.entityId),
        keys.globalEncounters,
        keys.activeEncounter,
        trash,
        pending,
        keys.dashboard,
        ...(patientId
          ? [
              keys.patient(patientId),
              keys.consultations(patientId),
              keys.examTracking(patientId),
              keys.timeline(patientId),
            ]
          : []),
      ];
    case "encounterDocument":
      return [
        keys.dashboard,
        keys.encounterDocumentsRoot,
        trash,
        keys.globalEncounters,
        ...(patientId
          ? [keys.patient(patientId), keys.documentDeliveries(patientId), keys.timeline(patientId)]
          : []),
      ];
    case "documentDelivery":
      return [
        keys.dashboard,
        keys.encounterDocumentsRoot,
        ...(patientId
          ? [
              keys.patient(patientId),
              keys.documentDeliveries(patientId),
              keys.prescriptions(patientId),
              keys.examRequests(patientId),
              keys.certificates(patientId),
              keys.timeline(patientId),
            ]
          : []),
      ];
  }

  if (!patientId) return [];

  const patient = keys.patient(patientId);
  const timeline = keys.timeline(patientId);
  switch (event.entityType) {
    case "patient":
      return [
        keys.patientsRoot,
        patient,
        [...keys.workspaceRoot, "directory"],
        keys.globalEncounters,
        keys.activeEncounter,
      ];
    case "prescription":
      return [keys.dashboard, patient, keys.prescriptions(patientId), timeline];
    case "examOrderItem":
      return [
        keys.dashboard,
        keys.examTracking(patientId),
        keys.revisions("examOrderItem", event.entityId),
        pending,
        patient,
        timeline,
      ];
    case "examRequest":
      return [
        keys.dashboard,
        patient,
        keys.examRequests(patientId),
        keys.examTracking(patientId),
        pending,
        timeline,
      ];
    case "patientDocument":
      return [
        keys.dashboard,
        patient,
        keys.patientDocuments(patientId),
        keys.documentDeliveries(patientId),
        keys.examTracking(patientId),
        pending,
        timeline,
      ];
    case "medicalCertificate":
      return [keys.dashboard, patient, keys.certificates(patientId), timeline];
    case "patientSafetyEntry":
      return [patient, keys.patientSafety(patientId), timeline];
    case "clinicalSummary":
      return [patient, keys.clinicalSummary(patientId), keys.patientSafety(patientId)];
    case "vitalSigns":
      return [
        patient,
        keys.vitalSigns(patientId),
        keys.patientLongitudinal(patientId),
        keys.revisions("vitalSigns", event.entityId),
        timeline,
      ];
    case "labResult":
      return [
        patient,
        keys.patientLabs(patientId),
        keys.examTracking(patientId),
        pending,
        keys.patientLongitudinal(patientId),
        timeline,
      ];
    case "acceptedScore":
      return [patient, keys.patientLongitudinal(patientId), timeline];
    case "transcriptFinal":
      return [patient, keys.encounterTranscripts(event.entityId)];
    default:
      return [];
  }
}
