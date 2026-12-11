import { expect, test } from "@playwright/test";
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
    await expect(page.getByText("Conferindo o estado do armazenamento local...")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Painel do dia" })).toHaveCount(0);
  } finally {
    allowDiscovery.resolve();
  }

  await expect(page.getByRole("heading", { name: "Painel do dia" })).toBeVisible();
  await expectNoSeriousAccessibilityViolations(page);

  await page.addInitScript(() => {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- The fault-injection wrapper calls the captured getter with the original Storage receiver.
    const getItem = Storage.prototype.getItem;
    // eslint-disable-next-line @typescript-eslint/unbound-method -- The fault-injection wrapper calls the captured setter with the original Storage receiver.
    const setItem = Storage.prototype.setItem;
    Storage.prototype.getItem = function (key) {
      if (key !== "pluma-health-onboarding-seen") return getItem.call(this, key);
      if (window.name === "onboarding-read-failure")
        throw new DOMException("Storage unavailable", "SecurityError");
      return null;
    };
    Storage.prototype.setItem = function (key, value) {
      if (key === "pluma-health-onboarding-seen")
        throw new DOMException("Storage unavailable", "QuotaExceededError");
      return setItem.call(this, key, value);
    };
  });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Painel do dia" })).toBeVisible();
  await page.getByRole("button", { name: "Fechar", exact: true }).click();
  await page.evaluate(() => {
    window.name = "onboarding-read-failure";
  });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Painel do dia" })).toBeVisible();
  await page.getByRole("button", { name: "Ajuda", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Ajuda rápida" })).toBeVisible();
});
