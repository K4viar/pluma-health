import {
  googleHandoffCancelOutputSchema,
  googleHandoffExchangeOutputSchema,
  googleHandoffStartOutputSchema,
} from "@pluma/contracts/auth";
import { Schema } from "effect";

export const googleHandoffPaths = {
  start: "/api/auth/google/handoff",
  exchange: "/api/auth/google/handoff/exchange",
  cancel: "/api/auth/google/handoff/cancel",
} as const;

export type GoogleHandoffClient = "desktop" | "android";
export type GoogleHandoffStart = Schema.Schema.Type<typeof googleHandoffStartOutputSchema>;
export type GoogleHandoffExchange = Schema.Schema.Type<typeof googleHandoffExchangeOutputSchema>;

export const googleHandoffSchemas = {
  start: googleHandoffStartOutputSchema,
  exchange: googleHandoffExchangeOutputSchema,
  cancel: googleHandoffCancelOutputSchema,
} as const;

const base64Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function encodeBase64Url(bytes: Uint8Array): string {
  let out = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index] ?? 0;
    const b = bytes[index + 1] ?? 0;
    const c = bytes[index + 2] ?? 0;
    const triple = (a << 16) | (b << 8) | c;
    out += base64Alphabet[(triple >> 18) & 63];
    out += base64Alphabet[(triple >> 12) & 63];
    if (index + 1 < bytes.length) out += base64Alphabet[(triple >> 6) & 63];
    if (index + 2 < bytes.length) out += base64Alphabet[triple & 63];
  }
  return out;
}

export async function generateGoogleHandoffPkce(
  sha256Base64Url?: (input: string) => Promise<string> | string,
): Promise<{ readonly verifier: string; readonly challenge: string }> {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const verifier = encodeBase64Url(bytes);
  const challenge = sha256Base64Url
    ? await sha256Base64Url(verifier)
    : encodeBase64Url(
        new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
      );
  return { verifier, challenge };
}

export function isValidGoogleHandoffStartUrl(targetUrl: string, trustedOrigin: string): boolean {
  try {
    const parsed = new URL(targetUrl);
    return (
      parsed.protocol === "https:" &&
      parsed.origin === trustedOrigin &&
      !parsed.username &&
      !parsed.password &&
      !parsed.search &&
      !parsed.hash &&
      /^\/api\/auth\/google\/handoff\/[A-Za-z0-9_-]{43}\/start$/u.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}
