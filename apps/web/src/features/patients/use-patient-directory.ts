import { invalidateWorkspaceKey } from "../../lib/invalidate-directory";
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
  const patientsQuery = useQuery({
    queryKey: workspaceKey(
      "directory",
      debouncedSearch,
      order,
      groupId ?? null,
      missing ?? null,
      offset,
    ),
    queryFn: ({ signal }) =>
      workspaceApi.listPatients(
        {
          search: debouncedSearch,
          order,
          ...(groupId ? { groupId } : {}),
          ...(missing ? { missing } : {}),
          includeCompleteness: true,
          offset,
          limit: patientPageSize,
        },
        signal,
      ),
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === workspaceKey()[1] ? previous : undefined,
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
      invalidateWorkspaceKey(queryClient, workspaceKey("directory")),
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
    counts: patientsQuery.data?.completeness,
    patientsQuery,
    patients,
    total,
    memberships,
    refreshPatients,
  };
}
