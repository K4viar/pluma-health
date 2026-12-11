import { createExportOperations } from "@pluma/client-runtime/operations";
import { api } from "./client";

export const { exportPatientChart } = createExportOperations(api);
