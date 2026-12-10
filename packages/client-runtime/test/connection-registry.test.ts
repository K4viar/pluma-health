import type {
  PlumaAccessEndpoint,
  PlumaEnvironmentResponse,
} from "@medsuite/contracts/environment";
import { describe, expect, it } from "bun:test";
import { createConnectionRegistry, resolveConnectionProfile } from "../src/connection/index";

const environment: PlumaEnvironmentResponse = {
  environment: {
    environmentId: "local",
    label: "Pluma Health",
    serverVersion: "0.1.0",
    platform: { os: "windows", arch: "x64" },
    capabilities: {
      encryptedDatabase: true,
      localOnly: false,
      lanAccess: true,
      tailscaleAccess: true,
      backup: true,
      restore: true,
      localAi: false,
      desktopShell: false,
    },
  },
  endpoints: [
    endpoint("manual", "manual", "unknown"),
    endpoint("tailscale", "tailscale", "unknown"),
    endpoint("lan", "lan", "unknown"),
    endpoint("localhost", "loopback", "available", true),
  ],
  status: "ready",
};

const resolve = (endpoints: PlumaAccessEndpoint[]) =>
  resolveConnectionProfile({
    environment: environment.environment,
    endpoints,
    savedEndpointId: "foreign",
    trustedOrigin: "https://clinic.example/",
  });

describe("connection registry", () => {
  it("uses a saved reachable endpoint before the default priority", () => {
    const profile = resolveConnectionProfile({
      environment: environment.environment,
      endpoints: environment.endpoints,
      savedEndpointId: "tailscale",
    });

    expect(profile?.endpointId).toBe("tailscale");
  });

  it("prefers loopback, then LAN, Tailscale, and manual endpoints", () => {
    expect(
      resolveConnectionProfile({
        environment: environment.environment,
        endpoints: environment.endpoints,
      })?.endpointId,
    ).toBe("localhost");

    expect(
      resolveConnectionProfile({
        environment: environment.environment,
        endpoints: environment.endpoints.filter((candidate) => candidate.id !== "localhost"),
      })?.endpointId,
    ).toBe("lan");
  });

  it("selects only endpoints on the trusted HTTP and WebSocket origin", () => {
    const eligible = {
      ...endpoint("clinic", "manual", "available"),
      httpBaseUrl: "https://clinic.example",
      wsBaseUrl: "wss://clinic.example",
    };
    const foreign = { ...eligible, id: "foreign", wsBaseUrl: "wss://other.example" };
    const downgrade = { ...eligible, id: "downgrade", wsBaseUrl: "ws://clinic.example" };
    const untrustedHttp = { ...eligible, id: "other", httpBaseUrl: "https://other.example" };
    expect(resolve([foreign, downgrade, untrustedHttp])).toBeNull();
    expect(resolve([foreign, downgrade, untrustedHttp, eligible])?.endpointId).toBe("clinic");
  });

  it("tracks the active profile without persisting it implicitly", () => {
    const local = resolveConnectionProfile({
      environment: environment.environment,
      endpoints: environment.endpoints,
    });
    const remote = resolveConnectionProfile({
      environment: environment.environment,
      endpoints: environment.endpoints,
      savedEndpointId: "tailscale",
    });
    expect(local).not.toBeNull();
    expect(remote).not.toBeNull();
    if (!local || !remote) {
      return;
    }

    const registry = createConnectionRegistry([local], local.id);
    registry.upsert(remote);
    expect(registry.activate(remote.id)).toEqual(remote);
    expect(registry.getActive()).toEqual(remote);
    registry.remove(remote.id);
    expect(registry.getActive()).toBeNull();
  });
});

function endpoint(
  id: string,
  provider: PlumaAccessEndpoint["provider"],
  status: PlumaAccessEndpoint["status"],
  isDefault = false,
): PlumaAccessEndpoint {
  return {
    id,
    label: id,
    provider,
    httpBaseUrl: `http://${id}.test:8787`,
    wsBaseUrl: `ws://${id}.test:8787`,
    reachability:
      provider === "loopback" ? "loopback" : provider === "tailscale" ? "tailnet" : "lan",
    status,
    ...(isDefault ? { isDefault } : {}),
  };
}
