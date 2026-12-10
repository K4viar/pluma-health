import { describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Schema } from "effect";
import { PlumaEnvironmentResponseSchema } from "@medsuite/contracts/environment";
import { MedCalcEvaluation, MedCalcHealth } from "@medsuite/contracts/medcalc/http";
import {
  webSocketTicketPath,
  webSocketTicketProtocol,
  webSocketTicketSchema,
} from "@medsuite/contracts/ws";
import { DesktopServerManager, resolveServerLaunchSpec } from "../src/server-manager";

const REPO_ROOT = resolve(import.meta.dir, "../../..");

function encodeMaskedTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  if (payload.length > 125) {
    throw new Error("Synthetic test frame exceeds single-byte length");
  }
  const mask = randomBytes(4);
  const frame = Buffer.alloc(2 + 4 + payload.length);
  frame[0] = 0x81;
  frame[1] = 0x80 | payload.length;
  mask.copy(frame, 2);
  for (let index = 0; index < payload.length; index += 1) {
    frame[6 + index] = (payload[index] ?? 0) ^ (mask[index % 4] ?? 0);
  }
  return frame;
}

function parseServerFrames(buffer: Buffer): {
  readonly frames: { readonly opcode: number; readonly payload: Buffer }[];
  readonly rest: Buffer;
} {
  const frames: { readonly opcode: number; readonly payload: Buffer }[] = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const first = buffer[offset] ?? 0;
    const second = buffer[offset + 1] ?? 0;
    const opcode = first & 0x0f;
    let length = second & 0x7f;
    let headerSize = 2;
    if (length === 126) {
      if (offset + 4 > buffer.length) break;
      length = buffer.readUInt16BE(offset + 2);
      headerSize = 4;
    } else if (length === 127) {
      if (offset + 10 > buffer.length) break;
      length = Number(buffer.readBigUInt64BE(offset + 2));
      headerSize = 10;
    }
    if (offset + headerSize + length > buffer.length) break;
    frames.push({
      opcode,
      payload: buffer.subarray(offset + headerSize, offset + headerSize + length),
    });
    offset += headerSize + length;
  }
  return { frames, rest: buffer.subarray(offset) };
}

function openAuthenticatedWebSocket(origin: string, cookie: string, protocol: string) {
  const url = new URL(origin);
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  const key = randomBytes(16).toString("base64");
  const expectedAccept = createHash("sha1")
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest("base64");

  const socket = createConnection({ host: url.hostname, port });
  let handshakeDone = false;
  let pending: Buffer = Buffer.alloc(0);

  const ready = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<{ readonly code: number; readonly reason: string }>();

  socket.on("connect", () => {
    const request = [
      "GET /ws HTTP/1.1",
      `Host: ${url.host}`,
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Origin: ${origin}`,
      `Cookie: ${cookie}`,
      `Sec-WebSocket-Key: ${key}`,
      "Sec-WebSocket-Version: 13",
      `Sec-WebSocket-Protocol: ${protocol}`,
      "",
      "",
    ].join("\r\n");
    socket.write(request);
  });

  socket.on("data", (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    if (!handshakeDone) {
      const headerEnd = pending.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;
      const headersText = pending.subarray(0, headerEnd).toString("utf8");
      if (
        !headersText.startsWith("HTTP/1.1 101 ") ||
        !headersText.includes(`Sec-WebSocket-Accept: ${expectedAccept}`)
      ) {
        ready.reject(new Error(`WebSocket handshake failed: ${headersText}`));
        socket.destroy();
        return;
      }
      handshakeDone = true;
      pending = pending.subarray(headerEnd + 4);
      socket.write(
        encodeMaskedTextFrame(JSON.stringify({ type: "connection.hello", protocolVersion: 2 })),
      );
    }

    const parsed = parseServerFrames(pending);
    pending = Buffer.from(parsed.rest);
    for (const frame of parsed.frames) {
      if (frame.opcode === 0x1) {
        const message: unknown = JSON.parse(frame.payload.toString("utf8"));
        if (
          typeof message === "object" &&
          message !== null &&
          "type" in message &&
          message.type === "connection.ready"
        ) {
          ready.resolve();
        }
      } else if (frame.opcode === 0x8 && frame.payload.length >= 2) {
        const code = frame.payload.readUInt16BE(0);
        const reason = frame.payload.subarray(2).toString("utf8");
        closed.resolve({ code, reason });
      }
    }
  });

  socket.on("error", (error) => {
    ready.reject(error);
    closed.reject(error);
  });

  return {
    ready: ready.promise,
    closed: closed.promise,
    destroy: () => socket.destroy(),
  };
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
      const serverBin = join(
        serverDir,
        process.platform === "win32" ? "pep-local.exe" : "pep-local",
      );
      const leanBin = join(
        serverDir,
        process.platform === "win32" ? "medcalc_native.exe" : "medcalc_native",
      );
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
    const vaultPath = join(dir, "clinic.pepvault");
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
      const closeEvent = await wsClient.closed;
      expect(closeEvent).toEqual({ code: 1001, reason: "Servidor encerrando" });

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
      wsClient?.destroy();
      await manager.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);
});
