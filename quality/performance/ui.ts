import { inspectPackagedClinic, launchPackagedClinic } from "./packaged-clinic";
import type { ElectronApplication, Page, Request } from "@playwright/test";
import { backgroundStats, startBackgroundSearches } from "./background-search";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { cloneStressClinic, sha256File } from "../seed/stress-files";
import type { ChaoticClinicManifest } from "../seed/contract";
import {
  completionBudgetsMs,
  evaluateScenarioGate,
  feedbackBudgetsMs,
  measureVaultStorageFootprint,
  percentile,
  type ClientLoad,
  type VaultStorageFootprint,
} from "./budgets";
import {
  completionActions,
  consultations,
  feedbackActions,
  prepareDirectory,
  registration,
  sampleCount,
  searchAndOpen,
  type Samples,
} from "./interactions";

const pathOf = (url: string) =>
  new URL(url).pathname.replace(/[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}/giu, "{id}");

export interface ChildProcessMemory {
  readonly electronRssBytes: number;
  readonly childRssBytes: number | null;
  readonly totalRssBytes: number;
  readonly childProcessCount: number | null;
  readonly memoryScope: string;
}

export interface RendererHeapMetrics {
  readonly jsHeapUsedBytes: number | null;
  readonly jsHeapTotalBytes: number | null;
}

export function sampleChildProcessTreeRssBytes(rootPid: number | undefined): {
  readonly childRssBytes: number | null;
  readonly childProcessCount: number | null;
} {
  if (!rootPid || !Number.isSafeInteger(rootPid) || rootPid <= 0 || process.platform !== "win32") {
    return { childRssBytes: null, childProcessCount: null };
  }
  try {
    const script = [
      "$all = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,WorkingSetSize",
      "$byParent = @{}",
      "foreach ($p in $all) { if (-not $byParent.ContainsKey($p.ParentProcessId)) { $byParent[$p.ParentProcessId] = @() }; $byParent[$p.ParentProcessId] += $p }",
      `$queue = New-Object System.Collections.Queue; $queue.Enqueue(${rootPid})`,
      "$seen = @{}; $total = [int64]0; $count = 0",
      "while ($queue.Count -gt 0) {",
      "  $pidCur = [uint32]$queue.Dequeue()",
      "  if ($byParent.ContainsKey($pidCur)) {",
      "    foreach ($c in $byParent[$pidCur]) {",
      "      if ($seen.ContainsKey($c.ProcessId)) { continue }",
      "      $seen[$c.ProcessId] = $true",
      "      $queue.Enqueue($c.ProcessId)",
      "      if ($c.Name -match 'pluma-health|medcalc_native') { $total += [int64]$c.WorkingSetSize; $count++ }",
      "    }",
      "  }",
      "}",
      "@{ bytes = $total; count = $count } | ConvertTo-Json -Compress",
    ].join("; ");
    const result = Bun.spawnSync(
      ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
      { stdout: "pipe", stderr: "ignore", timeout: 5_000 },
    );
    if (result.exitCode !== 0) return { childRssBytes: null, childProcessCount: null };
    const parsed: unknown = JSON.parse(new TextDecoder().decode(result.stdout).trim());
    return typeof parsed === "object" &&
      parsed !== null &&
      "bytes" in parsed &&
      "count" in parsed &&
      typeof parsed.bytes === "number" &&
      typeof parsed.count === "number"
      ? { childRssBytes: parsed.bytes, childProcessCount: parsed.count }
      : { childRssBytes: null, childProcessCount: null };
  } catch {
    return { childRssBytes: null, childProcessCount: null };
  }
}

export async function sampleProcessMemory(app: ElectronApplication): Promise<ChildProcessMemory> {
  const workingSetsKiB = await app.evaluate(({ app: host }) =>
    host.getAppMetrics().map(({ memory }) => memory.workingSetSize),
  );
  const electronRssBytes = workingSetsKiB.reduce((sum, kib) => sum + kib * 1024, 0);
  const { childRssBytes, childProcessCount } = sampleChildProcessTreeRssBytes(app.process().pid);
  return {
    electronRssBytes,
    childRssBytes,
    totalRssBytes: electronRssBytes + (childRssBytes ?? 0),
    childProcessCount,
    memoryScope:
      childRssBytes === null
        ? "Electron processes + runner; standalone server/Lean RSS unavailable on this host"
        : "Electron processes + standalone pluma-health/medcalc_native children + runner",
  };
}

