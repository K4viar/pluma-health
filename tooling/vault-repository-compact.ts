import { parseArgs } from "node:util";
import { resolve } from "node:path";
import {
  acquireVaultLease,
  compactRecoveryRepository,
  openVault,
} from "../packages/vault-store/src/index";
import { recoveryInput } from "./vault-input";

async function main() {
  const { values } = parseArgs({
    options: {
      vault: { type: "string" },
      source: { type: "string" },
      destination: { type: "string" },
    },
    strict: true,
  });
  if (!values.vault || !values.source || !values.destination) throw new Error("input");
  const path = resolve(values.vault);
  const passphrase = await recoveryInput();
  // Offline maintenance: the same exclusive lease as the active clinic host.
  const lease = acquireVaultLease(path);
  try {
    const vault = await openVault(path, passphrase, { readonly: true });
    try {
      const result = await compactRecoveryRepository(vault, values.source, values.destination);
      process.stdout.write(JSON.stringify(result) + "\n");
    } finally {
      vault.close();
    }
  } finally {
    lease.close();
  }
}
void main().catch(() => {
  process.stderr.write(
    "Compactação recusada ou incompleta. A origem não foi modificada. Não use um destino marcado como incompleto.\n",
  );
  process.exitCode = 1;
});
