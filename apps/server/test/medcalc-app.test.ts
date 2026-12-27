import { afterAll, describe, expect, it } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { Schema } from "effect";

import {
  createNativeLeanEngineAdapter,
  PersistentLeanNativePool,
  PersistentLeanNativeWorker,
} from "@pluma/medcalc-core/lean/native";

import { API_VERSION, createMedCalcRoutes } from "../src/medcalc/app";

const worker = new PersistentLeanNativeWorker();
const adapter = createNativeLeanEngineAdapter(worker);
const handleRequest = createMedCalcRoutes(async () => adapter).fetch;

const post = (path: string, body: string) =>
  handleRequest(
    new Request("http://localhost" + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    }),
  );

afterAll(async () => {
  await adapter.dispose?.();
});

describe("MedCalc Lean Native HTTP API", () => {
  it("negotiates byte-equivalent discovery variants under the same ETag, including a cold 304", async () => {
    const catalog = { engineVersion: "synthetic", count: 0, calculators: [] };
    const makeHandler = () =>
      createMedCalcRoutes(async () => ({
        ...adapter,
        getCatalog: async () => catalog,
      })).fetch;
    const url = "http://localhost/api/medcalc/calculators";
    const host = makeHandler();
    const identity = await host(new Request(url));
    expect(identity.status).toBe(200);
    expect(identity.headers.get("content-encoding")).toBeNull();
    const plain = Buffer.from(await identity.arrayBuffer());
    const etag = identity.headers.get("etag");
    expect(etag).toBeTruthy();
    const restarted = makeHandler();
    const conditional = await restarted(
      new Request(url, {
        headers: { "accept-encoding": "gzip", "if-none-match": etag! },
      }),
    );
    expect(conditional.status).toBe(304);
    expect(conditional.body).toBeNull();
    for (const [encoding, decompress] of [
      ["gzip", gunzipSync],
      ["br", brotliDecompressSync],
    ] as const) {
      const headers = { "accept-encoding": encoding };
      const response = await restarted(new Request(url, { headers }));
      expect(response.status).toBe(200);
      expect(response.headers.get("etag")).toBe(etag);
      expect(response.headers.get("content-encoding")).toBe(encoding);
      expect(decompress(Buffer.from(await response.arrayBuffer()))).toEqual(plain);
    }
  });

  it("exposes health, catalog, priority, docs, OpenAPI 3.1, tools and same-origin MCP CORS", async () => {
    const healthRes = await handleRequest(new Request("http://localhost/api/medcalc/health"));
    expect(healthRes.status).toBe(200);
    const health = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Unknown))(
      await healthRes.json(),
    );
    expect(health["status"]).toBe("ok");
    expect(health["apiVersion"]).toBe(API_VERSION);
    expect(health["engineRuntime"]).toBe("lean-native");
    expect(Number(health["calculatorsCount"])).toBeGreaterThanOrEqual(2);

    const catalogRes = await handleRequest(new Request("http://localhost/api/medcalc/calculators"));
    expect(catalogRes.status).toBe(200);
    expect(catalogRes.headers.get("etag")).toBeTruthy();
    expect(catalogRes.headers.get("vary")).toContain("Accept-Encoding");
    expect(catalogRes.headers.get("cache-control")).toContain("public");

    const brCatalogRes = await handleRequest(
      new Request("http://localhost/api/medcalc/calculators", {
        headers: { "accept-encoding": "br, gzip" },
      }),
    );
    expect(brCatalogRes.status).toBe(200);
    expect(brCatalogRes.headers.get("content-encoding")).toBe("br");
    const catalogEtag = brCatalogRes.headers.get("etag");
    expect(catalogEtag).toBeTruthy();

    const notModifiedRes = await handleRequest(
      new Request("http://localhost/api/medcalc/calculators", {
        headers: { "if-none-match": catalogEtag! },
      }),
    );
    expect(notModifiedRes.status).toBe(304);
    const catalog = Schema.decodeUnknownSync(
      Schema.Struct({
        calculators: Schema.Array(
          Schema.Struct({ id: Schema.String, clinicalVersion: Schema.String }),
        ),
      }),
    )(await catalogRes.json());
    expect(catalog.calculators.map((c) => c.id)).toContain("cage");
    expect(catalog.calculators.map((c) => c.id)).toContain("pressao-arterial-media-pam");

    const openApiRes = await handleRequest(new Request("http://localhost/openapi/"));
    expect(openApiRes.status).toBe(200);
    const openApi = Schema.decodeUnknownSync(
      Schema.Struct({
        openapi: Schema.String,
        paths: Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Unknown)),
        components: Schema.Unknown,
      }),
    )(await openApiRes.json());
    expect(openApi).toMatchObject({
      openapi: "3.1.0",
      components: {
        schemas: {
          BatchEvaluationRequest: {
            additionalProperties: false,
            properties: { items: { items: { additionalProperties: false } } },
          },
        },
      },
    });
    expect(openApi.paths["/api/medcalc/calculators/cage/evaluate"]).toBeDefined();
    expect(
      openApi.paths["/api/medcalc/calculators/pressao-arterial-media-pam/evaluate"],
    ).toBeDefined();
    expect(openApi.paths["/api/medcalc/priority"]).toBeDefined();
    expect(openApi.paths["/api/medcalc/evaluate/batch"]?.["post"]).toBeDefined();
    expect(openApi.paths["/mcp"]?.["post"]).toBeDefined();

    const docs = await handleRequest(new Request("http://localhost/api/medcalc/docs"));
    expect(docs.status).toBe(200);
    expect(docs.headers.get("content-type")).toContain("text/html");
    expect(await docs.text()).toContain("/openapi");

    const priority = await handleRequest(new Request("http://localhost/api/medcalc/priority"));
    expect(priority.status).toBe(200);
    expect(await priority.json()).toMatchObject({
      calculators: expect.arrayContaining([
        expect.objectContaining({ id: "curb-65", clinicalTriggers: expect.any(Array) }),
      ]),
    });
    const metadata = await handleRequest(
      new Request("http://localhost/api/medcalc/calculators/curb-65"),
    );
    expect(await metadata.json()).toMatchObject({
      calculator: { id: "curb-65", priority: true, inputSchema: { type: "object" } },
    });
    const toolsRes = await handleRequest(new Request("http://localhost/api/medcalc/tools"));
    expect(toolsRes.status).toBe(200);
    const toolsPayload = Schema.decodeUnknownSync(
      Schema.Struct({
        tools: Schema.Array(Schema.Struct({ name: Schema.String, inputSchema: Schema.Unknown })),
      }),
    )(await toolsRes.json());
    expect(toolsPayload.tools.some((t) => t.name === "cage")).toBe(true);
    expect(toolsPayload.tools.some((t) => t.name === "pressao_arterial_media_pam")).toBe(true);

    const clinicOrigin = "https://clinic.example.invalid";
    const mcpRequest = (origin: string) =>
      handleRequest(
        new Request(clinicOrigin + "/mcp/", {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        }),
      );
    const valid = await mcpRequest(clinicOrigin);
    expect(valid.status).toBe(200);
    expect(valid.headers.get("access-control-allow-origin")).toBe(clinicOrigin);
    expect(await valid.json()).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
    expect((await mcpRequest("https://another.example.invalid")).status).toBe(403);
  });

  it("evaluates single, invalid, unknown and ordered batch requests over native Lean", async () => {
    const cageRes = await handleRequest(
      new Request("http://localhost/api/medcalc/calculators/cage/evaluate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cutDown: true, annoyed: false, guilty: true, eyeOpener: false }),
      }),
    );
    expect(cageRes.status).toBe(200);
    expect(cageRes.headers.get("cache-control")).toBe("no-store");
    const cageBody: unknown = await cageRes.json();
    expect(cageBody).toMatchObject({
      ok: true,
      clinicalVersion: "1.2.0",
      engineRuntime: "lean-native",
      value: { score: 2, isPositiveScreen: true },
    });

    const pamRes = await handleRequest(
      new Request("http://localhost/api/medcalc/calculators/pressao-arterial-media-pam/evaluate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ systolicBpMmHg: 94, diastolicBpMmHg: 50 }),
      }),
    );
    expect(pamRes.status).toBe(200);
    expect(await pamRes.json()).toMatchObject({
      ok: true,
      clinicalVersion: "1.2.0",
      value: { mapMmHg: 65, mapBeforeDisplayRoundingMmHg: 64.7, isBelowContextual65MmHg: true },
    });

    const invalidPam = await handleRequest(
      new Request("http://localhost/api/medcalc/calculators/pressao-arterial-media-pam/evaluate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ systolicBpMmHg: 80, diastolicBpMmHg: 80 }),
      }),
    );
    expect(invalidPam.status).toBe(422);
    expect(await invalidPam.json()).toMatchObject({ ok: false, code: "INVALID_INPUT" });

    const missingCalc = await handleRequest(
      new Request("http://localhost/api/medcalc/calculators/nonexistent-calc/evaluate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
    );
    expect(missingCalc.status).toBe(404);

    const poolAdapter = createNativeLeanEngineAdapter(new PersistentLeanNativePool({ size: 2 }));
    try {
      const handleBatch = createMedCalcRoutes(async () => poolAdapter).fetch;
      const response = await handleBatch(
        new Request("http://localhost/api/medcalc/evaluate/batch", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            items: [
              {
                id: "valid",
                calculatorId: "pressao-arterial-media-pam",
                input: { systolicBpMmHg: 120, diastolicBpMmHg: 60 },
              },
              { calculatorId: "cage", input: {} },
              { id: "missing", calculatorId: "missing", input: {} },
            ],
          }),
        }),
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        ok: true,
        apiVersion: API_VERSION,
        engineRuntime: "lean-native",
        count: 3,
        results: [
          {
            index: 0,
            id: "valid",
            calculatorId: "pressao-arterial-media-pam",
            ok: true,
            status: 200,
            value: { mapMmHg: 80 },
          },
          { index: 1, calculatorId: "cage", ok: false, status: 422, code: "INVALID_INPUT" },
          {
            index: 2,
            id: "missing",
            calculatorId: "missing",
            ok: false,
            status: 404,
            code: "UNKNOWN_CALCULATOR",
          },
        ],
      });
    } finally {
      await poolAdapter.dispose?.();
    }
  });

  it("rejects duplicate names and preserves exact decimal thresholds through each ingress", async () => {
    const calculatorId = "pressao-arterial-media-pam";
    const exact = '{"systolicBpMmHg":94.9999999999999999,"diastolicBpMmHg":50}';
    const duplicate = '{"systolicBpMmHg":120,"\\u0073ystolicBpMmHg":180,"diastolicBpMmHg":90}';
    const single = (body: string) =>
      post("/api/medcalc/calculators/" + calculatorId + "/evaluate", body);
    const batch = (body: string) =>
      post(
        "/api/medcalc/evaluate/batch",
        '{"items":[{"calculatorId":"' + calculatorId + '","input":' + body + "}]}",
      );
    const mcp = (body: string) =>
      post(
        "/mcp",
        `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"${calculatorId.replaceAll("-", "_")}","arguments":${body}}}`,
      );
    const below65 = { ok: true, value: { isBelowContextual65MmHg: true } };
    expect(await adapter.evaluateJson(calculatorId, duplicate)).toMatchObject({
      ok: false,
      code: "INVALID_JSON",
    });
    await Promise.all(
      [single, batch].map(async (route) => {
        const invalid = await route(duplicate);
        expect(invalid.status).toBe(400);
        expect(await invalid.json()).toMatchObject({ code: "INVALID_JSON" });
      }),
    );
    expect(await (await mcp(duplicate)).json()).toMatchObject({
      id: null,
      error: { code: -32700 },
    });
    expect(await (await single(exact)).json()).toMatchObject(below65);
    expect(await (await batch(exact)).json()).toMatchObject({ results: [below65] });
    expect(await (await mcp(exact)).json()).toMatchObject({
      result: { structuredContent: below65 },
    });
  });

  it("dispatches a second RPC while a native process is occupied", async () => {
    const directory = await mkdtemp(join(tmpdir(), "medcalc-pool-"));
    const sourcePath = join(directory, "worker.ts");
    const binaryPath = join(directory, process.platform === "win32" ? "worker.exe" : "worker");
    const releasePath = join(directory, "release");
    const pool = new PersistentLeanNativePool({ size: 2, binaryPath });
    try {
      await writeFile(
        sourcePath,
        `import {createInterface} from 'node:readline'
import {existsSync} from 'node:fs'
for await (const line of createInterface({input: process.stdin})) {
  const {id, calculatorId} = JSON.parse(line)
  if (calculatorId === 'hold') {
    while (!existsSync(${JSON.stringify(releasePath)})) await Bun.sleep(5)
  }
  process.stdout.write(JSON.stringify({id, result: calculatorId}) + '\\n')
}
`,
      );
      const build = Bun.spawnSync([
        process.execPath,
        "build",
        "--compile",
        sourcePath,
        "--outfile",
        binaryPath,
      ]);
      expect(build.exitCode, build.stderr.toString()).toBe(0);

      const held = pool.request({ op: "spec", calculatorId: "hold" });
      void held.catch(() => {});
      await expect(pool.request({ op: "spec", calculatorId: "ready" })).resolves.toBe("ready");
      await writeFile(releasePath, "");
      await expect(held).resolves.toBe("hold");
    } finally {
      await pool.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  }, 20_000);

  it("rejects spoofed calculatorId from native adapter on single, batch and spec endpoints", async () => {
    const spoofedEnvelope = {
      ok: true,
      calculatorId: "cage",
      clinicalVersion: "1.0.0",
      engineVersion: "1.0.0",
      verification: { status: "compiled-only", provenProperties: [], unverifiedScope: [] },
      value: { mapMmHg: 93 },
    };
    const badHost = createMedCalcRoutes(async () => ({
      ...adapter,
      evaluate: async () => spoofedEnvelope,
      evaluateJson: async () => spoofedEnvelope,
      getCatalog: async () => ({ engineVersion: "1.0.0", count: 0, calculators: [] }),
      getCalculatorSpec: async () => ({
        ok: true,
        calculator: {
          id: "cage",
          name: "CAGE",
          category: "habits-screening-prevention",
          description: "CAGE",
          clinicalVersion: "1.0.0",
          engineVersion: "1.0.0",
          verification: { status: "compiled-only", provenProperties: [], unverifiedScope: [] },
          references: [],
          inputSchema: { type: "object" },
          resultSchema: { type: "object" },
        },
      }),
    })).fetch;

    const singleRes = await badHost(
      new Request("http://localhost/api/medcalc/calculators/pressao-arterial-media-pam/evaluate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ systolicBpMmHg: 120, diastolicBpMmHg: 80 }),
      }),
    );
    expect(singleRes.status).toBe(500);

    const batchRes = await badHost(
      new Request("http://localhost/api/medcalc/evaluate/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          items: [
            {
              calculatorId: "pressao-arterial-media-pam",
              input: { systolicBpMmHg: 120, diastolicBpMmHg: 80 },
            },
          ],
        }),
      }),
    );
    expect(batchRes.status).toBe(200);
    expect(await batchRes.json()).toMatchObject({
      results: [{ calculatorId: "pressao-arterial-media-pam", ok: false, status: 500 }],
    });

    const specRes = await badHost(
      new Request("http://localhost/api/medcalc/calculators/pressao-arterial-media-pam"),
    );
    expect(specRes.status).toBe(500);
  });
});
