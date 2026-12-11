import { afterAll, beforeAll } from "bun:test";
import { chromium, type Browser, type BrowserContextOptions } from "@playwright/test";
import {
  evaluateLeanJson,
  getLeanCalculatorSpec,
  getLeanEngineInfo,
  type NativeClinicalEngineAdapter,
} from "@pluma/medcalc-core/lean/index";
import {
  createNativeLeanEngineAdapter,
  PersistentLeanNativeWorker,
} from "@pluma/medcalc-core/lean/native";
import { createServer, type ViteDevServer } from "vite";
import type { IncomingMessage, ServerResponse } from "node:http";

export function calculatorBrowser(entry: string) {
  let server: ViteDevServer;
  let browser: Browser;
  let origin: string;
  let adapter: NativeClinicalEngineAdapter | undefined;

  const getAdapter = () => {
    adapter ??= createNativeLeanEngineAdapter(new PersistentLeanNativeWorker());
    return adapter;
  };

  beforeAll(async () => {
    server = await createServer({
      configFile: false,
      cacheDir: `node_modules/.vite/fixtures/${entry}`,
      publicDir: false,
      root: `${import.meta.dir}/..`,
      optimizeDeps: {
        entries: [`src/test-fixtures/${entry}.tsx`],
        include: ["react", "react-dom", "react-dom/client", "react/jsx-runtime"],
      },
      server: { host: "127.0.0.1", port: 0, watch: null, hmr: false, ws: false },
      plugins: [
        {
          name: "calculator-test-fixtures",
          configureServer(vite) {
            vite.middlewares.use((request, response, next) => {
              void serveFixture(entry, request, response, getAdapter).then(
                (handled) => {
                  if (!handled) setImmediate(next);
                  return handled;
                },
                (error: unknown) => setImmediate(next, error),
              );
            });
          },
        },
      ],
    });
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address === "string")
      throw new Error("Calculator fixture failed to listen");
    origin = `http://127.0.0.1:${address.port}`;
    const hasBundledChromium = await Bun.file(chromium.executablePath()).exists();
    browser = await chromium.launch(hasBundledChromium ? {} : { channel: "chrome" });
  }, 15_000);

  afterAll(async () => {
    await browser?.close();
    await server?.close();
    await adapter?.dispose?.();
  });

  return {
    async page(fragment = "", options?: BrowserContextOptions) {
      const page = await browser.newPage(options);
      await page.goto(origin + "/" + fragment, { timeout: 15_000 });
      return page;
    },
  };
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function sendJson(response: ServerResponse, status: number, payload: unknown): boolean {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.end(JSON.stringify(payload));
  return true;
}

async function handleMedCalcApi(
  path: string,
  request: IncomingMessage,
  response: ServerResponse,
  getAdapter: () => NativeClinicalEngineAdapter,
): Promise<boolean> {
  if (request.method === "GET" && path === "/api/medcalc/health") {
    const info = await getLeanEngineInfo({}, getAdapter());
    return sendJson(response, 200, { status: "ok", ...info });
  }
  const specMatch = /^\/api\/medcalc\/calculators\/([a-z0-9-]+)$/u.exec(path);
  if (request.method === "GET" && specMatch?.[1]) {
    const entry = await getLeanCalculatorSpec(specMatch[1], {}, getAdapter());
    if (!entry) {
      return sendJson(response, 404, {
        ok: false,
        code: "UNKNOWN_CALCULATOR",
        reason: `Calculadora não encontrada: ${specMatch[1]}`,
      });
    }
    return sendJson(response, 200, { ok: true, engineRuntime: "lean-native", calculator: entry });
  }
  const evalMatch = /^\/api\/medcalc\/calculators\/([a-z0-9-]+)\/evaluate$/u.exec(path);
  if (request.method === "POST" && evalMatch?.[1]) {
    const body = await readBody(request);
    const envelope = await evaluateLeanJson(evalMatch[1], body || "{}", {}, getAdapter());
    const status = envelope.ok
      ? 200
      : envelope.code === "UNKNOWN_CALCULATOR"
        ? 404
        : envelope.code === "INVALID_JSON"
          ? 400
          : 422;
    return sendJson(response, status, envelope);
  }
  return false;
}

async function serveFixture(
  entry: string,
  request: IncomingMessage,
  response: ServerResponse,
  getAdapter: () => NativeClinicalEngineAdapter,
) {
  const path = request.url?.split("?")[0];
  if (path === "/") {
    response.setHeader("Content-Type", "text/html");
    response.end(
      `<div id="root"></div><script type="module" src="/src/test-fixtures/${entry}.tsx"></script>`,
    );
    return true;
  }
  if (path?.startsWith("/api/medcalc/")) {
    return handleMedCalcApi(path, request, response, getAdapter);
  }
  if (path?.startsWith("/lean-engine/")) {
    const assets = new URL("../../medcalc-core/lean-engine/", import.meta.url);
    const asset = new URL(path.slice("/lean-engine/".length), assets);
    if (asset.href.startsWith(assets.href)) {
      const file = Bun.file(asset);
      if (await file.exists()) {
        response.setHeader("Content-Type", file.type);
        response.end(new Uint8Array(await file.arrayBuffer()));
        return true;
      }
    }
  }
  return false;
}
