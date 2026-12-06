import { readFileSync, truncateSync } from "node:fs";

/** Only newline-terminated records are committed. Never skip corruption in
 * the middle of the journal, and never resume without a single valid header. */
export function readAppendCheckpoint<H, R>(
  path: string,
  decode: (
    input: unknown,
  ) => ({ readonly type: "header" } & H) | { readonly type: "row"; readonly row: R },
) {
  const bytes = readFileSync(path);
  const committedBytes = bytes.lastIndexOf(10) + 1;
  const lines = bytes.subarray(0, committedBytes).toString("utf8").split("\n").slice(0, -1);
  let header: ({ readonly type: "header" } & H) | undefined;
  const rows: R[] = [];
  for (const [index, line] of lines.entries()) {
    const record = decode(JSON.parse(line));
    if (record.type === "header") {
      if (index !== 0 || header) throw new Error("Invalid benchmark checkpoint header.");
      header = record;
    } else {
      if (!header) throw new Error("Benchmark checkpoint has no header.");
      rows.push(record.row);
    }
  }
  if (!header) throw new Error("Benchmark checkpoint has no complete header.");
  return {
    header,
    rows,
    /** Call only after matching configuration and validating saved rows. */
    repairTail: () => {
      if (committedBytes !== bytes.length) truncateSync(path, committedBytes);
    },
  };
}
