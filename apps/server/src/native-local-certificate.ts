import { createHash, createPrivateKey, createPublicKey, sign, X509Certificate } from "node:crypto";
import { isAbsolute, join } from "node:path";
import {
  statSync,
  lstatSync,
  readdirSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
  unlinkSync,
  rmdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { icpCertificateCpf } from "@medsuite/vault-crypto/pades-cms";

function file(path: string | undefined): path is string {
  try {
    return Boolean(path && isAbsolute(path) && statSync(path).isFile());
  } catch {
    return false;
  }
}
const invalid = (): never => {
  throw new Error("Certificado local indisponível ou autorização recusada.");
};
function opensslPath() {
  return (
    process.env.PLUMA_A1_OPENSSL ?? (process.platform === "win32" ? undefined : "/usr/bin/openssl")
  );
}
export function a1Available() {
  return file(opensslPath());
}
function pkcs11ModulePath() {
  if (process.env.PLUMA_PKCS11_MODULE !== undefined) return process.env.PLUMA_PKCS11_MODULE;
  if (process.platform !== "linux") return undefined;
  return [
    "/usr/lib/opensc-pkcs11.so",
    "/usr/lib/pkcs11/opensc-pkcs11.so",
    "/usr/lib/x86_64-linux-gnu/opensc-pkcs11.so",
    "/usr/lib/aarch64-linux-gnu/opensc-pkcs11.so",
  ].find(file);
}
function pkcs11ToolPath() {
  return (
    process.env.PLUMA_PKCS11_TOOL ??
    (process.platform === "linux" ? "/usr/bin/pkcs11-tool" : undefined)
  );
}
export function pkcs11Available() {
  const slot = process.env.PLUMA_PKCS11_SLOT,
    id = process.env.PLUMA_PKCS11_ID;
  return (
    file(pkcs11ToolPath()) &&
    file(pkcs11ModulePath()) &&
    (slot === undefined || /^(?:0x[0-9a-f]+|[0-9]+)$/iu.test(slot)) &&
    (id === undefined || /^(?:[0-9a-f]{2}){1,64}$/iu.test(id))
  );
}
async function invoke(args: string[], input: Uint8Array, environment?: Record<string, string>) {
  const child = Bun.spawn(args, {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
    env: { ...process.env, LC_ALL: "C", ...environment },
  });
  const timer = setTimeout(() => child.kill(), 60000);
  const chunks: Uint8Array[] = [];
  try {
    await child.stdin.write(input);
    await child.stdin.end();
    const reader = child.stdout.getReader();
    let size = 0;
    try {
      for (;;) {
        // eslint-disable-next-line no-await-in-loop -- bounded process output.
        const next = await reader.read();
        if (next.done) break;
        size += next.value.length;
        if (size > 1024 * 1024) return invalid();
        chunks.push(next.value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    if ((await child.exited) !== 0) return invalid();
    return Buffer.concat(chunks);
  } finally {
    clearTimeout(timer);
    child.kill();
    for (const chunk of chunks) chunk.fill(0);
  }
}
export async function unlockA1(
  password: string,
  executable = opensslPath(),
  path = process.env.PLUMA_A1_PKCS12,
) {
  if (
    !file(executable) ||
    !file(path) ||
    statSync(path).size > 1024 * 1024 ||
    /[\r\n\0]/u.test(password) ||
    !password.length ||
    password.length > 256
  )
    return invalid();
  const input = Buffer.from(password + "\n");
  let output: Buffer | undefined;
  try {
    output = await invoke(
      [executable, "pkcs12", "-in", path, "-passin", "stdin", "-nodes", "-clcerts"],
      input,
    );
    const pem = output.toString("utf8");
    const keys = [
      ...pem.matchAll(
        /-----BEGIN (?:RSA )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA )?PRIVATE KEY-----/gu,
      ),
    ];
    if (keys.length !== 1) return invalid();
    const key = createPrivateKey(keys[0]![0]);
    if (key.asymmetricKeyType !== "rsa") return invalid();
    const publicKey = createPublicKey(key).export({ type: "spki", format: "der" });
    const certs = [
      ...pem.matchAll(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/gu),
    ]
      .map((m) => new X509Certificate(m[0]))
      .filter(
        (cert) =>
          !cert.ca && cert.publicKey.export({ type: "spki", format: "der" }).equals(publicKey),
      );
    if (certs.length !== 1) return invalid();
    const certificate = certs[0]!.raw;
    icpCertificateCpf(certificate);
    let used = false;
    return {
      certificate,
      sign: async (attributes: Uint8Array) => {
        if (used) return invalid();
        used = true;
        return sign("sha256", attributes, key);
      },
    };
  } finally {
    input.fill(0);
    output?.fill(0);
  }
}
/** Remove only our abandoned, user-owned import files. Never touch a live process's import. */
export function cleanupAbandonedA1Imports(directory = tmpdir(), now = Date.now()) {
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch {
    return;
  }
  for (const name of names) {
    const match = /^pluma-a1-import-(?:(\d+)-)?[A-Za-z0-9]{6}$/u.exec(name);
    if (!match) continue;
    const path = join(directory, name);
    try {
      const info = lstatSync(path);
      if (!info.isDirectory() || (process.getuid && info.uid !== process.getuid())) continue;
      if (match[1]) {
        const pid = Number(match[1]);
        if (!Number.isSafeInteger(pid) || pid <= 0) continue;
        try {
          process.kill(pid, 0);
          continue;
        } catch (error) {
          if (!(error && typeof error === "object" && "code" in error && error.code === "ESRCH"))
            continue;
        }
      } else if (now - info.mtimeMs < 24 * 60 * 60_000) {
        // Older builds did not include a PID. Allow their imports to finish first.
        continue;
      }
      const entries = readdirSync(path);
      if (entries.length && (entries.length !== 1 || entries[0] !== "certificate.p12")) continue;
      if (entries.length) {
        const certificate = join(path, "certificate.p12");
        const stat = lstatSync(certificate);
        if (!stat.isFile() || (process.getuid && stat.uid !== process.getuid())) continue;
        unlinkSync(certificate);
      }
      rmdirSync(path);
    } catch {
      // A concurrent cleanup or permission error must not prevent startup.
    }
  }
}

/** One-use import of a physician-selected PKCS#12 container. Never accept a path from the client. */
export async function unlockA1File(password: string, encoded: string, executable = opensslPath()) {
  if (!file(executable) || !encoded.length || encoded.length > 1398104) return invalid();
  const bytes = Buffer.from(encoded, "base64");
  let dir: string | undefined;
  try {
    if (!bytes.length || bytes.length > 1024 * 1024 || bytes.toString("base64") !== encoded)
      return invalid();
    dir = mkdtempSync(join(tmpdir(), "pluma-a1-import-" + process.pid + "-"));
    const path = join(dir, "certificate.p12");
    writeFileSync(path, bytes, { mode: 0o600, flag: "wx" });
    return await unlockA1(password, executable, path);
  } finally {
    bytes.fill(0);
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}
async function pkcs11Args() {
  if (!pkcs11Available()) return invalid();
  const args = [pkcs11ToolPath()!, "--module", pkcs11ModulePath()!];
  let slot = process.env.PLUMA_PKCS11_SLOT,
    id = process.env.PLUMA_PKCS11_ID;
  if (slot === undefined) {
    const output = (await invoke([...args, "--list-token-slots"], new Uint8Array())).toString(
      "utf8",
    );
    const slots = output.split(/(?=^Slot\s+\d+\s+\()/gmu).flatMap((block) => {
      const match = /^Slot\s+\d+\s+\((0x[0-9a-f]+)\):/iu.exec(block);
      return match && !/token state:\s*uninitialized/iu.test(block) ? [match[1]!] : [];
    });
    if (slots.length !== 1) return invalid();
    slot = slots[0]!;
  }
  args.push("--slot", slot);
  if (id === undefined) {
    const output = (
      await invoke([...args, "--list-objects", "--type", "cert"], new Uint8Array())
    ).toString("utf8");
    // OpenSC versions differ: older releases show raw hex, newer ones show decimal
    // followed by the hexadecimal object ID. Never interpret the decimal prefix as hex.
    const fields = output.split(/\r?\n/u).filter((line) => /^\s*ID:/iu.test(line));
    const ids = fields.flatMap((line) => {
      const field =
        /^\s*ID:[ \t]*(?:(?:[0-9]+)[ \t]+\(0x((?:[0-9a-f]{2}){1,64})\)|((?:[0-9a-f]{2}){1,64}))[ \t]*$/iu.exec(
          line,
        );
      return field ? [(field[1] ?? field[2])!.toLowerCase()] : [];
    });
    if (fields.length !== 1 || ids.length !== 1) return invalid();
    id = ids[0]!;
  }
  return [...args, "--id", id];
}
async function certificateFromArgs(args: string[]) {
  const der = await invoke([...args, "--read-object", "--type", "cert"], new Uint8Array());
  const certificate = new X509Certificate(der).raw;
  icpCertificateCpf(certificate);
  return certificate;
}
export async function unlockPkcs11(pin: string) {
  if (!pin.length || pin.length > 256 || /[\r\n\0]/u.test(pin)) return invalid();
  const args = await pkcs11Args();
  const certificate = await certificateFromArgs(args);
  let used = false;
  return {
    certificate,
    sign: async (attributes: Uint8Array) => {
      if (used) return invalid();
      used = true;
      // PKCS#1 v1.5 DigestInfo; the hardware receives only the signed-attribute digest.
      const digestInfo = Buffer.concat([
        Buffer.from("3031300d060960864801650304020105000420", "hex"),
        createHash("sha256").update(attributes).digest(),
      ]);
      const environment = { PLUMA_TOKEN_PIN: pin };
      pin = "";
      try {
        return await invoke(
          [...args, "--sign", "--mechanism", "RSA-PKCS", "--pin", "env:PLUMA_TOKEN_PIN"],
          digestInfo,
          environment,
        );
      } finally {
        environment.PLUMA_TOKEN_PIN = "";
        digestInfo.fill(0);
      }
    },
  };
}
