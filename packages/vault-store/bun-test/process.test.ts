import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createVault, openVault } from "../src/index";
import { command, passphrase, reducer, sentinels } from "./helpers";
import { fileURLToPath } from "node:url";
import { Schema } from "effect";

function environment(directory: string) {
  return { SystemRoot: process.env.SystemRoot ?? "", TEMP: directory, TMP: directory, PATH: "" };
}
function helper(name: string) {
  return fileURLToPath(new URL(`./fixtures/${name}.ts`, import.meta.url));
}

test("forced process termination preserves acknowledged WAL commits without plaintext logs", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pluma-health-vault-crash-"));
  const path = join(directory, "crash.plumavault");
  const child = Bun.spawn([process.execPath, helper("crash"), path], {
    env: environment(directory),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    timeout: 20000,
  });
  try {
    let output = "";
    for await (const chunk of child.stdout.values({ preventCancel: true })) {
      output += new TextDecoder().decode(chunk);
      if (output.includes("\n")) break;
    }
    const committed = Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Struct({
          result: Schema.Struct({ streamId: Schema.String }),
          facts: Schema.Int,
        }),
      ),
    )(output.trim());
    expect(committed.facts).toBe(1);
    expect(existsSync(path + "-wal")).toBe(true);
    for (const sentinel of sentinels) {
      expect(output.includes(sentinel)).toBe(false);
      expect(readFileSync(path + "-wal").includes(Buffer.from(sentinel))).toBe(false);
    }
    child.kill("SIGKILL");
    expect(await child.exited).not.toBe(0);
    const recovered = await openVault(path, passphrase);
    try {
      expect(recovered.verify().facts).toBe(1);
      expect(recovered.readStream(committed.result.streamId)).toHaveLength(1);
      expect(recovered.readProjection(committed.result.streamId)?.lookups[0]?.value).toBe(
        sentinels[1],
      );
      const input = command({
        payload: { fullName: "After crash", cpf: "01234567890", note: "synthetic" },
      });
      recovered.append(input, reducer);
      expect(recovered.verify().facts).toBe(2);
    } finally {
      recovered.close();
    }
    const errors = await new Response(child.stderr).text();
    for (const sentinel of sentinels) expect(errors.includes(sentinel)).toBe(false);
  } finally {
    child.kill();
    await child.exited;
    rmSync(directory, { recursive: true, force: true });
  }
}, 30000);

for (const duplicateRequest of [true, false]) {
  test(`two native processes serialize ${duplicateRequest ? "the same request" : "conflicting unique claims"}`, async () => {
    const directory = mkdtempSync(join(tmpdir(), "pluma-health-vault-concurrent-"));
    const path = join(directory, "concurrent.plumavault");
    const children: Bun.Subprocess<"pipe", "pipe", "pipe">[] = [];
    try {
      const vault = await createVault(path, passphrase);
      vault.close();
      const first = command();
      const inputs = [first, duplicateRequest ? first : command()];
      await Promise.all(
        inputs.map(async (input) => {
          const child = Bun.spawn([process.execPath, helper("append"), path], {
            env: environment(directory),
            stdin: "pipe",
            stdout: "pipe",
            stderr: "pipe",
            timeout: 20000,
          });
          children.push(child);
          await child.stdin.write(JSON.stringify(input));
          await child.stdin.end();
        }),
      );
      const codes = await Promise.all(children.map((child) => child.exited));
      expect(codes.toSorted((a, b) => a - b)).toEqual(duplicateRequest ? [0, 0] : [0, 2]);
      const outputs = await Promise.all(children.map((child) => new Response(child.stdout).json()));
      if (duplicateRequest) expect(outputs[0]).toEqual(outputs[1]);
      const reopened = await openVault(path, passphrase);
      try {
        expect(reopened.verify().facts).toBe(1);
        expect(reopened.verify().scopes).toBe(1);
        expect(reopened.findExact("cpf/v1", sentinels[1])).toHaveLength(1);
      } finally {
        reopened.close();
      }
    } finally {
      for (const child of children) child.kill();
      await Promise.all(children.map((child) => child.exited));
      rmSync(directory, { recursive: true, force: true });
    }
  }, 30000);
}
