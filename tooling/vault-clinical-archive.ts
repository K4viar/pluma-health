import { parseArgs } from "node:util";
import { mkdirSync, appendFileSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { verifyClinicalArchive } from "../packages/vault-store/src/index";
import { recoveryInput } from "./vault-input";

async function main() {
  const { values, positionals } = parseArgs({
    options: {
      archive: { type: "string" },
      destination: { type: "string" },
      "public-key": { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });
  const operation = positionals[0];
  if (
    positionals.length !== 1 ||
    !values.archive ||
    (operation !== "verify" && operation !== "extract") ||
    (operation === "extract" ? !values.destination : values.destination !== undefined)
  )
    throw new Error("input");
  const passphrase = await recoveryInput();
  const options = values["public-key"] ? { expectedPublicKey: values["public-key"] } : {};
  const archive = resolve(values.archive);
  const verified = await verifyClinicalArchive(archive, passphrase, options);
  if (operation === "extract") {
    const destination = resolve(values.destination!);
    mkdirSync(destination, { mode: 0o700 });
    try {
      mkdirSync(join(destination, "blobs"), { mode: 0o700 });
      const facts = join(destination, "facts.ndjson");
      writeFileSync(facts, "", { flag: "wx", mode: 0o600 });
      const extracted = await verifyClinicalArchive(archive, passphrase, {
        expectedPublicKey: verified.publicKey,
        fact: (bytes) => {
          appendFileSync(facts, bytes);
          appendFileSync(facts, "\n");
        },
        blob: (id, chunk, index) => {
          const file = join(destination, "blobs", id + ".bin");
          if (index === 0) writeFileSync(file, chunk, { flag: "wx", mode: 0o600 });
          else appendFileSync(file, chunk);
        },
      });
      if (verified.sha256 !== extracted.sha256) throw new Error("archive changed");
      writeFileSync(join(destination, "verification.json"), JSON.stringify(extracted, null, 2), {
        flag: "wx",
        mode: 0o600,
      });
      process.stderr.write("Extração em texto claro: proteja o diretório de destino.\n");
    } catch (error) {
      rmSync(destination, { recursive: true, force: true });
      throw error;
    }
  }
  process.stdout.write(
    JSON.stringify({
      ...verified,
      publicKeyFingerprint: createHash("sha256").update(verified.publicKey).digest("hex"),
      externallyPinnedKey: Boolean(values["public-key"]),
    }) + "\n",
  );
}
void main().catch(() => {
  process.stderr.write("Operação de arquivo clínico recusada.\n");
  process.exitCode = 1;
});
