import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, readdirSync, readFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { Schema } from "effect";

test("compiled transport boots without runtime executables, packages or dotenv autoload", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pluma-health-native-proof-"));
  const executable = join(
    dir,
    process.platform === "win32" ? "transport-proof.exe" : "transport-proof",
  );
  let child: Bun.Subprocess<"pipe", "pipe", "pipe"> | undefined;
  try {
    const build = Bun.spawn(
      [
        process.execPath,
        "build",
        "--compile",
        "--no-compile-autoload-dotenv",
        "--no-compile-autoload-bunfig",
        "--reject-unresolved",
        resolve("apps/server/bun-test/fixtures/transport.ts"),
        "--outfile",
        executable,
      ],
      { stdout: "pipe", stderr: "pipe", timeout: 30000 },
    );
    const buildError = new Response(build.stderr).text();
    expect(await build.exited).toBe(0);
    expect(await buildError).not.toContain("error:");
    expect(readdirSync(dir)).toEqual([
      process.platform === "win32" ? "transport-proof.exe" : "transport-proof",
    ]);
    writeFileSync(join(dir, ".env"), "PLUMA_TRANSPORT_DOTENV_SENTINEL=must-not-load\n");
    child = Bun.spawn([executable], {
      cwd: dir,
      env: { PATH: "", SystemRoot: process.env.SystemRoot ?? "", TEMP: dir, TMP: dir },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15000,
    });
    let output = "";
    for await (const chunk of child.stdout.values({ preventCancel: true })) {
      output += new TextDecoder().decode(chunk);
      if (output.length > 4096) throw new Error("Unexpected executable output");
      if (output.includes("\n")) break;
    }
    if (!output.includes("\n")) throw new Error("Executable exited before readiness");
    const ready = Schema.decodeUnknownSync(
      Schema.fromJsonString(Schema.Struct({ url: Schema.String })),
    )(output.split("\n")[0]);
    expect(new URL(ready.url).hostname).toBe("127.0.0.1");
    const response = await fetch(ready.url + "/healthz");
    expect(await response.json()).toEqual({
      fixture: "transport-only",
      runtime: "bun",
      version: Bun.version,
      loadedDotenv: false,
    });
    expect((await fetch(ready.url + "/api/patients")).status).toBe(404);
    await child.stdin.write("stop\n");
    await child.stdin.end();
    expect(await child.exited).toBe(0);
    expect(await new Response(child.stderr).text()).toBe("");
    await expect(fetch(ready.url)).rejects.toThrow();
    recordArtifactProof(executable);
  } finally {
    child?.kill();
    if (child) await child.exited;
    rmSync(dir, { recursive: true, force: true });
  }
}, 60000);
function recordArtifactProof(executable: string): void {
  const bytes = readFileSync(executable);
  const directory = resolve("output/migration");
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, "transport-proof.json"),
    JSON.stringify(
      {
        scope: "transport-only, not a clinical application or final release",
        bunVersion: Bun.version,
        platform: process.platform,
        architecture: process.arch,
        artifactSha256: createHash("sha256").update(bytes).digest("hex"),
        artifactBytes: bytes.length,
        emptyRuntimePath: true,
        externalPackages: false,
        dotenvAutoload: false,
        clinicalRoutes: false,
        sourceSha256: createHash("sha256")
          .update(readFileSync(resolve("apps/server/src/bun-listener.ts")))
          .update(readFileSync(resolve("apps/server/bun-test/fixtures/transport.ts")))
          .digest("hex"),
      },
      null,
      2,
    ) + "\n",
  );
}
