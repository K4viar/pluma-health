import { describe, expect, test } from "bun:test";
import { measurePcmVoiceLevel } from "../src";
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
  test("encodes and parses fragment connect links (web and app scheme) with multi-route priority", () => {
    const token = "pluma-abcdefghijklmnopqrstuvwxyz012345";
    const routes = [
      { url: "http://192.168.15.42:8787", provider: "lan" as const, label: "LAN" },
      { url: "https://clinica.example.ts.net", provider: "tailscale" as const, label: "Tailscale" },
    ];

    const autoOrder = prioritizeConnectRoutes(routes, "auto");
    expect(autoOrder.map((route) => route.url)).toEqual([
      "https://clinica.example.ts.net",
      "http://192.168.15.42:8787",
    ]);

    const lanFirst = prioritizeConnectRoutes(routes, "lan-first");
    expect(lanFirst.map((route) => route.url)).toEqual([
      "http://192.168.15.42:8787",
      "https://clinica.example.ts.net",
    ]);

    const webLink = encodeConnectLink({ token, endpoints: routes, label: "Clínica Central" });
    expect(webLink.startsWith("https://clinica.example.ts.net/pairing#connect=")).toBe(true);
    const parsedWeb = parseConnectLink(webLink);
    expect(parsedWeb).not.toBeNull();
    expect(parsedWeb?.token).toBe(token);
    expect(parsedWeb?.label).toBe("Clínica Central");
    expect(parsedWeb?.endpoints.map((route) => route.url)).toEqual([
      "https://clinica.example.ts.net",
      "http://192.168.15.42:8787",
    ]);

    const appLink = encodeConnectLink({
      token,
      endpoints: routes,
      label: "Clínica Central",
      scheme: "app",
    });
    expect(appLink.startsWith("plumahealth://connect#connect=")).toBe(true);
    expect(parseConnectLink(appLink)?.token).toBe(token);

    const routeOnlyLink = encodeConnectLink({ endpoints: routes, label: "Sem token" });
    const parsedRouteOnly = parseConnectLink(routeOnlyLink);
    expect(parsedRouteOnly?.token).toBeUndefined();
    expect(parsedRouteOnly?.endpoints.length).toBe(2);

    const saved = parseSavedRoutes(serializeSavedRoutes(routes));
    expect(saved.length).toBe(2);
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
