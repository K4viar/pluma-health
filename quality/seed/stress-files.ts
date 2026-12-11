import { createHash } from "node:crypto";
import {
  createReadStream,
  constants,
  copyFileSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { Schema } from "effect";
import { UuidString } from "@pluma/contracts/schema";
import { clinicManifestSchema } from "./chaotic-clinic";
import type { ChaoticClinicManifest } from "./contract";

const database = "clinic.plumavault";
const metadata = "vault.meta.json";
const fixture = "pluma-stress-clinic-v1";
export const stressPatients = 2000;
const isId = Schema.is(UuidString);
const manifestSchema = Schema.Struct({
  ...clinicManifestSchema.fields,
  fixture: Schema.Literal(fixture),
  files: Schema.Record(Schema.String, Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u))),
});

function isAudio(name: string) {
  const parts = name.split(".");
  return (
    parts.length === 5 &&
    parts[0] === "clinic" &&
    parts[1] === "plumavault" &&
    isId(parts[2]) &&
    isId(parts[3]) &&
    parts[4] === "audio"
  );
}

function fixtureFiles(directory: string) {
  const entries = readdirSync(directory);
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    if (entries.includes(database + suffix)) throw new Error("Feche o cofre antes de copiá-lo.");
  }
  if (entries.includes(database + ".verified"))
    throw new Error("A clínica sintética contém um selo externo de um formato anterior.");
  const names = [database, metadata, ...entries.filter(isAudio)].toSorted();
  for (const name of names) {
    if (!lstatSync(join(directory, name)).isFile())
      throw new Error("Arquivo sintético inválido: " + name);
  }
  return names;
}

export async function sha256File(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function fileHashes(directory: string, names: string[]) {
  return Object.fromEntries(
    await Array.fromAsync(
      names,
      async (name) => [name, await sha256File(join(directory, name))] as const,
    ),
  );
}

export async function publishStressManifest(directory: string, manifest: ChaoticClinicManifest) {
  const files = await fileHashes(directory, fixtureFiles(directory));
  if (!Object.keys(files).some(isAudio)) throw new Error("Nenhum áudio criptografado no cofre.");
  const temporary = join(directory, crypto.randomUUID() + ".manifest");
  writeFileSync(temporary, JSON.stringify({ ...manifest, fixture, files }) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  try {
    linkSync(temporary, join(directory, "manifest.json"));
  } finally {
    rmSync(temporary);
  }
}

export async function cloneStressClinic(vaultPath: string, targetDir: string) {
  const source = dirname(resolve(vaultPath));
  const metadataPath = join(source, "manifest.json");
  if (basename(vaultPath) !== database || !lstatSync(metadataPath).isFile())
    throw new Error("É necessário um manifesto de clínica sintética.");
  const manifest = Schema.decodeUnknownSync(manifestSchema)(
    JSON.parse(readFileSync(metadataPath, "utf8")),
  );
  const names = fixtureFiles(source);
  if (
    manifest.patients.length !== stressPatients ||
    !names.some(isAudio) ||
    JSON.stringify(names) !== JSON.stringify(Object.keys(manifest.files).toSorted())
  )
    throw new Error("Inventário de arquivos da clínica sintética divergente.");
  const target = resolve(targetDir);
  mkdirSync(target, { mode: 0o700 });
  try {
    for (const name of names) {
      copyFileSync(
        join(source, name),
        join(target, name),
        constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE,
      );
    }
    const actual = await fileHashes(target, names);
    for (const name of names) {
      if (actual[name] !== manifest.files[name])
        throw new Error("Digest divergente na cópia: " + name);
    }
    const path = join(target, database);
    return { vaultPath: path, manifest: { ...manifest, vaultPath: path } };
  } catch (error) {
    rmSync(target, { recursive: true, force: true });
    throw error;
  }
}
