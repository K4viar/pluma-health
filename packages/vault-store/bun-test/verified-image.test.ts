import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VerifiedImage } from "../src/verified-image";
import { createImageProof, readImageProof, writeImageProof } from "../src/image-proof";

function changeOnDisk(path: string, offset: number) {
  const result = Bun.spawnSync([
    process.execPath,
    "-e",
    'const fs = require("node:fs"); const fd = fs.openSync(process.argv[1],"r+"); fs.writeSync(fd,Buffer.from([13]),0,1,Number(process.argv[2])); fs.closeSync(fd);',
    path,
    String(offset),
  ]);
  expect(result.exitCode).toBe(0);
}

test("a physical receipt covers the full held database and refuses uncheckpointed WAL state", () => {
  const directory = mkdtempSync(join(tmpdir(), "pluma-verified-image-"));
  const path = join(directory, "test.plumavault");
  try {
    let last: VerifiedImage | null;
    {
      using db = new Database(path, { create: true });
      db.exec(
        "PRAGMA journal_mode=WAL; CREATE TABLE vault_metadata(key); CREATE TABLE sample(value BLOB); INSERT INTO sample VALUES(zeroblob(1049000))",
      );
      createImageProof(db);
      const capture = () => db.transaction(() => VerifiedImage.capture(db, path)).immediate();
      expect(capture()).toBeNull();
      expect(VerifiedImage.checkpoint(db)).toBe(true);
      expect(VerifiedImage.capture(db, path)).toBeNull();
      const first = capture();
      expect(first).not.toBeNull();
      expect(readImageProof(db)).toBeNull();
      const empty = readFileSync(path);
      const message = Buffer.from("Comprovante sintético da primeira abertura");
      db.transaction(() => writeImageProof(db, message)).immediate();
      expect(capture()).toBeNull();
      expect(VerifiedImage.checkpoint(db)).toBe(true);
      expect(readFileSync(path).equals(empty)).toBe(false);
      expect(capture()?.digest).toBe(first!.digest);
      expect(readImageProof(db)).toEqual(message);
      db.exec("INSERT INTO sample VALUES('other')");
      expect(capture()).toBeNull();
      expect(VerifiedImage.checkpoint(db)).toBe(true);
      last = capture();
      expect(last?.digest).toBeDefined();
      expect(last?.digest).not.toBe(first?.digest);
      expect(last && capture()?.unchangedFrom(last)).toBe(true);
    }
    const copy = join(directory, "copy.plumavault");
    copyFileSync(path, copy);
    using other = new Database(copy);
    const copied = other.transaction(() => VerifiedImage.capture(other, copy)).immediate();
    expect(copied?.digest).toBe(last?.digest);
    expect(readImageProof(other)?.toString()).toBe("Comprovante sintético da primeira abertura");
    expect(last && copied?.unchangedFrom(last)).toBe(false);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});

test("capture sees raw disk changes even on a cached page and holds the writer reservation", () => {
  const directory = mkdtempSync(join(tmpdir(), "pluma-verified-image-lock-"));
  const path = join(directory, "test.plumavault");
  try {
    using db = new Database(path, { create: true });
    db.exec("PRAGMA journal_mode=WAL");
    createImageProof(db);
    db.exec("CREATE TABLE vault_metadata(key); INSERT INTO vault_metadata VALUES(zeroblob(12))");
    expect(VerifiedImage.checkpoint(db)).toBe(true);
    db.query("SELECT * FROM vault_metadata").all();
    db.transaction(() => {
      const first = VerifiedImage.capture(db, path);
      expect(first).not.toBeNull();
      using other = new Database(path);
      other.exec("PRAGMA busy_timeout=0");
      expect(() => other.exec("BEGIN IMMEDIATE")).toThrow("locked");
      changeOnDisk(path, statSync(path).size - 1);
      const after = VerifiedImage.capture(db, path);
      expect(after).not.toBeNull();
      expect(after?.digest).not.toBe(first?.digest);
      const proofPage = db
        .query<{ rootpage: number }, []>(
          "SELECT rootpage FROM sqlite_schema WHERE name='vault_verification'",
        )
        .get()!.rootpage;
      changeOnDisk(path, proofPage * 4096 - 1);
      expect(VerifiedImage.capture(db, path)).toBeNull();
    }).deferred();
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});

test("the embedded envelope has canonical padding and a single record", () => {
  using db = new Database(":memory:");
  createImageProof(db);
  const update = db.query("UPDATE vault_verification SET proof=? WHERE rowid=1");
  const badPadding = Buffer.alloc(3072);
  badPadding[3071] = 1;
  update.run(badPadding);
  expect(() => readImageProof(db)).toThrow("integrity");
  const badLength = Buffer.alloc(3072);
  badLength.writeUInt16BE(3071);
  update.run(badLength);
  expect(() => readImageProof(db)).toThrow("integrity");
  db.exec("INSERT INTO vault_verification(rowid,proof) VALUES(2,zeroblob(3072))");
  expect(() => readImageProof(db)).toThrow("integrity");
});
