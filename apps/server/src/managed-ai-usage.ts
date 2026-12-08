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
// Reserve a conservative fixed envelope for every accepted outbound request.
// This is a workload budget, not a provider billing ledger.
const maxRequestBytes = 65_536;
const maxOutputTokens = 8_192;
const reservedUnitsPerRequest = maxRequestBytes + maxOutputTokens + 8_192;

export function managedTokenLimit(env: NodeJS.ProcessEnv) {
  const raw = env.PLUMA_MANAGED_AI_TOKEN_UNITS_PER_MONTH ?? "0";
  if (!/^\d+$/u.test(raw)) throw new Error("Invalid managed AI token allowance");
  const limit = Number(raw);
  if (!Number.isSafeInteger(limit) || limit > 1_000_000_000_000)
    throw new Error("Invalid managed AI token allowance");
  return limit;
}

const requestFields = new Set([
  "model",
  "messages",
  "max_tokens",
  "max_completion_tokens",
  "temperature",
  "top_p",
  "frequency_penalty",
  "presence_penalty",
  "stop",
  "seed",
  "stream",
  "stream_options",
  // No tools, tool_choice or parallel_tool_calls: the managed authorizer is
  // the last gate before the wire for hosted cloud requests, and the DPA
  // forbids tools on the ZDR route. Calculator tools are local-only and
  // never reach this authorizer.
  "response_format",
  "n",
]);
const requestBody = Schema.Record(Schema.String, Schema.Unknown);
const messageBody = Schema.Struct({
  role: Schema.Literals(["system", "developer", "user", "assistant", "tool"]),
  content: Schema.optionalKey(
    Schema.Union([
      Schema.String,
      Schema.Null,
      Schema.Array(Schema.Struct({ type: Schema.Literal("text"), text: Schema.String })),
    ]),
  ),
});
const decodeMessages = Schema.decodeUnknownSync(
  Schema.NonEmptyArray(messageBody).check(Schema.isMaxLength(256)),
);

function boundedCloudBody(
  raw: unknown,
  model: string,
  routing?: (body: Record<string, unknown>) => Record<string, unknown>,
) {
  if (typeof raw !== "string" || Buffer.byteLength(raw) > maxRequestBytes) throw fail();
  const body = Schema.decodeUnknownSync(requestBody)(JSON.parse(raw));
  if (
    body.model !== model ||
    Object.keys(body).some((key) => !requestFields.has(key)) ||
    (body.n !== undefined && body.n !== 1) ||
    (body.max_tokens !== undefined && body.max_completion_tokens !== undefined)
  )
    throw fail();
  decodeMessages(body.messages);
  const field = body.max_completion_tokens === undefined ? "max_tokens" : "max_completion_tokens";
  const cap = body[field] === undefined ? maxOutputTokens : body[field];
  if (typeof cap !== "number" || !Number.isInteger(cap) || cap < 1 || cap > maxOutputTokens)
    throw fail();
  const bounded = { ...body, [field]: cap };
  const encoded = JSON.stringify(routing ? routing(bounded) : bounded);
  if (Buffer.byteLength(encoded) > maxRequestBytes) throw fail();
  return encoded;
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

export function makeManagedUsage(
  path: string,
  limit: number,
  tokenLimit: number,
  now = () => new Date(),
) {
  const effectiveLimit = Math.min(limit, Math.floor(tokenLimit / reservedUnitsPerRequest));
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
    reserve(
      this: void,
      role: Role,
      raw: unknown,
      model: string,
      routing?: (body: Record<string, unknown>) => Record<string, unknown>,
    ) {
      if (!Schema.is(AiRole)(role) || effectiveLimit === 0) throw fail();
      try {
        const bounded = boundedCloudBody(raw, model, routing);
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
            if (used >= effectiveLimit) return false;
            d.query(
              "INSERT INTO managed_usage(month,role,requests) VALUES(?,?,1) ON CONFLICT(month,role) DO UPDATE SET requests=requests+1",
            ).run(month, role);
            return true;
          })
          .immediate();
        if (!accepted) throw fail();
        return bounded;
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
      const month = monthAt(now());
      const roles = db ? rows(db, month) : readManagedUsage(path, now()).roles;
      return {
        month,
        limit,
        tokenLimit,
        effectiveLimit,
        reservedTokenUnits:
          roles.reduce((sum, row) => sum + row.requests, 0) * reservedUnitsPerRequest,
        roles,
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
