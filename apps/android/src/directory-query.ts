import { invalidateDirectorySnapshot } from "@pluma/client-runtime/operations";
import type { InvalidateQueryFilters, QueryClient } from "@tanstack/react-query";

export const patientDirectoryPrefix = ["patients", "directory"] as const;

export function invalidatePatientDirectory(
  client: QueryClient,
  filters: InvalidateQueryFilters = { queryKey: ["patients"] },
) {
  return invalidateDirectorySnapshot(client, patientDirectoryPrefix, filters);
}
