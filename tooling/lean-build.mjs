import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { prepareClinicalEvidence } from "../packages/medcalc-core/scripts/clinicalEvidence.mjs";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const leanDir = path.join(rootDir, "formal", "medcalc-lean");
const assetsOutDir = path.join(rootDir, "packages", "medcalc-core", "lean-engine");
const isCheckOnly = process.argv.includes("--check-only");
const reuseReport = process.argv.includes("--reuse-report");

function listFiles(directory) {
  return existsSync(directory)
    ? readdirSync(directory, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map(({ name, parentPath }) => path.relative(directory, path.join(parentPath, name)))
        .toSorted()
    : [];
}

function checkAssets(staged, published) {
  const expected = new Set(listFiles(staged));
  const actual = new Set(listFiles(published));
  const differences = [...new Set([...expected, ...actual])].filter(
    (file) =>
      !expected.has(file) ||
      !actual.has(file) ||
      !readFileSync(path.join(staged, file)).equals(readFileSync(path.join(published, file))),
  );
  if (differences.length) {
    throw new Error(
      `Published Lean documentation and evidence assets are out of date. Run bun run lean:verify.\n` +
        differences.slice(0, 10).join("\n") +
        (differences.length > 10 ? `\n… and ${differences.length - 10} more` : ""),
    );
  }
}

function resolvePathEnv() {
  const elanBin = path.join(os.homedir(), ".elan", "bin");
  const currentPath = process.env["PATH"] ?? "";
  const nextPath = existsSync(
    path.join(elanBin, process.platform === "win32" ? "lake.exe" : "lake"),
  )
    ? [elanBin, currentPath].filter(Boolean).join(path.delimiter)
    : currentPath;
  return { ...process.env, PATH: nextPath };
}

function runStep(cmd, cwd, env) {
  const result = Bun.spawnSync(cmd, { cwd, env, stdout: "inherit", stderr: "inherit" });
  if (result.exitCode !== 0) {
    throw new Error(`${cmd.join(" ")} exited with status ${result.exitCode}`);
  }
}

const env = resolvePathEnv();
const evidenceReport = path.join(leanDir, ".lake", "build", "clinical-evidence.json");
const nativeBinary = path.join(
  leanDir,
  ".lake",
  "build",
  "bin",
  process.platform === "win32" ? "medcalc_native.exe" : "medcalc_native",
);

if (!(reuseReport && existsSync(evidenceReport) && existsSync(nativeBinary))) {
  runStep(["lake", "build", "medcalc_native", "medcalc_check_axioms"], leanDir, env);
  runStep(["lake", "exe", "medcalc_check_axioms", evidenceReport], leanDir, env);
}
const evidence = prepareClinicalEvidence({ rootDir, reportPath: evidenceReport });

function preparePublishedAssets() {
  const stage = mkdtempSync(path.join(leanDir, ".lake", "medcalc-assets-"));
  const next = path.join(stage, "next");
  const previous = path.join(stage, "previous");
  let isInstalled = false;
  try {
    mkdirSync(path.join(next, "docs"), { recursive: true });
    writeFileSync(path.join(next, evidence.config.evidenceDocument), evidence.html, "utf8");
    for (const { file, json } of evidence.files) writeFileSync(path.join(next, file), json, "utf8");
    writeFileSync(path.join(next, "app.json"), JSON.stringify(evidence.config), "utf8");
    if (isCheckOnly) {
      checkAssets(next, assetsOutDir);
      return;
    }
    if (existsSync(assetsOutDir)) renameSync(assetsOutDir, previous);
    try {
      renameSync(next, assetsOutDir);
      isInstalled = true;
    } catch (error) {
      if (existsSync(previous)) renameSync(previous, assetsOutDir);
      throw error;
    }
  } finally {
    if (isInstalled || !existsSync(previous)) rmSync(stage, { recursive: true, force: true });
  }
}

preparePublishedAssets();