export async function readRendererHeap(page: Page): Promise<RendererHeapMetrics> {
  try {
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send("Performance.enable");
      const { metrics } = await cdp.send("Performance.getMetrics");
      const jsHeapUsedBytes = metrics.find((item) => item.name === "JSHeapUsedSize")?.value ?? null;
      const jsHeapTotalBytes =
        metrics.find((item) => item.name === "JSHeapTotalSize")?.value ?? null;
      return { jsHeapUsedBytes, jsHeapTotalBytes };
    } finally {
      await cdp.detach().catch(() => {});
    }
  } catch {
    return { jsHeapUsedBytes: null, jsHeapTotalBytes: null };
  }
}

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
  const p50Ms = percentile(sorted, 0.5);
  const p95Ms = percentile(sorted, 0.95);
  return {
    budgetMs,
    count: samples.length,
    firstMs: samples[0] ?? null,
    p50Ms,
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
      warm: { type: "boolean", default: false },
    },
  });
  if (!values.vault || !values.executable) throw new Error("Informe --vault e --executable.");
  if (values.clients !== "1" && values.clients !== "5")
    throw new Error("--clients deve ser 1 ou 5.");
  const clients: ClientLoad = values.clients === "5" ? 5 : 1;
  const load = backgroundStats(clients);
  const runMode: "cold" | "warm" = values.warm ? "warm" : "cold";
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
  const cpuStart = process.cpuUsage();
  const resources: {
    lastProcessMemory: ChildProcessMemory | null;
    peakRunnerRssBytes: number;
    peakTotalRssBytes: number;
    jsHeapUsedBytes: number | null;
    jsHeapTotalBytes: number | null;
    storageBefore: VaultStorageFootprint | null;
    storageAfter: VaultStorageFootprint | null;
  } = {
    lastProcessMemory: null,
    peakRunnerRssBytes: process.memoryUsage.rss(),
    peakTotalRssBytes: process.memoryUsage.rss(),
    jsHeapUsedBytes: null,
    jsHeapTotalBytes: null,
    storageBefore: null,
    storageAfter: null,
  };
  const startedAt = new Date().toISOString();
  const sampleResources = async (app: ElectronApplication, page: Page) => {
    const runnerRss = process.memoryUsage.rss();
    resources.peakRunnerRssBytes = Math.max(resources.peakRunnerRssBytes, runnerRss);
    const processMem = await sampleProcessMemory(app).catch(() => null);
    if (processMem) {
      resources.lastProcessMemory = processMem;
      resources.peakTotalRssBytes = Math.max(
        resources.peakTotalRssBytes,
        processMem.totalRssBytes + runnerRss,
      );
    }
    const heap = await readRendererHeap(page);
    if (heap.jsHeapUsedBytes !== null) {
      resources.jsHeapUsedBytes = Math.max(resources.jsHeapUsedBytes ?? 0, heap.jsHeapUsedBytes);
    }
    if (heap.jsHeapTotalBytes !== null) {
      resources.jsHeapTotalBytes = Math.max(resources.jsHeapTotalBytes ?? 0, heap.jsHeapTotalBytes);
    }
  };
  try {
    const { vaultPath, manifest } = await cloneStressClinic(source, join(directory, "clinic"));
    resources.storageBefore = measureVaultStorageFootprint(vaultPath);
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
        } finally {
          await sampleResources(app, page);
        }
      };
      const directoryStart = performance.now();
      await prepareDirectory(page, origin);
      directoryReadyMs = performance.now() - directoryStart;
      await sampleResources(app, page);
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
      resources.storageAfter = measureVaultStorageFootprint(vaultPath);
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  const cpuDelta = process.cpuUsage(cpuStart);
  const completionBudgets = completionBudgetsMs(clients);
  const feedback = Object.fromEntries(
    feedbackActions.map((name) => [name, summarize(samples[name], feedbackBudgetsMs[name])]),
  );
  const completion = Object.fromEntries(
    completionActions.map((name) => [name, summarize(samples[name], completionBudgets[name])]),
  );
  const gate = evaluateScenarioGate({ feedback, completion, errors });
  const report = {
    startedAt,
    platform: process.platform,
    arch: process.arch,
    cpuModel: cpus()[0]?.model,
    cpu: {
      userMs: cpuDelta.user / 1_000,
      systemMs: cpuDelta.system / 1_000,
    },
    memory: {
      peakRssBytes: resources.peakTotalRssBytes,
      peakRunnerRssBytes: resources.peakRunnerRssBytes,
      electronRssBytes: resources.lastProcessMemory?.electronRssBytes ?? null,
      childRssBytes: resources.lastProcessMemory?.childRssBytes ?? null,
      childProcessCount: resources.lastProcessMemory?.childProcessCount ?? null,
      jsHeapUsedBytes: resources.jsHeapUsedBytes,
      jsHeapTotalBytes: resources.jsHeapTotalBytes,
      memoryScope:
        resources.lastProcessMemory?.memoryScope ??
        "Runner process only (Electron metrics unavailable)",
    },
    storage: {
      before: resources.storageBefore,
      after: resources.storageAfter,
    },
    runMode,
    warm: runMode === "warm",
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
    passed: gate.passed,
    failedFeedback: gate.failedFeedback,
    failedCompletion: gate.failedCompletion,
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
  if (!gate.passed) process.exitCode = 1;
}

if (import.meta.main) await run();
