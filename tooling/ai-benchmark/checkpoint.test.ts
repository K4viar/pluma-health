import { test, expect } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Schema } from "effect";
import { readAppendCheckpoint } from "./checkpoint";

const record = Schema.Union([
  Schema.Struct({ type: Schema.Literal("header"), dataset: Schema.String }),
  Schema.Struct({ type: Schema.Literal("row"), row: Schema.Int }),
]);
const read = (path: string) =>
  readAppendCheckpoint<{ dataset: string }, number>(path, Schema.decodeUnknownSync(record));
test("repeated interruption repairs only incomplete trailing bytes", () => {
  const dir = mkdtempSync(join(tmpdir(), "pluma-checkpoint-"));
  try {
    const path = join(dir, "report.jsonl");
    const valid = '{"type":"header","dataset":"ação"}\n{"type":"row","row":1}\n';
    writeFileSync(path, valid + '{"type":"row","row":');
    const first = read(path);
    expect(first.header.dataset).toBe("ação");
    expect(first.rows).toEqual([1]);
    first.repairTail();
    expect(readFileSync(path, "utf8")).toBe(valid);
    appendFileSync(path, '{"type":"row","row":2}\n{"type":"row","row":');
    const second = read(path);
    expect(second.rows).toEqual([1, 2]);
    second.repairTail();
    appendFileSync(path, '{"type":"row","row":3}\n');
    expect(read(path).rows).toEqual([1, 2, 3]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("rejects missing, repeated, incomplete headers and middle-record corruption", () => {
  const dir = mkdtempSync(join(tmpdir(), "pluma-checkpoint-"));
  try {
    const path = join(dir, "report.jsonl");
    for (const invalid of [
      '{"type":"row","row":1}\n',
      '{"type":"header","dataset":"x"}',
      '{"type":"header","dataset":"x"}\n{"type":"header","dataset":"y"}\n',
      '{"type":"header","dataset":"x"}\n{broken}\n{"type":"row","row":1}\n',
    ]) {
      writeFileSync(path, invalid);
      expect(() => read(path)).toThrow();
      expect(readFileSync(path, "utf8")).toBe(invalid);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
