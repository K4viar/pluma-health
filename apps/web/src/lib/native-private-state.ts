import type { QueryClient } from "@tanstack/react-query";
import type { NativeSessionStatus } from "@pluma/contracts/native-auth";
import type { VaultStatus } from "@pluma/contracts/vault";

export const nativeKeys = {
  root: ["nativeVault"],
  status: ["nativeVault", "status"],
  setup: ["nativeVault", "setup"],
  session: ["nativeVault", "session"],
  unlock: ["nativeVault", "session", "unlock"],
  private: ["nativeVault", "private"],
  patients: (search: string, offset: number) => [
    "nativeVault",
    "private",
    "patients",
    search,
    offset,
  ],
  patient: (id: string) => ["nativeVault", "private", "patient", id],
};
export function vaultStatusKey(access: { endpoint: string; environmentId: string | null }) {
  return [...nativeKeys.status, access.endpoint, access.environmentId] as const;
}

export async function clearNativePrivateQueries(client: QueryClient) {
  await client.cancelQueries({ queryKey: nativeKeys.private });
  client.removeQueries({ queryKey: nativeKeys.private });
  const cache = client.getMutationCache();
  for (const mutation of cache.findAll({
    predicate: (item) => item.options.mutationKey?.[0] === "nativeVault",
  }))
    cache.remove(mutation);
}
export function nativeScopeIsActive(
  client: QueryClient,
  scope: { userId: string; vaultId: string },
): boolean {
  const status = client.getQueryData<VaultStatus>(nativeKeys.status);
  const session = client.getQueryData<NativeSessionStatus>(nativeKeys.session);
  return (
    status?.state === "unlocked" &&
    status.vaultId === scope.vaultId &&
    session?.authenticated === true &&
    session.user.id === scope.userId
  );
}
