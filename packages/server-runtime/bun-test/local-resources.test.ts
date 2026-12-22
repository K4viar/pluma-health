import { describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, symlink, writeFile, readFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { catalog, resourcePackages } from "../src/services/local-resources/catalog";
import {
  dataDirectory,
  downloadBytes,
  installPaths,
  catalogDownloadBytes,
  pruneUvCacheIfOversized,
  remainingDownloadBytes,
} from "../src/services/local-resources/installation";
import {
  importArtifact,
  installPackage,
  inventoryDigest,
} from "../src/services/local-resources/artifacts";
import { finishEnvironmentRepair } from "../src/services/local-resources/installation";
import { LocalResources } from "../src/services/local-resources/manager";

describe("managed local resources", () => {
  test("repairs only a corrupted archive while retaining a verified model", async () => {
    const temp = await mkdtemp(join(tmpdir(), "pluma-selective-repair-"));
    const tar = process.platform === "win32" ? "tar.exe" : "tar";
    const source = join(temp, "source");
    await mkdir(source);
    await writeFile(join(source, "motor.bin"), "original motor");
    const archive = join(temp, "motor.tar");
    expect(Bun.spawnSync([tar, "-cf", archive, "-C", source, "motor.bin"]).exitCode).toBe(0);
    const payload = await readFile(archive);
    const model = Buffer.from("large model stand-in");
    const requests = { motor: 0, model: 0 };
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        if (new URL(request.url).pathname === "/motor") {
          requests.motor++;
          return new Response(payload);
        }
        requests.model++;
        return new Response(model);
      },
    });
    const artifact = (name: string, content: Buffer, route: string) => ({
      name,
      bytes: content.length,
      sha256: createHash("sha256").update(content).digest("hex"),
      url: new URL(route, server.url).href,
    });
    const pkg = {
      path: "runtimes/test",
      files: [
        { ...artifact("motor.tar", payload, "motor"), unpack: "engine" },
        artifact("weights.bin", model, "model"),
      ],
    };
    const signal = new AbortController().signal;
    try {
      await installPackage(tar, temp, pkg, signal, () => {});
      const motor = join(temp, pkg.path, "engine", "motor.bin");
      await writeFile(motor, "damaged motor");
      await expect(
        installPackage(
          tar,
          temp,
          pkg,
          signal,
          () => {},
          new Set(),
          undefined,
          new Set([join(temp, pkg.path, "engine")]),
        ),
      ).rejects.toThrow("Desative");
      expect(requests).toEqual({ motor: 1, model: 1 });
      await installPackage(tar, temp, pkg, signal, () => {});
      expect(await readFile(motor, "utf8")).toBe("original motor");
      expect(requests).toEqual({ motor: 2, model: 1 });
      expect(await readFile(join(temp, pkg.path, "weights.bin"))).toEqual(model);
    } finally {
      await server.stop(true);
      await rm(temp, { recursive: true, force: true });
    }
  });
  test("reuses an imported model without changing the external original", async () => {
    const temp = await mkdtemp(join(tmpdir(), "pluma-model-import-"));
    try {
      const original = join(temp, "outside");
      await mkdir(original);
      const content = Buffer.from("model data");
      const source = join(original, "weights.bin");
      const item = {
        name: "weights.bin",
        bytes: content.length,
        sha256: createHash("sha256").update(content).digest("hex"),
        url: "https://invalid.test/never",
      };
      const pkg = { path: "models/test", files: [item] };
      await writeFile(source, content);
      const signal = new AbortController().signal;
      await importArtifact(temp, source, pkg, item, signal);
      await installPackage("", temp, pkg, signal, () => {});
      expect(await readFile(join(temp, pkg.path, item.name))).toEqual(content);
      await writeFile(source, Buffer.from("wrong data"));
      expect(await readFile(join(temp, pkg.path, item.name))).toEqual(content);
      await rm(join(temp, pkg.path, item.name));
      await expect(importArtifact(temp, source, pkg, item, signal)).rejects.toThrow("SHA-256");
      expect(await readFile(source, "utf8")).toBe("wrong data");
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });

  test("recovers an interrupted environment repair without deleting the old environment", async () => {
    const temp = await mkdtemp(join(tmpdir(), "pluma-env-repair-"));
    try {
      const paths = installPaths(temp, "ocr", catalog.ocr.stable);
      const old = join(paths.runtime, ".venv-repair-old");
      const active = join(paths.runtime, ".venv");
      await mkdir(old, { recursive: true });
      await mkdir(active, { recursive: true });
      await writeFile(join(old, "working"), "old");
      await writeFile(join(active, "broken"), "new");
      await finishEnvironmentRepair(paths, false);
      expect(await readFile(join(active, "working"), "utf8")).toBe("old");
      await expect(stat(join(active, "broken"))).rejects.toThrow();
      await expect(stat(old)).rejects.toThrow();
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });

  test("does not retry permanent HTTP errors or SHA-256 failures", async () => {
    const temp = await mkdtemp(join(tmpdir(), "pluma-no-retry-"));
    let requests = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        requests++;
        return new URL(request.url).pathname === "/missing"
          ? new Response(null, { status: 404 })
          : new Response("bad");
      },
    });
    try {
      const signal = new AbortController().signal;
      const item = {
        name: "weights.bin",
        bytes: 3,
        sha256: createHash("sha256").update("yes").digest("hex"),
      };
      await expect(
        installPackage(
          "",
          temp,
          { path: "models/test", files: [{ ...item, url: new URL("missing", server.url).href }] },
          signal,
          () => {},
        ),
      ).rejects.toThrow("404");
      expect(requests).toBe(1);
      await expect(
        installPackage(
          "",
          temp,
          { path: "models/test", files: [{ ...item, url: server.url.href }] },
          signal,
          () => {},
        ),
      ).rejects.toThrow("SHA-256");
      expect(requests).toBe(2);
    } finally {
      await server.stop(true);
      await rm(temp, { recursive: true, force: true });
    }
  });
  test("resumes a short download over HTTP and verifies the assembled artifact", async () => {
    const temp = await mkdtemp(join(tmpdir(), "pluma-resume-"));
    const content = Buffer.from("synthetic-pinned-download");
    const hash = createHash("sha256").update(content).digest("hex");
    const part = join(temp, ".downloads", hash + ".part");
    let requests = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        requests++;
        if (requests === 1) return new Response(content.subarray(0, 7));
        expect(request.headers.get("range")).toBe("bytes=7-");
        return new Response(content.subarray(7), {
          status: 206,
          headers: { "Content-Range": `bytes 7-${content.length - 1}/${content.length}` },
        });
      },
    });
    const pkg = {
      path: "models/test",
      files: [{ name: "weights.bin", bytes: content.length, sha256: hash, url: server.url.href }],
    };
    const verified = new Set<string>();
    try {
      await installPackage("", temp, pkg, new AbortController().signal, () => {}, verified);
      const destination = join(temp, "models/test/weights.bin");
      expect(await readFile(destination)).toEqual(content);
      expect(verified.has(destination)).toBe(true);
      expect(requests).toBe(2);
      await expect(stat(part)).rejects.toThrow();
    } finally {
      await server.stop(true);
      await rm(temp, { recursive: true, force: true });
    }
  });

  test("space estimate deducts retained partial bytes without trusting them as verified", async () => {
    const temp = await mkdtemp(join(tmpdir(), "pluma-space-"));
    try {
      const release = catalog.ocr.stable;
      const artifact = resourcePackages[release.model].files[0]!;
      await mkdir(join(temp, ".downloads"));
      await writeFile(join(temp, ".downloads", artifact.sha256 + ".part"), Buffer.alloc(123));
      expect(remainingDownloadBytes(temp, "ocr", release)).toBe(
        downloadBytes("ocr", release) - 123,
      );
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });
  test("independently installs OCR, transcription and OpenMed environments", () => {
    const root = join(tmpdir(), "pluma");
    const paths = (["ocr", "transcription", "deidentification"] as const).map((id) =>
      installPaths(root, id, catalog[id].stable),
    );
    expect(new Set(paths.map((item) => item.runtime)).size).toBe(3);
    expect(new Set(paths.map((item) => item.python)).size).toBe(3);
    expect(new Set(paths.map((item) => item.interpreter)).size).toBe(1);
    expect(downloadBytes("deidentification", catalog.deidentification.stable)).toBeGreaterThan(
      2_000_000_000,
    );
  });
  test("native archive inventory permits internal links but rejects escape links", async () => {
    if (process.platform === "win32") return;
    const temp = await mkdtemp(join(tmpdir(), "pluma-links-"));
    try {
      const root = join(temp, "package");
      await mkdir(root);
      await writeFile(join(root, "file"), "known");
      await writeFile(join(temp, "outside"), "outside");
      await symlink("file", join(root, "internal"));
      await symlink("../outside", join(root, "external"));
      expect(await inventoryDigest(root, join(root, "internal"))).toBe("symlink:file");
      await expect(inventoryDigest(root, join(root, "external"))).rejects.toThrow("fora");
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });
  test("rejects synced directories; accepts a local user directory", async () => {
    const temp = await mkdtemp(join(tmpdir(), "pluma-directory-"));
    try {
      await expect(dataDirectory(join(temp, "OneDrive", "resources"))).rejects.toThrow("OneDrive");
      expect(await dataDirectory(join(temp, "resources"))).toEndWith("resources");
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });
  test("does not report a missing OpenMed model as installed or activated", async () => {
    const temp = await mkdtemp(join(tmpdir(), "pluma-state-"));
    try {
      const paths = installPaths(temp, "deidentification", catalog.deidentification.stable);
      await mkdir(paths.runtime, { recursive: true });
      await mkdir(paths.model, { recursive: true });
      await writeFile(
        join(temp, "local-resources.json"),
        JSON.stringify({
          directory: temp,
          entries: {
            deidentification: {
              version: catalog.deidentification.stable.version,
              enabled: true,
              occupiedBytes: 0,
              verification: { at: new Date().toISOString(), ready: true, message: "test" },
            },
          },
        }),
      );
      const resources = new LocalResources({
        configDirectory: temp,
        defaultDirectory: temp,
        uv: "",
        project: "",
        ocrSidecar: "",
        piiSidecar: "",
        vcRuntime: "",
        nemotronSidecar: "",
        systemTar: "",
      });
      expect(resources.installation("deidentification")).toBeUndefined();
      expect(
        resources.status().resources.find((item) => item.id === "deidentification")?.enabled,
      ).toBe(false);
      await resources.stop();
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });
});

test.skipIf(process.platform === "win32")(
  "uv cache prune only runs above the size ceiling",
  async () => {
    const temp = await mkdtemp(join(tmpdir(), "pluma-uv-cache-"));
    const log = join(temp, "uv.log");
    const uv = join(temp, "uv");
    await writeFile(uv, `#!/bin/sh\necho "$@" >> "${log}"\n`, { mode: 0o755 });
    await mkdir(join(temp, ".uv-cache", "archive"), { recursive: true });
    await writeFile(join(temp, ".uv-cache", "archive", "wheel.bin"), Buffer.alloc(2048));
    const signal = new AbortController().signal;
    try {
      expect(await pruneUvCacheIfOversized(uv, temp, signal, 4096)).toBe(false);
      expect(await pruneUvCacheIfOversized(uv, temp, signal, 1024)).toBe(true);
      const logged = await readFile(log, "utf8");
      expect(logged).toContain("cache prune --cache-dir");
      expect(logged).toContain("--no-config");
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  },
);

test("catalog download total counts shared runtimes once", () => {
  const perResource = (["assistant", "transcription", "ocr", "scores", "deidentification"] as const)
    .map((id) => downloadBytes(id, catalog[id].stable))
    .reduce((sum, bytes) => sum + bytes, 0);
  const total = catalogDownloadBytes();
  expect(total).toBeGreaterThan(17_000_000_000);
  expect(total).toBeLessThan(perResource);
});
