import type { RealtimeEnvelope } from "@pluma/contracts/realtime/protocol";
import { Context, Effect, Layer, PubSub } from "effect";

export type EncounterEvent = Extract<RealtimeEnvelope, { type: "transcript" | "proposal" }>;
export class EncounterEvents extends Context.Service<
  EncounterEvents,
  PubSub.PubSub<{ vaultId: string; message: EncounterEvent }>
>()("@pluma/EncounterEvents") {}
export const EncounterEventsLive = Layer.effect(
  EncounterEvents,
  Effect.acquireRelease(
    PubSub.sliding<{ vaultId: string; message: EncounterEvent }>(64),
    PubSub.shutdown,
  ),
);
