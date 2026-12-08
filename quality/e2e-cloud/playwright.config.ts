import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "**/*.e2e.ts",
  timeout: 120000,
  workers: 1,
  reporter: "list",
  use: { browserName: "chromium", trace: "retain-on-failure" },
});
