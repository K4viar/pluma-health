const { getDefaultConfig, mergeConfig } = require("@react-native/metro-config");
const path = require("node:path");

module.exports = mergeConfig(getDefaultConfig(__dirname), {
  maxWorkers: 3,
  watchFolders: ["packages", "node_modules"].map((folder) =>
    path.resolve(__dirname, "..", "..", folder),
  ),
  transformer: {
    getTransformOptions: async () => ({
      transform: {
        experimentalImportSupport: false,
        inlineRequires: true,
      },
    }),
  },
  resolver: {
    resolveRequest(context, moduleName, platform) {
      if (moduleName === "lib0/webcrypto") {
        return context.resolveRequest(
          {
            ...context,
            unstable_conditionNames: ["browser", "require"],
            unstable_conditionsByPlatform: {},
          },
          moduleName,
          platform,
        );
      }
      return context.resolveRequest(context, moduleName, platform);
    },
    nodeModulesPaths: [path.join(__dirname, "node_modules")],
    blockList: [
      /apps[/\\]android[/\\]android[/\\](?:app[/\\])?build[/\\]/,
      /[/\\](?:output|\.worktrees|\.git|\.lake|\.gradle)[/\\]/,
    ],
  },
});
