import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRecovery } from "@pluma/vault-crypto";
import { createVaultWithMasterKey, openVault, openVaultWithMasterKey } from "../src/index";
import type { Vault } from "../src/index";
import { readImageProof, writeImageProof } from "../src/image-proof";
import { command, passphrase, reducer } from "./helpers";

function watchReplays(vault: Vault, policy = "people/v1") {
  const calls: (number | null)[] = [];
  vault.validateOnOpen(policy, (since, source) => {
    calls.push(since);
    source.verifyProjectionReplay(reducer, since ?? undefined);
  });
  return calls;
}

function receiptAt(path: string) {
  using db = new Database(path, { create: false });
  return readImageProof(db);
}

function corruptByte(path: string, offset: number): void {
  const changed = Bun.spawnSync([
    process.execPath,
    "-e",
    'const fs = require("node:fs"); const fd = fs.openSync(process.argv[1], "r+"); fs.writeSync(fd, Buffer.from([0]), 0, 1, Number(process.argv[2])); fs.closeSync(fd);',
    path,
    String(offset),
  ]);
  expect(changed.exitCode).toBe(0);
}

test("sealed reopen reuses a verified replay, authenticates later edits, and still enforces an independent anchor", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pluma-sealed-anchor-"));
  const path = join(directory, "clinic.plumavault");
  const previousPath = join(directory, "previous.plumavault");
  const vaultId = crypto.randomUUID();
  const { vmk, recovery } = await createRecovery(passphrase, vaultId);
  let held: Vault | undefined;
  try {
    held = createVaultWithMasterKey(path, vaultId, vmk, recovery);
    const first = held.append(command(), reducer);
    const prefix = held.verify().checkpoint;
    expect(watchReplays(held)).toEqual([null]);
    held.close();
    copyFileSync(path, previousPath);
    expect(existsSync(path + ".verified")).toBe(false);
    const firstUse = openVaultWithMasterKey(previousPath, vmk);
    try {
      expect(watchReplays(firstUse)).toEqual([]);
      expect(firstUse.readProjection(first.streamId)?.value).toMatchObject({
        patientId: first.scopeId,
      });
    } finally {
      firstUse.close();
    }

    const closedBytes = readFileSync(previousPath);
    const reader = openVaultWithMasterKey(previousPath, vmk, { readonly: true });
    try {
      expect(reader.verify().checkpoint).toEqual(prefix);
      expect(() => reader.append(command(), reducer)).toThrow("readonly");
    } finally {
      reader.close();
    }
    expect(readFileSync(previousPath)).toEqual(closedBytes);

    held = await openVault(path, passphrase, { checkpoint: prefix });
    const replays = watchReplays(held);
    expect(replays).toEqual([]);
    const corrected = held.append(
      command({
        scopeId: first.scopeId,
        streamId: first.streamId,
        expectedHead: first.head,
        type: "PatientDemographicsCorrected.v1",
        payload: { fullName: "Synthetic correction", cpf: "new identifier", note: "test" },
      }),
      reducer,
    );
    const latest = held.verify().checkpoint;
    held.close();
    expect(replays).toEqual([prefix.throughGlobalSeq]);

    expect(() => openVaultWithMasterKey(previousPath, vmk, { checkpoint: latest })).toThrow(
      "integrity",
    );
    held = openVaultWithMasterKey(path, vmk, { checkpoint: prefix });
    expect(watchReplays(held)).toEqual([]);
    expect(held.findExact("cpf/v1", "new identifier")).toEqual([corrected.streamId]);
    expect(watchReplays(held, "people/v2")).toEqual([null]);
    held.close();

    const receipt = receiptAt(path)!.toString("utf8");
    expect(receipt).toContain("people/v2");
    {
      using db = new Database(path, { create: false });
      db.transaction(() =>
        writeImageProof(db, Buffer.from(receipt.replace("people/v2", "people/v3"))),
      ).immediate();
    }
    expect(() => openVaultWithMasterKey(path, vmk, { checkpoint: latest })).toThrow("integrity");
    expect(() => openVaultWithMasterKey(path, vmk, { readonly: true })).toThrow("integrity");
  } finally {
    try {
      held?.close();
    } finally {
      vmk.fill(0);
      rmSync(directory, { force: true, recursive: true });
    }
  }
}, 15000);

test("raw changes to an authenticated request prevent first certification and recertification", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pluma-sealed-corruption-"));
  const path = join(directory, "clinic.plumavault");
  const vaultId = crypto.randomUUID();
  const { vmk, recovery } = await createRecovery(passphrase, vaultId);
  let held: Vault | undefined;
  try {
    held = createVaultWithMasterKey(path, vaultId, vmk, recovery);
    held.append(command(), reducer);
    watchReplays(held);
    held.close();
    const receipt = receiptAt(path);
    expect(receipt).toBeTruthy();
    const file = readFileSync(path);
    let record: Buffer;
    {
      using db = new Database(path, { readonly: true });
      record = Buffer.from(
        db.query<{ record: Uint8Array }, []>("SELECT record FROM request_results").get()!.record,
      );
    }
    const row = file.indexOf(record);
    expect(row).toBeGreaterThan(0);
    expect(file.indexOf(record, row + 1)).toBe(-1);
    held = openVaultWithMasterKey(path, vmk);
    expect(watchReplays(held)).toEqual([]);
    const offset = row + record.length - 1;
    corruptByte(path, offset);
    held.close();
    expect(receiptAt(path)).toEqual(receipt);
    expect(() => openVaultWithMasterKey(path, vmk)).toThrow("integrity");

    const initialPath = join(directory, "initial.plumavault");
    writeFileSync(initialPath, file);
    {
      using db = new Database(initialPath, { create: false });
      db.exec("UPDATE vault_verification SET proof=zeroblob(3072)");
    }
    held = openVaultWithMasterKey(initialPath, vmk);
    corruptByte(initialPath, offset);
    expect(() => watchReplays(held!)).toThrow("integrity");
    held.close();
    expect(receiptAt(initialPath)).toBeNull();
  } finally {
    try {
      held?.close();
    } finally {
      vmk.fill(0);
      rmSync(directory, { force: true, recursive: true });
    }
  }
}, 15000);

test("a committed WAL survives interruption and the old seal cannot hide its new patient", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pluma-sealed-restart-"));
  const path = join(directory, "clinic.plumavault");
  const restartPath = join(directory, "restart.plumavault");
  const vaultId = crypto.randomUUID();
  const { vmk, recovery } = await createRecovery(passphrase, vaultId);
  let held: Vault | undefined;
  let recovered: Vault | undefined;
  try {
    held = createVaultWithMasterKey(path, vaultId, vmk, recovery);
    watchReplays(held);
    held.close();
    held = openVaultWithMasterKey(path, vmk);
    expect(watchReplays(held)).toEqual([]);
    const patient = held.append(command(), reducer);
    for (const suffix of ["", "-wal"]) copyFileSync(path + suffix, restartPath + suffix);
    recovered = openVaultWithMasterKey(restartPath, vmk);
    expect(watchReplays(recovered)).toEqual([null]);
    expect(recovered.readProjection(patient.streamId)?.value).toMatchObject({
      patientId: patient.scopeId,
    });
    recovered.close();
    recovered = openVaultWithMasterKey(restartPath, vmk);
    expect(watchReplays(recovered)).toEqual([]);
  } finally {
    try {
      held?.close();
      recovered?.close();
    } finally {
      vmk.fill(0);
      rmSync(directory, { recursive: true, force: true });
    }
  }
}, 15000);
