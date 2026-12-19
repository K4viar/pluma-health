import { _electron as electron, expect, test } from "@playwright/test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { selectProfile } from "../../apps/desktop/src/data-cleanup";

const desktop = resolve(import.meta.dir, "../../apps/desktop");

function desktopEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== "ELECTRON_RUN_AS_NODE") env[key] = value;
  }
  return env;
}

test("installed cleanup UI loads its assets and cancels without deleting data", async () => {
  const executablePath = process.env["PLUMA_DESKTOP_EXECUTABLE"];
  test.skip(
    !executablePath || process.env["PLUMA_QA_PACKAGED_UNINSTALL"] !== "1",
    "Requires the installer on an isolated Windows QA account",
  );
  if (!executablePath) throw new Error("Installed executable required");
  const app = await electron.launch({
    executablePath,
    args: ["--pluma-uninstall-cleanup"],
    env: desktopEnv(),
    chromiumSandbox: true,
  });
  try {
    const page = await app.firstWindow();
    const window = await app.browserWindow(page);
    expect(
      await window.evaluate(({ webContents }) => {
        webContents.openDevTools();
        return webContents.devToolsWebContents === null;
      }),
    ).toBe(true);
    await expect(page.getByRole("checkbox")).toHaveCount(5);
    await expect(page.locator("input:checked")).toHaveCount(0);
    await expect
      .poll(() =>
        page.locator("header img").evaluate((image: HTMLImageElement) => image.naturalWidth),
      )
      .toBeGreaterThan(0);
    await expect(page.locator('[data-size="clinical"]')).not.toHaveText("Calculando…");
    await page.getByRole("checkbox", { name: /Arquivos temporários e caches/ }).check();
    await expect(page.getByRole("button", { name: "Continuar com a limpeza" })).toBeEnabled();
    const child = app.process();
    const closed = app.waitForEvent("close");
    await page.getByRole("button", { name: "Cancelar" }).click();
    await closed;
    expect(child.exitCode).toBe(2);
  } finally {
    await app.close().catch(() => undefined);
  }
});

test("cleanup window defaults to preservation and confirms only selected categories", async () => {
  const root = mkdtempSync(join(tmpdir(), "pluma-cleanup-e2e-"));
  const executablePath = String(createRequire(join(desktop, "package.json"))("electron"));
  const built = await Bun.build({
    entrypoints: [join(desktop, "src/cleanup-window.ts")],
    target: "node",
    format: "cjs",
    external: ["electron"],
    naming: "cleanup-window.cjs",
    outdir: root,
  });
  expect(built.success).toBe(true);
  try {
    for (const mode of ["preserve", "clinical", "cancel"] as const) {
      const caseDir = join(root, mode);
      const layout = {
        appData: join(caseDir, "profile"),
        dataHome: join(caseDir, "data"),
        platform: process.platform,
      };
      const profile = selectProfile(layout);
      const vault = join(profile, "clinic.plumavault");
      const backup = join(profile, "snapshots", "backup.plumavault");
      const result = join(caseDir, "result.txt");
      const confirmations = join(caseDir, "confirmations.txt");
      const userData = join(caseDir, "electron");
      for (const path of [vault, backup]) {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, "synthetic");
      }
      mkdirSync(layout.dataHome, { recursive: true });
      mkdirSync(userData, { recursive: true });
      const main = join(caseDir, "main.cjs");
      writeFileSync(
        main,
        `const {app,dialog}=require('electron');const fs=require('node:fs');
const {showCleanup}=require(${JSON.stringify(join(root, "cleanup-window.cjs"))});
app.setPath('userData',${JSON.stringify(userData)});app.on('window-all-closed',()=>{});
let count=0;dialog.showMessageBox=async (_window,options)=>{fs.appendFileSync(${JSON.stringify(confirmations)},JSON.stringify(options)+'\\n');return {response:count++===0?0:1,checkboxChecked:false}};
app.whenReady().then(()=>showCleanup(${JSON.stringify(layout)},${JSON.stringify(join(desktop, "dist"))})).then(code=>{fs.writeFileSync(${JSON.stringify(result)},String(code));app.exit(code)});`,
      );
      const app = await electron.launch({ executablePath, args: [main], env: desktopEnv() });
      try {
        const page = await app.firstWindow();
        await expect(page.getByRole("checkbox")).toHaveCount(5);
        await expect(page.locator("input:checked")).toHaveCount(0);
        await expect(page.locator("#warning")).toBeHidden();
        await expect(page.locator('[data-size="clinical"]')).toHaveText("9 B");
        if (mode === "preserve") {
          const browserWindow = await app.browserWindow(page);
          for (const zoom of [1.25, 1.5]) {
            // eslint-disable-next-line no-await-in-loop -- check one zoom level before changing to the next
            await browserWindow.evaluate(
              ({ webContents }, factor) => webContents.setZoomFactor(factor),
              zoom,
            );
            // eslint-disable-next-line no-await-in-loop -- assert the current zoom level before changing it
            await expect
              .poll(() =>
                page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
              )
              .toBe(true);
            // eslint-disable-next-line no-await-in-loop -- verify both actions at each zoom level
            await expect(
              page.getByRole("button", { name: "Continuar preservando dados" }),
            ).toBeInViewport();
          }
          await browserWindow.evaluate(({ webContents }) => webContents.setZoomFactor(1));
        }
        if (mode === "clinical") {
          await page.getByRole("checkbox", { name: /Prontuários, documentos/ }).check();
          await expect(page.locator("#warning")).toBeVisible();
          await page.getByRole("button", { name: "Continuar com a limpeza" }).click();
          await expect.poll(() => existsSync(confirmations)).toBe(true);
          expect(readFileSync(confirmations, "utf8")).toContain("Excluir definitivamente");
          expect(existsSync(vault)).toBe(true);
          await expect(
            page.getByRole("checkbox", { name: /Prontuários, documentos/ }),
          ).toBeChecked();
          await page.getByRole("button", { name: "Continuar com a limpeza" }).click();
        } else if (mode === "cancel") {
          await page.getByRole("checkbox", { name: /Backups locais/ }).check();
          await page.getByRole("button", { name: "Cancelar" }).click();
        } else {
          await page.getByRole("button", { name: "Continuar preservando dados" }).click();
        }
        await expect.poll(() => existsSync(result)).toBe(true);
        expect(readFileSync(result, "utf8")).toBe(mode === "cancel" ? "2" : "0");
        expect(existsSync(vault)).toBe(mode !== "clinical");
        expect(existsSync(backup)).toBe(true);
        if (mode !== "clinical") expect(existsSync(confirmations)).toBe(false);
      } finally {
        await app.close();
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
});
