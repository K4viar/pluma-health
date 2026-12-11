import { Schema } from "effect";
import { TransportError } from "@pluma/contracts/errors";
import { publicAuthProfileListSchema, userSessionSchema } from "@pluma/contracts/auth";
import type { UpdateMyProfileInput } from "@pluma/contracts/auth";
import {
  NativeInitialAdminInputSchema,
  NativeOkSchema,
  NativeSessionStatusSchema,
  NativeSetupStatusSchema,
} from "@pluma/contracts/native-auth";
import {
  NativePatientOutputSchema,
  NativePatientSearchResultSchema,
} from "@pluma/contracts/native-patient";
import type {
  NativeCorrectPatientRequest,
  NativePatientSearchInput,
  NativeRegisterPatientRequest,
} from "@pluma/contracts/native-patient";
import { VaultCreateOutputSchema, VaultStatusSchema } from "@pluma/contracts/vault";
import type { VaultCreateInput, VaultSecuritySettingsInput } from "@pluma/contracts/vault";
import { captureOperationAccess } from "../authorization/request-access";
import type { ClientHttpOptions } from "./client";
import { fetchPlatform, readJson, runHttpRequest } from "./http";
import type { RpcBaseUrl } from "./protocol";

const messages: Record<number, string> = {
  0: "Servidor indisponível.",
  400: "Confira os dados informados.",
  401: "Credenciais inválidas. Tente novamente.",
  403: "Você não tem permissão para esta operação.",
  404: "Registro não encontrado.",
  409: "O registro foi alterado ou já existe. Recarregue antes de tentar novamente.",
  413: "Solicitação muito grande.",
  423: "Abra o cofre para continuar.",
  429: "Aguarde antes de tentar entrar novamente.",
  502: "Resposta inválida do servidor.",
};

const VaultOkWithStatusSchema = Schema.Struct({
  ok: Schema.Literal(true),
  status: VaultStatusSchema,
});

const VaultRegenerateRecoveryOutputSchema = Schema.Struct({
  recoveryKey: Schema.String,
  status: VaultStatusSchema,
});

const AuthOkWithUserSchema = Schema.Struct({
  ok: Schema.Literal(true),
  user: userSessionSchema,
});

export class NativeVaultHttpError extends Error {
  readonly code: string | undefined;
  readonly attemptsRemaining: number | undefined;

  constructor(
    readonly status: number,
    options?: { message?: string; code?: string; attemptsRemaining?: number },
  ) {
    super(options?.message ?? messages[status] ?? "Não foi possível concluir esta operação.");
    this.name = "NativeVaultHttpError";
    this.code = options?.code;
    this.attemptsRemaining = options?.attemptsRemaining;
  }
}

const vaultVerificationTimeoutMs = 15 * 60_000;

type RequestInput =
  | { method: "GET"; signal?: AbortSignal | undefined }
  | {
      method: "POST" | "PATCH" | "DELETE";
      json: unknown;
      timeoutMs?: number;
      signal?: AbortSignal | undefined;
    };

function nativeHttpError(status: number, body: unknown): NativeVaultHttpError {
  if (!body || typeof body !== "object") return new NativeVaultHttpError(status);
  return new NativeVaultHttpError(status, {
    ...("error" in body && typeof body.error === "string" ? { message: body.error } : {}),
    ...("code" in body && typeof body.code === "string" ? { code: body.code } : {}),
    ...("attemptsRemaining" in body && typeof body.attemptsRemaining === "number"
      ? { attemptsRemaining: body.attemptsRemaining }
      : {}),
  });
}

