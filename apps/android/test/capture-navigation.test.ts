import { expect, test } from "bun:test";

await import("./native-modules");

const { makeHub } = await import("../src/hub");

test("Android keeps capture open until finalization succeeds and executes one requested exit", async () => {
  const hub = makeHub("https://synthetic.example.invalid", true);
  let stopped = Promise.withResolvers<void>();
  const voice = hub.makeVoiceCapture(
    {
      updatePresence() {},
      audio: {
        async start() {},
        async pushPcmChunk() {},
        stop: () => stopped.promise,
        getStatus: () => ({ state: "idle" }),
      },
    },
    {
      async openMicrophone() {
        return { start() {}, async stop() {} };
      },
    },
  );
  const exits: string[] = [];
  try {
    await voice.start();
    const first = hub.afterCapture(() => exits.push("back"));
    const failure = new Error("Encerramento sem confirmação.");
    await Promise.resolve();
    expect(exits).toEqual([]);
    stopped.reject(failure);
    await first;
    expect(exits).toEqual([]);
    expect(hub.atoms.get(voice.state)).toMatchObject({ phase: "idle", error: failure.message });

    stopped = Promise.withResolvers<void>();
    await voice.start();
    const stopping = voice.stop();
    const retry = hub.afterCapture(() => exits.push("back"));
    void hub.afterCapture(() => exits.push("other"));
    expect(exits).toEqual([]);
    stopped.resolve();
    await Promise.all([retry, stopping]);
    expect(exits).toEqual(["back"]);
  } finally {
    await voice.dispose();
    hub.dispose();
  }
});

test("Android tracks active background capture and immediately stops it when hub access is invalidated", async () => {
  const hub = makeHub("https://synthetic.example.invalid", false);
  let recorderStops = 0;
  const voice = hub.makeVoiceCapture(
    {
      updatePresence() {},
      audio: {
        async start() {},
        async pushPcmChunk() {},
        async stop() {},
        getStatus: () => ({ state: "idle" }),
      },
    },
    {
      async openMicrophone() {
        return {
          start() {},
          async stop() {
            recorderStops += 1;
          },
        };
      },
    },
  );
  const capturingStates: boolean[] = [];
  const unsubscribe = hub.observeCapturing((active) => capturingStates.push(active));
  try {
    expect(hub.isCapturing()).toBe(false);
    await voice.start();
    expect(hub.isCapturing()).toBe(true);
    expect(capturingStates).toEqual([true]);

    // Session/vault lock or hub disconnect invalidates the hub and must tear down
    // active background microphone capture immediately.
    hub.invalidate();
    await Promise.resolve();
    expect(hub.isCapturing()).toBe(false);
    expect(capturingStates).toEqual([true, false]);
    expect(recorderStops).toBe(1);
  } finally {
    unsubscribe();
    await voice.dispose();
    hub.dispose();
  }
});
