import { useAtomValue } from "@effect/atom-react";
import { accessScopeAtom } from "@medsuite/client-runtime";
import type { QueryClient } from "@tanstack/react-query";
import { getNativeExecution, nativeExecutionKey } from "./native-execution";
import { setDeviceRoutingPolicy } from "./native-delegation";
import { clientRuntime } from "../connection/runtime";

export const {
  getAccessEpoch,
  setAccessEndpoint,
  setAccessVault,
  setAccessIdentity,
  pausePrivateAccess,
  resumePrivateAccess,
} = clientRuntime.authorization;

export function useAccessScope() {
  return useAtomValue(accessScopeAtom);
}

export async function clearPrivateClientState(
  client: QueryClient,
  keepEpoch?: number,
): Promise<void> {
  void getNativeExecution()
    ?.disable()
    .catch(() => {});
  setDeviceRoutingPolicy({ decision: true, pii: false });
  client.removeQueries({ queryKey: nativeExecutionKey });
  const queries = new Set(
    client.getQueryCache().findAll({
      predicate: ({ queryKey }) =>
        (queryKey[0] === "private" &&
          (keepEpoch === undefined ||
            typeof queryKey[1] !== "number" ||
            queryKey[1] < keepEpoch)) ||
        (queryKey[0] === "nativeVault" && queryKey[1] === "private"),
    }),
  );
  const mutations = client.getMutationCache();
  const obsoleteMutations = mutations.getAll();
  await client.cancelQueries({ predicate: (query) => queries.has(query) });
  client.removeQueries({ predicate: (query) => queries.has(query) });
  for (const mutation of obsoleteMutations) mutations.remove(mutation);
}
