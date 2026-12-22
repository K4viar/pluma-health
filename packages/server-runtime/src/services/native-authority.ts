import type { NativeActor } from "@pluma/contracts/native-patient";
import { AppError } from "@pluma/shared/errors";
import type { Vault } from "@pluma/vault-store";
import { readLocalAuthStateReadonly } from "../auth/local-auth";

export function currentVaultActor(vault: Vault, actor: NativeActor): NativeActor {
  const { state } = readLocalAuthStateReadonly(vault);
  if (state.users.length === 0) {
    return { id: actor.id, name: actor.name, role: actor.role };
  }
  const user = state.users.find((entry) => entry.id === actor.id);
  if (!user) throw new AppError("Autenticação necessária.", 401);
  if (user.role !== actor.role) {
    throw new AppError("Permissões alteradas. Autentique-se novamente.", 403);
  }
  return { id: actor.id, name: user.name, role: actor.role };
}
