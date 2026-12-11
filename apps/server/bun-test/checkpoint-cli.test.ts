import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createVault, openVault, publishCheckpoint } from "@medsuite/vault-store";
import type { Vault } from "@medsuite/vault-store";
import { preparePatientRegistration } from "@medsuite/clinical-facts/patient";
import { nativeVaultReducer } from "@medsuite/projections/system-audit";
import { makeNativeRuntime } from "@medsuite/server-runtime/native-runtime";
import {
  buildVaultMetaForKey,
  createSystemOsKeyring,
  vaultMetaPath,
  writeVaultMetaAtomic,
} from "@medsuite/server-runtime/vault-manager";
import { createNativeApp } from "../src/native-app";

const directories: string[] = [];
const handles: Vault[] = [];
const passphrase = "SYNTHETIC_CHECKPOINT_CLI_RECOVERY_93f2";
const root = resolve(import.meta.dir, "../../..");

afterEach(() => {
  for (const vault of handles.splice(0)) vault.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "pluma-checkpoint-cli-"));
  directories.push(directory);
  const path = join(directory, "clinic.pepvault");
  const vault = await createVault(path, passphrase);
  handles.push(vault);
  return { directory, path, vault };
}

async function cli(args: string[], input: string) {
  const child = Bun.spawn(
    [process.execPath, resolve(root, "tooling/vault-checkpoint.ts"), ...args],
    { cwd: root, stdin: "pipe", stdout: "pipe", stderr: "pipe", timeout: 15000 },
  );
  await child.stdin.write(input);
  await child.stdin.end();
  const [code, output, error] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, output, error };
}

function append(vault: Vault) {
  vault.append(
    preparePatientRegistration(
      { id: "synthetic_cli_actor", name: "Médica sintética", role: "clinician" },
      {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: "SYNTHETIC_CHECKPOINT_PATIENT_8d49",
          documentId: "93541134780",
          dateOfBirth: "1990-02-01",
          sexGender: "not_disclosed",
          phone: "",
          email: "",
          address: "",
          notes: "",
        },
      },
    ),
    nativeVaultReducer,
  );
}

test("checkpoint CLI refuses invalid inputs without leaking secrets and publishes/verifies immutable evidence", async () => {
  const { directory, path, vault } = await fixture();
  const cases = [
    [
      ["publish", "--vault", path, "--directory", directory],
      JSON.stringify({ passphrase: "SYNTHETIC_WRONG_SECRET_9320" }),
    ],
    [["publish", "--vault", path, "--directory", directory], "SYNTHETIC_STDIN_SECRET_".repeat(600)],
    [
      ["publish", "--vault", path, "--directory", directory, "--anchor", "unused"],
      JSON.stringify({ passphrase }),
    ],
    [
      ["verify", "--vault", path, "--anchor", join(directory, "missing.pepcheckpoint")],
      JSON.stringify({ passphrase }),
    ],
  ] as const;
  await Promise.all(
    cases.map(async ([args, input]) => {
      const result = await cli([...args], input);
      expect(result.code).toBe(1);
      expect(result.output).toBe("");
      expect(result.error.trim()).toBe("Operação de checkpoint recusada.");
      expect(result.error).not.toContain("SYNTHETIC");
    }),
  );
  expect(readdirSync(directory).filter((name) => /pepcheckpoint|partial/u.test(name))).toEqual([]);

  append(vault);
  const published = await cli(
    ["publish", "--vault", path, "--directory", directory],
    JSON.stringify({ passphrase }),
  );
  expect(published.code).toBe(0);
  expect(published.error).toBe("");
  const receipt = JSON.parse(published.output);
  expect(receipt.sha256).toMatch(/^[a-f0-9]{64}$/u);
  expect(receipt.path.endsWith(".pepcheckpoint")).toBe(true);
  const verified = await cli(
    ["verify", "--vault", path, "--anchor", receipt.path],
    JSON.stringify({ passphrase }),
  );
  expect(verified.code).toBe(0);
  expect(JSON.parse(verified.output)).toEqual({
    ok: true,
    throughGlobalSeq: 1,
    currentGlobalSeq: 1,
  });
  expect(readFileSync(receipt.path, "utf8")).not.toContain(passphrase);
  expect(published.output + verified.output + published.error + verified.error).not.toContain(
    passphrase,
  );
}, 20000);

test("checkpoint CLI and native HTTP refuse historical rollback without mutating bytes or exposing state", async () => {
  const { directory, vault } = await fixture();
  const copy = vault.createVerifiedCopy(directory);
  append(vault);
  const anchor = publishCheckpoint(vault, directory);
  const before = readFileSync(copy.path).toString("hex");
  const result = await cli(
    ["verify", "--vault", copy.path, "--anchor", anchor.path],
    JSON.stringify({ passphrase }),
  );
  expect(result.code).toBe(1);
  expect(result.output).toBe("");
  expect(result.error.trim()).toBe("Operação de checkpoint recusada.");
  expect(readFileSync(copy.path).toString("hex")).toBe(before);
  expect(readdirSync(directory).some((name) => name.endsWith(".partial"))).toBe(false);

  const built = await vault.withMasterKey((vmk) =>
    buildVaultMetaForKey({
      vaultId: vault.vaultId,
      vmk,
      masterPassword: passphrase,
      osKeyring: createSystemOsKeyring(),
    }),
  );
  writeVaultMetaAtomic(vaultMetaPath(copy.path), built.meta);
  const runtime = makeNativeRuntime(copy.path, { checkpointPath: anchor.path });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => app.fetch(request),
  });
  const origin = server.url.origin;
  const app = createNativeApp({ runtime, baseUrl: origin, webOrigin: origin });
  try {
    const response = await fetch(origin + "/api/vault/unlock", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ passphrase }),
    });
    expect(response.status).toBe(400);
    expect((await (await fetch(origin + "/api/vault/status")).json()).state).toBe("locked");
    expect((await fetch(origin + "/api/setup/status")).status).toBe(423);
    expect((await fetch(origin + "/api/patients")).status).toBe(423);
    const unchanged = await openVault(copy.path, passphrase, { readonly: true });
    handles.push(unchanged);
    expect(unchanged.verify().facts).toBe(0);
  } finally {
    await server.stop(true);
    await runtime.dispose();
  }
}, 20000);
