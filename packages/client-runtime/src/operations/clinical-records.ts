import { Schema } from "effect";
import type {
  CreateVitalSignsInput,
  CorrectVitalSignsInput,
  UpsertClinicalSummaryInput,
} from "@pluma/contracts/clinical-summary";
import {
  clinicalSummaryOutputSchema,
  correctedVitalSignsOutputSchema,
  vitalSignsListOutputSchema,
  vitalSignsOutputSchema,
} from "@pluma/contracts/clinical-summary";
import {
  cidReferenceListOutputSchema,
  medicationReferenceListOutputSchema,
} from "@pluma/contracts/clinical-reference";
import type {
  CreatePatientSafetyEntryInput,
  UpdatePatientSafetyEntryInput,
  ReviewPatientSafetyInput,
} from "@pluma/contracts/patient-safety";
import {
  patientSafetyEntryOutputSchema,
  patientSafetyListOutputSchema,
} from "@pluma/contracts/patient-safety";
import type { RevisionEntityType } from "@pluma/contracts/revision";
import { clinicalRevisionListOutputSchema } from "@pluma/contracts/revision";
import type { RpcClientNode } from "../rpc/protocol";

export function createClinicalRecordOperations(api: RpcClientNode) {
  async function searchMedicationReferences(search: string, signal?: AbortSignal) {
    const response = await api.api["clinical-references"].medications.search.$post({
      json: { search, limit: 5 },
      ...(signal && { signal }),
    });
    return Schema.decodeUnknownSync(medicationReferenceListOutputSchema)(response);
  }

  async function searchCidReferences(search: string) {
    const response = await api.api["clinical-references"].cid.search.$post({
      json: { search, limit: 8 },
    });
    return Schema.decodeUnknownSync(cidReferenceListOutputSchema)(response);
  }

  async function getClinicalSummary(patientId: string) {
    const response = await api.api.patients[":id"]["clinical-summary"].$get({
      param: { id: patientId },
    });
    return Schema.decodeUnknownSync(clinicalSummaryOutputSchema)(response);
  }

  async function updateClinicalSummary(patientId: string, input: UpsertClinicalSummaryInput) {
    const response = await api.api.patients[":id"]["clinical-summary"].$patch({
      param: { id: patientId },
      json: input,
    });
    return Schema.decodeUnknownSync(clinicalSummaryOutputSchema)(response);
  }

  async function listPatientSafetyEntries(patientId: string) {
    const response = await api.api.patients[":id"].safety.$get({ param: { id: patientId } });
    return Schema.decodeUnknownSync(patientSafetyListOutputSchema)(response);
  }

  async function reviewPatientSafety(patientId: string, input: ReviewPatientSafetyInput) {
    const response = await api.api.patients[":id"].safety.review.$post({
      param: { id: patientId },
      json: input,
    });
    return Schema.decodeUnknownSync(clinicalSummaryOutputSchema)(response);
  }
  async function createPatientSafetyEntry(input: CreatePatientSafetyEntryInput) {
    const response = await api.api["patient-safety"].$post({ json: input });
    return Schema.decodeUnknownSync(patientSafetyEntryOutputSchema)(response);
  }

  async function updatePatientSafetyEntry(id: string, input: UpdatePatientSafetyEntryInput) {
    const response = await api.api["patient-safety"][":id"].$patch({ param: { id }, json: input });
    return Schema.decodeUnknownSync(patientSafetyEntryOutputSchema)(response);
  }

  async function listVitalSigns(patientId: string) {
    const response = await api.api.patients[":id"]["vital-signs"].$get({
      param: { id: patientId },
    });
    return Schema.decodeUnknownSync(vitalSignsListOutputSchema)(response);
  }

  async function createVitalSigns(input: CreateVitalSignsInput) {
    const response = await api.api["vital-signs"].$post({ json: input });
    return Schema.decodeUnknownSync(vitalSignsOutputSchema)(response);
  }

  async function correctVitalSigns(
    patientId: string,
    vitalId: string,
    input: CorrectVitalSignsInput,
  ) {
    const response = await api.api.patients[":id"]["vital-signs"][":vitalId"].$patch({
      param: { id: patientId, vitalId },
      json: input,
    });
    return Schema.decodeUnknownSync(correctedVitalSignsOutputSchema)(response);
  }
  async function listClinicalRevisions(entityType: RevisionEntityType, entityId: string) {
    const response = await api.api.revisions.$get({ query: { entityType, entityId } });
    return Schema.decodeUnknownSync(clinicalRevisionListOutputSchema)(response);
  }

  return {
    searchMedicationReferences,
    searchCidReferences,
    getClinicalSummary,
    updateClinicalSummary,
    listPatientSafetyEntries,
    reviewPatientSafety,
    createPatientSafetyEntry,
    updatePatientSafetyEntry,
    listVitalSigns,
    createVitalSigns,
    correctVitalSigns,
    listClinicalRevisions,
  };
}
