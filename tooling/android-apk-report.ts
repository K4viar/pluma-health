import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, resolve } from "node:path";

const DEFAULT_ANDROID_MAX_GROWTH_PERCENT = 15;
const HASH_CHUNK_BYTES = 1024 * 1024;
const SHA256_HEX = /^[a-f0-9]{64}$/iu;

export interface AndroidApkBaseline {
  readonly sizeBytes: number;
}

interface AndroidApkComparison {
  readonly baselineSizeBytes: number;
  readonly deltaBytes: number;
  readonly growthPercent: number | null;
}

export interface AndroidApkReportOptions {
  readonly expectedSha256?: string;
  readonly expectedVersion?: string;
  readonly baseline?: AndroidApkBaseline;
  readonly maxGrowthPercent?: number;
  readonly maxBytes?: number;
}

export interface AndroidApkReport {
  readonly apkPath: string;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly comparison?: AndroidApkComparison;
  readonly violations: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function sha256File(path: string): string {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
  const fd = openSync(path, "r");
  try {
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

/** Parse and validate an Android APK baseline JSON file containing sizeBytes. */
export function parseAndroidApkBaseline(raw: string): AndroidApkBaseline {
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
    typeof parsed["sizeBytes"] !== "number" ||
    !Number.isSafeInteger(parsed["sizeBytes"]) ||
    parsed["sizeBytes"] < 0
  ) {
    throw new Error("baseline JSON must contain a non-negative integer sizeBytes field");
  }
  return { sizeBytes: parsed["sizeBytes"] };
}

export function androidApkReport(
  apkPath: string,
  options?: AndroidApkReportOptions,
): AndroidApkReport {
  const resolved = resolve(apkPath);
  const fileName = basename(resolved);
  const violations: string[] = [];

  if (!existsSync(resolved)) {
    violations.push(`APK file does not exist: ${resolved}`);
    return { apkPath: resolved, fileName, sizeBytes: 0, sha256: "", violations };
  }
  const stats = statSync(resolved);
  if (!stats.isFile()) {
    violations.push(`APK path is not a regular file: ${resolved}`);
    return { apkPath: resolved, fileName, sizeBytes: 0, sha256: "", violations };
  }

  const sizeBytes = stats.size;
  const sha256 = sha256File(resolved);
  if (sizeBytes === 0) {
    violations.push("APK file is empty (0 bytes)");
  }

  if (options?.expectedSha256 !== undefined) {
    const expected = options.expectedSha256.trim().toLowerCase();
    if (!SHA256_HEX.test(expected)) {
      violations.push(`invalid expectedSha256 format: ${options.expectedSha256}`);
    } else if (sha256 !== expected) {
      violations.push(`APK SHA-256 mismatch: expected ${expected}, got ${sha256}`);
    }
  }

  if (options?.expectedVersion !== undefined) {
    const normalized = options.expectedVersion.trim().replace(/^v/u, "");
    const versionPattern = new RegExp(
      `(?:^|[-_])v?${escapeRegExp(normalized)}(?:[-_]|\\.apk$|$)`,
      "u",
    );
    if (!normalized || !versionPattern.test(fileName)) {
      violations.push(
        `APK filename "${fileName}" does not match expected version "${options.expectedVersion}"`,
      );
    }
  }

  if (
    options?.maxBytes !== undefined &&
    (!Number.isSafeInteger(options.maxBytes) || options.maxBytes < 0)
  ) {
    violations.push(`invalid maxBytes: ${String(options.maxBytes)}`);
  } else if (options?.maxBytes !== undefined && sizeBytes > options.maxBytes) {
    violations.push(`APK size (${sizeBytes} bytes) exceeds maxBytes (${options.maxBytes} bytes)`);
  }

  let comparison: AndroidApkComparison | undefined;
  if (options?.baseline !== undefined) {
    const baselineSizeBytes = options.baseline.sizeBytes;
    const maxGrowthPercent = options.maxGrowthPercent ?? DEFAULT_ANDROID_MAX_GROWTH_PERCENT;
    if (!Number.isFinite(maxGrowthPercent) || maxGrowthPercent < 0) {
      violations.push(`invalid maxGrowthPercent: ${String(maxGrowthPercent)}`);
    }
    const deltaBytes = sizeBytes - baselineSizeBytes;
    const rawGrowth =
      baselineSizeBytes > 0 ? ((sizeBytes - baselineSizeBytes) / baselineSizeBytes) * 100 : null;
    const growthPercent = rawGrowth !== null ? Number(rawGrowth.toFixed(2)) : null;
    if (rawGrowth !== null && rawGrowth > maxGrowthPercent) {
      violations.push(
        `APK grew by ${growthPercent}% (${baselineSizeBytes} -> ${sizeBytes} bytes, +${deltaBytes} bytes), ` +
          `exceeding maxGrowthPercent (${maxGrowthPercent}%)`,
      );
    }
    comparison = { baselineSizeBytes, deltaBytes, growthPercent };
  }

  return {
    apkPath: resolved,
    fileName,
    sizeBytes,
    sha256,
    ...(comparison ? { comparison } : {}),
    violations,
  };
}

interface CliArgs {
  readonly apkPath?: string;
  readonly json: boolean;
  readonly outPath?: string;
  readonly baselinePath?: string;
  readonly maxGrowthPercent?: number;
  readonly maxBytes?: number;
  readonly expectedSha256?: string;
  readonly expectedVersion?: string;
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
  let apkPath: string | undefined;
  let json = false;
  let outPath: string | undefined;
  let baselinePath: string | undefined;
  let maxGrowthPercent: number | undefined;
  let maxBytes: number | undefined;
  let expectedSha256: string | undefined;
  let expectedVersion: string | undefined;
  const errors: string[] = [];

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--json") {
      json = true;
    } else if (arg === "--out") {
      const value = args[++index];
      if (!value || value.startsWith("--")) errors.push("missing value for --out");
      else outPath = value;
    } else if (arg === "--baseline") {
      const value = args[++index];
      if (!value || value.startsWith("--")) errors.push("missing value for --baseline");
      else baselinePath = value;
    } else if (arg === "--max-growth-percent") {
      maxGrowthPercent = parseNumberArg(arg, args[++index], false, errors);
    } else if (arg === "--max-bytes") {
      maxBytes = parseNumberArg(arg, args[++index], true, errors);
    } else if (arg === "--expected-sha256") {
      const value = args[++index];
      if (!value || value.startsWith("--")) errors.push("missing value for --expected-sha256");
      else expectedSha256 = value;
    } else if (arg === "--expected-version") {
      const value = args[++index];
      if (!value || value.startsWith("--")) errors.push("missing value for --expected-version");
      else expectedVersion = value;
    } else if (arg.startsWith("--")) {
      errors.push(`unknown flag: ${arg}`);
    } else if (apkPath === undefined) {
      apkPath = arg;
    } else {
      errors.push(`unexpected positional argument: ${arg}`);
    }
  }
  if (!apkPath) errors.push("missing required <apkPath> argument");
  return {
    ...(apkPath !== undefined ? { apkPath } : {}),
    json,
    ...(outPath !== undefined ? { outPath } : {}),
    ...(baselinePath !== undefined ? { baselinePath } : {}),
    ...(maxGrowthPercent !== undefined ? { maxGrowthPercent } : {}),
    ...(maxBytes !== undefined ? { maxBytes } : {}),
    ...(expectedSha256 !== undefined ? { expectedSha256 } : {}),
    ...(expectedVersion !== undefined ? { expectedVersion } : {}),
    errors,
  };
}

