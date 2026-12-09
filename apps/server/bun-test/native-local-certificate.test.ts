import { expect, test } from "bun:test";
import { createPrivateKey, verify, X509Certificate } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, existsSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanupAbandonedA1Imports, unlockA1, unlockPkcs11 } from "../src/native-local-certificate";
import fixture from "./fixtures/synthetic-pades.json";

test("A1 imports an encrypted synthetic PKCS12 through stdin password and signs only once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pluma-a1-"));
  try {
    const executable = Bun.which("openssl");
    if (!executable) throw new Error("OpenSSL required for local A1 integration test");
    const key = join(dir, "test-key.pem"),
      cert = join(dir, "test-cert.pem"),
      p12 = join(dir, "test.p12");
    writeFileSync(
      key,
      createPrivateKey({
        key: Buffer.from(fixture.testPrivateKey, "base64"),
        format: "der",
        type: "pkcs8",
      }).export({ type: "pkcs8", format: "pem" }),
      { mode: 0o600 },
    );
    writeFileSync(cert, new X509Certificate(Buffer.from(fixture.leaf, "base64")).toString());
    const generated = Bun.spawnSync([
      executable,
      "pkcs12",
      "-export",
      "-inkey",
      key,
      "-in",
      cert,
      "-out",
      p12,
      "-passout",
      "pass:synthetic-only",
    ]);
    expect(generated.exitCode).toBe(0);
    await expect(unlockA1("wrong", executable, p12)).rejects.toThrow();
    const result = await unlockA1("synthetic-only", executable, p12);
    expect(result.certificate.toString("base64")).toBe(fixture.leaf);
    const content = Buffer.from("synthetic attributes");
    expect(
      verify(
        "sha256",
        content,
        new X509Certificate(result.certificate).publicKey,
        await result.sign(content),
      ),
    ).toBe(true);
    await expect(result.sign(content)).rejects.toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const tokenTool = process.env.PLUMA_TEST_PKCS11_TOOL ?? Bun.which("pkcs11-tool");
const hsmTool = process.env.PLUMA_TEST_SOFTHSM_TOOL ?? Bun.which("softhsm2-util");
const hsmModule = process.env.PLUMA_TEST_SOFTHSM_MODULE;
test.skipIf(!tokenTool || !hsmTool || !hsmModule)(
  "isolated SoftHSM token signs through the real PKCS11 adapter",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "pluma-hsm-"));
    const settings = [
      "SOFTHSM2_CONF",
      "PLUMA_PKCS11_TOOL",
      "PLUMA_PKCS11_MODULE",
      "PLUMA_PKCS11_SLOT",
      "PLUMA_PKCS11_ID",
    ] as const;
    const previous = settings.map((name) => process.env[name]);
    try {
      const store = join(dir, "tokens"),
        conf = join(dir, "softhsm2.conf"),
        keyFile = join(dir, "key.pem"),
        certFile = join(dir, "cert.der");
      mkdirSync(store);
      writeFileSync(
        conf,
        `directories.tokendir = ${store}\nobjectstore.backend = file\nlog.level = ERROR\n`,
      );
      process.env.SOFTHSM2_CONF = conf;
      const init = Bun.spawnSync(
        [
          hsmTool!,
          "--module",
          hsmModule!,
          "--init-token",
          "--free",
          "--label",
          "Pluma synthetic",
          "--so-pin",
          "12345678",
          "--pin",
          "123456",
        ],
        { env: { ...process.env } },
      );
      if (init.exitCode !== 0) throw new Error(init.stderr.toString() + init.stdout.toString());
      expect(init.exitCode).toBe(0);
      const slot = init.stdout.toString().match(/reassigned to slot (\d+)/u)?.[1];
      expect(slot).toBeDefined();
      writeFileSync(
        keyFile,
        createPrivateKey({
          key: Buffer.from(fixture.testPrivateKey, "base64"),
          type: "pkcs8",
          format: "der",
        }).export({ type: "pkcs8", format: "pem" }),
        { mode: 0o600 },
      );
      writeFileSync(certFile, Buffer.from(fixture.leaf, "base64"));
      expect(
        Bun.spawnSync(
          [
            hsmTool!,
            "--module",
            hsmModule!,
            "--import",
            keyFile,
            "--slot",
            slot!,
            "--label",
            "synthetic-key",
            "--id",
            "01",
            "--pin",
            "123456",
          ],
          { env: { ...process.env } },
        ).exitCode,
      ).toBe(0);
      expect(
        Bun.spawnSync(
          [
            tokenTool!,
            "--module",
            hsmModule!,
            "--slot",
            slot!,
            "--login",
            "--pin",
            "123456",
            "--write-object",
            certFile,
            "--type",
            "cert",
            "--id",
            "01",
          ],
          { env: { ...process.env } },
        ).exitCode,
      ).toBe(0);
      Object.assign(process.env, {
        PLUMA_PKCS11_TOOL: tokenTool,
        PLUMA_PKCS11_MODULE: hsmModule,
        PLUMA_PKCS11_SLOT: slot,
        PLUMA_PKCS11_ID: "01",
      });
      const bad = await unlockPkcs11("wrong-pin");
      await expect(bad.sign(Buffer.from("synthetic"))).rejects.toThrow();
      const signer = await unlockPkcs11("123456");
      const attributes = Buffer.from("synthetic PKCS11 signed attributes");
      const signature = await signer.sign(attributes);
      expect(
        verify("sha256", attributes, new X509Certificate(signer.certificate).publicKey, signature),
      ).toBe(true);
      await expect(signer.sign(attributes)).rejects.toThrow();
      delete process.env.PLUMA_PKCS11_SLOT;
      delete process.env.PLUMA_PKCS11_ID;
      const auto = await unlockPkcs11("123456");
      expect(
        verify(
          "sha256",
          attributes,
          new X509Certificate(auto.certificate).publicKey,
          await auto.sign(attributes),
        ),
      ).toBe(true);
      process.env.PLUMA_PKCS11_SLOT = slot;
      process.env.PLUMA_PKCS11_ID = "ff";
      await expect(unlockPkcs11("123456")).rejects.toThrow();
    } finally {
      settings.forEach((name, i) => {
        const value = previous[i];
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      });
      rmSync(dir, { recursive: true, force: true });
    }
  },
  30000,
);

test("startup removes abandoned A1 imports, not active imports or unrelated files", () => {
  const dir = mkdtempSync(join(tmpdir(), "pluma-a1-cleanup-test-"));
  try {
    const abandoned = join(dir, "pluma-a1-import-ABC123");
    const active = join(dir, "pluma-a1-import-" + process.pid + "-ABC123");
    const unrelated = join(dir, "unrelated");
    for (const path of [abandoned, active, unrelated]) {
      mkdirSync(path);
      writeFileSync(join(path, "certificate.p12"), "synthetic");
    }
    const old = new Date(Date.now() - 48 * 60 * 60_000);
    utimesSync(abandoned, old, old);
    cleanupAbandonedA1Imports(dir);
    expect(existsSync(abandoned)).toBe(false);
    expect(existsSync(join(active, "certificate.p12"))).toBe(true);
    expect(existsSync(join(unrelated, "certificate.p12"))).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
