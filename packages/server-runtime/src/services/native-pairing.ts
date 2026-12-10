import { Context, Effect, Layer, Schema } from "effect";
import { createHash, randomBytes } from "node:crypto";
import {
  createPairingTokenInputSchema,
  consumePairingTokenInputSchema,
} from "@medsuite/contracts/pairing-token";
import type { NativeActor } from "@medsuite/contracts/native-patient";
import type { PairingToken } from "@medsuite/contracts/pairing-token";
import { roleHasPermission } from "@medsuite/contracts/permissions";
import { prepareNativePairing } from "@medsuite/clinical-facts/pairing";
import { findNativePairing, readNativePairings } from "@medsuite/projections/pairing";
import { nativeVaultReducer } from "@medsuite/projections/system-audit";
import { newId } from "@medsuite/shared/ids";
import { AppError } from "@medsuite/shared/errors";
import { VaultLifecycleService } from "./vault-lifecycle";
import { EventBusService } from "../events/event-bus";
import { currentVaultActor } from "./native-authority";
export interface NativePairingServiceShape {
  readonly list: (actor: NativeActor) => Effect.Effect<PairingToken[], unknown>;
  readonly create: (
    actor: NativeActor,
    input: unknown,
  ) => Effect.Effect<{ pairingToken: PairingToken; token: string }, unknown>;
  readonly revoke: (actor: NativeActor, id: string) => Effect.Effect<PairingToken, unknown>;
  readonly consume: (input: unknown) => Effect.Effect<PairingToken, unknown>;
}
export class NativePairingService extends Context.Service<
  NativePairingService,
  NativePairingServiceShape
>()("@pluma/NativePairingService") {}
export const NativePairingLive = Layer.effect(
  NativePairingService,
  Effect.gen(function* () {
    const lifecycle = yield* VaultLifecycleService,
      events = yield* EventBusService;
    const authorized = <A>(
      actor: NativeActor,
      work: (vault: import("@medsuite/vault-store").Vault, current: NativeActor) => A,
    ) =>
      lifecycle.withVault((vault) =>
        Effect.try({
          try: () =>
            vault.transaction(() => {
              const current = currentVaultActor(vault, actor);
              if (!roleHasPermission(current.role, "settings:manage"))
                throw new AppError("Permissão insuficiente.", 403);
              return work(vault, current);
            }),
          catch: (error) => error,
        }),
      );
    return {
      list: (actor) =>
        authorized(actor, (vault) =>
          readNativePairings(vault)
            .slice(0, 50)
            .map((state) => state.token),
        ),
      create: (actor, input) =>
        Effect.gen(function* () {
          const data = Schema.decodeUnknownSync(createPairingTokenInputSchema)(input),
            token = "pep-" + randomBytes(24).toString("base64url");
          const result = yield* authorized(actor, (vault, current) => {
            const now = Date.now();
            const pairingToken: PairingToken = {
              id: newId(),
              label: data.label ?? null,
              tokenLastFour: token.slice(-4),
              deviceName: null,
              expiresAt: new Date(now + data.ttlMinutes * 60000).toISOString(),
              consumedAt: null,
              revokedAt: null,
              createdByUserId: current.id,
              createdAt: new Date(now).toISOString(),
            };
            const hash = createHash("sha256").update(token).digest("hex");
            vault.replaceDeviceCredential("pairing", hash, pairingToken.id);
            vault.appendSystem(
              prepareNativePairing(
                current,
                "PairingTokenCreated.v1",
                pairingToken,
                undefined,
                false,
                null,
                newId(),
              ),
              nativeVaultReducer,
            );
            return pairingToken;
          });
          yield* events.publish({
            type: "pairing.token.created",
            tokenId: result.id,
            expiresAt: result.expiresAt,
          });
          return { pairingToken: result, token };
        }),
      revoke: (actor, id) =>
        authorized(actor, (vault, current) => {
          const previous = findNativePairing(vault, id);
          if (!previous) throw new AppError("Token de pareamento não encontrado.", 404);
          if (previous.token.consumedAt)
            throw new AppError("Token de pareamento já consumido.", 400);
          const token = {
            ...previous.token,
            revokedAt:
              previous.token.revokedAt ??
              new Date(Math.max(Date.now(), Date.parse(previous.token.createdAt))).toISOString(),
          };
          vault.append(
            prepareNativePairing(
              current,
              "PairingTokenRevoked.v1",
              token,
              previous.tokenHash,
              previous.expired,
              previous,
              newId(),
            ),
            nativeVaultReducer,
          );
          return token;
        }),
      consume: (input) =>
        Effect.gen(function* () {
          const data = Schema.decodeUnknownSync(consumePairingTokenInputSchema)(input);
          if (!/^pep-[A-Za-z0-9_-]{32}$/u.test(data.token))
            return yield* Effect.fail(new AppError("Token de pareamento inválido.", 400));
          const result = yield* lifecycle.withVault((vault) =>
            Effect.try({
              try: () =>
                vault.transaction(() => {
                  const hash = createHash("sha256").update(data.token).digest("hex");
                  const id = vault.readDeviceCredential("pairing", hash);
                  const previous = id && findNativePairing(vault, id);
                  if (!previous) throw new AppError("Token de pareamento inválido.", 400);
                  if (previous.token.revokedAt)
                    throw new AppError("Token de pareamento revogado.", 400);
                  if (previous.token.consumedAt)
                    throw new AppError("Token de pareamento já consumido.", 400);
                  if (previous.expired || Date.parse(previous.token.expiresAt) <= Date.now()) {
                    if (!previous.expired)
                      vault.append(
                        prepareNativePairing(
                          null,
                          "PairingTokenExpired.v1",
                          previous.token,
                          previous.tokenHash,
                          true,
                          previous,
                          newId(),
                        ),
                        nativeVaultReducer,
                      );
                    return { expired: true as const, token: previous.token };
                  }
                  const token = {
                    ...previous.token,
                    consumedAt: new Date().toISOString(),
                    deviceName: data.deviceName ?? null,
                  };
                  vault.append(
                    prepareNativePairing(
                      null,
                      "PairingTokenConsumed.v1",
                      token,
                      previous.tokenHash,
                      false,
                      previous,
                      newId(),
                    ),
                    nativeVaultReducer,
                  );
                  return { expired: false as const, token };
                }),
              catch: (error) => error,
            }),
          );
          if (result.expired)
            return yield* Effect.fail(new AppError("Token de pareamento expirado.", 400));
          yield* events.publish({ type: "pairing.token.consumed", tokenId: result.token.id });
          return result.token;
        }),
    } satisfies NativePairingServiceShape;
  }),
);
