import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Schema } from "effect";
import { PlumaEnvironmentResponseSchema } from "@pluma/contracts/environment";
import { MedCalcEvaluation, MedCalcHealth } from "@pluma/contracts/medcalc/http";
import {
  webSocketTicketPath,
  webSocketTicketProtocol,
  webSocketTicketSchema,
} from "@pluma/contracts/ws";
import { DesktopServerManager, resolveServerLaunchSpec } from "../src/server-manager";

const REPO_ROOT = resolve(import.meta.dir, "../../..");

function openAuthenticatedWebSocket(origin: string, cookie: string, protocol: string) {
  const url = origin.replace("http:", "ws:") + "/ws";
  const options = {
    protocols: [protocol],
    headers: { Origin: origin, Cookie: cookie },
  } satisfies Bun.WebSocketOptions;
  // @ts-expect-error -- The DOM library hides Bun's constructor overload for request headers.
  const socket = new WebSocket(url, options);
  const ready = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<CloseEvent>();

  socket.addEventListener("open", () => {
    socket.send(JSON.stringify({ type: "connection.hello", protocolVersion: 2 }));
  });
  socket.addEventListener("message", ({ data }) => {
    if (typeof data !== "string") return;
    const message: unknown = JSON.parse(data);
    if (
      typeof message === "object" &&
      message !== null &&
      "type" in message &&
      message.type === "connection.ready"
    ) {
      ready.resolve();
    }
  });
  socket.addEventListener("error", () => ready.reject(new Error("WebSocket connection failed")));
  socket.addEventListener("close", (event) => {
    ready.reject(
      new Error(`WebSocket closed before connection.ready: ${event.code} ${event.reason}`),
    );
    closed.resolve(event);
  });

  return { socket, ready: ready.promise, closed: closed.promise };
}

describe("DesktopServerManager", () => {
  test("resolves packaged binary paths and rejects missing binaries", () => {
    const dir = mkdtempSync(join(tmpdir(), "pluma-desktop-spec-"));
    try {
      expect(() =>
        resolveServerLaunchSpec({
          packaged: true,
          resourcesPath: dir,
        }),
      ).toThrow(/Executável do servidor/u);

      const serverDir = join(dir, "server");
      mkdirSync(serverDir, { recursive: true });
      const serverBin = join(serverDir, "pluma-health.exe");
      const leanBin = join(serverDir, "medcalc_native.exe");
      writeFileSync(serverBin, "");
      expect(() =>
        resolveServerLaunchSpec({
          packaged: true,
          resourcesPath: dir,
        }),
      ).toThrow(/Motor clínico Lean/u);

      writeFileSync(leanBin, "");
      const spec = resolveServerLaunchSpec({
        packaged: true,
        resourcesPath: dir,
        config: { port: 9123 },
      });
      expect(spec.command).toBe(serverBin);
      expect(spec.cwd).toBe(serverDir);
      expect(spec.args).toEqual([
        "--desktop-shell",
        "--no-open",
        "--shutdown-on-stdin-close",
        "--port",
        "9123",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("boots embedded server with desktopShell capability, serves native Lean MedCalc, and closes WebSockets with 1001 on stop", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pluma-desktop-manager-"));
    const vaultPath = join(dir, "clinic.plumavault");
    const options = {
      packaged: false,
      repoRoot: REPO_ROOT,
      bunExecutable: process.execPath,
      config: {
        vaultPath,
        host: "127.0.0.1",
        port: 0,
      },
    };
    let manager = new DesktopServerManager(options);

    let wsClient: ReturnType<typeof openAuthenticatedWebSocket> | undefined;

    try {
      let ready = await manager.start();
      expect(manager.isRunning).toBe(true);
      expect(ready.origin).toMatch(/^http:\/\/127\.0\.0\.1:[1-9]\d*$/u);
      expect(ready.port).toBeGreaterThan(0);

      const envResponse = await fetch(`${ready.origin}/api/environment`);
      expect(envResponse.status).toBe(200);
      const envPayload = Schema.decodeUnknownSync(PlumaEnvironmentResponseSchema)(
        await envResponse.json(),
      );
      expect(envPayload.environment.capabilities.desktopShell).toBe(true);

      const healthResponse = await fetch(`${ready.origin}/api/medcalc/health`);
      expect(healthResponse.status).toBe(200);
      const healthPayload = Schema.decodeUnknownSync(MedCalcHealth)(await healthResponse.json());
      expect(healthPayload.engineRuntime).toBe("lean-native");
      expect(healthPayload.calculatorsCount).toBeGreaterThan(100);

      const cageResponse = await fetch(`${ready.origin}/api/medcalc/calculators/cage/evaluate`, {
        method: "POST",
        headers: {
          Origin: ready.origin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ cutDown: true, annoyed: true, guilty: false, eyeOpener: false }),
      });
      expect(cageResponse.status).toBe(200);
      const cagePayload = Schema.decodeUnknownSync(MedCalcEvaluation)(await cageResponse.json());
      expect(cagePayload.engineRuntime).toBe("lean-native");
      expect(cagePayload.value).toMatchObject({ score: 2, isPositiveScreen: true });

      const post = (route: string, body: unknown, cookie?: string) =>
        fetch(`${ready.origin}${route}`, {
          method: "POST",
          headers: {
            Origin: ready.origin,
            "Content-Type": "application/json",
            ...(cookie ? { Cookie: cookie } : {}),
          },
          body: JSON.stringify(body),
        });

      const passphrase = "SYNTHETIC_DESKTOP_MANAGER_RECOVERY";
      const created = await post("/api/vault/create", { passphrase });
      expect(created.status).toBe(201);

      const admin = {
        name: "Desktop Test Admin",
        email: "desktop-manager@example.invalid",
        password: "SYNTHETIC_DESKTOP_MANAGER_PASSWORD",
      };
      expect((await post("/api/setup/admin", admin)).status).toBe(201);

      const login = await post("/api/auth/sign-in/password", {
        email: admin.email,
        password: admin.password,
      });
      expect(login.status).toBe(200);
      const cookie = login.headers
        .getSetCookie()
        .map((entry) => entry.split(";")[0])
        .join("; ");

      const ticketResponse = await post(webSocketTicketPath, { purpose: "events" }, cookie);
      expect(ticketResponse.status).toBe(201);
      const ticket = Schema.decodeUnknownSync(webSocketTicketSchema)(await ticketResponse.json());
      const protocol = webSocketTicketProtocol + ticket.ticket;

      wsClient = openAuthenticatedWebSocket(ready.origin, cookie, protocol);
      await wsClient.ready;

      const firstStop = manager.stop();
      expect(manager.stop()).toBe(firstStop);
      const { code, reason } = await wsClient.closed;
      expect({ code, reason }).toEqual({ code: 1001, reason: "Servidor encerrando" });

      await firstStop;
      expect(manager.isRunning).toBe(false);
      await expect(fetch(`${ready.origin}/healthz`)).rejects.toThrow();
      manager = new DesktopServerManager(options);
      ready = await manager.start();
      const reopened = await post("/api/vault/unlock", { passphrase });
      expect(reopened.status).toBe(200);
      expect(await reopened.json()).toMatchObject({ state: "unlocked" });
      expect(
        (
          await post("/api/auth/sign-in/password", {
            email: admin.email,
            password: admin.password,
          })
        ).status,
      ).toBe(200);
    } finally {
      wsClient?.socket.close();
      await manager.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);
});
