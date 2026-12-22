import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { desktopPackageReport, listAsarFiles } from "./desktop-package-report";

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

  test("flags duplicated node_modules and extra locales", () => {
    const root = syntheticPackage(
      { "dist/main.js": 100, "node_modules/effect/dist/Effect.js": 999 },
      ["pt-BR.pak", "de.pak"],
    );
    try {
      const report = desktopPackageReport(root);
      expect(report.violations).toHaveLength(2);
      expect(report.violations[0]).toContain("unexpected Electron locale: de.pak");
      expect(report.violations[1]).toContain("node_modules");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
