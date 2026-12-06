import { readdirSync, readFileSync } from "node:fs";
import { builtinModules, createRequire } from "node:module";
import { join, posix } from "node:path";

const { parseSync, Visitor } = createRequire(import.meta.resolve("knip"))("oxc-parser");

const foundation = ["shared", "contracts"];
const react = ["react", "react-dom"];
const serverLibraries = [
  "@better-auth/drizzle-adapter",
  "@hono/bun",
  "@hono/node-server",
  "@hono/node-ws",
  "better-auth",
  "better-sqlite3",
  "better-sqlite3-multiple-ciphers",
  "drizzle-orm",
  "hono",
  "tsx",
  "ws",
];
const browser = { browser: true, deny: serverLibraries };
const clinical = { deny: [...react, "ai", "@ai-sdk", "bun:sqlite", "hono"] };
const ui = { ...browser, allowHonoClient: true, sourceCheck: "effect" };
const legacyNative = [
  "@medsuite/crypto",
  "@medsuite/db",
  "@better-auth/drizzle-adapter",
  "better-auth",
  "@hono/node-server",
  "@hono/node-ws",
  "better-sqlite3",
  "better-sqlite3-multiple-ciphers",
  "tsx",
];

const policies = {
  "packages/shared": { internal: [], external: ["effect"] },
  "packages/contracts": { internal: [], external: ["effect"] },
  "packages/vault-crypto": {
    internal: foundation,
    deny: [...react, ...serverLibraries, "node:fs", "node:child_process"],
  },
  "packages/vault-store": {
    internal: [...foundation, "vault-crypto"],
    deny: [...react, "hono", "node:child_process"],
  },
  "packages/realtime-sync": { internal: foundation },
  "packages/client-runtime": {
    ...browser,
    internal: [...foundation, "realtime-sync"],
    deny: [...serverLibraries, ...react],
    sourceCheck: "dom",
  },
  "packages/clinical-domain": {
    internal: foundation,
    deny: [...clinical.deny, ...serverLibraries, "vite"],
  },
  "packages/clinical-facts": { ...clinical, internal: foundation, browser: true },
  "packages/projections": {
    internal: [...foundation, "clinical-domain", "clinical-facts", "vault-store"],
    deny: [...clinical.deny, "node:fs", "node:child_process"],
  },
  "packages/medcalc-core": { ...clinical, internal: foundation, sourceCheck: "dom" },
  "packages/medcalc-presentation": {
    ...clinical,
    browser: true,
    internal: [...foundation, "medcalc-core"],
    deny: [...clinical.deny, "@medsuite/medcalc-core/shared/clinical/index"],
    sourceCheck: "dom",
  },
  "packages/rx-protocols": {
    ...clinical,
    internal: [...foundation, "clinical-domain", "medcalc-core"],
  },
  "packages/ai-pipeline": {
    internal: [...foundation, "medcalc-core", "rx-protocols", "clinical-domain"],
    deny: [...react, "bun:sqlite"],
  },
  "packages/server-runtime": {
    internal: [
      ...foundation,
      "vault-crypto",
      "vault-store",
      "realtime-sync",
      "clinical-domain",
      "clinical-facts",
      "projections",
      "medcalc-core",
      "rx-protocols",
      "ai-pipeline",
    ],
    deny: [...react, ...legacyNative, "vite"],
  },
  "apps/server": {
    denyInternal: ["ui", "medcalc-ui", "web", "desktop"],
    deny: [...react, ...legacyNative],
  },
  "apps/desktop": {
    internal: foundation,
    deny: [...react, ...legacyNative, "bun:sqlite", "hono"],
  },
  "packages/ui": { ...ui, internal: foundation },
  "packages/medcalc-ui": {
    ...ui,
    internal: [...foundation, "medcalc-core", "medcalc-presentation", "ui"],
  },
  "apps/android": {
    ...ui,
    internal: [
      ...foundation,
      "client-runtime",
      "design-tokens",
      "medcalc-core",
      "medcalc-presentation",
    ],
  },
  "apps/web": {
    ...ui,
    internal: [
      ...foundation,
      "client-runtime",
      "design-tokens",
      "medcalc-core",
      "medcalc-ui",
      "ui",
    ],
  },
};

const bannedTools = ["immune", "vite-plus", "oxlint", "oxfmt"];
const schemaLibraryError = "Zod is forbidden. Use Effect Schema instead.";
const nodeBuiltins = new Set(builtinModules.map((name) => name.replace(/^node:/u, "")));
const effectRunners = new Set([
  "runPromise",
  "runPromiseExit",
  "runSync",
  "runSyncExit",
  "runFork",
  "runCallback",
]);
const ignoredDirectories = new Set(["node_modules", "dist", ".git"]);
const testPath = /(?:^|\/)(?:bun-test|tests?|__tests__)(?:\/|$)|\.(?:spec|test)\.[^.]+$/u;
const clientOwners = new Set(["apps/web", "apps/android", "packages/client-runtime"]);
const loopbackLiteral = /(?:https?|wss?):\/\/localhost|127\.0\.0\.1|\[::1\]/iu;

