import { DurableObject } from "cloudflare:workers";
import type { DurableObjectNamespace } from "@cloudflare/workers-types";
import {
  defaultRelayLimits,
  quotaOperations,
  type Reservation,
} from "../../../tooling/telemetry-quota-core";
import { makeRelayHandler } from "../../../tooling/telemetry-relay-core";

type Env = { QUOTA: DurableObjectNamespace; UPSTREAM_ORIGIN: string; UPSTREAM_TOKEN: string };
const schema =
  "CREATE TABLE IF NOT EXISTS telemetry_quota (period TEXT NOT NULL, scope TEXT NOT NULL, subject TEXT NOT NULL, used INTEGER NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY(period,scope,subject)) STRICT";
export class Quota extends DurableObject<Env> {
  private initialized = false;
  private initialize() {
    if (this.initialized) return;
    this.ctx.storage.sql.exec(schema);
    this.ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS quota_meta (key TEXT PRIMARY KEY,value TEXT NOT NULL)",
    );
    this.initialized = true;
  }
  private reserve(rows: Reservation[], now: number): boolean {
    return this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      // Prune at UTC day boundary; bounded counters and at most one cleanup per day.
      const day = new Date(now).toISOString().slice(0, 10);
      const last = sql
        .exec<{ value: string }>("SELECT value FROM quota_meta WHERE key='pruned'")
        .toArray()[0]?.value;
      if (last !== day) {
        sql.exec("DELETE FROM telemetry_quota WHERE expires<=?", now);
        sql.exec(
          "INSERT INTO quota_meta VALUES ('pruned',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
          day,
        );
      }
      if (
        rows.some(
          (r) =>
            (sql
              .exec<{ used: number }>(
                "SELECT used FROM telemetry_quota WHERE period=? AND scope=? AND subject=?",
                r.period,
                r.scope,
                r.subject,
              )
              .toArray()[0]?.used ?? 0) +
              r.amount >
            r.limit,
        )
      )
        return false;
      for (const r of rows)
        sql.exec(
          "INSERT INTO telemetry_quota VALUES(?,?,?,?,?) ON CONFLICT(period,scope,subject) DO UPDATE SET used=used+excluded.used",
          r.period,
          r.scope,
          r.subject,
          r.amount,
          r.expires,
        );
      return true;
    });
  }
  async fetch(req: Request) {
    this.initialize();
    const path = new URL(req.url).pathname;
    const now = Date.now();
    const body = (await req.json()) as { subject: string; ai?: boolean; amount?: number };
    if (typeof body.subject !== "string" || body.subject.length > 128)
      return new Response(null, { status: 400 });
    const quota = quotaOperations(this.env.UPSTREAM_TOKEN, defaultRelayLimits, (rows, time) =>
      this.reserve(rows, time),
    );
    let allowed: boolean;
    if (path === "/request") allowed = quota.request(body.subject, now);
    else if (
      path === "/events" &&
      typeof body.ai === "boolean" &&
      typeof body.amount === "number" &&
      Number.isInteger(body.amount) &&
      body.amount > 0 &&
      body.amount <= 20
    )
      allowed = quota.events(body.subject, body.ai, body.amount, now);
    else return new Response(null, { status: 400 });
    return new Response(null, { status: allowed ? 204 : 429 });
  }
}
export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const stub = env.QUOTA.get(env.QUOTA.idFromName("global-v1"));
    try {
      const reserve = async (path: string, body: Record<string, unknown>) => {
        const res = await stub.fetch("https://quota.internal" + path, {
          method: "POST",
          body: JSON.stringify(body),
        });
        if (res.status === 204) return true;
        if (res.status === 429) return false;
        throw Error("Quota unavailable");
      };
      const handler = makeRelayHandler({
        origin: env.UPSTREAM_ORIGIN,
        token: env.UPSTREAM_TOKEN,
        diagnostic: (reason, status) =>
          console.warn(JSON.stringify({ event: "relay_failure", reason, status })),
        quota: {
          request: (subject) => reserve("/request", { subject }),
          events: (subject, ai, amount) => reserve("/events", { subject, ai, amount }),
        },
      });
      return await handler(req, req.headers.get("CF-Connecting-IP") || "unknown");
    } catch {
      return new Response(null, { status: 503 });
    }
  },
};
