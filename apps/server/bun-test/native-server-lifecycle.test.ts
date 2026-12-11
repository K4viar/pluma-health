import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { startNativeApplication } from "../src/server";
import { issueWebSocketProtocol } from "./native-http-helpers";
test("native application closes authenticated sockets, drains HTTP, releases its vault lease and shuts down idempotently", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pluma-native-shutdown-")),
    path = join(directory, "clinic.plumavault");
  const app = await startNativeApplication({ vaultPath: path, port: 0 });
  let socket: WebSocket | undefined;
  const post = (route: string, body: unknown) =>
    fetch(app.url + route, {
      method: "POST",
      headers: { Origin: app.url, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    expect((await fetch(app.url + "/healthz")).ok).toBe(true);
    expect(
      (await post("/api/vault/create", { passphrase: "SYNTHETIC_SHUTDOWN_RECOVERY" })).status,
    ).toBe(201);
    const credentials = {
      name: "Shutdown Test Admin",
      email: "shutdown@example.invalid",
      password: "SYNTHETIC_SHUTDOWN_PASSWORD",
    };
    expect((await post("/api/setup/admin", credentials)).ok).toBe(true);
    const login = await post("/api/auth/sign-in/password", {
      email: credentials.email,
      password: credentials.password,
    });
    expect(login.ok).toBe(true);
    const cookie = login.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    socket = new WebSocket(
      app.url.replace("http:", "ws:") + "/ws",
      [await issueWebSocketProtocol(app.url, cookie)],
      {
        headers: { Cookie: cookie, Origin: app.url },
      },
    );
    const connected = new Promise<void>((resolve, reject) => {
      socket!.once("open", () =>
        socket!.send(JSON.stringify({ type: "connection.hello", protocolVersion: 2 })),
      );
      socket!.on("message", (value) => {
        if (!Buffer.isBuffer(value)) throw new Error("Expected a WebSocket buffer");
        const message: unknown = JSON.parse(value.toString());
        if (
          message &&
          typeof message === "object" &&
          "type" in message &&
          message.type === "connection.ready"
        )
          resolve();
      });
      socket!.once("error", reject);
    });
    await connected;
    const closed = new Promise<{ code: number; reason: string }>((resolve) =>
      socket!.once("close", (code, reason) => resolve({ code, reason: reason.toString() })),
    );
    const first = app.shutdown();
    expect(app.shutdown()).toBe(first);
    expect(await closed).toEqual({ code: 1001, reason: "Servidor encerrando" });
    await first;
    await expect(fetch(app.url + "/healthz")).rejects.toThrow();
    const reopened = await startNativeApplication({ vaultPath: path, port: 0 });
    try {
      expect((await fetch(reopened.url + "/healthz")).ok).toBe(true);
    } finally {
      await reopened.shutdown();
    }
  } finally {
    socket?.terminate();
    await app.shutdown();
    rmSync(directory, { recursive: true, force: true });
  }
}, 15000);
