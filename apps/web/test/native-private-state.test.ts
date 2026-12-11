import { QueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import { NativeSessionStatusSchema } from "@pluma/contracts/native-auth";
import {
  clearNativePrivateQueries,
  nativeKeys,
  nativeScopeIsActive,
} from "../src/lib/native-private-state";
import { describe, expect, it } from "bun:test";

const vaultId = "2d0c33fa-f7b2-44ba-9a35-d7a02abf7ac0";
const userId = "opaque_native_cache_user";
function session(id = userId) {
  return Schema.decodeUnknownSync(NativeSessionStatusSchema)({
    authenticated: true,
    user: {
      id,
      name: "Pessoa sintética",
      email: "native-cache@example.invalid",
      crm: null,
      specialty: null,
      role: "admin",
      hasPin: false,
      pinLocked: false,
      pinAttemptsRemaining: 0,
      createdAt: "2026-10-30T00:00:00.000Z",
      updatedAt: "2026-10-30T00:00:00.000Z",
    },
  });
}
describe("native private state uses the real QueryClient", () => {
  it("removes native private queries and credential mutations without erasing the oracle namespace", async () => {
    const client = new QueryClient();
    try {
      client.setQueryData(nativeKeys.patient("synthetic"), {
        private: "SYNTHETIC_NATIVE_CACHE_781a",
      });
      client.setQueryData(["clinical-oracle"], { untouched: true });
      const mutation = client.getMutationCache().build(client, {
        mutationKey: nativeKeys.session,
        gcTime: Infinity,
        mutationFn: async (input: { password: string }) => ({
          accepted: input.password.length > 0,
        }),
      });
      await mutation.execute({ password: "SYNTHETIC_CREDENTIAL_824a" });
      expect(client.getMutationCache().getAll()).toHaveLength(1);
      await clearNativePrivateQueries(client);
      expect(client.getQueryCache().findAll({ queryKey: nativeKeys.private })).toHaveLength(0);
      expect(client.getMutationCache().getAll()).toHaveLength(0);
      expect(client.getQueryData(["clinical-oracle"])).toEqual({ untouched: true });
    } finally {
      client.clear();
    }
  });
  it("accepts results only for the current authenticated vault/user scope", () => {
    const client = new QueryClient();
    try {
      client.setQueryData(nativeKeys.status, { state: "unlocked", vaultId });
      client.setQueryData(nativeKeys.session, session());
      expect(nativeScopeIsActive(client, { userId, vaultId })).toBe(true);
      expect(nativeScopeIsActive(client, { userId: "other_user", vaultId })).toBe(false);
      expect(nativeScopeIsActive(client, { userId, vaultId: crypto.randomUUID() })).toBe(false);
      client.setQueryData(nativeKeys.session, { authenticated: false, user: null });
      expect(nativeScopeIsActive(client, { userId, vaultId })).toBe(false);
      client.setQueryData(nativeKeys.session, session());
      client.setQueryData(nativeKeys.status, { state: "locked", initialized: true });
      expect(nativeScopeIsActive(client, { userId, vaultId })).toBe(false);
    } finally {
      client.clear();
    }
  });
});
