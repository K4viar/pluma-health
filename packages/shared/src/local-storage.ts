type Join = (...parts: string[]) => string;

export function localDataHome(
  platform: string,
  env: Readonly<Record<string, string | undefined>>,
  home: string,
  join: Join,
): string {
  return platform === "win32"
    ? (env.LOCALAPPDATA ?? join(home, "AppData", "Local"))
    : platform === "darwin"
      ? join(home, "Library", "Application Support")
      : (env.XDG_DATA_HOME ?? join(home, ".local", "share"));
}

export function storageFolderName(platform: string): string {
  return platform === "linux" ? "pluma-health" : "Pluma Health";
}

export function defaultStoragePath(
  home: string,
  component: string,
  join: Join,
  platform: string,
): string {
  return join(home, storageFolderName(platform), component);
}
