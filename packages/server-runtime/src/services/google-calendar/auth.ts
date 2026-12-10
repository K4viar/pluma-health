import { createHash, randomBytes } from "node:crypto";
import { Context, Effect, Layer } from "effect";
import type { GoogleCalendarIntegration } from "@medsuite/contracts/clinical/workspace-ops";
import { AppError } from "@medsuite/shared/errors";
import type { Vault } from "@medsuite/vault-store";
import { EventBusService } from "../../events/event-bus";
import { ClinicalContext } from "../../native-clinical/context";
import { VaultLifecycleService } from "../vault-lifecycle";
import {
  calendarResponseError,
  googleCalendarScopes,
  googleConsentEndpoint,
  GoogleCalendarError,
  makeGoogleProvider,
  validGoogleOptions,
  type GoogleCalendarOptions,
} from "./provider";
import {
  assertGrant,
  calendarSession,
  importedBlocks,
  newGrant,
  readBinding,
  readGrant,
  removeImportedBlock,
  requireCalendarActor,
  requireLease,
  saveBinding,
  writeGrant,
  type GoogleCalendarGrant,
  type GoogleCalendarLease,
} from "./state";

const oauthTtl = 5 * 60_000;
const unavailable = "O Google Agenda ainda não foi configurado neste servidor.";
const consentFailed = "A autorização do Google Agenda não foi concluída.";
const disconnected = "O vínculo com o Google Agenda mudou.";

interface PendingConsent {
  readonly state: string;
  readonly verifier: string;
  readonly lease: GoogleCalendarLease;
  readonly controller: AbortController;
  used: boolean;
}

const calendarVaultWork = <A>(work: () => A) => Effect.try({ try: work, catch: (error) => error });

export const calendarAsync = <A>(work: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (error) => error });