export function createNativeVaultClient(baseUrl: RpcBaseUrl, options: ClientHttpOptions = {}) {
  const fetcher = options.fetch ?? fetchPlatform;
  const request = async <A, I>(
    path: string,
    schema: Schema.Codec<A, I>,
    input: RequestInput,
  ): Promise<A> => {
    const privateResponse =
      path !== "/api/vault/status" &&
      path !== "/api/vault/create" &&
      path !== "/api/vault/unlock" &&
      path !== "/api/vault/unlock/os" &&
      path !== "/api/vault/unlock/recovery" &&
      path !== "/api/vault/lock" &&
      path !== "/api/auth/lock-session" &&
      path !== "/api/auth/sign-out" &&
      path !== "/api/setup/status" &&
      path !== "/api/auth/profiles";
    const scope = captureOperationAccess(
      baseUrl,
      options.accessEpoch,
      () => new NativeVaultHttpError(409),
      privateResponse ? "access" : "endpoint",
    );
    return scope.run(async () => {
      try {
        return await runHttpRequest(
          async (signal) => {
            const response = await fetcher(scope.base.replace(/\/$/u, "") + path, {
              method: input.method,
              ...(input.method !== "GET" &&
                input.timeoutMs !== undefined && { timeout: input.timeoutMs }),
              signal,
              credentials: "include",
              redirect: "error",
              cache: "no-store",
              ...(input.method === "GET"
                ? {}
                : {
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(input.json),
                  }),
            });
            const body = await readJson(response, nativeHttpError);
            try {
              return Schema.decodeUnknownSync(schema, { onExcessProperty: "error" })(body);
            } catch {
              throw new NativeVaultHttpError(502);
            }
          },
          input,
          options.run,
        );
      } catch (error) {
        if (input.signal?.aborted) throw new DOMException("Operação cancelada.", "AbortError");
        if (error instanceof NativeVaultHttpError) throw error;
        if (error instanceof TransportError && error.status !== 0)
          throw new NativeVaultHttpError(502);
        throw new NativeVaultHttpError(0);
      }
    });
  };

  return {
    status: (signal?: AbortSignal) =>
      request("/api/vault/status", VaultStatusSchema, { method: "GET", signal }),
    session: (signal?: AbortSignal) =>
      request("/api/session", NativeSessionStatusSchema, { method: "GET", signal }),
    setupStatus: (signal?: AbortSignal) =>
      request("/api/setup/status", NativeSetupStatusSchema, { method: "GET", signal }),
    profiles: (signal?: AbortSignal) =>
      request("/api/auth/profiles", publicAuthProfileListSchema, { method: "GET", signal }),
    create: (input: string | VaultCreateInput) =>
      request("/api/vault/create", VaultCreateOutputSchema, {
        method: "POST",
        timeoutMs: vaultVerificationTimeoutMs,
        json: typeof input === "string" ? { masterPassword: input } : input,
      }),
    unlock: (password: string) =>
      request("/api/vault/unlock", VaultStatusSchema, {
        method: "POST",
        timeoutMs: vaultVerificationTimeoutMs,
        json: { password },
      }),
    unlockOs: () =>
      request("/api/vault/unlock/os", VaultStatusSchema, {
        method: "POST",
        timeoutMs: vaultVerificationTimeoutMs,
        json: {},
      }),
    unlockRecovery: (input: { recoveryKey: string; newMasterPassword: string }) =>
      request("/api/vault/unlock/recovery", VaultStatusSchema, {
        method: "POST",
        timeoutMs: vaultVerificationTimeoutMs,
        json: input,
      }),
    setup: (input: typeof NativeInitialAdminInputSchema.Encoded) =>
      request("/api/setup/admin", AuthOkWithUserSchema, { method: "POST", json: input }),
    signInPin: (input: { userId: string; pin: string }) =>
      request("/api/auth/sign-in/pin", AuthOkWithUserSchema, { method: "POST", json: input }),
    signInPassword: (input: {
      userId?: string;
      email?: string;
      identifier?: string;
      password: string;
    }) =>
      request("/api/auth/sign-in/password", AuthOkWithUserSchema, {
        method: "POST",
        json: input,
      }),
    lockSession: () =>
      request("/api/auth/lock-session", NativeOkSchema, { method: "POST", json: {} }),
    signOut: () => request("/api/auth/sign-out", NativeOkSchema, { method: "POST", json: {} }),
    lock: () =>
      request("/api/vault/lock", NativeOkSchema, {
        method: "POST",
        timeoutMs: vaultVerificationTimeoutMs,
        json: {},
      }),
    recovery: (input: { currentPassword: string; newPassword: string }) =>
      request("/api/vault/recovery", VaultOkWithStatusSchema, { method: "POST", json: input }),
    regenerateRecoveryKey: (currentPassword: string) =>
      request("/api/vault/recovery-key/regenerate", VaultRegenerateRecoveryOutputSchema, {
        method: "POST",
        json: { currentPassword },
      }),
    setOsUnlock: (input: { currentPassword: string; enabled: boolean }) =>
      request("/api/vault/os-unlock", VaultOkWithStatusSchema, { method: "POST", json: input }),
    setSecuritySettings: (input: VaultSecuritySettingsInput) =>
      request("/api/vault/security", VaultOkWithStatusSchema, { method: "PATCH", json: input }),
    changePassword: (input: { currentPassword: string; newPassword: string }) =>
      request("/api/auth/change-password", NativeOkSchema, {
        method: "POST",
        json: { ...input, revokeOtherSessions: true },
      }),
    setMyPin: (input: { currentPassword: string; pin: string }) =>
      request("/api/auth/pin", AuthOkWithUserSchema, { method: "POST", json: input }),
    removeMyPin: (currentPassword: string) =>
      request("/api/auth/pin", AuthOkWithUserSchema, {
        method: "DELETE",
        json: { currentPassword },
      }),
    updateMyProfile: (input: UpdateMyProfileInput) =>
      request("/api/auth/profile", AuthOkWithUserSchema, { method: "PATCH", json: input }),
    search: (input: NativePatientSearchInput, signal?: AbortSignal) =>
      request("/api/patients/search", NativePatientSearchResultSchema, {
        method: "POST",
        json: input,
        signal,
      }),
    get: (id: string, signal?: AbortSignal) =>
      request("/api/patients/" + encodeURIComponent(id), NativePatientOutputSchema, {
        method: "GET",
        signal,
      }),
    register: (input: NativeRegisterPatientRequest) =>
      request("/api/patients", NativePatientOutputSchema, { method: "POST", json: input }),
    correct: (id: string, input: NativeCorrectPatientRequest) =>
      request("/api/patients/" + encodeURIComponent(id), NativePatientOutputSchema, {
        method: "PATCH",
        json: input,
      }),
  };
}
