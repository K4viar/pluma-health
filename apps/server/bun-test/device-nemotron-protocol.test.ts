import { expect, test } from "bun:test";
import { Effect, Stream } from "effect";
import { recognizeNemotronFrames } from "@medsuite/server-runtime/nemotron-transcription";

function syntheticSidecar(failAfterDrain = false) {
  const token = crypto.randomUUID();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, listener) {
      if (request.headers.get("Authorization") !== "Bearer " + token)
        return new Response(null, { status: 403 });
      return listener.upgrade(request) ? undefined : new Response(null, { status: 400 });
    },
    websocket: {
      open(socket) {
        socket.send(JSON.stringify({ kind: "ready" }));
      },
      message(socket, data) {
        if (typeof data !== "string") {
          socket.send(
            JSON.stringify({
              kind: "final",
              speakerId: "speaker-0",
              segmentId: "synthetic",
              revision: 0,
              text: "Synthetic audio",
              startedAtMs: 0,
              endedAtMs: 250,
            }),
          );
          return;
        }
        socket.send(JSON.stringify({ kind: "draining" }));
        if (failAfterDrain) socket.close();
        else socket.send(JSON.stringify({ kind: "done" }));
      },
    },
  });
  return { server, token };
}

test("strict device Nemotron transport waits for socket readiness and explicit completion", async () => {
  const { server, token } = syntheticSidecar();
  let connected = false;
  try {
    const frames = Stream.fromIterable([new Uint8Array(8000)]);
    const turns = await Effect.runPromise(
      Stream.runCollect(
        recognizeNemotronFrames(server.port!, token, frames, {
          strictCompletion: true,
          onConnected: () => {
            connected = true;
          },
        }),
      ).pipe(Effect.timeout("5 seconds")),
    );
    expect(connected).toBe(true);
    expect(turns).toEqual([
      {
        kind: "final",
        speaker: "unknown",
        segment: { id: "synthetic", speakerId: "speaker-0", revision: 0 },
        text: "Synthetic audio",
        startedAtMs: 0,
        endedAtMs: 250,
      },
    ]);
  } finally {
    await server.stop(true);
  }
});

test("strict device Nemotron transport rejects premature disconnect during drain", async () => {
  const { server, token } = syntheticSidecar(true);
  try {
    const frames = Stream.fromIterable([new Uint8Array(8000)]);
    await expect(
      Effect.runPromise(
        Stream.runCollect(
          recognizeNemotronFrames(server.port!, token, frames, { strictCompletion: true }),
        ).pipe(Effect.timeout("5 seconds")),
      ),
    ).rejects.toThrow();
  } finally {
    await server.stop(true);
  }
});
