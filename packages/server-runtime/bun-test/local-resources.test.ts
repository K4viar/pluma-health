import { describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { catalog, supportedResources } from "../src/services/local-resources/catalog";
import {
  dataDirectory,
  downloadBytes,
  installPaths,
} from "../src/services/local-resources/installation";
import { inventoryDigest } from "../src/services/local-resources/artifacts";
import { LocalResources } from "../src/services/local-resources/manager";

describe("managed local resources", () => {
  test("independently installs OCR, transcription and OpenMed environments", () => {
    const root = join(tmpdir(), "pluma");
    const paths = (["ocr", "transcription", "deidentification"] as const).map((id) =>
      installPaths(root, id, catalog[id].stable),
    );
    expect(new Set(paths.map((item) => item.runtime)).size).toBe(3);
    expect(new Set(paths.map((item) => item.python)).size).toBe(3);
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
    if (!supportedResources().includes("deidentification")) return;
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
