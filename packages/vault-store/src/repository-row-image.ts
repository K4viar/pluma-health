import { Database, type SQLQueryBindings } from "bun:sqlite";
import { VaultError } from "./format";
import { migrate, verifySchema } from "./schema";

const maximumRowBytes = 4 * 1024 * 1024;
const identifier = /^[a-z_]+$/u;
type Value = string | number | Uint8Array | null;
interface Table {
  readonly name: string;
  readonly columns: readonly string[];
  readonly order: readonly string[];
}

function tables(sqlite: Database): Table[] {
  verifySchema(sqlite);
  return sqlite
    .query<{ name: string }, []>("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
    .all()
    .map(({ name }) => {
      if (!identifier.test(name)) throw new VaultError("schema");
      const info = sqlite
        .query<{ name: string; pk: number }, []>(`PRAGMA table_info("${name}")`)
        .all();
      const columns = info.map((column) => column.name).toSorted();
      const primary = info
        .filter((column) => column.pk > 0)
        .toSorted((a, b) => a.pk - b.pk)
        .map((column) => column.name);
      if (!columns.length || columns.some((column) => !identifier.test(column)))
        throw new VaultError("schema");
      return { name, columns, order: primary.length ? primary : columns };
    });
}

const names = (columns: readonly string[]) => columns.map((column) => `"${column}"`).join(",");

function encodeValue(value: Value): Buffer {
  if (value === null) return Buffer.from([0]);
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new VaultError("integrity");
    const encoded = Buffer.alloc(9);
    encoded[0] = 1;
    encoded.writeBigInt64BE(BigInt(value), 1);
    return encoded;
  }
  const bytes = typeof value === "string" ? Buffer.from(value, "utf8") : Buffer.from(value);
  if (bytes.length > maximumRowBytes) throw new VaultError("input");
  const prefix = Buffer.alloc(5);
  prefix[0] = typeof value === "string" ? 2 : 3;
  prefix.writeUInt32BE(bytes.length, 1);
  return Buffer.concat([prefix, bytes]);
}

function encodeRow(table: number, values: readonly Value[]): Buffer {
  const encoded = values.map(encodeValue);
  const length = encoded.reduce((sum, value) => sum + value.length, 0);
  if (length > maximumRowBytes || table > 255) throw new VaultError("input");
  const prefix = Buffer.alloc(5);
  prefix[0] = table;
  prefix.writeUInt32BE(length, 1);
  return Buffer.concat([prefix, ...encoded]);
}

// Deterministic logical rows, not SQLite's mutable page layout. Values are already encrypted
// or intentionally opaque vault metadata. The signed snapshot manifest binds the entire schema.
export function* repositoryRows(path: string): Generator<{ table: number; bytes: Buffer }> {
  using sqlite = new Database(path, { readonly: true, create: false, strict: true });
  const schema = tables(sqlite);
  for (const [index, table] of schema.entries()) {
    for (const row of sqlite
      .query<Record<string, Value>, []>(
        `SELECT ${names(table.columns)} FROM "${table.name}" ORDER BY ${names(table.order)}`,
      )
      .iterate()) {
      yield {
        table: index,
        bytes: encodeRow(
          index,
          table.columns.map((column) => row[column]!),
        ),
      };
    }
  }
}

function decodeValues(bytes: Buffer, count: number): SQLQueryBindings[] {
  const values: SQLQueryBindings[] = [];
  let offset = 0;
  for (let i = 0; i < count; i++) {
    if (offset >= bytes.length) throw new VaultError("integrity");
    const type = bytes[offset++];
    if (type === 0) values.push(null);
    else if (type === 1) {
      if (offset + 8 > bytes.length) throw new VaultError("integrity");
      const value = Number(bytes.readBigInt64BE(offset));
      if (!Number.isSafeInteger(value)) throw new VaultError("integrity");
      values.push(value);
      offset += 8;
    } else if (type === 2 || type === 3) {
      if (offset + 4 > bytes.length) throw new VaultError("integrity");
      const size = bytes.readUInt32BE(offset);
      offset += 4;
      if (offset + size > bytes.length) throw new VaultError("integrity");
      const data = bytes.subarray(offset, offset + size);
      if (type === 2) {
        const value = data.toString("utf8");
        if (!Buffer.from(value, "utf8").equals(data)) throw new VaultError("integrity");
        values.push(value);
      } else values.push(data);
      offset += size;
    } else throw new VaultError("integrity");
  }
  if (offset !== bytes.length) throw new VaultError("integrity");
  return values;
}

export class RepositoryRowImage {
  private readonly sqlite: Database;
  private readonly schema: Table[];
  private pending = Buffer.alloc(0);
  private lastTable = -1;
  private sequenceRestored = false;
  private finished = false;

  constructor(path: string, maximumBytes: number) {
    this.sqlite = new Database(path, { create: true, strict: true });
    try {
      this.sqlite.exec(
        "PRAGMA page_size=4096; PRAGMA foreign_keys=OFF; PRAGMA trusted_schema=OFF; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA temp_store=MEMORY",
      );
      const maximumPages = Math.min(4294967294, Math.floor(maximumBytes / 4096));
      if (maximumPages < 1) throw new VaultError("input");
      this.sqlite.exec(`PRAGMA max_page_count=${maximumPages}`);
      migrate(this.sqlite);
      this.schema = tables(this.sqlite);
      this.sqlite.exec(
        "BEGIN IMMEDIATE; DELETE FROM vault_verification; DELETE FROM sqlite_sequence",
      );
    } catch (error) {
      this.sqlite.close(true);
      throw error;
    }
  }

  append(chunk: Buffer): void {
    if (this.finished) throw new VaultError("integrity");
    const bytes = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    let offset = 0;
    while (bytes.length - offset >= 5) {
      const tableIndex = bytes[offset]!;
      const length = bytes.readUInt32BE(offset + 1);
      if (length > maximumRowBytes || tableIndex < this.lastTable)
        throw new VaultError("integrity");
      const table = this.schema[tableIndex];
      if (!table) throw new VaultError("integrity");
      if (bytes.length - offset < length + 5) break;
      if (table.name === "sqlite_sequence" && !this.sequenceRestored) {
        this.sqlite.exec("DELETE FROM sqlite_sequence");
        this.sequenceRestored = true;
      }
      const values = decodeValues(
        bytes.subarray(offset + 5, offset + length + 5),
        table.columns.length,
      );
      this.sqlite
        .query(
          `INSERT INTO "${table.name}" (${names(table.columns)}) VALUES (${table.columns.map(() => "?").join(",")})`,
        )
        .run(...values);
      this.lastTable = tableIndex;
      offset += length + 5;
    }
    this.pending = Buffer.from(bytes.subarray(offset));
    if (this.pending.length > maximumRowBytes + 5) throw new VaultError("integrity");
  }

  finish(): void {
    if (this.pending.length || this.finished) throw new VaultError("integrity");
    if (!this.sequenceRestored) this.sqlite.exec("DELETE FROM sqlite_sequence");
    if (this.sqlite.query("PRAGMA foreign_key_check").get() !== null)
      throw new VaultError("integrity");
    this.sqlite.exec("COMMIT");
    verifySchema(this.sqlite);
    this.finished = true;
  }

  close(): void {
    this.sqlite.close(true);
  }
}
