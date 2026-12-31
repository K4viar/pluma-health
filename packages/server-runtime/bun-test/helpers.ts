import { expect } from "bun:test";
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import {
  applyDelta,
  createVault,
  exportDelta,
  inspectDelta,
  openVault,
  type Vault,
} from "@pluma/vault-store";
import { createInitialLocalAdmin, signInWithPassword } from "../src/auth/local-auth";
import { ClinicalContext } from "../src/native-clinical/context";
import { NativeClinicalRepository } from "../src/services/native-clinical";

export function runtimeFixtures() {
  let resources = new AsyncDisposableStack();

  function tempDir(prefix: string) {
    const path = mkdtempSync(join(tmpdir(), prefix));
    resources.defer(() => rmSync(path, { recursive: true, force: true }));
    return path;
  }
  function location(prefix: string) {
    const directory = tempDir(prefix);
    return { directory, path: join(directory, "clinic.plumavault") };
  }
  async function open(path: string, passphrase: string, options?: Parameters<typeof openVault>[2]) {
    const vault = await openVault(path, passphrase, options);
    resources.defer(() => vault.close());
    return vault;
  }

  return {
    tempDir,
    location,
    open,
    async create(prefix: string, passphrase: string) {
      const place = location(prefix);
      const vault = await createVault(place.path, passphrase);
      resources.defer(() => vault.close());
      return { ...place, vault };
    },
    async forkPeer(source: Vault, directory: string, passphrase: string) {
      source.close();
      const peerPath = join(directory, "peer.plumavault");
      copyFileSync(source.path, peerPath);
      const original = await open(source.path, passphrase);
      const peer = await open(peerPath, passphrase);
      peer.enrollNewDevice();
      return { source: original, peer };
    },
    trackRuntime<T extends { dispose: () => Promise<void> }>(runtime: T) {
      resources.defer(() => runtime.dispose());
      return runtime;
    },
    cleanup: () => {
      const owned = resources;
      resources = new AsyncDisposableStack();
      return owned.disposeAsync();
    },
  };
}

export async function signIn(vault: Vault, userId: string, password: string) {
  const { user, sessionId } = await signInWithPassword(vault, { userId, password });
  const actor = { id: user.id, name: user.name, role: user.role };
  const context = () => new ClinicalContext(vault, actor);
  const repository = () => new NativeClinicalRepository(context(), undefined, sessionId);
  const perform = <A>(work: (repo: NativeClinicalRepository) => A) =>
    vault.transaction(() => work(repository()));
  return { actor, context, repository, perform };
}

export async function signInAsAdmin(
  vault: Vault,
  identity: Parameters<typeof createInitialLocalAdmin>[1],
) {
  const admin = await createInitialLocalAdmin(vault, identity);
  return signIn(vault, admin.id, identity.password);
}

export async function syncPeerDelta(source: Vault, target: Vault, directory: string) {
  const { path } = exportDelta(source, { directory });
  const reducers = { projection: nativeVaultReducer };
  const preflight = inspectDelta(target, path, reducers);
  return applyDelta(target, path, reducers, {
    ...preflight,
    confirmation: "APLICAR",
    safetyDirectory: directory,
  });
}

export function expectNoPlaintext(directory: string, values: readonly string[]) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      expectNoPlaintext(path, values);
      continue;
    }
    const bytes = readFileSync(path);
    for (const value of values) {
      for (const encoding of ["utf8", "utf16le"] as const) {
        expect(bytes.includes(Buffer.from(value, encoding))).toBe(false);
      }
    }
  }
}
