import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const {
  analyzeSource,
  checkBoundaries,
}: {
  analyzeSource: (file: string, source: string) => string[];
  checkBoundaries: (root: string) => string[];
} = await import(import.meta.resolve("./check-boundaries.mjs"));

function withWorkspace(files: Record<string, string>, verify: (root: string) => void) {
  const root = mkdtempSync(join(tmpdir(), "medsuite-boundaries-"));
  try {
    for (const [file, source] of Object.entries(files)) {
      const path = join(root, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, source);
    }
    verify(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const entry = (owner: string) => `${owner}/src/index.ts`;
const importing = (...specifiers: string[]) =>
  specifiers.map((specifier) => `import ${JSON.stringify(specifier)};`).join("\n");

describe("workspace boundaries", () => {
  test("allows a layered workspace, including current projection dependencies", () => {
    withWorkspace(
      {
        [entry("packages/shared")]: importing("effect", "./json"),
        [entry("packages/contracts")]: importing("effect/Schema", "./schema"),
        [entry("packages/vault-crypto")]: importing("@medsuite/shared/json", "node:crypto"),
        [entry("packages/vault-store")]: importing("@medsuite/vault-crypto", "bun:sqlite"),
        [entry("packages/realtime-sync")]: importing("@medsuite/contracts/ws"),
        [entry("packages/client-runtime")]: importing("@medsuite/realtime-sync", "effect"),
        [entry("packages/clinical-domain")]: importing("@medsuite/contracts", "@medsuite/shared"),
        [entry("packages/clinical-facts")]: importing("@medsuite/contracts"),
        [entry("packages/projections")]: importing(
          "@medsuite/clinical-domain",
          "@medsuite/clinical-facts",
          "@medsuite/vault-store",
        ),
        [entry("packages/medcalc-core")]: importing("@medsuite/shared", "@medsuite/contracts"),
        [entry("packages/rx-protocols")]: importing(
          "@medsuite/clinical-domain",
          "@medsuite/medcalc-core",
        ),
        [entry("packages/ai-pipeline")]: importing(
          "@medsuite/rx-protocols",
          "@medsuite/medcalc-core",
          "ai",
        ),
        [entry("packages/server-runtime")]: importing(
          "@medsuite/ai-pipeline",
          "@medsuite/realtime-sync",
          "@medsuite/projections",
        ),
        [entry("apps/server")]: importing("@medsuite/server-runtime", "node:fs"),
        [entry("apps/desktop")]: importing("@medsuite/contracts", "@medsuite/shared", "node:path"),
        [entry("packages/ui")]: importing("@medsuite/contracts", "react"),
        [entry("packages/medcalc-ui")]: importing("@medsuite/medcalc-core", "../../ui/src/index"),
        [entry("apps/web")]: importing(
          "@medsuite/client-runtime",
          "@medsuite/medcalc-ui",
          "@medsuite/medcalc-core",
          "@medsuite/ui",
          "hono/client",
          "react-dom/client",
        ),
        "apps/web/src/screen.tsx": "export const Screen = () => <main>Prontuário</main>;",
      },
      (root) => expect(checkBoundaries(root)).toEqual([]),
    );
  });

  test("allows missing wave packages and ignores generated files", () => {
    withWorkspace(
      {
        [entry("packages/shared")]: importing("effect"),
        "packages/shared/node_modules/tool/main.js": importing("vite-plus"),
        "apps/web/dist/index.js": importing("oxlint"),
      },
      (root) => expect(checkBoundaries(root)).toEqual([]),
    );
  });

  test("requires Effect Schema across workspace sources and manifests", () => {
    withWorkspace(
      {
        "package.json": JSON.stringify({ workspaces: { catalog: { zod: "4.0.0" } } }),
        "apps/new-app/package.json": JSON.stringify({ dependencies: { alias: "npm:zod@4.0.0" } }),
        "packages/new-package/package.json": JSON.stringify({ peerDependencies: { zod: "*" } }),
        [entry("apps/web")]: 'import("zod/v4");',
        [entry("apps/server")]: 'const schema = import.meta.require("zod/v4");',
        [entry("packages/contracts")]: 'import type { ZodType } from "zod";',
        [entry("packages/new-package")]: 'export { z } from "zod/mini";',
        "apps/desktop/src/preload.ts": 'const validator = require("zod");',
        "apps/server/test/example.test.ts": 'import { z } from "zod";',
      },
      (root) => {
        const errors = checkBoundaries(root);
        expect(errors).toHaveLength(9);
        for (const finding of errors) expect(finding).toContain("Use Effect Schema");
      },
    );
  });

  test("rejects forbidden package dependencies across every workspace layer", () => {
    for (const [owner, specifier] of [
      ["packages/client-runtime", "fast-check"],
      ["apps/web", "@antithesishq/bombadil/browser"],
      ["packages/shared", "node:fs/promises"],
      ["packages/shared", "node:net"],
      ["packages/shared", "node:http"],
      ["packages/shared", "node:https"],
      ["packages/shared", "node:child_process"],
      ["packages/shared", "bun:sqlite"],
      ["packages/shared", "@medsuite/contracts"],
      ["packages/shared", "zod"],
      ["packages/contracts", "react"],
      ["packages/contracts", "react-dom/server"],
      ["packages/contracts", "zod/v4"],
      ["packages/contracts", "@medsuite/shared/ids"],
      ["packages/vault-crypto", "@medsuite/vault-store"],
      ["packages/vault-store", "@medsuite/projections"],
      ["packages/realtime-sync", "@medsuite/client-runtime"],
      ["packages/client-runtime", "@medsuite/vault-store"],
      ["packages/client-runtime", "@medsuite/vault-crypto"],
      ["packages/client-runtime", "@medsuite/server-runtime"],
      ["packages/client-runtime", "@medsuite/ai-pipeline"],
      ["packages/client-runtime", "apps/server/src/index"],
      ["packages/client-runtime", "bun:sqlite"],
      ["packages/client-runtime", "fs/promises"],
      ["packages/clinical-domain", "@medsuite/ai-pipeline"],
      ["packages/clinical-domain", "@medsuite/server-runtime"],
      ["packages/clinical-facts", "@medsuite/ui"],
      ["packages/clinical-facts", "@medsuite/medcalc-ui"],
      ["packages/projections", "@medsuite/web"],
      ["packages/projections", "@medsuite/server"],
      ["packages/projections", "../../../apps/server/src/index"],
      ["packages/medcalc-core", "react"],
      ["packages/medcalc-core", "react-dom/server"],
      ["packages/medcalc-core", "@medsuite/ai-pipeline"],
      ["packages/medcalc-core", "@ai-sdk/openai-compatible"],
      ["packages/medcalc-core", "@medsuite/vault-store"],
      ["packages/medcalc-core", "@medsuite/server-runtime"],
      ["packages/medcalc-core", "bun:sqlite"],
      ["packages/medcalc-presentation", "@medsuite/medcalc-core/shared/clinical/index"],
      ["packages/rx-protocols", "@medsuite/vault-store"],
      ["packages/rx-protocols", "@medsuite/clinical-facts"],
      ["packages/rx-protocols", "@medsuite/ai-pipeline"],
      ["packages/rx-protocols", "react"],
      ["packages/rx-protocols", "bun:sqlite"],
      ["packages/ai-pipeline", "@medsuite/vault-store"],
      ["packages/ai-pipeline", "@medsuite/clinical-facts"],
      ["packages/ai-pipeline", "@medsuite/projections"],
      ["packages/ai-pipeline", "@medsuite/server-runtime"],
      ["packages/ai-pipeline", "bun:sqlite"],
      ["packages/ai-pipeline", "react"],
      ["packages/ai-pipeline", "react-dom"],
      ["packages/ai-pipeline", "@medsuite/ui"],
      ["packages/ai-pipeline", "@medsuite/medcalc-ui"],
      ["packages/ai-pipeline", "../../../apps/server/src/index"],
      ["packages/server-runtime", "react"],
      ["packages/server-runtime", "react-dom"],
      ["packages/server-runtime", "@medsuite/ui"],
      ["packages/server-runtime", "@medsuite/medcalc-ui"],
      ["packages/server-runtime", "@medsuite/client-runtime"],
      ["packages/server-runtime", "apps/server/src/index"],
      ["apps/server", "react"],
      ["apps/server", "react-dom"],
      ["apps/server", "@medsuite/ui"],
      ["apps/server", "@medsuite/medcalc-ui"],
      ["apps/server", "@medsuite/db"],
      ["apps/server", "../../web/src/index"],
      ["apps/server", "@medsuite/desktop"],
      ["apps/desktop", "react"],
      ["apps/desktop", "react-dom"],
      ["apps/desktop", "@medsuite/vault-store"],
      ["apps/desktop", "@medsuite/server-runtime"],
      ["apps/desktop", "@medsuite/ai-pipeline"],
      ["apps/desktop", "@medsuite/web"],
      ["apps/desktop", "@medsuite/android"],
      ["apps/desktop", "@medsuite/server"],
      ["apps/desktop", "@medsuite/ui"],
      ["apps/desktop", "@medsuite/medcalc-ui"],
      ["apps/desktop", "../../server/src/index"],
      ["packages/ui", "@medsuite/client-runtime"],
      ["packages/ui", "@medsuite/vault-crypto"],
      ["packages/medcalc-ui", "@medsuite/ai-pipeline"],
      ["packages/medcalc-ui", "@medsuite/server"],
      ["packages/medcalc-ui", "bun:sqlite"],
      ["apps/web", "@medsuite/server-runtime/rpc"],
      ["apps/web", "@medsuite/vault-store"],
      ["apps/web", "@medsuite/rx-protocols"],
      ["apps/web", "node:fs"],
      ["apps/web", "../../server/src/index"],
    ] as const) {
      const file = entry(owner);
      withWorkspace({ [file]: importing(specifier) }, (root) => {
        const errors = checkBoundaries(root);
        expect(errors, `${owner} -> ${specifier}`).toEqual([expect.stringContaining(`${file}:1:`)]);
        expect(errors[0]).toContain(`'${specifier}'`);
      });
    }
  });

  test("globally rejects repository tooling imports across apps and packages", () => {
    for (const [file, specifier] of [
      ["apps/web/test/probe.ts", "../../../immune/doors/api"],
      ["apps/other/config.mjs", "vite-plus/config"],
      ["packages/future/src/main.js", "immune/doors/api"],
      ["packages/future/bun-test/probe.test.ts", "oxlint"],
      ["packages/future/src/main.cts", "oxfmt"],
    ] as const) {
      withWorkspace({ [file]: importing(specifier) }, (root) => {
        expect(checkBoundaries(root), `${file} -> ${specifier}`).toEqual([
          expect.stringContaining(
            `repository tooling cannot be imported by apps or packages. Found '${specifier}'`,
          ),
        ]);
      });
    }
  });
});

describe("source analysis", () => {
  test("rejects loopback literals in production clients", () => {
    for (const owner of ["apps/web", "apps/android", "packages/client-runtime"]) {
      for (const value of [
        '"http://localhost:8787/api"',
        '"https://LOCALHOST/api"',
        "`ws://localhost:${port}/ws`",
        "`${prefix}wss://localhost/ws`",
        '"Use 127.0.0.1"',
        "`[::1]`",
        '"http://localh\\u006fst"',
      ]) {
        expect(analyzeSource(entry(owner), `\nconst endpoint = ${value};`), value).toEqual([
          expect.stringContaining(
            `${entry(owner)}:2: Hardcoded loopback address in client source. Use relative origins or a configurable endpoint`,
          ),
        ]);
      }
    }
  });

  test("allows relative and configured client endpoints and loopback in tests or host code", () => {
    withWorkspace(
      {
        [entry("apps/web")]: '// http://localhost\nfetch("/api/environment");',
        [entry("apps/android")]: 'connect("https://clinic.tailnet.ts.net");',
        [entry("packages/client-runtime")]: "new URL(`/api/${path}`, endpoint);",
        "apps/web/src/api.spec.ts": 'const address = "127.0.0.1";',
        "apps/android/src/__tests__/connection.ts": "const address = `ws://localhost`;",
        "packages/client-runtime/src/api.test.ts": 'const address = "[::1]";',
        "apps/web/vite.config.ts": 'const address = "http://localhost";',
        [entry("apps/desktop")]: 'const address = "http://127.0.0.1";',
      },
      (root) => expect(checkBoundaries(root)).toEqual([]),
    );
  });

  test("allows Electron and type-only foundation dependencies in preload", () => {
    expect(
      analyzeSource(
        "apps/desktop/src/preload.ts",
        [
          'import { contextBridge } from "electron";',
          'import type { User } from "@medsuite/contracts";',
          'import { type Id } from "@medsuite/shared/ids";',
          'export type { Session } from "@medsuite/contracts/session";',
          'type Shared = import("@medsuite/shared").Shared;',
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  test("rejects every other preload dependency", () => {
    for (const source of [
      'import "node:fs";',
      'import type { ReadStream } from "fs";',
      'import "bun:sqlite";',
      'import type { Manager } from "./server-manager";',
      'import "@medsuite/desktop/main";',
      'import "electron/main";',
      'import "effect";',
      'import type { User } from "@medsuite/contracts-extra";',
      'import "@medsuite/contracts";',
      'import {} from "@medsuite/shared";',
      'import { type Id, makeId } from "@medsuite/shared/ids";',
      'export * from "./main";',
      'type Main = typeof import("./main");',
      'const shared = import("@medsuite/shared");',
      'const local = require("./main");',
      'import local = require("./main");',
      "const local = import(moduleName);",
    ]) {
      expect(analyzeSource("apps/desktop/src/preload.ts", source), source).toEqual([
        expect.stringContaining("preload.ts may import only electron"),
      ]);
    }
  });

  test("rejects every syntax form of a forbidden dependency", () => {
    for (const source of [
      'import type { Vault } from "@medsuite/vault-store";',
      'export type { Vault } from "@medsuite/vault-store";',
      'export * from "@medsuite/vault-store";',
      'type Vault = import("@medsuite/vault-store").Vault;',
      'const load = () => import(/* select adapter */ "@medsuite/vault-store");',
      "const load = () => import(`@medsuite/vault-store`);",
      'const vault = require("@medsuite/vault-store");',
      'import vault = require("@medsuite/vault-store");',
      'import "@medsuite/vault-\\u0073tore";',
    ]) {
      const errors = analyzeSource(entry("packages/ai-pipeline"), source);
      expect(errors, source).toEqual([expect.stringContaining("Found '@medsuite/vault-store'")]);
    }
  });

  test("rejects Effect runners and ManagedRuntime in web and shared UI packages", () => {
    const file = "apps/web/src/screen.tsx";
    for (const runner of [
      "runPromise",
      "runPromiseExit",
      "runSync",
      "runSyncExit",
      "runFork",
      "runCallback",
    ]) {
      expect(analyzeSource(file, `Effect.${runner}(program);`), runner).toEqual([
        expect.stringContaining(`Effect.${runner} is forbidden`),
      ]);
    }
    expect(analyzeSource(entry("packages/ui"), 'Effect["runSync"](program);')).toEqual([
      expect.stringContaining("Effect.runSync is forbidden"),
    ]);
    expect(
      analyzeSource(
        entry("packages/medcalc-ui"),
        'import { ManagedRuntime as Runtime } from "effect";',
      ),
    ).toEqual([expect.stringContaining("ManagedRuntime is forbidden")]);
  });

  test("rejects DOM and browser-only dependencies in platform-agnostic packages", () => {
    for (const expression of ["window.location", "document?.body", "globalThis.window.location"]) {
      expect(analyzeSource(entry("packages/medcalc-core"), expression), expression).toEqual([
        expect.stringContaining("access is forbidden in medcalc-core source"),
      ]);
    }
    for (const expression of [
      "window.location",
      "globalThis.navigator.onLine",
      "localStorage.getItem(key)",
    ]) {
      expect(analyzeSource(entry("packages/client-runtime"), expression), expression).toEqual([
        expect.stringContaining("access is forbidden in client-runtime source"),
      ]);
    }
  });

  test("allows tests to drive runtime and DOM behavior", () => {
    withWorkspace(
      {
        "apps/web/test/exploration.property.test.ts": importing("fast-check"),
        "apps/web/src/screen.spec.tsx": "Effect.runSync(program);",
        "packages/ui/src/screen.test.tsx": 'import { ManagedRuntime } from "effect";',
        "packages/medcalc-core/src/__tests__/surface.ts": "window.location;",
      },
      (root) => expect(checkBoundaries(root)).toEqual([]),
    );
  });

  test("colocated tests keep the import boundaries and can use Bun's test runner", () => {
    expect(
      analyzeSource(
        "packages/medcalc-core/src/calculator.test.ts",
        importing("bun:test", "@medsuite/ai-pipeline"),
      ),
    ).toEqual([expect.stringContaining("Found '@medsuite/ai-pipeline'")]);
  });

  test("ignores comments, strings, and lookalike module names", () => {
    expect(
      analyzeSource(
        "apps/web/src/screen.tsx",
        '/* import "@medsuite/server"; Effect.runSync(program); */\n' +
          'const docs = "ManagedRuntime";\n' +
          'import "vite-plus-example";\n' +
          "Effect.runSyncExample(program);",
      ),
    ).toEqual([]);
    expect(
      analyzeSource(entry("packages/medcalc-core"), 'const text = "window.location";'),
    ).toEqual([]);
  });

  test("CLI exits successfully for valid imports and reports the location for violations", () => {
    const file = entry("packages/ai-pipeline");
    const command = [
      process.execPath,
      fileURLToPath(new URL("./check-boundaries.mjs", import.meta.url)),
    ];
    withWorkspace({ [file]: importing("@medsuite/clinical-domain") }, (root) => {
      const passing = Bun.spawnSync(command, { cwd: root });
      expect(passing.exitCode).toBe(0);
      expect(passing.stdout.toString()).toContain("Boundary check passed.");

      writeFileSync(join(root, file), '\nimport "@medsuite/vault-store";');
      const failing = Bun.spawnSync(command, { cwd: root });
      expect(failing.exitCode).toBe(1);
      expect(failing.stderr.toString()).toContain(`${file}:2:`);
      expect(failing.stderr.toString()).toContain("Found '@medsuite/vault-store'");
    });
  });
});

test("only the official SERPRO local endpoint is permitted in its dedicated adapter", () => {
  const adapter = "apps/web/src/features/serpro-local-signer.ts";
  expect(analyzeSource(adapter, 'const endpoint="wss://127.0.0.1:65156/signer/";')).toEqual([]);
  expect(analyzeSource(adapter, 'const endpoint="ws://127.0.0.1:65156/signer/";')).toHaveLength(1);
  expect(analyzeSource(adapter, 'const endpoint="wss://127.0.0.1:65157/signer/";')).toHaveLength(1);
  expect(
    analyzeSource("apps/web/src/other.ts", 'const endpoint="wss://127.0.0.1:65156/signer/";'),
  ).toHaveLength(1);
});