function matchesModule(specifier, name) {
  return specifier === name || specifier.startsWith(`${name}/`);
}

function dependencyPath(file, specifier) {
  if (/^\.{1,2}\//u.test(specifier)) {
    return posix.normalize(posix.join(posix.dirname(file), specifier));
  }
  return posix.normalize(specifier).replace(/^\//u, "");
}

function importViolation(file, specifier, owner, policy) {
  if (
    file.split("/")[2] === "src" &&
    ["fast-check", "@antithesishq/bombadil"].some((name) => matchesModule(specifier, name))
  )
    return "Quality dependencies belong outside application and package source";
  const target = dependencyPath(file, specifier);
  if (bannedTools.some((name) => matchesModule(target, name))) {
    return "repository tooling cannot be imported by apps or packages";
  }
  if (!policy) return;

  const [targetArea, targetName] =
    /^(apps|packages|@medsuite)\/([^/]+)/u.exec(target)?.slice(1) ?? [];
  if (targetArea) {
    const ownerName = owner.split("/")[1];
    if (
      `${targetArea}/${targetName}` === owner ||
      (targetArea === "@medsuite" && targetName === ownerName)
    )
      return;
    const isApp =
      targetArea === "apps" || ["server", "web", "android", "desktop"].includes(targetName);
    if (
      policy.denyInternal?.includes(targetName) ||
      (policy.internal && (isApp || !policy.internal.includes(targetName)))
    ) {
      return `${owner} cannot depend on ${targetArea === "apps" ? "app" : "workspace"} '${targetName}'`;
    }
  }

  const isBuiltin =
    /^(?:node|bun):/u.test(specifier) ||
    specifier === "bun" ||
    nodeBuiltins.has(specifier.split("/")[0]);
  if (policy.browser && isBuiltin) return `${owner} cannot import Node or Bun modules`;

  if (specifier !== "hono/client" || !policy.allowHonoClient) {
    const builtinName = specifier.replace(/^node:/u, "");
    if (
      policy.deny?.some(
        (name) =>
          matchesModule(specifier, name) ||
          (name.startsWith("node:") && matchesModule(builtinName, name.slice(5))),
      )
    ) {
      return `${owner} cannot import this module`;
    }
  }
  if (policy.external && !policy.external.some((name) => matchesModule(specifier, name))) {
    return `${owner} may import only ${policy.external.join(", ")} and its own modules`;
  }
}

function moduleSpecifier(node) {
  if (node?.type === "StringLiteral") return node.value;
  if (node?.type === "Literal" && typeof node.value === "string") return node.value;
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) {
    return node.quasis[0].value.cooked;
  }
}

