import { Schema } from "effect";
import type {
  CompleteConsultationInput,
  ReopenConsultationInput,
  ClinicalFormDraftType,
  SaveEncounterDraftInput,
  SaveClinicalFormDraftInput,
  StartConsultationInput,
  UpdateConsultationInput,
} from "@medsuite/contracts/consultation";
import { consultationTemplateListOutputSchema } from "@medsuite/contracts/clinical-summary";
import {
  consultationListOutputSchema,
  clinicalFormDraftOutputSchema,
  consultationOutputSchema,
  deleteEncounterDraftOutputSchema,
  deleteClinicalFormDraftOutputSchema,
  encounterDraftOutputSchema,
} from "@medsuite/contracts/consultation";
import type { RpcClientNode } from "../rpc/protocol";

export function createConsultationOperations(api: RpcClientNode) {
  async function listConsultationTemplates() {
    const response = await api.api["consultation-templates"].$get();
    return Schema.decodeUnknownSync(consultationTemplateListOutputSchema)(response);
  }

  async function listConsultations(patientId: string) {
    const response = await api.api.consultations.$get({ query: { patientId } });
    return Schema.decodeUnknownSync(consultationListOutputSchema)(response);
  }

  async function getConsultation(id: string) {
    const response = await api.api.consultations[":id"].$get({ param: { id } });
    return Schema.decodeUnknownSync(consultationOutputSchema)(response);
  }

  async function startConsultation(input: StartConsultationInput) {
    const response = await api.api.consultations.start.$post({ json: input });
    return Schema.decodeUnknownSync(consultationOutputSchema)(response);
  }

  async function updateConsultation(consultationId: string, input: UpdateConsultationInput) {
    const response = await api.api.consultations[":id"].$patch({
      param: { id: consultationId },
      json: input,
    });
    return Schema.decodeUnknownSync(consultationOutputSchema)(response);
  }

  async function getEncounterDraft(consultationId: string) {
    const response = await api.api.consultations[":id"].draft.$get({
      param: { id: consultationId },
    });
    return Schema.decodeUnknownSync(encounterDraftOutputSchema)(response);
  }

  async function saveEncounterDraft(consultationId: string, input: SaveEncounterDraftInput) {
    const response = await api.api.consultations[":id"].draft.$patch({
      param: { id: consultationId },
      json: input,
    });
    return Schema.decodeUnknownSync(encounterDraftOutputSchema)(response);
  }

  async function deleteEncounterDraft(consultationId: string, expectedRevision: string | null) {
    const response = await api.api.consultations[":id"].draft.$delete({
      json: { expectedRevision },
      param: { id: consultationId },
    });
    return Schema.decodeUnknownSync(deleteEncounterDraftOutputSchema)(response);
  }

  async function getClinicalFormDraft(consultationId: string, formType: ClinicalFormDraftType) {
    const response = await api.api.consultations[":id"]["form-drafts"][":formType"].$get({
      param: { id: consultationId, formType },
    });
    return Schema.decodeUnknownSync(clinicalFormDraftOutputSchema)(response);
  }

  async function saveClinicalFormDraft(
    consultationId: string,
    formType: ClinicalFormDraftType,
    input: SaveClinicalFormDraftInput,
  ) {
    const response = await api.api.consultations[":id"]["form-drafts"][":formType"].$patch({
      param: { id: consultationId, formType },
      json: input,
    });
    return Schema.decodeUnknownSync(clinicalFormDraftOutputSchema)(response);
  }

  async function deleteClinicalFormDraft(
    consultationId: string,
    formType: ClinicalFormDraftType,
    expectedRevision: string | null,
  ) {
    const response = await api.api.consultations[":id"]["form-drafts"][":formType"].$delete({
      json: { expectedRevision },
      param: { id: consultationId, formType },
    });
    return Schema.decodeUnknownSync(deleteClinicalFormDraftOutputSchema)(response);
  }

  async function completeConsultation(consultationId: string, input: CompleteConsultationInput) {
    const response = await api.api.consultations[":id"].complete.$post({
      param: { id: consultationId },
      json: input,
    });
    return Schema.decodeUnknownSync(consultationOutputSchema)(response);
  }

  async function reopenConsultation(consultationId: string, input: ReopenConsultationInput) {
    const response = await api.api.consultations[":id"].reopen.$post({
      param: { id: consultationId },
      json: input,
    });
    return Schema.decodeUnknownSync(consultationOutputSchema)(response);
  }

  return {
    listConsultationTemplates,
    listConsultations,
    getConsultation,
    startConsultation,
    updateConsultation,
    getEncounterDraft,
    saveEncounterDraft,
    deleteEncounterDraft,
    getClinicalFormDraft,
    saveClinicalFormDraft,
    deleteClinicalFormDraft,
    completeConsultation,
    reopenConsultation,
  };
}