if (import.meta.main) {
  const cli = parseCliArgs(process.argv.slice(2));
  const cliViolations = [...cli.errors];
  let baseline: AndroidApkBaseline | undefined;
  if (cli.baselinePath !== undefined) {
    try {
      baseline = parseAndroidApkBaseline(readFileSync(cli.baselinePath, "utf8"));
    } catch (error) {
      cliViolations.push(
        `failed to load baseline ${cli.baselinePath}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
  const reportOptions: AndroidApkReportOptions = {
    ...(baseline !== undefined ? { baseline } : {}),
    ...(cli.maxGrowthPercent !== undefined ? { maxGrowthPercent: cli.maxGrowthPercent } : {}),
    ...(cli.maxBytes !== undefined ? { maxBytes: cli.maxBytes } : {}),
    ...(cli.expectedSha256 !== undefined ? { expectedSha256: cli.expectedSha256 } : {}),
    ...(cli.expectedVersion !== undefined ? { expectedVersion: cli.expectedVersion } : {}),
  };
  const baseReport = cli.apkPath
    ? androidApkReport(cli.apkPath, reportOptions)
    : { apkPath: "", fileName: "", sizeBytes: 0, sha256: "", violations: [] };
  const report: AndroidApkReport = {
    ...baseReport,
    violations: [...baseReport.violations, ...cliViolations],
  };
  const serialized = JSON.stringify(report, null, 2);
  if (cli.outPath !== undefined) {
    mkdirSync(dirname(resolve(cli.outPath)), { recursive: true });
    writeFileSync(cli.outPath, `${serialized}\n`, "utf8");
  }
  if (cli.json) {
    console.log(serialized);
  } else {
    console.log(
      `${report.fileName || "(missing)"}: ${report.sizeBytes} bytes, sha256=${report.sha256 || "n/a"}`,
    );
    if (report.comparison) {
      console.log(
        `comparison: baseline=${report.comparison.baselineSizeBytes} bytes, ` +
          `delta=${report.comparison.deltaBytes} bytes, ` +
          `growth=${report.comparison.growthPercent ?? "n/a"}%`,
      );
    }
    for (const violation of report.violations) console.error(`VIOLATION: ${violation}`);
  }
  if (report.violations.length > 0) process.exit(1);
}
