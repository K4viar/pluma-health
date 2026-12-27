import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  desktopPackageReport,
  listAsarFiles,
  parseDesktopPackageBaseline,
} from "./desktop-package-report";

function syntheticAsar(files: Record<string, number>): Buffer {
  interface Node {
    files: Record<string, Node | { size: number; offset: string }>;
  }
  const root: Node = { files: {} };
  for (const [path, size] of Object.entries(files)) {
    const parts = path.split("/");
    let node = root;
    for (const part of parts.slice(0, -1)) {
      const existing = node.files[part];
      if (existing && "files" in existing) node = existing;
      else {
        const created: Node = { files: {} };
        node.files[part] = created;
        node = created;
      }
    }
    node.files[parts.at(-1)!] = { size, offset: "0" };
  }
  const header = Buffer.from(JSON.stringify(root), "utf8");
  const padded = Buffer.alloc(Math.ceil(header.length / 4) * 4);
  header.copy(padded);
  const prefix = Buffer.alloc(16);
  prefix.writeUInt32LE(4, 0);
  prefix.writeUInt32LE(padded.length + 8, 4);
  prefix.writeUInt32LE(padded.length + 4, 8);
  prefix.writeUInt32LE(header.length, 12);
  return Buffer.concat([prefix, padded]);
}

function syntheticPackage(asarFiles: Record<string, number>, locales: string[]) {
  const root = mkdtempSync(join(tmpdir(), "pluma-package-report-"));
  const unpacked = join(root, "win-unpacked");
  mkdirSync(join(unpacked, "resources"), { recursive: true });
  mkdirSync(join(unpacked, "locales"), { recursive: true });
  writeFileSync(join(root, "Pluma Health Setup.exe"), Buffer.alloc(1234));
  writeFileSync(join(unpacked, "resources", "app.asar"), syntheticAsar(asarFiles));
  for (const locale of locales) writeFileSync(join(unpacked, "locales", locale), Buffer.alloc(10));
  return root;
}

