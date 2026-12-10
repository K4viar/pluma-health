import { afterEach, expect, test, setSystemTime } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createVault, openVault } from "@medsuite/vault-store";
import type { Vault } from "@medsuite/vault-store";
import {
  preparePatientCorrection,
  preparePatientRegistration,
  prepareRecordAccess,
} from "@medsuite/clinical-facts/patient";
import * as patients from "../src/patient";

const handles: Vault[] = [];
const directories: string[] = [];
const passphrase = "SYNTHETIC_SEARCH_RECOVERY_61a24e9";
const actor = { id: "opaque_search_actor", role: "clinician", name: "Médica Sintética" };
const demographics = {
  fullName: "SENTINELA_BUSCA_João_Araújo_87fb",
  dateOfBirth: "1990-02-01",
  sexGender: "male",
  documentId: "93541134780",
  phone: "+55 (11) 5550-1234",
  email: "synthetic@example.invalid",
  address: "",
  notes: "SENTINELA_NOTA_NAO_PESQUISAVEL_7a8c",
};

afterEach(() => {
  for (const vault of handles.splice(0)) vault.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "pluma-health-patient-search-"));
  directories.push(directory);
  const path = join(directory, "clinic.pepvault");
  const vault = await createVault(path, passphrase);
  handles.push(vault);
  setSystemTime(new Date("2026-10-29T12:00:00.000Z"));
  return { vault, directory, path };
}
function register(vault: Vault, input = demographics) {
  const command = preparePatientRegistration(actor, {
    requestId: crypto.randomUUID(),
    demographics: input,
  });
  const result = vault.append(command, patients.nativePatientReducer);
  return { command, result };
}

test("search normalizes names/CPF/phone, ignores notes, paginates deterministically, enforces bounds and reflects corrections", async () => {
  const { vault, path, directory } = await fixture();
  expect(patients.searchNativePatients(vault, {})).toEqual({ patients: [], total: 0 });
  for (const invalid of [
    { search: "x".repeat(121) },
    { limit: 0 },
    { limit: 101 },
    { limit: 1.5 },
    { offset: -1 },
    { offset: 1.5 },
    { offset: Number.MAX_SAFE_INTEGER + 1 },
    { limit: Number.NaN },
  ]) {
    expect(() => patients.searchNativePatients(vault, invalid)).toThrow();
  }

  const { command: firstCmd, result: firstRes } = register(vault);
  for (const search of ["JOAO", "  araujo  ", "sentinela_busca", "935.411.347-80", "5550-1234"]) {
    const found = patients.searchNativePatients(vault, { search });
    expect(found.total).toBe(1);
    expect(found.patients.map((patient) => patient.id)).toEqual([firstRes.scopeId]);
  }
  for (const search of [
    "NOTA_NAO_PESQUISAVEL",
    "synthetic@example.invalid",
    "%",
    "' OR 1=1 --",
    "absent",
  ]) {
    expect(patients.searchNativePatients(vault, { search })).toEqual({ patients: [], total: 0 });
  }

  vault.append(firstCmd, patients.nativePatientReducer);
  const second = register(vault, {
    ...demographics,
    fullName: "Ágata Sintética",
    documentId: "52998224725",
    phone: "",
  }).result;
  const third = register(vault, {
    ...demographics,
    fullName: "Zélia Sintética",
    documentId: "11144477735",
    phone: "",
  }).result;
  const all = [firstRes.scopeId, second.scopeId, third.scopeId]
    .map((id) => patients.readNativePatient(vault, id)!)
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  expect(patients.searchNativePatients(vault, { search: "  " }).patients).toEqual(all);
  for (let offset = 0; offset < 3; offset++) {
    expect(patients.searchNativePatients(vault, { limit: 1, offset })).toEqual({
      patients: [all[offset]!],
      total: 3,
    });
  }
  expect(patients.searchNativePatients(vault, { limit: 1, offset: 3 })).toEqual({
    patients: [],
    total: 3,
  });

  const current = patients.readNativePatient(vault, firstRes.scopeId)!;
  const writer = await openVault(path, passphrase);
  handles.push(writer);
  writer.append(
    preparePatientCorrection(actor, current.id, {
      requestId: crypto.randomUUID(),
      demographics: {
        ...demographics,
        fullName: "SENTINELA_NOME_CORRIGIDO_64c3",
        documentId: "39053344705",
        phone: "8888-4321",
      },
      expectedRevision: current.revision,
      reason: "Cadastro corrigido pelo paciente",
    }),
    patients.nativePatientReducer,
  );
  writer.append(
    prepareRecordAccess(
      { ...actor, role: "viewer" },
      { patientId: current.id, requestId: crypto.randomUUID(), purpose: "chart" },
    ),
    patients.nativePatientReducer,
  );
  expect(patients.searchNativePatients(vault, {}).total).toBe(3);
  for (const stale of ["JOAO", "93541134780", "5550-1234"])
    expect(patients.searchNativePatients(vault, { search: stale }).total).toBe(0);
  expect(
    patients.searchNativePatients(vault, { search: "corrigido" }).patients[0]?.revision.version,
  ).toBe(2);
  expect(patients.searchNativePatients(vault, { search: "390.533.447-05" }).patients[0]?.id).toBe(
    current.id,
  );

  const copy = vault.createVerifiedCopy(directory);
  vault.rebuildProjections(patients.nativePatientReducer);
  const copied = await openVault(copy.path, passphrase, { readonly: true });
  handles.push(copied);
  expect(patients.searchNativePatients(copied, { search: "corrigido" }).total).toBe(1);
  for (const name of readdirSync(directory)) {
    const bytes = readFileSync(join(directory, name));
    expect(bytes.includes(Buffer.from("SENTINELA_NOME_CORRIGIDO_64c3"))).toBe(false);
    expect(bytes.includes(Buffer.from("SENTINELA_NOTA_NAO_PESQUISAVEL_7a8c"))).toBe(false);
  }
}, 15000);

test("closed vaults, missing lookups and corrupt projections refuse search without returning a false empty list", async () => {
  const { vault, path } = await fixture();
  register(vault);
  const before = patients.searchNativePatients(vault, { search: "joao" });
  expect(before.total).toBe(1);

  vault.close();
  expect(() => patients.searchNativePatients(vault, { search: "joao" })).toThrow("closed");
  const reopened = await openVault(path, passphrase, { readonly: true });
  handles.push(reopened);
  expect(patients.searchNativePatients(reopened, { search: "joao" })).toEqual(before);
  reopened.close();

  const live = await openVault(path, passphrase);
  handles.push(live);
  {
    using raw = new Database(path);
    raw.exec("UPDATE encrypted_projections SET record=zeroblob(length(record))");
  }
  expect(() => patients.searchNativePatients(live, {})).toThrow();
}, 15000);
