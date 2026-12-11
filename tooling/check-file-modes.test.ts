import { expect, test } from "bun:test";

const {
  analyzeFileMode,
  readFirstLine,
}: {
  analyzeFileMode: (file: string, mode: string, firstLine: string) => string[];
  readFirstLine: (file: string) => string;
} = await import(import.meta.resolve("./check-file-modes.mjs"));

test("allows regular files and executable scripts", () => {
  expect(analyzeFileMode("apps/web/src/example.ts", "100644", "export const a = 1;")).toEqual([]);
  expect(analyzeFileMode("apps/android/android/gradlew", "100755", "#!/bin/sh")).toEqual([]);
});

test("rejects a shebang without the executable bit", () => {
  expect(analyzeFileMode("packaging/cloud/entrypoint.sh", "100644", "#!/bin/sh")).toEqual([
    expect.stringContaining("has a shebang (/bin/sh) but is not executable"),
  ]);
});

test("rejects a required executable without the executable bit", () => {
  expect(analyzeFileMode("apps/android/android/gradlew", "100644", "#!/bin/sh")).toEqual([
    expect.stringContaining("has a shebang (/bin/sh) but is not executable"),
  ]);
  expect(analyzeFileMode("apps/android/android/gradlew", "100644", "line without shebang")).toEqual(
    [expect.stringContaining("must stay executable because it is run by path")],
  );
});

test("readFirstLine returns only the first line", () => {
  expect(readFirstLine("package.json")).toMatch(/^\{/u);
});
