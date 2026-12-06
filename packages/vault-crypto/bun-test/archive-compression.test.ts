import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { newKey, open, seal } from "../src/index";

test("compression happens before authenticated encryption, avoids expansion and binds format to the ciphertext", () => {
  const key = newKey();
  const context = { patient: "synthetic", purpose: "test" };
  const content = Buffer.from(
    "Synthetic clinical note with repeated structured fields. ".repeat(10000),
  );
  const raw = seal(key, content, context);
  for (const level of [3, 6, 12, 22]) {
    const compressed = seal(key, content, context, 1, level);
    expect(compressed.version).toBe(2);
    expect(compressed.ciphertext.length).toBeLessThan(raw.ciphertext.length / 10);
    expect(open(key, compressed, context)).toEqual(content);
    expect(() => open(key, { ...compressed, version: 1 }, context)).toThrow();
    expect(() => open(key, compressed, { ...context, patient: "other" })).toThrow();
    expect(() => open(newKey(), compressed, context)).toThrow();
  }
  const incompressible = randomBytes(65536);
  const uncompressed = seal(key, incompressible, context, 1, 22);
  expect(uncompressed.version).toBe(1);
  expect(open(key, uncompressed, context)).toEqual(incompressible);
  expect(() => seal(key, content, context, 1, 23)).toThrow();
});
