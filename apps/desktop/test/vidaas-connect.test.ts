import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { downloadVerifiedInstaller } from "../src/vidaas-connect";

const fetcher = (body: string) =>
  Object.assign(async () => new Response(body), { preconnect: fetch.preconnect }) as typeof fetch;

test("installer publishes only exact pinned bytes and refuses overwriting files", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pluma-test-installer-"));
  const destination = join(directory, "installer.exe");
  const content = "synthetic installer fixture";
  const manifest = {
    url: "https://example.invalid/installer.exe",
    bytes: Buffer.byteLength(content),
    sha256: createHash("sha256").update(content).digest("hex"),
  };
  try {
    await expect(
      downloadVerifiedInstaller(destination, manifest, fetcher("x".repeat(manifest.bytes))),
    ).rejects.toThrow();
    await expect(readFile(destination)).rejects.toThrow();
    await expect(
      downloadVerifiedInstaller(destination, manifest, fetcher(content + "x")),
    ).rejects.toThrow();
    await expect(readFile(destination)).rejects.toThrow();
    await writeFile(destination, "existing");
    await expect(
      downloadVerifiedInstaller(destination, manifest, fetcher(content)),
    ).rejects.toThrow();
    expect(await readFile(destination, "utf8")).toBe("existing");
    await rm(destination);
    await downloadVerifiedInstaller(destination, manifest, fetcher(content));
    expect(await readFile(destination, "utf8")).toBe(content);
    expect(await readFile(destination + ":Zone.Identifier", "utf8")).toContain("ZoneId=3");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
