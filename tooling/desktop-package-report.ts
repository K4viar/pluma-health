import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

// Size instrumentation for the Windows package (DESK-13): reports installer,
// win-unpacked and app.asar bytes and fails on packaging regressions that
// are invisible without listing the artifact -- production node_modules
// creeping back into the ASAR (the desktop bundles inline everything) or
// Electron locales beyond the pt-BR/en-US allowlist in electron-builder.yml.

export const ALLOWED_LOCALES = new Set(["pt-BR.pak", "en-US.pak"]);
export const DEFAULT_MAX_GROWTH_PERCENT = 15;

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

export interface DesktopPackageBaseline {
  readonly installers: readonly AsarFile[];
  readonly unpacked: { readonly bytes: number } | null;
  readonly asar: { readonly bytes: number } | null;
}

export interface DesktopPackageComparison {
  readonly installerBytes: number;
  readonly baselineInstallerBytes: number | null;
  readonly installerDeltaBytes: number | null;
  readonly installerGrowthPercent: number | null;
  readonly unpackedDeltaBytes: number | null;
  readonly unpackedGrowthPercent: number | null;
  readonly asarDeltaBytes: number | null;
  readonly asarGrowthPercent: number | null;
}

export interface DesktopPackageReportOptions {
  readonly baseline?: DesktopPackageBaseline;
  readonly maxGrowthPercent?: number;
  readonly maxInstallerBytes?: number;
  readonly maxAsarBytes?: number;
}

export interface DesktopPackageReport {
  readonly outputDirectory: string;
  readonly installers: AsarFile[];
  readonly unpacked: { readonly bytes: number; readonly topFiles: AsarFile[] } | null;
  readonly asar: { readonly bytes: number; readonly topFiles: AsarFile[] } | null;
  readonly locales: AsarFile[];
  readonly comparison?: DesktopPackageComparison;
  readonly violations: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isSizeSummary(value: unknown): value is { readonly bytes: number } | null {
  return value === null || (isRecord(value) && isNonNegativeFiniteNumber(value["bytes"]));
}

function isAsarFile(value: unknown): value is AsarFile {
  return (
    isRecord(value) &&
    typeof value["path"] === "string" &&
    isNonNegativeFiniteNumber(value["bytes"])
  );
}

/** Parse and validate a previously emitted DesktopPackageReport baseline JSON. */
export function parseDesktopPackageBaseline(raw: string): DesktopPackageBaseline {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `baseline JSON could not be parsed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (
    !isRecord(parsed) ||
    !Array.isArray(parsed["installers"]) ||
    !parsed["installers"].every(isAsarFile) ||
    !isSizeSummary(parsed["unpacked"]) ||
    !isSizeSummary(parsed["asar"])
  ) {
    throw new Error("baseline JSON must contain installers[], unpacked, and asar size fields");
  }
  return {
    installers: parsed["installers"],
    unpacked: parsed["unpacked"],
    asar: parsed["asar"],
  };
}

function growthPercent(current: number, baseline: number): number | null {
  if (baseline <= 0) return null;
  return Number((((current - baseline) / baseline) * 100).toFixed(2));
}

function checkGrowth(
  label: string,
  current: number | null,
  baseline: number | null,
  maxGrowthPercent: number,
  violations: string[],
): { delta: number | null; growth: number | null } {
  if (current === null || baseline === null) return { delta: null, growth: null };
  const delta = current - baseline;
  const rawGrowth = baseline > 0 ? ((current - baseline) / baseline) * 100 : null;
  const growth = growthPercent(current, baseline);
  if (rawGrowth !== null && rawGrowth > maxGrowthPercent) {
    violations.push(
      `${label} grew by ${growth}% (${baseline} -> ${current} bytes, +${delta} bytes), ` +
        `exceeding maxGrowthPercent (${maxGrowthPercent}%)`,
    );
  }
  return { delta, growth };
}

export function desktopPackageReport(
  outputDirectory: string,
  options?: DesktopPackageReportOptions,
): DesktopPackageReport {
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

  let comparison: DesktopPackageComparison | undefined;
  const hasRegressionControls =
    options?.baseline !== undefined ||
    options?.maxGrowthPercent !== undefined ||
    options?.maxInstallerBytes !== undefined ||
    options?.maxAsarBytes !== undefined;
  if (hasRegressionControls) {
    const installerBytes = total(installers);
    const maxGrowthPercent = options.maxGrowthPercent ?? DEFAULT_MAX_GROWTH_PERCENT;
    if (!Number.isFinite(maxGrowthPercent) || maxGrowthPercent < 0) {
      violations.push(`invalid maxGrowthPercent: ${String(maxGrowthPercent)}`);
    }
    if (
      options.maxInstallerBytes !== undefined &&
      (!Number.isSafeInteger(options.maxInstallerBytes) || options.maxInstallerBytes < 0)
    ) {
      violations.push(`invalid maxInstallerBytes: ${String(options.maxInstallerBytes)}`);
    } else if (
      options.maxInstallerBytes !== undefined &&
      installerBytes > options.maxInstallerBytes
    ) {
      violations.push(
        `installer size (${installerBytes} bytes) exceeds maxInstallerBytes ` +
          `(${options.maxInstallerBytes} bytes)`,
      );
    }
    if (
      options.maxAsarBytes !== undefined &&
      (!Number.isSafeInteger(options.maxAsarBytes) || options.maxAsarBytes < 0)
    ) {
      violations.push(`invalid maxAsarBytes: ${String(options.maxAsarBytes)}`);
    } else if (
      options.maxAsarBytes !== undefined &&
      asar !== null &&
      asar.bytes > options.maxAsarBytes
    ) {
      violations.push(
        `app.asar size (${asar.bytes} bytes) exceeds maxAsarBytes (${options.maxAsarBytes} bytes)`,
      );
    }

    const baseline = options.baseline;
    const baselineInstallerBytes = baseline ? total(baseline.installers) : null;
    const installerDiff = baseline
      ? checkGrowth(
          "installer",
          installerBytes,
          baselineInstallerBytes,
          maxGrowthPercent,
          violations,
        )
      : { delta: null, growth: null };
    const unpackedDiff = baseline
      ? checkGrowth(
          "win-unpacked",
          unpacked?.bytes ?? null,
          baseline.unpacked?.bytes ?? null,
          maxGrowthPercent,
          violations,
        )
      : { delta: null, growth: null };
    const asarDiff = baseline
      ? checkGrowth(
          "app.asar",
          asar?.bytes ?? null,
          baseline.asar?.bytes ?? null,
          maxGrowthPercent,
          violations,
        )
      : { delta: null, growth: null };
    comparison = {
      installerBytes,
      baselineInstallerBytes,
      installerDeltaBytes: installerDiff.delta,
      installerGrowthPercent: installerDiff.growth,
      unpackedDeltaBytes: unpackedDiff.delta,
      unpackedGrowthPercent: unpackedDiff.growth,
      asarDeltaBytes: asarDiff.delta,
      asarGrowthPercent: asarDiff.growth,
    };
  }

  return {
    outputDirectory: root,
    installers,
    unpacked,
    asar,
    locales,
    ...(comparison ? { comparison } : {}),
    violations,
  };
}

const mib = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(2)} MiB`;

interface CliArgs {
  readonly directory: string;
  readonly json: boolean;
  readonly baselinePath?: string;
  readonly maxGrowthPercent?: number;
  readonly maxInstallerBytes?: number;
  readonly maxAsarBytes?: number;
  readonly errors: string[];
}

function parseNumberArg(name: string, raw: string | undefined, integer: boolean, errors: string[]) {
  if (raw === undefined || raw.trim() === "") {
    errors.push(`missing value for ${name}`);
    return undefined;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || (integer && !Number.isSafeInteger(value))) {
    errors.push(`invalid value for ${name}: ${raw}`);
    return undefined;
  }
  return value;
}

function parseCliArgs(args: readonly string[]): CliArgs {
  let directory: string | undefined;
  let json = false;
  let baselinePath: string | undefined;
  let maxGrowthPercent: number | undefined;
  let maxInstallerBytes: number | undefined;
  let maxAsarBytes: number | undefined;
  const errors: string[] = [];

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--json") {
      json = true;
    } else if (arg === "--baseline") {
      const value = args[++index];
      if (!value || value.startsWith("--")) errors.push("missing value for --baseline");
      else baselinePath = value;
    } else if (arg === "--max-growth-percent") {
      maxGrowthPercent = parseNumberArg(arg, args[++index], false, errors);
    } else if (arg === "--max-installer-bytes") {
      maxInstallerBytes = parseNumberArg(arg, args[++index], true, errors);
    } else if (arg === "--max-asar-bytes") {
      maxAsarBytes = parseNumberArg(arg, args[++index], true, errors);
    } else if (arg.startsWith("--")) {
      errors.push(`unknown flag: ${arg}`);
    } else if (directory === undefined) {
      directory = arg;
    } else {
      errors.push(`unexpected positional argument: ${arg}`);
    }
  }
  return {
    directory: directory ?? "output/desktop",
    json,
    ...(baselinePath !== undefined ? { baselinePath } : {}),
    ...(maxGrowthPercent !== undefined ? { maxGrowthPercent } : {}),
    ...(maxInstallerBytes !== undefined ? { maxInstallerBytes } : {}),
    ...(maxAsarBytes !== undefined ? { maxAsarBytes } : {}),
    errors,
  };
}

