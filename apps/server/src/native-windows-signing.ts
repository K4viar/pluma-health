import { join, isAbsolute } from "node:path";
import { createHash, X509Certificate } from "node:crypto";
import { Schema } from "effect";
import { icpCertificateCpf } from "@medsuite/vault-crypto/pades-cms";

const script = String.raw`
$ErrorActionPreference = 'Stop'
# Use Windows PowerShell modules, not incompatible PowerShell 7 modules inherited from a parent process.
$env:PSModulePath = "$PSHOME\Modules"
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$request = [Console]::In.ReadLine() | ConvertFrom-Json
$store = [System.Security.Cryptography.X509Certificates.X509Store]::new('My','CurrentUser')
$store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadOnly)
try {
  $certs = @($store.Certificates | Where-Object {
    $_.HasPrivateKey -and $_.NotBefore -le (Get-Date) -and $_.NotAfter -gt (Get-Date) -and
    $_.PublicKey.Oid.Value -eq '1.2.840.113549.1.1.1'
  })
  if ($request.action -eq 'list') {
    $result = @($certs | Select-Object -First 64 | ForEach-Object {
      @{ certificate = [Convert]::ToBase64String($_.RawData) }
    })
    ConvertTo-Json -InputObject $result -Compress
  } else {
    $matches = @($certs | Where-Object {
      [BitConverter]::ToString([System.Security.Cryptography.SHA256]::Create().ComputeHash($_.RawData)).Replace('-','').ToLowerInvariant() -eq $request.fingerprint
    })
    if ($matches.Count -ne 1) { throw 'Certificate missing or ambiguous' }
    $rsa = [System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($matches[0])
    try {
      $hash = [Convert]::FromBase64String($request.digest)
      if ($hash.Length -ne 32) { throw 'Invalid digest' }
      $signature = $rsa.SignHash($hash,[System.Security.Cryptography.HashAlgorithmName]::SHA256,[System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
      ConvertTo-Json -InputObject @{signature=[Convert]::ToBase64String($signature)} -Compress
    } finally { if ($rsa) { $rsa.Dispose() } }
  }
} finally { $store.Dispose() }
`;

function invalid(): never {
  throw new Error("Certificado do Windows indisponível ou autorização recusada.");
}
export function windowsSigningAvailable() {
  return process.platform === "win32";
}
async function invoke(input: unknown, timeoutMs: number) {
  if (!windowsSigningAvailable()) return invalid();
  const root = process.env.SystemRoot;
  if (!root || !isAbsolute(root)) return invalid();
  const executable = join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const child = Bun.spawn([executable, "-NoLogo", "-NoProfile", "-EncodedCommand", encoded], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
  });
  const timer = setTimeout(() => child.kill(), timeoutMs);
  try {
    await child.stdin.write(JSON.stringify(input) + "\n");
    await child.stdin.end();
    const reader = child.stdout.getReader(),
      chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        // eslint-disable-next-line no-await-in-loop -- bound the output from the OS adapter
        const next = await reader.read();
        if (next.done) break;
        size += next.value.length;
        if (size > 4 * 1024 * 1024) return invalid();
        chunks.push(next.value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    if ((await child.exited) !== 0) return invalid();
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } finally {
    clearTimeout(timer);
    child.kill();
  }
}
const certificateSchema = Schema.Struct({
  certificate: Schema.String.check(Schema.isMaxLength(45000)),
});
export async function listWindowsCertificates() {
  const values = Schema.decodeUnknownSync(Schema.Array(certificateSchema))(
    await invoke({ action: "list" }, 8_000),
  );
  return values.flatMap((value) => {
    try {
      const cert = new X509Certificate(Buffer.from(value.certificate, "base64"));
      if (cert.ca) return [];
      icpCertificateCpf(cert.raw);
      return [
        {
          fingerprint: createHash("sha256").update(cert.raw).digest("hex"),
          subject: cert.subject,
          expiresAt: new Date(cert.validTo).toISOString(),
          certificate: cert.raw,
        },
      ];
    } catch {
      return [];
    }
  });
}
export async function signWindowsAttributes(fingerprint: string, attributes: Uint8Array) {
  if (!/^[a-f0-9]{64}$/u.test(fingerprint)) return invalid();
  const result = Schema.decodeUnknownSync(
    Schema.Struct({ signature: Schema.String.check(Schema.isMaxLength(16384)) }),
  )(
    await invoke(
      {
        action: "sign",
        fingerprint,
        digest: createHash("sha256").update(attributes).digest("base64"),
      },
      120_000,
    ),
  );
  return Buffer.from(result.signature, "base64");
}
