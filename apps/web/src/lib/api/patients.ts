import { createPatientOperations } from "@pluma/client-runtime/operations";
import { newId } from "@pluma/shared/ids";
import { getAccessEpoch } from "../access-scope";
import { api, getActiveApiBaseUrl } from "./client";

export const { listPatients, createPatient, getPatient, updatePatient } = createPatientOperations(
  api,
  { baseUrl: getActiveApiBaseUrl, accessEpoch: getAccessEpoch, newRequestId: newId },
);
