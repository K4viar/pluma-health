import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const workflowsDir = join(import.meta.dir, "..", ".github", "workflows");
const actionsDir = join(import.meta.dir, "..", ".github", "actions");
const workflowFiles = readdirSync(workflowsDir)
  .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
  .toSorted();
const actionFiles = existsSync(actionsDir)
  ? readdirSync(actionsDir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /^action\.ya?ml$/u.test(entry.name))
      .map(({ name, parentPath }) => join(parentPath, name))
      .toSorted()
  : [];

const shaPinnedUses = /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/u;

function expectPinnedExternalActions(content: string) {
  const lines = content.split(/\r?\n/u);
  for (const line of lines) {
    const trimmed = line.trimStart();
    const match = /^(?:-\s+)?uses:\s*([^\s#]+)/u.exec(trimmed);
    if (!match?.[1]) continue;
    const target = match[1].replace(/^['"]|['"]$/gu, "");
    if (target.startsWith("./") || target.startsWith("docker://")) continue;
    expect(target).toMatch(shaPinnedUses);
  }
}

describe("GitHub Actions workflow hardening", () => {
  test("discovers repository workflows", () => {
    expect(workflowFiles.length).toBeGreaterThan(0);
  });

  for (const file of workflowFiles) {
    const content = readFileSync(join(workflowsDir, file), "utf8");

    test(`${file} keeps read-only permissions and avoids pull_request_target`, () => {
      expect(content).not.toContain("pull_request_target");
      expect(content).toMatch(/^permissions:\r?\n {2}contents: read\r?$/mu);
      expect(content).not.toMatch(/\bwrite-all\b/u);
      const writeLines = [...content.matchAll(/^\s+([\w-]+:\s*write)\b/gmu)].map(
        (match) => match[1],
      );
      if (file === "android-release.yml") {
        expect(writeLines).toEqual(["contents: write"]);
      } else {
        expect(writeLines).toEqual([]);
      }
    });

    if (file === "android-release.yml") {
      test(`${file} isolates contents: write inside the secret-free publish job`, () => {
        const publishStart = content.search(/^ {2}publish:\r?$/mu);
        expect(publishStart).toBeGreaterThan(-1);
        const beforePublish = content.slice(0, publishStart);
        const publishJob = content.slice(publishStart);
        expect(beforePublish).not.toMatch(/^\s+[\w-]+:\s*write\b/mu);
        expect(publishJob).toMatch(/^ {4}needs:\s*\[build,\s*sign\]\r?$/mu);
        expect(publishJob).toMatch(/^ {4}permissions:\r?\n {6}contents: write\r?$/mu);
        expect(publishJob).not.toMatch(/^\s+environment:/mu);
        expect(publishJob).not.toContain("secrets.");
        expect(publishJob).not.toContain("actions/checkout@");
        expect(publishJob).toContain("sha256sum -c");
      });
    }

    test(`${file} pins every external action to a 40-char commit SHA`, () => {
      expectPinnedExternalActions(content);
    });

    test(`${file} disables credential persistence on actions/checkout`, () => {
      const lines = content.split(/\r?\n/u);
      for (let index = 0; index < lines.length; index += 1) {
        if (!/^\s*-\s*uses:\s*actions\/checkout@/u.test(lines[index] ?? "")) continue;
        const block: string[] = [];
        for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
          const next = lines[cursor] ?? "";
          if (/^\s*-\s/u.test(next) || /^\S/u.test(next)) break;
          block.push(next);
        }
        expect(block.join("\n")).toContain("persist-credentials: false");
      }
    });

    test(`${file} verifies SHA-256 digests when downloading elan`, () => {
      if (!content.includes("leanprover/elan/releases/download/")) return;
      expect(content).toMatch(/sha256sum|shasum -a 256|Get-FileHash -Algorithm SHA256/u);
    });
  }

  for (const actionPath of actionFiles) {
    const content = readFileSync(actionPath, "utf8");
    const label = actionPath.slice(actionsDir.length + 1);

    test(`composite action ${label} pins every external action to a 40-char commit SHA`, () => {
      expectPinnedExternalActions(content);
    });
  }
});
