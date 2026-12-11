import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  cleanLocalData,
  cleanupCategories,
  parseCleanupSelection,
  selectProfile,
} from "../src/data-cleanup";
import { defaultStoragePath, localDataHome } from "@medsuite/shared/local-storage";

function fixture(
  run: (
    root: string,
    layout: { appData: string; dataHome: string; platform: NodeJS.Platform },
  ) => void,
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
    run(root, layout);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function file(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "synthetic");
  return path;
}

describe("local storage and uninstall", () => {
  test("validates checkbox selections without accepting paths or unknown categories", () => {
    expect(parseCleanupSelection([])).toEqual([]);
    expect(parseCleanupSelection(["settings", "ai", "ai"])).toEqual(["ai", "settings"]);
    for (const invalid of [null, "all", ["clinical", "../../outside"], [42], {}])
      expect(parseCleanupSelection(invalid)).toBeUndefined();
  });

  test("all checkbox combinations remove exactly the selected categories", () => {
    for (const platform of ["win32", "darwin", "linux"] as const) {
      for (let mask = 0; mask < 2 ** cleanupCategories.length; mask++) {
        fixture((root, base) => {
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
            backups: [file(join(profile, "snapshots", "backup.pepvault"))],
            clinical: [
              file(join(profile, "clinic.pepvault")),
              file(join(managed, "other", "keep")),
              file(join(data, "vault.meta.json")),
            ],
          };
          const external = file(join(root, "external", "backup.pepvault"));
          const selection = cleanupCategories.filter((_, index) => Boolean(mask & (1 << index)));
          expect(cleanLocalData(layout, selection).failed).toEqual([]);
          for (const category of cleanupCategories)
            for (const path of files[category])
              expect(existsSync(path)).toBe(!selection.includes(category));
          expect(existsSync(external)).toBe(true);
        });
      }
    }
  }, 15_000);

  test("uses only the branded paths on all platforms, ignoring legacy files", () =>
    fixture((_root, layout) => {
      file(join(layout.appData, "MedSuite", "clinic.pepvault"));
      file(join(layout.dataHome, "pep-local", "vault.meta.json"));
      for (const platform of ["win32", "darwin", "linux"] as const) {
        const name = platform === "linux" ? "pluma-health" : "Pluma Health";
        expect(selectProfile({ ...layout, platform })).toBe(join(layout.appData, name));
        expect(defaultStoragePath(layout.dataHome, "clinic.pepvault", join, platform)).toBe(
          join(layout.dataHome, name, "clinic.pepvault"),
        );
      }
      expect(localDataHome("darwin", {}, "/home/user", join)).toBe(
        join("/home/user", "Library", "Application Support"),
      );
    }));

  test("AI-only preserves clinical data, settings, and custom directories", () =>
    fixture((root, layout) => {
      const profile = join(layout.appData, "Pluma Health");
      const vault = file(join(profile, "clinic.pepvault"));
      const backup = file(join(profile, "snapshots", "backup.pepvault"));
      const config = file(join(profile, "desktop-config.json"));
      const model = file(join(layout.dataHome, "Pluma Health", "data", "models", "weights"));
      const runtime = file(join(layout.dataHome, "Pluma Health", "data", "runtimes", "runtime"));
      const pending = file(
        join(layout.dataHome, "Pluma Health", "data", ".downloads", "asset.part"),
      );
      const cache = file(join(layout.dataHome, "Pluma Health", "data", ".uv-cache", "torch.whl"));
      const external = file(join(root, "custom", "models", "weights"));
      expect(cleanLocalData(layout, ["ai", "cache"]).failed).toEqual([]);
      for (const preserved of [vault, backup, config, external])
        expect(existsSync(preserved)).toBe(true);
      for (const removed of [model, runtime, pending, cache])
        expect(existsSync(removed)).toBe(false);
    }));

  test("full cleanup only removes known app directories across platforms", () => {
    for (const platform of ["win32", "darwin", "linux"] as const)
      fixture((root, base) => {
        const layout = { ...base, platform };
        const name = platform === "linux" ? "pluma-health" : "Pluma Health";
        const vault = file(join(layout.dataHome, name, "clinic.pepvault"));
        const legacy = file(join(layout.dataHome, "pep-local", "snapshots", "backup.pepvault"));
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
        const other = file(join(root, "other", "backup.pepvault"));
        expect(cleanLocalData(layout, cleanupCategories).failed).toEqual([]);
        for (const removed of [vault, ...artifacts]) expect(existsSync(removed)).toBe(false);
        expect(existsSync(other)).toBe(true);
        expect(existsSync(legacy)).toBe(true);
      });
  });

  test("refuses AI-only removal if patient files were placed in an AI folder", () =>
    fixture((_root, layout) => {
      const vault = file(
        join(layout.dataHome, "Pluma Health", "data", "models", "clinic.pepvault"),
      );
      const other = file(join(layout.dataHome, "Pluma Health", "data", "runtimes", "runtime"));
      expect(cleanLocalData(layout, ["ai", "cache"]).failed).not.toEqual([]);
      expect(existsSync(vault)).toBe(true);
      expect(existsSync(other)).toBe(true);
    }));

  test("backup-only cleanup refuses a live vault in a snapshot directory", () =>
    fixture((_root, layout) => {
      const snapshot = join(selectProfile(layout), "snapshots");
      const vault = file(join(snapshot, "custom.pepvault"));
      const metadata = file(join(snapshot, "vault.meta.json"));
      const cache = file(join(selectProfile(layout), "GPUCache", "cache"));
      expect(cleanLocalData(layout, ["backups", "cache"]).failed).not.toEqual([]);
      for (const path of [vault, metadata, cache]) expect(existsSync(path)).toBe(true);
    }));

  test("redirected directories fail closed without touching external files", () =>
    fixture((root, layout) => {
      const external = file(join(root, "external", "keep"));
      const profile = join(layout.appData, "Pluma Health");
      symlinkSync(dirname(external), profile, "junction");
      const vault = file(join(layout.dataHome, "Pluma Health", "clinic.pepvault"));
      expect(cleanLocalData(layout, cleanupCategories).failed).not.toEqual([]);
      expect(existsSync(external)).toBe(true);
      expect(existsSync(vault)).toBe(true);
    }));

  test("active vault lock prevents full removal", () =>
    fixture((_root, layout) => {
      const vault = file(join(layout.dataHome, "Pluma Health", "clinic.pepvault"));
      const lock = new DatabaseSync(vault + ".lock");
      try {
        lock.exec("BEGIN EXCLUSIVE");
        expect(cleanLocalData(layout, cleanupCategories).failed).not.toEqual([]);
        expect(existsSync(vault)).toBe(true);
      } finally {
        lock.close();
      }
      expect(cleanLocalData(layout, cleanupCategories).failed).toEqual([]);
      expect(existsSync(vault)).toBe(false);
    }));
});
