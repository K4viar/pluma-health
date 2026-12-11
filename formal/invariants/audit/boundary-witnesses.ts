import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";

const [repo, out, python] = process.argv.slice(2);
if (!repo || !out || !python)
  throw Error("Pass the checkout path, output directory, and a Python 3 executable.");
const load = (p: string) => import(pathToFileURL(join(repo, p)).href);
const { OcrExtractionResult } = await load("packages/contracts/src/ai/ocr.ts");
const py = Bun.spawnSync(
  [
    python,
    "-B",
    "-c",
    "import json,ocr_sidecar; print(json.dumps([ocr_sidecar.page_text(c*501) for c in ['A',chr(0x1d6fc)]]))",
  ],
  { cwd: join(repo, "apps/local-ai") },
);
assert.equal(py.exitCode, 0, py.stderr.toString());
const pages: unknown = JSON.parse(py.stdout.toString());
assert.ok(Array.isArray(pages));
assert.deepEqual(
  pages.map((p) => p.blocks.length),
  [1, 1],
);
assert.deepEqual(
  pages.map((p) => p.blocks[0].length),
  [501, 1002],
);
const accepted = pages.map((page) => {
  try {
    OcrExtractionResult.make({ pages: [{ page: 1, ...page }] });
    return true;
  } catch {
    return false;
  }
});
assert.deepEqual(accepted, [true, false]);
const { DesktopServerManager } = await load("apps/desktop/src/server-manager.ts");
const directory = mkdtempSync(join(tmpdir(), "pluma-audit-desktop-"));
const manager = new DesktopServerManager({
  packaged: false,
  repoRoot: repo,
  bunExecutable: process.execPath,
  config: { vaultPath: join(directory, "owned.plumavault"), host: "127.0.0.1", port: 0 },
});
try {
  const first = await manager.start();
  const stopping = manager.stop();
  const overlapping = await manager.start();
  await stopping;
  assert.equal(overlapping.origin, first.origin);
  assert.equal(manager.isRunning, false);
  let restart = "started";
  try {
    await manager.start();
  } catch {
    restart = "rejected";
  }
  assert.equal(restart, "rejected");
  writeFileSync(
    resolve(out, "boundary-witnesses.json"),
    JSON.stringify(
      {
        ocr: {
          codePointsPerLine: 501,
          asciiUtf16Length: 501,
          mathGreekUtf16Length: 1002,
          pythonIncludedBlocks: [true, true],
          typescriptAccepted: accepted,
        },
        desktop: {
          startDuringStop: "returned original ready origin",
          runningAfterStop: false,
          restartSameManager: restart,
        },
      },
      null,
      2,
    ),
  );
} finally {
  await manager.stop();
  rmSync(directory, { recursive: true, force: true });
}
