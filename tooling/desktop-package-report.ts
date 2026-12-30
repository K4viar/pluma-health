import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

// Size instrumentation for the Windows package (DESK-13): reports installer,
// win-unpacked and app.asar bytes and fails on packaging regressions that
// are invisible without listing the artifact -- production node_modules
// creeping back into the ASAR (the desktop bundles inline everything) or
// Electron locales beyond the pt-BR/en-US allowlist in electron-builder.yml.

export const ALLOWED_LOCALES = new Set(["pt-BR.pak", "en-US.pak"]);

interface AsarEntry {
  readonly size?: number;
  readonly files?: Record<string, AsarEntry>;
}

export interface AsarFile {
  readonly path: string;
  readonly bytes: number;
}

function isAsarEntry(value: unknown): value is AsarEntry {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const entry = value as { size?: unknown; files?: unknown };
  if (entry.size !== undefined && typeof entry.size !== "number") return false;
  if (entry.files === undefined) return true;
  if (typeof entry.files !== "object" || entry.files === null || Array.isArray(entry.files)) {
    return false;
  }
  return Object.values(entry.files).every(isAsarEntry);
}

/** Parse the JSON header of an ASAR archive and list its files. */
export function listAsarFiles(bytes: Buffer): AsarFile[] {
  if (bytes.length < 16) throw new Error("ASAR file is too small to contain a header");
  if (bytes.readUInt32LE(0) !== 4) throw new Error("ASAR file has an invalid pickle header");
  const headerStringSize = bytes.readUInt32LE(12);
  if (headerStringSize === 0 || 16 + headerStringSize > bytes.length) {
    throw new Error("ASAR header length exceeds archive bounds");
  }
  const parsed: unknown = JSON.parse(bytes.toString("utf8", 16, 16 + headerStringSize));
  if (!isAsarEntry(parsed) || !parsed.files) throw new Error("ASAR header is not a file tree");
  const header = parsed;
  const files: AsarFile[] = [];
  const visit = (entry: AsarEntry, prefix: string) => {
    for (const [name, child] of Object.entries(entry.files ?? {})) {
      const path = prefix ? `${prefix}/${name}` : name;
      if (child.files) visit(child, path);
      else files.push({ path, bytes: child.size ?? 0 });
    }
  };
  visit(header, "");
  return files;
}

function directoryFiles(root: string): AsarFile[] {
  const files: AsarFile[] = [];
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile()) {
        files.push({
          path: relative(root, path).split(sep).join("/"),
          bytes: statSync(path).size,
        });
      }
    }
  };
  visit(root);
  return files;
}

const total = (files: readonly AsarFile[]) => files.reduce((sum, file) => sum + file.bytes, 0);
const top = (files: readonly AsarFile[], count: number) =>
  files.toSorted((a, b) => b.bytes - a.bytes).slice(0, count);

export interface DesktopPackageReport {
  readonly outputDirectory: string;
  readonly installers: AsarFile[];
  readonly unpacked: { readonly bytes: number; readonly topFiles: AsarFile[] } | null;
  readonly asar: { readonly bytes: number; readonly topFiles: AsarFile[] } | null;
  readonly locales: AsarFile[];
  readonly violations: string[];
}

export function desktopPackageReport(outputDirectory: string): DesktopPackageReport {
  const root = resolve(outputDirectory);
  const violations: string[] = [];
  const installers = existsSync(root)
    ? readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(".exe"))
        .map((entry) => ({ path: entry.name, bytes: statSync(join(root, entry.name)).size }))
    : [];
  if (installers.length === 0) {
    violations.push("no Windows installer (.exe) found in output directory");
  }

  const unpackedRoot = join(root, "win-unpacked");
  let unpacked: DesktopPackageReport["unpacked"] = null;
  let asar: DesktopPackageReport["asar"] = null;
  let locales: AsarFile[] = [];
  if (!existsSync(unpackedRoot)) {
    violations.push("win-unpacked directory is missing from output directory");
  } else {
    const unpackedFiles = directoryFiles(unpackedRoot);
    unpacked = { bytes: total(unpackedFiles), topFiles: top(unpackedFiles, 30) };
    locales = unpackedFiles.filter((file) => file.path.startsWith("locales/"));
    const presentLocales = new Set<string>();
    for (const locale of locales) {
      const name = locale.path.slice("locales/".length);
      presentLocales.add(name);
      if (!ALLOWED_LOCALES.has(name)) violations.push(`unexpected Electron locale: ${name}`);
    }
    for (const required of ALLOWED_LOCALES) {
      if (!presentLocales.has(required)) {
        violations.push(`required Electron locale is missing: ${required}`);
      }
    }
    const asarPath = join(unpackedRoot, "resources", "app.asar");
    if (!existsSync(asarPath)) {
      violations.push("resources/app.asar is missing from win-unpacked");
    } else {
      const asarBytes = readFileSync(asarPath);
      const asarFiles = listAsarFiles(asarBytes);
      asar = { bytes: asarBytes.length, topFiles: top(asarFiles, 30) };
      const asarPaths = new Set(asarFiles.map((file) => file.path));
      for (const required of ["dist/main.js", "package.json"]) {
        if (!asarPaths.has(required)) {
          violations.push(`required desktop bundle file is missing from app.asar: ${required}`);
        }
      }
      const duplicated = asarFiles.filter(
        (file) =>
          file.path === "node_modules" ||
          file.path.startsWith("node_modules/") ||
          file.path.includes("/node_modules/"),
      );
      if (duplicated.length > 0) {
        violations.push(
          `app.asar contains ${duplicated.length} node_modules files ` +
            `(${total(duplicated)} bytes); desktop bundles already inline dependencies`,
        );
      }
    }
    const unpackedAsarModules = unpackedFiles.filter(
      (file) =>
        file.path.startsWith("resources/app.asar.unpacked/") &&
        file.path.includes("/node_modules/"),
    );
    if (unpackedAsarModules.length > 0) {
      violations.push(
        `resources/app.asar.unpacked contains ${unpackedAsarModules.length} node_modules files ` +
          `(${total(unpackedAsarModules)} bytes); desktop bundles already inline dependencies`,
      );
    }
  }

  return {
    outputDirectory: root,
    installers,
    unpacked,
    asar,
    locales,
    violations,
  };
}

const mib = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(2)} MiB`;

if (import.meta.main) {
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  const directory = args.find((arg) => !arg.startsWith("--")) ?? "output/desktop";
  const report = desktopPackageReport(directory);
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const installer of report.installers) {
      console.log(
        `installer ${installer.path}: ${installer.bytes} bytes (${mib(installer.bytes)})`,
      );
    }
    if (report.unpacked) {
      console.log(`win-unpacked: ${report.unpacked.bytes} bytes (${mib(report.unpacked.bytes)})`);
      for (const file of report.unpacked.topFiles) console.log(`  ${file.bytes}\t${file.path}`);
    }
    if (report.asar) {
      console.log(`app.asar: ${report.asar.bytes} bytes (${mib(report.asar.bytes)})`);
      for (const file of report.asar.topFiles) console.log(`  ${file.bytes}\t${file.path}`);
    }
    console.log(
      `locales: ${report.locales.map((locale) => locale.path).join(", ") || "none found"}`,
    );
    for (const violation of report.violations) console.error(`VIOLATION: ${violation}`);
  }
  if (report.violations.length > 0) process.exit(1);
}
