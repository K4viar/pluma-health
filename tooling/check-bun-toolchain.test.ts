import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  actionErrors,
  commandErrors,
  externalLintConfigs,
  runtimeErrors,
  toolchainErrors,
} from "./check-bun-toolchain";

const pinned = "0c5077e51419868618aeaa5fe8019c62421857d6";

const setup = (ref: string, args: string) =>
  `runs:\n  using: composite\n  steps:\n    - uses: oven-sh/setup-bun@${ref}\n      with: ${args}\n`;

test("CI resolves the action and runtime independently, including composite actions", () => {
  expect(actionErrors(setup(pinned, "{bun-version-file: .bun-version}"))).toEqual([]);
  expect(actionErrors("jobs: {x: {steps: [{uses: oven-sh/setup-bun}]}}")).toHaveLength(1);
  expect(actionErrors(setup("v2", "{bun-version-file: .bun-version}"))).toHaveLength(1);
  expect(actionErrors(setup(pinned, "{bun-version: latest}"))).toHaveLength(1);
  expect(
    actionErrors(setup(pinned, "{bun-version-file: .bun-version, bun-download-url: other}")),
  ).toHaveLength(1);
  expect(runtimeErrors("1.5.0", "1.5.0")).toEqual([]);
  expect(runtimeErrors("1.4.99", "1.4.99")).toHaveLength(1);
  expect(runtimeErrors("1.5.1", "1.5.0")).toHaveLength(1);
  expect(
    actionErrors(setup(pinned, "{bun-version-file: .bun-version, bun-version: canary}")),
  ).toHaveLength(1);
});

test("full native lint is capped even within CI shell chains", () => {
  expect(
    commandErrors("bun run lint && bun lint --no-script --threads=4 --max-warnings=0"),
  ).toEqual([]);
  expect(commandErrors("bun lint --no-script")).not.toHaveLength(0);
  expect(commandErrors("bun --bun lint --no-script src")).not.toHaveLength(0);
  expect(commandErrors("bun.exe lint --no-script src")).not.toHaveLength(0);
  expect(
    commandErrors("printf ready | bun lint --no-script --threads=4 --no-config-lookup"),
  ).not.toHaveLength(0);
  expect(commandErrors("bun lint --no-script src # --threads=4")).not.toHaveLength(0);
  expect(commandErrors("echo '# literal' && bun lint --no-script --threads=4")).toEqual([]);
  expect(commandErrors("bun lint --no-script --threads=4 --concurrency=12")).not.toHaveLength(0);
  expect(commandErrors("npx prettier --check .")).not.toHaveLength(0);
  expect(commandErrors("bun run lint:compiler")).toEqual([]);
  expect(commandErrors("(bun lint --no-script)")).not.toHaveLength(0);

  const started = performance.now();
  expect(commandErrors("bun " + "--a ".repeat(40) + "x")).toEqual([]);
  expect(performance.now() - started).toBeLessThan(100);
});

test("external config and reintroduced packages cannot silently change native rule coverage", () => {
  const parent = mkdtempSync(join(tmpdir(), "pluma-bun-contract-"));
  try {
    const root = join(parent, "repo");
    mkdirSync(root);
    expect(externalLintConfigs(root)).not.toContain(join(parent, ".oxlintrc.json"));
    writeFileSync(join(parent, ".oxlintrc.json"), "{}");
    expect(externalLintConfigs(root)).toContain(join(parent, ".oxlintrc.json"));
    writeFileSync(join(parent, "package.json"), JSON.stringify({ eslintConfig: {} }));
    expect(externalLintConfigs(root)).toContain(join(parent, "package.json"));
    writeFileSync(join(root, ".bun-version"), "1.5.0");
    writeFileSync(join(root, "bunfig.toml"), "[lint]\n[fmt]\n");
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({
        packageManager: "bun@1.5.0",
        engines: { bun: "1.5.0" },
        devDependencies: { prettier: "3" },
      }),
    );
    writeFileSync(join(root, ".prettierrc"), "{}");
    expect(toolchainErrors(root, ["package.json", ".prettierrc"])).toEqual(
      expect.arrayContaining([
        "package.json: retired dependency: prettier",
        ".prettierrc: unexpected formatter/linter config",
      ]),
    );
  } finally {
    rmSync(parent, { force: true, recursive: true });
  }
});

test("real capped native lint still enforces the configured type-aware rule and zero warnings", () => {
  const root = mkdtempSync(join(tmpdir(), "pluma-bun-rule-"));
  try {
    writeFileSync(
      join(root, "bunfig.toml"),
      readFileSync(join(import.meta.dir, "..", "bunfig.toml")),
    );
    writeFileSync(
      join(root, "tsconfig.json"),
      '{"compilerOptions":{"strict":true},"include":["*.ts"]}',
    );
    writeFileSync(
      join(root, "probe.ts"),
      "export function label(value: { amount: number }): string { debugger; return String(value); }",
    );
    const result = Bun.spawnSync(
      [process.execPath, "lint", "--no-script", "--threads=4", "--max-warnings=0", "probe.ts"],
      { cwd: root },
    );
    expect(result.exitCode).toBe(1);
    const diagnostics = result.stdout.toString() + result.stderr.toString();
    expect(diagnostics).toContain("@typescript-eslint/no-base-to-string");
    expect(diagnostics).toContain("no-debugger");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
