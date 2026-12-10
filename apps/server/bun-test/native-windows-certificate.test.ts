import { expect, test } from "bun:test";
import { createHash, createPrivateKey, X509Certificate, verify } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { listWindowsCertificates, signWindowsAttributes } from "../src/native-windows-signing";
import { unlockA1File } from "../src/native-local-certificate";
import fixture from "./fixtures/synthetic-pades.json";

// Run only on a disposable Windows runner; never import a synthetic key into an operator store.
test.skipIf(process.platform !== "win32" || process.env.PLUMA_TEST_WINDOWS_STORE !== "1")(
  "Windows native store signs using an imported synthetic key",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "pluma-win-cert-"));
    const cert = new X509Certificate(Buffer.from(fixture.leaf, "base64"));
    const fingerprint = createHash("sha256").update(cert.raw).digest("hex");
    const thumbprint = cert.fingerprint.replace(/:/gu, "");
    const executable = Bun.which("openssl");
    const powershell = join(
      process.env.SystemRoot!,
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    const invoke = (script: string, env?: Record<string, string>) =>
      Bun.spawnSync(
        [
          powershell,
          "-NoProfile",
          "-NonInteractive",
          "-EncodedCommand",
          Buffer.from(
            String.raw`$ErrorActionPreference='Stop'; $env:PSModulePath="$PSHOME\Modules"; Import-Module Microsoft.PowerShell.Security; ` +
              script,
            "utf16le",
          ).toString("base64"),
        ],
        { env: { ...process.env, ...env } },
      );
    let imported = false;
    try {
      if (!executable) throw new Error("OpenSSL is required on the disposable runner");
      const key = join(directory, "key.pem"),
        crt = join(directory, "cert.pem"),
        pfx = join(directory, "test.pfx");
      writeFileSync(
        key,
        createPrivateKey({
          key: Buffer.from(fixture.testPrivateKey, "base64"),
          format: "der",
          type: "pkcs8",
        }).export({ format: "pem", type: "pkcs8" }),
      );
      writeFileSync(crt, cert.toString());
      const preflight = invoke(
        `$ErrorActionPreference='Stop'; if(Test-Path ('Cert:\\CurrentUser\\My\\'+$env:PLUMA_TEST_THUMBPRINT)){exit 1}`,
        { PLUMA_TEST_THUMBPRINT: thumbprint },
      );
      expect(preflight.exitCode).toBe(0);
      expect(
        Bun.spawnSync([
          executable,
          "pkcs12",
          "-export",
          "-inkey",
          key,
          "-in",
          crt,
          "-out",
          pfx,
          "-passout",
          "pass:synthetic-only",
        ]).exitCode,
      ).toBe(0);
      const container = readFileSync(pfx).toString("base64");
      const a1 = await unlockA1File("synthetic-only", container);
      expect(a1.certificate.equals(cert.raw)).toBe(true);
      const ephemeralMessage = Buffer.from("Synthetic ephemeral A1 signing");
      expect(
        verify("sha256", ephemeralMessage, cert.publicKey, await a1.sign(ephemeralMessage)),
      ).toBe(true);
      await expect(a1.sign(ephemeralMessage)).rejects.toThrow();
      await expect(unlockA1File("incorrect-password", container)).rejects.toThrow();
      expect(
        invoke(
          String.raw`$ErrorActionPreference='Stop'; if(Test-Path ('Cert:\CurrentUser\My\'+$env:PLUMA_TEST_THUMBPRINT)){exit 1}`,
          { PLUMA_TEST_THUMBPRINT: thumbprint },
        ).exitCode,
      ).toBe(0);
      imported = true;
      const installed = invoke(
        `$ErrorActionPreference='Stop'; Import-PfxCertificate -FilePath $env:PLUMA_TEST_PFX -CertStoreLocation Cert:\\CurrentUser\\My -Password (ConvertTo-SecureString 'synthetic-only' -AsPlainText -Force) | Out-Null`,
        { PLUMA_TEST_PFX: pfx },
      );
      if (installed.exitCode !== 0) throw new Error(installed.stderr.toString());
      expect(
        (await listWindowsCertificates()).some((item) => item.fingerprint === fingerprint),
      ).toBe(true);
      const message = Buffer.from("Synthetic Windows interoperability");
      expect(
        verify(
          "sha256",
          message,
          cert.publicKey,
          await signWindowsAttributes(fingerprint, message),
        ),
      ).toBe(true);
    } finally {
      if (imported)
        expect(
          invoke(
            `$ErrorActionPreference='Stop'; $p='Cert:\\CurrentUser\\My\\'+$env:PLUMA_TEST_THUMBPRINT; if(Test-Path $p){Remove-Item -LiteralPath $p -DeleteKey}`,
            { PLUMA_TEST_THUMBPRINT: thumbprint },
          ).exitCode,
        ).toBe(0);
      rmSync(directory, { recursive: true, force: true });
    }
  },
  30000,
);
