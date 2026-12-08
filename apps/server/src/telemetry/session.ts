import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, unlinkSync, statSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";
import { UuidString } from "@medsuite/contracts/schema";

const markerSchema = Schema.Struct({
  pid: Schema.Int.check(Schema.isGreaterThan(0)),
  id: UuidString,
});
const decode = Schema.decodeUnknownSync(markerSchema, { onExcessProperty: "error" });
function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && "code" in error && error.code === "ESRCH");
  }
}

export function makeSessionMarker(directory: string, alive = isAlive) {
  const path = join(directory, "running-v1.json");
  const id = randomUUID();
  let owned = false;
  function read() {
    try {
      if (statSync(path).size > 1024) return undefined;
      return decode(JSON.parse(readFileSync(path, "utf8")));
    } catch {
      return undefined;
    }
  }
  function start() {
    if (owned) return false;
    const previous = read();
    if (previous && alive(previous.pid)) return false;
    let unclean = false;
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      if (previous) {
        unlinkSync(path);
        unclean = true;
      }
      writeFileSync(path, JSON.stringify({ pid: process.pid, id }), { mode: 0o600, flag: "wx" });
      owned = true;
      return unclean;
    } catch {
      return false;
    }
  }
  function stop() {
    if (!owned) return;
    try {
      if (read()?.id === id) unlinkSync(path);
    } catch {
      /* A failed cleanup is not a clinical failure. */
    }
    owned = false;
  }
  return { start, stop };
}
export type SessionMarker = ReturnType<typeof makeSessionMarker>;
