import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createVault, openVault, publishSnapshot, restoreSnapshot } from "../src/index";
import type { Vault } from "../src/index";
import { passphrase, command, reducer, sentinels } from "./helpers";
const directories: string[] = [],
  handles: Vault[] = [];
afterEach(() => {
  for (const vault of handles.splice(0)) vault.close();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});
async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "pluma-device-origin-"));
  directories.push(directory);
  const vault = await createVault(join(directory, "clinic.plumavault"), passphrase);
  handles.push(vault);
  return { directory, vault };
}
test("new device origins preserve historical signatures and maintain independent contiguous device chains", async () => {
  const { directory, vault } = await fixture();
  const first = vault.append(command(), reducer),
    checkpoint = vault.verify().checkpoint;
  const firstOrigin = vault.readStream(first.streamId)[0]!.header.deviceId;
  const device = vault.enrollNewDevice();
  expect(device.previousDeviceId).toBe(firstOrigin);
  expect(device.deviceId).not.toBe(firstOrigin);
  const corrected = vault.append(
    command({
      scopeId: first.scopeId,
      streamId: first.streamId,
      expectedHead: first.head,
      type: "PatientDemographicsCorrected.v1",
      payload: {
        fullName: "Corrected synthetic",
        cpf: sentinels[1],
        note: "Device-origin correction",
      },
    }),
    reducer,
  );
  const history = vault.readStream(first.streamId);
  expect(history[1]?.header.deviceId).toBe(device.deviceId);
  expect(history[1]?.header.deviceSeq).toBe(1);
  expect(history[1]?.header.previousDeviceHash).toBe(null);
  expect(corrected.streamSeq).toBe(2);
  expect(vault.verifyCheckpoint(checkpoint).currentGlobalSeq).toBe(2);
  const snapshot = await publishSnapshot(vault, directory, directory);
  const restored = await restoreSnapshot(
    snapshot.path,
    passphrase,
    join(directory, "restored.plumavault"),
  );
  const copy = await openVault(restored.path, passphrase, { readonly: true });
  handles.push(copy);
  expect(copy.verifySnapshot().signerDeviceId).toBe(device.deviceId);
  expect(copy.readStream(first.streamId)).toEqual(history);
  expect(copy.verify()).toEqual(vault.verify());
}, 15000);
test("a freshly enrolled device can sign a full-state snapshot even before its first clinical fact", async () => {
  const { directory, vault } = await fixture();
  vault.append(command(), reducer);
  const checkpoint = vault.verify().checkpoint;
  const device = vault.enrollNewDevice();
  expect(vault.verify().checkpoint).toEqual(checkpoint);
  const snapshot = await publishSnapshot(vault, directory, directory);
  const restored = await restoreSnapshot(
    snapshot.path,
    passphrase,
    join(directory, "restored.plumavault"),
  );
  const copy = await openVault(restored.path, passphrase, { readonly: true });
  handles.push(copy);
  expect(copy.verifySnapshot().signerDeviceId).toBe(device.deviceId);
  expect(copy.verifySnapshot().signerDeviceId).not.toBe(checkpoint.signerDeviceId);
  expect(copy.verify().checkpoint).toEqual(checkpoint);
}, 15000);
