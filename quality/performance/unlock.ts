import { execFileSync } from "node:child_process";
import { Database } from "bun:sqlite";
import {
  closeSync,
  fsyncSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { cpus } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { Page } from "@playwright/test";
import { readImageProof } from "../../packages/vault-store/src/image-proof";
import { cloneStressClinic, sha256File } from "../seed/stress-files";
import type { ChaoticClinicManifest } from "../seed/contract";
import { closeHelpIfOpen } from "../e2e/helpers";
import { click } from "./interactions";
import { inspectPackagedClinic, launchPackagedClinic } from "./packaged-clinic";

const budgetMs = 5_000;

function publicationProof(vaultPath: string) {
  using sqlite = new Database(vaultPath, { readonly: true, strict: true });
  const proof = readImageProof(sqlite);
  if (!proof) throw new Error("O cofre fechado não contém uma prova de publicação.");
  return proof;
}

function evictClinicPages(files: string[]) {
  if (process.platform !== "linux")
    throw new Error("--cold-files exige Linux com fadvise e fincore.");
  for (const file of files) {
    const fd = openSync(file, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    execFileSync("fadvise", ["--advice", "dontneed", file]);
  }
  const bytes = execFileSync(
    "fincore",
    ["--bytes", "--noheadings", "--raw", "--output", "RES", ...files],
    { encoding: "utf8" },
  )
    .trim()
    .split(/\s+/u);
  if (bytes.length !== files.length || bytes.some((n) => n !== "0")) {
    throw new Error("O sistema manteve páginas da cópia sintética em cache.");
  }
}

async function measureOpen(page: Page, manifest: ChaoticClinicManifest) {
  const button = page.getByRole("button", { name: "Abrir cofre", exact: true });
  const admin = manifest.accounts.admin;
  const group = '[role="radiogroup"][aria-label="Perfis locais"]';
  const times: number[] = [];
  await page.getByLabel("Senha mestra do cofre", { exact: true }).fill(manifest.recoveryPassphrase);
  const url = new URL("/api/vault/unlock", page.url()).href;
  const response = page
    .waitForResponse((item) => item.url() === url && item.request().method() === "POST", {
      timeout: 25_000,
    })
    .then(async (item) => {
      if (!item.ok() || (await item.json()).state !== "unlocked")
        throw new Error("Resposta de abertura inválida. HTTP " + item.status());
      return item;
    });
  const problem = page
    .getByRole("alert")
    .or(page.getByRole("heading", { name: "Servidor indisponível", exact: true }))
    .first();
  const guard = problem.waitFor({ timeout: 25_000 }).then(async () => {
    throw new Error("Falha visível ao abrir o cofre: " + (await problem.innerText()));
  });
  const visible = click(button, [{ selector: group + " label span", text: admin.name }], times);
  const [reply] = await Promise.race([Promise.all([response, visible]), guard]);
  await reply.finished();
  const { requestStart, responseEnd } = reply.request().timing();
  return {
    clickToProfileMs: times[0]!,
    unlockHttpMs:
      responseEnd >= requestStart && requestStart >= 0 ? responseEnd - requestStart : null,
  };
}

async function enterDashboard(page: Page, manifest: ChaoticClinicManifest) {
  const admin = manifest.accounts.admin;
  await page
    .getByRole("radiogroup", { name: "Perfis locais" })
    .locator("label")
    .filter({ hasText: admin.name })
    .click();
  const usePassword = page.getByRole("button", { name: "Usar senha", exact: true });
  if (await usePassword.isVisible()) await usePassword.click();
  await page.getByLabel("Senha do perfil", { exact: true }).fill(admin.password);
  const submittedAt = performance.now();
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  const searchTrigger = page.getByRole("button", { name: "Buscar", exact: true });
  const help = page.getByRole("heading", { name: "Ajuda rápida" });
  await help.or(searchTrigger).first().waitFor();
  await closeHelpIfOpen(page);
  const patient = manifest.patients[0]!;
  await searchTrigger.click();
  const patientSearch = page.getByRole("combobox", {
    name: "Buscar páginas, pacientes e ações",
  });
  await patientSearch.waitFor();
  await page.keyboard.insertText(patient.cpf);
  if ((await patientSearch.inputValue()) !== patient.cpf)
    throw new Error("A busca global não aceitou digitação.");
  const signInToUsableDashboardMs = performance.now() - submittedAt;
  await page.getByRole("option", { name: patient.fullName }).first().waitFor({ state: "visible" });
  return { signInToUsableDashboardMs, signInToPatientResultMs: performance.now() - submittedAt };
}

async function run() {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((arg) => arg !== "--"),
    options: {
      vault: { type: "string" },
      executable: { type: "string" },
      out: { type: "string" },
      samples: { type: "string", default: "3" },
      "cold-files": { type: "boolean" },
      "first-open": { type: "boolean" },
      "same-clinic": { type: "boolean" },
      "with-login": { type: "boolean" },
    },
  });
  const count = Number(values.samples);
  if (!values.vault || !values.executable || !Number.isSafeInteger(count) || count < 1)
    throw new Error("Informe --vault, --executable e um número positivo de amostras.");
  if (values["first-open"] && values["same-clinic"])
    throw new Error("A primeira abertura exige uma cópia e um perfil novos por amostra.");
  const source = resolve(values.vault);
  const executable = resolve(values.executable);
  const samples: {
    launchToFormMs: number;
    launchToProfileMs: number;
    clickToProfileMs: number;
    unlockHttpMs: number | null;
    signInToUsableDashboardMs: number | null;
    signInToPatientResultMs: number | null;
    closeMs: number | null;
  }[] = [];
  const errors: string[] = [];
  let serverSha256: string | undefined;
  let vaultSha256: string | undefined;
  let buildVersion: string | undefined;
  let electronVersion: string | undefined;
  let patients: number | undefined;
  const startedAt = new Date().toISOString();
  const sameClinic = values["same-clinic"];
  const workspace = mkdtempSync(join(dirname(dirname(source)), ".medsuite-unlock-"));
  let workingCopy: Awaited<ReturnType<typeof cloneStressClinic>> | undefined;
  let previousProof: Buffer | undefined;
  async function attempt(index: number): Promise<void> {
    const directory = sameClinic ? workspace : mkdtempSync(join(workspace, "session-"));
    try {
      workingCopy ??= await cloneStressClinic(source, join(directory, "clinic"));
      const { vaultPath, manifest } = workingCopy;
      patients = manifest.patients.length;
      vaultSha256 = manifest.files["clinic.pepvault"];
      if (values["first-open"] && existsSync(vaultPath + ".verified"))
        throw new Error("A clínica de primeira abertura contém um selo externo .verified.");
      if (sameClinic) previousProof ??= publicationProof(vaultPath);
      if (values["cold-files"]) {
        const files = new Set(
          Object.keys(manifest.files).map((name) => join(dirname(vaultPath), name)),
        );
        for (const suffix of ["-wal", "-shm"]) {
          if (existsSync(vaultPath + suffix)) files.add(vaultPath + suffix);
        }
        evictClinicPages([...files]);
      }
      const launchStart = performance.now();
      const app = await launchPackagedClinic(executable, directory, vaultPath);
      try {
        const packaged = await inspectPackagedClinic(app);
        ({ buildVersion, electronVersion } = packaged);
        const { page } = packaged;
        const form = page.getByLabel("Senha mestra do cofre", { exact: true });
        page.on("pageerror", (error) => errors.push("Renderizador: " + error.message));
        await form.waitFor();
        const launchToFormMs = performance.now() - launchStart;
        try {
          const opened = await measureOpen(page, manifest);
          if (values["first-open"] && existsSync(vaultPath + ".verified"))
            throw new Error("A abertura do perfil produziu um selo externo .verified.");
          const sample = {
            launchToFormMs,
            launchToProfileMs: performance.now() - launchStart,
            ...opened,
            signInToUsableDashboardMs: null as number | null,
            signInToPatientResultMs: null as number | null,
            closeMs: null as number | null,
          };
          samples.push(sample);
          process.stderr.write(
            `Abertura ${index}/${count}: ${Math.round(sample.clickToProfileMs)} ms\n`,
          );
          if (values["with-login"]) {
            Object.assign(sample, await enterDashboard(page, manifest));
            if (sameClinic) {
              const signedOut = await page.evaluate(async () => {
                const reply = await fetch("/api/auth/sign-out", {
                  method: "POST",
                  credentials: "same-origin",
                  headers: { "Content-Type": "application/json" },
                  body: "{}",
                });
                return reply.ok;
              });
              if (!signedOut) throw new Error("O encerramento da sessão falhou.");
            }
          }
        } finally {
          serverSha256 ??= await sha256File(packaged.serverPath);
        }
      } finally {
        const closing = performance.now();
        await app.close();
        if (samples.length === index) samples[index - 1]!.closeMs = performance.now() - closing;
      }
      if (existsSync(vaultPath + ".verified"))
        throw new Error("O fechamento criou um selo externo .verified.");
      if (sameClinic) {
        const proof = publicationProof(vaultPath);
        if (previousProof?.equals(proof))
          throw new Error("O fechamento não renovou a prova dentro do cofre.");
        previousProof = proof;
      }
    } catch (error) {
      errors.push(
        `Amostra ${index}: ` +
          (error instanceof Error ? error.message.split("\nCall log:")[0] : String(error)),
      );
      return;
    } finally {
      if (!sameClinic) {
        workingCopy = undefined;
        rmSync(directory, { recursive: true, force: true });
      }
    }
    if (index < count && !errors.length) await attempt(index + 1);
  }
  try {
    await attempt(1);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
  const maxMs = samples.length
    ? Math.max(...samples.map((sample) => sample.clickToProfileMs))
    : null;
  const maxLaunchToProfileMs = samples.length
    ? Math.max(...samples.map((sample) => sample.launchToProfileMs))
    : null;
  const passed =
    samples.length === count &&
    errors.length === 0 &&
    maxMs !== null &&
    maxMs <= budgetMs &&
    (!values["first-open"] || (maxLaunchToProfileMs !== null && maxLaunchToProfileMs <= budgetMs));
  const report = {
    startedAt,
    platform: process.platform,
    arch: process.arch,
    cpu: cpus()[0]?.model,
    buildVersion,
    electronVersion,
    serverSha256,
    vaultSha256,
    patients,
    processPerSample: "fresh",
    firstOpen: values["first-open"] ?? false,
    clinicPerSample: sameClinic ? "previous session after verified close" : "independent copy",
    fileCache: values["cold-files"]
      ? "zero resident fixture pages before launch"
      : "uncontrolled after verified clone",
    requestedSamples: count,
    budgetMs,
    maxMs,
    maxLaunchToProfileMs,
    passed,
    samples,
    errors,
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
