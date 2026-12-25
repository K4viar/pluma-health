import { expect, test } from "@playwright/test";
import type { LocalResourcesStatus, StrataModelCatalog } from "@pluma/contracts/ai/local-resources";
import { expectNoSeriousAccessibilityViolations, setupFirstAdmin, signInAsAdmin } from "./helpers";

test("first admin can complete setup and reach the local dashboard", async ({ page }) => {
  // This first test also pays for the cold Vite transform and exercises several reloads.
  test.setTimeout(60_000);
  await setupFirstAdmin(page);
  await signInAsAdmin(page);

  const discoveryRequested = Promise.withResolvers<void>();
  const allowDiscovery = Promise.withResolvers<void>();
  await page.route("**/api/environment", async (route) => {
    discoveryRequested.resolve();
    await allowDiscovery.promise;
    await route.continue();
  });
  try {
    await page.reload();
    await discoveryRequested.promise;
    await expect(page.getByText("Conferindo o cofre local...")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Painel do dia" })).toHaveCount(0);
  } finally {
    allowDiscovery.resolve();
  }

  await expect(page.getByRole("heading", { name: "Painel do dia" })).toBeVisible();
  await expectNoSeriousAccessibilityViolations(page);

  await page.getByRole("button", { name: "Ajuda", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Ajuda e atalhos" })).toBeVisible();
  await page.keyboard.press("Escape");

  const initial: LocalResourcesStatus = {
    supported: true,
    installingAll: false,
    directory: "C:/Pluma Health/data",
    availableDiskBytes: 100_000_000_000,
    resources: [
      {
        id: "ocr",
        installed: false,
        enabled: false,
        version: null,
        update: null,
        rollback: null,
        occupiedBytes: 0,
        downloadBytes: 100_000_000,
        requiredFreeBytes: 300_000_000,
        hardwareWarning: null,
        verification: null,
        job: null,
      },
    ],
  };
  const [ocr] = initial.resources;
  if (!ocr) throw new Error("Recurso OCR ausente no cenário de teste.");
  let resources = initial;
  const downloadPolls: number[] = [];
  await page.route("**/api/settings/local-resources", async (route) => {
    if (route.request().method() === "POST") {
      const command: unknown = route.request().postDataJSON();
      if (JSON.stringify(command) === JSON.stringify({ kind: "installAll", ids: ["ocr"] })) {
        resources = {
          ...initial,
          installingAll: true,
          resources: [
            {
              ...ocr,
              job: {
                action: "install",
                phase: "downloading",
                completedBytes: 25_000_000,
                totalBytes: ocr.downloadBytes,
                bytesPerSecond: 2_000_000,
                message: "",
              },
            },
          ],
        };
      } else {
        expect(command).toEqual({ kind: "cancel", id: "ocr" });
        resources = initial;
      }
    } else if (resources.installingAll) {
      downloadPolls.push(performance.now());
    }
    await route.fulfill({ json: resources });
  });
  await page.reload();
  const setup = page.getByRole("heading", { name: "Prepare os recursos locais" });
  await expect(setup).toBeVisible();
  await page.getByRole("link", { name: "Preparar recursos locais" }).focus();
  await expect(page.getByRole("link", { name: "Preparar recursos locais" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/settings\?section=resources$/u);
  await page.getByRole("button", { name: "Baixar e instalar selecionados" }).click();
  await expect(page.getByRole("progressbar", { name: "Progresso do download" })).toBeVisible();
  await expect(page.getByText("25 MB de 100 MB (25%)")).toBeVisible();
  await expect(page.getByText(/16 Mbps/u)).toBeVisible();
  await expect.poll(() => downloadPolls.length).toBeGreaterThanOrEqual(3);
  const firstPolls = downloadPolls.slice(0, 3);
  expect(Math.max(...firstPolls) - Math.min(...firstPolls)).toBeLessThan(1600);
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/\bdark\b/u);
  await expect(page.getByRole("button", { name: "Cancelar download e fila" })).toBeVisible();
  await page.getByText("Catálogo Strata", { exact: true }).click();
  await page.getByRole("button", { name: "Consultar catálogo do Strata" }).scrollIntoViewIfNeeded();
  await expect(page.getByRole("progressbar", { name: "Progresso do download" })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.getByRole("button", { name: "Cancelar download e fila" }).click();
  await expect(page.getByRole("button", { name: "Baixar e instalar selecionados" })).toBeEnabled();

  const strata: StrataModelCatalog = {
    hardware: { kind: "nvidia", vramGiB: 12 },
    models: [
      {
        id: "SQ-10",
        downloadBytes: 10_471_526_400,
        recommendedVramGiB: 12,
      },
    ],
    recommendedModel: "SQ-10",
  };
  await page.route("**/api/settings/local-resources/strata-catalog", (route) =>
    route.fulfill({ json: strata }),
  );
  await page.getByRole("button", { name: "Consultar catálogo do Strata" }).click();
  await expect(page.getByText("Sugerido para este computador")).toBeVisible();
  await expect(page.getByText("Inkling 2 Mini SQ-10")).toBeVisible();
  await expect(page.getByRole("link", { name: "Conectar modelo em Preparar IA" })).toBeVisible();

  await page.goto("/");
  await page.getByRole("button", { name: "Agora não" }).click();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Painel do dia" })).toBeVisible();
  await expect(setup).toBeHidden();
});
