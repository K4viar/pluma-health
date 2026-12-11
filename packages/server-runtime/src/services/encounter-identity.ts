import { EncounterId } from "@pluma/contracts/primitives/ids";
import { createHash } from "node:crypto";

export function stableId(namespace: string, ...parts: readonly string[]): string {
  const hash = createHash("sha256")
    .update(JSON.stringify([namespace, ...parts]))
    .digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

const accessIds = new WeakMap<object, string>();
export function vaultAccessId(vault: object): string {
  const existing = accessIds.get(vault);
  if (existing) return existing;
  const id = crypto.randomUUID();
  accessIds.set(vault, id);
  return id;
}

export const roomKey = (vaultId: string, encounterId: EncounterId) =>
  EncounterId.make(vaultId + ":" + encounterId);
