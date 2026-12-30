import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const lintConfig =
  /^(?:\.eslintrc(?:\.(?:[cm]?js|ya?ml|json))?|(?:eslint|oxlint)\.config\.[cm]?[jt]s|\.oxlintrc\.jsonc?)$/u;
const suffixes = ["js", "cjs", "mjs", "ts", "cts", "mts"];
const externalNames = [
  ".eslintrc",
  ".oxlintrc.json",
  ".oxlintrc.jsonc",
  ...["js", "cjs", "json", "yaml", "yml"].map((e) => ".eslintrc." + e),
  ...["eslint.config.", "oxlint.config."].flatMap((base) => suffixes.map((e) => base + e)),
];
const fmtConfig =
  /^(?:\.prettierrc(?:\..+)?|prettier\.config\..+|\.oxfmtrc\.jsonc?|oxfmt\.config\..+|\.(?:eslint|prettier)ignore)$/u;
const retired =
  /^(?:prettier|eslint|oxlint|oxfmt|typescript-eslint|(?:eslint-(?:plugin|config|parser)|prettier-plugin)-.+|@eslint\/js|@typescript-eslint\/(?:parser|eslint-plugin))$/u;
const tool = /(?:^|[\s;&|('"`/])(?:prettier|eslint|oxlint|oxfmt)(?:@[\w.^~-]+)?(?=$|[\s;&|)'"`])/u;

const launcher =
  /(?:\b(?:from|import)\s*|\b(?:import|require)\(\s*|\b(?:spawn(?:Sync)?|exec(?:File)?(?:Sync)?)\(\s*\[?\s*(?:["'](?:bunx|npx|pnpm)["'],\s*)?)["'](prettier|eslint|oxlint|oxfmt)(?:[/@"'])/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function record(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}
function strings(value: unknown): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [key, item] of Object.entries(record(value))) {
    if (typeof item !== "string") throw Error("Expected a string for " + key);
    values[key] = item;
  }
  return values;
}
function manifest(path: string): Record<string, unknown> {
  return record(JSON.parse(readFileSync(path, "utf8")));
}
// Native Bun otherwise searches ancestor directories for configs of a different
// linter flavor. --no-config-lookup also drops Bun's own default rule set in 1.5.0.
export function externalLintConfigs(root: string): string[] {
  const found = [];
  for (let dir = dirname(realpathSync(root)); ; dir = dirname(dir)) {
    for (const name of externalNames) {
      const path = join(dir, name);
      if (existsSync(path)) found.push(path);
    }
    const pkg = join(dir, "package.json");
    if (existsSync(pkg) && manifest(pkg).eslintConfig !== undefined) found.push(pkg);
    if (dirname(dir) === dir) return found;
  }
}

// A comment cannot provide a missing flag. Keep quoted # characters intact.
function stripShellComments(command: string): string {
  return command.replace(/"(?:\\.|[^"\\])*"|'[^']*'|(?:^|[ \t])#[^\n]*/gmu, (part) =>
    part.trimStart().startsWith("#") ? "" : part,
  );
}

function bunLintArgs(part: string): string[] | null {
  const tokens = part
    .replaceAll(/[()`{}]/gu, " ")
    .split(/\s+/u)
    .filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const exe = tokens[i]!.split(/[/\\]/u).at(-1)?.toLowerCase();
    if (exe !== "bun" && exe !== "bun.exe") continue;
    let cursor = i + 1;
    while (cursor < tokens.length) {
      const token = tokens[cursor]!;
      if (token === "--cwd") {
        cursor += 2;
        continue;
      }
      if (/^--?[a-zA-Z0-9][\w-]*(?:=[^\s]+)?$/u.test(token)) {
        cursor += 1;
        continue;
      }
      break;
    }
    if (tokens[cursor]?.toLowerCase() === "lint") return tokens.slice(cursor + 1);
  }
  return null;
}

export function commandErrors(command: string): string[] {
  const errors = [];
  const shell = stripShellComments(command.replace(/\\\r?\n/gu, " "));
  if (tool.test(shell)) errors.push("retired formatter/linter command");
  for (const part of shell.split(/&&|\|\||[;\n|]/u)) {
    const args = bunLintArgs(part);
    if (!args) continue;
    if (args.includes("--no-config-lookup"))
      errors.push("do not discard native default rule coverage");
    const caps = args.filter(
      (token) =>
        token === "--threads" ||
        token.startsWith("--threads=") ||
        token === "--concurrency" ||
        token.startsWith("--concurrency="),
    );
    if (caps.length !== 1 || !/^--threads=[1-4]$/u.test(caps[0]!))
      errors.push("native lint must have one explicit --threads=1..4");
    if (!args.includes("--no-script"))
      errors.push("use --no-script for native lint, or bun run lint for the full gate");
  }
  return errors;
}

export function actionErrors(yaml: string): string[] {
  const action = record(Bun.YAML.parse(yaml));
  const errors = [];
  for (const job of [...Object.values(record(action.jobs)), action.runs]) {
    const steps = record(job).steps;
    if (!Array.isArray(steps)) continue;
    for (const raw of steps) {
      const { uses, with: params, run } = record(raw);
      if (
        typeof uses === "string" &&
        /^(?:oven-sh\/setup-bun)(?:@|$)/iu.test(uses) &&
        (!/^oven-sh\/setup-bun@[a-f0-9]{40}$/u.test(uses) ||
          record(params)["bun-version-file"] !== ".bun-version" ||
          record(params)["bun-version"] !== undefined ||
          record(params)["bun-download-url"] !== undefined)
      )
        errors.push("setup-bun must use a commit SHA and only the canonical .bun-version file");
      if (typeof run === "string") errors.push(...commandErrors(run));
    }
  }
  return errors;
}

export function runtimeErrors(pin: string, running: string): string[] {
  if (!/^\d+\.\d+\.\d+$/u.test(pin) || Bun.semver.order(pin, "1.5.0") < 0)
    return ["pin an exact Bun release >= 1.5.0"];
  return running === pin ? [] : [`running Bun ${running} does not match .bun-version ${pin}`];
}

export function toolchainErrors(root: string, files: string[]): string[] {
  const errors: string[] = [];
  const pin = readFileSync(join(root, ".bun-version"), "utf8").trim();
  errors.push(...runtimeErrors(pin, Bun.version));
  const rootPackage = manifest(join(root, "package.json"));
  if (
    !/^\d+\.\d+\.\d+$/u.test(pin) ||
    rootPackage.packageManager !== `bun@${pin}` ||
    record(rootPackage.engines).bun !== pin
  )
    errors.push("pin .bun-version, packageManager and engines.bun to the same exact release");
  const scripts = strings(rootPackage.scripts);
  if (
    scripts.fmt !== "bun fmt --no-script" ||
    scripts["fmt:check"] !== "bun fmt --no-script --check"
  )
    errors.push("fmt and fmt:check must select the native formatter explicitly");
  const steps = scripts.lint?.split("&&").map((c) => c.trim()) ?? [];
  if (steps[0] !== "bun tooling/check-bun-toolchain.ts")
    errors.push("check toolchain before invoking native lint");
  for (const command of [
    "bun tooling/check-file-modes.mjs",
    "bun tooling/check-comments.mjs",
    "bun lint --no-script --threads=4 --max-warnings=0",
    "bun run lint:compiler",
  ]) {
    if (!steps.includes(command)) errors.push("full lint gate missing: " + command);
  }
  const bunfig = record(Bun.TOML.parse(readFileSync(join(root, "bunfig.toml"), "utf8")));
  if (!bunfig.lint || !bunfig.fmt) errors.push("root bunfig.toml must own lint and fmt");
  if (record(bunfig.lint).configLookup === false || record(bunfig.lint)["config-lookup"] === false)
    errors.push("disabling config lookup also disables native default rule coverage");
  for (const file of files) {
    const name = basename(file);
    const path = join(root, file);
    if (lintConfig.test(name) || fmtConfig.test(name))
      errors.push(`${file}: unexpected formatter/linter config`);
    const action =
      file.startsWith(".github/") && /(?:^\.github\/workflows\/[^/]+|\/action)\.ya?ml$/u.test(file);
    const shell =
      /\.(?:sh|ps1|cmd|bat)$/u.test(name) || /(?:^|\/)\.(?:githooks|husky)\//u.test(file);
    const script =
      /(?:^tooling\/|\/scripts\/)/u.test(file) &&
      /\.[cm]?[jt]s$/u.test(name) &&
      !/\.(?:spec|test)\./u.test(name);
    const image =
      /^(?:Dockerfile|Containerfile)(?:\..+)?$/u.test(name) ||
      (action && file.startsWith(".github/workflows/"));
    if (name !== "package.json" && !action && !shell && !script && !image) continue;
    if (!existsSync(path)) continue;
    const report = (messages: string[]) => errors.push(...messages.map((m) => `${file}: ${m}`));
    if (name === "package.json") {
      const pkg = manifest(path);
      const catalog = strings(record(pkg.workspaces).catalog);
      const dependencies = {
        ...catalog,
        ...strings(pkg.dependencies),
        ...strings(pkg.devDependencies),
        ...strings(pkg.optionalDependencies),
        ...strings(pkg.peerDependencies),
      };
      for (const [pkgName, version] of Object.entries(dependencies)) {
        const aliased = /^npm:((?:@[^/@]+\/)?[^@]+)/u.exec(version)?.[1];
        if (retired.test(pkgName) || (aliased && retired.test(aliased)))
          report([`retired dependency: ${pkgName}`]);
      }
      if (pkg.eslintConfig !== undefined || pkg.prettier !== undefined)
        report(["unexpected inline formatter/linter config"]);
      for (const cmd of Object.values(strings(pkg.scripts))) report(commandErrors(cmd));
      if (pkg.packageManager !== undefined && pkg.packageManager !== `bun@${pin}`)
        report(["packageManager must match root pin"]);
      if (record(pkg.engines).bun !== undefined && record(pkg.engines).bun !== pin)
        report(["engines.bun must match root pin"]);
    } else if (action) {
      const yaml = readFileSync(path, "utf8");
      report(actionErrors(yaml));
    } else if (shell) {
      report(commandErrors(readFileSync(path, "utf8")));
    } else if (script) {
      const call = launcher.exec(readFileSync(path, "utf8"));
      if (call) report(["retired tool import or programmatic command: " + call[1]]);
    }
    if (image) {
      for (const match of readFileSync(path, "utf8").matchAll(
        /\b(?:docker\.io\/)?oven\/bun(?:[:@]([^\s'"]+))?/gu,
      )) {
        if (!(
          match[1] === pin ||
          match[1]?.startsWith(pin + "-") ||
          match[1]?.startsWith(pin + "@sha256:")
        ))
          report(["Bun image must use root version"]);
      }
    }
  }
  return errors;
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "..");
  const external = externalLintConfigs(root);
  const listed = Bun.spawnSync(
    ["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    { cwd: root },
  );
  if (listed.exitCode !== 0) throw Error(listed.stderr.toString());
  const issues = [
    ...external.map(
      (file) => `External lint config: ${file}. Use a clean checkout outside its directory.`,
    ),
    ...toolchainErrors(root, listed.stdout.toString().split("\0").filter(Boolean)),
  ];
  if (issues.length) {
    console.error(issues.join("\n"));
    process.exitCode = 1;
  }
}
