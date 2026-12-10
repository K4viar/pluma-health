import {
  createAgendaOperations,
  createClinicalRecordOperations,
  createConsultationOperations,
  createPrescriptionOperations,
} from "@medsuite/client-runtime/operations";
import { api } from "./client";

export const { getDashboard, listAppointments, createAppointment, updateAppointment } =
  createAgendaOperations(api);

export const {
  searchMedicationReferences,
  searchCidReferences,
  getClinicalSummary,
  updateClinicalSummary,
  listPatientSafetyEntries,
  createPatientSafetyEntry,
  updatePatientSafetyEntry,
  listVitalSigns,
  createVitalSigns,
  listClinicalRevisions,
} = createClinicalRecordOperations(api);

export const {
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
} = createConsultationOperations(api);

export const {
  listRxCatalog,
  getPediatricWeight,
  checkPediatric,
  listPrescriptions,
  createPrescription,
  previewPrescription,
  previewPrescriptionAmendment,
  updatePrescription,
  getPrescription,
} = createPrescriptionOperations(api);
