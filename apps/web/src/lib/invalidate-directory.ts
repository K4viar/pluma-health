import { invalidateDirectorySnapshot } from "@pluma/client-runtime/operations";
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { queryKeys } from "./api/query-keys";

export function invalidateWorkspaceKey(client: QueryClient, queryKey: QueryKey) {
  const directory = [...queryKeys.workspaceRoot, "directory"];
  return queryKey.length <= directory.length && queryKey.every((part, i) => part === directory[i])
    ? invalidateDirectorySnapshot(client, directory, { queryKey })
    : client.invalidateQueries({ queryKey });
}
