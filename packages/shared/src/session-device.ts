export function formatSessionDevice(userAgent: string | null | undefined): string {
  const ua = userAgent?.trim();
  if (!ua) return "Dispositivo local";

  const pluma = /^PlumaHealth\/([^\s]+)/u.exec(ua);
  if (pluma) return `Pluma Health Android ${pluma[1]}`;
  if (/Electron\//u.test(ua)) return "Pluma Health Desktop";

  const os = /Android/u.test(ua)
    ? "Android"
    : /iPhone|iPad|iPod|iOS|CFNetwork\//u.test(ua)
      ? "iOS"
      : /Windows/u.test(ua)
        ? "Windows"
        : /Macintosh|Mac OS X|Darwin\//u.test(ua)
          ? "macOS"
          : /Linux/u.test(ua)
            ? "Linux"
            : "";

  const client = /HeadlessChrome/u.test(ua)
    ? "Chrome (automatizado)"
    : /EdgA\/|EdgiOS\/|Edg\//u.test(ua)
      ? "Microsoft Edge"
      : /SamsungBrowser\//u.test(ua)
        ? "Samsung Internet"
        : /OPR\/|OPiOS\//u.test(ua)
          ? "Opera"
          : /CriOS\/|Chrome\//u.test(ua)
            ? "Google Chrome"
            : /FxiOS\/|Firefox\//u.test(ua)
              ? "Firefox"
              : /Safari\//u.test(ua)
                ? "Safari"
                : /okhttp/iu.test(ua)
                  ? "Pluma Health Android"
                  : ua.startsWith("Bun/")
                    ? "Cliente API (Bun)"
                    : /^node\b/iu.test(ua)
                      ? "Cliente API (Node.js)"
                      : ua.startsWith("PowerShell/")
                        ? "Cliente API (PowerShell)"
                        : ua.startsWith("curl/")
                          ? "Cliente API (curl)"
                          : ua.startsWith("PostmanRuntime/")
                            ? "Cliente API (Postman)"
                            : ua.startsWith("python-requests/")
                              ? "Cliente API (Python)"
                              : ua.startsWith("HTTPie/")
                                ? "Cliente API (HTTPie)"
                                : ua;

  return os && !client.includes(os) ? `${client} · ${os}` : client;
}
