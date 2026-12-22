// Build tool only. Application modules stay Vite inputs, not compiled-in snapshots.
import { build } from "vite";
import config from "./vite.config";

const outDir = process.argv[2];
if (!outDir) throw new Error("A private staging output directory is required");
if (
  typeof config !== "object" ||
  config.build?.outDir !== undefined ||
  config.build?.write === false ||
  config.build?.emptyOutDir === false
)
  throw new Error("Custom output configuration must use the Node CLI");
await build({
  ...config,
  configFile: false,
  mode: "production",
  build: { ...config.build, outDir, emptyOutDir: true },
});
