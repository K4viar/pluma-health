import { describe, expect, test } from "bun:test";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  cleanLocalData,
  cleanupCategories,
  estimateCleanup,
  estimateCleanupOptions,
  parseCleanupSelection,
  selectProfile,
} from "../src/data-cleanup";
import { defaultStoragePath, localDataHome } from "@pluma/shared/local-storage";

async function fixture(
  run: (
    root: string,
    layout: { appData: string; dataHome: string; platform: NodeJS.Platform },
  ) => void | Promise<void>,
) {
  const root = mkdtempSync(join(tmpdir(), "pluma-cleanup-test-"));
  try {
    const layout = {
      appData: join(root, "profile"),
      dataHome: join(root, "data"),
      platform: "win32" as const,
    };
    mkdirSync(layout.appData);
    mkdirSync(layout.dataHome);
    await run(root, layout);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function file(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, path.endsWith("desktop-config.json") ? "{}" : "synthetic");
  return path;
}

describe("local storage and uninstall", async () => {
  test("counts shared bytes only when all hardlinks are selected", () =>
    fixture(async (root, layout) => {
      const managed = join(layout.dataHome, "Pluma Health", "data");
      const runtime = file(join(managed, "runtimes", "weights"));
      const cache = join(managed, ".uv-cache", "weights");
      mkdirSync(dirname(cache), { recursive: true });
      linkSync(runtime, cache);
      expect(await estimateCleanup(layout, ["ai"])).toBe(0);
      expect(await estimateCleanup(layout, ["cache"])).toBe(0);
      expect(await estimateCleanup(layout, ["ai", "cache"])).toBe(9);
      const options = await estimateCleanupOptions(layout);
      expect(options[1]).toBe(0);
      expect(options[2]).toBe(0);
      expect(options[3]).toBe(9);
      for (const [mask, bytes] of options.entries()) {
        const selection = cleanupCategories.filter((_, index) => Boolean(mask & (1 << index)));
        // eslint-disable-next-line no-await-in-loop -- compare each mask with the exact cleanup targets
        expect(bytes).not.toBeNull();
        expect(await estimateCleanup(layout, selection)).toBe(bytes ?? -1);
      }
      linkSync(runtime, join(root, "external"));
      expect(await estimateCleanup(layout, ["ai", "cache"])).toBe(0);
      expect((await estimateCleanupOptions(layout))[3]).toBe(0);
    }));

  test("validates checkbox selections without accepting paths or unknown categories", async () => {
    expect(parseCleanupSelection([])).toEqual([]);
    expect(parseCleanupSelection(["settings", "ai", "ai"])).toEqual(["ai", "settings"]);
    for (const invalid of [null, "all", ["clinical", "../../outside"], [42], {}])
      expect(parseCleanupSelection(invalid)).toBeUndefined();
  });

  test("all checkbox combinations remove exactly the selected categories", async () => {
    for (const platform of ["win32", "darwin", "linux"] as const) {
      for (let mask = 0; mask < 2 ** cleanupCategories.length; mask++) {
        await fixture(async (root, base) => {
          const layout = {
            ...base,
            platform,
            ...(platform === "darwin" && { dataHome: base.appData }),
          };
          const profile = selectProfile(layout);
          const data = join(
            layout.dataHome,
            platform === "linux" ? "pluma-health" : "Pluma Health",
          );
          const managed = platform === "win32" ? join(data, "data") : join(profile, "resources");
          const files = {
            ai: [
              file(join(managed, "models", "weights")),
              file(join(managed, "runtimes", "python")),
              file(join(data, "nemotron", "legacy-model")),
            ],
            cache: [
              file(join(managed, ".downloads", "part")),
              file(join(profile, "GPUCache", "cache")),
            ],
            settings: [
              file(join(profile, "desktop-config.json")),
              file(join(profile, "window-state.json")),
            ],
            backups: [file(join(profile, "snapshots", "backup.plumavault"))],
            clinical: [
              file(join(profile, "clinic.plumavault")),
              file(join(managed, "other", "keep")),
              file(join(data, "vault.meta.json")),
            ],
          };
          const external = file(join(root, "external", "backup.plumavault"));
          const selection = cleanupCategories.filter((_, index) => Boolean(mask & (1 << index)));
          expect((await cleanLocalData(layout, selection)).failed).toEqual([]);
          for (const category of cleanupCategories)
            for (const path of files[category])
              expect(existsSync(path)).toBe(!selection.includes(category));
          expect(existsSync(external)).toBe(true);
        });
      }
    }
  }, 15_000);

  test("uses only the branded paths on all platforms, ignoring legacy files", () =>
    fixture(async (_root, layout) => {
      file(join(layout.appData, "unrelated-profile", "clinic.plumavault"));
      file(join(layout.dataHome, "retired-installation", "vault.meta.json"));
      for (const platform of ["win32", "darwin", "linux"] as const) {
        const name = platform === "linux" ? "pluma-health" : "Pluma Health";
        expect(selectProfile({ ...layout, platform })).toBe(join(layout.appData, name));
        expect(defaultStoragePath(layout.dataHome, "clinic.plumavault", join, platform)).toBe(
          join(layout.dataHome, name, "clinic.plumavault"),
        );
      }
      expect(localDataHome("darwin", {}, "/home/user", join)).toBe(
        join("/home/user", "Library", "Application Support"),
      );
    }));

  test("AI-only preserves clinical data, settings, and custom directories", () =>
    fixture(async (root, layout) => {
      const profile = join(layout.appData, "Pluma Health");
      const vault = file(join(profile, "clinic.plumavault"));
      const backup = file(join(profile, "snapshots", "backup.plumavault"));
      const config = file(join(profile, "desktop-config.json"));
      const model = file(join(layout.dataHome, "Pluma Health", "data", "models", "weights"));
      const runtime = file(join(layout.dataHome, "Pluma Health", "data", "runtimes", "runtime"));
      const pending = file(
        join(layout.dataHome, "Pluma Health", "data", ".downloads", "asset.part"),
      );
      const cache = file(join(layout.dataHome, "Pluma Health", "data", ".uv-cache", "torch.whl"));
      const external = file(join(root, "custom", "models", "weights"));
      expect((await cleanLocalData(layout, ["ai", "cache"])).failed).toEqual([]);
      for (const preserved of [vault, backup, config, external])
        expect(existsSync(preserved)).toBe(true);
      for (const removed of [model, runtime, pending, cache])
        expect(existsSync(removed)).toBe(false);
    }));

  test("clinical cleanup preserves the default resource registry; AI cleanup removes it", () =>
    fixture(async (_root, layout) => {
      const profile = selectProfile(layout);
      const managed = join(layout.dataHome, "Pluma Health", "data");
      const model = file(join(managed, "models", "weights"));
      const state = file(join(profile, "local-resources.json"));
      writeFileSync(state, JSON.stringify({ directory: managed, entries: {} }));
      const vault = file(join(profile, "clinic.plumavault"));
      expect(await estimateCleanup(layout, ["ai"])).toBeGreaterThan(0);
      expect((await cleanLocalData(layout, ["clinical"])).failed).toEqual([]);
      expect(existsSync(vault)).toBe(false);
      expect(existsSync(model)).toBe(true);
      expect(existsSync(state)).toBe(true);
      expect((await cleanLocalData(layout, ["ai"])).failed).toEqual([]);
      expect(existsSync(model)).toBe(false);
      expect(existsSync(state)).toBe(false);
    }));

  test("preserves custom installations and their registry even with every checkbox selected", () =>
    fixture(async (root, layout) => {
      const profile = selectProfile(layout);
      const custom = join(root, "custom");
      const model = file(join(custom, "models", "weights"));
      const state = file(join(profile, "local-resources.json"));
      writeFileSync(state, JSON.stringify({ directory: custom, entries: {} }));
      expect((await cleanLocalData(layout, cleanupCategories)).failed).toEqual([]);
      expect(existsSync(model)).toBe(true);
      expect(existsSync(state)).toBe(true);
    }));

  test("recognizes a configured active vault with a different filename", () =>
    fixture(async (_root, layout) => {
      const profile = selectProfile(layout);
      const vault = file(join(profile, "medical.db"));
      const config = file(join(profile, "desktop-config.json"));
      writeFileSync(config, JSON.stringify({ vaultPath: vault }));
      const lock = new DatabaseSync(vault + ".lock");
      try {
        lock.exec("PRAGMA application_id=1346719820; BEGIN EXCLUSIVE");
        expect((await cleanLocalData(layout, cleanupCategories)).failed).not.toEqual([]);
        expect(existsSync(vault)).toBe(true);
      } finally {
        lock.close();
      }
      expect((await cleanLocalData(layout, cleanupCategories)).failed).toEqual([]);
      expect(existsSync(vault)).toBe(false);
    }));

  test("full cleanup only removes known app directories across platforms", async () => {
    for (const platform of ["win32", "darwin", "linux"] as const)
      await fixture(async (root, base) => {
        const layout = { ...base, platform };
        const name = platform === "linux" ? "pluma-health" : "Pluma Health";
        const vault = file(join(layout.dataHome, name, "clinic.plumavault"));
        const legacy = file(
          join(layout.dataHome, "retired-installation", "snapshots", "backup.plumavault"),
        );
        const resources =
          platform === "win32"
            ? join(layout.dataHome, name, "data")
            : join(layout.appData, name, "resources");
        const artifacts = [
          "models/weights",
          "runtimes/.venv",
          ".downloads/asset.part",
          ".uv-cache/torch.whl",
        ].map((path) => file(join(resources, path)));
        const other = file(join(root, "other", "backup.plumavault"));
        expect((await cleanLocalData(layout, cleanupCategories)).failed).toEqual([]);
        for (const removed of [vault, ...artifacts]) expect(existsSync(removed)).toBe(false);
        expect(existsSync(other)).toBe(true);
        expect(existsSync(legacy)).toBe(true);
      });
  });

  test("refuses AI-only removal if patient files were placed in an AI folder", () =>
    fixture(async (_root, layout) => {
      const vault = file(
        join(layout.dataHome, "Pluma Health", "data", "models", "clinic.plumavault"),
      );
      const other = file(join(layout.dataHome, "Pluma Health", "data", "runtimes", "runtime"));
      expect((await cleanLocalData(layout, ["ai", "cache"])).failed).not.toEqual([]);
      expect(existsSync(vault)).toBe(true);
      expect(existsSync(other)).toBe(true);
    }));

  test("backup-only cleanup refuses a live vault in a snapshot directory", () =>
    fixture(async (_root, layout) => {
      const snapshot = join(selectProfile(layout), "snapshots");
      const vault = file(join(snapshot, "custom.plumavault"));
      const metadata = file(join(snapshot, "vault.meta.json"));
      const cache = file(join(selectProfile(layout), "GPUCache", "cache"));
      expect((await cleanLocalData(layout, ["backups", "cache"])).failed).not.toEqual([]);
      for (const path of [vault, metadata, cache]) expect(existsSync(path)).toBe(true);
    }));

  test("redirected directories fail closed without touching external files", () =>
    fixture(async (root, layout) => {
      const external = file(join(root, "external", "keep"));
      const profile = join(layout.appData, "Pluma Health");
      symlinkSync(dirname(external), profile, "junction");
      const vault = file(join(layout.dataHome, "Pluma Health", "clinic.plumavault"));
      expect((await cleanLocalData(layout, cleanupCategories)).failed).not.toEqual([]);
      expect(existsSync(external)).toBe(true);
      expect(existsSync(vault)).toBe(true);
    }));

  test("active vault lock prevents full removal", () =>
    fixture(async (_root, layout) => {
      const vault = file(join(layout.dataHome, "Pluma Health", "clinic.plumavault"));
      const lock = new DatabaseSync(vault + ".lock");
      try {
        lock.exec("BEGIN EXCLUSIVE");
        expect((await cleanLocalData(layout, cleanupCategories)).failed).not.toEqual([]);
        expect(existsSync(vault)).toBe(true);
      } finally {
        lock.close();
      }
      expect((await cleanLocalData(layout, cleanupCategories)).failed).toEqual([]);
      expect(existsSync(vault)).toBe(false);
    }));
});
