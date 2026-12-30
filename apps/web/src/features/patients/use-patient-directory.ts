import { invalidateWorkspaceKey } from "../../lib/invalidate-directory";
import { pagePatientGroups } from "@pluma/shared/patient-display";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { queryKeys } from "../../lib/api";
import { workspaceApi, workspaceKey, type PatientMissingField } from "../../lib/api/workspace-ops";
import { useDebouncedValue } from "../../lib/use-debounced-value";

export const patientPageSize = 25;

export function usePatientDirectory(options: { canReadGroups?: boolean } = {}) {
  const canReadGroups = options.canReadGroups ?? true;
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
    enabled: canReadGroups,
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
  const memberships = useMemo(
    () => pagePatientGroups(patientsQuery.data?.patients, groupsQuery.data?.groups),
    [patientsQuery.data?.patients, groupsQuery.data?.groups],
  );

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
