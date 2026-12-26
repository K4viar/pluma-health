import { type Cause, Effect, Queue, Stream } from "effect";
import {
  DeviceTranscriptOutbox,
  type DeviceTranscriptTurn,
} from "@pluma/contracts/ai/device-execution";

// The signal is replaceable; the finalized turns it refers to are not. A slow vault write
// can fill this recording's inbox without blocking other recordings or discarding its prefix.
export const makeDeviceTranscriptInbox = Effect.map(
  Queue.sliding<void, Cause.Done>(1),
  (changed) => {
    const pending = new DeviceTranscriptOutbox();
    let incomplete = false;
    let closed = false;
    return {
      stream: Stream.fromQueue(changed).pipe(
        Stream.flatMap(() => Stream.fromIterable(pending.drain())),
      ),
      get incomplete() {
        return incomplete;
      },
      offer(turns: readonly (typeof DeviceTranscriptTurn.Type)[]) {
        if (closed || incomplete || turns.length === 0) return;
        for (const turn of turns) {
          if (!pending.offer(turn)) {
            incomplete = true;
            break;
          }
        }
        Queue.offerUnsafe(changed, undefined);
      },
      finish() {
        closed = true;
        Queue.endUnsafe(changed);
      },
      discard() {
        closed = true;
        pending.drain();
        Queue.shutdownUnsafe(changed);
      },
    };
  },
);