if (import.meta.main) {
  const cli = parseCliArgs(process.argv.slice(2));
  const cliViolations = [...cli.errors];
  let baseline: DesktopPackageBaseline | undefined;
  if (cli.baselinePath !== undefined) {
    try {
      baseline = parseDesktopPackageBaseline(readFileSync(cli.baselinePath, "utf8"));
    } catch (error) {
      cliViolations.push(
        `failed to load baseline ${cli.baselinePath}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
  const reportOptions: DesktopPackageReportOptions = {
    ...(baseline !== undefined ? { baseline } : {}),
    ...(cli.maxGrowthPercent !== undefined ? { maxGrowthPercent: cli.maxGrowthPercent } : {}),
    ...(cli.maxInstallerBytes !== undefined ? { maxInstallerBytes: cli.maxInstallerBytes } : {}),
    ...(cli.maxAsarBytes !== undefined ? { maxAsarBytes: cli.maxAsarBytes } : {}),
  };
  const baseReport = desktopPackageReport(
    cli.directory,
    Object.keys(reportOptions).length > 0 ? reportOptions : undefined,
  );
  const report: DesktopPackageReport = {
    ...baseReport,
    violations: [...baseReport.violations, ...cliViolations],
  };
  if (cli.json) {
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
    if (report.comparison) {
      console.log(
        `comparison: installer=${report.comparison.installerBytes} bytes ` +
          `(delta=${report.comparison.installerDeltaBytes ?? "n/a"}, ` +
          `growth=${report.comparison.installerGrowthPercent ?? "n/a"}%)`,
      );
    }
    console.log(
      `locales: ${report.locales.map((locale) => locale.path).join(", ") || "none found"}`,
    );
    for (const violation of report.violations) console.error(`VIOLATION: ${violation}`);
  }
  if (report.violations.length > 0) process.exit(1);
}
