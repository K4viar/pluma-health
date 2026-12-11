import { Schema } from "effect";
import type {
  CreatePrescriptionInput,
  PrescriptionPreviewInput,
  UpdatePrescriptionInput,
} from "@pluma/contracts/prescription";
import {
  prescriptionListOutputSchema,
  prescriptionOutputSchema,
  prescriptionPreviewOutputSchema,
} from "@pluma/contracts/prescription";
import {
  PediatricCheckResult,
  PediatricWeightOutput,
  RxCatalogOutput,
  type PediatricCheckInput,
} from "@pluma/contracts/rx/protocol";
import type { RpcClientNode } from "../rpc/protocol";

export function createPrescriptionOperations(api: RpcClientNode) {
  async function listPrescriptions(patientId: string) {
    const response = await api.api.prescriptions.$get({ query: { patientId } });
    return Schema.decodeUnknownSync(prescriptionListOutputSchema)(response);
  }

  async function createPrescription(input: CreatePrescriptionInput) {
    const response = await api.api.prescriptions.$post({ json: input });
    return Schema.decodeUnknownSync(prescriptionOutputSchema)(response);
  }

  async function previewPrescription(input: PrescriptionPreviewInput) {
    const response = await api.api.prescriptions.preview.$post({ json: input });
    return Schema.decodeUnknownSync(prescriptionPreviewOutputSchema)(response);
  }

  async function previewPrescriptionAmendment(id: string, input: UpdatePrescriptionInput) {
    const response = await api.api.prescriptions[":id"].preview.$post({
      param: { id },
      json: input,
    });
    return Schema.decodeUnknownSync(prescriptionPreviewOutputSchema)(response);
  }

  async function updatePrescription(id: string, input: UpdatePrescriptionInput) {
    const response = await api.api.prescriptions[":id"].$patch({ param: { id }, json: input });
    return Schema.decodeUnknownSync(prescriptionOutputSchema)(response);
  }

  async function getPrescription(id: string) {
    const response = await api.api.prescriptions[":id"].$get({ param: { id } });
    return Schema.decodeUnknownSync(prescriptionOutputSchema)(response);
  }

  async function listRxCatalog() {
    return Schema.decodeUnknownSync(RxCatalogOutput)(await api.api.prescriptions.catalog.$get());
  }

  async function getPediatricWeight(patientId: string, consultationId?: string) {
    const response = await api.api.prescriptions["pediatric-weight"].$get({
      query: { patientId, consultationId },
    });
    return Schema.decodeUnknownSync(PediatricWeightOutput)(response);
  }

  async function checkPediatric(input: PediatricCheckInput) {
    const response = await api.api.prescriptions["pediatric-check"].$post({ json: input });
    return Schema.decodeUnknownSync(PediatricCheckResult)(response);
  }

  return {
    listRxCatalog,
    getPediatricWeight,
    checkPediatric,
    listPrescriptions,
    createPrescription,
    previewPrescription,
    previewPrescriptionAmendment,
    updatePrescription,
    getPrescription,
  };
}
