import { expect, test } from "bun:test";
import { Schema } from "effect";
import { OcrExtractionResult, canonicalBase64DecodedBytes } from "../src/ai/ocr";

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
  // Full 10 MiB OCR ceiling must validate cleanly across all JS regex engines.
  const maxPayload = Buffer.alloc(10 * 1024 * 1024, 0x5a).toString("base64");
  expect(canonicalBase64DecodedBytes(maxPayload)).toBe(10 * 1024 * 1024);
  expect(canonicalBase64DecodedBytes(maxPayload.slice(0, -1) + "!")).toBeUndefined();
});

const page = (n: number) => ({ page: n, text: "", blocks: [] });
test("sparse, duplicate or reordered OCR pages are not valid evidence", () => {
  for (const pages of [[page(2)], [page(1), page(1)], [page(1), page(3)]])
    expect(Schema.is(OcrExtractionResult)({ pages })).toBe(false);
  expect(Schema.is(OcrExtractionResult)({ pages: [page(1), page(2)] })).toBe(true);
});
