import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createVault } from "@medsuite/vault-store";
import type { Vault } from "@medsuite/vault-store";
import { canonicalBytes } from "@medsuite/vault-crypto";
import {
  preparePatientCorrection,
  preparePatientRegistration,
  prepareRecordAccess,
} from "@medsuite/clinical-facts/patient";
import {
  nativePatientReducer,
  patientFactFromRecord,
  patientIdsByCpf,
  readNativePatient,
  readNativeRecordAccess,
} from "../src/patient";

const handles: Vault[] = [];
const directories: string[] = [];
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
const actor = { id: "opaque_LocalAuth_user_N8s4a", role: "clinician", name: "Médica Sintética" };
const demographics = {
  fullName: "SENTINELA_NATIVA_JOÃO_76f82",
  dateOfBirth: "1990-02-01",
  sexGender: "male",
  documentId: "935.411.347-80",
  phone: "+55 11 555-0100",
  email: "synthetic@example.invalid",
  address: "Endereço sintético",
  notes: "SENTINELA_NOTA_3b1a4f8c",
};
async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "pluma-health-patient-facts-"));
  directories.push(directory);
  const path = join(directory, "clinic.pepvault");
  const vault = await createVault(path, "SYNTHETIC_PATIENT_RECOVERY_9ca373");
  handles.push(vault);
  return { vault, path, directory };
}
function registration() {
  return preparePatientRegistration(actor, { requestId: crypto.randomUUID(), demographics });
}

test("encrypted registration, correction, viewer access, exact CPF lookup and deterministic rebuild agree without plaintext", async () => {
  const { vault, path, directory } = await fixture();
  const input = registration();
  const first = vault.append(input, nativePatientReducer);
  const original = readNativePatient(vault, first.scopeId)!;
  expect(original.fullName).toBe(demographics.fullName);
  expect(original.documentId).toBe("93541134780");
  expect(original.revision.head).toBe(first.head);
  expect(patientIdsByCpf(vault, demographics.documentId)).toEqual([original.id]);
  expect(vault.append(input, nativePatientReducer)).toEqual(first);
  expect(() => vault.append(registration(), nativePatientReducer)).toThrow();

  const correction = preparePatientCorrection(actor, original.id, {
    requestId: crypto.randomUUID(),
    demographics: { ...demographics, phone: "999999" },
    expectedRevision: original.revision,
    reason: "Telefone corrigido a pedido do paciente",
  });
  const second = vault.append(correction, nativePatientReducer);
  const current = readNativePatient(vault, original.id)!;
  expect(current.phone).toBe("999999");
  expect(current.createdAt).toBe(original.createdAt);
  expect(current.revision.version).toBe(2);
  expect(current.revision.factId).toBe(second.factId);
  const history = vault.readStream(original.id).map(patientFactFromRecord);
  expect(history).toHaveLength(2);
  expect(history[0]?.type).toBe("PatientRegistered.v1");
  expect(history[1]?.data).toMatchObject({
    reason: "Telefone corrigido a pedido do paciente",
    supersedes: original.revision,
  });
  expect(() =>
    vault.append({ ...correction, requestId: crypto.randomUUID() }, nativePatientReducer),
  ).toThrow();

  const viewer = { ...actor, role: "viewer" };
  const accessCmd = prepareRecordAccess(viewer, {
    patientId: first.scopeId,
    requestId: crypto.randomUUID(),
    purpose: "chart",
  });
  const access = vault.append(accessCmd, nativePatientReducer);
  expect(access.streamId).not.toBe(first.streamId);
  expect(readNativePatient(vault, first.scopeId)).toEqual(current);
  expect(readNativeRecordAccess(vault, access.streamId)).toMatchObject({
    patientId: first.scopeId,
    actor: viewer,
    purpose: "chart",
  });
  expect(() =>
    vault.append(
      {
        ...accessCmd,
        requestId: crypto.randomUUID(),
        streamId: first.streamId,
        expectedHead: second.head,
      },
      nativePatientReducer,
    ),
  ).toThrow();

  const beforeRebuild = canonicalBytes([
    vault.readProjection(original.id),
    vault.readProjection(access.streamId),
  ]);
  const rawFacts = vault.readStream(original.id);
  vault.rebuildProjections(nativePatientReducer);
  expect(
    canonicalBytes([vault.readProjection(original.id), vault.readProjection(access.streamId)]),
  ).toEqual(beforeRebuild);
  expect(vault.readStream(original.id)).toEqual(rawFacts);
  expect(vault.verify().facts).toBe(3);
  expect(vault.verify().scopes).toBe(1);
  expect(existsSync(path + "-wal")).toBe(true);
  for (const file of readdirSync(directory)) {
    const bytes = readFileSync(join(directory, file));
    for (const marker of [
      demographics.fullName,
      "93541134780",
      demographics.notes,
      actor.id,
      actor.name,
    ]) {
      expect(bytes.includes(Buffer.from(marker))).toBe(false);
    }
  }
}, 15000);

test("actor/header mismatches, unsupported facts and direct domain rejections roll back atomically", async () => {
  const { vault } = await fixture();
  const base = registration();
  expect(() => vault.append({ ...base, actorId: "forged-actor" }, nativePatientReducer)).toThrow();
  expect(() =>
    vault.append({ ...base, type: "UnsupportedFact.v1" }, nativePatientReducer),
  ).toThrow();
  expect(() =>
    vault.append(
      {
        ...base,
        payload: {
          ...base.payload,
          demographics: { ...base.payload.demographics, documentId: "00000000000" },
        },
      },
      nativePatientReducer,
    ),
  ).toThrow();
  expect(vault.verify().facts).toBe(0);
  expect(vault.verify().scopes).toBe(0);
}, 15000);
