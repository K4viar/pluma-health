import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

function findSignTool(): string {
  const explicit = process.env.PLUMA_SIGNTOOL_PATH?.trim();
  if (explicit && existsSync(explicit)) return explicit;
  const onPath = Bun.which("signtool");
  if (onPath) return onPath;
  const kitsRoot = join(
    process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
    "Windows Kits",
    "10",
    "bin",
  );
  if (existsSync(kitsRoot)) {
    const versions = readdirSync(kitsRoot)
      .filter((entry) => entry.startsWith("10."))
      .toSorted()
      .toReversed();
    for (const version of versions) {
      const candidate = join(kitsRoot, version, "x64", "signtool.exe");
      if (existsSync(candidate)) return candidate;
    }
  }
  throw new Error(
    "signtool.exe não encontrado. Instale o Windows SDK ou defina PLUMA_SIGNTOOL_PATH.",
  );
}

function run(args: readonly string[], label: string) {
  const result = Bun.spawnSync([...args], { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) {
    const stderr = result.stderr.toString("utf8").trim();
    const stdout = result.stdout.toString("utf8").trim();
    throw new Error(`${label} falhou (${result.exitCode}): ${stderr || stdout}`);
  }
  return result.stdout.toString("utf8").trim();
}

function main() {
  if (process.platform !== "win32") {
    throw new Error("Assinatura Authenticode suportada apenas no Windows.");
  }
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      file: { type: "string" },
      pfx: { type: "string" },
      password: { type: "string" },
      subject: { type: "string" },
      sha1: { type: "string" },
      timestamp: { type: "string", default: "http://timestamp.digicert.com" },
      "no-timestamp": { type: "boolean", default: false },
      "allow-untrusted-root": { type: "boolean", default: false },
      "verify-only": { type: "boolean", default: false },
    },
    strict: true,
  });
  if (!values.file) throw new Error("Informe --file <caminho-do-executavel>.");
  const target = resolve(values.file);
  if (!existsSync(target)) throw new Error(`Arquivo não encontrado: ${target}`);
  const signtool = findSignTool();

  if (!values["verify-only"]) {
    const signArgs = [signtool, "sign", "/fd", "SHA256"];
    if (values.pfx) {
      signArgs.push("/f", resolve(values.pfx));
      const pwd =
        values.password ?? process.env.WIN_CSC_KEY_PASSWORD ?? process.env.CSC_KEY_PASSWORD;
      if (pwd !== undefined) signArgs.push("/p", pwd);
    } else if (values.sha1) {
      signArgs.push("/sha1", values.sha1);
    } else if (values.subject) {
      signArgs.push("/n", values.subject);
    } else {
      throw new Error("Informe --pfx, --sha1 ou --subject para assinar o artefato.");
    }
    if (!values["no-timestamp"] && values.timestamp) {
      signArgs.push("/tr", values.timestamp, "/td", "SHA256");
    }
    signArgs.push(target);
    run(signArgs, "signtool sign");
  }

  const escaped = target.replace(/'/gu, "''");
  const raw = run(
    [
      "pwsh",
      "-NoProfile",
      "-Command",
      `$s = Get-AuthenticodeSignature -LiteralPath '${escaped}'; [pscustomobject]@{ Status = [string]$s.Status; StatusMessage = [string]$s.StatusMessage; Thumbprint = if ($s.SignerCertificate) { $s.SignerCertificate.Thumbprint } else { '' }; Subject = if ($s.SignerCertificate) { $s.SignerCertificate.Subject } else { '' }; Algorithm = if ($s.SignerCertificate) { $s.SignerCertificate.SignatureAlgorithm.FriendlyName } else { '' } } | ConvertTo-Json -Compress`,
    ],
    "Get-AuthenticodeSignature",
  );
  const parsed: unknown = JSON.parse(raw);
  const readString = (key: string) => {
    if (!parsed || typeof parsed !== "object") return "";
    const value: unknown = Reflect.get(parsed, key);
    return typeof value === "string" ? value : "";
  };
  const info = {
    Status: readString("Status"),
    StatusMessage: readString("StatusMessage"),
    Thumbprint: readString("Thumbprint"),
    Subject: readString("Subject"),
    Algorithm: readString("Algorithm"),
  };
  const acceptable =
    info.Status === "Valid" ||
    (values["allow-untrusted-root"] &&
      info.Status === "UnknownError" &&
      info.Thumbprint.length === 40 &&
      /root|raiz|confi|trust/iu.test(info.StatusMessage));
  if (!acceptable) {
    throw new Error(`Assinatura Authenticode rejeitada: ${info.Status} (${info.StatusMessage})`);
  }
  console.log(JSON.stringify({ ok: true, file: target, ...info }));
}

if (import.meta.main) {
  main();
}
