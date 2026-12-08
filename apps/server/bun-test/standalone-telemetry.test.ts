import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { launch } from "./standalone-process";

test.if(process.env.PLUMA_EXPECT_COMPILED_TELEMETRY === "true")(
  "official compiled server has an embedded telemetry destination but never opts in by default",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "pluma-release-telemetry-"));
    const executable = resolve(process.env.PEP_LOCAL_TEST_STANDALONE_BIN ?? "");
    try {
      const running = await launch(executable, directory, join(directory, "synthetic.pepvault"));
      try {
        const request = (path: string, method = "GET", body?: unknown, cookie = "") =>
          fetch(running.origin + path, {
            method,
            headers: { Origin: running.origin, Cookie: cookie, "Content-Type": "application/json" },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          });
        const admin = {
          name: "Synthetic Release Verification",
          email: "release-smoke@example.invalid",
          password: "SYNTHETIC_RELEASE_PASSWORD_4bd8",
        };
        expect(
          (await request("/api/vault/create", "POST", { passphrase: admin.password })).status,
        ).toBe(201);
        expect((await request("/api/setup/admin", "POST", admin)).status).toBe(201);
        const login = await request("/api/auth/sign-in/password", "POST", {
          email: admin.email,
          password: admin.password,
        });
        expect(login.status).toBe(200);
        const cookie = login.headers
          .getSetCookie()
          .map((value) => value.split(";")[0])
          .join("; ");
        const status = await request("/api/settings/telemetry", "GET", undefined, cookie);
        expect(status.status).toBe(200);
        expect(await status.json()).toMatchObject({
          configured: true,
          queued: 0,
          preferences: { localDiagnostics: true, usage: false, performance: false, errors: false },
        });
      } finally {
        await running.stop();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
  45_000,
);
