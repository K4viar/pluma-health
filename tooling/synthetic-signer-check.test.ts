import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { runSyntheticSignerCheck } from "./synthetic-signer-check";

describe("synthetic signer regression check", () => {
  test("verifies synthetic PAdES and SERPRO detached identities and negative gates", async () => {
    const report = await runSyntheticSignerCheck();
    expect(report.passed).toBe(true);
    expect(report.nonProductionSynthetic).toBe(true);
    expect(report.signerCpfMatch).toBe(true);
    expect(report.signerSubject).toContain("Synthetic Pluma PAdES Test Physician");
    expect(report.sha256Sample).toMatch(/^[a-f0-9]{64}$/u);
    expect(report.checks.map((check) => check.name)).toEqual([
      "pades-pbad-ad-rb",
      "pades-etsi-ad-rb",
      "serpro-detached-ad-rb",
      "negative-tamper-1bit",
      "negative-wrong-cpf",
      "negative-revoked-crl",
      "negative-incremental-trailing-bytes",
    ]);
    expect(report.checks.every((check) => check.passed)).toBe(true);
  });

  test("CLI --json emits a passing synthetic report", () => {
    const proc = Bun.spawnSync([
      process.execPath,
      join(import.meta.dir, "synthetic-signer-check.ts"),
      "--json",
    ]);
    expect(proc.exitCode).toBe(0);
    const parsed: unknown = JSON.parse(proc.stdout.toString());
    expect(parsed).toMatchObject({
      passed: true,
      nonProductionSynthetic: true,
      signerCpfMatch: true,
    });
  });
});
