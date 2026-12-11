import { test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { apiBaseUrl } from "./helpers";

test("the smoke command accepts the running API and web shell", ({ baseURL }) => {
  execFileSync("bun", ["run", "smoke"], {
    env: { ...process.env, PLUMA_SMOKE_API_URL: apiBaseUrl, PLUMA_SMOKE_WEB_URL: baseURL },
    stdio: "inherit",
    timeout: 15_000,
  });
});
