import { Database } from "bun:sqlite";
import { createHmac } from "node:crypto";

export type RelayLimits = {
  dailyGlobal: number;
  dailyInstallation: number;
  dailyRequests: number;
  requestsPerAddress: number;
  monthlyProduct: number;
  monthlyAi: number;
};
export const defaultRelayLimits: RelayLimits = {
  dailyGlobal: 10_000,
  dailyInstallation: 1_000,
  dailyRequests: 20_000,
  requestsPerAddress: 1_000,
  monthlyProduct: 300_000,
  monthlyAi: 80_000,
};

function periods(now: number) {
  const date = new Date(now);
  const day = date.toISOString().slice(0, 10);
  const month = day.slice(0, 7);
  return {
    day,
    month,
    dayEnd: Date.parse(day) + 86400000,
    monthEnd: Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1),
  };
}

// Only keyed hashes and quota counters are stored; no event data, raw addresses, or clinical records.
export function makeRelayQuota(db: Database, key: string, limits: RelayLimits) {
  db.exec(
    "PRAGMA busy_timeout=2000; CREATE TABLE IF NOT EXISTS telemetry_quota (period TEXT NOT NULL, scope TEXT NOT NULL, subject TEXT NOT NULL, used INTEGER NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY(period,scope,subject)) STRICT;",
  );
  const read = db.query<{ used: number }, [string, string, string]>(
    "SELECT used FROM telemetry_quota WHERE period=? AND scope=? AND subject=?",
  );
  const write = db.query(
    "INSERT INTO telemetry_quota(period,scope,subject,used,expires) VALUES(?,?,?,?,?) ON CONFLICT(period,scope,subject) DO UPDATE SET used=used+excluded.used",
  );
  const prune = db.query("DELETE FROM telemetry_quota WHERE expires<=?");
  function hash(period: string, scope: string, subject: string) {
    return createHmac("sha256", key)
      .update(period + "\0" + scope + "\0" + subject)
      .digest("hex");
  }
  type Reservation = {
    period: string;
    scope: string;
    subject: string;
    limit: number;
    amount: number;
    expires: number;
  };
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
  return {
    request(address: string, now: number) {
      const { day, dayEnd } = periods(now);
      return reserve.immediate(
        [
          {
            period: day,
            scope: "requests",
            subject: "*",
            limit: limits.dailyRequests,
            amount: 1,
            expires: dayEnd,
          },
          {
            period: day,
            scope: "address",
            subject: hash(day, "address", address),
            limit: limits.requestsPerAddress,
            amount: 1,
            expires: dayEnd,
          },
        ],
        now,
      );
    },
    events(install: string, ai: boolean, amount: number, now: number) {
      const { day, month, dayEnd, monthEnd } = periods(now);
      return reserve.immediate(
        [
          {
            period: day,
            scope: "events",
            subject: "*",
            limit: limits.dailyGlobal,
            amount,
            expires: dayEnd,
          },
          {
            period: day,
            scope: "installation",
            subject: hash(day, "installation", install),
            limit: limits.dailyInstallation,
            amount,
            expires: dayEnd,
          },
          {
            period: month,
            scope: ai ? "ai" : "product",
            subject: "*",
            limit: ai ? limits.monthlyAi : limits.monthlyProduct,
            amount,
            expires: monthEnd,
          },
        ],
        now,
      );
    },
  };
}
