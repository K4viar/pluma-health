import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createVault, openVault, publishCheckpoint } from "@pluma/vault-store";
import type { Vault } from "@pluma/vault-store";
import { spawnSync } from "node:child_process";

const directories: string[] = [];
const handles: Vault[] = [];
const passphrase = "SYNTHETIC_SNAPSHOT_CLI_RECOVERY_93f2";
const root = resolve(import.meta.dir, "../../..");

afterEach(() => {
  for (const vault of handles.splice(0)) vault.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "pluma-snapshot-cli-"));
  directories.push(directory);
  const path = join(directory, "clinic.plumavault");
  const local = join(directory, "local");
  const transport = join(directory, "transport");
  mkdirSync(local);
  mkdirSync(transport);
  const vault = await createVault(path, passphrase);
  handles.push(vault);
  vault.replaceSystemState(1, { sentinel: "SYNTHETIC_ENCRYPTED_IDENTITY_8d49" });
  return { directory, path, local, transport, vault };
}

async function cli(args: string[], input = JSON.stringify({ passphrase })) {
  const child = Bun.spawn([process.execPath, resolve(root, "tooling/vault-snapshot.ts"), ...args], {
    cwd: root,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    timeout: 15000,
  });
  await child.stdin.write(input);
  await child.stdin.end();
  const [code, output, error] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, output, error };
}

test("snapshot CLI captures read-only, restores independently with stdin recovery and never replaces an existing vault", async () => {
  const { directory, path, local, transport, vault } = await fixture();
  const created = await cli([
    "create",
    "--vault",
    path,
    "--local-directory",
    local,
    "--directory",
    transport,
  ]);
  expect(created.code).toBe(0);
  expect(created.error).toBe("");
  const receipt = JSON.parse(created.output);
  expect(receipt.sha256).toMatch(/^[a-f0-9]{64}$/u);
  const before = readFileSync(receipt.path).toString("hex");
  const target = join(directory, "restored.plumavault");
  const anchor = publishCheckpoint(vault, directory);
  const restored = await cli([
    "restore",
    "--snapshot",
    receipt.path,
    "--destination",
    target,
    "--sha256",
    receipt.sha256,
    "--anchor",
    anchor.path,
  ]);
  expect(restored.code).toBe(0);
  expect(restored.error).toBe("");
  expect(JSON.parse(restored.output).sourceSha256).toBe(receipt.sha256);
  const opened = await openVault(target, passphrase);
  handles.push(opened);
  expect(opened.readSystemState()).toEqual(vault.readSystemState());
  expect(opened.verify()).toEqual(vault.verify());
  expect(readFileSync(receipt.path).toString("hex")).toBe(before);
  expect(created.output + restored.output).not.toContain(passphrase);
  expect(readdirSync(local)).toEqual([]);

  const beforeState = vault.readSystemState();
  const overwrite = await cli(["restore", "--snapshot", receipt.path, "--destination", path]);
  expect(overwrite.code).toBe(1);
  expect(overwrite.output).toBe("");
  expect(vault.readSystemState()).toEqual(beforeState);
  expect(existsSync(receipt.path)).toBe(true);
}, 20000);

test("snapshot CLI refuses wrong secrets, malformed/ambiguous arguments and non-regular sources without blocking", async () => {
  const { directory, path, local, transport } = await fixture();
  const args = ["create", "--vault", path, "--local-directory", local, "--directory", transport];
  const pipeSource = join(directory, "pipe.plumavault");
  const refusedTarget = join(directory, "refused-pipe.plumavault");
  if (process.platform === "win32") mkdirSync(pipeSource);
  else expect(spawnSync("mkfifo", [pipeSource]).status).toBe(0);

  const cases: [string[], string][] = [
    [args, JSON.stringify({ passphrase: "WRONG_SYNTHETIC_SECRET_9320" })],
    [args, "SYNTHETIC_STDIN_SECRET_".repeat(600)],
    [args, "not-json"],
    [args, JSON.stringify({ passphrase, extra: "secret" })],
    [[...args, "--vault", path], JSON.stringify({ passphrase })],
    [[...args, "--passphrase", passphrase], JSON.stringify({ passphrase })],
    [
      [...args, "--destination", join(directory, "unexpected.plumavault")],
      JSON.stringify({ passphrase }),
    ],
    [
      [
        "restore",
        "--snapshot",
        path,
        "--destination",
        join(directory, "refused.plumavault"),
        "--anchor",
        join(directory, "missing.plumacheckpoint"),
      ],
      JSON.stringify({ passphrase }),
    ],
    [
      ["restore", "--snapshot", pipeSource, "--destination", refusedTarget],
      JSON.stringify({ passphrase }),
    ],
  ];
  await Promise.all(
    cases.map(async ([command, input]) => {
      const result = await cli(command, input);
      expect(result.code).toBe(1);
      expect(result.output).toBe("");
      expect(result.error.trim()).toBe("Operação de snapshot recusada.");
      expect(result.error).not.toContain("SYNTHETIC");
    }),
  );
  expect(existsSync(refusedTarget)).toBe(false);
  expect(readdirSync(directory).some((name) => name.startsWith(".restore-"))).toBe(false);
  expect(readdirSync(transport)).toEqual([]);
  expect(readdirSync(local)).toEqual([]);
}, 20000);
