export interface RawJson {
  readonly rawJSON: string;
}

// The pinned Bun runtime implements lossless JSON parsing.
declare global {
  interface JSON {
    parse(
      text: string,
      reviver: (this: object, key: string, value: unknown, context: { source?: string }) => unknown,
    ): unknown;
    rawJSON(text: string): RawJson;
    isRawJSON(value: unknown): value is RawJson;
  }
}

export function parseExactJson(
  body: string,
  onStringSource?: (holder: object, key: string, source: string) => void,
): unknown {
  const parsed = JSON.parse(body, function (key, value, { source }) {
    if (source === undefined) return value;
    if (typeof value === "number") return JSON.rawJSON(source);
    if (typeof value === "string") onStringSource?.(this, key, source);
    return value;
  });
  const objects: Set<string>[] = [];
  for (const [token, quoted, colon] of body.matchAll(/[{}]|("(?:[^"\\]|\\.)*")\s*(:)?/gu)) {
    if (token === "{") objects.push(new Set());
    else if (token === "}") objects.pop();
    else if (quoted && colon) {
      const name: string = JSON.parse(quoted);
      const keys = objects.at(-1);
      if (!keys || keys.has(name)) throw new SyntaxError("Duplicate JSON object key");
      keys.add(name);
    }
  }
  return parsed;
}

export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" && value !== null && !Array.isArray(value) && !JSON.isRawJSON(value)
  );
}
