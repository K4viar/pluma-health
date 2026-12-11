import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  createVault,
  openVault,
  publishSnapshot,
  restoreSnapshot,
  publishClinicalArchive,
  verifyClinicalArchive,
  compactRecoveryRepository,
} from "../src/index";
import { replicateRepositoryImage } from "../src/backup-repository";
import { command, passphrase, reducer, sentinels } from "./helpers";

function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(directory, entry.name)) : [join(directory, entry.name)],
  );
}

test("repository versions restore independently, share unchanged encrypted objects and reject corrupted replica objects", async () => {
  const root = mkdtempSync(join(tmpdir(), "pluma-repository-adversarial-"));
  const staging = join(root, "staging");
  const primary = join(root, "primary");
  const replica = join(root, "replica");
  for (const path of [staging, primary, replica]) mkdirSync(path);
  try {
    const vault = await createVault(join(root, "live.plumavault"), passphrase);
    try {
      const patient = vault.append(command(), reducer);
      const blob = crypto.randomUUID();
      const bytes = randomBytes(4 * 1024 * 1024);
      vault.writeBlob(patient.scopeId, blob, [bytes]);
      const first = await publishSnapshot(vault, staging, primary, { repository: true });
      const before = new Set(files(join(primary, ".pluma-repository-v1")));
      vault.append(
        command({
          scopeId: patient.scopeId,
          streamId: patient.streamId,
          expectedHead: patient.head,
          type: "PatientDemographicsCorrected.v1",
          payload: {
            fullName: "Correction",
            cpf: sentinels[1],
            note: "After first recovery point",
          },
        }),
        reducer,
      );
      const second = await publishSnapshot(vault, staging, primary, { repository: true });
      const after = files(join(primary, ".pluma-repository-v1"));
      expect(first.path).not.toBe(second.path);
      expect(after.some((path) => before.has(path))).toBe(true);
      const oldBytes = [...before].reduce((total, path) => total + statSync(path).size, 0);
      const added = after
        .filter((path) => !before.has(path))
        .reduce((total, path) => total + statSync(path).size, 0);
      console.log("archive repository benchmark (synthetic 4 MiB encrypted attachment):", {
        oldBytes,
        added,
      });
      expect(added).toBeLessThan(oldBytes);
      for (const path of after) {
        expect(readFileSync(path).includes(Buffer.from(sentinels[0]))).toBe(false);
      }
      const remote = join(replica, basename(second.path));
      await replicateRepositoryImage(second.path, remote, second.sha256);
      await replicateRepositoryImage(second.path, remote, second.sha256);
      const oldTarget = join(root, "old.plumavault");
      const newTarget = join(root, "new.plumavault");
      await restoreSnapshot(first.path, passphrase, oldTarget, { sha256: first.sha256 });
      await restoreSnapshot(remote, passphrase, newTarget, { sha256: second.sha256 });
      for (const [path, expected] of [
        [oldTarget, 1],
        [newTarget, 2],
      ] as const) {
        const restored = await openVault(path, passphrase);
        try {
          expect(restored.readStream(patient.streamId)).toHaveLength(expected);
          expect(restored.readBlob(blob)).toEqual(bytes);
        } finally {
          restored.close();
        }
      }
      // Retention retired the older manifest; its shared objects remain in the original repository.
      renameSync(first.path, join(staging, basename(first.path)));
      const compact = join(root, "compact");
      const compacted = await compactRecoveryRepository(vault, primary, compact);
      expect(compacted.receipts).toEqual([
        { fileName: basename(second.path), sha256: second.sha256, repository: true },
      ]);
      expect(files(join(compact, ".pluma-repository-v1")).length).toBeLessThan(after.length);
      expect(files(join(primary, ".pluma-repository-v1"))).toEqual(after);
      expect(existsSync(join(compact, ".pluma-compaction-incomplete"))).toBe(false);
      await restoreSnapshot(
        join(compact, basename(second.path)),
        passphrase,
        join(root, "compacted.plumavault"),
        { sha256: second.sha256 },
      );
      await expect(compactRecoveryRepository(vault, primary, compact)).rejects.toThrow();
      const object = files(join(replica, ".pluma-repository-v1"))[0]!;
      const original = readFileSync(object);
      const damaged = Buffer.from(original);
      damaged[damaged.length - 1] = damaged[damaged.length - 1]! ^ 1;
      writeFileSync(object, damaged);
      const rejectedCompact = join(root, "rejected-compact");
      await expect(compactRecoveryRepository(vault, replica, rejectedCompact)).rejects.toThrow();
      expect(existsSync(join(rejectedCompact, ".pluma-compaction-incomplete"))).toBe(true);
      expect(readFileSync(object)).toEqual(damaged);
      const failed = join(root, "failed.plumavault");
      await expect(
        restoreSnapshot(remote, passphrase, failed, { sha256: second.sha256 }),
      ).rejects.toThrow();
      expect(existsSync(failed)).toBe(false);
      await expect(replicateRepositoryImage(second.path, remote, second.sha256)).rejects.toThrow();
      writeFileSync(object, original);
      rmSync(object);
      await expect(
        restoreSnapshot(remote, passphrase, failed, { sha256: second.sha256 }),
      ).rejects.toThrow();
      expect(existsSync(failed)).toBe(false);
    } finally {
      vault.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test("clinical archive append reuses index frontiers across a leaf boundary and rejects corrupted history", async () => {
  const root = mkdtempSync(join(tmpdir(), "pluma-clinical-append-"));
  try {
    const vault = await createVault(join(root, "live.plumavault"), passphrase);
    try {
      const initial = vault.append(command(), reducer);
      let head = initial.head;
      const profile = { transcripts: false, drafts: false, scheduling: false };
      const append = (n: number) => {
        head = vault.append(
          command({
            scopeId: initial.scopeId,
            streamId: initial.streamId,
            expectedHead: head,
            type: "PatientDemographicsCorrected.v1",
            payload: { fullName: "Synthetic " + n, cpf: sentinels[1], note: sentinels[2] },
          }),
          reducer,
        ).head;
      };
      for (let i = 1; i < 63; i++) append(i);
      const first = publishClinicalArchive(vault, root, profile, () => true, 3);
      for (let i = 63; i < 67; i++) append(i);
      let visited = 0;
      const second = publishClinicalArchive(
        vault,
        root,
        profile,
        () => {
          visited++;
          return true;
        },
        3,
        undefined,
        first,
      );
      expect(visited).toBe(4);
      expect((await verifyClinicalArchive(first.path, passphrase)).facts).toBe(63);
      expect((await verifyClinicalArchive(second.path, passphrase)).facts).toBe(67);
      const same = publishClinicalArchive(vault, root, profile, () => true, 3, undefined, second);
      expect(same.sha256).toBe(second.sha256);
      expect(same.unchanged).toBe(true);
      const object = files(join(root, ".pluma-clinical-v1")).find((path) => {
        const data = readFileSync(path);
        return data[0] !== 123;
      })!;
      const original = readFileSync(object);
      const damaged = Buffer.from(original);
      damaged[damaged.length - 1] = damaged[damaged.length - 1]! ^ 1;
      writeFileSync(object, damaged);
      expect(() =>
        publishClinicalArchive(vault, root, profile, () => true, 3, undefined, second),
      ).toThrow();
    } finally {
      vault.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
