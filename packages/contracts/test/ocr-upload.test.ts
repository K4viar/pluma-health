import { expect, test } from "bun:test";
import { canonicalBase64DecodedBytes } from "../src/ai/ocr";

test("canonical base64 validation matches decode/re-encode equivalence", () => {
  const cases: ReadonlyArray<readonly [string, number | undefined]> = [
    ["", undefined],
    ["QQ==", 1],
    ["QR==", undefined],
    ["QUE=", 2],
    ["QUF=", undefined],
    ["QUJD", 3],
    ["QUJDRA==", 4],
    ["QUJDRA", undefined],
    ["QUJD\n", undefined],
    ["====", undefined],
    ["QQ", undefined],
    ["QQ==QQ==", undefined],
  ];
  for (const [value, expected] of cases) {
    expect(canonicalBase64DecodedBytes(value)).toBe(expected);
    const roundTrips =
      value.length > 0 && Buffer.from(value, "base64").toString("base64") === value;
    expect(roundTrips).toBe(expected !== undefined);
  }
  const payload = Buffer.from("laudo sintético ".repeat(1024));
  expect(canonicalBase64DecodedBytes(payload.toString("base64"))).toBe(payload.length);
});
