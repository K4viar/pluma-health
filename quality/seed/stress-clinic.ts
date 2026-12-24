import {
  createSessionForUser,
  revokeLocalSessionById,
} from "../../packages/server-runtime/src/auth/local-auth";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Schema } from "effect";
import { validateNativeVaultOnOpen } from "../../packages/projections/src/integrity";
import { openVault } from "../../packages/vault-store/src";
import { clinicManifestSchema } from "./chaotic-clinic";
import { populateClinic } from "./populate";
import { seedStressChart } from "./stress-charts";
import { prepareStressMedia } from "./stress-media";
import { seedStressWorkspace } from "./stress-workspace";
import { inspectStressClinic } from "./stress-inventory";
import { publishStressManifest, stressPatients } from "./stress-files";

const pendingFile = "stress-pending.json";
const pendingFixture = "pluma-stress-clinic-pending-v1";
const pendingSchema = Schema.Struct({
  ...clinicManifestSchema.fields,
  fixture: Schema.Literal(pendingFixture),
});

async function publish(
  directory: string,
  clinic: typeof pendingSchema.Type,
  inventory: ReturnType<typeof inspectStressClinic>,
) {
  const temporary = join(directory, crypto.randomUUID() + ".inventory");
  const checked = { ...inventory, databaseBytes: statSync(clinic.vaultPath).size };
  writeFileSync(temporary, JSON.stringify(checked, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  renameSync(temporary, join(directory, "inventory.json"));
  await publishStressManifest(directory, clinic);
  rmSync(join(directory, pendingFile));
  return clinic.vaultPath;
}

async function finish(output: string) {
  const directory = resolve(output);
  if (existsSync(join(directory, "manifest.json"))) throw new Error("A clínica já foi publicada.");
  const manifest = Schema.decodeUnknownSync(pendingSchema)(
    JSON.parse(readFileSync(join(directory, pendingFile), "utf8")),
  );
  if (
    manifest.patients.length !== stressPatients ||
    new Set(manifest.patients.map((patient) => patient.id)).size !== stressPatients
  )
    throw new Error("O inventário pendente precisa conter 2.000 pacientes distintos.");
  const clinic = { ...manifest, vaultPath: join(directory, "clinic.plumavault") };
  const vault = await openVault(clinic.vaultPath, clinic.recoveryPassphrase);
  let inventory: ReturnType<typeof inspectStressClinic>;
  try {
    validateNativeVaultOnOpen(vault);
    inventory = inspectStressClinic(vault, clinic);
  } finally {
    vault.close();
  }
  return publish(directory, clinic, inventory);
}

async function generate(output: string, seed: number) {
  const directory = resolve(output);
  mkdirSync(dirname(directory), { recursive: true });
  mkdirSync(directory, { mode: 0o700 });
  try {
    const vaultPath = join(directory, "clinic.plumavault");
    const media = await prepareStressMedia();
    const manifest = await populateClinic(vaultPath, seed, stressPatients);
    const vault = await openVault(vaultPath, manifest.recoveryPassphrase);
    const pending = { ...manifest, fixture: pendingFixture } as const;
    let inventory: ReturnType<typeof inspectStressClinic>;
    try {
      validateNativeVaultOnOpen(vault);
      vault.transaction(() => seedStressWorkspace(vault, manifest));
      // Use actual short-lived local sessions for all reviewed synthetic documents.
      const clinicianSessions = new Map<string, string>();
      for (const clinician of manifest.accounts.clinicians) {
        const { sessionId } = vault.transaction(() => createSessionForUser(vault, clinician.id));
        clinicianSessions.set(clinician.id, sessionId);
      }
      try {
        for (let index = 0; index < manifest.patients.length; index++) {
          vault.transaction(() => {
            seedStressChart(vault, manifest, index, clinicianSessions);
            media(vault, manifest, index);
          });
          if ((index + 1) % 100 === 0)
            process.stderr.write(`Prontuários concluídos: ${index + 1}/${stressPatients}\n`);
        }
      } finally {
        for (const clinician of manifest.accounts.clinicians) {
          const sessionId = clinicianSessions.get(clinician.id);
          if (sessionId)
            vault.transaction(() =>
              revokeLocalSessionById(
                vault,
                {
                  id: clinician.id,
                  name: clinician.name,
                  role: "clinician",
                },
                sessionId,
              ),
            );
        }
      }
      writeFileSync(join(directory, pendingFile), JSON.stringify(pending), {
        flag: "wx",
        mode: 0o600,
      });
      inventory = inspectStressClinic(vault, manifest);
    } finally {
      vault.close();
    }
    return await publish(directory, pending, inventory);
  } catch (error) {
    if (!existsSync(join(directory, pendingFile)))
      rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((arg) => arg !== "--"),
    options: {
      out: { type: "string" },
      verify: { type: "string" },
      seed: { type: "string", default: "42" },
    },
  });
  const seed = Number(values.seed);
  if (values.verify && !values.out) console.log(await finish(values.verify));
  else {
    if (
      !values.out ||
      values.verify ||
      !Number.isSafeInteger(seed) ||
      seed < -2147483648 ||
      seed > 2147483647
    )
      throw new Error(
        "Use --out <novo diretório> com uma seed inteira de 32 bits, ou --verify <clínica pendente>.",
      );
    console.log(await generate(values.out, seed));
  }
}
