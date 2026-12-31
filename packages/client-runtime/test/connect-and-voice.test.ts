import { describe, expect, test } from "bun:test";
import { makeClientRuntime, measurePcmVoiceLevel, type VoiceCapturePlatform } from "../src";
import type { EncounterRealtimeClient } from "../src/realtime";
import { encodeQrMatrix } from "@pluma/shared/qr-svg";
import {
  classifyOriginProvider,
  encodeConnectLink,
  parseConnectLink,
  prioritizeConnectRoutes,
  probeConnectRoutes,
  serializeSavedRoutes,
  parseSavedRoutes,
} from "../src/connection";
import type { Fetch } from "../src/rpc";

const fakeFallbackFetch: Fetch = async (input) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith("https://unreachable.tailnet.ts.net")) {
    throw new Error("Tailscale indisponível");
  }
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
};

describe("T3-Connect-style QR connect links and voice level metering", () => {
  test("a phone QR carries the preferred HTTPS route and alternate clinic addresses", () => {
    const token = "pluma-" + "x".repeat(32);
    const endpoints = [
      {
        url: "https://computador-consultorio.clinica-sintetica.ts.net:8443",
        provider: "tailscale" as const,
        label: "Tailscale HTTPS",
      },
      {
        url: "https://192.168.254.100:8443",
        provider: "lan" as const,
        label: "Rede local (HTTPS)",
      },
      {
        url: "https://server.clinica.invalid:8443",
        provider: "manual" as const,
        label: "Endereço HTTPS",
      },
    ];
    const link = encodeConnectLink({ token, endpoints, label: "Pluma Health" });
    expect(encodeQrMatrix(link).length).toBeGreaterThan(0);
    const decoded = parseConnectLink(link);
    expect(decoded?.token).toBe(token);
    expect(decoded?.endpoints.map(({ url, provider }) => ({ url, provider }))).toEqual(
      endpoints.map(({ url, provider }) => ({ url, provider })),
    );
    expect(new URL(link).search).toBe("");
    expect(parseConnectLink(link.replace(endpoints[0]!.url, endpoints[1]!.url))).toBeNull();
  });

  test("encodes and parses HTTPS fragment connect links with multi-route priority", () => {
    const token = "pluma-abcdefghijklmnopqrstuvwxyz012345";
    const routes = [
      { url: "http://192.168.15.42:8787", provider: "lan" as const, label: "LAN" },
      { url: "https://clinica.local", provider: "lan" as const },
      { url: "https://clinica.example.ts.net", provider: "tailscale" as const, label: "Tailscale" },
      { url: "https://127.0.0.1:8787", provider: "loopback" as const },
    ];

    const autoOrder = prioritizeConnectRoutes(routes, "auto");
    expect(autoOrder.map((route) => route.url)).toEqual([
      "https://clinica.example.ts.net",
      "https://clinica.local",
      "http://192.168.15.42:8787",
      "https://127.0.0.1:8787",
    ]);

    const lanFirst = prioritizeConnectRoutes(routes, "lan-first");
    expect(lanFirst.map((route) => route.url)).toEqual([
      "https://clinica.local",
      "http://192.168.15.42:8787",
      "https://clinica.example.ts.net",
      "https://127.0.0.1:8787",
    ]);

    const webLink = encodeConnectLink(
      { token, endpoints: routes, label: "Clínica Central" },
      "auto",
    );
    expect(webLink.startsWith("https://clinica.example.ts.net/pairing#connect=")).toBe(true);
    const parsedWeb = parseConnectLink(webLink);
    expect(parsedWeb).not.toBeNull();
    expect(parsedWeb?.token).toBe(token);
    expect(parsedWeb?.label).toBe("Clínica Central");
    expect(parsedWeb?.endpoints.map((route) => route.url)).toEqual([
      "https://clinica.example.ts.net",
      "https://clinica.local",
    ]);
    expect(
      parseConnectLink(webLink.replace("clinica.example.ts.net", "other.example.ts.net")),
    ).toBeNull();
    expect(() => encodeConnectLink({ token, endpoints: [routes[0]!, routes[3]!] })).toThrow();

    const routeOnlyLink = encodeConnectLink({ endpoints: routes, label: "Sem token" });
    const parsedRouteOnly = parseConnectLink(routeOnlyLink);
    expect(parsedRouteOnly?.token).toBeUndefined();
    expect(parsedRouteOnly?.endpoints.length).toBe(2);

    const saved = parseSavedRoutes(serializeSavedRoutes(routes));
    expect(saved.length).toBe(4);
    expect(classifyOriginProvider("https://clinica.example.ts.net")).toBe("tailscale");
    expect(classifyOriginProvider("http://100.88.14.9:8787")).toBe("tailscale");
    expect(classifyOriginProvider("http://192.168.15.42:8787")).toBe("lan");
  });

  test("falls back seamlessly to next route when primary Tailscale route is unreachable", async () => {
    const result = await probeConnectRoutes(
      [
        { url: "https://unreachable.tailnet.ts.net", provider: "tailscale", label: "Tailscale" },
        { url: "https://clinica.lan.local", provider: "lan", label: "LAN HTTPS" },
      ],
      { fetch: fakeFallbackFetch, requireHttps: true, timeoutMs: 1000 },
    );

    expect(result.active?.url).toBe("https://clinica.lan.local");
    expect(result.results.length).toBe(2);
    expect(result.results[0]?.reachable).toBe(false);
    expect(result.results[1]?.reachable).toBe(true);
  });

  test("measures silent and active 16 kHz PCM audio levels accurately", () => {
    const silence = new Int16Array(4000);
    expect(measurePcmVoiceLevel(silence)).toBe(0);

    const speech = new Int16Array(4000);
    for (let i = 0; i < speech.length; i++) {
      speech[i] = Math.round(Math.sin(i * 0.12) * 8000);
    }
    const level = measurePcmVoiceLevel(speech);
    expect(level).toBeGreaterThan(0.4);
    expect(level).toBeLessThanOrEqual(1);

    const bytes = new Uint8Array(speech.buffer, speech.byteOffset, speech.byteLength);
    expect(measurePcmVoiceLevel(bytes)).toBe(level);
  });
});

