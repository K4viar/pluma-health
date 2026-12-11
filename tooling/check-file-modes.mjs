import { closeSync, openSync, readSync } from "node:fs";

// Files that must stay executable because they are run by path
// (not through `bun`, `node`, or another interpreter).
export const REQUIRED_EXECUTABLES = [
  "apps/android/android/gradlew",
  "packaging/cloud/entrypoint.sh",
];

const EXECUTABLE_MODE = "100755";

// Read only the first line: enough to detect a shebang, cheap on
// large or binary files. Returns "" when the file is empty/unreadable.
export function readFirstLine(file) {
  let fd;
  try {
    fd = openSync(file, "r");
    const buffer = Buffer.alloc(256);
    const bytesRead = readSync(fd, buffer, 0, buffer.length, 0);
    const text = buffer.toString("utf8", 0, bytesRead);
    return text.split("\n", 1)[0] ?? "";
  } catch {
    return "";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// A file is executable by path only when its git mode carries the
// owner-execute bit. Symlinks (120000) and submodules (160000) are
// not regular files and are skipped by the caller.
export function analyzeFileMode(file, mode, firstLine) {
  const interpreter = /^#!\s*(\S+)/u.exec(firstLine)?.[1];
  if (interpreter && mode !== EXECUTABLE_MODE) {
    return [
      `${file}: has a shebang (${interpreter}) but is not executable (mode ${mode}); run \`chmod +x ${file}\`.`,
    ];
  }
  if (REQUIRED_EXECUTABLES.includes(file) && mode !== EXECUTABLE_MODE) {
    return [
      `${file}: must stay executable because it is run by path (mode ${mode}); run \`chmod +x ${file}\`.`,
    ];
  }
  return [];
}

if (import.meta.main) {
  const git = Bun.spawnSync(
    ["git", "ls-files", "-s", "--cached", "--others", "--exclude-standard", "-z"],
    { stderr: "inherit" },
  );
  if (git.exitCode !== 0) process.exit(git.exitCode ?? 1);

  const findings = [];
  for (const entry of git.stdout.toString().split("\0")) {
    if (!entry) continue;
    // Entry shape: "<mode> <sha> <stage>\t<path>".
    const tab = entry.indexOf("\t");
    if (tab < 0) continue;
    const [mode] = entry.slice(0, tab).split(" ");
    const file = entry.slice(tab + 1);
    if (mode !== "100644" && mode !== "100755") continue;
    findings.push(...analyzeFileMode(file, mode, readFirstLine(file)));
  }
  if (findings.length > 0) {
    console.error(findings.join("\n"));
    process.exitCode = 1;
  }
}
