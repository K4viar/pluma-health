import type { RealtimeEnvelope } from "@pluma/contracts/realtime/protocol";
import { Context, Effect, Layer, PubSub } from "effect";

export type EncounterEvent = Extract<
  RealtimeEnvelope,
  { type: "transcript" | "proposal" | "proposal.generation" }
>;
export interface EncounterAiGrant {
  readonly choiceAt: string | null;
  readonly issuerId: string;
  readonly sessionId: string | undefined;
}
type EncounterEventDelivery = {
  vaultId: string;
  message: EncounterEvent;
  actorId?: string;
  grant: EncounterAiGrant;
};
export class EncounterEvents extends Context.Service<
  EncounterEvents,
  PubSub.PubSub<EncounterEventDelivery>
>()("@pluma/EncounterEvents") {}
export const EncounterEventsLive = Layer.effect(
  EncounterEvents,
  Effect.acquireRelease(PubSub.sliding<EncounterEventDelivery>(64), PubSub.shutdown),
);