describe("desktop package report", () => {
  test("lists ASAR files from the header", () => {
    const files = listAsarFiles(syntheticAsar({ "dist/main.js": 100, "package.json": 20 }));
    expect(files).toEqual([
      { path: "dist/main.js", bytes: 100 },
      { path: "package.json", bytes: 20 },
    ]);
  });

  test("accepts a lean package and reports sizes", () => {
    const root = syntheticPackage({ "dist/main.js": 100, "package.json": 20 }, [
      "pt-BR.pak",
      "en-US.pak",
    ]);
    try {
      const report = desktopPackageReport(root);
      expect(report.violations).toEqual([]);
      expect(report.installers).toEqual([{ path: "Pluma Health Setup.exe", bytes: 1234 }]);
      expect(report.asar?.topFiles[0]).toEqual({ path: "dist/main.js", bytes: 100 });
      expect(report.locales).toHaveLength(2);
      expect(report.unpacked?.bytes).toBeGreaterThan(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("flags duplicated node_modules (root, nested, or unpacked) and unexpected locales", () => {
    const root = syntheticPackage(
      {
        "dist/main.js": 100,
        "package.json": 20,
        "node_modules/effect/dist/Effect.js": 999,
        "dist/node_modules/nested/index.js": 50,
      },
      ["pt-BR.pak", "en-US.pak", "de.pak"],
    );
    mkdirSync(join(root, "win-unpacked", "resources", "app.asar.unpacked", "node_modules", "pkg"), {
      recursive: true,
    });
    writeFileSync(
      join(root, "win-unpacked", "resources", "app.asar.unpacked", "node_modules", "pkg", "a.js"),
      Buffer.alloc(16),
    );
    try {
      const report = desktopPackageReport(root);
      expect(report.violations).toHaveLength(3);
      expect(report.violations[0]).toContain("unexpected Electron locale: de.pak");
      expect(report.violations[1]).toContain("2 node_modules files");
      expect(report.violations[2]).toContain("app.asar.unpacked contains 1 node_modules files");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("fails closed when installer, win-unpacked, required locales, or bundle files are missing", () => {
    const emptyRoot = mkdtempSync(join(tmpdir(), "pluma-package-report-empty-"));
    try {
      const report = desktopPackageReport(emptyRoot);
      expect(report.violations).toEqual([
        "no Windows installer (.exe) found in output directory",
        "win-unpacked directory is missing from output directory",
      ]);
    } finally {
      rmSync(emptyRoot, { recursive: true, force: true });
    }

    const missingLocaleAndPkgRoot = syntheticPackage({ "dist/main.js": 100 }, ["pt-BR.pak"]);
    try {
      const report = desktopPackageReport(missingLocaleAndPkgRoot);
      expect(report.violations).toContain("required Electron locale is missing: en-US.pak");
      expect(report.violations).toContain(
        "required desktop bundle file is missing from app.asar: package.json",
      );
    } finally {
      rmSync(missingLocaleAndPkgRoot, { recursive: true, force: true });
    }
  });

  test("rejects truncated, array, or corrupt ASAR headers", () => {
    const valid = syntheticAsar({ "dist/main.js": 100 });
    expect(() => listAsarFiles(valid.subarray(0, 20))).toThrow(/exceeds archive bounds/u);
    const badPickle = Buffer.from(valid);
    badPickle.writeUInt32LE(99, 0);
    expect(() => listAsarFiles(badPickle)).toThrow(/invalid pickle header/u);
    const arrayHeader = Buffer.from("[]", "utf8");
    const padded = Buffer.alloc(4);
    arrayHeader.copy(padded);
    const prefix = Buffer.alloc(16);
    prefix.writeUInt32LE(4, 0);
    prefix.writeUInt32LE(padded.length + 8, 4);
    prefix.writeUInt32LE(padded.length + 4, 8);
    prefix.writeUInt32LE(arrayHeader.length, 12);
    expect(() => listAsarFiles(Buffer.concat([prefix, padded]))).toThrow(/not a file tree/u);
  });

  test("compares against a baseline and accepts growth within maxGrowthPercent", () => {
    const root = syntheticPackage({ "dist/main.js": 100, "package.json": 20 }, [
      "pt-BR.pak",
      "en-US.pak",
    ]);
    try {
      const current = desktopPackageReport(root);
      const baseline = {
        installers: [{ path: "prev.exe", bytes: 1100 }],
        unpacked: { bytes: Math.round(current.unpacked!.bytes * 0.9) },
        asar: { bytes: current.asar!.bytes },
      };
      const report = desktopPackageReport(root, { baseline });
      expect(report.violations).toEqual([]);
      expect(report.comparison).toMatchObject({
        installerBytes: 1234,
        baselineInstallerBytes: 1100,
        installerDeltaBytes: 134,
        asarDeltaBytes: 0,
        asarGrowthPercent: 0,
      });
      expect(report.comparison?.installerGrowthPercent).toBeGreaterThan(12);
      expect(report.comparison?.installerGrowthPercent).toBeLessThan(15);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("flags baseline growth violations and absolute byte limit violations", () => {
    const root = syntheticPackage({ "dist/main.js": 100, "package.json": 20 }, [
      "pt-BR.pak",
      "en-US.pak",
    ]);
    try {
      const current = desktopPackageReport(root);
      const report = desktopPackageReport(root, {
        baseline: {
          installers: [{ path: "prev.exe", bytes: 1000 }],
          unpacked: { bytes: Math.floor(current.unpacked!.bytes / 2) },
          asar: { bytes: Math.floor(current.asar!.bytes / 2) },
        },
        maxGrowthPercent: 15,
        maxInstallerBytes: 1200,
        maxAsarBytes: current.asar!.bytes - 1,
      });
      expect(report.violations.some((item) => item.includes("installer grew by"))).toBe(true);
      expect(report.violations.some((item) => item.includes("win-unpacked grew by"))).toBe(true);
      expect(report.violations.some((item) => item.includes("app.asar grew by"))).toBe(true);
      expect(
        report.violations.some((item) => item.includes("maxInstallerBytes (1200 bytes)")),
      ).toBe(true);
      expect(report.violations.some((item) => item.includes("maxAsarBytes"))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("rejects malformed baseline JSON via parser and CLI", () => {
    expect(() => parseDesktopPackageBaseline("{not-json")).toThrow(/could not be parsed/u);
    expect(() => parseDesktopPackageBaseline(JSON.stringify({ installers: [] }))).toThrow(
      /must contain installers/u,
    );

    const root = syntheticPackage({ "dist/main.js": 100, "package.json": 20 }, [
      "pt-BR.pak",
      "en-US.pak",
    ]);
    const badBaseline = join(root, "bad-baseline.json");
    writeFileSync(badBaseline, '{"installers": "nope"}', "utf8");
    try {
      const proc = Bun.spawnSync([
        process.execPath,
        join(import.meta.dir, "desktop-package-report.ts"),
        root,
        "--json",
        "--baseline",
        badBaseline,
      ]);
      expect(proc.exitCode).toBe(1);
      const parsed: unknown = JSON.parse(proc.stdout.toString());
      expect(parsed).toMatchObject({
        violations: expect.arrayContaining([expect.stringContaining("failed to load baseline")]),
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
