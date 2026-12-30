// Installed Windows smoke only. The caller owns a fresh temp directory, never an operator vault.
import { expect } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join, resolve } from "node:path";
import {
  createPatientAndOpen,
  setupFirstAdmin,
  signInAsAdmin,
  vaultRecoveryPassphrase,
} from "../e2e/helpers";
import { measureVaultStorageFootprint } from "./budgets";
import { prepareDirectory, sampleCount } from "./interactions";
import { inspectPackagedClinic, launchPackagedClinic } from "./packaged-clinic";
import { sampleChildProcessTreeRssBytes, summarize } from "./ui";

const [mode, location, installed, report] = process.argv.slice(2);
if (
  (mode !== "seed" && mode !== "cold" && mode !== "warm") ||
  !location ||
  !installed ||
  !report ||
  process.platform !== "win32"
)
  throw new Error(
    "Expected seed|cold|warm, owned fixture directory, installed Windows EXE, report.",
  );
const directory = resolve(location);
const vault = join(directory, "clinic.plumavault");
const marker = join(directory, "qa-source.txt");
const patient = "Paciente Sintético de Atualização";
if (mode === "seed")
  mkdirSync(directory); // Refuse to seed an existing directory.
else if (readFileSync(marker, "utf8") !== "pluma-candidate-qa-v1\n" || !existsSync(vault))
  throw new Error("Missing isolated release fixture.");
const session = join(directory, mode === "seed" ? "previous" : "candidate");
if (mode !== "warm") mkdirSync(session);
else if (!existsSync(join(session, "profile")))
  throw new Error("Warm session requires the cold profile.");
const started = performance.now();
const app = await launchPackagedClinic(resolve(installed), session, vault);
try {
  const { page, origin, buildVersion, electronVersion } = await inspectPackagedClinic(app);
  if (mode === "seed") {
    await setupFirstAdmin(page, {
      origin,
      axeLegacyMode: true,
      legacyOnboarding: true,
    });
    await signInAsAdmin(page, origin);
    await createPatientAndOpen(page, { name: patient, cpf: "529.982.247-25" });
    writeFileSync(marker, "pluma-candidate-qa-v1\n", { flag: "wx" });
    writeFileSync(report, JSON.stringify({ previousVersion: buildVersion }) + "\n", { flag: "wx" });
  } else {
    await page.getByLabel("Senha mestra do cofre", { exact: true }).fill(vaultRecoveryPassphrase);
    const [unlocked] = await Promise.all([
      page.waitForResponse(origin + "/api/vault/unlock"),
      page.getByRole("button", { name: "Destrancar cofre", exact: true }).click(),
    ]);
    expect(unlocked.ok()).toBe(true);
    await signInAsAdmin(page, origin);
    await prepareDirectory(page, origin);
    const link = page.locator('a[href^="/patients/"]').filter({ hasText: patient }).first();
    await link.waitFor();
    const id = await link.getAttribute("href");
    if (!id) throw new Error("Missing synthetic patient record after installation.");
    const samples: number[] = [];
    const measure = async () => {
      const clickAt = performance.now();
      await link.click();
      await expect(page.getByRole("heading", { name: patient, exact: true }).first()).toBeVisible();
      await page.getByRole("tab", { name: "Cadastro", exact: true }).click();
      const nameInput = page
        .locator('[role=tabpanel][aria-labelledby="tab-cadastro"] input:enabled')
        .filter({ visible: true });
      // The patient name is a live input value, not necessarily a serialized value attribute.
      await expect
        .poll(async () =>
          nameInput.evaluateAll(
            (nodes, expected) =>
              nodes.some((node) => node instanceof HTMLInputElement && node.value === expected),
            patient,
          ),
        )
        .toBe(true);
      samples.push(performance.now() - clickAt);
    };
    await measure();
    const launchToUsableChartMs = performance.now() - started;
    const workingSetsKiB = await app.evaluate(({ app: host }) =>
      host
        .getAppMetrics()
        .map(({ type, memory }) => ({ type, workingSetKiB: memory.workingSetSize })),
    );
    const childProcessMemory = sampleChildProcessTreeRssBytes(app.process().pid);
    const repeat = async (): Promise<void> => {
      if (samples.length >= sampleCount) return;
      await prepareDirectory(page, origin);
      await measure();
      return repeat();
    };
    await repeat();
    const summary = summarize(samples, null);
    if (!summary.passed) throw new Error("Missing completed interactions.");
    const storage = measureVaultStorageFootprint(vault);
    const signedOut = await page.request.post(origin + "/api/auth/sign-out", {
      headers: { Origin: origin },
    });
    expect(signedOut.ok()).toBe(true);
    writeFileSync(
      report,
      JSON.stringify(
        {
          buildVersion,
          electronVersion,
          platform: process.platform,
          arch: process.arch,
          cpu: cpus()[0]?.model,
          commit: process.env["GITHUB_SHA"] ?? null,
          mode,
          freshProcess: true,
          osFileCache: "uncontrolled",
          seed: "one patient created by the previous published Windows installer",
          action: "click patient to enabled registration containing their saved name",
          launchToUsableChartMs,
          percentile: "nearest-rank",
          completion: summary,
          storage,
          workingSetsKiB,
          childProcessMemory,
          memoryScope:
            childProcessMemory.childRssBytes === null
              ? "Electron processes at first usable chart; standalone server/Lean RSS unavailable"
              : "Electron processes at first usable chart plus standalone pluma-health/medcalc_native child RSS",
        },
        null,
        2,
      ) + "\n",
      { flag: "wx" },
    );
  }
} finally {
  await app.close();
}