function makeAuthLayer(input: GoogleCalendarOptions | undefined) {
  return Effect.gen(function* () {
    const lifecycle = yield* VaultLifecycleService;
    const events = yield* EventBusService;
    const options = validGoogleOptions(input);
    const provider = options && makeGoogleProvider(options);
    const pending = new Map<string, PendingConsent>();
    const errors = new Map<string, { vault: Vault; message: string }>();
    const connections = new WeakMap<
      Vault,
      Map<string, { id: string; controller: AbortController }>
    >();
    const revoking = new WeakMap<Vault, Set<string>>();
    const refreshes = new WeakMap<Vault, Map<string, Promise<GoogleCalendarGrant>>>();
    const access = <A>(work: (vault: Vault) => A) =>
      lifecycle.withVault((vault) => calendarVaultWork(() => work(vault)));
    const sessionLease = (vault: Vault, headers: Headers): GoogleCalendarLease => {
      const session = calendarSession(vault, headers);
      return {
        vault,
        actor: requireCalendarActor(vault, session.user.id, session.sessionId),
        sessionId: session.sessionId,
        signal: lifecycle.generationSignal(vault),
      };
    };
    const connectionSignal = (lease: GoogleCalendarLease, grantId: string) => {
      let grants = connections.get(lease.vault);
      if (!grants) {
        grants = new Map();
        connections.set(lease.vault, grants);
      }
      const existing = grants.get(lease.actor.id);
      if (existing?.id === grantId) return existing.controller.signal;
      existing?.controller.abort();
      const controller = new AbortController();
      grants.set(lease.actor.id, { id: grantId, controller });
      return controller.signal;
    };
    const cancelConnection = (lease: GoogleCalendarLease) => {
      const grants = connections.get(lease.vault);
      grants?.get(lease.actor.id)?.controller.abort();
      grants?.delete(lease.actor.id);
    };
    const guarded = <A>(
      lease: GoogleCalendarLease,
      signal: AbortSignal,
      work: (vault: Vault, actor: GoogleCalendarLease["actor"]) => A,
    ) =>
      Effect.runPromise(
        access((vault) => {
          signal.throwIfAborted();
          return work(vault, requireLease(vault, lease));
        }),
        { signal },
      );

    const publish = (context: ClinicalContext) =>
      Effect.forEach(
        context.changes,
        (event) =>
          events.publish(
            event,
            event.entityType === "googleCalendarBinding"
              ? { type: "user", userId: context.actor.id }
              : undefined,
          ),
        { discard: true },
      );

    const status = (headers: Headers, syncing: (vault: Vault, owner: string) => boolean) =>
      access((vault): GoogleCalendarIntegration => {
        const { user } = calendarSession(vault, headers);
        const owner = user.id;
        const binding = readBinding(vault, owner);
        const grant = readGrant(vault, owner);
        const localError = errors.get(owner);
        const lastError =
          localError?.vault === vault ? localError.message : (binding?.lastError ?? null);
        const attempt = pending.get(owner);
        const authorizing = !!attempt && !attempt.lease.signal.aborted;
        if (attempt && !authorizing) pending.delete(owner);
        return {
          configured: !!provider,
          binding: grant || binding?.status === "disconnected" ? binding : null,
          status:
            grant && binding
              ? binding.status
              : localError?.vault === vault
                ? "error"
                : "disconnected",
          authorizing,
          syncing: syncing(vault, owner),
          lastError: lastError ?? (provider ? null : unavailable),
        };
      });

    const begin = (headers: Headers) =>
      access((vault) => {
        if (!options) throw new AppError(unavailable, 503);
        const lease = sessionLease(vault, headers);
        if (revoking.get(vault)?.has(lease.actor.id))
          throw new AppError("Aguarde a conclusão da desconexão do Google Agenda.", 409);
        const grant = readGrant(vault, lease.actor.id);
        if (grant && readBinding(vault, lease.actor.id)?.status !== "token_expired")
          throw new AppError("Desconecte o vínculo atual antes de autorizar outra conta.", 409);
        pending.get(lease.actor.id)?.controller.abort();
        errors.delete(lease.actor.id);
        const controller = new AbortController();
        const verifier = randomBytes(48).toString("base64url");
        const state = randomBytes(32).toString("base64url");
        const attempt = {
          state,
          verifier,
          used: false,
          controller,
          lease: {
            ...lease,
            signal: AbortSignal.any([
              lease.signal,
              controller.signal,
              AbortSignal.timeout(oauthTtl),
            ]),
          },
        };
        pending.set(lease.actor.id, attempt);
        attempt.lease.signal.addEventListener(
          "abort",
          () => {
            if (pending.get(lease.actor.id) === attempt) pending.delete(lease.actor.id);
          },
          { once: true },
        );
        const consent = new URL(googleConsentEndpoint);
        consent.search = new URLSearchParams({
          client_id: options.clientId,
          redirect_uri: options.redirectUri,
          response_type: "code",
          access_type: "offline",
          prompt: "consent",
          scope: googleCalendarScopes.join(" "),
          state,
          code_challenge_method: "S256",
          code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        }).toString();
        return { authorizationUrl: consent.href };
      });

    const callback = (state: string | undefined, code: string | undefined) =>
      Effect.gen(function* () {
        if (!options || !provider || !state || !/^[A-Za-z0-9_-]{43}$/u.test(state)) return false;
        const consent = [...pending.values()].find((item) => item.state === state);
        if (!consent || consent.used || consent.lease.signal.aborted) return false;
        consent.used = true;
        const { lease, verifier } = consent;
        const owner = lease.actor.id;
        const completed = yield* calendarAsync(async (interruption) => {
          const signal = AbortSignal.any([interruption, lease.signal]);
          if (!code || code.length > 8192) throw new AppError(consentFailed, 400);
          const { request } = await guarded(lease, signal, () => ({
            request: provider.token(
              {
                grant_type: "authorization_code",
                code,
                code_verifier: verifier,
                redirect_uri: options.redirectUri,
              },
              signal,
            ),
          }));
          const token = await request;
          if (
            !token.refresh_token ||
            (token.scope &&
              !googleCalendarScopes.every((scope) => token.scope?.split(" ").includes(scope)))
          )
            throw new AppError(consentFailed, 409);
          const grant = newGrant(
            token.access_token,
            token.refresh_token,
            Date.now() + token.expires_in * 1000,
          );
          return guarded(lease, signal, (vault, actor) => {
            const context = new ClinicalContext(vault, actor);
            cancelConnection(lease);
            vault.transaction(() => {
              writeGrant(vault, owner, grant);
              for (const block of importedBlocks(context)) removeImportedBlock(context, block);
              saveBinding(
                context,
                {
                  status: "connected",
                  calendarId: null,
                  direction: "pull_busy_blocks",
                  lastSyncedAt: null,
                  lastError: null,
                },
                "Autorização do Google Agenda vinculada",
              );
            });
            return context;
          });
        }).pipe(
          Effect.tap(publish),
          Effect.as(true),
          Effect.catch(() =>
            Effect.sync(() => {
              if (!lease.signal.aborted)
                errors.set(owner, { vault: lease.vault, message: consentFailed });
              return false;
            }),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              if (pending.get(owner) === consent) pending.delete(owner);
            }),
          ),
        );
        return completed;
      });

    const refresh = (
      lease: GoogleCalendarLease,
      grantId: string,
      rejected: string | null,
      signal: AbortSignal,
    ) => {
      if (!provider) throw new AppError(unavailable, 503);
      return guarded(lease, signal, (vault) => {
        const owner = lease.actor.id;
        const grant = assertGrant(readGrant(vault, owner), grantId);
        if (rejected ? grant.accessToken !== rejected : grant.expiresAt > Date.now() + 30_000)
          return { task: Promise.resolve(grant) };
        let byGrant = refreshes.get(vault);
        if (!byGrant) {
          byGrant = new Map();
          refreshes.set(vault, byGrant);
        }
        const existing = byGrant.get(grantId);
        if (existing) return { task: existing };
        const refreshSignal = AbortSignal.any([lease.signal, connectionSignal(lease, grantId)]);
        const task = provider
          .token(
            {
              grant_type: "refresh_token",
              refresh_token: grant.refreshToken,
            },
            refreshSignal,
          )
          .then((token) =>
            guarded(lease, refreshSignal, (current) => {
              const latest = assertGrant(readGrant(current, owner), grantId);
              const updated = {
                ...latest,
                accessToken: token.access_token,
                refreshToken: token.refresh_token ?? latest.refreshToken,
                expiresAt: Date.now() + token.expires_in * 1000,
              };
              writeGrant(current, owner, updated);
              return updated;
            }),
          )
          .finally(() => byGrant.delete(grantId));
        byGrant.set(grantId, task);
        return { task };
      }).then(({ task }) => task);
    };

    const calendar = async (
      lease: GoogleCalendarLease,
      grantId: string,
      interruption: AbortSignal,
      path: string,
      init?: RequestInit,
    ) => {
      if (!provider) throw new AppError(unavailable, 503);
      const initialSignal = AbortSignal.any([lease.signal, interruption]);
      const controllerSignal = await guarded(lease, initialSignal, (vault) => {
        assertGrant(readGrant(vault, lease.actor.id), grantId);
        return connectionSignal(lease, grantId);
      });
      const signal = AbortSignal.any([initialSignal, controllerSignal]);
      const call = async () => {
        const { request, used } = await guarded(lease, signal, (vault) => {
          const latest = assertGrant(readGrant(vault, lease.actor.id), grantId);
          if (readBinding(vault, lease.actor.id)?.status === "token_expired")
            throw new GoogleCalendarError(401, 0, true);
          return {
            request: provider.calendar(path, latest.accessToken, signal, init),
            used: latest.accessToken,
          };
        });
        return { response: await request, used };
      };
      await refresh(lease, grantId, null, signal);
      const first = await call();
      if (first.response.status !== 401) return first.response;
      await refresh(lease, grantId, first.used, signal);
      const second = await call();
      if (second.response.status === 401) throw calendarResponseError(second.response);
      return second.response;
    };

    const disconnect = (headers: Headers) =>
      Effect.gen(function* () {
        const removed = yield* access((vault) => {
          const lease = sessionLease(vault, headers);
          const owner = lease.actor.id;
          const revocations = revoking.get(vault) ?? new Set<string>();
          if (revocations.has(owner))
            throw new AppError("Aguarde a conclusão da desconexão do Google Agenda.", 409);
          const context = new ClinicalContext(vault, lease.actor);
          pending.get(owner)?.controller.abort();
          pending.delete(owner);
          errors.delete(owner);
          const grant = readGrant(vault, owner);
          vault.transaction(() => {
            writeGrant(vault, owner, null);
            for (const block of importedBlocks(context)) removeImportedBlock(context, block);
            saveBinding(
              context,
              {
                status: "disconnected",
                calendarId: null,
                direction: "pull_busy_blocks",
                lastSyncedAt: null,
                lastError: null,
              },
              "Google Agenda desconectado",
            );
          });
          cancelConnection(lease);
          if (grant) {
            revocations.add(owner);
            revoking.set(vault, revocations);
          }
          return { context, lease, grant, revocations };
        });
        const { context, lease, grant, revocations } = removed;
        yield* publish(context);
        if (!grant) return;
        yield* calendarAsync(async (interruption) => {
          if (!provider) throw new AppError(unavailable, 503);
          const signal = AbortSignal.any([lease.signal, interruption]);
          const { request } = await guarded(lease, signal, () => ({
            request: provider.revoke(grant.refreshToken, signal),
          }));
          await request;
        }).pipe(
          Effect.catch(() =>
            Effect.gen(function* () {
              const message =
                "Vínculo removido no Pluma Health. Revogue o acesso também na sua conta do Google.";
              const updated = yield* access((vault) => {
                const actor = requireLease(vault, lease);
                if (readGrant(vault, actor.id)) throw new AppError(disconnected, 409);
                const clinical = new ClinicalContext(vault, actor);
                saveBinding(
                  clinical,
                  { lastError: message },
                  "Revogação no Google Agenda não confirmada",
                );
                return clinical;
              });
              yield* publish(updated);
            }),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              revocations.delete(lease.actor.id);
            }),
          ),
        );
      }).pipe(Effect.uninterruptible);

    return {
      access,
      sessionLease,
      guarded,
      status,
      begin,
      callback,
      disconnect,
      publish,
      calendar,
      cancelConnection,
    };
  });
}

export class GoogleCalendarAuthService extends Context.Service<
  GoogleCalendarAuthService,
  Effect.Success<ReturnType<typeof makeAuthLayer>>
>()("@pluma/GoogleCalendarAuthService") {}

export function makeGoogleCalendarAuthLayer(input: GoogleCalendarOptions | undefined) {
  return Layer.effect(GoogleCalendarAuthService, makeAuthLayer(input));
}
