import {
  createAgendaOperations,
  createClinicalRecordOperations,
  createConsultationOperations,
  createPrescriptionOperations,
} from "@pluma/client-runtime/operations";
import { getAccessEpoch } from "../access-scope";
import { api, getActiveApiBaseUrl } from "./client";

export const {
  getDashboardQueue,
  listAppointments,
  listCalendarAppointments,
  createAppointment,
  updateAppointment,
  listReturnRequests,
  createReturnRequest,
  updateReturnRequest,
  scheduleReturnRequest,
  cancelReturnRequest,
} = createAgendaOperations(api, { baseUrl: getActiveApiBaseUrl, accessEpoch: getAccessEpoch });

export const {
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
  getPrescription,
} = createPrescriptionOperations(api);
