import { Database } from "bun:sqlite";
import { quotaOperations, type RelayLimits, type Reservation } from "./telemetry-quota-core";
export { defaultRelayLimits, type RelayLimits } from "./telemetry-quota-core";

// Only keyed hashes and quota counters are stored; no event data, raw addresses, or clinical records.
export function makeRelayQuota(db: Database, key: string, limits: RelayLimits) {
  db.exec(
    "PRAGMA busy_timeout=2000; CREATE TABLE IF NOT EXISTS telemetry_quota (period TEXT NOT NULL, scope TEXT NOT NULL, subject TEXT NOT NULL, used INTEGER NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY(period,scope,subject)) STRICT; CREATE INDEX IF NOT EXISTS telemetry_quota_expires_idx ON telemetry_quota(expires);",
  );
  const read = db.query<{ used: number }, [string, string, string]>(
    "SELECT used FROM telemetry_quota WHERE period=? AND scope=? AND subject=?",
  );
  const write = db.query(
    "INSERT INTO telemetry_quota(period,scope,subject,used,expires) VALUES(?,?,?,?,?) ON CONFLICT(period,scope,subject) DO UPDATE SET used=used+excluded.used",
  );
  const prune = db.query("DELETE FROM telemetry_quota WHERE expires<=?");
  const reserve = db.transaction((rows: Reservation[], now: number) => {
    prune.run(now);
    if (
      rows.some(
        (row) => (read.get(row.period, row.scope, row.subject)?.used ?? 0) + row.amount > row.limit,
      )
    )
      return false;
    for (const row of rows) write.run(row.period, row.scope, row.subject, row.amount, row.expires);
    return true;
  });
  return quotaOperations(key, limits, (rows, now) => reserve.immediate(rows, now));
}
