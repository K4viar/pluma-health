import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { AiRole, type AiRole as Role } from "@medsuite/contracts/ai/provider-config";
import { ZdrPolicyViolationError } from "@medsuite/contracts/primitives/errors";
import { Schema } from "effect";

const monthAt = (date: Date) => date.toISOString().slice(0, 7);
const count = (value: number | undefined) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000
    ? value
    : 0;
export const managedUsagePath = (vaultPath: string) => vaultPath + ".managed-ai.sqlite";
export function managedRequestLimit(env: NodeJS.ProcessEnv) {
  const raw = env.PLUMA_MANAGED_AI_REQUESTS_PER_MONTH ?? "0";
  if (!/^\d+$/u.test(raw)) throw new Error("Invalid managed AI request allowance");
  const limit = Number(raw);
  if (!Number.isSafeInteger(limit) || limit > 100_000_000)
    throw new Error("Invalid managed AI request allowance");
  return limit;
}
type UsageRow = {
  month: string;
  role: string;
  requests: number;
  observations: number;
  inputTokens: number;
  outputTokens: number;
};
const columns = "month,role,requests,observations,inputTokens,outputTokens";
function rows(db: Database, month: string) {
  return db
    .query<UsageRow, [string]>(
      "SELECT " + columns + " FROM managed_usage WHERE month=? ORDER BY role",
    )
    .all(month);
}
export function readManagedUsage(path: string, now = new Date()) {
  const month = monthAt(now);
  if (!existsSync(path)) return { month, roles: [] };
  const db = new Database(path, { readonly: true });
  try {
    return { month, roles: rows(db, month) };
  } finally {
    db.close();
  }
}
const fail = () =>
  new ZdrPolicyViolationError({
    message:
      "Limite de solicitações de IA gerenciada atingido ou indisponível. Use os recursos locais.",
  });

export function makeManagedUsage(path: string, limit: number, now = () => new Date()) {
  let db: Database | undefined;
  let closed = false;
  function database() {
    if (closed) throw new Error("Managed usage closed");
    if (db) return db;
    const opened = new Database(path, { create: true });
    try {
      opened.exec(
        "PRAGMA busy_timeout=2000; CREATE TABLE IF NOT EXISTS managed_usage(month TEXT NOT NULL,role TEXT NOT NULL,requests INTEGER NOT NULL DEFAULT 0,observations INTEGER NOT NULL DEFAULT 0,inputTokens INTEGER NOT NULL DEFAULT 0,outputTokens INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(month,role)) STRICT;",
      );
      db = opened;
      return opened;
    } catch (error) {
      opened.close();
      throw error;
    }
  }
  return {
    reserve(this: void, role: Role) {
      if (!Schema.is(AiRole)(role) || limit === 0) throw fail();
      try {
        const d = database(),
          month = monthAt(now());
        const accepted = d
          .transaction(() => {
            const used =
              d
                .query<{ total: number }, [string]>(
                  "SELECT COALESCE(SUM(requests),0) AS total FROM managed_usage WHERE month=?",
                )
                .get(month)?.total ?? 0;
            if (used >= limit) return false;
            d.query(
              "INSERT INTO managed_usage(month,role,requests) VALUES(?,?,1) ON CONFLICT(month,role) DO UPDATE SET requests=requests+1",
            ).run(month, role);
            return true;
          })
          .immediate();
        if (!accepted) throw fail();
      } catch {
        throw fail();
      }
    },
    observe(role: Role, inputTokens?: number, outputTokens?: number) {
      if (!Schema.is(AiRole)(role) || closed) return;
      try {
        const d = database();
        d.query(
          "INSERT INTO managed_usage(month,role,observations,inputTokens,outputTokens) VALUES(?,?,1,?,?) ON CONFLICT(month,role) DO UPDATE SET observations=observations+1,inputTokens=inputTokens+excluded.inputTokens,outputTokens=outputTokens+excluded.outputTokens",
        ).run(monthAt(now()), role, count(inputTokens), count(outputTokens));
      } catch {
        /* Request reservations are authoritative; token counts are best effort. */
      }
    },
    status() {
      return {
        month: monthAt(now()),
        limit,
        roles: db ? rows(db, monthAt(now())) : readManagedUsage(path, now()).roles,
      };
    },
    close() {
      if (!closed) {
        closed = true;
        db?.close();
        db = undefined;
      }
    },
  };
}
