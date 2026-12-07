import { defineConfig } from "@playwright/test";
import { tmpdir } from "node:os";
import { join } from "node:path";

export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.ts",
  timeout: 90_000,
  workers: 1,
  reporter: "list",
  outputDir: join(tmpdir(), "pluma-bridge-playwright", String(process.pid)),
  preserveOutput: "never",
});
