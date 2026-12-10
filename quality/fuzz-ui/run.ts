import { chromium, type Browser, type BrowserContext } from "@playwright/test";
import * as fc from "fast-check";
import { mkdirSync, mkdtempSync, copyFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ChaoticClinicHandle } from "../seed/contract";
import { createChaoticClinicVault } from "../seed/chaotic-clinic";
import { startClinicServer } from "../seed/server";
import { command, commandNames, openChart, traces, type BrowserClinic, type Model } from "./model";
import { captureErrors, watchPatientTransitions } from "./oracle";

const output = resolve("output/fuzz-ui");
const matrix = [
  { width: 1366, height: 768, deviceScaleFactor: 1.25 },
  { width: 1440, height: 900, deviceScaleFactor: 1 },
  { width: 390, height: 844, deviceScaleFactor: 1 },
].flatMap((viewport) =>
  (["light", "dark"] as const).map((colorScheme) => ({
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: viewport.deviceScaleFactor,
    colorScheme,
  })),
);
type Screen = (typeof matrix)[number];
type Command = fc.AsyncCommand<Model, BrowserClinic>;

function setting(key: string, fallback: number, min: number, max: number) {
  const value = Number(process.env[key] ?? fallback);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error("Invalid " + key);
  return value;
}

async function run() {
  const seed = setting("MEDSUITE_FUZZ_SEED", 42, -2147483648, 2147483647);
  const runsPerViewport = setting("MEDSUITE_FUZZ_RUNS", 3, 1, 10000);
  const maxCommands = setting("MEDSUITE_FUZZ_MAX_COMMANDS", 12, 1, 1000);
  const stats: {
    screen: Screen;
    examples: number;
    steps: Record<string, number>;
    routes: string[];
  }[] = [];
  mkdirSync(output, { recursive: true });
  const clinic = await createChaoticClinicVault({ seed });
  const work = mkdtempSync(join(tmpdir(), "medsuite-ui-fuzz-"));
  let browser: Browser | undefined;
  const summary = () =>
    writeFileSync(
      join(output, "summary.json"),
      JSON.stringify({ seed, runsPerViewport, maxCommands, scenarios: stats }, null, 2) + "\n",
    );
  try {
    browser = await chromium.launch();
    await matrix.reduce(async (previous, screen, index) => {
      await previous;
      const counts: Record<string, number> = {};
      const routes = new Set<string>();
      const stat = { screen, examples: 0, steps: counts, routes: [] as string[] };
      stats.push(stat);
      const baseline = Array.from({ length: Math.min(maxCommands, commandNames.length) }, (_, i) =>
        command(commandNames[(index * 3 + i) % commandNames.length]!, i + index),
      );
      let failedSteps: string[] = [];
      const explore = async (commands: Iterable<Command>) => {
        const steps: string[] = [];
        try {
          await exercise(browser!, clinic, work, screen, commands, steps, routes);
        } catch (error) {
          failedSteps = steps;
          throw error;
        }
        for (const label of steps) {
          const name = label.split("(")[0]!;
          counts[name] = (counts[name] ?? 0) + 1;
        }
        stat.examples++;
        stat.routes = [...routes];
      };
      const generated: fc.Arbitrary<Iterable<Command>> = fc.oneof(
        { weight: 1, arbitrary: fc.subarray(baseline) },
        { weight: 99, arbitrary: traces(maxCommands) },
      );
      const property = fc.asyncProperty(generated, explore);
      const result = await fc.check(property, {
        seed: seed + index,
        numRuns: runsPerViewport + 1,
        examples: [[baseline]],
      });
      if (result.failed) {
        const commands = [...(result.counterexample?.[0] ?? [])].filter((c) =>
          failedSteps.includes(c.toString()),
        );
        const failure = String(result.errorInstance);
        const sequence = failedSteps;
        const details = {
          seed,
          screen,
          propertySeed: result.seed,
          path: result.counterexamplePath,
          shrinks: result.numShrinks,
          commands: commands.map((c) => c.toString()),
          executed: sequence,
          failure,
        };
        for (const name of ["trace.zip", "screenshot.png"])
          if (existsSync(join(work, name))) copyFileSync(join(work, name), join(output, name));
        writeFileSync(join(output, "error.json"), JSON.stringify(details, null, 2) + "\n");
        throw new Error(JSON.stringify(details));
      }
      console.log(JSON.stringify(stat));
    }, Promise.resolve());
  } finally {
    summary();
    try {
      await browser?.close();
    } finally {
      clinic.dispose();
      rmSync(work, { recursive: true, force: true });
    }
  }
}

async function exercise(
  browser: Browser,
  clinic: ChaoticClinicHandle,
  work: string,
  screen: Screen,
  commands: Iterable<Command>,
  steps: string[],
  routes: Set<string>,
) {
  const directory = mkdtempSync(join(work, "clinic-"));
  let context: BrowserContext | undefined;
  let server: Awaited<ReturnType<typeof startClinicServer>> | undefined;
  try {
    server = await startClinicServer(clinic.cloneTo(directory), clinic.manifest);
    context = await browser.newContext({
      baseURL: server.origin,
      viewport: { width: screen.width, height: screen.height },
      deviceScaleFactor: screen.deviceScaleFactor,
      colorScheme: screen.colorScheme,
    });
    const separator = server.cookie.indexOf("=");
    await context.addCookies([
      {
        name: server.cookie.slice(0, separator),
        value: server.cookie.slice(separator + 1),
        url: server.origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    await context.addInitScript((theme) => {
      localStorage.setItem("pluma-health-onboarding-seen", "true");
      if (!localStorage.getItem("theme")) localStorage.setItem("theme", theme);
    }, screen.colorScheme);
    await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame() && frame.url().startsWith(server!.origin + "/"))
        routes.add(new URL(frame.url()).pathname);
    });
    const real = { page, manifest: clinic.manifest, errors: captureErrors(page), steps, routes };
    await watchPatientTransitions(page, clinic.manifest, real.errors);
    const model: Model = { patient: 0, tab: "Resumo", dark: screen.colorScheme === "dark" };
    try {
      await openChart(model, real);
      await fc.asyncModelRun(() => ({ model, real }), commands);
      if (real.errors.length) throw new Error(real.errors.join("\n"));
    } catch (error) {
      await page.screenshot({ path: join(work, "screenshot.png"), timeout: 5000 });
      await context.tracing.stop({ path: join(work, "trace.zip") });
      throw error;
    }
  } finally {
    try {
      await context?.close();
    } finally {
      try {
        await server?.close();
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }
  }
}

await run();