export function analyzeSource(file, source) {
  const parts = file.split("/");
  if (!["apps", "packages"].includes(parts[0]) || parts.length < 3) return [];

  const owner = parts.slice(0, 2).join("/");
  const isTest = testPath.test(parts.slice(2).join("/"));
  const inSource = parts[2] === "src";
  const buildConfig = /^apps\/android\/(?:metro|babel)\.config\.js$/u.test(file);
  const policy = (isTest && !inSource) || buildConfig ? undefined : policies[owner];
  const sourceCheck = inSource && !isTest ? policy?.sourceCheck : undefined;
  const checkClientOrigins = inSource && !isTest && clientOwners.has(owner);
  const isPreload = file === "apps/desktop/src/preload.ts";
  const findings = [];
  const report = (offset, message) => {
    const line = source.slice(0, offset).split("\n").length;
    findings.push(`${file}:${line}: ${message}`);
  };
  const parsed = parseSync(file, source);
  for (const error of parsed.errors) {
    report(error.labels[0]?.start ?? 0, `Cannot analyze source: ${error.message}`);
  }

  const checkImport = (node, typeOnly = false, offset = node?.start) => {
    const specifier = moduleSpecifier(node);
    if (specifier != null && matchesModule(specifier, "zod")) {
      report(offset, `${schemaLibraryError} Found '${specifier}'.`);
      return;
    }
    if (isPreload) {
      if (
        specifier === "electron" ||
        (specifier != null &&
          typeOnly &&
          foundation.some((name) => matchesModule(specifier, `@medsuite/${name}`)))
      )
        return;
      report(
        offset,
        `preload.ts may import only electron and type-only dependencies from @medsuite/contracts or @medsuite/shared. Found ${specifier == null ? "a non-literal specifier" : `'${specifier}'`}.`,
      );
      return;
    }
    if (specifier == null || (isTest && specifier === "bun:test")) return;
    const violation = importViolation(file, specifier, owner, policy);
    if (violation) report(node.start, `${violation}. Found '${specifier}'.`);
    if (sourceCheck === "effect" && matchesModule(specifier, "effect/ManagedRuntime")) {
      report(node.start, "ManagedRuntime is forbidden in React UI source.");
    }
  };
  const checkIdentifier = (node) => {
    if (sourceCheck === "effect" && node.name === "ManagedRuntime") {
      report(node.start, "ManagedRuntime is forbidden in React UI source.");
    }
  };
  const checkOrigin = (node, value) => {
    // SERPRO is a local certificate middleware, not a Pluma server endpoint.
    // Restrict the exception to its exact documented TLS address and adapter.
    if (
      file === "apps/web/src/features/serpro-local-signer.ts" &&
      value === "wss://127.0.0.1:65156/signer/"
    )
      return;
    if (checkClientOrigins && typeof value === "string" && loopbackLiteral.test(value)) {
      report(
        node.start,
        "Hardcoded loopback address in client source. Use relative origins or a configurable endpoint to preserve LAN, Tailscale, and QR capture.",
      );
    }
  };

  new Visitor({
    ImportDeclaration: (node) =>
      checkImport(
        node.source,
        node.importKind === "type" ||
          (node.specifiers.length > 0 &&
            node.specifiers.every((specifier) => specifier.importKind === "type")),
      ),
    ExportNamedDeclaration: (node) => {
      if (node.source)
        checkImport(
          node.source,
          node.exportKind === "type" ||
            (node.specifiers.length > 0 &&
              node.specifiers.every((specifier) => specifier.exportKind === "type")),
        );
    },
    ExportAllDeclaration: (node) => checkImport(node.source, node.exportKind === "type"),
    ImportExpression: (node) => checkImport(node.source),
    TSImportType: (node) => checkImport(node.source, true),
    TSImportEqualsDeclaration: (node) => {
      if (node.moduleReference.type === "TSExternalModuleReference") {
        checkImport(node.moduleReference.expression, node.importKind === "type");
      }
    },
    CallExpression(node) {
      const { callee } = node;
      if (
        (callee.type === "Identifier" && callee.name === "require") ||
        (callee.type === "MemberExpression" &&
          callee.object.type === "MetaProperty" &&
          callee.object.meta.name === "import" &&
          (callee.computed ? moduleSpecifier(callee.property) : callee.property.name) === "require")
      ) {
        checkImport(node.arguments[0], false, node.arguments[0]?.start ?? node.start);
      }
    },
    Literal: (node) => checkOrigin(node, node.value),
    TemplateElement: (node) => checkOrigin(node, node.value.cooked ?? node.value.raw),
    Identifier: checkIdentifier,
    JSXIdentifier: checkIdentifier,
    MemberExpression(node) {
      const object = node.object.type === "Identifier" ? node.object.name : undefined;
      const property = node.computed ? moduleSpecifier(node.property) : node.property.name;
      if (sourceCheck === "effect" && object === "Effect" && effectRunners.has(property)) {
        report(node.start, `Effect.${property} is forbidden in React UI source.`);
      }
      if (sourceCheck === "dom") {
        const global = object === "globalThis" ? property : object;
        if (
          global === "window" ||
          global === "document" ||
          (owner === "packages/client-runtime" &&
            ["navigator", "localStorage", "sessionStorage"].includes(global))
        ) {
          report(node.start, `${global} access is forbidden in ${owner.split("/")[1]} source.`);
        }
      }
    },
  }).visit(parsed.program);
  return [...new Set(findings)];
}

function* sourceFiles(root, directory) {
  let entries;
  try {
    entries = readdirSync(join(root, directory), { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    const file = `${directory}/${entry.name}`;
    if (entry.isDirectory() && !ignoredDirectories.has(entry.name)) {
      yield* sourceFiles(root, file);
    } else if (entry.isFile() && /\.(?:[cm]?[jt]s|[jt]sx)$/u.test(file)) {
      yield file;
    }
  }
}

function checkManifest(root, file) {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(root, file), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const dependencyLists = [
    manifest.dependencies,
    manifest.devDependencies,
    manifest.peerDependencies,
    manifest.optionalDependencies,
    manifest.catalog,
    manifest.workspaces?.catalog,
    ...Object.values(manifest.catalogs ?? {}),
    ...Object.values(manifest.workspaces?.catalogs ?? {}),
  ];
  const errors = new Set();
  for (const dependencies of dependencyLists) {
    for (const [name, reference] of Object.entries(dependencies ?? {})) {
      if (name === "zod" || /^npm:zod(?:@|$)/u.test(reference)) {
        errors.add(`${file}: ${schemaLibraryError} Found dependency '${name}'.`);
      }
    }
  }
  return [...errors];
}

export function checkBoundaries(root = process.cwd()) {
  const manifests = new Bun.Glob("{apps,packages}/*/package.json").scanSync(root);
  return [
    ...["package.json", ...[...manifests].toSorted()].flatMap((file) => checkManifest(root, file)),
    ...["apps", "packages"].flatMap((directory) =>
      [...sourceFiles(root, directory)]
        .toSorted()
        .flatMap((file) => analyzeSource(file, readFileSync(join(root, file), "utf8"))),
    ),
  ];
}

if (import.meta.main) {
  const errors = checkBoundaries();
  if (errors.length > 0) {
    console.error(`Boundary check failed:\n${errors.map((error) => `- ${error}`).join("\n")}`);
    process.exitCode = 1;
  } else {
    console.log("Boundary check passed.");
  }
}
