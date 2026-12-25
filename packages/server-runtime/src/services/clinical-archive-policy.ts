import type { ClinicalArchiveProfile, DecodedFact } from "@pluma/vault-store";
import { StreamResolutionType } from "@pluma/vault-store";
import { isClinicalRecordType, readClinicalRecordPayload } from "@pluma/clinical-facts/record";

// A positive allow-list avoids accidentally exporting new categories of working data,
// credentials, integration secrets, or system jobs when the application evolves.
const required = new Set([
  "patientExtended",
  "clinicalSummary",
  "vitalSigns",
  "labResult",
  "acceptedScore",
  "patientSafety",
  "prescription",
  "examRequest",
  "examOrderItem",
  "medicalCertificate",
  "patientDocument",
]);
const optionalDrafts = new Set(["encounterDraft", "clinicalFormDraft"]);
const schedule = new Set(["appointment", "scheduleAvailability", "scheduleBlock", "waitlistEntry"]);
export function selectClinicalArchiveFacts(profile: ClinicalArchiveProfile) {
  function includesFact(fact: DecodedFact): boolean {
    const { type, payload } = fact.content;
    let include = false;
    if (
      type === "PatientRegistered.v1" ||
      type === "PatientDemographicsCorrected.v1" ||
      type === "ArchiveTimestampVerified.v1"
    )
      include = true;
    else if (isClinicalRecordType(type)) {
      const { kind } = readClinicalRecordPayload(payload);
      if (required.has(kind)) include = true;
      else if (kind === "consultation")
        include =
          profile.drafts ||
          type === "ConsultationCompleted.v1" ||
          type === "ConsultationReopened.v1";
      else if (kind === "encounterDocument")
        include =
          profile.drafts ||
          type === "EncounterDocumentCertified.v1" ||
          type === "EncounterDocumentAmended.v1";
      else if (kind === "transcriptFinal") include = profile.transcripts;
      else if (optionalDrafts.has(kind)) include = profile.drafts;
      else if (schedule.has(kind)) include = profile.scheduling;
    }
    return include;
  }
  return (fact: DecodedFact, earlierFacts: () => readonly DecodedFact[]): boolean =>
    fact.content.type === StreamResolutionType
      ? earlierFacts().some(includesFact)
      : includesFact(fact);
}
