import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Published by Valid at https://validcertificadora.com.br/pages/certificado-em-nuvem.
// SHA-256 and length measured from the official HTTPS download on 2026-12-09.
// The PE has no Authenticode signature. A pinned digest is not publisher authentication.
export const vidaasConnectInstaller = {
  url: "https://s3.us-east-1.amazonaws.com/static.vidaas.com.br/Instalador+VIDaaS+Connect+Vers%C3%A3o+1.5.1.exe",
  filename: "VIDaaS-Connect-1.5.1.exe",
  bytes: 124509011,
  sha256: "053145d308aa4ab4e718fdd41d729b56d8b3e7b159081ca639d6bab813653894",
};

export async function downloadVerifiedInstaller(
  destination: string,
  manifest: { url: string; bytes: number; sha256: string },
  fetcher: typeof fetch = fetch,
  markAsInternetDownload = process.platform === "win32",
) {
  const directory = await mkdtemp(join(tmpdir(), "pluma-vidaas-installer-"));
  const staged = join(directory, "installer.exe");
  let published = false;
  try {
    const response = await fetcher(manifest.url, {
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(5 * 60_000),
    });
    if (!response.ok || !response.body) throw new Error("Download indisponível.");
    const file = await open(staged, "wx", 0o600);
    const reader = response.body.getReader();
    const hash = createHash("sha256");
    let bytes = 0;
    try {
      for (;;) {
        // eslint-disable-next-line no-await-in-loop -- Stream a bounded installer without buffering it in memory.
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > manifest.bytes) throw new Error("Tamanho do instalador inválido.");
        hash.update(part.value);
        // eslint-disable-next-line no-await-in-loop -- Preserve file order and apply backpressure.
        await file.writeFile(part.value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      await file.close();
    }
    if (bytes !== manifest.bytes || hash.digest("hex") !== manifest.sha256)
      throw new Error("O instalador mudou ou falhou na verificação de integridade.");
    await copyFile(staged, destination, constants.COPYFILE_EXCL);
    published = true;
    if (markAsInternetDownload) {
      // Preserve Windows internet-origin warnings. Never launch an unsigned executable.
      await writeFile(destination + ":Zone.Identifier", "[ZoneTransfer]\r\nZoneId=3\r\n");
    }
  } catch (error) {
    if (published) await rm(destination, { force: true });
    throw error;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
