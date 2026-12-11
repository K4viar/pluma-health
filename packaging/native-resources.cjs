const { execFileSync } = require("node:child_process");
const { existsSync } = require("node:fs");
const { join } = require("node:path");

function checkNativeBinaries({ electronPlatformName, appOutDir, packager }) {
  const server =
    electronPlatformName === "darwin"
      ? join(
          appOutDir,
          packager.appInfo.productFilename + ".app",
          "Contents",
          "Resources",
          "server",
        )
      : join(appOutDir, "resources", "server");
  const required = [
    electronPlatformName === "win32" ? "pluma-health.exe" : "pluma-health",
    electronPlatformName === "win32" ? "medcalc_native.exe" : "medcalc_native",
    electronPlatformName === "win32" ? "uv.exe" : "uv",
    "local-ai/pii_sidecar.py",
    "local-ai/ocr_sidecar.py",
    "local-ai/portable/cpu/uv.lock",
    "local-ai/portable/ocr/uv.lock",
    "local-ai/portable/uv.lock",
    ...(electronPlatformName === "win32"
      ? ["vc-runtime/msvcp140.dll", "vc-runtime/vcruntime140.dll", "vc-runtime/vcruntime140_1.dll"]
      : []),
  ];
  for (const file of required) {
    if (!existsSync(join(server, file))) throw new Error("Missing packaged runtime: " + file);
  }
  if (electronPlatformName !== "darwin") return;
  const app = packager.appInfo.productFilename;
  const contents = join(appOutDir, app + ".app", "Contents");
  const architectures = execFileSync("lipo", ["-archs", join(contents, "MacOS", app)], {
    encoding: "utf8",
  })
    .trim()
    .split(/\s+/u);
  for (const binary of ["pluma-health", "medcalc_native", "uv"]) {
    execFileSync("lipo", [
      join(contents, "Resources", "server", binary),
      "-verify_arch",
      ...architectures,
    ]);
  }
}

module.exports = {
  electronVersion: require("../apps/desktop/package.json").devDependencies.electron,
  afterPack: checkNativeBinaries,
};
