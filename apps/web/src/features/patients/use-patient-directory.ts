import type { PatientGroup } from "@pluma/contracts/clinical/workspace-ops";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { queryKeys } from "../../lib/api";
import { workspaceApi, workspaceKey, type PatientMissingField } from "../../lib/api/workspace-ops";
import { useDebouncedValue } from "../../lib/use-debounced-value";

export const patientPageSize = 25;

export function usePatientDirectory() {
  const [search, setSearch] = useState("");
  const [order, setOrder] = useState<"recent" | "name">("recent");
  const [groupId, setGroupId] = useState<string>();
  const [missing, setMissing] = useState<PatientMissingField>();
  const [offset, setOffset] = useState(0);
  const debouncedSearch = useDebouncedValue(search.trim(), 220);
  const queryClient = useQueryClient();
  const groupsQuery = useQuery({
    queryKey: workspaceKey("groups"),
    queryFn: workspaceApi.listGroups,
  });
  const groups = groupsQuery.data?.groups ?? [];
  const group = groups.find((item) => item.id === groupId);
  const completenessKey = workspaceKey("completeness");
  const counts = useQuery({
    queryKey: completenessKey,
    queryFn: workspaceApi.completeness,
    // Seeded from the single-pass patient directory query so opening /patients
    // does not hydrate and decrypt the full patient population twice.
    enabled: false,
  });
  const patientsQuery = useQuery({
    queryKey: workspaceKey(
      "directory",
      debouncedSearch,
      order,
      groupId ?? null,
      missing ?? null,
      offset,
    ),
    queryFn: async ({ signal }) => {
      const targetCompletenessKey = completenessKey;
      const completenessState = queryClient.getQueryState(targetCompletenessKey);
      const includeCompleteness = !completenessState?.data || completenessState.isInvalidated;
      const result = await workspaceApi.listPatients(
        {
          search: debouncedSearch,
          order,
          ...(groupId ? { groupId } : {}),
          ...(missing ? { missing } : {}),
          ...(includeCompleteness ? { includeCompleteness: true } : {}),
          offset,
          limit: patientPageSize,
        },
        signal,
      );
      if (result.completeness) {
        queryClient.setQueryData(targetCompletenessKey, result.completeness);
      }
      return result;
    },
    placeholderData: (previous) => previous,
  });
  const patients = patientsQuery.data?.patients ?? [];
  const total = patientsQuery.data?.total ?? 0;
  const memberships = new Map<string, PatientGroup[]>();
  for (const groupLocal of groups) {
    for (const id of groupLocal.patientIds) {
      const existing = memberships.get(id) ?? [];
      existing.push(groupLocal);
      memberships.set(id, existing);
    }
  }

  async function refreshPatients() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: workspaceKey("directory") }),
      queryClient.invalidateQueries({ queryKey: workspaceKey("completeness") }),
      queryClient.invalidateQueries({ queryKey: workspaceKey("trash") }),
      queryClient.invalidateQueries({ queryKey: queryKeys.patientsRoot }),
    ]);
  }

  return {
    search,
    setSearch,
    order,
    setOrder,
    groupId,
    setGroupId,
    missing,
    setMissing,
    offset,
    setOffset,
    groupsQuery,
    groups,
    group,
    counts,
    patientsQuery,
    patients,
    total,
    memberships,
    refreshPatients,
  };
}
