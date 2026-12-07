import { transformSync } from "@babel/core";
import compiler from "babel-plugin-react-compiler";
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

const root = fileURLToPath(new URL("../", import.meta.url));
const sources = ["apps/web/src", "apps/android/src", "packages/medcalc-ui/src", "packages/ui/src"];

function checkFiles(filenames) {
  let functions = 0;
  let memoSlots = 0;
  let errors = 0;
  const messages = [];

  for (const filename of filenames) {
    const code = readFileSync(filename, "utf8");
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
                    functions++;
                    memoSlots += event.memoSlots;
                  } else if (
                    ["CompileError", "CompileSkip", "PipelineError"].includes(event.kind)
                  ) {
                    errors++;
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
      errors++;
      messages.push(
        `${relative(root, filename)}: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  }

  return { files: filenames.length, functions, memoSlots, errors, messages };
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

  const workerCount = Math.min(Math.max(1, availableParallelism()), 4, filenames.length);
  const chunks = Array.from({ length: workerCount }, () => []);
  for (const [index, filename] of filenames.entries()) chunks[index % workerCount].push(filename);

  const results =
    workerCount <= 1
      ? [checkFiles(filenames)]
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

  let files = 0;
  let functions = 0;
  let memoSlots = 0;
  let errors = 0;
  for (const result of results) {
    files += result.files;
    functions += result.functions;
    memoSlots += result.memoSlots;
    errors += result.errors;
    for (const message of result.messages) process.stderr.write(message);
  }

  if (!functions || errors) process.exitCode = 1;
  process.stdout.write(
    `React Compiler: ${files} files, ${functions} compiled functions, ${memoSlots} memo slots, ${errors} errors or skipped functions.\n`,
  );
}
