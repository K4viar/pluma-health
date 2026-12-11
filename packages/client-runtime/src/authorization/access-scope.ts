import type { SessionStatus } from "@pluma/contracts/auth";
import { Context, Effect, Layer } from "effect";
import { Atom, AtomRegistry } from "effect/reactivity";

export interface AccessScope {
  readonly endpoint: string;
  readonly environmentId: string | null;
  readonly vaultId: string | null;
  readonly identity: string | null;
  readonly epoch: number;
  readonly blocked: boolean;
}

const state = Atom.make<AccessScope>({
  endpoint: "",
  environmentId: null,
  vaultId: null,
  identity: null,
  epoch: 0,
  blocked: false,
}).pipe(Atom.keepAlive);

export const accessScopeAtom: Atom.Atom<AccessScope> = state;

export class ClientAuthorization extends Context.Service<
  ClientAuthorization,
  {
    readonly getAccessScope: () => AccessScope;
    readonly getAccessEpoch: () => number;
    readonly setAccessEndpoint: (endpoint: string, environmentId: string | null) => void;
    readonly setAccessVault: (vaultId: string | null) => void;
    readonly setAccessIdentity: (identity: string | null) => void;
    readonly pausePrivateAccess: () => void;
    readonly resumePrivateAccess: () => void;
  }
>()("@pluma/client-runtime/ClientAuthorization") {
  static readonly layer = Layer.effect(
    ClientAuthorization,
    Effect.gen(function* () {
      const registry = yield* AtomRegistry.AtomRegistry;
      return {
        getAccessScope: () => registry.get(state),
        getAccessEpoch: () => registry.get(state).epoch,
        setAccessEndpoint: (endpoint, environmentId) =>
          registry.update(state, (current) =>
            current.endpoint === endpoint && current.environmentId === environmentId
              ? current
              : {
                  endpoint,
                  environmentId,
                  vaultId: null,
                  identity: null,
                  epoch: current.epoch + 1,
                  blocked: false,
                },
          ),
        setAccessVault: (vaultId) =>
          registry.update(state, (current) =>
            current.vaultId === vaultId
              ? current
              : { ...current, vaultId, identity: null, epoch: current.epoch + 1 },
          ),
        setAccessIdentity: (identity) =>
          registry.update(state, (current) =>
            current.identity === identity
              ? current
              : { ...current, identity, epoch: current.epoch + 1 },
          ),
        pausePrivateAccess: () =>
          registry.update(state, (current) => ({
            ...current,
            vaultId: null,
            identity: null,
            blocked: true,
            epoch: current.epoch + 1,
          })),
        resumePrivateAccess: () =>
          registry.update(state, (current) =>
            current.blocked ? { ...current, blocked: false } : current,
          ),
      };
    }),
  );
}

export function authorizationIdentity(scope: AccessScope, session: SessionStatus) {
  if (!scope.vaultId || !session.authenticated || !session.user) return null;
  return JSON.stringify([scope.environmentId, scope.vaultId, session.user.id, session.user.role]);
}
