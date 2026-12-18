import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildServerCliArgs,
  isAllowedGoogleHandoffUrl,
  isAllowedSameOriginNavigation,
  isAllowedSameOriginPopup,
  isExternalHttpsUrl,
  parseDesktopCliArgs,
  readDesktopConfigFile,
  resolveDesktopConfig,
} from "../src/config";

describe("desktop config", () => {
  test("parses supported CLI flags and builds embedded server arguments", () => {
    const parsed = parseDesktopCliArgs([
      "--vault",
      "/tmp/clinic.plumavault",
      "--host",
      "127.0.0.1",
      "--port",
      "8787",
      "--public-url",
      "https://clinica.example.ts.net",
      "--web-origin",
      "https://clinica.example.ts.net",
      "--checkpoint",
      "/tmp/min.plumacheckpoint",
      "--snapshot-directory",
      "/tmp/snapshots",
      "--nemotron-directory",
      "/tmp/nemotron",
      "--local-ai-directory",
      "/tmp/local-ai",
    ]);

    expect(parsed).toEqual({
      vaultPath: "/tmp/clinic.plumavault",
      host: "127.0.0.1",
      port: 8787,
      publicUrl: "https://clinica.example.ts.net",
      webOrigin: "https://clinica.example.ts.net",
      checkpointPath: "/tmp/min.plumacheckpoint",
      snapshotDirectory: "/tmp/snapshots",
      nemotronDirectory: "/tmp/nemotron",
      localAiDirectory: "/tmp/local-ai",
    });

    expect(buildServerCliArgs(parsed)).toEqual([
      "--vault",
      "/tmp/clinic.plumavault",
      "--host",
      "127.0.0.1",
      "--port",
      "8787",
      "--public-url",
      "https://clinica.example.ts.net",
      "--web-origin",
      "https://clinica.example.ts.net",
      "--checkpoint",
      "/tmp/min.plumacheckpoint",
      "--snapshot-directory",
      "/tmp/snapshots",
      "--nemotron-directory",
      "/tmp/nemotron",
      "--local-ai-directory",
      "/tmp/local-ai",
    ]);
  });

  test("merges persisted desktop-config.json with CLI overrides", () => {
    const dir = mkdtempSync(join(tmpdir(), "pluma-desktop-config-"));
    try {
      const missing = readDesktopConfigFile(join(dir, "missing.json"));
      expect(missing).toEqual({});

      const configPath = join(dir, "desktop-config.json");
      writeFileSync(
        configPath,
        JSON.stringify({
          host: "127.0.0.1",
          port: 8787,
          snapshotDirectory: "/var/backups/pluma",
        }),
      );

      const resolved = resolveDesktopConfig({
        configPath,
        args: ["--port", "9090", "--vault", "/tmp/override.plumavault"],
      });

      expect(resolved).toEqual({
        host: "127.0.0.1",
        port: 9090,
        snapshotDirectory: "/var/backups/pluma",
        vaultPath: "/tmp/override.plumavault",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rejects invalid CLI options, duplicate flags, invalid ports, and secret keys in config file", () => {
    expect(() => parseDesktopCliArgs(["--unknown", "1"])).toThrow();
    expect(() => parseDesktopCliArgs(["--port", "8787", "--port", "8788"])).toThrow(/repetida/u);
    expect(() => parseDesktopCliArgs(["--port", "abc"])).toThrow(/Porta/u);
    expect(() => parseDesktopCliArgs(["--port", "70000"])).toThrow(/Porta/u);
    expect(() => parseDesktopCliArgs(["--host", "0.0.0.0"])).toThrow(/Endereço/u);
    expect(() => parseDesktopCliArgs(["--public-url", "http://clinica.local"])).toThrow(/HTTPS/u);
    expect(() => parseDesktopCliArgs(["--host", "bad host"])).toThrow(/Endereço/u);
    expect(() => parseDesktopCliArgs(["--public-url", "https://user:pass@example.com"])).toThrow(
      /Origem pública/u,
    );
    expect(() => parseDesktopCliArgs(["--public-url", "https://example.com/path"])).toThrow(
      /Origem pública/u,
    );
    expect(() => parseDesktopCliArgs(["--web-origin", "ftp://example.com"])).toThrow(/Origem web/u);

    const dir = mkdtempSync(join(tmpdir(), "pluma-desktop-invalid-"));
    try {
      const badJson = join(dir, "bad.json");
      writeFileSync(badJson, "{invalid");
      expect(() => readDesktopConfigFile(badJson)).toThrow(/JSON inválido/u);

      const secretFile = join(dir, "secret.json");
      writeFileSync(secretFile, JSON.stringify({ port: 8787, masterPassword: "nope" }));
      expect(() => readDesktopConfigFile(secretFile)).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("enforces same-origin navigation, print/evidence popups, and external https links", () => {
    const trusted = "http://127.0.0.1:8787";
    expect(isAllowedSameOriginNavigation("http://127.0.0.1:8787/patients", trusted)).toBe(true);
    expect(isAllowedSameOriginNavigation("http://127.0.0.1:9999/patients", trusted)).toBe(false);
    expect(isAllowedSameOriginNavigation("file:///etc/passwd", trusted)).toBe(false);

    expect(isAllowedSameOriginPopup("http://127.0.0.1:8787/print/prescriptions/123", trusted)).toBe(
      true,
    );
    expect(
      isAllowedSameOriginPopup(
        "http://127.0.0.1:8787/lean-engine/evidence-e5453636d0770cd5c0f1.html#cage",
        trusted,
      ),
    ).toBe(true);
    expect(isAllowedSameOriginPopup("http://127.0.0.1:8787/patients", trusted)).toBe(false);
    expect(isAllowedSameOriginPopup(trusted + "/docs/access-local.md", trusted)).toBe(true);
    expect(isAllowedSameOriginPopup(trusted + "/docs/other.md", trusted)).toBe(false);
    expect(isAllowedSameOriginPopup("https://example.org/docs/access-local.md", trusted)).toBe(
      false,
    );
    expect(isAllowedSameOriginPopup("https://example.org/print/prescriptions/123", trusted)).toBe(
      false,
    );

    expect(isExternalHttpsUrl("https://doi.org/10.1001/jama.1984.03350140051025")).toBe(true);
    expect(isExternalHttpsUrl("http://example.org")).toBe(false);
    expect(isExternalHttpsUrl("javascript:alert(1)")).toBe(false);
    expect(isExternalHttpsUrl("https://user:pass@example.org")).toBe(false);

    const remote = "https://staging.plumahealth.com.br";
    const token = "A".repeat(43);
    expect(
      isAllowedGoogleHandoffUrl(`${remote}/api/auth/google/handoff/${token}/start`, remote),
    ).toBe(true);
    expect(
      isAllowedGoogleHandoffUrl(
        `https://evil.example/api/auth/google/handoff/${token}/start`,
        remote,
      ),
    ).toBe(false);
    expect(
      isAllowedGoogleHandoffUrl(`${remote}/api/auth/google/handoff/${token}/start?x=1`, remote),
    ).toBe(false);
    expect(isAllowedGoogleHandoffUrl(`${remote}/api/auth/google/handoff/short/start`, remote)).toBe(
      false,
    );
    expect(
      isAllowedGoogleHandoffUrl(
        `http://127.0.0.1:8787/api/auth/google/handoff/${token}/start`,
        "http://127.0.0.1:8787",
      ),
    ).toBe(false);
  });
});

test("remote client requires an exact HTTPS origin and never builds embedded server arguments", () => {
  const config = parseDesktopCliArgs(["--remote-url", "https://staging.plumahealth.com.br"]);
  expect(config.remoteUrl).toBe("https://staging.plumahealth.com.br");
  expect(() => buildServerCliArgs(config)).toThrow();
  for (const url of [
    "http://localhost:8787",
    "https://user:secret@example.com",
    "https://example.com/path",
    "https://example.com?token=secret",
  ])
    expect(() => parseDesktopCliArgs(["--remote-url", url])).toThrow();
});
