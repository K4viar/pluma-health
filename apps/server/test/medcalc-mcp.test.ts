import { afterAll, expect, it } from "bun:test";

import {
  createNativeLeanEngineAdapter,
  PersistentLeanNativePool,
} from "@medsuite/medcalc-core/lean/native";
import { createMedCalcRoutes } from "../src/medcalc/app";
import { API_VERSION } from "@medsuite/medcalc-core/mcp/version";

const adapter = createNativeLeanEngineAdapter(new PersistentLeanNativePool({ size: 2 }));
const handleRequest = createMedCalcRoutes(async () => adapter, "http://localhost").fetch;

afterAll(() => adapter.dispose?.());

function postMcp(body: string, contentType = "application/json") {
  return handleRequest(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: { accept: "application/json, text/event-stream", "content-type": contentType },
      body,
    }),
  );
}

function rpc(method: string, params?: Record<string, unknown>) {
  return postMcp(JSON.stringify({ jsonrpc: "2.0", id: "request", method, params }));
}

it("negotiates MCP, discovers read-only Lean tools and returns structured clinical envelopes", async () => {
  await Promise.all(
    ["2025-03-26", "2025-06-18", "2025-11-25"].map(async (protocolVersion) => {
      const response = await rpc("initialize", {
        protocolVersion,
        capabilities: {},
        clientInfo: { name: "medcalc-contract-client", version: "1.0.0" },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await response.json()).toEqual({
        jsonrpc: "2.0",
        id: "request",
        result: {
          protocolVersion,
          serverInfo: { name: "medcalc-lean", version: API_VERSION },
          capabilities: { tools: { listChanged: false } },
        },
      });
    }),
  );

  const notification = await postMcp('{"jsonrpc":"2.0","method":"notifications/initialized"}');
  expect(notification.status).toBe(202);
  expect(await notification.text()).toBe("");
  expect(await (await rpc("ping")).json()).toEqual({ jsonrpc: "2.0", id: "request", result: {} });

  const listed = await (await rpc("tools/list")).json();
  const catalog = await (
    await handleRequest(new Request("http://localhost/api/medcalc/calculators"))
  ).json();
  expect(listed.result.tools).toHaveLength(catalog.count);
  expect(listed.result.tools).toContainEqual({
    name: "pressao_arterial_media_pam",
    title: expect.any(String),
    description: expect.any(String),
    inputSchema: expect.objectContaining({ type: "object" }),
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  });

  const name = "pressao_arterial_media_pam";
  const valid = await rpc("tools/call", {
    name,
    arguments: { systolicBpMmHg: 120, diastolicBpMmHg: 60 },
  });
  expect(valid.status).toBe(200);
  const { result } = await valid.json();
  expect(result.isError).toBe(false);
  expect(result.structuredContent).toMatchObject({
    ok: true,
    engineRuntime: "lean-native",
    calculatorId: "pressao-arterial-media-pam",
    value: { mapMmHg: 80 },
  });
  expect(result.content).toEqual([
    { type: "text", text: JSON.stringify(result.structuredContent) },
  ]);

  const legacy = await rpc("tools/call", {
    name: "medcalc_" + name,
    arguments: { systolicBpMmHg: 120, diastolicBpMmHg: 60 },
  });
  expect(await legacy.json()).toMatchObject({ error: { code: -32602 } });
  expect(
    listed.result.tools.some((tool: { name: string }) => tool.name.startsWith("medcalc_")),
  ).toBe(false);

  const invalid = await rpc("tools/call", {
    name,
    arguments: { systolicBpMmHg: 80, diastolicBpMmHg: 80 },
  });
  expect(await invalid.json()).toMatchObject({
    result: { isError: true, structuredContent: { ok: false, code: "INVALID_INPUT" } },
  });

  expect(await (await rpc("tools/call", { name: "missing", arguments: {} })).json()).toMatchObject({
    id: "request",
    error: { code: -32602 },
  });
});

it("rejects malformed MCP messages and HTTP bodies", async () => {
  expect(await (await postMcp("{")).json()).toMatchObject({ id: null, error: { code: -32700 } });
  expect(await (await postMcp("{}")).json()).toMatchObject({ id: null, error: { code: -32600 } });
  expect(await (await rpc("missing")).json()).toMatchObject({
    id: "request",
    error: { code: -32601 },
  });
  expect(await (await rpc("tools/call", { name: "cage", arguments: [] })).json()).toMatchObject({
    id: "request",
    error: { code: -32602 },
  });
  expect((await postMcp("{}", "text/plain")).status).toBe(415);
  expect((await postMcp(" ".repeat(64 * 1024 + 1))).status).toBe(413);
});
