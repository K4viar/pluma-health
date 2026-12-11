import { expect } from "bun:test";
import type { AssistantXmlHttpRequest } from "@pluma/client-runtime/assistant";
import type { Fetch } from "@pluma/client-runtime/rpc";
import { createNativeHttpFixture } from "../../server/bun-test/native-http-helpers";
import { snapshotSelectors } from "./native-modules";

const { makeHub } = await import("../src/hub");

export async function createAndroidFixture(
  options?: Parameters<typeof createNativeHttpFixture>[0],
  createXhr?: () => AssistantXmlHttpRequest,
) {
  const api = await createNativeHttpFixture(options);
  const origin = "https://" + crypto.randomUUID() + ".example.invalid";
  let cookie = "";
  const fetchNative: Fetch = async (input, init) => {
    const source = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    expect(source.origin).toBe(origin);
    const headers = new Headers(init?.headers);
    expect(headers.get("Origin")).toBe(origin);
    expect(headers.get("X-Pluma-Android-Cookie-Epoch")).toBe("0");
    headers.set("Origin", api.origin);
    headers.set("Cookie", cookie);
    const response = await fetch(api.origin + source.pathname + source.search, {
      ...init,
      headers,
    });
    const cookies = response.headers.getSetCookie();
    if (cookies.length) cookie = cookies.map((value) => value.split(";")[0]).join("; ");
    return response;
  };
  const hub = makeHub(origin, false, { fetch: fetchNative, ...(createXhr && { createXhr }) });
  const login = async () => {
    await hub.vault.signInPassword({ identifier: api.admin.email, password: api.admin.password });
    expect(await hub.vault.session()).toMatchObject({ authenticated: true });
  };
  const openSocket = (address: URL, protocols: string[]) => {
    const target = new URL(address.pathname + address.search, api.origin.replace(/^http/u, "ws"));
    const socketOptions: Bun.WebSocketOptions = {
      protocols,
      headers: { Origin: api.origin, Cookie: cookie },
    };
    const socket: unknown = Reflect.construct(WebSocket, [target, socketOptions]);
    if (!(socket instanceof WebSocket)) throw new Error("Expected Bun WebSocket");
    return socket;
  };
  return {
    api,
    hub,
    openSocket,
    login,
    cookie: () => cookie,
    async close() {
      snapshotSelectors.delete(origin);
      hub.dispose();
      await api.close();
    },
  };
}

export function eventually(check: () => unknown, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  const retry = async (): Promise<void> => {
    try {
      await check();
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await Bun.sleep(15);
      await retry();
    }
  };
  return retry();
}
