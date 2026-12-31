import { test } from "@playwright/test";
import { setupFirstAdmin } from "./helpers";

test("first admin can complete setup and reach the local dashboard", async ({ page }) => {
  test.setTimeout(60_000);
  await setupFirstAdmin(page, { auditOnboarding: false });
});