function audioClient(): Pick<EncounterRealtimeClient, "audio" | "updatePresence"> {
  return {
    audio: {
      start: async () => {},
      pushPcmChunk: async () => {},
      stop: async () => {},
      getStatus: () => ({ state: "idle" }),
    },
    updatePresence: () => {},
  };
}

function microphone() {
  let stopped = 0;
  const platform: VoiceCapturePlatform = {
    async openMicrophone() {
      return {
        start() {},
        async stop() {
          stopped++;
        },
      };
    },
  };
  return { platform, stopCount: () => stopped };
}

test("stopping a recording during connection releases an open microphone", async () => {
  const runtime = makeClientRuntime();
  const starting = Promise.withResolvers<void>();
  const connected = Promise.withResolvers<void>();
  const client = audioClient();
  client.audio.start = () => {
    starting.resolve();
    return connected.promise;
  };
  const mic = microphone();
  const capture = runtime.makeVoiceCapture(client, mic.platform);
  const started = capture.start();
  try {
    await starting.promise;
    await capture.stop();
    expect(mic.stopCount()).toBe(1);
  } finally {
    connected.resolve();
    await started;
    await runtime.dispose();
  }
  expect(mic.stopCount()).toBe(1);
});

test("disposing the client runtime releases its microphone", async () => {
  const runtime = makeClientRuntime();
  const mic = microphone();
  const capture = runtime.makeVoiceCapture(audioClient(), mic.platform);
  await capture.start();
  expect(runtime.atoms.get(capture.state).phase).toBe("recording");
  await runtime.dispose();
  await capture.dispose();
  expect(mic.stopCount()).toBe(1);
});
