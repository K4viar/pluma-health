import type { PlumaServerEvent } from "@pluma/contracts/server-event";
import type { Permission } from "@pluma/contracts/permissions";
import { Context, Effect, Layer, PubSub, Scope, Stream } from "effect";

export type EventAudience =
  | { readonly type: "broadcast" }
  | { readonly type: "session"; readonly sessionId: string }
  | { readonly type: "user"; readonly userId: string }
  | { readonly type: "permission"; readonly permission: Permission };

export interface PublishedServerEvent {
  readonly event: PlumaServerEvent;
  readonly audience: EventAudience;
}

export interface EventBusServiceShape {
  readonly publish: (event: PlumaServerEvent, audience?: EventAudience) => Effect.Effect<void>;
  readonly subscribe: () => Effect.Effect<Stream.Stream<PublishedServerEvent>, never, Scope.Scope>;
}

export class EventBusService extends Context.Service<EventBusService, EventBusServiceShape>()(
  "@pluma/EventBusService",
) {}

const makeEventBus = Effect.map(PubSub.unbounded<PublishedServerEvent>(), (events) => ({
  publish: (event: PlumaServerEvent, audience = defaultAudience(event)) =>
    Effect.asVoid(PubSub.publish(events, { event, audience })),
  subscribe: () => Effect.map(PubSub.subscribe(events), Stream.fromSubscription),
})) satisfies Effect.Effect<EventBusServiceShape>;

export const EventBusLive = Layer.effect(EventBusService, makeEventBus);

function defaultAudience(event: PlumaServerEvent): EventAudience {
  switch (event.type) {
    case "vault.security.changed":
      return { type: "broadcast" };
    case "record.changed":
      if (event.draft) return { type: "user", userId: event.draft.authorUserId };
      return { type: "permission", permission: "records:read" };
    case "ai.settings.changed":
    case "encounter.focus.changed":
      return { type: "permission", permission: "clinical:write" };
    case "audit.appended":
      return { type: "permission", permission: "audit:read" };
    case "server.ready":
    case "server.status.changed":
    case "job.created":
    case "job.progress":
    case "job.completed":
    case "job.failed":
    case "backup.started":
    case "backup.completed":
    case "restore.preflight.completed":
    case "pairing.token.created":
    case "pairing.token.consumed":
      return { type: "permission", permission: "settings:read" };
  }
  throw new Error("Evento sem destinatário autorizado.");
}
