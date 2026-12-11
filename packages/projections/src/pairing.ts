import { Schema } from "effect";
import { NativePairingStateSchema } from "@pluma/contracts/native-pairing";
import { reduceNativePairing } from "@pluma/clinical-facts/pairing";
import { jsonValueSchema } from "@pluma/contracts/shared";
import { ClinicalFactError } from "@pluma/clinical-facts/patient";
import type { ProjectionReducer, Vault } from "@pluma/vault-store";
export const nativePairingReducer: ProjectionReducer = {
  version: 1,
  reduce(previous, record) {
    const state = reduceNativePairing(
      previous ? Schema.decodeUnknownSync(NativePairingStateSchema)(previous.value) : null,
      record,
    );
    const lookups = [
      { namespace: "native-pairing-kind/v1", value: "pairing", unique: false },
      { namespace: "native-pairing-id/v1", value: state.token.id, unique: true },
    ];
    if (state.tokenHash)
      lookups.push({
        namespace: "native-pairing-verifier/v1",
        value: state.tokenHash,
        unique: true,
      });
    return { value: Schema.decodeUnknownSync(jsonValueSchema)(state), lookups };
  },
};
export function readNativePairings(vault: Vault) {
  return vault
    .readProjections("native-pairing-kind/v1", "pairing")
    .map(({ streamId, projection }) => {
      const state = Schema.decodeUnknownSync(NativePairingStateSchema)(projection.value);
      if (streamId !== state.streamId || state.scopeId !== vault.vaultId)
        throw new ClinicalFactError("invalid-fact");
      return state;
    })
    .toSorted((a, b) => b.token.createdAt.localeCompare(a.token.createdAt));
}
export function findNativePairing(vault: Vault, id: string) {
  const rows = vault.readProjections("native-pairing-id/v1", id);
  if (rows.length > 1) throw new ClinicalFactError("invalid-fact");
  const row = rows[0];
  if (!row) return null;
  const state = Schema.decodeUnknownSync(NativePairingStateSchema)(row.projection.value);
  if (state.streamId !== row.streamId || state.scopeId !== vault.vaultId || state.token.id !== id)
    throw new ClinicalFactError("invalid-fact");
  return state;
}
