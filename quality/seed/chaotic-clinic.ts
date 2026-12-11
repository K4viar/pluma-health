import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { Schema } from "effect";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { ChaoticClinicManifest, CreateChaoticClinicVault } from "./contract";
import { populateClinic } from "./populate";

const templates = new Map<
  number,
  { directory: string; manifest: Promise<ChaoticClinicManifest> }
>();
const temp = (label: string) => mkdtempSync(join(tmpdir(), "pluma-chaotic-" + label + "-"));
const remove = (path: string) => rmSync(path, { recursive: true, force: true });

export function disposeClinicTemplates() {
  for (const { directory } of templates.values()) remove(directory);
  templates.clear();
}

process.once("exit", disposeClinicTemplates);

function templateFor(seed: number) {
  const cached = templates.get(seed);
  if (cached) return cached.manifest;
  const directory = temp("template");
  const manifest = populateClinic(join(directory, "clinic.plumavault"), seed).catch((error) => {
    templates.delete(seed);
    remove(directory);
    throw error;
  });
  templates.set(seed, { directory, manifest });
  return manifest;
}

function digest(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

const strings = Schema.Array(Schema.String).pipe(Schema.mutable);
const account = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  email: Schema.TemplateLiteral([Schema.String, "@example.invalid"]),
  password: Schema.String,
});
export const clinicManifestSchema = Schema.Struct({
  seed: Schema.Int,
  vaultPath: Schema.String,
  recoveryPassphrase: Schema.String,
  sentinels: strings,
  accounts: Schema.Struct({
    admin: account,
    clinicians: Schema.Tuple([account, account]).pipe(Schema.mutable),
    viewer: account,
  }),
  patients: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      fullName: Schema.String,
      cpf: Schema.String,
      allergies: strings,
      blockingRx: Schema.Array(
        Schema.Struct({ protocolId: Schema.String, alertCode: Schema.String }),
      ).pipe(Schema.mutable),
      encounterIds: Schema.Struct({ active: strings, completed: strings }),
    }),
  )
    .pipe(Schema.mutable)
    .check(Schema.isMinLength(50)),
});

const exportedManifest = Schema.Struct({
  ...clinicManifestSchema.fields,
  fixture: Schema.Literal("pluma-chaotic-clinic-v1"),
  vaultSha256: Schema.String,
  metaSha256: Schema.String,
});

export function cloneExportedClinic(vaultPath: string, targetDir: string) {
  const source = resolve(vaultPath);
  const directory = dirname(source);
  if (basename(source) !== "clinic.plumavault")
    throw new Error("Expected exported clinic.plumavault");
  for (const name of ["manifest.json", "vault.meta.json", "clinic.plumavault"]) {
    if (!lstatSync(join(directory, name)).isFile())
      throw new Error("Expected regular synthetic clinic files");
  }
  if (["-wal", "-shm", "-journal"].some((suffix) => existsSync(source + suffix)))
    throw new Error("Close the synthetic clinic before cloning it");
  const manifest = Schema.decodeUnknownSync(exportedManifest)(
    JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8")),
  );
  const copy = clone({ ...manifest, vaultPath: source }, targetDir, {
    vault: manifest.vaultSha256,
    meta: manifest.metaSha256,
  });
  return { vaultPath: copy.vaultPath, manifest: copy };
}

function clone(
  template: ChaoticClinicManifest,
  output: string,
  expected?: { vault: string; meta: string },
) {
  const directory = resolve(output);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (readdirSync(directory).length)
    throw new Error("A clone requires an empty target directory: " + directory);
  const vaultPath = join(directory, "clinic.plumavault");
  const manifest = { ...structuredClone(template), vaultPath };
  const created: string[] = [];
  try {
    for (const name of ["clinic.plumavault", "vault.meta.json"]) {
      const target = join(directory, name);
      copyFileSync(join(dirname(template.vaultPath), name), target, constants.COPYFILE_EXCL);
      created.push(target);
    }
    const vaultSha256 = digest(vaultPath),
      metaSha256 = digest(join(directory, "vault.meta.json"));
    if (expected && (expected.vault !== vaultSha256 || expected.meta !== metaSha256))
      throw new Error("The exported clinic has changed. Use its closed template.");
    writeFileSync(
      join(directory, "manifest.json"),
      JSON.stringify(
        { ...manifest, fixture: "pluma-chaotic-clinic-v1", vaultSha256, metaSha256 },
        null,
        2,
      ) + "\n",
      { mode: 0o600, flag: "wx" },
    );
    return manifest;
  } catch (error) {
    for (const file of created) rmSync(file, { force: true });
    throw error;
  }
}

export const createChaoticClinicVault: CreateChaoticClinicVault = async (options = {}) => {
  const seed = options.seed ?? 42;
  if (!Number.isSafeInteger(seed) || seed < -2147483648 || seed > 2147483647)
    throw new Error("Seed must be a signed 32-bit integer");
  const template = await templateFor(seed);
  const directory = options.outputDir ?? temp("handle");
  try {
    const manifest = clone(template, directory);
    return {
      vaultPath: manifest.vaultPath,
      manifest,
      cloneTo: (targetDir) => clone(template, targetDir).vaultPath,
      dispose() {
        if (options.outputDir === undefined) remove(directory);
      },
    };
  } catch (error) {
    if (options.outputDir === undefined) remove(directory);
    throw error;
  }
};

if (import.meta.main) {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((arg) => arg !== "--"),
    options: { seed: { type: "string" }, out: { type: "string" } },
  });
  const outputDir = values.out ?? temp("export");
  try {
    const handle = await createChaoticClinicVault({ seed: Number(values.seed ?? 42), outputDir });
    console.log(handle.vaultPath);
  } catch (error) {
    if (!values.out) remove(outputDir);
    throw error;
  }
}
