import { Worker } from "node:worker_threads";
import type { SnapshotReceipt, Vault, ClinicalArchiveProfile } from "@medsuite/vault-store";
import type { ArchiveWork } from "./clinical-archive-worker";

type WorkerReply = { ok: true; receipt: SnapshotReceipt | null } | { ok: false };

function archiveWorker(work: ArchiveWork, signal: AbortSignal): Promise<SnapshotReceipt | null> {
  signal.throwIfAborted();
  const worker = new Worker(new URL("./clinical-archive-worker.ts", import.meta.url), {
    workerData: work,
  });
  if (work.kind === "publish") work.masterKey.fill(0);
  return new Promise((resolve, reject) => {
    let reply: WorkerReply | undefined;
    let failed = false;
    const abort = () => {
      void worker.terminate();
    };
    worker.once("message", (result: WorkerReply) => {
      reply = result;
    });
    worker.once("error", () => {
      failed = true;
    });
    worker.once("exit", (code) => {
      signal.removeEventListener("abort", abort);
      if (signal.aborted) reject(signal.reason);
      else if (failed || code !== 0 || !reply?.ok)
        reject(new Error("Não foi possível publicar o arquivo clínico."));
      else resolve(reply.receipt);
    });
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

export function prepareClinicalArchive(
  vault: Vault,
  destination: string,
  profile: ClinicalArchiveProfile,
  compressionLevel: number,
  previous: { path: string; sha256: string } | undefined,
  generation: AbortSignal,
) {
  // Copy the key while the caller holds the vault permit. The worker owns its
  // copy only for this job; no key is placed in a file, command line or environment.
  const key = vault.withMasterKey((master) => Uint8Array.from(master));
  const source = vault.path,
    vaultId = vault.vaultId,
    deviceId = vault.deviceId;
  const controller = new AbortController();
  let pending: Promise<SnapshotReceipt> | undefined;
  return {
    publish(signal?: AbortSignal) {
      return (pending ??= (async () => {
        const masterKey = await key;
        try {
          const receipt = await archiveWorker(
            {
              kind: "publish",
              source,
              destination,
              vaultId,
              deviceId,
              masterKey,
              profile,
              compressionLevel,
              ...(previous && { previous }),
            },
            AbortSignal.any([generation, controller.signal, ...(signal ? [signal] : [])]),
          );
          if (!receipt) throw new Error("Arquivo clínico sem comprovante.");
          return receipt;
        } finally {
          masterKey.fill(0);
        }
      })());
    },
    async close() {
      controller.abort();
      await pending?.catch(() => undefined);
      (await key).fill(0);
    },
  };
}

export async function replicateClinicalArchiveAsync(
  source: string,
  target: string,
  sha256: string,
  signal?: AbortSignal,
): Promise<void> {
  await archiveWorker(
    { kind: "replicate", source, target, sha256 },
    signal ?? new AbortController().signal,
  );
}
