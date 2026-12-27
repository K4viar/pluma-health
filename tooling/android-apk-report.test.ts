import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { androidApkReport, parseAndroidApkBaseline } from "./android-apk-report";

function withTempDir(run: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "pluma-apk-report-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("android APK report", () => {
  test("computes size and SHA-256 and validates expected hash and version", () => {
    withTempDir((dir) => {
      const apkPath = join(dir, "Pluma-Health-0.0.5-alpha-android.apk");
      const bytes = Buffer.from("PK\x03\x04synthetic-apk-payload", "binary");
      writeFileSync(apkPath, bytes);
      const expectedSha256 = createHash("sha256").update(bytes).digest("hex");

      const ok = androidApkReport(apkPath, {
        expectedSha256,
        expectedVersion: "v0.0.5-alpha",
      });
      expect(ok.violations).toEqual([]);
      expect(ok.sizeBytes).toBe(bytes.length);
      expect(ok.sha256).toBe(expectedSha256);

      const mismatch = androidApkReport(apkPath, {
        expectedSha256: "0".repeat(64),
        expectedVersion: "0.0.6-alpha",
      });
      expect(mismatch.violations).toHaveLength(2);
      expect(mismatch.violations[0]).toContain("SHA-256 mismatch");
      expect(mismatch.violations[1]).toContain("does not match expected version");

      const prefixPath = join(dir, "Pluma-Health-0.0.5-alpha.1-android.apk");
      writeFileSync(prefixPath, bytes);
      const prefixMismatch = androidApkReport(prefixPath, {
        expectedVersion: "0.0.5-alpha",
      });
      expect(prefixMismatch.violations).toHaveLength(1);
      expect(prefixMismatch.violations[0]).toContain("does not match expected version");
    });
  });

  test("rejects missing and empty APK files", () => {
    withTempDir((dir) => {
      const missing = androidApkReport(join(dir, "absent.apk"));
      expect(missing.violations[0]).toContain("does not exist");
      expect(missing.sizeBytes).toBe(0);

      const emptyPath = join(dir, "empty.apk");
      writeFileSync(emptyPath, Buffer.alloc(0));
      const empty = androidApkReport(emptyPath);
      expect(empty.violations).toContain("APK file is empty (0 bytes)");
    });
  });

  test("checks baseline growth percentage and absolute maxBytes", () => {
    withTempDir((dir) => {
      const apkPath = join(dir, "Pluma-Health-0.0.5-alpha-android.apk");
      writeFileSync(apkPath, Buffer.alloc(1150, 1));

      const pass = androidApkReport(apkPath, {
        baseline: { sizeBytes: 1000 },
        maxGrowthPercent: 15,
        maxBytes: 1150,
      });
      expect(pass.violations).toEqual([]);
      expect(pass.comparison).toEqual({
        baselineSizeBytes: 1000,
        deltaBytes: 150,
        growthPercent: 15,
      });

      const fail = androidApkReport(apkPath, {
        baseline: { sizeBytes: 900 },
        maxBytes: 1100,
      });
      expect(fail.violations.some((item) => item.includes("APK grew by"))).toBe(true);
      expect(fail.violations.some((item) => item.includes("maxBytes (1100 bytes)"))).toBe(true);
    });
  });

  test("supports --json, --out, --baseline, and rejects malformed baseline JSON via CLI", () => {
    withTempDir((dir) => {
      const apkPath = join(dir, "Pluma-Health-0.0.5-alpha-android.apk");
      const baselinePath = join(dir, "baseline.json");
      const outPath = join(dir, "nested", "apk-report.json");
      writeFileSync(apkPath, Buffer.alloc(1024, 2));
      writeFileSync(baselinePath, JSON.stringify({ sizeBytes: 1000 }), "utf8");

      const okProc = Bun.spawnSync([
        process.execPath,
        join(import.meta.dir, "android-apk-report.ts"),
        apkPath,
        "--json",
        "--out",
        outPath,
        "--baseline",
        baselinePath,
        "--max-growth-percent",
        "10",
        "--max-bytes",
        "2048",
      ]);
      expect(okProc.exitCode).toBe(0);
      const written: unknown = JSON.parse(readFileSync(outPath, "utf8"));
      expect(written).toMatchObject({
        sizeBytes: 1024,
        sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
        violations: [],
      });

      expect(() => parseAndroidApkBaseline('{"sizeBytes": -1}')).toThrow(/non-negative integer/u);

      writeFileSync(baselinePath, '{"sizeBytes": "bad"}', "utf8");
      const badProc = Bun.spawnSync([
        process.execPath,
        join(import.meta.dir, "android-apk-report.ts"),
        apkPath,
        "--json",
        "--baseline",
        baselinePath,
      ]);
      expect(badProc.exitCode).toBe(1);
      const failed: unknown = JSON.parse(badProc.stdout.toString());
      expect(failed).toMatchObject({
        violations: expect.arrayContaining([expect.stringContaining("failed to load baseline")]),
      });
    });
  });
});
