import { expect, test } from "bun:test";
import { capturePrintMock, mockDeviceEventEmitter } from "./native-modules";
import { watchWorkspaceAccess } from "../src/workspace-access";

const { makeHub } = await import("../src/hub");
const { openNativeMicrophone } = await import("../src/native-microphone");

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

test("replacing hub.makeVoiceCapture disposes and unsubscribes the previous capture", async () => {
  const hub = makeHub("https://synthetic.example.invalid", false);
  let firstStops = 0;
  let secondStops = 0;
  const first = hub.makeVoiceCapture(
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
            firstStops += 1;
          },
        };
      },
    },
  );
  await first.start();
  expect(hub.isCapturing()).toBe(true);

  const second = hub.makeVoiceCapture(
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
            secondStops += 1;
          },
        };
      },
    },
  );
  try {
    await Promise.resolve();
    expect(firstStops).toBe(1);
    expect(hub.isCapturing()).toBe(false);
    await second.start();
    expect(hub.isCapturing()).toBe(true);
    hub.invalidate();
    await Promise.resolve();
    expect(secondStops).toBe(1);
  } finally {
    await second.dispose();
    hub.dispose();
  }
});

test("capture stops mic hardware before server finalization and releases background service after", async () => {
  const hub = makeHub("https://synthetic.example.invalid", true);
  const events: string[] = [];
  const serverStopStarted = Promise.withResolvers<void>();
  const serverStop = Promise.withResolvers<void>();
  const voice = hub.makeVoiceCapture(
    {
      updatePresence() {},
      audio: {
        async start() {},
        async pushPcmChunk() {},
        stop: async () => {
          events.push("audio.stop.begin");
          serverStopStarted.resolve();
          await serverStop.promise;
          events.push("audio.stop.end");
        },
        getStatus: () => ({ state: "idle" }),
      },
    },
    {
      async openMicrophone() {
        return {
          start() {},
          async stop() {
            events.push("recorder.stop");
          },
          releaseBackground() {
            events.push("recorder.releaseBackground");
          },
        };
      },
    },
  );
  try {
    await voice.start();
    const stopping = voice.stop();
    await serverStopStarted.promise;
    expect(events).toEqual(["recorder.stop", "audio.stop.begin"]);
    serverStop.resolve();
    await stopping;
    expect(events).toEqual([
      "recorder.stop",
      "audio.stop.begin",
      "audio.stop.end",
      "recorder.releaseBackground",
    ]);
  } finally {
    await voice.dispose();
    hub.dispose();
  }
});

test("openNativeMicrophone filters events by capture token and splits audio stop from service release", async () => {
  const calls: string[] = [];
  const previous = { ...capturePrintMock };
  capturePrintMock.startCapture = async (token) => {
    calls.push(`start:${token}`);
  };
  capturePrintMock.stopAudio = (token) => {
    calls.push(`stopAudio:${token}`);
  };
  capturePrintMock.stopCapture = (token) => {
    calls.push(`stopCapture:${token ?? "null"}`);
  };
  try {
    const receivedFrames: number[] = [];
    const receivedErrors: string[] = [];
    let stopRequestedCount = 0;
    const controller = new AbortController();
    const mic = openNativeMicrophone({
      token: "session-B",
      signal: controller.signal,
      onFrame: (pcm) => receivedFrames.push(pcm.byteLength),
      onError: (message) => receivedErrors.push(message),
      onStopRequested: () => {
        stopRequestedCount += 1;
      },
    });
    mic.start();
    // Stale events from session-A must be ignored completely.
    mockDeviceEventEmitter.emit("pluma.capture.pcm", { token: "session-A", frame: "AAAA" });
    mockDeviceEventEmitter.emit("pluma.capture.error", { token: "session-A", message: "stale" });
    mockDeviceEventEmitter.emit("pluma.capture.stopRequested", { token: "session-A" });
    expect(receivedFrames).toEqual([]);
    expect(receivedErrors).toEqual([]);
    expect(stopRequestedCount).toBe(0);

    // Matching session-B events are delivered.
    mockDeviceEventEmitter.emit("pluma.capture.pcm", { token: "session-B", frame: "AAAA" });
    mockDeviceEventEmitter.emit("pluma.capture.stopRequested", { token: "session-B" });
    expect(receivedFrames).toEqual([3]);
    expect(stopRequestedCount).toBe(1);

    await mic.stop();
    mic.releaseBackground();
    expect(calls).toEqual(["start:session-B", "stopAudio:session-B", "stopCapture:session-B"]);
  } finally {
    Object.assign(capturePrintMock, previous);
  }
});

test("watchWorkspaceAccess grants brief reconnect grace during capture but still fails closed on auth-error", async () => {
  const hub = makeHub("https://synthetic.example.invalid", false);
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
        return { start() {}, async stop() {} };
      },
    },
  );
  const losses: string[] = [];
  const access = watchWorkspaceAccess(hub, (reason) => losses.push(reason), undefined, {
    captureDisconnectGraceMs: 40,
  });
  try {
    await voice.start();
    expect(hub.isCapturing()).toBe(true);

    // Transient reconnect recovers within the grace window without killing capture.
    access.connectionChanged("reconnecting");
    expect(losses).toEqual([]);
    expect(hub.isCapturing()).toBe(true);
    access.connectionChanged("connected");
    await Bun.sleep(60);
    expect(losses).toEqual([]);
    expect(hub.isCapturing()).toBe(true);

    // Auth-error always revokes immediately even while capturing.
    access.connectionChanged("auth-error");
    expect(losses).toEqual(["denied"]);
    expect(hub.isCapturing()).toBe(false);
  } finally {
    access.dispose();
    await voice.dispose();
    hub.dispose();
  }
});

test("watchWorkspaceAccess invalidates capture when reconnect grace window expires", async () => {
  const hub = makeHub("https://synthetic.example.invalid", false);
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
        return { start() {}, async stop() {} };
      },
    },
  );
  const losses: string[] = [];
  const access = watchWorkspaceAccess(hub, (reason) => losses.push(reason), undefined, {
    captureDisconnectGraceMs: 25,
  });
  try {
    await voice.start();
    access.connectionChanged("reconnecting");
    expect(losses).toEqual([]);
    await Bun.sleep(50);
    expect(losses).toEqual(["disconnected"]);
    expect(hub.isCapturing()).toBe(false);
  } finally {
    access.dispose();
    await voice.dispose();
    hub.dispose();
  }
});
