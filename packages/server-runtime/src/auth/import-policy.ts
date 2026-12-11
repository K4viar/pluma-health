import { prepareSystemAudit } from "@pluma/clinical-facts/system-audit";
import { prepareNativePairing } from "@pluma/clinical-facts/pairing";
import type { NativeSystemEvent } from "@pluma/contracts/native-audit";
import { readNativePairings } from "@pluma/projections/pairing";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import { newId } from "@pluma/shared/ids";
import { VaultError } from "@pluma/vault-store";
import type { Vault } from "@pluma/vault-store";
import { clearAllLocalSessionsForImport, readLocalAuthState } from "./local-auth";

export async function validateStoredIdentity(
  vault: Vault,
  requireAdministrator = false,
): Promise<void> {
  const { state } = readLocalAuthState(vault);
  if (requireAdministrator && !state.users.some((user) => user.role === "admin")) {
    throw new VaultError("input");
  }
}

export async function prepareImportedIdentity(vault: Vault): Promise<void> {
  const pending = vault.pendingImport();
  if (!pending) throw new VaultError("input");
  const audit: NativeSystemEvent[] = [
    {
      type: "SnapshotImportPrepared.v1",
      actor: null,
      data: {
        previousDeviceId: pending.previousDeviceId,
        sourceContentHash: pending.sourceContentHash,
      },
    },
  ];
  clearAllLocalSessionsForImport(vault, audit);
  for (const state of readNativePairings(vault)) {
    if (!state.token.consumedAt && !state.token.revokedAt) {
      vault.append(
        prepareNativePairing(
          null,
          "PairingTokenInvalidated.v1",
          {
            ...state.token,
            revokedAt: new Date(
              Math.max(Date.now(), Date.parse(state.token.createdAt)),
            ).toISOString(),
          },
          state.tokenHash,
          state.expired,
          state,
          newId(),
        ),
        nativeVaultReducer,
      );
    }
  }
  vault.finishSnapshotImport();
}

export async function enrollImportedDevice(
  vault: Vault,
  sealed: boolean,
  awaitingImport: ReturnType<Vault["pendingImport"]>,
): Promise<void> {
  if (sealed) vault.beginSnapshotImport();
  const pending = sealed ? vault.pendingImport() : awaitingImport;
  if (pending) await prepareImportedIdentity(vault);
  const device = pending ?? vault.lastImport();
  if (!device) return;
  if (
    !pending &&
    vault.lastFactType(["SnapshotImportPrepared.v1", "DeviceEnrolled.v1"]) !==
      "SnapshotImportPrepared.v1"
  )
    return;
  vault.appendSystem(
    prepareSystemAudit(
      {
        type: "DeviceEnrolled.v1",
        actor: null,
        data: { deviceId: device.deviceId, previousDeviceId: device.previousDeviceId },
      },
      newId(),
    ),
    nativeVaultReducer,
  );
}
