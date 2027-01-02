import { Cause, Effect, Exit, Schema } from "effect";
import type { Context } from "hono";
import type { NativeActor } from "@pluma/contracts/native-patient";
import { roleHasPermission } from "@pluma/contracts/permissions";
import type { Permission } from "@pluma/contracts/permissions";
import type { EventBusService } from "@pluma/server-runtime/events";
import { readVaultSession, type SessionMetadata } from "@pluma/server-runtime/native-auth";
import type { NativeBackupService } from "@pluma/server-runtime/native-backup";
import type { NativeClinicalService } from "@pluma/server-runtime/native-clinical";
import type { NativePatientService } from "@pluma/server-runtime/native-patient";
import type { NativeRuntime } from "@pluma/server-runtime/native-runtime";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import { AppError } from "@pluma/shared/errors";
import type { Vault } from "@pluma/vault-store";

const authorizeSession = (
  vault: Vault,
  headers: Headers,
  permission: Permission,
): { readonly actor: NativeActor; readonly sessionId: string } => {
  const active = readVaultSession(vault, headers);
  if (!active) throw new AppError("Autenticação necessária.", 401);
  if (!roleHasPermission(active.user.role, permission)) {
    throw new AppError("Permissão insuficiente.", 403);
  }
  return {
    actor: { id: active.user.id, name: active.user.name, role: active.user.role },
    sessionId: active.sessionId,
  };
};

export const authorize = (vault: Vault, headers: Headers, permission: Permission): NativeActor =>
  authorizeSession(vault, headers, permission).actor;

export function createNativeRouteAccess(runtime: NativeRuntime) {
  const execute = <A, E>(
    program: Effect.Effect<
      A,
      E,
      | VaultLifecycleService
      | NativePatientService
      | NativeClinicalService
      | EventBusService
      | NativeBackupService
    >,
  ) => run(runtime, program);

  const withVault = <A>(work: (vault: Vault) => Promise<A> | A) =>
    execute(
      Effect.gen(function* () {
        const lifecycle = yield* VaultLifecycleService;
        return yield* lifecycle.withVault((vault) =>
          Effect.tryPromise({ try: () => Promise.resolve(work(vault)), catch: (error) => error }),
        );
      }),
    );

  const syncProfiles = () =>
    execute(
      Effect.gen(function* () {
        yield* (yield* VaultLifecycleService).syncPublicProfiles;
      }),
    );

  const actor = (c: Context, permission: Permission) =>
    withVault((vault) => authorize(vault, c.req.raw.headers, permission));

  const authorizedSession = (c: Context, permission: Permission) =>
    withVault((vault) => authorizeSession(vault, c.req.raw.headers, permission));

  const requireAuthenticatedSession = (c: Context) =>
    withVault((vault) => {
      const active = readVaultSession(vault, c.req.raw.headers);
      if (!active) throw new AppError("Autenticação necessária.", 401);
      return active;
    });

  return {
    execute,
    withVault,
    syncProfiles,
    actor,
    authorizedSession,
    requireAuthenticatedSession,
  };
}

export type NativeRouteAccess = ReturnType<typeof createNativeRouteAccess>;

async function run<A, E>(
  runtime: NativeRuntime,
  program: Effect.Effect<
    A,
    E,
    | VaultLifecycleService
    | NativePatientService
    | NativeClinicalService
    | EventBusService
    | NativeBackupService
  >,
): Promise<A> {
  const exit = await runtime.runPromiseExit(program);
  if (Exit.isSuccess(exit)) return exit.value;
  throw Cause.squash(exit.cause);
}

export function decodeNativeRequest<A>(schema: Schema.Decoder<A>, input: unknown): A {
  try {
    return Schema.decodeUnknownSync(schema, { onExcessProperty: "error" })(input);
  } catch {
    throw new AppError("Dados inválidos para esta operação.");
  }
}

export function requestSessionMetadata(
  c: Context,
  resolveClientIp: (context: Context) => string | null,
): SessionMetadata {
  const userAgent = c.req.header("user-agent") ?? null;
  const ipAddress = resolveClientIp(c);
  return { ipAddress, userAgent };
}
