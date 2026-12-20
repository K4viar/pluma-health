const { existsSync } = require("node:fs");
const { join } = require("node:path");

function checkNativeBinaries({ electronPlatformName, appOutDir }) {
  if (electronPlatformName !== "win32") throw new Error("Pluma Health Desktop requires Windows");
  const server = join(appOutDir, "resources", "server");
  const required = [
    "pluma-health.exe",
    "medcalc_native.exe",
    "uv.exe",
    "local-ai/pii_sidecar.py",
    "local-ai/ocr_sidecar.py",
    "local-ai/portable/cpu/uv.lock",
    "local-ai/portable/uv.lock",
    "vc-runtime/msvcp140.dll",
    "vc-runtime/vcruntime140.dll",
    "vc-runtime/vcruntime140_1.dll",
  ];
  for (const file of required) {
    if (!existsSync(join(server, file))) throw new Error("Missing packaged runtime: " + file);
  }
}

module.exports = {
  electronVersion: require("../apps/desktop/package.json").devDependencies.electron,
  afterPack: checkNativeBinaries,
};
