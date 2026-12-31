import { transformSync } from "@babel/core";
import compiler from "babel-plugin-react-compiler";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

const root = fileURLToPath(new URL("../", import.meta.url));
const sources = ["apps/web/src", "apps/android/src", "packages/medcalc-ui/src", "packages/ui/src"];

function hashContent(content) {
  return createHash("sha256").update(content).digest("hex");
}

function checkFiles(entries) {
  let functions = 0;
  let memoSlots = 0;
  let errors = 0;
  const messages = [];
  const passed = [];

  for (const { filename, key, code } of entries) {
    let fileFunctions = 0;
    let fileMemoSlots = 0;
    let fileErrors = 0;
    try {
      transformSync(code, {
        filename,
        configFile: false,
        babelrc: false,
        parserOpts: { plugins: ["typescript", "jsx"] },
        plugins: [
          [
            compiler,
            {
              target: "19",
              panicThreshold: "none",
              logger: {
                logEvent(file, event) {
                  if (event.kind === "CompileSuccess") {
                    fileFunctions++;
                    fileMemoSlots += event.memoSlots;
                  } else if (
                    ["CompileError", "CompileSkip", "PipelineError"].includes(event.kind)
                  ) {
                    fileErrors++;
                    const detail = event.detail?.options ?? event.detail;
                    const message = detail?.reason ?? event.reason ?? event.data ?? event.kind;
                    messages.push(
                      `${relative(root, file ?? filename)}:${event.fnLoc?.start.line ?? 1}: ${message}\n`,
                    );
                  }
                },
              },
            },
          ],
        ],
      });
    } catch (error) {
      fileErrors++;
      messages.push(
        `${relative(root, filename)}: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
    functions += fileFunctions;
    memoSlots += fileMemoSlots;
    errors += fileErrors;
    if (fileErrors === 0) passed.push([key, fileFunctions, fileMemoSlots]);
  }

  return { files: entries.length, functions, memoSlots, errors, messages, passed };
}

if (!isMainThread) {
  // eslint-disable-next-line unicorn/require-post-message-target-origin -- node:worker_threads MessagePort.postMessage does not take a targetOrigin argument.
  parentPort?.postMessage(checkFiles(workerData));
} else {
  const filenames = [];
  for (const source of sources) {
    const directory = new URL(source + "/", new URL("../", import.meta.url));
    for (const filename of new Bun.Glob("**/*.{ts,tsx,js,jsx}").scanSync({
      cwd: fileURLToPath(directory),
      absolute: true,
    })) {
      if (!/\.(test|spec)\./u.test(filename)) filenames.push(filename);
    }
  }

  const cachePath = process.env.PLUMA_COMPILER_CACHE_FILE?.trim() || "";
  const cacheVersion = cachePath
    ? hashContent(
        [
          readFileSync(fileURLToPath(import.meta.url), "utf8"),
          readFileSync(new URL("../package.json", import.meta.url), "utf8"),
        ].join("\0"),
      )
    : "";
  let cachedEntries = {};
  if (cachePath && existsSync(cachePath)) {
    try {
      const parsed = JSON.parse(readFileSync(cachePath, "utf8"));
      if (
        parsed?.version === cacheVersion &&
        parsed.entries &&
        typeof parsed.entries === "object"
      ) {
        cachedEntries = parsed.entries;
      }
    } catch {
      cachedEntries = {};
    }
  }

  let files = 0;
  let functions = 0;
  let memoSlots = 0;
  let errors = 0;
  let cacheHits = 0;
  const toCompile = [];
  const nextCache = {};

  for (const filename of filenames) {
    const code = readFileSync(filename, "utf8");
    const rel = relative(root, filename).replaceAll("\\", "/");
    const key = cachePath ? hashContent(rel + "\0" + code) : rel;
    const hit = cachePath ? cachedEntries[key] : undefined;
    if (Array.isArray(hit) && hit.length === 2) {
      files++;
      functions += hit[0];
      memoSlots += hit[1];
      cacheHits++;
      nextCache[key] = hit;
    } else {
      toCompile.push({ filename, key, code });
    }
  }

  const workerCount = Math.min(Math.max(1, availableParallelism()), 4, toCompile.length);
  const chunks = Array.from({ length: workerCount }, () => []);
  for (const [index, entry] of toCompile.entries()) chunks[index % workerCount].push(entry);

  const results =
    toCompile.length === 0
      ? []
      : workerCount <= 1
        ? [checkFiles(toCompile)]
        : await Promise.all(
            chunks.map(
              (chunk) =>
                new Promise((resolve, reject) => {
                  const worker = new Worker(new URL(import.meta.url), { workerData: chunk });
                  worker.once("message", resolve);
                  worker.once("error", reject);
                  worker.once("exit", (code) => {
                    if (code !== 0)
                      reject(new Error(`React Compiler worker exited with code ${code}`));
                  });
                }),
            ),
          );

  for (const result of results) {
    files += result.files;
    functions += result.functions;
    memoSlots += result.memoSlots;
    errors += result.errors;
    for (const message of result.messages) process.stderr.write(message);
    for (const [key, fileFunctions, fileMemoSlots] of result.passed) {
      nextCache[key] = [fileFunctions, fileMemoSlots];
    }
  }

  if (cachePath && errors === 0) {
    mkdirSync(dirname(cachePath), { recursive: true });
    writeFileSync(cachePath, JSON.stringify({ version: cacheVersion, entries: nextCache }));
  }

  if (!functions || errors) process.exitCode = 1;
  const cacheNote = cachePath ? ` (${cacheHits} cached, ${toCompile.length} compiled)` : "";
  process.stdout.write(
    `React Compiler: ${files} files, ${functions} compiled functions, ${memoSlots} memo slots, ${errors} errors or skipped functions.${cacheNote}\n`,
  );
}
