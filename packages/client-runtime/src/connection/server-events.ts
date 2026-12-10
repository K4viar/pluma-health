import type { PlumaServerStatus } from "@medsuite/contracts/environment";
import { Effect, type ManagedRuntime } from "effect";
import { Atom, type AtomRegistry } from "effect/reactivity";
import { applyServerEvent, type ServerEventCache } from "../state/server-events";
import type { createQueryKeys } from "../state/query-keys";
import type { ConnectionProfile, ConnectionStatus } from "./model";
import type { ClientHttpOptions } from "../rpc/client";
import {
  createConnectionSupervisor,
  type ConnectionSupervisor,
  type WebSocketConstructor,
} from "./supervisor";

interface ServerConnectionState {
  readonly status: ConnectionStatus;
  readonly serverOk: boolean | null;
  readonly lastMessageAt: string | null;
}

const initial: ServerConnectionState = { status: "idle", serverOk: null, lastMessageAt: null };
const state = Atom.make(initial).pipe(Atom.keepAlive);
export const serverConnectionAtom: Atom.Atom<ServerConnectionState> = state;

interface ListenOptions {
  readonly profile: ConnectionProfile;
  readonly webSocketCtor: WebSocketConstructor;
  readonly http?: ClientHttpOptions;
  readonly newNonce: () => string;
  readonly cache: ServerEventCache;
  readonly onConnected: () => void;
}

export function makeServerEventConnection({
  registry,
  keys,
  revokeAccess,
  runtime,
}: {
  registry: AtomRegistry.AtomRegistry;
  keys: ReturnType<typeof createQueryKeys>;
  revokeAccess: () => void;
  runtime: Pick<ManagedRuntime.ManagedRuntime<never, never>, "runFork">;
}) {
  let active: { supervisor: ConnectionSupervisor; cancel: () => void } | undefined;
  let renewals = 0;

  function listen({ profile, webSocketCtor, http, cache, newNonce, onConnected }: ListenOptions) {
    active?.cancel();
    registry.set(state, { ...initial, status: "connecting" });
    const controller = new AbortController();
    let cancelled = false;
    const supervisor = createConnectionSupervisor({
      profile,
      webSocketCtor,
      ...(http ? { http } : {}),
      onStatus(status) {
        if (cancelled) return;
        registry.update(state, (current) => ({ ...current, status }));
        if (status === "server-error" || status === "reconnecting") cache.invalidate(keys.session);
        if (status === "connected") onConnected();
      },
      onEvent(event) {
        if (cancelled) return;
        registry.update(state, (current) => ({
          ...current,
          lastMessageAt: new Date().toISOString(),
          serverOk:
            event.type === "server.ready"
              ? true
              : event.type === "server.status"
                ? event.status.ok
                : event.type === "server.status.changed"
                  ? healthForStatus(event.status)
                  : current.serverOk,
        }));
        applyServerEvent(event, keys, cache, revokeAccess);
      },
    });
    function cancel() {
      cancelled = true;
      if (active?.supervisor === supervisor) {
        active = undefined;
        registry.set(state, initial);
      }
      controller.abort();
    }
    active = { supervisor, cancel };
    runtime.runFork(
      Effect.scoped(
        Effect.gen(function* () {
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              cancelled = true;
              if (active?.supervisor === supervisor) active = undefined;
              supervisor.stop();
            }),
          );
          yield* Effect.forkScoped(
            Effect.forever(
              Effect.sleep("30 seconds").pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    supervisor.send({ type: "ping", nonce: newNonce() });
                  }),
                ),
              ),
            ),
          );
          yield* Effect.sleep("100 millis");
          if (!cancelled && renewals === 0) supervisor.start();
          yield* Effect.never;
        }),
      ),
      { signal: controller.signal },
    );
    return cancel;
  }

  async function renewSession(operation: () => Promise<void>) {
    renewals++;
    active?.supervisor.stop();
    try {
      await operation();
    } finally {
      renewals--;
      if (renewals === 0) active?.supervisor.start();
    }
  }

  return { listen, renewSession };
}

function healthForStatus(status: PlumaServerStatus) {
  switch (status) {
    case "ready":
      return true;
    case "degraded":
    case "locked":
    case "failed":
      return false;
    case "starting":
    case "stopping":
      return null;
  }
  throw new Error("Estado de conexão desconhecido.");
}
