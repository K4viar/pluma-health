import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createVault } from "../src/index";
import type { Vault } from "../src/index";
import { command, passphrase, reducer, sentinels } from "./helpers";
const handles: Vault[] = [],
  directories: string[] = [];
afterEach(() => {
  for (const vault of handles.splice(0)) vault.close();
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});
async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "pluma-verification-cache-"));
  directories.push(directory);
  const vault = await createVault(join(directory, "clinic.plumavault"), passphrase);
  handles.push(vault);
  return vault;
}
test("warm verification never hides historical tampering committed by another SQLite connection", async () => {
  const vault = await fixture();
  const first = vault.append(command(), reducer);
  vault.verify();
  vault.append(
    command({
      scopeId: first.scopeId,
      streamId: first.streamId,
      expectedHead: first.head,
      type: "PatientDemographicsCorrected.v1",
      payload: {
        fullName: "Corrected synthetic",
        cpf: sentinels[1],
        note: "Current authenticated projection",
      },
    }),
    reducer,
  );
  expect(vault.readProjections("cpf/v1", sentinels[1])[0]?.projection.value).toMatchObject({
    fullName: "Corrected synthetic",
  });
  vault.verify();
  expect(vault.findExact("cpf/v1", sentinels[1])).toEqual([first.streamId]);
  using raw = new Database(vault.path);
  const trigger = raw
    .query<{ sql: string }, []>(
      "SELECT sql FROM sqlite_schema WHERE name='clinical_facts_no_update'",
    )
    .get()!;
  raw.exec("DROP TRIGGER clinical_facts_no_update");
  raw
    .query("UPDATE clinical_facts SET record=zeroblob(length(record)) WHERE fact_id=?")
    .run(first.factId);
  raw.exec(trigger.sql);
  expect(() => vault.countExact("cpf/v1", sentinels[1])).toThrow("integrity");
  expect(() => vault.findExact("cpf/v1", sentinels[1])).toThrow("integrity");
  expect(() => vault.verify()).toThrow("integrity");
}, 15000);
test("nested failed writes roll back their keys and nonces even when an outer transaction catches the error", async () => {
  const vault = await fixture();
  expect(() =>
    vault.transaction(() => {
      vault.append(command(), reducer);
      throw new Error("synthetic outer rollback after append");
    }),
  ).toThrow("synthetic outer rollback");
  vault.transaction(() => {
    expect(() =>
      vault.append(command(), {
        version: 1,
        reduce() {
          throw new Error("synthetic reducer refusal");
        },
      }),
    ).toThrow();
    vault.append(command(), reducer);
  });
  expect(vault.verify()).toMatchObject({ facts: 1, scopes: 1, projections: 1 });
  expect(vault.findExact("cpf/v1", sentinels[1])).toHaveLength(1);
}, 15000);
