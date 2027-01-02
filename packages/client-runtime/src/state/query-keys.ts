import type { AccessScope } from "../authorization/access-scope";
import type { RevisionEntityType } from "@pluma/contracts/revision";

export function createQueryKeys(getAccessScope: () => AccessScope) {
  const privateKey = <T extends readonly (string | number)[]>(...parts: T) =>
    ["private", getAccessScope().epoch, ...parts] as const;
  function authenticationKey<K extends string>(key: K) {
    const { endpoint, environmentId, vaultId } = getAccessScope();
    return [key, endpoint, environmentId ?? "unknown", vaultId ?? "closed"] as const;
  }
  return {
    get session() {
      return authenticationKey("session");
    },
    get setup() {
      return authenticationKey("setup");
    },
    get authProfiles() {
      return authenticationKey("authProfiles");
    },
    get dashboard() {
      return privateKey("dashboard");
    },
    get appointmentsRoot() {
      return privateKey("appointments");
    },
    get returnRequestsRoot() {
      return privateKey("returnRequests");
    },
    returnRequests: (patientId?: string) =>
      patientId ? privateKey("returnRequests", patientId) : privateKey("returnRequests", "all"),
    get scheduleRoot() {
      return privateKey("schedule");
    },
    get globalEncounters() {
      return privateKey("globalEncounters");
    },
    get activeEncounter() {
      return privateKey("activeEncounter");
    },
    get encounterDocumentsRoot() {
      return privateKey("encounterDocuments");
    },
    encounterDocuments: (consultationId: string) =>
      privateKey("encounterDocuments", consultationId),
    get letterheads() {
      return privateKey("letterheads");
    },
    get clinicalLibraryRoot() {
      return privateKey("clinical-library");
    },
    get assistantThreadsRoot() {
      return privateKey("assistantThreads");
    },
    get assistantThreadRoot() {
      return privateKey("assistantThread");
    },
    get workspaceRoot() {
      return privateKey("workspace");
    },
    appointments: (filterKey: string) => privateKey("appointments", filterKey),
    get patientsRoot() {
      return privateKey("patients");
    },
    patients: (search: string, offset = 0, limit = 50) =>
      privateKey("patients", search, offset, limit),
    patient: (id: string) => privateKey("patient", id),
    patientLabs: (id: string) => privateKey("patientLabs", id),
    patientLongitudinal: (id: string) => privateKey("patientLongitudinal", id),
    consultations: (id: string) => privateKey("consultations", id),
    consultationAiChoice: (id: string) => privateKey("consultationAiChoice", id),
    encounterDraft: (id: string) => privateKey("encounterDraft", id),
    clinicalFormDraft: (id: string, formType: string) =>
      privateKey("clinicalFormDraft", id, formType),
    prescriptions: (id: string) => privateKey("prescriptions", id),
    timeline: (id: string) => privateKey("timeline", id),
    examTracking: (id: string) => privateKey("examTracking", id),
    examRequests: (id: string) => privateKey("examRequests", id),
    patientDocuments: (id: string) => privateKey("patientDocuments", id),
    documentDeliveries: (id: string) => privateKey("documentDeliveries", id),
    certificates: (id: string) => privateKey("certificates", id),
    get auditEvents() {
      return privateKey("audit-events");
    },
    get environment() {
      return ["environment", getAccessScope().endpoint] as const;
    },
    get settingsStatus() {
      return privateKey("settingsStatus");
    },
    get appSettings() {
      return privateKey("appSettings");
    },
    get calculatorDiscovery() {
      return privateKey("calculatorDiscovery");
    },
    get aiSettings() {
      return privateKey("aiSettings");
    },
    get aiServicesStatus() {
      return privateKey("aiServicesStatus");
    },
    encounterTranscripts: (id: string) => privateKey("encounterTranscripts", id),
    reviewedEncounterProposal: (id: string, proposalId: string) =>
      privateKey("reviewedEncounterProposal", id, proposalId),
    clinicalSummary: (id: string) => privateKey("clinicalSummary", id),
    patientSafety: (id: string) => privateKey("patientSafety", id),
    revisions: (type: RevisionEntityType, id: string) => privateKey("revisions", type, id),
    vitalSigns: (id: string) => privateKey("vitalSigns", id),
    get consultationTemplates() {
      return privateKey("consultationTemplates");
    },
    get users() {
      return privateKey("users");
    },
    userSessions: (id: string) => privateKey("users", id, "sessions"),
    medicationReferences: (search: string) => privateKey("medicationReferences", search),
    cidReferences: (search: string) => privateKey("cidReferences", search),
    get pairingTokens() {
      return privateKey("pairingTokens");
    },
    get jobs() {
      return privateKey("jobs");
    },
    job: (id: string) => privateKey("jobs", id),
    print: (kind: string, id = "") => privateKey("print", kind, id),
    get backupPolicy() {
      return privateKey("backupPolicy");
    },
  };
}
