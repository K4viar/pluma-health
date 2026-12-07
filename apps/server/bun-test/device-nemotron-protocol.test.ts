import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

// Exercise the actual worker process, not just its WebSocket adapter. The fake
// Python launcher uses a POSIX shell; Windows native smoke covers the portable
// WebSocket and execution contracts above.
test.skipIf(process.platform === "win32")(
  "Nemotron startup diagnostics never enter the native worker reply pipe",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "pluma-device-speech-pipe-"));
    const speech = join(directory, "speech");
    const python = join(speech, "venv", "bin", "python");
    const fixture = join(directory, "sidecar.ts");
    try {
      mkdirSync(join(speech, "venv", "bin"), { recursive: true });
      for (const model of ["nemotron-3.5-asr-streaming-0.6b", "Nemotron-3-Diarization"]) {
        const path = join(speech, "models", model);
        mkdirSync(path, { recursive: true });
        writeFileSync(join(path, "model_config.yaml"), "");
        writeFileSync(join(path, "model_weights.ckpt"), "");
      }
      writeFileSync(
        fixture,
        `const server = Bun.serve({
          hostname: "127.0.0.1", port: 0,
          fetch(request, listener) {
            if (request.headers.get("Authorization") !== "Bearer " + process.env.MEDSUITE_NEMOTRON_TOKEN)
              return new Response(null, { status: 403 });
            return listener.upgrade(request) ? undefined : new Response(null, { status: 400 });
          },
          websocket: {
            open(socket) { socket.send(JSON.stringify({ kind: "ready" })); },
            message(socket, data) {
              if (typeof data === "string") socket.send(JSON.stringify({ kind: "done" }));
            },
          },
        });
        console.log(JSON.stringify({ type: "nemotron.ready", port: server.port, device: "cpu" }));
        await new Response(Bun.stdin.stream()).text();
        await server.stop(true);`,
      );
      writeFileSync(
        python,
        "#!/bin/sh\nif [ \"$2\" = -c ]; then printf '0\\n'; exit 0; fi\nexec " +
          quote(process.execPath) +
          " " +
          quote(fixture) +
          "\n",
        { mode: 0o700 },
      );
      const child = Bun.spawn(
        [
          process.execPath,
          resolve(import.meta.dir, "../src/server.ts"),
          "--device-execution-worker",
          "--local-ai-directory",
          join(directory, "local-ai"),
          "--nemotron-directory",
          speech,
        ],
        { stdin: "pipe", stdout: "pipe", stderr: "ignore", timeout: 20_000 },
      );
      const reader = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
      let pending = "";
      const request = async (value: unknown) => {
        await child.stdin.write(JSON.stringify(value) + "\n");
        await child.stdin.flush();
        while (!pending.includes("\n")) {
          // eslint-disable-next-line no-await-in-loop -- A reply may span several pipe chunks.
          const chunk = await reader.read();
          if (chunk.done) throw new Error("Device worker closed before reply");
          pending += chunk.value;
        }
        const end = pending.indexOf("\n");
        const result: unknown = JSON.parse(pending.slice(0, end));
        pending = pending.slice(end + 1);
        return result;
      };
      try {
        const sessionId = crypto.randomUUID();
        expect(await request({ kind: "transcription_start", sessionId })).toEqual({
          ok: true,
          result: { kind: "transcription_start" },
        });
        expect(await request({ kind: "transcription_finish", sessionId })).toEqual({
          ok: true,
          result: { kind: "transcription_finish", turns: [] },
        });
        await child.stdin.end();
        expect(await child.exited).toBe(0);
      } finally {
        if (child.exitCode === null) child.kill();
        await child.exited;
        await reader.cancel().catch(() => {});
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
  30_000,
);
