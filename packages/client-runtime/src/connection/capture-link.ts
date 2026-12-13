import { classifyOriginProvider } from "./connect-link";

export type CaptureLink = { origin: string; encounterId: string; captureToken: string };

export function parseCaptureLink(raw: string): CaptureLink | null {
  if (raw.length > 4096) return null;
  try {
    const url = new URL(raw.trim());
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.hash ||
      classifyOriginProvider(url.origin) === "loopback"
    )
      return null;
    const encounterId = /^\/capture\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/iu.exec(
      url.pathname,
    )?.[1];
    const captureToken = /^\?captureToken=([A-Za-z0-9_-]{43})$/u.exec(url.search)?.[1];
    return encounterId && captureToken ? { origin: url.origin, encounterId, captureToken } : null;
  } catch {
    return null;
  }
}
