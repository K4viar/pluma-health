import { expect, test } from "bun:test";
import { Effect, Stream } from "effect";
import { AudioStreamId, EncounterId, PatientId } from "@pluma/contracts/primitives/ids";
import { whisperBackend } from "../src/services/local-transcription";

test("whisper interim previews back off exponentially within a long turn", async () => {
  const originalFetch = globalThis.fetch;
  let requests = 0;
  const handler = async () => {
    requests += 1;
    return Response.json({ text: "fala sintética" });
  };
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Test double for the local Whisper endpoint.
  globalThis.fetch = handler as unknown as typeof fetch;
  try {
    const backend = whisperBackend({
      kind: "local",
      baseUrl: "http://127.0.0.1:9/v1",
      model: "whisper-sintetico",
    });
    // 60 frames of 250 ms of loud PCM = one 15 s turn.
    // eslint-disable-next-line unicorn/consistent-function-scoping -- Local fixture builder for this test.
    const frame = () => {
      const bytes = new Uint8Array(8000);
      const view = new DataView(bytes.buffer);
      for (let offset = 0; offset + 1 < bytes.length; offset += 2)
        view.setInt16(offset, 4000, true);
      return bytes;
    };
    const turns = await Effect.runPromise(
      Stream.runCollect(
        backend.recognize({
          streamId: AudioStreamId.make("00000000-0000-4000-8000-000000000001"),
          encounterId: EncounterId.make("00000000-0000-4000-8000-000000000002"),
          patientId: PatientId.make("00000000-0000-4000-8000-000000000003"),
          frames: Stream.fromIterable(Array.from({ length: 60 }, frame)),
        }),
      ),
    );
    const kinds = [...turns].map((turn) => turn.kind);
    // Interims at 2 s, 4 s and 8 s of audio, then the final at 15 s:
    // 4 requests instead of the previous 8 (every 2 s plus final).
    expect(kinds).toEqual(["interim", "interim", "interim", "final"]);
    expect(requests).toBe(4);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
