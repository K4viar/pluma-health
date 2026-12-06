import { parentPort, workerData } from "node:worker_threads";
import {
  openVaultWithMasterKey,
  publishClinicalArchive,
  replicateClinicalArchive,
  type ClinicalArchiveProfile,
} from "@medsuite/vault-store";
import { selectClinicalArchiveFacts } from "./clinical-archive-policy";

export type ArchiveWork =
  | {
      kind: "publish";
      source: string;
      destination: string;
      vaultId: string;
      deviceId: string;
      masterKey: Uint8Array;
      profile: ClinicalArchiveProfile;
      compressionLevel: number;
      previous?: { path: string; sha256: string };
    }
  | {
      kind: "replicate";
      source: string;
      target: string;
      sha256: string;
    };

// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- The private worker is created exclusively by the typed archive dispatcher.
const work = workerData as ArchiveWork;
if (!parentPort) throw new Error("Worker de arquivo clínico indisponível.");
try {
  if (work.kind === "replicate") {
    replicateClinicalArchive(work.source, work.target, work.sha256);
    // eslint-disable-next-line unicorn/require-post-message-target-origin -- Node MessagePort is a private worker channel, not a browser window.
    parentPort.postMessage({ ok: true, receipt: null });
  } else {
    // A separate read-only WAL connection takes a consistent read transaction
    // while the active server remains free to process new clinical writes.
    const vault = openVaultWithMasterKey(work.source, work.masterKey, { readonly: true });
    try {
      if (vault.vaultId !== work.vaultId || vault.deviceId !== work.deviceId)
        throw new Error("O cofre mudou.");
      const receipt = publishClinicalArchive(
        vault,
        work.destination,
        work.profile,
        selectClinicalArchiveFacts(work.profile),
        work.compressionLevel,
        undefined,
        work.previous,
      );
      // eslint-disable-next-line unicorn/require-post-message-target-origin -- Node MessagePort is a private worker channel, not a browser window.
      parentPort.postMessage({ ok: true, receipt });
    } finally {
      vault.close();
    }
  }
} catch {
  // Never serialize exceptions from a worker that handles clinical records or keys.
  // eslint-disable-next-line unicorn/require-post-message-target-origin -- Node MessagePort has no targetOrigin.
  parentPort.postMessage({ ok: false });
} finally {
  if (work.kind === "publish") work.masterKey.fill(0);
  parentPort.close();
}
