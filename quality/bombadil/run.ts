import { chromium, type BrowserContext } from "@playwright/test";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { createChaoticClinicVault, cloneExportedClinic } from "../seed/chaotic-clinic";
import type { ChaoticClinicHandle, ChaoticClinicManifest } from "../seed/contract";
import { startClinicServer } from "../seed/server";

const executable = resolve("node_modules/.bin/bombadil");

async function reportTrace(trace: string, origin: string) {
  const child = spawn(executable, ["trace", "--json", trace], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = new Promise((done, reject) => {
    child.once("error", reject);
    child.once("close", done);
  });
  const routes = new Set<string>();
  const views = new Set<string>();
  let blockedRxObserved = false;
  let states = 0;
  let transitions = 0;
  let previous: string | undefined;
  for await (const line of createInterface({ input: child.stdout })) {
    const {
      metadata,
    }: {
      metadata: {
        state: { url: string };
        snapshots: { value: unknown }[];
      };
    } = JSON.parse(line);
    const { pathname, origin: visitedOrigin } = new URL(metadata.state.url);
    if (visitedOrigin !== origin) throw new Error("Bombadil left the synthetic clinic");
    routes.add(pathname);
    if (previous && pathname !== previous) transitions++;
    previous = pathname;
    for (const { value } of metadata.snapshots) {
      if (typeof value !== "object" || !value) continue;
      if (
        "path" in value &&
        value.path === pathname &&
        "ready" in value &&
        value.ready === true &&
        "correctHeader" in value
      )
        views.add(pathname);
      if (
        "blockedCards" in value &&
        typeof value.blockedCards === "number" &&
        value.blockedCards > 0
      )
        blockedRxObserved = true;
    }
    states++;
  }
  if ((await exited) !== 0) throw new Error("Bombadil trace decoding failed");
  return { states, transitions, blockedRxObserved, routes: [...routes], readyRoutes: [...views] };
}

const args = process.argv.slice(2);
const { values } = parseArgs({
  args: args[0] === "--" ? args.slice(1) : args,
  options: {
    duration: { type: "string", default: process.env.PLUMA_BOMBADIL_SECONDS ?? "60" },
    seed: { type: "string", default: process.env.PLUMA_FUZZ_SEED ?? "42" },
    viewport: { type: "string", default: "desktop" },
    out: { type: "string", default: "output/bombadil" },
    vault: { type: "string" },
    reproduce: { type: "string" },
  },
});
const seed = Number(values.seed);
const duration = Number(values.duration);
if (
  !Number.isSafeInteger(seed) ||
  !Number.isSafeInteger(duration) ||
  duration <= 0 ||
  !["mobile", "desktop"].includes(values.viewport)
)
  throw new Error("Expected integer seed, positive duration, and desktop|mobile viewport");
const viewport =
  values.viewport === "mobile" ? { width: 390, height: 844 } : { width: 1440, height: 900 };
const temp = mkdtempSync(join(tmpdir(), "pluma-bombadil-"));
const controller = new AbortController();
const stop = () => controller.abort();
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
let handle: ChaoticClinicHandle | undefined;
let server: Awaited<ReturnType<typeof startClinicServer>> | undefined;
let context: BrowserContext | undefined;
try {
  let vault: string;
  let manifest: ChaoticClinicManifest;
  if (values.vault) {
    const fixture = cloneExportedClinic(resolve(values.vault), temp);
    vault = fixture.vaultPath;
    manifest = fixture.manifest;
  } else {
    handle = await createChaoticClinicVault({ seed });
    vault = handle.cloneTo(temp);
    manifest = handle.manifest;
  }
  controller.signal.throwIfAborted();
  server = await startClinicServer(vault, manifest);
  const { origin, cookie } = server;
  const patients = manifest.patients.map(({ id, fullName, cpf }) => ({ id, fullName, cpf }));
  const first = patients[0];
  if (!first) throw new Error("Synthetic patient roster is empty");
  const spec = join(temp, "spec.js");
  const bundle = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "spec.ts")],
    target: "browser",
    external: ["@antithesishq/bombadil", "@antithesishq/bombadil/*"],
    define: { plumaExpectedPatients: JSON.stringify(patients) },
  });
  if (!bundle.success || !bundle.outputs[0])
    throw new AggregateError(bundle.logs, "Bundling Bombadil properties failed");
  await Bun.write(spec, bundle.outputs[0]);
  const profile = join(temp, "chromium");
  context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    viewport,
    serviceWorkers: "block",
    args: ["--remote-debugging-port=0"],
    handleSIGINT: false,
    handleSIGTERM: false,
  });
  const failures = new Set<string>();
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    failures.add("Unexpected external request: " + url.origin);
    return route.abort();
  });
  context.on("response", (response) => {
    if (response.status() >= 500)
      failures.add("HTTP " + response.status() + " " + new URL(response.url()).pathname);
  });
  context.on("weberror", (error) => failures.add(error.error().message));
  context.on("console", (message) => {
    if (message.type() === "error") failures.add(message.text());
  });
  await context.addCookies(
    cookie.split("; ").map((pair) => {
      const index = pair.indexOf("=");
      return {
        name: pair.slice(0, index),
        value: pair.slice(index + 1),
        url: origin,
        httpOnly: true,
        sameSite: "Strict" as const,
      };
    }),
  );
  const page = context.pages()[0] ?? (await context.newPage());
  const url = origin + "/patients/" + encodeURIComponent(first.id);
  await page.goto(url);
  await page.getByRole("heading", { name: first.fullName, exact: true }).waitFor();
  const debugPort = Number(
    readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0],
  );
  if (!debugPort) throw new Error("Missing Chromium debugging port");
  mkdirSync(values.out, { recursive: true });
  const output = mkdtempSync(join(resolve(values.out), "seed-" + manifest.seed + "-"));
  const trace = join(output, "trace.bin");
  console.log(`Bombadil seed=${manifest.seed} viewport=${values.viewport} trace=${trace}`);
  controller.signal.throwIfAborted();
  const child = spawn(
    executable,
    [
      "browser",
      "test-external",
      url,
      spec,
      "--remote-debugger",
      "http://127.0.0.1:" + debugPort,
      "--width",
      String(viewport.width),
      "--height",
      String(viewport.height),
      "--instrument-javascript",
      "inline",
      "--output-path",
      trace,
      ...(values.reproduce
        ? ["--reproduce", resolve(values.reproduce)]
        : ["--exit-on-violation", "--time-limit", duration + "s"]),
    ],
    { stdio: "inherit", detached: true },
  );
  const terminate = () => {
    if (child.pid && child.exitCode === null && child.signalCode === null)
      process.kill(-child.pid, "SIGTERM");
  };
  controller.signal.addEventListener("abort", terminate, { once: true });
  try {
    const code = await new Promise((done, reject) => {
      child.once("error", reject);
      child.once("close", done);
    });
    controller.signal.throwIfAborted();
    await context.close();
    context = undefined;
    const metrics = await reportTrace(trace, origin);
    const summary = { seed: manifest.seed, viewport, ...metrics, errors: [...failures] };
    writeFileSync(join(output, "summary.json"), JSON.stringify(summary, null, 2));
    console.log(JSON.stringify(summary));
    if (code !== 0 || failures.size > 0)
      throw new Error("Bombadil failed (exit " + code + "), see " + output);
    if (
      !values.reproduce &&
      ![new URL(url).pathname, "/agenda", "/calculators"].every((path) =>
        metrics.readyRoutes.includes(path),
      )
    ) {
      throw new Error("Authenticated route coverage incomplete: " + metrics.readyRoutes.join(", "));
    }
  } catch (error) {
    const replay = join(output, "replay-clinic");
    if (values.vault) cloneExportedClinic(resolve(values.vault), replay);
    else handle?.cloneTo(replay);
    throw error;
  } finally {
    controller.signal.removeEventListener("abort", terminate);
    terminate();
  }
} finally {
  try {
    await context?.close();
  } finally {
    try {
      await server?.close();
    } finally {
      handle?.dispose();
      rmSync(temp, { recursive: true, force: true });
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
    }
  }
}
