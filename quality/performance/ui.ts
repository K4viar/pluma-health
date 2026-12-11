import { inspectPackagedClinic, launchPackagedClinic } from "./packaged-clinic";
import type { Page, Request } from "@playwright/test";
import { backgroundStats, startBackgroundSearches } from "./background-search";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { cloneStressClinic, sha256File } from "../seed/stress-files";
import type { ChaoticClinicManifest } from "../seed/contract";
import {
  completionActions,
  consultations,
  feedbackActions,
  feedbackBudgetMs,
  prepareDirectory,
  registration,
  sampleCount,
  searchAndOpen,
  type Interaction,
  type Samples,
} from "./interactions";

const pathOf = (url: string) =>
  new URL(url).pathname.replace(/[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}/giu, "{id}");

async function authenticate(
  page: Page,
  origin: string,
  manifest: ChaoticClinicManifest,
  setup: { unlockMs: number | null },
) {
  const { email, password } = manifest.accounts.admin;
  const post = async (path: string, data: object) => {
    const response = await page.request.post(origin + path, {
      headers: { Origin: origin },
      data,
      timeout: 1_200_000,
    });
    if (!response.ok()) throw new Error(path + " retornou HTTP " + response.status());
  };
  process.stderr.write("Desbloqueando a cópia da clínica\n");
  const start = performance.now();
  await post("/api/vault/unlock", { passphrase: manifest.recoveryPassphrase });
  setup.unlockMs = performance.now() - start;
  process.stderr.write(`Cofre desbloqueado em ${Math.round(setup.unlockMs)} ms\n`);
  await post("/api/auth/sign-in/password", { email, password });
}

export function summarize(samples: readonly number[], budgetMs: number | null) {
  const sorted = samples.toSorted((a, b) => a - b);
  const p95Ms = sorted[Math.ceil(sorted.length * 0.95) - 1] ?? null;
  return {
    budgetMs,
    count: samples.length,
    firstMs: samples[0] ?? null,
    p95Ms,
    passed:
      samples.length === sampleCount && p95Ms !== null && (budgetMs === null || p95Ms <= budgetMs),
    samplesMs: samples,
  };
}

async function run() {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((arg) => arg !== "--"),
    options: {
      vault: { type: "string" },
      executable: { type: "string" },
      out: { type: "string" },
      clients: { type: "string", default: "1" },
    },
  });
  if (!values.vault || !values.executable) throw new Error("Informe --vault e --executable.");
  if (values.clients !== "1" && values.clients !== "5")
    throw new Error("--clients deve ser 1 ou 5.");
  const load = backgroundStats(values.clients === "5" ? 5 : 1);
  const executablePath = resolve(values.executable);
  const source = resolve(values.vault);
  const directory = mkdtempSync(join(dirname(dirname(source)), ".pluma-perf-ui-"));
  const samples: Samples = {
    openRegistration: [],
    closeRegistration: [],
    openPatientChart: [],
    startEncounter: [],
    startEncounterEditor: [],
    selectConsultation: [],
    selectRegistration: [],
    searchResult: [],
    searchHttp: [],
    editorAcceptedText: [],
    registrationReady: [],
  };
  const errors: string[] = [];
  const failedRequests: Record<string, number> = {};
  let patientCount = 0;
  let directoryReadyMs: number | null = null;
  const setup: { unlockMs: number | null } = { unlockMs: null };
  let electronVersion: string | undefined;
  let buildVersion: string | undefined;
  let serverSha256: string | undefined;
  let vaultSha256: string | undefined;
  const startedAt = new Date().toISOString();
  try {
    const { vaultPath, manifest } = await cloneStressClinic(source, join(directory, "clinic"));
    patientCount = manifest.patients.length;
    vaultSha256 = manifest.files["clinic.plumavault"];
    const app = await launchPackagedClinic(executablePath, directory, vaultPath);
    try {
      process.stderr.write(`PID principal do Electron: ${app.process().pid}\n`);
      const packaged = await inspectPackagedClinic(app);
      ({ buildVersion, electronVersion } = packaged);
      serverSha256 = await sha256File(packaged.serverPath);
      const { page, origin } = packaged;
      await authenticate(page, origin, manifest, setup);
      const startedIn = new WeakMap<Request, string>();
      let phase: string | undefined;
      page.on("request", (request) => {
        if (phase && request.url().startsWith(origin + "/api/")) startedIn.set(request, phase);
      });
      page.on("pageerror", (error) => {
        if (phase) errors.push(phase + " / renderizador: " + error.message);
      });
      page.on("requestfailed", (request) => {
        const stage = startedIn.get(request);
        if (!phase || !stage) return;
        const key = [
          stage,
          request.method(),
          pathOf(request.url()),
          request.failure()?.errorText,
        ].join(" ");
        failedRequests[key] = (failedRequests[key] ?? 0) + 1;
      });
      page.on("response", (response) => {
        const stage = startedIn.get(response.request());
        if (phase && stage && response.status() >= 400) {
          errors.push(
            stage +
              " / HTTP " +
              response.status() +
              " " +
              response.request().method() +
              " " +
              pathOf(response.url()),
          );
        }
      });
      const check = async (name: string, execute: () => Promise<void>) => {
        phase = name;
        process.stderr.write("Medindo " + name + "\n");
        try {
          await execute();
        } catch (error) {
          errors.push(name + ": " + (error instanceof Error ? error.message : String(error)));
        }
      };
      const directoryStart = performance.now();
      await prepareDirectory(page, origin);
      directoryReadyMs = performance.now() - directoryStart;
      const stopLoad = await startBackgroundSearches(page, origin, manifest, load);
      try {
        await check("registration", () => registration(page, samples));
        await check("searchAndOpen", () => searchAndOpen(page, origin, manifest, samples));
        await check("consultations", () => consultations(page, origin, manifest, samples));
      } finally {
        phase = undefined;
        await stopLoad();
      }
    } finally {
      await app.close();
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  const metrics = (names: readonly Interaction[], budget: number | null) =>
    Object.fromEntries(names.map((name) => [name, summarize(samples[name], budget)]));
  const feedback = metrics(feedbackActions, feedbackBudgetMs);
  const completion = metrics(completionActions, null);
  const passed =
    errors.length === 0 &&
    [...Object.values(feedback), ...Object.values(completion)].every((metric) => metric.passed);
  const report = {
    startedAt,
    platform: process.platform,
    arch: process.arch,
    cpu: cpus()[0]?.model,
    buildVersion,
    serverSha256,
    vaultSha256,
    electronVersion,
    patientCount,
    unlockMs: setup.unlockMs,
    directoryReadyMs,
    load,
    sampleCountPerAction: sampleCount,
    percentile: "nearest-rank",
    feedbackMeasurement:
      "click.timeStamp até o primeiro quadro com o estado visível, confirmado no quadro seguinte",
    passed,
    feedback,
    completion,
    failedRequests,
    errors: errors.map((message) => message.split("\nCall log:")[0]),
  };
  const json = JSON.stringify(report, null, 2) + "\n";
  if (values.out) {
    mkdirSync(dirname(resolve(values.out)), { recursive: true });
    writeFileSync(values.out, json, { flag: "wx", mode: 0o600 });
  }
  process.stdout.write(json);
  if (!passed) process.exitCode = 1;
}

if (import.meta.main) await run();
