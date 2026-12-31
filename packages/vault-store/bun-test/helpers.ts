import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import { newId } from "@pluma/shared/ids";
import { createVault, openVault, type AppendCommand, type ProjectionReducer } from "../src/index";

export function vaultFixtures(prefix: string, secret = passphrase) {
  let resources = new DisposableStack();
  function location() {
    const directory = mkdtempSync(join(tmpdir(), prefix));
    resources.defer(() => rmSync(directory, { recursive: true, force: true }));
    return { directory, path: join(directory, "clinic.plumavault") };
  }
  return {
    location,
    async create() {
      const place = location();
      const vault = await createVault(place.path, secret);
      resources.defer(() => vault.close());
      return { ...place, vault };
    },
    async open(path: string, options?: Parameters<typeof openVault>[2], recovery = secret) {
      const vault = await openVault(path, recovery, options);
      resources.defer(() => vault.close());
      return vault;
    },
    cleanup: () => {
      const owned = resources;
      resources = new DisposableStack();
      owned.dispose();
    },
  };
}

export function expectNoPlaintext(bytes: Buffer, values: readonly string[]) {
  for (const value of values) {
    for (const encoding of ["utf8", "utf16le"] as const) {
      expect(bytes.includes(Buffer.from(value, encoding))).toBe(false);
    }
  }
}

export const passphrase = "VAULT_RECOVERY_SENTINEL_6c7f4c79";
export const sentinels: readonly [string, string, string, string, string] = [
  "CLINICAL_SENTINEL_JOÃO_9f5e4d7c",
  "93541134780",
  "NOTE_SENTINEL_çã_4b6f8a22",
  passphrase,
  "PatientRegistered.v1",
];
const Person = Schema.Struct({ fullName: Schema.String, cpf: Schema.String, note: Schema.String });
export const reducer: ProjectionReducer = {
  version: 1,
  reduce(previous, fact) {
    if (fact.content.type === "PatientRegistered.v1" && previous !== null)
      throw new Error("Duplicate registration");
    if (
      fact.content.type !== "PatientRegistered.v1" &&
      fact.content.type !== "PatientDemographicsCorrected.v1"
    )
      throw new Error("Unsupported fixture fact");
    const value = Schema.decodeUnknownSync(Person)(fact.content.payload);
    return {
      value: { patientId: fact.header.scopeId, ...value },
      lookups: [{ namespace: "cpf/v1", value: value.cpf, unique: true }],
    };
  },
};
export function command(overrides: Partial<AppendCommand> = {}): AppendCommand {
  return {
    scopeId: null,
    streamId: null,
    expectedHead: null,
    type: "PatientRegistered.v1",
    schemaVersion: 1,
    requestId: newId(),
    actorId: newId(),
    payload: { fullName: sentinels[0], cpf: sentinels[1], note: sentinels[2] },
    ...overrides,
  };
}
